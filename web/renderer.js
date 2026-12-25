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

function camera(state) {
  if (state.plateGalleryMode) return { x: 512, y: 256, zoomOctave: 6 };
  if (state.plateSlot >= 0) {
    const { x, y } = cellToWorld(state.plateSlot);
    return { x: x + 0.5, y: y + 0.5, zoomOctave: 6 };
  }
  return { x: state.cameraX, y: state.cameraY, zoomOctave: state.zoomOctave };
}

export function createGardenRenderer(canvas, options = {}) {
  const state = {
    season: 8, windSpeed: 1, mortalityRate: 1, cameraX: 512, cameraY: 256,
    zoomOctave: 0, plateSlot: -1, showHabitatOverlay: false, plateGalleryMode: false,
  };
  const stats = { fps: 0, frameMs: 0, visiblePlants: 0, rung: 0, atlasHits: 0,
    atlasMisses: 0, recruitedTotal: 0, backend: 'webgpu' };
  const garden = {
    state, stats, active: new Uint8Array(COUNT * 16), pending: null,
    habitat: new Uint8Array(COUNT * 4), visibility: new Uint32Array(PIXELS),
    plates: (options.testPlates ?? PLATES).map(p => bytes(p.genome ?? p, 16)),
    custom: null, initial: null, dirtyHabitat: true, dirtyGenomes: false,
    revision: 0, time: 0, scale: 1, destroyed: false,
  };
  if (garden.plates.length !== 5) throw new RangeError('The gallery requires five genomes');
  setState(options.state ?? {});
  if (canvas.style) canvas.style.imageRendering = 'pixelated';
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  let backend, request, last;

  function draw(now) {
    if (garden.destroyed) return;
    const elapsed = last === undefined ? 0 : (now - last) / 1000;
    last = now;
    const dt = Math.min(0.25, elapsed);
    if (elapsed > 0) {
      stats.frameMs = stats.frameMs ? stats.frameMs * 0.9 + elapsed * 100 : elapsed * 1000;
      stats.fps = 1000 / stats.frameMs;
    }
    garden.time += dt;
    const { x, y, zoomOctave } = camera(state);
    const pitch = 1.25 * 2 ** zoomOctave;
    stats.rung = Math.round(zoomOctave);
    const cx = Math.round(x * pitch), cy = Math.round(y * pitch);
    backend.draw({ dt, pitch, cx, cy, dx: x * pitch - cx, dy: y * pitch - cy });
    garden.initial = null;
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
      backend = software(canvas.getContext('2d'), garden);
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
    state.plateSlot = clamp(Math.trunc(state.plateSlot), -1, COUNT - 1);
    state.mortalityRate = Math.max(0, state.mortalityRate);
    if (plateSlot !== state.plateSlot) garden.custom = null;
    if (plateSlot !== state.plateSlot || plateGalleryMode !== state.plateGalleryMode) garden.revision++;
  }

  function pickPlant(canvasCssX, canvasCssY) {
    const rect = canvas.getBoundingClientRect();
    const px = canvasCssX * WIDTH / rect.width, py = canvasCssY * HEIGHT / rect.height;
    if (!(px >= 0 && py >= 0 && px < WIDTH && py < HEIGHT)) return null;
    const { x, y, zoomOctave } = camera(state);
    const pitch = 1.25 * 2 ** zoomOctave;
    const offset = v => Math.round((v * pitch - Math.round(v * pitch)) * garden.scale) / garden.scale;
    const u = clamp(Math.floor(px + offset(x)), 0, WIDTH - 1);
    const v = clamp(Math.floor(py + offset(y)), 0, HEIGHT - 1);
    const key = garden.visibility[v * WIDTH + u];
    if (!key) return null;
    const slot = key & 0x7ffff;
    const record = state.plateGalleryMode ? garden.plates[slot]
      : slot === state.plateSlot && garden.custom ? garden.custom
      : garden.active.subarray(slot * 16, slot * 16 + 16);
    if (!record?.[15]) return null;
    return { slot, ...cellToWorld(slot), genome: record.slice(),
      habitat: garden.habitat.slice(slot * 4, slot * 4 + 4) };
  }

  return {
    ready, setState, pickPlant,
    setHabitat(data) {
      garden.habitat = bytes(data, COUNT * 4).slice();
      garden.dirtyHabitat = true;
    },
    setGenomes(data, epoch, immediate = false) {
      // Epoch is telemetry; the wire record's generation governs recruitment.
      garden.pending = bytes(data, COUNT * 16).slice();
      garden.dirtyGenomes = true;
      if (immediate) {
        // Replace every slot, including generation zero. A pinned preview or
        // last frame's picking keys must not outlive the checkpoint.
        garden.initial = garden.pending;
        garden.active.set(garden.initial);
        garden.custom = null;
        garden.visibility.fill(0);
        garden.revision++;
      }
    },
    getCamera: () => camera(state),
    getStats: () => ({ ...stats }),
    renderSpecimenPlate(genome16) {
      const record = bytes(genome16, 16);
      const slot = worldToCell(clamp(Math.floor(state.cameraX), 0, 1023), clamp(Math.floor(state.cameraY), 0, 511));
      setState({ plateSlot: state.plateSlot < 0 ? slot : state.plateSlot, plateGalleryMode: false });
      garden.custom = record.slice();
      garden.revision++;
    },
    destroy() {
      if (garden.destroyed) return;
      garden.destroyed = true;
      globalThis.cancelAnimationFrame?.(request);
      backend?.destroy();
    },
  };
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
  const texture = (label, width, height, format) => device.createTexture({ label, size: [width, height],
    format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }).createView();
  const frame = buffer('Frame', 160, uniform);
  const active = buffer('activeGenomes', COUNT * 16);
  const pending = buffer('pendingGenomes', COUNT * 16);
  const jobs = buffer('Jobs', 12 + COUNT * 8);
  const tags = buffer('Atlas tags', 1024 * 1024 * 8);
  const indirect = buffer('Dispatches', 24, B.STORAGE | B.INDIRECT);
  const atlas = texture('Material plates', 4096, 4096, 'r32uint');
  const visibility = buffer('Visibility', PIXELS * 4);
  const habitat = buffer('Habitat', COUNT * 4);
  const noise = buffer('Stipple', 4096 * 4);
  const inks = buffer('Inks', 640, uniform);
  const resolved = texture('Virtual canvas', WIDTH, HEIGHT, 'rgba8unorm');
  const placement = buffer('Placement', 16, uniform);
  // Binding numbers mirror common.wgsl. Each auto layout sees just the
  // resources statically referenced by that particular entry point.
  const bindings = [frame, active, pending, buffer('plantState', COUNT * 16),
    buffer('Views', COUNT * 16), jobs, tags, indirect, atlas, atlas, visibility,
    habitat, noise, inks, resolved];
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
    const group = device.createBindGroup({ label: entryPoint, layout: pipeline.getBindGroupLayout(0),
      entries: indices.map(binding => {
        const b = bindings[binding];
        return { binding, resource: b === atlas || b === resolved ? b : { buffer: b } };
      }) });
    passes[entryPoint] = { pipeline, group };
  }
  device.pushErrorScope('validation');
  await Promise.all([
    compute(modules.cull_recruit, 'cullRecruit', [0,1,2,3,4,5,6]),
    compute(modules.cull_recruit, 'prepareDispatch', [0,5,7]),
    compute(modules.bake_atlas, 'bakeAtlas', [0,1,4,5,8]),
    compute(modules.splat_vis, 'splatOverview', [0,4,5,10]),
    compute(modules.splat_vis, 'splatTiles', [0,4,5,9,10]),
    compute(modules.resolve_dither, 'resolveDither', [0,1,4,9,10,11,12,13,14]),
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

  // Never stall a frame for picking or telemetry. Read back the winning slots,
  // not a CPU approximation to the jitter, occlusion and scanline movement.
  const read = buffer('Picking', 12 + PIXELS * 4 + COUNT * 16, B.MAP_READ | B.COPY_DST);
  let lastRead = -Infinity, revision = -1, rung = -1, copiedRecruits = 0;
  function sample(encoder) {
    if (read.mapState !== 'unmapped' || garden.time - lastRead < 0.12) return;
    lastRead = garden.time;
    const snapshot = garden.revision;
    const refresh = stats.recruitedTotal !== copiedRecruits;
    const size = 12 + PIXELS * 4 + (refresh ? COUNT * 16 : 0);
    encoder.copyBufferToBuffer(jobs, 0, read, 0, 12);
    encoder.copyBufferToBuffer(visibility, 0, read, 12, PIXELS * 4);
    if (refresh) encoder.copyBufferToBuffer(active, 0, read, 12 + PIXELS * 4, COUNT * 16);
    return async () => {
      try {
        await read.mapAsync(GPUMapMode.READ, 0, size);
        if (garden.destroyed || snapshot !== garden.revision) return;
        const data = read.getMappedRange(0, size);
        const [visible, misses, recruited] = new Uint32Array(data, 0, 3);
        stats.visiblePlants = visible;
        stats.atlasMisses = misses;
        stats.atlasHits = rung ? visible - misses : 0;
        stats.recruitedTotal = recruited;
        garden.visibility.set(new Uint32Array(data, 12, PIXELS));
        if (refresh) {
          garden.active.set(new Uint8Array(data, 12 + PIXELS * 4));
          copiedRecruits = recruited;
        }
      } catch (e) {
        if (!garden.destroyed) console.error(e);
      } finally { read.unmap(); }
    };
  }

  const params = new ArrayBuffer(160);
  garden.plates.forEach((g, i) => new Uint8Array(params, 64 + i * 16, 16).set(g));
  function draw({ dt, pitch, cx, cy, dx, dy }) {
    const ratio = globalThis.devicePixelRatio || 1;
    // Bound the backing store by the viewport. With intrinsic CSS sizing,
    // increasing canvas.width must not recursively increase the next scale.
    const cssW = Math.min(canvas.clientWidth, globalThis.innerWidth ?? WIDTH);
    const cssH = Math.min(canvas.clientHeight, globalThis.innerHeight ?? HEIGHT);
    const scale = clamp(Math.round(ratio * Math.min(cssW / WIDTH, cssH / HEIGHT)), 1, 4);
    if (scale !== garden.scale) {
      canvas.width = WIDTH * scale;
      canvas.height = HEIGHT * scale;
      garden.scale = scale;
    }
    const wind = clamp(state.windSpeed, -3, 3) * (2 << stats.rung) * 0.035;
    new Float32Array(params).set([cx, cy, pitch, state.season, garden.time, dt, state.mortalityRate, wind]);
    new Uint32Array(params, 32).set([stats.rung, +!!garden.initial, state.plateSlot,
      +!!state.plateGalleryMode, +!!state.showHabitatOverlay, +!!garden.custom]);
    if (garden.custom) new Uint8Array(params, 144).set(garden.custom);
    write(frame, params);
    write(placement, new Float32Array([dx, dy, scale, scale]));
    if (garden.dirtyHabitat) write(habitat, garden.habitat);
    if (garden.dirtyGenomes) write(pending, garden.initial ?? garden.pending);
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(jobs, 0, 8);
    if (rung !== stats.rung || revision !== garden.revision) {
      encoder.clearBuffer(tags);
      revision = garden.revision;
      rung = stats.rung;
      lastRead = -Infinity;
    }
    function run(label, x, y = 1) {
      const { pipeline, group } = passes[label];
      const pass = encoder.beginComputePass({ label });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      if (x === 'indirect') pass.dispatchWorkgroupsIndirect(indirect, y);
      else pass.dispatchWorkgroups(x, y);
      pass.end();
    }
    run('cullRecruit', COUNT / 128);
    if (rung) {
      run('prepareDispatch', 1);
      run('bakeAtlas', 'indirect', 0);
    }
    encoder.clearBuffer(visibility);
    if (rung) run('splatTiles', 'indirect', 12);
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
    if (garden.initial && garden.initial !== garden.pending) write(pending, garden.pending);
  }
  return { draw, destroy() { context.unconfigure(); device.destroy(); } };
}

// Small deterministic drypoint fallback. Paint directly into a virtual pixel
// grid, not antialiased paths. Advance mortality independently of culling.
function seedFor(slot) {
  let x = slot + 1;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

function software(context, garden) {
  const { state, stats, active, visibility } = garden;
  const image = context.createImageData(WIDTH, HEIGHT);
  const pixels = new Uint32Array(image.data.buffer);
  const colour = INKS.map((_, i) => new Uint32Array(Uint8Array.of(
    ...RGB.slice(i * 3, i * 3 + 3).map(c => Math.round(c * 255)), 255).buffer)[0]);
  const deaths = new Float32Array(COUNT);
  const bayer = [0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5];
  let age = 0, last = -1, waiting = false;
  context.imageSmoothingEnabled = false;

  function advance() {
    if (garden.initial) {
      age = 0;
      for (let i = 0; i < COUNT; i++) {
        const seed = seedFor(i);
        deaths[i] = (11 + (seed & 255) * 48 / 255) * (1 - (seed >>> 16) / 65536);
      }
    }
    waiting ||= garden.dirtyGenomes && garden.pending !== garden.initial;
    if (!waiting || !garden.pending) return;
    waiting = false;
    for (let i = 0; i < COUNT; i++) {
      const at = i * 16;
      const old = active[at + 15], next = garden.pending[at + 15];
      if (!next || old === next || (old && (next + 255 - old) % 255 > 127)) continue;
      if (old && age <= deaths[i]) { waiting = true; continue; }
      active.set(garden.pending.subarray(at, at + 16), at);
      deaths[i] = age + 12 + (seedFor(i) & 255) * 48 / 255;
      stats.recruitedTotal++;
    }
  }

  function ground(cx, cy, pitch) {
    pixels.fill(colour[0]);
    if (state.plateGalleryMode || state.plateSlot >= 0) return;
    for (let y = 0; y < HEIGHT; y++) {
      const row = Math.floor((cy + y - 359.5) / pitch);
      if (row < 0 || row >= 512) continue;
      for (let x = 0; x < WIDTH; x++) {
        const col = Math.floor((cx + x - 639.5) / pitch);
        if (col < 0 || col >= 1024) continue;
        const h = worldToCell(col, row) * 4;
        const elev = garden.habitat[h], moist = garden.habitat[h + 1];
        const soil = garden.habitat[h + 2], sun = garden.habitat[h + 3];
        const test = bayer[((x + cx) & 3) + ((y + cy) & 3) * 4];
        // Match ground() in resolve_dither: wet channels, scree, timberline, loam.
        let ink;
        if (moist >= 6 && elev <= 1) ink = test < 3 ? 1 : 7;
        else if (elev >= 6) ink = test < clamp(1 + (elev - 6) * 5 + soil + sun - moist, 2, 14) ? 5 : 4;
        else if (elev === 5) ink = test < soil + sun - moist ? 3 : 2;
        else ink = test < 3 + sun + soil - moist ? 2 : 1;
        pixels[y * WIDTH + x] = colour[ink];
      }
    }
  }

  function plant(slot, x, y, size, focus) {
    const record = state.plateGalleryMode ? garden.plates[slot] : focus && garden.custom ? garden.custom : active;
    const offset = record === active ? slot * 16 : 0;
    if (!record[offset + 15]) return;
    stats.visiblePlants++;
    const seed = seedFor(slot);
    const kind = record[offset + 5], form = record[offset + 7];
    const deviation = Math.abs(state.season - record[offset + 13] - record[offset] * 0.45);
    const bloom = focus ? 1 : smooth(clamp((3.6 - deviation) / 3.15, 0, 1));
    const pigment = record[offset + 11];
    const ramp = bloom > 0.15 ? pigment * 4 : 0;
    const key = (focus ? 8191 : 1 + (slot >>> 10) * 15) << 19 | slot;
    const neighbour = !focus && state.plateSlot >= 0;
    const sway = focus || size < 8 ? 0 : Math.sin(garden.time + (slot & 1023) * 0.43) * size * 0.035 * state.windSpeed;
    function dot(u, v, index, shade, porous = false) {
      const dx = Math.round(u), dy = Math.round(v);
      const px = x + dx + Math.round(sway * (0.5 - dy / size)), py = y + dy;
      if (px < 0 || px >= WIDTH || py < 0 || py >= HEIGHT) return;
      const grain = (BLUE_NOISE[((seed + dx) & 63) + (((seed >>> 8) + dy) & 63) * 64] + 0.5) / 256;
      if (neighbour) {
        const margin = smooth(clamp((Math.hypot(px - 640, py - 360) - 91) / 124, 0, 1));
        if (grain >= 0.12 * margin) return;
      } else if ((!focus && state.showHabitatOverlay && grain < 0.74) || (porous && grain < 0.34)) return;
      const i = py * WIDTH + px;
      visibility[i] = key;
      const ink = focus && index === 0 && shade > 2.52 ? 6
        : RAMPS[index + clamp(Math.floor(shade + 1 - grain), 0, 3)];
      pixels[i] = colour[neighbour ? 11 : ink];
    }
    if (size <= 4) {
      const flower = pigment && (seed >>> 24) < bloom * 256;
      const variation = ((seed >>> 16) & 255) / 255;
      const leafShade = 3 * (0.73 + 0.19 * variation);
      const density = (pigment === 2 ? 0.38 : 0.14) + 0.16 * variation;
      const shade = flower ? 3 * (pigment === 1 ? 0.19 : pigment === 6 ? 0.73 : 1) * density : leafShade;
      const single = size === 2 && !(seed & 3);
      if (!single) dot(0, size === 2 ? 0 : 1, 0, leafShade);
      if (size === 4) dot(-1, 0, 0, leafShade, true);
      dot(single ? 0 : ((seed >>> 8) & 1) - 1, single ? 0 : -1, flower ? pigment * 4 : 0, shade, !single && !flower);
      return;
    }
    const root = size * 0.46, head = root - size * (0.49 + record[offset + 14] / 50);
    const lean = (seed % 17 - 8) / 128;
    for (let i = 0; i < root - head; i++) dot(i * lean, root - i, 0, focus ? 1.15 : 2.25);
    for (let k = 0; k < 6; k++) {
      const dir = k % 2 ? -1 : 1, base = size * (0.04 + k * 0.052);
      const length = size * (0.32 - k * 0.024);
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
    const umbel = kind === 2 || kind === 3;
    const clusters = umbel ? 11 : form === 5 ? 3 : kind > 3 ? 8 : 1;
    for (let j = 0; j < clusters; j++) {
      const t = j / clusters, dir = form === 3 || j % 2 ? 1 : -1;
      const u = size * (umbel ? (t - 0.45) * 0.68 : clusters === 1 ? 0 : dir * (0.06 + t * 0.16));
      const v = head + size * (umbel ? (t - 0.45) ** 2 * 0.38 : 0.35 * t);
      const node = umbel ? head + size * 0.25 : v + Math.abs(u) * 0.5;
      const stem = (root - node) * lean;
      const steps = Math.max(1, Math.ceil(Math.hypot(u, v - node)));
      for (let k = 0; k < steps; k++) dot(stem + u * k / steps, node + (v - node) * k / steps, 0, 1.8);
      const radius = Math.max(1, Math.round(size * (clusters === 1 ? 0.2 : form === 5 ? 0.115 : 0.056) * (0.4 + 0.6 * bloom)));
      for (let a = -radius; a <= radius; a++) for (let b = -radius; b <= radius; b++) {
        const d = Math.hypot(a, b) / radius;
        const teeth = kind === 1 ? 18 : form === 2 ? 4 : 5;
        if (d > 0.81 + 0.18 * Math.cos(teeth * Math.atan2(b, a))) continue;
        const centre = d < 0.34 && bloom > 0.25;
        dot(stem + u + a, v + b, centre ? 8 : ramp, centre ? 2 : (ramp === 4 ? 0.18 : 1.3) + d * 0.55);
      }
    }
  }

  function draw({ dt, pitch, cx, cy }) {
    age += dt * state.mortalityRate;
    if (garden.time - last < 0.1 && !garden.dirtyGenomes && !garden.dirtyHabitat) return;
    last = garden.time;
    advance();
    visibility.fill(0);
    stats.visiblePlants = 0;
    ground(cx, cy, pitch);
    if (state.plateGalleryMode) {
      for (let i = 0; i < 5; i++) plant(i, 640 + (i - 2) * 208, 360, 128, true);
      context.putImageData(image, 0, 0);
      return;
    }
    const s = 2 << stats.rung;
    const x0 = Math.max(0, Math.floor((cx - 640 - s) / pitch));
    const x1 = Math.min(1024, Math.ceil((cx + 640 + s) / pitch));
    const y0 = Math.max(0, Math.floor((cy - 360 - s) / pitch));
    const y1 = Math.min(512, Math.ceil((cy + 360 + s) / pitch));
    for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
      const slot = worldToCell(col, row);
      if (state.plateSlot === slot) continue;
      const seed = seedFor(slot);
      const x = 640 + Math.round((col + 0.21 + (seed & 255) * 0.58 / 255) * pitch) - cx;
      const y = 360 + Math.round((row + 0.21 + ((seed >>> 8) & 255) * 0.58 / 255) * pitch) - cy;
      if (x < -s/2 || y < -s/2 || x >= WIDTH + s/2 || y >= HEIGHT + s/2) continue;
      plant(slot, x, y, s, false);
    }
    if (state.plateSlot >= 0) plant(state.plateSlot, 640, 360, 128, true);
    context.putImageData(image, 0, 0);
  }
  return { draw, destroy() {} };
}
