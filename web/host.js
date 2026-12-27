import { createSoundscape } from './sound.js';

const WIDTH = 1280, HEIGHT = 720, COUNT = 524288;
const $ = id => document.getElementById(id);
const canvas = $('garden-canvas'), plate = $('plate'), ecology = $('ecology'), about = $('about');
const message = text => {
  $('message').textContent = text;
  $('message').hidden = !text;
};

async function loadClient() {
  const response = await fetch('/blood_client.wasm?v=4');
  if (!response.ok) throw new Error(`Blood client: HTTP ${response.status}`);
  try {
    return (await WebAssembly.instantiateStreaming(response.clone())).instance.exports;
  } catch {
    return (await WebAssembly.instantiate(await response.arrayBuffer())).instance.exports;
  }
}

async function shaders(device) {
  const names = ['common', 'cull_recruit', 'bake_atlas', 'splat_vis', 'resolve_dither', 'fauna_seeds', 'blit'];
  const files = await Promise.all(names.map(async name => {
    const response = await fetch(new URL(`./shaders/${name}.wgsl`, import.meta.url));
    if (!response.ok) throw new Error(`Cannot load ${name}.wgsl (${response.status})`);
    return response.text();
  }));
  const modules = {};
  for (let i = 1; i < files.length; i++) {
    const label = names[i];
    const code = label === 'blit' ? files[i] : `${files[0]}\n${files[i]}`;
    modules[label] = device.createShaderModule({ label, code });
  }
  return modules;
}

async function nativePost(url, signal) {
  const response = await fetch(url, { method: 'POST', signal, cache: 'no-store' });
  if (url.startsWith('/api/eco/step') && (!response.ok || !response.headers.get('content-type')?.includes('application/json'))) return null;
  if (!response.ok) throw new Error(`${url.split('?')[0]} returned ${response.status}`);
  if (response.headers.get('content-type')?.includes('application/json')) {
    const data = await response.json();
    if (url.startsWith('/api/eco/step')) {
      return { data: { ...data, patch: Uint8Array.from(data.patch), fauna: Float32Array.from(data.fauna),
        seeds: Float32Array.from(data.seeds), birds: Float32Array.from(data.birds),
        ground: data.ground && Uint8Array.from(data.ground) }, headers: response.headers };
    }
    return { data, headers: response.headers };
  }
  const data = await response.arrayBuffer();
  signal.throwIfAborted();
  return { data: url.startsWith('/api/sound/metrics') ? new Float32Array(data) : data, headers: response.headers };
}

async function connectEngine() {
  const response = await fetch('/api/status', { cache: 'no-store', signal: AbortSignal.timeout(500) }).catch(() => null);
  if (response?.ok && response.headers.get('content-type')?.includes('application/json')) {
    return { post: nativePost, destroy() {} };
  }
  const { createWasmEngine } = await import('./engine_bridge.js');
  return createWasmEngine();
}

async function boot() {
  const gpuHelp = 'This garden requires WebGPU. Please use a browser and device with WebGPU enabled.';
  if (!navigator.gpu) return message(gpuHelp);
  const [wasm, adapter, engine] = await Promise.all([loadClient(), navigator.gpu.requestAdapter(), connectEngine()]);
  const { post } = engine;
  const sound = createSoundscape();
  const context = adapter && canvas.getContext('webgpu');
  if (!context) return message(gpuHelp);
  const device = await adapter.requestDevice();
  wasm.__wasm_call_ctors?.();
  function alloc(size) {
    const ptr = wasm.blood_alloc(size, 16) >>> 0;
    if (!ptr) throw new Error(`Cannot allocate ${size} bytes for Blood`);
    return ptr;
  }
  const bytes = (ptr, size) => new Uint8Array(wasm.memory.buffer, ptr, size);
  const floats = (ptr, size) => new Float32Array(wasm.memory.buffer, ptr, size);
  const words = (ptr, size) => new Uint32Array(wasm.memory.buffer, ptr, size);
  const stateLen = wasm.bg_state_size(), frameLen = wasm.bg_frame_size();
  const state = [alloc(stateLen), stateLen], frameOut = alloc(frameLen), placementOut = alloc(16);
  const eventLen = 25, eventOut = alloc(eventLen * 4);
  const hitOut = alloc(12), paletteRgba = alloc(512), ramps = alloc(128), noiseOut = alloc(16384);
  const fireState = alloc(COUNT * 4), patchSlots = alloc(COUNT * 4), patchGenomes = alloc(COUNT * 16);
  const patchSummary = alloc(12), tapeOut = alloc(96);
  const fireSummary = alloc(20), genome16 = alloc(16), htmlOut = alloc(4096);
  const capacity = 16 + COUNT * (8 + 20), packetScratch = alloc(capacity);
  wasm.bg_init(...state, paletteRgba, 128, ramps, 32, noiseOut, 4096);

  const modules = await shaders(device);
  const format = navigator.gpu.getPreferredCanvasFormat();
  const B = GPUBufferUsage;
  const storage = B.STORAGE | B.COPY_DST | B.COPY_SRC;
  const uniform = B.UNIFORM | B.COPY_DST;
  const buffer = (label, size, usage = storage) => device.createBuffer({ label, size, usage });
  const texture = (label, size, format, dimension) => device.createTexture({ label, size,
    format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }).createView({ dimension });
  const frame = buffer('Frame', frameLen, uniform);
  const active = buffer('activeGenomes', COUNT * 16);
  // Bind the completed upload atomically. Partial and cancelled rows stay invisible.
  const checkpoints = [buffer('pendingGenomes', COUNT * 16), buffer('stagedGenomes', COUNT * 16)];
  let published = 0;
  const jobs = buffer('Jobs', 28 + COUNT * 8);
  const tags = buffer('Atlas tags', 698880 * 8);
  const indirect = buffer('Dispatches', 24, B.STORAGE | B.INDIRECT);
  const atlas = texture('Material plates', [4096, 2048, 6], 'r32uint', '2d-array');
  const visibility = buffer('Visibility', WIDTH * HEIGHT * 4);
  const fire = buffer('fireState', COUNT * 4);
  const groundField = buffer('groundField', COUNT * 4);
  const faunaGpu = buffer('fauna', 4096 * 32), seedsGpu = buffer('seeds', 4096 * 32);
  const ecoUniform = buffer('ecoUniform', 16, uniform), breedOrigin = buffer('breedOrigin', 16, uniform);
  const ecoFrame = new Float32Array(4);
  const defaultGround = new Uint32Array(COUNT).fill(0x80808007);
  const noise = buffer('Stipple', 4096 * 4, uniform);
  const inks = buffer('Inks', 640, uniform);
  const resolved = buffer('Virtual canvas', WIDTH * HEIGHT * 4);
  const birdsGpu = buffer('birds', 228 * 12 * 4);
  const faunaGroup = [frame, faunaGpu, seedsGpu, ecoUniform, resolved, birdsGpu];
  const placement = buffer('Placement', 16, uniform);
  // Binding numbers mirror common.wgsl. Each auto layout sees just the
  // resources statically referenced by that particular entry point.
  const bindings = [frame, active, checkpoints[0], buffer('plantState', COUNT * 16),
    buffer('Views', COUNT * 32), jobs, tags, indirect, atlas, atlas, visibility,
    noise, inks, resolved, fire, breedOrigin, buffer('springState', (COUNT + 1) * 8), groundField];
  const write = (target, ptr, size, offset = 0) =>
    device.queue.writeBuffer(target, offset, wasm.memory.buffer, ptr, size);
  write(inks, paletteRgba, 512);
  write(inks, ramps, 128, 512);
  write(noise, noiseOut, 16384);

  const passes = {};
  async function compute(module, entryPoint, indices, resources = bindings) {
    const pipeline = await device.createComputePipelineAsync({ label: entryPoint, layout: 'auto',
      compute: { module, entryPoint } });
    const bind = checkpoint => device.createBindGroup({ label: entryPoint, layout: pipeline.getBindGroupLayout(0),
      entries: indices.map(binding => {
        const b = binding === 2 && checkpoint ? checkpoint : resources[binding];
        return { binding, resource: b === atlas ? b : { buffer: b } };
      }) });
    const groups = resources === bindings && indices.includes(2) ? checkpoints.map(bind) : [bind()];
    passes[entryPoint] = { pipeline, groups };
  }
  device.pushErrorScope('validation');
  await Promise.all([
    compute(modules.cull_recruit, 'cullRecruit', [0,1,2,3,4,5,6,14,15,16]),
    compute(modules.cull_recruit, 'prepareDispatch', [0,5,7,16]),
    compute(modules.bake_atlas, 'bakeAtlas', [0,1,4,5,8]),
    compute(modules.splat_vis, 'splatOverview', [0,4,5,10]),
    compute(modules.splat_vis, 'splatTiles', [0,4,5,9,10]),
    compute(modules.resolve_dither, 'resolveDither', [0,1,2,4,5,9,10,11,12,13,14,17]),
    compute(modules.fauna_seeds, 'birdShadows', [0,3,4,5], faunaGroup),
    compute(modules.fauna_seeds, 'faunaSeeds', [0,1,2,3,4], faunaGroup),
    compute(modules.fauna_seeds, 'birdBodies', [0,3,4,5], faunaGroup),
  ]);
  const blit = await device.createRenderPipelineAsync({ layout: 'auto',
    vertex: { module: modules.blit, entryPoint: 'vertexMain' },
    fragment: { module: modules.blit, entryPoint: 'fragmentMain', targets: [{ format }] } });
  const blitGroup = device.createBindGroup({ layout: blit.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer: resolved } }, { binding: 1, resource: { buffer: placement } },
    { binding: 2, resource: { buffer: inks } },
  ] });
  const error = await device.popErrorScope();
  if (error) throw new Error(error.message);
  context.configure({ device, format, alphaMode: 'opaque' });

  const readback = (label, size) => buffer(label, size, B.MAP_READ | B.COPY_DST);
  async function readAt(source, offset, size) {
    const staging = readback('Plant pick', size);
    try {
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(source, offset, staging, 0, size);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      return staging.getMappedRange().slice(0);
    } finally { staging.destroy(); }
  }

  let lastEcoTime = 0;
  function draw(now) {
    ecoFrame[0] = Math.max(0, Math.min(1, (now - lastEcoTime) / 100));
    ecoFrame[1] = now / 1000;
    device.queue.writeBuffer(ecoUniform, 0, ecoFrame);
    write(frame, frameOut, frameLen);
    write(placement, placementOut, 16);
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(jobs, 0, 8);
    encoder.clearBuffer(jobs, 12, 16); // Selected bounds, after the cumulative recruit counter.
    function run(label, x, y = 1) {
      const { pipeline, groups } = passes[label];
      const pass = encoder.beginComputePass({ label });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, groups[published] ?? groups[0]);
      if (x === 'indirect') pass.dispatchWorkgroupsIndirect(indirect, y);
      else pass.dispatchWorkgroups(x, y);
      pass.end();
    }
    run('cullRecruit', COUNT / 128);
    run('prepareDispatch', 1);
    run('bakeAtlas', 'indirect', 0);
    encoder.clearBuffer(visibility);
    if (words(frameOut + 32, 1)[0]) run('splatTiles', 'indirect', 12);
    else run('splatOverview', COUNT / 64);
    run('resolveDither', WIDTH / 8, HEIGHT / 8);
    run('birdShadows', 4);
    run('faunaSeeds', 64);
    run('birdBodies', 4);
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
    }] });
    pass.setPipeline(blit);
    pass.setBindGroup(0, blitGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  let epoch = 0, pick = 0, selected = -1;
  const revision = () => words(state[0] + 248, 1)[0];
  function closePlate() {
    pick++;
    selected = -1;
    plate.hidden = true;
    wasm.bg_select_slot(...state, -1, 1);
  }
  function field(open) {
    if (open) { closePlate(); explain(false); }
    ecology.hidden = !open;
    $('ecology-toggle').setAttribute('aria-expanded', String(open));
  }
  function explain(open) {
    if (open) { closePlate(); field(false); }
    about.hidden = !open;
    $('about-toggle').setAttribute('aria-expanded', String(open));
  }
  async function pickKey(u, v) {
    const r = 2, x0 = Math.max(0, u - r), x1 = Math.min(WIDTH - 1, u + r);
    const y0 = Math.max(0, v - r), y1 = Math.min(HEIGHT - 1, v + r);
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const staging = readback('Plant pick', w * h * 4);
    try {
      const encoder = device.createCommandEncoder();
      for (let row = 0; row < h; row++) {
        encoder.copyBufferToBuffer(visibility, ((y0 + row) * WIDTH + x0) * 4, staging, row * w * 4, w * 4);
      }
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const patch = new Uint32Array(staging.getMappedRange().slice(0));
      let best = 0, bestD = 99;
      for (let row = 0; row < h; row++) {
        for (let col = 0; col < w; col++) {
          const k = patch[row * w + col];
          if (!k) continue;
          const d = Math.hypot(x0 + col - u, y0 + row - v);
          if (d < bestD) { bestD = d; best = k; }
        }
      }
      return best;
    } finally { staging.destroy(); }
  }
  async function inspect(u, v) {
    const ticket = ++pick, version = revision();
    const stale = () => ticket !== pick || revision() !== version;
    const key = await pickKey(u, v);
    if (stale()) return;
    const slot = key & 0x7ffff;
    if (!key || slot === selected) return closePlate();
    const [genome, lineage] = await Promise.all([readAt(active, slot * 16, 16),
      living ? post(`/api/lineage?slot=${slot}`, session.signal) : null]);
    if (stale()) return;
    bytes(genome16, 16).set(new Uint8Array(genome));
    const length = lineage
      ? wasm.bg_format_specimen_lineage(genome16, 16, lineage.data.parentage, lineage.data.ground, epoch, htmlOut, 4096)
      : wasm.bg_format_specimen(genome16, 16, epoch, htmlOut, 4096);
    if (!length) return closePlate();
    field(false);
    explain(false);
    document.body.classList.remove('expanded');
    plate.innerHTML = new TextDecoder().decode(bytes(htmlOut, length));
    plate.querySelector('.close').onclick = () => { closePlate(); canvas.focus(); };
    wasm.bg_select_slot(...state, slot, 1);
    selected = slot;
    plate.hidden = false;
    plate.scrollTop = 0;
  }

  const steps = [0, 200, 500, 1000, 2000, 4000, 7000, 11000, 15000, 20000];
  const total = steps.at(-1);
  const formatCount = n => Number(n).toLocaleString('en-US');
  const millions = n => (Number(n) / 1e6).toFixed(1);
  let losses = [];
  let rates = [], fade;
  function tokens(headers) {
    if (headers.has('X-Total-Tokens')) $('tokens').textContent = `${millions(headers.get('X-Total-Tokens'))}M tok`;
    const rate = Number(headers.get('X-Tok-Per-Sec'));
    if (!Number.isFinite(rate) || rate <= 0) return;
    $('speed').textContent = `${millions(rate)}M tok/s`;
    rates = [...rates.slice(-23), rate];
    const peak = Math.max(...rates);
    const points = rates.map((n, i) => `${63 - (rates.length - 1 - i) * 62 / 23},${15 - 14 * n / peak}`);
    $('scope').querySelector('polyline').setAttribute('points', points.join(' '));
  }
  function tape(ptr) {
    const length = wasm.bg_format_tape_line(ptr, 16, tapeOut, 96);
    if (!length) return;
    $('tape').textContent = new TextDecoder().decode(bytes(tapeOut, length));
    $('tape').classList.add('live');
    clearTimeout(fade);
    fade = setTimeout(() => $('tape').classList.remove('live'), 1400);
  }
  function sampleTape(garden) {
    const count = garden.length / 16;
    const start = Math.floor(Math.random() * count);
    for (let i = 0; i < count; i++) {
      const offset = ((start + i) % count) * 16;
      if (!garden[offset + 15]) continue;
      bytes(genome16, 16).set(garden.subarray(offset, offset + 16));
      tape(genome16);
      break;
    }
  }
  function telemetry(headers, growing) {
    epoch = Number(headers.get('X-Epoch'));
    const step = Number(headers.get('X-Step'));
    tokens(headers);
    $('alive').textContent = `${formatCount(headers.get('X-Alive-Plants'))} alive`;
    $('training').hidden = !growing;
    if (!growing) return;
    const loss = Number(headers.get('X-Loss'));
    $('step').textContent = `step ${formatCount(step)} / ${formatCount(total)} · loss ${loss.toFixed(2)}`;
    losses = [...losses, loss];
    const high = Math.max(...losses), range = high - Math.min(...losses) || 1;
    const points = losses.map((n, i) => `${1 + 98 * i / (steps.length - 1)},${2 + 20 * (high - n) / range}`);
    $('sparkline').querySelector('polyline').setAttribute('points', points.join(' '));
  }

  let stream, debounce, upload, wave;
  let session = new AbortController(), pending = Promise.resolve();
  let living = false, available = true, ready = false, burning = false;
  let ecoTick = 0, halfTick = false, simDue = 0, simBusy = false;
  const wind = () => Number($('wind').ariaPressed === 'true');
  let seed = 42, queued = [], flights = [];
  function interact(kind, param = 0, x = 0, y = 0) {
    queued = [...queued, { kind, param: Math.round(param),
      x: Math.max(0, Math.min(1023, Math.floor(x))), y: Math.max(0, Math.min(511, Math.floor(y))) }];
  }
  // Keep sparse writes in server order, including across a staged checkpoint swap.
  function enqueue(work, signal = session.signal) {
    const task = pending.then(() => {
      signal.throwIfAborted();
      return work(signal);
    });
    pending = task.catch(error => {
      if (!signal.aborted) message(`${error.message}. Select Grow to retry.`);
    });
    return task;
  }
  function stopSession() {
    session.abort();
    clearTimeout(debounce);
    ready = false;
    cancel();
  }
  const pace = () => wasm.bg_set_turnover(...state, ecology.querySelector('[value=snap]').checked ? 2 : 0);
  function cancel() {
    stream?.abort();
    upload?.reject(stream.signal.reason);
    wave?.reject(stream.signal.reason);
    upload = wave = null;
    wasm.bg_set_uploading(...state, 0);
    pace();
    $('turbo').setAttribute('aria-pressed', 'false');
    $('training').hidden = true;
    message('');
  }
  async function runStream(work) {
    cancel();
    stream = new AbortController();
    const { signal } = stream;
    try {
      await work(signal);
    } catch (error) {
      if (signal.aborted) return;
      cancel();
      message(`${error.message}. Select Grow to retry.`);
    }
  }
  function queueGenomes({ data, headers }, signal, id, training = false, origin) {
    signal.throwIfAborted();
    if (data.byteLength !== COUNT * 16) throw new Error('Incomplete garden record');
    wasm.bg_set_uploading(...state, 1);
    return new Promise((resolve, reject) => {
      upload = { data, headers, id, training, origin, offset: 0, resolve, reject };
    });
  }
  function stageChunk() {
    const { data, headers, id, training, offset } = upload;
    const chunk = 256 * 1024;
    device.queue.writeBuffer(checkpoints[1 - published], offset, data, offset, chunk);
    upload.offset += chunk;
    if (upload.offset !== data.byteLength) return;
    published ^= 1;
    device.queue.writeBuffer(breedOrigin, 0, new Float32Array(upload.origin ?? [0, 0, 0, 0]));
    wasm.bg_set_uploading(...state, 0);
    telemetry(headers, training);
    sampleTape(new Uint8Array(data));
    if (id === undefined) upload.resolve();
    else {
      message(id === 0 ? 'Step 0 · Bare soil' : '');
      const [span, share] = new Map([[0, [0.65, 1]], [200, [2.2, 1]], [total, [3.4, 1]]]).get(id) ?? [1.5, 0.35];
      wasm.bg_play_wave(...state, id, span, share);
      wave = { resolve: upload.resolve, reject: upload.reject };
    }
    upload = null;
  }
  const climate = $('climate'), modes = [...ecology.querySelectorAll('[name=mode]')];
  const conditions = new URLSearchParams();
  function clearFire() {
    burning = false;
    words(fireState, COUNT).fill(0);
    write(fire, fireState, COUNT * 4);
    wasm.bg_set_burning(...state, 0);
  }
  function grow() {
    stopSession();
    session = new AbortController();
    living = halfTick = false;
    ecoTick = simDue = 0;
    queued = flights = [];
    seed = (seed + 1009) >>> 0;
    $('turbo').disabled = true;
    climate.value = 0;
    temperature();
    modes[0].checked = true;
    conditions.set('mode', modes[0].value);
    conditions.set('climate', climate.value);
    device.queue.writeBuffer(groundField, 0, defaultGround);
    const empty = new Uint8Array(faunaGpu.size);
    device.queue.writeBuffer(faunaGpu, 0, empty);
    device.queue.writeBuffer(seedsGpu, 0, empty);
    device.queue.writeBuffer(birdsGpu, 0, empty, 0, birdsGpu.size);
    return runStream(async signal => {
      clearFire();
      closePlate();
      losses = [];
      message('Preparing bare soil…');
      let current = await post(`/api/grow/start?${conditions}&seed=${seed}`, signal);
      for (const [i, id] of steps.entries()) {
        const next = steps[i + 1];
        const display = queueGenomes(current, signal, id, true);
        if (next === undefined) await display;
        else {
          const url = `/api/grow/step?steps=${next - id}&final=${Number(next === total)}`;
          [current] = await Promise.all([post(url, signal), display]);
        }
      }
      signal.throwIfAborted();
      ready = true;
      $('turbo').disabled = false;
      $('training').hidden = true;
      pace();
    });
  }

  function packet(data) {
    if (data.byteLength > capacity) throw new Error('Packet exceeds capacity');
    bytes(packetScratch, data.byteLength).set(new Uint8Array(data));
    return [packetScratch, data.byteLength];
  }
  const records = [patchSlots, COUNT, patchGenomes, COUNT * 16];
  function publishPatch(count, headers) {
    for (const [i, slot] of words(patchSlots, count).entries()) {
      write(checkpoints[published], patchGenomes + i * 16, 16, slot * 16);
    }
    if (count) sampleTape(bytes(patchGenomes, count * 16));
    tokens(headers);
  }
  async function fireUpdate(url, signal) {
    const { data, headers } = await post(url, signal);
    if (!wasm.bg_parse_fire(...packet(data), fireState, COUNT, ...records, fireSummary, 5)) {
      throw new Error('Invalid fire packet');
    }
    const [, count, remaining, min, max] = words(fireSummary, 5);
    if (min <= max) write(fire, fireState + min * 4, (max - min + 1) * 4, min * 4);
    publishPatch(count, headers);
    wasm.bg_set_burning(...state, remaining);
    burning = remaining > 0;
  }
  function ignite(x, y, radius) {
    return enqueue(signal => fireUpdate(`/api/fire/ignite?x=${x}&y=${y}&radius=${radius}`, signal));
  }
  function parsePatch(data) {
    words(patchSummary, 1)[0] = COUNT + 1;
    const count = wasm.bg_parse_patch(...packet(data), ...records, patchSummary, 3);
    if (count > COUNT || count !== words(patchSummary, 1)[0]) throw new Error('Invalid garden patch');
    return count;
  }
  async function spring(x, y, signal) {
    const { data, headers } = await post(`/api/spring?x=${x}&y=${y}`, signal);
    const count = parsePatch(data);
    // Remove old plants immediately. Generation zero stays bare; banks recruit at growth zero.
    const empty = new Uint32Array(4), fireWords = words(fireState, COUNT);
    for (const slot of words(patchSlots, count)) {
      device.queue.writeBuffer(active, slot * 16, empty);
      if (!fireWords[slot]) continue;
      fireWords[slot] = 0;
      write(fire, fireState + slot * 4, 4, slot * 4);
    }
    publishPatch(count, headers);
  }
  function breed(x, y, radius) {
    closePlate();
    return runStream(signal => enqueue(async () => {
      const garden = await post(`/api/breed?x=${x}&y=${y}&radius=${radius}`, signal);
      const focus = garden.headers.get('X-Breed-Focus') || 'brushed flora';
      message(`Evolving 524,288 descendants from ${focus}…`);
      clearFire();
      await queueGenomes(garden, signal, total, false, [x, y, 1, wind()]);
      pace();
    }, signal));
  }

  function temperature() {
    $('temperature').value = `${climate.valueAsNumber > 0 ? '+' : ''}${climate.value} °C`;
  }
  function applyEvent({ kind, param, x, y }) {
    if (kind === 1) {
      // Quantize the 0.26 s orb flight to the same clock for live and replayed throws.
      flights = [...flights, { tick: ecoTick + 3, x, y, radius: param || 6 }];
      return;
    }
    if (kind === 2) return enqueue(signal => spring(x, y, signal));
    if (kind === 3) return breed(x, y, param || 26);
    if (kind === 4) {
      climate.value = (param - 10) / 10;
      conditions.set('climate', climate.value);
      temperature();
    } else {
      modes[param].checked = true;
      conditions.set('mode', modes[param].value);
    }
    return runStream(signal => enqueue(async () => {
      const garden = await post(`/api/evolve?${conditions}&retrain=${Number(kind === 5)}`, signal);
      clearFire();
      await queueGenomes(garden, signal);
    }, signal));
  }
  async function ecosystem(signal) {
    const f = floats(frameOut, frameLen / 4), pitch = f[2];
    const cx = f[18] + f[0] / pitch, cy = f[19] + f[1] / pitch;
    const vw = WIDTH / pitch, vh = HEIGHT / pitch;
    const lx = cx + (f[16] - 0.5) * vw, ly = cy + (f[17] - 0.5) * vh;
    const la = words(frameOut + 48, 1)[0], w = wind();
    const result = await post(`/api/eco/step?tick=${ecoTick}&wx=${1.1*w}&wy=${0.18*w}&la=${la}&lx=${lx}&ly=${ly}`, signal);
    if (!result) { available = false; return; }
    const { patch, fauna, seeds, birds, ground, stats } = result.data;
    if (birds.byteLength !== birdsGpu.size) throw new Error('Incomplete bird records');
    const count = parsePatch(patch);
    if (count !== stats[0]) throw new Error('Incomplete ecosystem patch');
    const fireWords = words(fireState, COUNT);
    for (const slot of words(patchSlots, count)) {
      // Clear the death bit on cooling ash and mark local replacements for senescence.
      fireWords[slot] = (fireWords[slot] & ~0x01000000) | 0x02000000;
      write(fire, fireState + slot * 4, 4, slot * 4);
    }
    publishPatch(count, result.headers);
    if (ground) device.queue.writeBuffer(groundField, 0, ground);
    device.queue.writeBuffer(faunaGpu, 0, fauna);
    device.queue.writeBuffer(seedsGpu, 0, seeds);
    device.queue.writeBuffer(birdsGpu, 0, birds);
    lastEcoTime = performance.now();
    living = true;
    if (ecoTick % 2 === 0 && !sound.isMuted()) {
      const metrics = await post(`/api/sound/metrics?cx=${cx}&cy=${cy}&vw=${vw}&vh=${vh}&wind=${4.5 * w}`, signal);
      sound.update(metrics.data);
    }
  }
  async function dispatchEvents(signal) {
    while (queued.length) {
      const [event, ...rest] = queued;
      queued = rest;
      await applyEvent(event);
      signal.throwIfAborted();
    }
    while (flights.length && flights[0].tick <= ecoTick) {
      const [impact, ...rest] = flights;
      flights = rest;
      await ignite(impact.x, impact.y, impact.radius);
      signal.throwIfAborted();
    }
  }
  async function simulate(signal) {
    if (!halfTick) await dispatchEvents(signal);
    signal.throwIfAborted();
    if (!shouldRun()) return;
    halfTick = !halfTick;
    if (!halfTick) ecoTick++;
    await enqueue(async () => {
      if (burning) await fireUpdate(`/api/fire/step?dt=0.05&windX=${1.1*wind()}&windY=${0.18*wind()}`, signal);
      if (!halfTick && available) await ecosystem(signal);
    }, signal);
  }
  function advance(time) {
    if (!ready || simBusy || time < simDue) return;
    simBusy = true;
    simDue = (time - simDue > 100 ? time : simDue) + 50;
    const { signal } = session;
    simulate(signal).catch(error => {
      if (!signal.aborted) {
        ready = false;
        message(`${error.message}. Select Grow to retry.`);
      }
    }).finally(() => { simBusy = false; });
  }

  const resize = new ResizeObserver(([{ contentRect: { width, height } }]) => {
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio, device.limits.maxTextureDimension2D / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    wasm.bg_set_viewport(...state, width, height, canvas.width, canvas.height, ratio);
  });
  window.addEventListener('pointerdown', () => sound.unlock(), { passive: true });
  resize.observe(canvas);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    pick++;
    const before = revision();
    wasm.bg_wheel(...state, event.deltaY, event.deltaMode, event.offsetX, event.offsetY);
    if (before !== revision()) closePlate();
  }, { passive: false });
  const touches = new Map();
  let pinching = false, pinchDist = 0;
  const pinchMeasure = () => {
    const [a, b] = [...touches.values()];
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  canvas.addEventListener('gesturestart', event => event.preventDefault());
  canvas.addEventListener('gesturechange', event => event.preventDefault());
  canvas.onpointerdown = event => {
    if (event.pointerType === 'touch') {
      sound.unlock();
      pick++;
      field(false);
      explain(false);
      try { canvas.setPointerCapture(event.pointerId); } catch {}
      touches.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
      if (touches.size === 1 && !pinching) {
        wasm.bg_pointer_down(...state, event.offsetX, event.offsetY);
      } else if (touches.size >= 2) {
        if (!pinching) {
          pinching = true;
          canvas.classList.remove('dragging');
          wasm.bg_pointer_up(...state, -1, -1, hitOut, 3);
          closePlate();
        }
        pinchDist = pinchMeasure().dist;
      }
      return;
    }
    if (!event.isPrimary || event.button !== 0) return;
    sound.unlock();
    pick++;
    field(false);
    explain(false);
    canvas.setPointerCapture(event.pointerId);
    wasm.bg_pointer_down(...state, event.offsetX, event.offsetY);
  };
  canvas.onpointermove = event => {
    if (event.pointerType === 'touch') {
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, { x: event.offsetX, y: event.offsetY });
      if (touches.size >= 2) {
        const { dist, mx, my } = pinchMeasure();
        if (dist > 4 && pinchDist > 4) {
          pick++;
          const before = revision();
          wasm.bg_wheel(...state, -260 * Math.log2(dist / pinchDist), 0, mx, my);
          if (before !== revision()) closePlate();
        }
        pinchDist = dist;
      } else if (!pinching) {
        const pan = wasm.bg_pointer_move(...state, event.offsetX, event.offsetY);
        canvas.classList.toggle('dragging', pan === 1);
      }
      return;
    }
    if (!event.isPrimary) return;
    const pan = wasm.bg_pointer_move(...state, event.offsetX, event.offsetY);
    canvas.classList.toggle('dragging', pan === 1);
  };
  function release(x, y) {
    canvas.classList.remove('dragging');
    const action = wasm.bg_pointer_up(...state, x, y, hitOut, 3);
    if (action === 1) {
      const [u, v] = floats(hitOut, 3);
      inspect(u, v).catch(error => message(error.message));
    } else if (action >= 2 && action <= 4) {
      const [x, y, radius] = floats(hitOut, 3);
      interact(action - 1, action === 3 ? 0 : radius, x, y);
    }
  }
  canvas.onpointerup = event => {
    if (event.pointerType === 'touch') {
      const had = touches.delete(event.pointerId);
      if (touches.size >= 2) pinchDist = pinchMeasure().dist;
      else if (touches.size === 0) {
        const wasPinch = pinching;
        pinching = false;
        pinchDist = 0;
        if (had && !wasPinch) release(event.offsetX, event.offsetY);
      }
      return;
    }
    if (canvas.hasPointerCapture(event.pointerId)) release(event.offsetX, event.offsetY);
  };
  canvas.onpointercancel = event => {
    if (event.pointerType === 'touch') {
      touches.delete(event.pointerId);
      if (touches.size === 0) {
        pinching = false;
        pinchDist = 0;
        wasm.bg_pointer_up(...state, -1, -1, hitOut, 3);
      }
      return;
    }
    if (event.isPrimary) release(-1, -1);
  };
  const tools = [...$('tools').children];
  function selectTool(index) {
    if (tools[index].ariaPressed !== 'true') closePlate();
    wasm.bg_set_tool(...state, index);
    for (const [i, button] of tools.entries()) {
      button.ariaPressed = String(i === index);
      button.tabIndex = i === index ? 0 : -1;
    }
  }
  for (const [i, button] of tools.entries()) button.onclick = () => selectTool(i);
  $('tools').onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = (tools.indexOf(event.target) + delta + tools.length) % tools.length;
    selectTool(next);
    tools[next].focus();
  };
  selectTool(0);
  $('grow').onclick = () => { field(false); explain(false); grow(); };
  $('ecology-toggle').onclick = () => field(ecology.hidden);
  ecology.querySelector('.close').onclick = () => { field(false); $('ecology-toggle').focus(); };
  $('about-toggle').onclick = () => explain(about.hidden);
  about.querySelector('.close').onclick = () => { explain(false); $('about-toggle').focus(); };
  $('wind').onclick = () => {
    const enabled = $('wind').ariaPressed !== 'true';
    $('wind').ariaPressed = String(enabled);
    wasm.bg_set_wind(...state, Number(enabled));
  };
  $('turbo').onclick = () => {
    if ($('turbo').ariaPressed === 'true') return cancel();
    runStream(async signal => {
      $('turbo').ariaPressed = 'true';
      while (!signal.aborted) await enqueue(async () => {
        const garden = await post('/api/burst', signal);
        clearFire();
        await queueGenomes(garden, signal);
      }, signal);
    });
  };
  ecology.onchange = ({ target }) => {
    if (target.name === 'mode') interact(5, modes.indexOf(target));
    if (target.name === 'pace' && !wave) pace();
  };
  climate.oninput = () => {
    temperature();
    clearTimeout(debounce);
    const param = (climate.valueAsNumber + 1) * 10;
    debounce = setTimeout(() => interact(4, param), 220);
  };
  $('mute').onclick = () => {
    sound.setMuted(!sound.isMuted());
    sound.unlock();
    $('mute').setAttribute('aria-pressed', String(sound.isMuted()));
    $('mute').title = sound.isMuted() ? 'Unmute sound (M)' : 'Mute sound (M)';
  };
  $('warm').onclick = () => { climate.value = 2; climate.oninput(); };
  $('grow').disabled = $('ecology-toggle').disabled = false;
  window.addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    sound.unlock();
    const key = event.key.toLowerCase();
    if (/^[1-4]$/.test(key)) return selectTool(Number(key) - 1);
    if (key === 'r') $('grow').click();
    else if (key === 'm') $('mute').click();
    else if (key === 'h') { pick++; document.body.classList.toggle('expanded'); }
    else if (key === 'escape') {
      if (!plate.hidden) closePlate();
      else if (!ecology.hidden) field(false);
      else if (!about.hidden) explain(false);
      else { pick++; document.body.classList.remove('expanded'); }
    } else if (key === '0') {
      closePlate();
      field(false);
      explain(false);
      wasm.bg_reset_view(...state);
    } else if (key === 'enter' && event.target === canvas) {
      const x = canvas.clientWidth / 2, y = canvas.clientHeight / 2;
      wasm.bg_pointer_down(...state, x, y);
      release(x, y);
    } else return;
    canvas.focus({ preventScroll: true });
  });

  let previous, request = 0, focused = document.hasFocus(), dead = false;
  const shouldRun = () => !dead && !document.hidden && focused;
  function pauseLoop() {
    sound.pause();
    if (!request) return;
    cancelAnimationFrame(request);
    request = 0;
    previous = undefined;
  }
  function resumeLoop() {
    if (!shouldRun() || request) return;
    sound.resume();
    simDue = performance.now();
    previous = undefined;
    request = requestAnimationFrame(tick);
  }
  function tick(time) {
    request = 0;
    if (!shouldRun()) return;
    if (upload) stageChunk();
    const dt = (time - (previous ?? time)) / 1000;
    previous = time;
    const flags = wasm.bg_tick(...state, dt, time / 1000, frameOut, frameLen, placementOut, 4, eventOut, eventLen);
    draw(time);
    if (flags & 8) {
      wave?.resolve();
      wave = null;
    }
    advance(time);
    if (shouldRun()) request = requestAnimationFrame(tick);
  }
  document.addEventListener('visibilitychange', () => document.hidden ? pauseLoop() : resumeLoop());
  window.addEventListener('blur', () => { focused = false; pauseLoop(); });
  window.addEventListener('focus', () => { focused = true; resumeLoop(); });
  device.lost.then(info => {
    if (info.reason === 'destroyed') return;
    dead = true;
    pauseLoop();
    stopSession();
    sound.destroy();
    engine.destroy();
    message(`WebGPU device lost: ${info.message}. Reload to retry.`);
  });
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    dead = true;
    pauseLoop();
    stopSession();
    sound.destroy();
    engine.destroy();
    resize.disconnect();
    device.destroy();
  });
  resumeLoop();
  grow();
}

boot().catch(error => message(`Transect unavailable: ${error.message}. Reload to retry.`));
