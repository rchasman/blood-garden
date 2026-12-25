import { BLUE_NOISE, INKS, RAMPS, RGB, cellToWorld, worldToCell } from './palette.js';

const WIDTH = 1280, HEIGHT = 720, COUNT = 1024 * 512;
const PIXELS = WIDTH * HEIGHT;
// Standalone gallery, also usable before /api/flora or the first epoch arrives.
const PLATES = [
  [2,4,5,6,16, 1,4,8,0,4,13,1,9,8,7,1],   // Leucanthemum vulgare
  [1,3,6,7,34, 3,2,1,0,0,5,1,3,10,9,1],   // Daucus carota
  [2,3,6,6,20, 4,5,5,1,4,1,4,10,7,6,1],   // Ophrys apifera
  [2,4,5,6,33, 4,7,3,5,1,3,5,6,9,10,1],   // Vicia cracca
  [2,4,6,7,50, 6,9,12,10,1,0,0,12,8,8,1], // Briza media
];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const smooth = t => t * t * (3 - 2 * t);

function bytes(data, length) {
  const view = new Uint8Array(data);
  if (view.length !== length) throw new RangeError(`Expected ${length} bytes, got ${view.length}`);
  return view;
}

// Sample physical pixel centres at the same precision as the WGSL blit.
function frameCoordinate(pixel, origin, scale) {
  return Math.fround(Math.fround(Math.floor(pixel) + 0.5 - origin) / scale);
}

function camera(state) {
  if (state.plateGalleryMode) return { x: 512, y: 256, zoomOctave: 6 };
  return { x: state.cameraX, y: state.cameraY, zoomOctave: state.zoomOctave };
}

export function createGardenRenderer(canvas, options = {}) {
  const state = {
    season: 8, windSpeed: 1, mortalityRate: 1, cameraX: 512, cameraY: 256,
    zoomOctave: 0, anchorX: 512, anchorY: 256, plateSlot: -1, plateGalleryMode: false,
    timeOfDay: 0.45, lanternOn: 0, pointerX: 0.5, pointerY: 0.45,
  };
  const stats = { fps: 0, frameMs: 0, visiblePlants: 0, rung: 0, atlasHits: 0,
    atlasMisses: 0, recruitedTotal: 0, backend: 'webgpu' };
  const garden = {
    state, stats, pending: null,
    habitat: new Uint8Array(COUNT * 4),
    fireState: new Uint32Array(COUNT), fireball: new Float32Array(4),
    fireStart: COUNT, fireEnd: 0, fireGenomes: new Set(), burning: false,
    plates: (options.testPlates ?? PLATES).map(p => bytes(p.genome ?? p, 16)),
    custom: null, initial: null, dirtyHabitat: true, dirtyGenomes: false,
    revision: 0, previewId: 0, time: 0, destroyed: false, turnover: 0, waveId: 0,
    waveAge: 0, waveSpan: 0, waveShare: 1, growthDt: 0, publishing: false,
  };
  if (!garden.plates.length || garden.plates.length > 10) throw new RangeError('Expected 1 to 10 gallery genomes');
  setState(options.state ?? {});
  if (canvas.style) canvas.style.imageRendering = 'pixelated';
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  let backend, request, last;
  const placement = new Float32Array([0, 0, 1, 0]);

  let cssWidth = canvas.clientWidth || WIDTH, cssHeight = canvas.clientHeight || HEIGHT;
  const resize = globalThis.ResizeObserver && new ResizeObserver(([{ contentRect }]) => {
    cssWidth = contentRect.width || WIDTH;
    cssHeight = contentRect.height || HEIGHT;
  });
  resize?.observe(canvas);
  const grid = { x: 0, y: 0, anchorX: state.anchorX, anchorY: state.anchorY, pitch: 0 };
  let drawnRevision = -1;

  function place(dx, dy) {
    const ratio = Math.min(globalThis.devicePixelRatio || 1, backend.limit / Math.max(cssWidth, cssHeight));
    const width = Math.max(1, Math.round(cssWidth * ratio));
    const height = Math.max(1, Math.round(cssHeight * ratio));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const fit = state.plateGalleryMode ? Math.min : Math.max;
    const scale = fit(width / WIDTH, height / HEIGHT);
    placement.set([(width - WIDTH * scale) / 2 - Math.round(dx * scale),
      (height - HEIGHT * scale) / 2 - Math.round(dy * scale), scale, Number(state.plateGalleryMode)]);
  }

  function canvasToFrame(x, y, rect = canvas.getBoundingClientRect()) {
    const [left, top, scale] = placement;
    const sx = canvas.width / rect.width, sy = canvas.height / rect.height;
    return {
      x: frameCoordinate(x * sx, left, scale),
      y: frameCoordinate(y * sy, top, scale),
      scaleX: sx / scale, scaleY: sy / scale,
    };
  }

  function canvasToWorld(x, y) {
    const point = canvasToFrame(x, y);
    return {
      x: grid.anchorX + (grid.cx + Math.floor(point.x) + 0.5 - WIDTH / 2) / grid.pitch,
      y: grid.anchorY + (grid.cy + Math.floor(point.y) + 0.5 - HEIGHT / 2) / grid.pitch,
    };
  }

  const flightMs = 260;
  let projectile;
  function launchFireball(x, y) {
    projectile = { x, y, start: performance.now(), pitch: grid.pitch };
    return projectile.start + flightMs;
  }
  function animateFireball(now) {
    if (!projectile) return;
    garden.stateChanged = true;
    const { x, y, start, pitch } = projectile;
    const age = Math.max(0, now - start);
    const t = Math.min(1, age / flightMs);
    const fade = Math.max(0, 1 - (age - flightMs) / 150);
    const flash = t === 1 ? fade ** 2 : 0;
    const radius = clamp(0.35 * pitch, 10, 28) / pitch;
    garden.fireball.set([x - 230 * (1 - t) / pitch, y - (180 + 330 * t) * (1 - t) / pitch,
      radius * (1 + 1.8 * flash), Math.min(1, fade) * (0.95 + 0.09 * Math.sin(age * 0.12) + flash)]);
    if (!fade) projectile = null;
  }
  function clearFire() {
    projectile = null;
    garden.fireball.fill(0);
    garden.fireState.fill(0);
    garden.fireStart = 0;
    garden.fireEnd = COUNT;
    garden.burning = false;
    garden.stateChanged = true;
  }
  function applyFirePacket(buffer) {
    const view = new DataView(buffer);
    if (view.byteLength < 16 || view.getUint32(0, true) !== 0x52464742) throw new Error('Invalid BGFR header');
    const fireCount = view.getUint32(4, true), pioneerCount = view.getUint32(8, true);
    const remainingActive = view.getUint32(12, true);
    const split = 16 + fireCount * 8;
    if (split + pioneerCount * 20 !== view.byteLength) throw new Error('Invalid BGFR length');
    for (let i = 16; i < view.byteLength; i += i < split ? 8 : 20) {
      if (view.getUint32(i, true) >= COUNT) throw new Error('Invalid BGFR slot');
    }
    for (let i = 16; i < view.byteLength; i += i < split ? 8 : 20) {
      const slot = view.getUint32(i, true);
      garden.fireStart = Math.min(garden.fireStart, slot);
      garden.fireEnd = Math.max(garden.fireEnd, slot + 1);
      if (i < split) {
        garden.fireState[slot] = view.getUint32(i + 4, true);
        if (!(garden.fireState[slot] & 0x01000000)) continue;
      } else {
        garden.fireState[slot] &= ~0x01000000;
      }
      if (!garden.pending) {
        garden.pending = new Uint8Array(COUNT * 16);
        garden.dirtyGenomes = true;
      }
      const at = slot * 16;
      if (i < split) garden.pending.fill(0, at, at + 16);
      else garden.pending.set(new Uint8Array(buffer, i + 4, 16), at);
      garden.fireGenomes.add(slot);
    }
    garden.burning = remainingActive > 0;
    garden.stateChanged = true;
    if (garden.fireGenomes.size) garden.revision++;
    return { fireCount, pioneerCount, remainingActive };
  }

  let upload, wave;
  function operation(signal, assign) {
    return new Promise((resolve, reject) => {
      function finish(error) {
        signal?.removeEventListener('abort', abort);
        assign(null);
        if (error) reject(error);
        else resolve();
      }
      function abort() {
        if (wave?.abort === abort) garden.turnover = 0;
        finish(signal?.reason ?? new DOMException('Cancelled', 'AbortError'));
      }
      if (garden.destroyed || signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      assign({ finish, abort });
    });
  }
  function queueGenomes(data, { signal, bytesPerFrame = 262144 } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const source = bytes(data, COUNT * 16);
    const chunk = Math.floor(bytesPerFrame / 16) * 16;
    if (!Number.isFinite(chunk) || chunk < 16) throw new RangeError('Expected at least one genome per frame');
    upload?.abort();
    return operation(signal, job => { upload = job && { ...job, source, chunk, offset: 0 }; });
  }
  function setTurnover(mode) {
    const index = ['natural', 'wave', 'snap'].indexOf(mode);
    if (index < 0) throw new RangeError('Unknown turnover mode');
    wave?.abort();
    garden.turnover = index;
    garden.modeChanged = true;
  }
  function playWave({ id = garden.waveId + 1, span, share = 1, signal }) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    setTurnover('wave');
    Object.assign(garden, { waveAge: 0, waveId: id, waveSpan: Math.max(0, span), waveShare: clamp(share, 0, 1) });
    return operation(signal, job => { wave = job && { ...job, until: garden.waveSpan }; });
  }
  function settleWave({ signal } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    setTurnover('wave');
    garden.waveAge = Math.max(garden.waveAge, garden.waveSpan);
    return operation(signal, job => { wave = job && { ...job, until: garden.waveAge + 0.8 }; });
  }
  function draw(now) {
    if (garden.destroyed) return;
    options.beforeFrame?.(now);
    const elapsed = last === undefined ? 0 : (now - last) / 1000;
    last = now;
    const dt = clamp(elapsed, 0, 0.25);
    if (elapsed > 0) {
      stats.frameMs = stats.frameMs ? stats.frameMs * 0.9 + elapsed * 100 : elapsed * 1000;
      stats.fps = 1000 / stats.frameMs;
    }
    garden.time += dt;
    garden.growthDt = Math.min(dt, 1 / 30);
    if (wave) {
      garden.waveAge += dt;
      if (garden.waveAge >= wave.until) wave.finish();
    }
    if (upload && !garden.dirtyGenomes) {
      const { source, offset, chunk } = upload;
      const end = Math.min(source.length, offset + chunk);
      backend.upload(offset, source.subarray(offset, end));
      upload.offset = end;
      if (end === source.length) {
        garden.revision++;
        garden.pending = source;
        garden.publishing = true;
        upload.finish();
      }
    }
    const { x, y, zoomOctave } = camera(state);
    const pitch = 1.25 * 2 ** zoomOctave;
    stats.rung = Math.round(zoomOctave);
    const { anchorX, anchorY } = state;
    // Carry the previous lattice across changes of zoom pivot. Zoom alone
    // changes the scale around the pivot, never its stipple phase.
    grid.x += (anchorX - grid.anchorX) * grid.pitch;
    grid.y += (anchorY - grid.anchorY) * grid.pitch;
    Object.assign(grid, { anchorX, anchorY, pitch });
    const dx = (x - anchorX) * pitch, dy = (y - anchorY) * pitch;
    const cx = Math.round(dx), cy = Math.round(dy);
    const phaseX = (Math.round(grid.x) + cx) & 63, phaseY = (Math.round(grid.y) + cy) & 63;
    Object.assign(grid, { cx, cy });
    animateFireball(now);
    place(dx - cx, dy - cy);
    if (garden.publishing || garden.dirtyGenomes) {
      garden.pendingWords = new Uint32Array(garden.pending.buffer, garden.pending.byteOffset, COUNT * 4);
    }
    backend.draw({ dt, pitch, cx, cy, phaseX, phaseY, placement });
    garden.fireStart = COUNT;
    garden.fireEnd = 0;
    garden.fireGenomes.clear();
    drawnRevision = garden.revision;
    garden.stateChanged = false;
    garden.initial = null;
    garden.publishing = false;
    garden.modeChanged = false;
    garden.dirtyGenomes = garden.dirtyHabitat = false;
    request = globalThis.requestAnimationFrame?.(draw);
  }

  const ready = (async () => {
    // A shader error is not evidence of a missing adapter. Surface it instead
    // of silently substituting a different rendering engine.
    let adapter, device;
    try {
      adapter = await globalThis.navigator?.gpu?.requestAdapter();
      device = await adapter?.requestDevice();
    } catch { /* Adapter blocked by platform policy or unavailable. */ }
    const context = device && canvas.getContext('webgpu');
    if (context) {
      backend = await webGPU(canvas, context, device, garden);
    } else {
      device?.destroy();
      stats.backend = 'canvas2d';
      backend = software(canvas, garden);
    }
    if (garden.destroyed) backend.destroy();
    else draw(performance.now());
    const info = adapter?.info;
    return { backend: stats.backend, adapterInfo: context
      ? info?.description || [info?.vendor, info?.architecture].filter(Boolean).join(' ') || 'WebGPU'
      : 'Canvas 2D (software)' };
  })();

  function setState(partial) {
    const { plateSlot, plateGalleryMode } = state;
    Object.assign(state, partial);
    state.zoomOctave = clamp(state.zoomOctave, 0, 6);
    state.timeOfDay = clamp(state.timeOfDay, 0, 1);
    state.lanternOn = Number(Boolean(state.lanternOn));
    garden.stateChanged = true;
    state.pointerX = clamp(state.pointerX, 0, 1);
    state.pointerY = clamp(state.pointerY, 0, 1);
    state.plateSlot = clamp(Math.trunc(state.plateSlot), -1, COUNT - 1);
    state.mortalityRate = Math.max(0, state.mortalityRate);
    if (plateSlot !== state.plateSlot) garden.custom = null;
    if (plateSlot !== state.plateSlot || plateGalleryMode !== state.plateGalleryMode) garden.revision++;
  }

  async function pickPlant(canvasCssX, canvasCssY) {
    const revision = garden.revision;
    if (garden.destroyed || revision !== drawnRevision) return null;
    const rect = canvas.getBoundingClientRect();
    if (!(canvasCssX >= 0 && canvasCssY >= 0 && canvasCssX < rect.width && canvasCssY < rect.height)) return null;
    const { x, y } = canvasToFrame(canvasCssX, canvasCssY, rect);
    if (placement[3] && (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT)) return null;
    const u = clamp(Math.floor(x), 0, WIDTH - 1), v = clamp(Math.floor(y), 0, HEIGHT - 1);
    const index = v * WIDTH + u;
    const key = await backend.keyAt(index);
    if (!key || garden.destroyed || revision !== garden.revision) return null;
    const slot = key & 0x7ffff;
    let record;
    if (state.plateGalleryMode) record = garden.plates[slot];
    else if (slot === state.plateSlot && garden.custom) record = garden.custom;
    else record = await backend.recordAt(slot);
    if (!record?.[15] || garden.destroyed || revision !== garden.revision) return null;
    return { slot, ...cellToWorld(slot), genome: record.slice(),
      habitat: habitatSource(garden, slot).slice() };
  }

  return {
    ready, setState, pickPlant, canvasToFrame, canvasToWorld, queueGenomes, playWave, settleWave, setTurnover,
    launchFireball, applyFirePacket, clearFire,
    setHabitat(data) {
      garden.revision++;
      garden.habitat = bytes(data, COUNT * 4).slice();
      garden.dirtyHabitat = true;
    },
    setGenomes(data, epoch, immediate = false) {
      upload?.abort();
      garden.pending = bytes(data, COUNT * 16).slice();
      garden.dirtyGenomes = true;
      garden.revision++;
      if (immediate) {
        // Replace every slot, including generation zero. A pinned preview or
        // last frame's picking keys must not outlive the checkpoint.
        garden.initial = garden.pending;
        garden.custom = null;
      }
      return garden.pending.buffer;
    },
    getCamera: () => camera(state),
    getStats: () => ({ ...stats }),
    renderSpecimenPlate(genome16) {
      const record = bytes(genome16, 16);
      const slot = worldToCell(clamp(Math.floor(state.cameraX), 0, 1023), clamp(Math.floor(state.cameraY), 0, 511));
      setState({ plateSlot: state.plateSlot < 0 ? slot : state.plateSlot, plateGalleryMode: false });
      garden.custom = record.slice();
      garden.previewId++;
      garden.stateChanged = true;
      garden.revision++;
    },
    destroy() {
      if (garden.destroyed) return;
      garden.destroyed = true;
      upload?.abort();
      wave?.abort();
      globalThis.cancelAnimationFrame?.(request);
      resize?.disconnect();
      backend?.destroy();
    },
  };
}

function habitatSource(garden, slot) {
  const at = slot * 16;
  if (garden.pendingWords?.[slot * 4 + 3]) return garden.pending.subarray(at, at + 4);
  return garden.habitat.subarray(slot * 4, slot * 4 + 4);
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

async function webGPU(canvas, context, device, garden) {
  const { stats, state } = garden;
  const modules = await shaders(device);
  const format = navigator.gpu.getPreferredCanvasFormat();
  const B = GPUBufferUsage;
  const storage = B.STORAGE | B.COPY_DST | B.COPY_SRC;
  const uniform = B.UNIFORM | B.COPY_DST;
  const buffer = (label, size, usage = storage) => device.createBuffer({ label, size, usage });
  const texture = (label, size, format, dimension) => device.createTexture({ label, size,
    format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }).createView({ dimension });
  // Five header rows, ten gallery genomes, one preview, two lifecycle rows and the orb.
  const params = new ArrayBuffer(304);
  const frame = buffer('Frame', params.byteLength, uniform);
  const active = buffer('activeGenomes', COUNT * 16);
  // Bind the completed upload atomically. Partial and cancelled rows stay invisible.
  const checkpoints = [buffer('pendingGenomes', COUNT * 16), buffer('stagedGenomes', COUNT * 16)];
  let published = 0;
  const jobs = buffer('Jobs', 28 + COUNT * 8);
  const tags = buffer('Atlas tags', 698880 * 8);
  const indirect = buffer('Dispatches', 24, B.STORAGE | B.INDIRECT);
  const atlas = texture('Material plates', [4096, 2048, 6], 'r32uint', '2d-array');
  const visibility = buffer('Visibility', PIXELS * 4);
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
  const write = (buffer, data) => device.queue.writeBuffer(buffer, 0, data);
  const colours = new Float32Array(128);
  for (let i = 0; i < 32; i++) colours.set([...RGB.subarray(i * 3, i * 3 + 3), 1], i * 4);
  write(inks, colours);
  device.queue.writeBuffer(inks, 512, RAMPS);
  write(noise, Uint32Array.from(BLUE_NOISE));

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
    } catch (error) {
      if (!garden.destroyed) throw error;
      return new ArrayBuffer(size);
    } finally { staging.destroy(); }
  }
  const read = readback('Garden stats', 12);
  let lastRead = -Infinity, cohort = 0;
  function sample(encoder) {
    if (read.mapState !== 'unmapped' || garden.time - lastRead < 0.5) return;
    lastRead = garden.time;
    encoder.copyBufferToBuffer(jobs, 0, read, 0, 12);
    return async () => {
      try {
        await read.mapAsync(GPUMapMode.READ);
        if (garden.destroyed) return;
        const [visible, misses, recruited] = new Uint32Array(read.getMappedRange());
        stats.visiblePlants = visible;
        stats.atlasMisses = misses;
        stats.atlasHits = visible - misses;
        stats.recruitedTotal = recruited;
      } catch (e) {
        if (!garden.destroyed) console.error(e);
      } finally { read.unmap(); }
    };
  }

  for (const [i, g] of garden.plates.entries()) new Uint8Array(params, 80 + i * 16, 16).set(g);
  function draw({ dt, pitch, cx, cy, phaseX, phaseY, placement: transform }) {
    const wind = clamp(state.windSpeed, -3, 3) * 1.6 * pitch * 0.035;
    new Float32Array(params).set([cx, cy, pitch, state.season, garden.time, dt, state.mortalityRate, wind]);
    new Uint32Array(params, 32).set([stats.rung, +garden.publishing, state.plateSlot,
      +!!state.plateGalleryMode, state.lanternOn, garden.custom ? garden.previewId : 0, 0, garden.plates.length]);
    new Float32Array(params, 56, 1)[0] = state.timeOfDay;
    new Float32Array(params, 64, 4).set([state.pointerX, state.pointerY, state.anchorX, state.anchorY]);
    if (garden.custom) new Uint8Array(params, 240).set(garden.custom);
    new Float32Array(params, 256, 4).set([garden.growthDt, garden.waveAge, garden.waveSpan, garden.waveShare]);
    const side = 2 << Math.max(1, stats.rung);
    const packed = phaseX | (phaseY << 8) | ((cohort++ & 15) << 16) | (+garden.burning << 20);
    new Uint32Array(params, 272, 4).set([garden.initial ? 2 : garden.turnover, garden.waveId,
      Math.max(1, Math.floor(1048576 / (side * side))), packed]);
    new Float32Array(params, 288, 4).set(garden.fireball);
    write(frame, params);
    write(placement, transform);
    if (garden.dirtyHabitat) write(habitat, garden.habitat);
    if (garden.publishing) published ^= 1;
    if (garden.dirtyGenomes) write(checkpoints[published], garden.initial ?? garden.pending);
    const encoder = device.createCommandEncoder();
    const { fireStart, fireEnd, fireState, fireGenomes, pending } = garden;
    if (fireStart < fireEnd) device.queue.writeBuffer(fire, fireStart * 4, fireState.subarray(fireStart, fireEnd));
    if (fireGenomes.size) {
      let start = COUNT, end = 0;
      for (const slot of fireGenomes) {
        start = Math.min(start, slot);
        end = Math.max(end, slot + 1);
        if (pending[slot * 16 + 15] || !(fireState[slot] & 0x01000000)) encoder.clearBuffer(active, slot * 16, 16);
      }
      device.queue.writeBuffer(checkpoints[published], start * 16, pending.subarray(start * 16, end * 16));
    }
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
    if (stats.rung) run('splatTiles', 'indirect', 12);
    else run('splatOverview', COUNT / 64);
    run('resolveDither', WIDTH / 8, HEIGHT / 8);
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
    }] });
    pass.setPipeline(blit);
    pass.setBindGroup(0, blitGroup);
    pass.draw(3);
    pass.end();
    const collect = sample(encoder);
    device.queue.submit([encoder.finish()]);
    collect?.();
    // Both API calls may have arrived before ready resolved.
    if (garden.initial && garden.initial !== garden.pending) write(checkpoints[published], garden.pending);
  }
  return {
    draw, limit: device.limits.maxTextureDimension2D,
    keyAt: async index => new Uint32Array(await readAt(visibility, index * 4, 4))[0],
    recordAt: async slot => new Uint8Array(await readAt(active, slot * 16, 16)),
    upload: (offset, chunk) => device.queue.writeBuffer(checkpoints[1 - published], offset, chunk),
    destroy() { context.unconfigure(); device.destroy(); },
  };
}

// Small deterministic drypoint fallback. Paint directly into a virtual pixel
// grid, not antialiased paths. Advance mortality independently of culling.
function seedFor(slot) {
  let x = slot + 1;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function software(canvas, garden) {
  const context = canvas.getContext('2d');
  const { state, stats } = garden;
  const active = new Uint8Array(COUNT * 16), visibility = new Uint32Array(PIXELS);
  const image = context.createImageData(WIDTH, HEIGHT);
  const pixels = new Uint32Array(image.data.buffer);
  const colour = INKS.map((_, i) => new Uint32Array(Uint8Array.of(
    ...RGB.slice(i * 3, i * 3 + 3).map(c => Math.round(c * 255)), 255).buffer)[0]);
  const deaths = new Float32Array(COUNT);
  const born = new Float32Array(COUNT).fill(-8);
  const fading = new Float32Array(COUNT);
  let clock = 0;
  const bayer = [0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5];
  let fog, cloud, golden, twilight, lampRadius;
  let age = 0, last = -1, waiting = false;
  let left, top, right, bottom;
  let output, lastPlacement;
  function present([left, top, scale, contain]) {
    const { width, height } = canvas;
    if (scale === 1 && !left && !top) return context.putImageData(image, 0, 0);
    if (output?.width !== width || output.height !== height) output = context.createImageData(width, height);
    const target = new Uint32Array(output.data.buffer);
    const sample = (p, start, extent) => {
      const index = Math.floor(frameCoordinate(p, start, scale));
      if (contain && (index < 0 || index >= extent)) return -1;
      return clamp(index, 0, extent - 1);
    };
    const columns = Int32Array.from({ length: width }, (_, x) => sample(x, left, WIDTH));
    for (let y = 0; y < height; y++) {
      const row = sample(y, top, HEIGHT) * WIDTH;
      for (let x = 0; x < width; x++) {
        target[y * width + x] = row < 0 || columns[x] < 0 ? colour[0] : pixels[row + columns[x]];
      }
    }
    context.putImageData(output, 0, 0);
  }

  function growth(slot, seed) {
    return clamp((clock - born[slot]) / (4.5 + 3 * (seed >>> 16) / 65535), 0, 1);
  }
  function advance() {
    if (garden.initial) {
      active.set(garden.initial);
      age = 0;
      born.fill(-8);
      fading.fill(0);
      for (let i = 0; i < COUNT; i++) deaths[i] = 12 + (seedFor(i) & 255) * 48 / 255;
    }
    for (const slot of garden.fireGenomes) {
      const at = slot * 16;
      active.set(garden.pending.subarray(at, at + 16), at);
      born[slot] = clock;
      fading[slot] = 0;
      deaths[slot] = age + 12 + (seedFor(slot) & 255) * 48 / 255;
      if (active[at + 15]) stats.recruitedTotal++;
    }
    waiting ||= garden.modeChanged || garden.publishing || (garden.dirtyGenomes && garden.pending !== garden.initial);
    if (!waiting || !garden.pending || garden.publishing) return;
    waiting = false;
    const snap = garden.turnover === 2, wave = garden.turnover === 1;
    for (let i = 0; i < COUNT; i++) {
      const at = i * 16;
      const old = active[at + 15], next = garden.pending[at + 15];
      if (!old && !next) continue;
      if (!snap && !wave && old && next && (next + 255 - old) % 255 > 127) continue;
      let changed = !old || !next;
      for (let j = 0; !changed && j < 15; j++) changed = active[at + j] !== garden.pending[at + j];
      if (!changed && !snap) continue;
      const seed = seedFor(i);
      if (wave && !fading[i]) {
        if (old && seedFor(i ^ garden.waveId) / 4294967296 > garden.waveShare) continue;
        if (garden.waveAge < garden.waveSpan * seed / 4294967296) { waiting = true; continue; }
      }
      if (old && !snap) {
        if (growth(i, seed) < 0.85 || (!wave && age < deaths[i])) { waiting = true; continue; }
        fading[i] ||= clock + 0.9;
        if (clock < fading[i]) { waiting = true; continue; }
      }
      active.set(garden.pending.subarray(at, at + 16), at);
      fading[i] = 0;
      born[i] = snap ? -8 : clock;
      deaths[i] = age + 12 + (seed & 255) * 48 / 255;
      if (next && !snap) stats.recruitedTotal++;
    }
  }

  function ground(cx, cy, pitch, phaseX, phaseY) {
    pixels.fill(colour[0]);
    if (state.plateGalleryMode || state.plateSlot >= 0) return;
    for (let y = 0; y < HEIGHT; y++) {
      const row = Math.floor(state.anchorY + (cy + y - 359.5) / pitch);
      if (row < 0 || row >= 512) continue;
      for (let x = 0; x < WIDTH; x++) {
        const col = Math.floor(state.anchorX + (cx + x - 639.5) / pitch);
        if (col < 0 || col >= 1024) continue;
        const slot = worldToCell(col, row);
        const live = garden.pendingWords?.[slot * 4 + 3];
        const data = live ? garden.pending : garden.habitat;
        const h = slot * (live ? 16 : 4);
        const elev = data[h], moist = data[h + 1], soil = data[h + 2], sun = data[h + 3];
        const test = bayer[((x + phaseX) & 3) + ((y + phaseY) & 3) * 4];
        // Match ground() in resolve_dither: wet channels, scree, timberline, loam.
        let ink;
        if (moist >= 6 && elev <= 1) ink = test < 3 ? 1 : 7;
        else if (elev >= 6) ink = test < clamp(1 + (elev - 6) * 5 + soil + sun - moist, 2, 14) ? 5 : 4;
        else if (elev === 5) ink = test < soil + sun - moist ? 3 : 2;
        else ink = test < 3 + sun + soil - moist ? 2 : 1;
        if (fog || twilight || state.lanternOn) {
          const grain = (BLUE_NOISE[((x + phaseX) & 63) + ((y + phaseY) & 63) * 64] + 0.5) / 256;
          const valley = smooth(clamp((5 - elev) / 4, 0, 1)) * smooth(clamp((moist - 2) / 5, 0, 1));
          if (grain < fog * valley * 0.52) ink = grain < fog * valley * 0.045 ? 24 : 7;
          if (grain < twilight * 0.56 && ink !== 7) ink = 0;
          if (grain < 0.085 * lampAt(x,y) ** 2) ink = grain < 0.014 ? 13 : 15;
        }
        const fire = garden.fireState[slot];
        if (fire) {
          const grain = BLUE_NOISE[((x + phaseX) & 63) + ((y + phaseY) & 63) * 64];
          const heat = fire & 255, ash = (fire >>> 8) & 255, steam = (fire >>> 16) & 255;
          if (ash > 12 && grain < ash) ink = grain % 3 ? 6 : 0;
          if (heat > 45 && grain < heat * 0.8) ink = [18, 17, 14, 13, 12][Math.floor(grain * 6 / heat)];
          if (steam > 15 && grain < steam * 0.7) ink = grain < 32 ? 12 : 24;
        }
        pixels[y * WIDTH + x] = colour[ink];
      }
    }
  }

  function lampAt(x, y) {
    if (!state.lanternOn) return 0;
    const dx = state.pointerX * WIDTH - x, dy = state.pointerY * HEIGHT - y;
    return 1 / (1 + (dx * dx + dy * dy) / (lampRadius * lampRadius));
  }

  function plant(slot, x, y, size, focus) {
    const record = state.plateGalleryMode ? garden.plates[slot] : focus && garden.custom ? garden.custom : active;
    const offset = record === active ? slot * 16 : 0;
    if (!record[offset + 15]) return;
    stats.visiblePlants++;
    const seed = seedFor(slot);
    const kind = record[offset + 5], form = record[offset + 7];
    const deviation = Math.abs(state.season - record[offset + 13] - record[offset] * 0.45);
    const onto = focus ? 1 : growth(slot, seed);
    const wither = !focus && fading[slot] ? smooth(clamp(1 - (fading[slot] - clock) / 0.9, 0, 1)) : 0;
    const bloom = focus ? 1 : smooth(clamp((3.6 - deviation) / 3.15, 0, 1)) * smooth(clamp((onto - 0.64) / 0.34, 0, 1));
    const pigment = record[offset + 11];
    const ramp = bloom > 0.15 ? pigment * 4 : 0;
    const key = (focus ? 8191 : 1 + (slot >>> 10) * 15) << 19 | slot;
    const neighbour = !focus && state.plateSlot >= 0;
    const dapple = cloud * Math.sin((slot & 1023) * 0.16 + (slot >>> 10) * 0.23 - garden.time * 0.23);
    const sway = focus || !stats.rung ? 0 : Math.sin(garden.time + (slot & 1023) * 0.43) * size * 0.035 * clamp(state.windSpeed, -3, 3);
    function dot(u, v, index, shade, porous = false, organ = index ? 4 : 2) {
      const dx = Math.round(u), dy = Math.round(v);
      const px = x + dx + Math.round(sway * (0.5 - dy / size)), py = y + dy;
      if (px < 0 || px >= WIDTH || py < 0 || py >= HEIGHT) return;
      let grain = (BLUE_NOISE[((seed + dx) & 63) + (((seed >>> 8) + dy) & 63) * 64] + 0.5) / 256;
      if (grain < wither || (size <= 4 && grain >= smooth(clamp(onto / 0.3, 0, 1)))) return;
      if (!neighbour && porous && grain < 0.34) return;
      const i = py * WIDTH + px;
      visibility[i] = key;
      if (focus && !state.plateGalleryMode) {
        left = Math.min(left, px); right = Math.max(right, px);
        top = Math.min(top, py); bottom = Math.max(bottom, py);
      }
      let highlight;
      const lamp = lampAt(px, py);
      if (focus && index === 0 && shade > 2.52) highlight = 6;
      if (organ === 6 && grain < fog) highlight = 12;
      if (organ === 4 && grain < 0.14 * golden) highlight = 13;
      if (organ === 2 && shade <= 1 && grain < lamp * 0.86) highlight = 13;
      shade += 0.3 * fog + 0.22 * dapple + twilight * (index === 4 ? 0.32 : 0.84) - lamp * 1.35;
      if (organ === 4) shade -= golden * 0.8;
      else shade += golden * (dx > 0 ? -0.65 : 0.55);
      if (neighbour) shade = 3 - (3 - clamp(shade, 0, 3)) * 0.76;
      pixels[i] = colour[highlight ?? RAMPS[index + clamp(Math.floor(shade + 1 - grain), 0, 3)]];
    }
    if (size <= 4) {
      const flower = pigment && (seed >>> 24) < bloom * 256;
      const variation = ((seed >>> 16) & 255) / 255;
      const leafShade = 3 * (0.21 + (0.52 + 0.19 * variation) * smooth(clamp((onto - 0.1) / 0.4, 0, 1)));
      const density = (pigment === 2 ? 0.38 : 0.14) + 0.16 * variation;
      const shade = flower ? 3 * (pigment === 1 ? 0.19 : pigment === 6 ? 0.73 : 1) * density : leafShade;
      const single = size === 2 && !(seed & 3);
      if (!single) dot(0, size === 2 ? 0 : 1, 0, leafShade);
      if (size === 4) dot(-1, 0, 0, leafShade, true);
      dot(single ? 0 : ((seed >>> 8) & 1) - 1, single ? 0 : -1, flower ? pigment * 4 : 0, shade, !single && !flower);
      return;
    }
    // Slot DNA rotates the corolla and varies internodes and blade lengths,
    // independent of camera, wind, or the record's generation byte.
    const dna = (seed >>> 8) / 0x1000000;
    const root = size * 0.46, head = root - size * (0.46 + record[offset + 14] / 50 + 0.06 * dna) * smooth(clamp((onto - 0.08) / 0.58, 0, 1));
    const sprout = size * 0.11 * smooth(clamp(onto / 0.14, 0, 1)) * (1 - smooth(clamp((onto - 0.28) / 0.17, 0, 1)));
    for (let t = 0; t < sprout; t++) {
      dot(t, root - t * 0.65, 0, 0.9);
      dot(-t, root - t * 0.65, 0, 0.9);
    }
    const lean = (seed % 17 - 8) / 128;
    for (let i = 0; i < root - head; i++) dot(i * lean, root - i, 0, focus ? 1.15 : 2.25);
    for (let k = 0; k < 6; k++) {
      const dir = k % 2 ? -1 : 1, base = size * (0.04 + k * 0.052);
      if (base > root - head) continue;
      const length = smooth(clamp((onto - 0.12 - k * 0.045) / 0.26, 0, 1)) * size * (0.32 - k * 0.024) * (0.92 + ((seed >>> (k * 4)) & 15) / 100);
      for (let t = 0; t < length; t++) {
        const w = length * (form === 12 ? 0.033 : 0.12) * Math.sin(Math.PI * t / length);
        for (let j = -Math.floor(w); j <= w; j++) {
          // Catch light along the midrib, with one fine cut on the lower edge.
          let shade = j === 0 ? 1 : 1.9;
          if (focus && j <= 0) shade = j === 0 ? 0.55 : 1.2;
          if (focus && j > 0 && j === Math.floor(w)) shade = 2.6;
          dot(base * lean + dir * t, root - base - t * (0.4 + k * 0.1) + j, 0, shade);
        }
      }
    }
    const sigma = smooth(clamp((onto - 0.42) / 0.32, 0, 1));
    if (!sigma) return;
    const umbel = kind === 2 || kind === 3;
    const clusters = umbel ? 11 : form === 5 ? 3 : kind > 3 ? 8 : 1;
    for (let j = 0; j < clusters; j++) {
      const t = j / clusters, dir = form === 3 || j % 2 ? 1 : -1;
      const u = size * sigma * (umbel ? (t - 0.45) * 0.68 : clusters === 1 ? 0 : dir * (0.06 + t * 0.16));
      const v = head + size * sigma * (umbel ? (t - 0.45) ** 2 * 0.38 : 0.35 * t);
      const node = umbel ? head + size * 0.25 : v + Math.abs(u) * 0.5;
      const stem = (root - node) * lean;
      const steps = Math.max(1, Math.ceil(Math.hypot(u, v - node)));
      for (let k = 0; k < steps; k++) dot(stem + u * k / steps, node + (v - node) * k / steps, 0, 1.8);
      const radius = Math.max(1, Math.round(size * sigma * (clusters === 1 ? 0.2 : form === 5 ? 0.115 : 0.056) * (0.4 + 0.6 * bloom)));
      for (let a = -radius; a <= radius; a++) for (let b = -radius; b <= radius; b++) {
        const d = Math.hypot(a, b) / radius;
        const teeth = kind === 1 ? 18 : form === 2 ? 4 : 5;
        if (d > 0.81 + 0.18 * Math.cos(teeth * Math.atan2(b, a) + dna * 2 * Math.PI)) continue;
        const centre = d < 0.34 && bloom > 0.25;
        const guide = centre && a === 0 && b === 0;
        dot(stem + u + a, v + b, centre ? 8 : ramp, centre ? 2 : (ramp === 4 ? 0.18 : 1.3) + d * 0.55,
          false, guide ? 6 : centre ? 5 : 4);
      }
    }
  }

  function field(cx, cy, pitch) {
    let selected;
    const s = stats.rung ? 1.6 * pitch : 2;
    const x0 = Math.max(0, Math.floor(state.anchorX + (cx - 640 - s) / pitch));
    const x1 = Math.min(1024, Math.ceil(state.anchorX + (cx + 640 + s) / pitch));
    const y0 = Math.max(0, Math.floor(state.anchorY + (cy - 360 - s) / pitch));
    const y1 = Math.min(512, Math.ceil(state.anchorY + (cy + 360 + s) / pitch));
    for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
      const slot = worldToCell(col, row);
      const seed = seedFor(slot);
      const x = 640 + Math.round((col - state.anchorX + 0.21 + (seed & 255) * 0.58 / 255) * pitch) - cx;
      const y = 360 + Math.round((row - state.anchorY + 0.21 + ((seed >>> 8) & 255) * 0.58 / 255) * pitch) - cy;
      if (x < -s/2 || y < -s/2 || x >= WIDTH + s/2 || y >= HEIGHT + s/2) continue;
      if (state.plateSlot === slot) selected = { x, y };
      else plant(slot, x, y, s, false);
    }
    if (selected) plant(state.plateSlot, selected.x, selected.y, s, true);
  }

  function reticle() {
    function tick(x, y) {
      if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) return;
      pixels[y * WIDTH + x] = colour[12];
    }
    for (const dx of [1, -1]) for (const dy of [1, -1]) {
      const x = dx > 0 ? left - 4 : right + 4, y = dy > 0 ? top - 4 : bottom + 4;
      for (let i = 0; i < 10; i++) {
        tick(x + i * dx, y);
        tick(x, y + i * dy);
      }
    }
  }

  function draw({ dt, pitch, cx, cy, phaseX, phaseY, placement }) {
    age += dt * state.mortalityRate;
    clock += garden.growthDt;
    if (!garden.stateChanged && !waiting && !garden.modeChanged && !garden.publishing && garden.time - last < 0.1 && !garden.dirtyGenomes && !garden.dirtyHabitat &&
        lastPlacement?.every((value, i) => value === placement[i])) return;
    lastPlacement = placement.slice();
    last = garden.time;
    advance();
    visibility.fill(0);
    stats.visiblePlants = 0;
    left = WIDTH; top = HEIGHT; right = bottom = -1;
    const t = state.timeOfDay;
    fog = 1 - smooth(clamp(t / 0.28, 0, 1));
    cloud = smooth(clamp((t - 0.05) / 0.2, 0, 1)) * (1 - smooth(clamp((t - 0.55) / 0.23, 0, 1)));
    golden = Math.exp(-(((t - 0.68) / 0.16) ** 2));
    twilight = smooth(clamp((t - 0.72) / 0.26, 0, 1));
    lampRadius = clamp(4 * pitch, 72, 240);
    ground(cx, cy, pitch, phaseX, phaseY);
    if (state.plateGalleryMode) {
      const count = garden.plates.length;
      for (let i = 0; i < count; i++) {
        const x = count <= 5 ? (i - Math.floor(count / 2)) * 208 : (i % 5 - 2) * 212;
        const y = count <= 5 ? 0 : (Math.floor(i / 5) * 2 - 1) * 145;
        plant(i, 640 + x, 360 + y, 128, true);
      }
    } else field(cx, cy, pitch);
    if (twilight) {
      for (let i = 0; i < PIXELS; i++) {
        if (!visibility[i] || BLUE_NOISE[i & 4095] >= twilight * 128) continue;
        if (i < WIDTH || i % WIDTH === WIDTH - 1 || visibility[i - WIDTH + 1] !== visibility[i]) {
          pixels[i] = colour[24];
        }
      }
    }
    const [wx, wy, radius, intensity] = garden.fireball;
    if (intensity > 0.01) {
      const x = 640 + (wx - state.anchorX) * pitch - cx, y = 360 + (wy - state.anchorY) * pitch - cy;
      const r = radius * pitch * Math.min(1, intensity);
      for (let py = Math.max(0, Math.floor(y - r)); py < Math.min(HEIGHT, y + r); py++) {
        for (let px = Math.max(0, Math.floor(x - r)); px < Math.min(WIDTH, x + r); px++) {
          const d = Math.hypot(px - x, py - y) / r;
          if (d < 1) pixels[py * WIDTH + px] = colour[[12, 12, 13, 17, 18][Math.floor(5 * d)]];
        }
      }
    }
    if (right >= 0) reticle();
    present(placement);
  }
  return {
    draw, upload() {}, limit: 8192, destroy() {},
    keyAt: index => visibility[index],
    recordAt: slot => active.subarray(slot * 16, slot * 16 + 16),
  };
}
