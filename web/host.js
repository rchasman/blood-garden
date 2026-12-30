const WIDTH = 1280, HEIGHT = 720, COUNT = 524288;
const $ = id => document.getElementById(id);
const canvas = $('garden-canvas'), plate = $('plate'), ecology = $('ecology'), about = $('about');
let messageTimer;
const message = (text, duration) => {
  clearTimeout(messageTimer);
  if (duration) messageTimer = setTimeout(() => message(''), duration);
  $('message').textContent = text;
  $('message').hidden = !text;
};

async function loadClient() {
  const response = await fetch('/blood_client.wasm?v=10');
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
        seeds: Float32Array.from(data.seeds),
        ground: data.ground && Uint8Array.from(data.ground) }, headers: response.headers };
    }
    return { data, headers: response.headers };
  }
  const data = await response.arrayBuffer();
  signal.throwIfAborted();
  return { data, headers: response.headers };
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
  function createUiState() {
    const size = wasm.bg_ui_state_size();
    const ui = [alloc(size), size];
    wasm.bg_ui_init(...ui);
    return ui;
  }
  const uiState = createUiState(), earlyActions = createUiState();
  const pickBuf = alloc(25 * 4), svgOut = alloc(512), tapeScanBuf = alloc(24 * 16), queueOut = alloc(16);
  const eventLen = 25, eventOut = alloc(eventLen * 4);
  const hitOut = alloc(12), paletteRgba = alloc(512), ramps = alloc(128), noiseOut = alloc(16384);
  const fireState = alloc(COUNT * 4), patchSlots = alloc(COUNT * 4), patchGenomes = alloc(COUNT * 16);
  const cmdOut = alloc(64 * 4), dirtyOut = alloc(8), clockOut = alloc(8);
  const chunkOut = alloc(8), waveOut = alloc(8), readingsOut = alloc(256);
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
  const jobs = buffer('Jobs', 32 + COUNT * 8 + 65536 * 4);
  const tags = buffer('Atlas tags', 698880 * 8);
  const prepared = buffer('Prepared dispatches', 48);
  const indirect = buffer('Dispatches', prepared.size, B.COPY_DST | B.INDIRECT);
  const atlas = texture('Material plates', [4096, 2048, 6], 'r32uint', '2d-array');
  const visibility = buffer('Visibility', WIDTH * HEIGHT * 4);
  const fire = buffer('fireState', COUNT * 4);
  const patchCapacity = 28000;
  const patchSlotsGpu = buffer('patchSlots', patchCapacity * 4);
  const patchGenomesGpu = buffer('patchGenomes', patchCapacity * 16);
  const scatterMeta = buffer('scatterMeta', 16, uniform);
  const groundField = buffer('groundField', COUNT * 4);
  const faunaGpu = buffer('fauna', 4096 * 32), seedsGpu = buffer('seeds', 4096 * 32);
  const ecoUniform = buffer('ecoUniform', 16, uniform);
  const ecoFrame = new Float32Array(4);
  const defaultGroundPtr = alloc(COUNT * 4);
  wasm.bg_fill_default_ground(defaultGroundPtr, COUNT);
  const noise = buffer('Stipple', 4096 * 4, uniform);
  const inks = buffer('Inks', 640, uniform);
  const resolved = buffer('Virtual canvas', WIDTH * HEIGHT * 4);
  const faunaGroup = [frame, faunaGpu, seedsGpu, ecoUniform, resolved];
  const placement = buffer('Placement', 16, uniform);
  // Binding numbers mirror common.wgsl. Each auto layout sees just the
  // resources statically referenced by that particular entry point.
  const bindings = [frame, active, checkpoints[0], buffer('plantState', COUNT * 16),
    buffer('Views', COUNT * 32), jobs, tags, prepared, atlas, atlas, visibility,
    noise, inks, resolved, fire, buffer('springState', (COUNT + 1) * 8), groundField,
    patchSlotsGpu, patchGenomesGpu, scatterMeta, ...checkpoints];
  const write = (target, ptr, size, offset = 0) =>
    device.queue.writeBuffer(target, offset, wasm.memory.buffer, ptr, size);
  write(inks, paletteRgba, 512);
  write(inks, ramps, 128, 512);
  write(noise, noiseOut, 16384);

  const passes = {};
  async function compute(op, module, entryPoint, indices, resources = bindings) {
    const pipeline = await device.createComputePipelineAsync({ label: entryPoint, layout: 'auto',
      compute: { module, entryPoint } });
    const bind = checkpoint => device.createBindGroup({ label: entryPoint, layout: pipeline.getBindGroupLayout(0),
      entries: indices.map(binding => {
        const b = binding === 2 && checkpoint ? checkpoint : resources[binding];
        return { binding, resource: b === atlas ? b : { buffer: b } };
      }) });
    const groups = resources === bindings && indices.includes(2) ? checkpoints.map(bind) : [bind()];
    passes[op] = { pipeline, groups, label: entryPoint };
  }
  device.pushErrorScope('validation');
  await Promise.all([
    compute(3, modules.cull_recruit, 'cullRecruit', [0,1,2,3,4,5,6,14,15]),
    compute(4, modules.cull_recruit, 'prepareDispatch', [0,5,7,15]),
    compute(5, modules.bake_atlas, 'bakeAtlas', [0,1,4,5,8]),
    compute(6, modules.splat_vis, 'splatOverview', [0,4,5,10]),
    compute(7, modules.splat_vis, 'splatTiles', [0,1,4,5,9,10]),
    compute('canopy', modules.splat_vis, 'splatCanopy', [0,1,4,5,9,10]),
    compute('scatter', modules.splat_vis, 'scatterPatch', [1,17,18,19,20,21]),
    compute(8, modules.resolve_dither, 'resolveDither', [0,1,2,4,5,9,10,11,12,13,14,16]),
    compute(9, modules.fauna_seeds, 'faunaSeeds', [0,1,2,3,4], faunaGroup),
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

  const west = $('elev-west'), east = $('elev-east');
  const coast = west.textContent, alpine = east.textContent;
  function metres(x) {
    const elevation = 2400 * Math.max(0, Math.min(1023, x)) / 1023;
    return Math.round(elevation / 50) * 50;
  }
  const approximate = height => `≈ ${height.toLocaleString('en-US')} m`;
  let lastWest, lastEast;
  function updateElevation() {
    const f = floats(frameOut, 20), [origin, , scale] = floats(placementOut, 3);
    // Match the blit's crop of the virtual canvas on tall and wide screens.
    const worldX = pixel => f[18] + (f[0] + (pixel - origin) / scale - WIDTH / 2) / f[2];
    const left = worldX(0), right = worldX(canvas.width);
    const overview = left <= 25 && right >= 998;
    const low = overview ? null : metres(left), high = overview ? null : metres(right);
    if (low !== lastWest) west.textContent = overview ? coast : approximate(low);
    if (high !== lastEast) east.textContent = overview ? alpine : approximate(high);
    lastWest = low;
    lastEast = high;
  }

  let lastEcoTime = 0;
  function draw(now) {
    ecoFrame[0] = Math.max(0, Math.min(1, (now - lastEcoTime) / 100));
    ecoFrame[1] = now / 1000;
    device.queue.writeBuffer(ecoUniform, 0, ecoFrame);
    write(frame, frameOut, frameLen);
    write(placement, placementOut, 16);
    const encoder = device.createCommandEncoder();
    const n = wasm.bg_gpu_plan_frame(...state, frameOut, frameLen, cmdOut, 64);
    const commands = words(cmdOut, n * 4);
    for (let i = 0; i < commands.length; i += 4) {
      const [op, a, b, c] = commands.subarray(i, i + 4);
      switch (op) {
        case 1: encoder.clearBuffer(jobs, 0, 32); break;
        case 2: encoder.clearBuffer(visibility); break;
        case 3: case 4: case 5: case 6: case 7: case 8: case 9: {
          if (op === 5) encoder.copyBufferToBuffer(prepared, 0, indirect, 0, prepared.size);
          const { pipeline, groups, label } = passes[op];
          const pass = encoder.beginComputePass({ label });
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, groups[published] ?? groups[0]);
          // The cull shader has twice as many lanes per group as the plan's overview grid.
          if (op === 3) pass.dispatchWorkgroups(a / 2, b, c);
          else if (op >= 5 && op <= 7) pass.dispatchWorkgroupsIndirect(indirect, a);
          else pass.dispatchWorkgroups(a, b, c);
          if (op === 7) {
            pass.setPipeline(passes.canopy.pipeline);
            pass.setBindGroup(0, passes.canopy.groups[0]);
            pass.dispatchWorkgroupsIndirect(indirect, 36);
          }
          pass.end();
          break;
        }
        case 10: {
          const pass = encoder.beginRenderPass({ colorAttachments: [{
            view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
          }] });
          pass.setPipeline(blit);
          pass.setBindGroup(0, blitGroup);
          pass.draw(a);
          pass.end();
          break;
        }
        default: throw new Error(`Invalid GPU command ${op}`);
      }
    }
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
      bytes(pickBuf, w * h * 4).set(new Uint8Array(staging.getMappedRange()));
      return wasm.bg_pick_nearest(pickBuf, w * h, w, h, x0, y0, u, v);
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
    plate.innerHTML = decoder.decode(bytes(htmlOut, length));
    plate.querySelector('.close').onclick = () => { closePlate(); canvas.focus(); };
    wasm.bg_select_slot(...state, slot, 1);
    selected = slot;
    plate.hidden = false;
    plate.scrollTop = 0;
  }

  const total = wasm.bg_grow_step(9);
  const decoder = new TextDecoder();
  const plot = (id, length) => $(id).querySelector('polyline').setAttribute('points', decoder.decode(bytes(svgOut, length)));
  let fade;
  function updateReadings(headers, id) {
    const number = key => Number(headers?.get(key) ?? 0);
    const rate = number('X-Tok-Per-Sec'), loss = number('X-Loss');
    const length = wasm.bg_format_readings(rate, number('X-Total-Tokens'), number('X-Alive-Plants'),
      number('X-Step'), total, loss, climate.valueAsNumber, readingsOut, 256);
    const [speed, tokens, alive, step, temperature] = decoder.decode(bytes(readingsOut, length)).split('\0');
    $('temperature').value = temperature;
    if (!headers) return;
    if (headers.has('X-Epoch')) epoch = number('X-Epoch');
    if (headers.has('X-Alive-Plants')) $('alive').textContent = alive;
    if (headers.has('X-Total-Tokens')) $('tokens').textContent = tokens;
    if (speed) {
      $('speed').textContent = speed;
      plot('scope', wasm.bg_record_rate(...uiState, rate, svgOut, 512));
    }
    if (id === undefined) return;
    $('step').textContent = step;
    plot('sparkline', wasm.bg_record_loss(...uiState, loss, Number(id === 0), svgOut, 512));
  }
  function tape(ptr, size) {
    const length = wasm.bg_sample_tape(ptr, size, ...uiState, tapeOut, 96);
    if (!length) return;
    $('tape').textContent = decoder.decode(bytes(tapeOut, length));
    $('tape').classList.add('live');
    clearTimeout(fade);
    fade = setTimeout(() => $('tape').classList.remove('live'), 1400);
  }

  let stream, debounce, upload, wave, prefetched;
  let session = new AbortController(), pending = Promise.resolve();
  let living = false, available = true, ready = false, burning = false;
  let rivers = false;
  let seeded = false;
  let simBusy = false;
  const wind = () => Number($('wind').ariaPressed === 'true');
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
    rivers = false;
    seeded = false;
    ready = false;
    cancel();
  }
  const snap = ecology.querySelector('[value=snap]');
  const pace = () => wasm.bg_set_turnover(...state, snap.checked ? 2 : 0);
  function cancel() {
    stream?.abort();
    upload?.reject(stream.signal.reason);
    wave?.reject(stream.signal.reason);
    upload = wave = prefetched = null;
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
  function queueGenomes({ data, headers }, signal, id) {
    signal.throwIfAborted();
    if (data.byteLength !== COUNT * 16) throw new Error('Incomplete garden record');
    wasm.bg_set_uploading(...state, 1);
    return new Promise((resolve, reject) => {
      upload = { data, headers, id, offset: 0, resolve, reject };
    });
  }
  function playWave(id) {
    wasm.bg_wave_params(id, waveOut, 2);
    wasm.bg_play_wave(...state, id, ...floats(waveOut, 2));
  }
  function stageChunk() {
    const { data, headers, id, offset } = upload;
    const done = wasm.bg_chunk_step(offset, data.byteLength, chunkOut, 2);
    const [chunk, next] = words(chunkOut, 2);
    device.queue.writeBuffer(checkpoints[1 - published], offset, data, offset, chunk);
    upload.offset = next;
    if (!done) return;
    published ^= 1;
    wasm.bg_set_uploading(...state, 0);
    $('training').hidden = id === undefined;
    updateReadings(headers, id);
    const sample = bytes(tapeScanBuf, 24 * 16);
    for (let i = 0; i < 24; i++) {
      sample.set(new Uint8Array(data, Math.floor(i * COUNT / 24) * 16, 16), i * 16);
    }
    tape(tapeScanBuf, sample.length);
    if (id === undefined) {
      if (!snap.checked) playWave(total);
      upload.resolve();
    } else {
      message(id === 0 ? 'Step 0 · Bare soil' : '');
      playWave(id);
      wasm.bg_set_turnover(...state, 3);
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
    living = false;
    wasm.bg_sim_clock(...uiState, 0, 1, clockOut, 2);
    wasm.bg_clear_queues(...uiState);
    wasm.bg_clear_queues(...earlyActions);
    $('turbo').disabled = true;
    climate.value = 0;
    updateReadings();
    modes[0].checked = true;
    conditions.set('mode', modes[0].value);
    conditions.set('climate', climate.value);
    write(groundField, defaultGroundPtr, COUNT * 4);
    const empty = new Uint8Array(faunaGpu.size);
    device.queue.writeBuffer(faunaGpu, 0, empty);
    device.queue.writeBuffer(seedsGpu, 0, empty);
    return runStream(async signal => {
      clearFire();
      closePlate();
      message('Preparing bare soil…');
      let current = await post(`/api/grow/start?${conditions}`, signal);
      signal.throwIfAborted();
      seeded = true;
      for (let i = 0; ; i++) {
        const id = wasm.bg_grow_step(i), next = wasm.bg_grow_step(i + 1) >>> 0;
        const display = queueGenomes(current, signal, id);
        if (next === 0xffffffff) {
          await display;
          break;
        }
        const url = `/api/grow/step?steps=${next - id}&final=${Number(next === total)}`;
        const nextGarden = post(url, signal).then(garden => {
          signal.throwIfAborted();
          prefetched = garden.data;
          return garden;
        });
        [current] = await Promise.all([nextGarden, display]);
        prefetched = null;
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
  function uploadFire(min, max) {
    if (min <= max) write(fire, fireState + min * 4, (max - min + 1) * 4, min * 4);
  }
  // Keep not-yet-uploaded rows and the checkpoint waiting behind a wave in sync with the GPU.
  function patchSource(data, count) {
    const dst = new Uint32Array(data), slots = words(patchSlots, count), src = words(patchGenomes, count * 4);
    for (let i = 0; i < count; i++) {
      const at = slots[i] * 4;
      dst[at] = src[i * 4];
      dst[at + 1] = src[i * 4 + 1];
      dst[at + 2] = src[i * 4 + 2];
      dst[at + 3] = src[i * 4 + 3];
    }
  }
  const pendingCauses = [];
  function publishPatch(count, headers, mode) {
    if (count > patchCapacity) throw new Error('Garden patch exceeds GPU capacity');
    if (mode !== undefined && wasm.bg_apply_patch_flags(patchSlots, count, count, mode, fireState, COUNT, dirtyOut, 2)) {
      uploadFire(...words(dirtyOut, 2));
      pendingCauses.push(words(patchSlots, count).slice());
    }
    if (count) {
      if (upload) patchSource(upload.data, count);
      if (prefetched) patchSource(prefetched, count);
      write(patchSlotsGpu, patchSlots, count * 4);
      write(patchGenomesGpu, patchGenomes, count * 16);
      device.queue.writeBuffer(scatterMeta, 0, new Uint32Array([count, 0, published, Number(!!upload)]));
      const encoder = device.createCommandEncoder();
      const { label, pipeline, groups } = passes.scatter;
      const pass = encoder.beginComputePass({ label });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, groups[0]);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
      pass.end();
      device.queue.submit([encoder.finish()]);
      tape(patchGenomes, count * 16);
    }
    updateReadings(headers);
  }
  async function fireUpdate(url, signal) {
    const { data, headers } = await post(url, signal);
    if (!wasm.bg_parse_fire(...packet(data), fireState, COUNT, ...records, fireSummary, 5)) {
      throw new Error('Invalid fire packet');
    }
    const [, count, remaining, min, max] = words(fireSummary, 5);
    uploadFire(min, max);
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
  async function riverUpdate(url, signal) {
    const { data, headers } = await post(url, signal);
    publishPatch(parsePatch(data), headers, 1);
    rivers = Number(headers.get('X-Rivers')) > 0;
    if (headers.get('X-Ground-Sync') === '1') {
      const { data: ground } = await post('/api/ground', signal);
      if (ground.byteLength !== groundField.size) throw new Error('Incomplete ground field');
      device.queue.writeBuffer(groundField, 0, ground);
    }
  }
  function spring(point, signal) {
    return riverUpdate(`/api/spring?x=${point.x}&y=${point.y}`, signal);
  }
  function breed(x, y, radius) {
    closePlate();
    return enqueue(async signal => {
      const { data, headers } = await post(`/api/breed?x=${x}&y=${y}&radius=${radius}`, signal);
      const focus = headers.get('X-Breed-Focus') || 'local flora';
      publishPatch(parsePatch(data), headers, 0);
      message(`Bred local patch from ${focus}`, 2200);
    });
  }

  async function replaceGarden(url, signal) {
    // Serialize the response, but let tools run while the new checkpoint uploads.
    const { display } = await enqueue(async () => {
      const garden = await post(url, signal);
      signal.throwIfAborted();
      clearFire();
      return { display: queueGenomes(garden, signal) };
    }, signal);
    await display;
  }
  function applyEvent(kind, param, x, y) {
    if (kind === 1) {
      // Quantize the 0.26 s orb flight to the same clock for live and replayed throws.
      wasm.bg_queue_flight(...uiState, words(clockOut, 1)[0] + 3, param || 6, x, y);
      return;
    }
    if (kind === 2) return enqueue(signal => spring({ x, y }, signal));
    if (kind === 3) return breed(x, y, param);
    if (kind === 4) {
      climate.value = (param - 10) / 10;
      conditions.set('climate', climate.value);
      updateReadings();
    } else {
      modes[param].checked = true;
      conditions.set('mode', modes[param].value);
    }
    return runStream(signal => replaceGarden(`/api/evolve?${conditions}&retrain=${Number(kind === 5)}`, signal));
  }
  async function ecosystem(signal) {
    const f = floats(frameOut, frameLen / 4), pitch = f[2];
    const cx = f[18] + f[0] / pitch, cy = f[19] + f[1] / pitch;
    const vw = WIDTH / pitch, vh = HEIGHT / pitch;
    const lx = cx + (f[16] - 0.5) * vw, ly = cy + (f[17] - 0.5) * vh;
    const la = words(frameOut + 48, 1)[0], w = wind();
    const result = await post(`/api/eco/step?tick=${words(clockOut, 1)[0]}&wx=${1.1*w}&wy=${0.18*w}&la=${la}&lx=${lx}&ly=${ly}`, signal);
    if (!result) { available = false; return; }
    const { patch, fauna, seeds, ground, stats } = result.data;
    const count = parsePatch(patch);
    if (count !== stats[0]) throw new Error('Incomplete ecosystem patch');
    publishPatch(count, result.headers, 0);
    if (ground) device.queue.writeBuffer(groundField, 0, ground);
    device.queue.writeBuffer(faunaGpu, 0, fauna);
    device.queue.writeBuffer(seedsGpu, 0, seeds);
    lastEcoTime = performance.now();
    living = true;
  }
  async function simulate(signal, flags) {
    while (ready && wasm.bg_pop_action(...uiState, queueOut, 4)) {
      await applyEvent(...words(queueOut, 4));
      signal.throwIfAborted();
    }
    if (!shouldRun()) return;
    await enqueue(async () => {
      if ((flags & 2) && burning) await fireUpdate(`/api/fire/step?dt=0.05&windX=${1.1*wind()}&windY=${0.18*wind()}`, signal);
      if ((flags & 2) && rivers) await riverUpdate('/api/river/step?dt=0.05', signal);
      if ((flags & 4) && ready && available) await ecosystem(signal);
    }, signal);
  }
  function advance(time) {
    if (!seeded) return;
    const flags = wasm.bg_sim_clock(...uiState, time, 0, clockOut, 2);
    // Tool input follows the frame clock, independent of uploads and turnover waves.
    while (wasm.bg_pop_action(...earlyActions, queueOut, 4)) applyEvent(...words(queueOut, 4));
    while (wasm.bg_pop_flight(...uiState, words(clockOut, 1)[0], queueOut, 3)) ignite(...words(queueOut, 3));
    if (!flags || simBusy) return;
    simBusy = true;
    const { signal } = session;
    simulate(signal, flags).catch(error => {
      if (!signal.aborted) {
        stopSession();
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
  resize.observe(canvas);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    pick++;
    const before = revision();
    wasm.bg_wheel(...state, event.deltaY, event.deltaMode, event.offsetX, event.offsetY);
    if (before !== revision()) closePlate();
  }, { passive: false });
  canvas.addEventListener('gesturestart', event => event.preventDefault());
  canvas.addEventListener('gesturechange', event => event.preventDefault());
  canvas.onpointerdown = ({ pointerType, pointerId, isPrimary, button, offsetX, offsetY }) => {
    if (pointerType !== 'touch' && (!isPrimary || button !== 0)) return;
    pick++;
    field(false);
    explain(false);
    try { canvas.setPointerCapture(pointerId); } catch {}
    if (pointerType !== 'touch') return wasm.bg_pointer_down(...state, offsetX, offsetY);
    if (wasm.bg_touch_down(...state, ...uiState, pointerId, offsetX, offsetY) & 1) {
      canvas.classList.remove('dragging');
      closePlate();
    }
  };
  canvas.onpointermove = ({ pointerType, pointerId, isPrimary, offsetX, offsetY }) => {
    if (pointerType !== 'touch' && !isPrimary) return;
    const flags = pointerType === 'touch'
      ? wasm.bg_touch_move(...state, ...uiState, pointerId, offsetX, offsetY)
      : wasm.bg_pointer_move(...state, offsetX, offsetY);
    canvas.classList.toggle('dragging', Boolean(flags & 1));
    if (flags & 2) closePlate();
  };
  function release(action) {
    canvas.classList.remove('dragging');
    if (action === 1) {
      const [u, v] = floats(hitOut, 3);
      inspect(u, v).catch(error => message(error.message));
    } else if (action >= 2 && action <= 4) {
      const [x, y, radius] = floats(hitOut, 3);
      // Spring and Fireball can bypass Breed and changes that restart training.
      const queue = action === 4 ? uiState : earlyActions;
      wasm.bg_queue_action(...queue, action - 1, action === 3 ? 0 : Math.round(radius), x, y);
    }
  }
  canvas.onpointerup = ({ pointerType, pointerId, offsetX, offsetY }) => {
    if (pointerType === 'touch') release(wasm.bg_touch_up(...state, ...uiState, pointerId, offsetX, offsetY, hitOut, 3));
    else if (canvas.hasPointerCapture(pointerId)) release(wasm.bg_pointer_up(...state, offsetX, offsetY, hitOut, 3));
  };
  canvas.onpointercancel = ({ pointerType, pointerId, isPrimary }) => {
    if (pointerType === 'touch') {
      wasm.bg_touch_cancel(...state, ...uiState, pointerId);
      canvas.classList.remove('dragging');
    } else if (isPrimary) release(wasm.bg_pointer_up(...state, -1, -1, hitOut, 3));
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
      while (!signal.aborted) await replaceGarden('/api/burst', signal);
    });
  };
  ecology.onchange = ({ target }) => {
    if (target.name === 'mode') wasm.bg_queue_action(...uiState, 5, modes.indexOf(target), 0, 0);
    if (target.name === 'pace' && !wave) pace();
  };
  climate.oninput = () => {
    updateReadings();
    clearTimeout(debounce);
    const param = (climate.valueAsNumber + 1) * 10;
    debounce = setTimeout(() => wasm.bg_queue_action(...uiState, 4, Math.round(param), 0, 0), 220);
  };
  $('warm').onclick = () => { climate.value = 2; climate.oninput(); };
  $('grow').disabled = $('ecology-toggle').disabled = false;
  window.addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    const code = event.key.length === 1 ? event.key.toLowerCase().charCodeAt(0) : { Escape: 27, Enter: 13 }[event.key];
    const command = wasm.bg_key_command(code, event.target === canvas, !plate.hidden, !ecology.hidden, !about.hidden);
    switch (command) {
      case 1: case 2: case 3: case 4: return selectTool(command - 1);
      case 5: $('grow').click(); break;
      case 6: pick++; document.body.classList.toggle('expanded'); break;
      case 7: closePlate(); break;
      case 8: field(false); break;
      case 9: explain(false); break;
      case 10: pick++; document.body.classList.remove('expanded'); break;
      case 11: closePlate(); field(false); explain(false); wasm.bg_reset_view(...state); break;
      case 12: {
        const x = canvas.clientWidth / 2, y = canvas.clientHeight / 2;
        wasm.bg_pointer_down(...state, x, y);
        release(wasm.bg_pointer_up(...state, x, y, hitOut, 3));
        break;
      }
      default: return;
    }
    canvas.focus({ preventScroll: true });
  });

  let previous, request = 0, focused = document.hasFocus(), dead = false;
  const shouldRun = () => !dead && !document.hidden && focused;
  function pauseLoop() {
    if (!request) return;
    cancelAnimationFrame(request);
    request = 0;
    previous = undefined;
  }
  function resumeLoop() {
    if (!shouldRun() || request) return;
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
    updateElevation();
    draw(time);
    // Mirror cull's one-shot flags so a later fire upload cannot replay an old patch.
    if (!upload && pendingCauses.length) {
      const fireWords = words(fireState, COUNT);
      for (const batch of pendingCauses) {
        for (const slot of batch) fireWords[slot] &= ~0x06000000;
      }
      pendingCauses.length = 0;
    }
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
    engine.destroy();
    message(`WebGPU device lost: ${info.message}. Reload to retry.`);
  });
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    dead = true;
    pauseLoop();
    stopSession();
    engine.destroy();
    resize.disconnect();
    device.destroy();
  });
  resumeLoop();
  grow();
}

boot().catch(error => message(`Transect unavailable: ${error.message}. Reload to retry.`));
