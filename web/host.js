const WIDTH = 1280, HEIGHT = 720, COUNT = 524288;
const $ = id => document.getElementById(id);
const canvas = $('garden-canvas'), plate = $('plate'), ecology = $('ecology');
const message = text => {
  $('message').textContent = text;
  $('message').hidden = !text;
};

async function loadClient() {
  const response = await fetch('/blood_client.wasm');
  if (!response.ok) throw new Error(`Blood client: HTTP ${response.status}`);
  try {
    return (await WebAssembly.instantiateStreaming(response.clone())).instance.exports;
  } catch {
    return (await WebAssembly.instantiate(await response.arrayBuffer())).instance.exports;
  }
}

async function shaders(device) {
  const names = ['common', 'cull_recruit', 'bake_atlas', 'splat_vis', 'resolve_dither', 'blit'];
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

async function boot() {
  const [wasm, adapter] = await Promise.all([loadClient(), navigator.gpu?.requestAdapter()]);
  const context = adapter && canvas.getContext('webgpu');
  if (!context) throw new Error('WebGPU is unavailable');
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
  const patchSummary = alloc(12), empireSummary = alloc(44), tapeOut = alloc(96);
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
  const habitat = buffer('Habitat', COUNT * 4);
  const fire = buffer('fireState', COUNT * 4);
  const noise = buffer('Stipple', 4096 * 4);
  const inks = buffer('Inks', 640, uniform);
  const resolved = texture('Virtual canvas', [WIDTH, HEIGHT], 'rgba8unorm', '2d');
  const placement = buffer('Placement', 16, uniform);
  // Binding numbers mirror common.wgsl. Each auto layout sees just the
  // resources statically referenced by that particular entry point.
  const bindings = [frame, active, checkpoints[0], buffer('plantState', COUNT * 16),
    buffer('Views', COUNT * 32), jobs, tags, indirect, atlas, atlas, visibility,
    habitat, noise, inks, resolved, fire];
  const write = (target, ptr, size, offset = 0) =>
    device.queue.writeBuffer(target, offset, wasm.memory.buffer, ptr, size);
  write(inks, paletteRgba, 512);
  write(inks, ramps, 128, 512);
  write(noise, noiseOut, 16384);

  const passes = {};
  async function compute(module, entryPoint, indices) {
    const pipeline = await device.createComputePipelineAsync({ label: entryPoint, layout: 'auto',
      compute: { module, entryPoint } });
    const bind = checkpoint => device.createBindGroup({ label: entryPoint, layout: pipeline.getBindGroupLayout(0),
      entries: indices.map(binding => {
        const b = binding === 2 ? checkpoint : bindings[binding];
        return { binding, resource: b === atlas || b === resolved ? b : { buffer: b } };
      }) });
    const groups = indices.includes(2) ? checkpoints.map(bind) : [bind()];
    passes[entryPoint] = { pipeline, groups };
  }
  device.pushErrorScope('validation');
  await Promise.all([
    compute(modules.cull_recruit, 'cullRecruit', [0,1,2,3,4,5,6,15]),
    compute(modules.cull_recruit, 'prepareDispatch', [0,5,7]),
    compute(modules.bake_atlas, 'bakeAtlas', [0,1,4,5,8]),
    compute(modules.splat_vis, 'splatOverview', [0,4,5,10]),
    compute(modules.splat_vis, 'splatTiles', [0,4,5,9,10]),
    compute(modules.resolve_dither, 'resolveDither', [0,1,2,4,5,9,10,11,12,13,14,15]),
  ]);
  const blit = await device.createRenderPipelineAsync({ layout: 'auto',
    vertex: { module: modules.blit, entryPoint: 'vertexMain' },
    fragment: { module: modules.blit, entryPoint: 'fragmentMain', targets: [{ format }] } });
  const blitGroup = device.createBindGroup({ layout: blit.getBindGroupLayout(0), entries: [
    { binding: 0, resource: resolved }, { binding: 1, resource: { buffer: placement } },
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

  function draw() {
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
    if (open) closePlate();
    ecology.hidden = !open;
    $('ecology-toggle').setAttribute('aria-expanded', String(open));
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
    const genome = await readAt(active, slot * 16, 16);
    if (stale()) return;
    bytes(genome16, 16).set(new Uint8Array(genome));
    const length = wasm.bg_format_specimen(genome16, 16, epoch, htmlOut, 4096);
    if (!length) return closePlate();
    field(false);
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
  let step = 0, losses = [];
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
  function telemetry(headers, growing) {
    epoch = Number(headers.get('X-Epoch'));
    step = Number(headers.get('X-Step'));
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

  async function post(url, signal) {
    const response = await fetch(url, { method: 'POST', signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`${url.split('?')[0]} returned ${response.status}`);
    const data = await response.arrayBuffer();
    signal.throwIfAborted();
    return { data, headers: response.headers };
  }

  let stream, debounce, upload, wave, growing = false;
  let session = new AbortController(), pending = Promise.resolve(), battleTimer, fireTimer;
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
    clearTimeout(battleTimer);
    battleTimer = undefined;
    clearTimeout(fireTimer);
    cancel();
  }
  const pace = () => wasm.bg_set_turnover(...state, ecology.querySelector('[value=snap]').checked ? 2 : 0);
  function cancel() {
    clearTimeout(debounce);
    stream?.abort();
    upload?.reject(stream.signal.reason);
    wave?.reject(stream.signal.reason);
    upload = wave = null;
    growing = false;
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
  function queueGenomes({ data, headers }, signal, id, training = false) {
    signal.throwIfAborted();
    if (data.byteLength !== COUNT * 16) throw new Error('Incomplete garden record');
    wasm.bg_set_uploading(...state, 1);
    return new Promise((resolve, reject) => {
      upload = { data, headers, id, training, offset: 0, resolve, reject };
    });
  }
  function stageChunk() {
    const { data, headers, id, training, offset } = upload;
    const chunk = 256 * 1024;
    device.queue.writeBuffer(checkpoints[1 - published], offset, data, offset, chunk);
    upload.offset += chunk;
    if (upload.offset !== data.byteLength) return;
    published ^= 1;
    wasm.bg_set_uploading(...state, 0);
    telemetry(headers, training);
    const garden = new Uint8Array(data);
    const start = Math.floor(Math.random() * COUNT);
    for (let i = 0; i < COUNT; i++) {
      const offset = ((start + i) % COUNT) * 16;
      if (!garden[offset + 15]) continue;
      bytes(genome16, 16).set(garden.subarray(offset, offset + 16));
      tape(genome16);
      break;
    }
    if (id === undefined) upload.resolve();
    else {
      message(id === 0 ? 'Step 0 · Bare soil' : '');
      const [span, share] = new Map([[0, [0.65, 1]], [200, [2.2, 1]], [total, [3.4, 1]]]).get(id) ?? [1.5, 0.35];
      wasm.bg_play_wave(...state, id, span, share);
      wave = { resolve: upload.resolve, reject: upload.reject };
    }
    upload = null;
  }
  const climate = $('climate'), canopy = $('canopy');
  const params = () => new URLSearchParams({ climate: climate.value, canopy: canopy.value,
    mode: ecology.querySelector('[name=mode]:checked').value });
  function clearFire() {
    clearTimeout(fireTimer);
    fireTimer = undefined;
    const cells = words(fireState, COUNT);
    for (let i = 0; i < COUNT; i++) cells[i] &= 0xfe000000;
    write(fire, fireState, COUNT * 4);
    wasm.bg_set_burning(...state, 0);
  }
  function grow() {
    stopSession();
    session = new AbortController();
    return runStream(async signal => {
      growing = true;
      wasm.bg_clear_empires(fireState, COUNT);
      $('empires-bar').hidden = true;
      clearFire();
      closePlate();
      step = 0;
      losses = [];
      message('Preparing bare soil…');
      let current = await post(`/api/grow/start?${params()}`, signal);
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
      growing = false;
      pace();
    });
  }

  const territories = [14, 17, 21, 25, 8, 29].map((ink, i) => {
    const segment = document.createElement('span');
    const rgb = Array.from(floats(paletteRgba + ink * 16, 3), n => Math.round(255 * n));
    segment.style.setProperty('--empire', `rgb(${rgb.join(' ')})`);
    segment.title = `Empire ${i + 1}`;
    $('territories').append(segment);
    return segment;
  });
  function packet(data) {
    if (data.byteLength > capacity) throw new Error('Packet exceeds capacity');
    bytes(packetScratch, data.byteLength).set(new Uint8Array(data));
    return [packetScratch, data.byteLength];
  }
  const records = [patchSlots, COUNT, patchGenomes, COUNT * 16];
  function publishPatch(count, headers, min = COUNT, max = 0) {
    if (min <= max) write(fire, fireState + min * 4, (max - min + 1) * 4, min * 4);
    for (const [i, slot] of words(patchSlots, count).entries()) {
      write(checkpoints[published], patchGenomes + i * 16, 16, slot * 16);
    }
    if (count) tape(patchGenomes + Math.floor(Math.random() * count) * 16);
    tokens(headers);
  }
  async function fireUpdate(url, signal) {
    clearTimeout(fireTimer);
    const start = performance.now();
    const { data, headers } = await post(url, signal);
    if (!wasm.bg_parse_fire(...packet(data), fireState, COUNT, ...records, fireSummary, 5)) {
      throw new Error('Invalid fire packet');
    }
    const [, count, remaining, min, max] = words(fireSummary, 5);
    publishPatch(count, headers, min, max);
    wasm.bg_set_burning(...state, remaining);
    if (remaining) {
      const timer = setTimeout(() => enqueue(next => {
        if (fireTimer === timer) return fireUpdate('/api/fire/step?dt=0.05&windX=1.1&windY=0.18', next);
      }, signal), Math.max(0, start + 50 - performance.now()));
      fireTimer = timer;
    }
  }
  function ignite(x, y, radius) {
    if (growing) cancel();
    enqueue(signal => fireUpdate(`/api/fire/ignite?x=${x}&y=${y}&radius=${radius}`, signal));
  }
  async function terraform(url, signal) {
    const { data, headers } = await post(url, signal);
    words(patchSummary, 1)[0] = COUNT + 1;
    const count = wasm.bg_parse_patch(...packet(data), ...records, patchSummary, 3);
    if (count > COUNT || count !== words(patchSummary, 1)[0]) throw new Error('Invalid terrain packet');
    publishPatch(count, headers);
  }
  async function empires(url, signal) {
    const start = performance.now();
    const { data, headers } = await post(url, signal);
    words(empireSummary, 1)[0] = COUNT + 1;
    const count = wasm.bg_parse_empires(...packet(data), fireState, COUNT, ...records, empireSummary, 11);
    const [changes, activeEmpires, , min, max, ...cells] = words(empireSummary, 11);
    if (changes !== count || activeEmpires > 6) throw new Error('Invalid empire packet');
    $('empires-bar').hidden = !activeEmpires;
    if (!activeEmpires) {
      clearTimeout(battleTimer);
      battleTimer = undefined;
      wasm.bg_clear_empires(fireState, COUNT);
      write(fire, fireState, COUNT * 4);
      return;
    }
    publishPatch(count, headers, min, max);
    for (const [i, segment] of territories.entries()) {
      segment.hidden = i >= activeEmpires;
      segment.textContent = `${(100 * cells[i] / COUNT).toFixed(1)}%`;
    }
    if (battleTimer === undefined) {
      const timer = setTimeout(() => enqueue(next => {
        if (battleTimer !== timer) return;
        battleTimer = undefined;
        return empires('/api/empires/step', next);
      }, signal), Math.max(0, start + 125 - performance.now()));
      battleTimer = timer;
    }
  }
  $('clear-empires').onclick = () => enqueue(signal => empires('/api/empires/clear', signal));
  function brush(action) {
    if (growing) cancel();
    const [x, y, radius] = floats(hitOut, 3);
    const query = `x=${x}&y=${y}&radius=${radius}`;
    if (action === 3) {
      closePlate();
      runStream(signal => enqueue(async () => {
        message('Breeding 524,288 descendants from brushed flora…');
        const garden = await post(`/api/breed?${query}`, signal);
        clearFire();
        await queueGenomes(garden, signal, total);
        pace();
      }, signal));
    } else if (action === 6) {
      enqueue(signal => empires(`/api/empires/seed?${query}`, signal));
    } else {
      const kind = action === 4 ? 'river' : 'ridge';
      enqueue(signal => terraform(`/api/terraform?kind=${kind}&${query}`, signal));
    }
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
  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    pick++;
    field(false);
    canvas.setPointerCapture(event.pointerId);
    wasm.bg_pointer_down(...state, event.offsetX, event.offsetY);
  };
  canvas.onpointermove = event => {
    if (!event.isPrimary) return;
    const action = wasm.bg_pointer_move_tool(...state, event.offsetX, event.offsetY, hitOut, 3);
    canvas.classList.toggle('dragging', action === 1);
    if (action === 4 || action === 5) brush(action);
  };
  function release(x, y) {
    canvas.classList.remove('dragging');
    const action = wasm.bg_pointer_up(...state, x, y, hitOut, 3);
    if (action === 1) {
      const [u, v] = floats(hitOut, 3);
      inspect(u, v).catch(error => message(error.message));
    } else if (action >= 3 && action <= 6) brush(action);
  }
  canvas.onpointerup = event => {
    if (canvas.hasPointerCapture(event.pointerId)) release(event.offsetX, event.offsetY);
  };
  canvas.onpointercancel = event => {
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
  $('grow').onclick = () => { field(false); grow(); };
  $('ecology-toggle').onclick = () => field(ecology.hidden);
  ecology.querySelector('.close').onclick = () => { field(false); $('ecology-toggle').focus(); };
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
    if (target.name === 'mode') grow();
    if (target.name === 'pace' && !wave) pace();
  };
  climate.oninput = canopy.oninput = () => {
    $('temperature').value = `${climate.valueAsNumber > 0 ? '+' : ''}${climate.value} °C`;
    $('shade').value = canopy.value;
    cancel();
    debounce = setTimeout(() => {
      if (step < total) return grow();
      runStream(signal => enqueue(async () => {
        const garden = await post(`/api/evolve?${params()}&retrain=0`, signal);
        clearFire();
        await queueGenomes(garden, signal);
      }, signal));
    }, 220);
  };
  $('warm').onclick = () => { climate.value = 2; climate.oninput(); };
  $('grow').disabled = $('ecology-toggle').disabled = $('turbo').disabled = false;
  window.addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase();
    if (/^[1-7]$/.test(key)) return selectTool(Number(key) - 1);
    if (key === 'r') $('grow').click();
    else if (key === 'h') { pick++; document.body.classList.toggle('expanded'); }
    else if (key === 'escape') {
      if (!plate.hidden) closePlate();
      else if (!ecology.hidden) field(false);
      else { pick++; document.body.classList.remove('expanded'); }
    } else if (key === '0') {
      closePlate();
      field(false);
      wasm.bg_reset_view(...state);
    } else if (key === 'enter' && event.target === canvas) {
      const x = canvas.clientWidth / 2, y = canvas.clientHeight / 2;
      wasm.bg_pointer_down(...state, x, y);
      release(x, y);
    } else return;
    canvas.focus({ preventScroll: true });
  });

  let previous, request;
  function tick(time) {
    if (upload) stageChunk();
    const dt = (time - (previous ?? time)) / 1000;
    previous = time;
    const flags = wasm.bg_tick(...state, dt, time / 1000, frameOut, frameLen, placementOut, 4, eventOut, eventLen);
    draw();
    if (flags & 8) {
      wave?.resolve();
      wave = null;
    }
    if (flags & 1) {
      const impacts = floats(eventOut, eventLen);
      for (let i = 0; i < impacts[0]; i++) {
        const at = 1 + i * 3;
        ignite(impacts[at], impacts[at + 1], impacts[at + 2]);
      }
    }
    request = requestAnimationFrame(tick);
  }
  device.lost.then(info => {
    if (info.reason === 'destroyed') return;
    cancelAnimationFrame(request);
    stopSession();
    message(`WebGPU device lost: ${info.message}. Reload to retry.`);
  });
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    cancelAnimationFrame(request);
    stopSession();
    resize.disconnect();
    device.destroy();
  });
  request = requestAnimationFrame(tick);
  grow();
}

boot().catch(error => message(`Transect unavailable: ${error.message}. Reload to retry.`));
