import { expect, test } from 'bun:test';

const asset = name => Bun.file(new URL(name, import.meta.url));

test('garden entry point loads the import-free Blood client and its WebGPU shaders', async () => {
  expect(await asset('index.html').text()).toContain('<script type="module" src="./host.js"></script>');
  expect(await asset('host.js').exists()).toBe(true);
  const { module, instance } = await WebAssembly.instantiate(await asset('blood_client.wasm').arrayBuffer());
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const wasm = instance.exports;
  for (const name of ['state_size', 'frame_size', 'init', 'set_viewport', 'tick', 'wheel', 'pointer_down',
    'pointer_move', 'pointer_up', 'set_tool', 'set_wind', 'set_turnover', 'set_uploading',
    'set_burning', 'play_wave', 'select_slot', 'reset_view', 'parse_fire', 'parse_patch',
    'format_tape_line', 'format_specimen', 'format_specimen_lineage', 'gpu_plan_frame', 'fill_default_ground',
    'apply_patch_flags', 'wave_params', 'chunk_step', 'sim_clock', 'key_command', 'format_readings']) {
    expect(typeof wasm[`bg_${name}`]).toBe('function');
  }
  wasm.__wasm_call_ctors?.();
  const alloc = size => {
    const ptr = wasm.blood_alloc(size, 16) >>> 0;
    expect(ptr).toBeGreaterThan(0);
    return ptr;
  };
  const bytes = (ptr, size) => new Uint8Array(wasm.memory.buffer, ptr, size);
  const words = (ptr, size) => new Uint32Array(wasm.memory.buffer, ptr, size);
  expect(wasm.bg_state_size()).toBe(512);
  expect(wasm.bg_frame_size()).toBe(304);
  const state = [alloc(512), 512], rgba = alloc(512), ramps = alloc(128), noise = alloc(16384);
  wasm.bg_init(...state, rgba, 128, ramps, 32, noise, 4096);
  expect(new Float32Array(wasm.memory.buffer, rgba, 4)[3]).toBe(1);
  expect(new Set(words(noise, 4096)).size).toBeGreaterThan(1);
  expect(words(ramps, 32).some(Boolean)).toBe(true);
  const frame = alloc(304), placement = alloc(16), event = alloc(25 * 4);
  wasm.bg_set_viewport(...state, 1280, 720, 1280, 720, 1);
  wasm.bg_set_uploading(...state, 1);
  wasm.bg_set_uploading(...state, 0);
  wasm.bg_play_wave(...state, 200, 0.01, 1);
  wasm.bg_set_turnover(...state, 3);
  expect(wasm.bg_tick(...state, 0.005, 1, frame, 304, placement, 4, event, 25) & 12).toBe(4);
  expect(words(frame + 272, 1)[0]).toBe(3);
  expect(wasm.bg_tick(...state, 1 / 60, 1, frame, 304, placement, 4, event, 25) & 8).toBe(8);
  expect(words(frame + 276, 1)[0]).toBe(200);
  expect(new Float32Array(wasm.memory.buffer, placement, 4)[2]).toBe(1);

  const genome = [2,4,5,6,16,1,4,8,0,4,13,1,9,8,7,1];
  const packet = Uint8Array.of(66,71,70,82, 1,0,0,0, 1,0,0,0, 2,0,0,0,
    3,0,0,0, 9,8,7,1, 6,0,0,0, ...genome);
  const input = alloc(packet.length), fire = alloc(524288 * 4), slots = alloc(4);
  const pioneer = alloc(16), summary = alloc(20), html = alloc(4096);
  bytes(input, packet.length).set(packet);
  expect(wasm.bg_parse_fire(input, packet.length, fire, 524288, slots, 1, pioneer, 16, summary, 5)).toBe(1);
  expect([...words(summary, 5)]).toEqual([1, 1, 2, 3, 6]);
  expect(words(fire, 4)[3]).toBe(0x01070809);
  expect(words(slots, 1)[0]).toBe(6);
  expect([...bytes(pioneer, 16)]).toEqual(genome);
  const length = wasm.bg_format_specimen(pioneer, 16, 42, html, 4096);
  const plate = new TextDecoder().decode(bytes(html, length));
  expect(plate).toContain('Leucanthemum vulgare');
  expect(plate).toContain('class="close"');
  const lineage = wasm.bg_format_specimen_lineage(pioneer, 16, 0x02061010, 0x80808007, 42, html, 4096);
  const record = new TextDecoder().decode(bytes(html, lineage));
  expect(record).not.toContain('share-plant');
  expect(record).toContain('6 m');

  const hit = alloc(12);
  const dock = (await asset('index.html').text()).split('id="tools"')[1];
  const buttons = [...dock.matchAll(/aria-keyshortcuts="(\d)"[^>]*>.*?<span class="label">(\w+)<\/span><\/button>/g)];
  expect(buttons.map(([, key, name]) => [key, name])).toEqual([
    ['1', 'Inspect'], ['2', 'Fireball'], ['3', 'Spring'], ['4', 'Breed'],
  ]);
  for (const [tool, action] of [1, 2, 3, 4].entries()) {
    wasm.bg_set_tool(...state, tool);
    wasm.bg_tick(...state, 1 / 60, 2, frame, 304, placement, 4, event, 25);
    expect(words(frame + 48, 1)[0]).toBe(Number(tool === 0));
    const radius = new Float32Array(wasm.memory.buffer, frame + 52, 1)[0];
    expect(radius).toBe(tool === 3 ? 36 : 0);
    wasm.bg_pointer_down(...state, 641, 361);
    expect(wasm.bg_pointer_up(...state, 641, 361, hit, 3)).toBe(action);
    if (tool === 3) {
      wasm.bg_tick(...state, 1 / 60, 2, frame, 304, placement, 4, event, 25);
      const f = new Float32Array(wasm.memory.buffer, frame, 76);
      const target = new Float32Array(wasm.memory.buffer, hit, 3);
      expect(target[2]).toBe(radius);
      for (const [axis, size] of [1280, 720].entries()) {
        const pixel = Math.round(f[16 + axis] * size);
        expect(f[18 + axis] + (f[axis] + pixel - size / 2 + 0.5) / f[2]).toBeCloseTo(target[axis], 3);
      }
    }
    wasm.bg_pointer_down(...state, 640, 360);
    expect(wasm.bg_pointer_move(...state, 680, 360)).toBe(1);
    expect(wasm.bg_pointer_up(...state, 680, 360, hit, 3)).toBe(0);
  }
  const patch = alloc(36), summaryOut = alloc(12);
  words(patch, 5).set([0x54504742, 1, 15, 1, 33]);
  bytes(patch + 20, 16).set(genome);
  expect(wasm.bg_parse_patch(patch, 36, slots, 1, pioneer, 16, summaryOut, 3)).toBe(1);
  expect(words(slots, 1)[0]).toBe(33);
  expect([...words(summaryOut, 3)]).toEqual([1, 15, 1]);
  expect(wasm.bg_apply_patch_flags(slots, 1, 1, 1, fire, 524288, summaryOut, 2)).toBe(1);
  expect(words(fire, 34)[33]).toBe(0x06000000);
  expect([...words(summaryOut, 2)]).toEqual([33, 33]);
  const text = length => new TextDecoder().decode(bytes(html, length));
  const line = text(wasm.bg_format_tape_line(pioneer, 16, html, 96));
  expect(line).toMatch(/^.{15} · Leucanthemum vulgare$/);

  expect(wasm.bg_ui_state_size()).toBe(4096);
  const ui = [alloc(wasm.bg_ui_state_size()), wasm.bg_ui_state_size()];
  bytes(...ui).fill(255);
  wasm.bg_ui_init(...ui);
  wasm.bg_set_tool(...state, 0);
  expect(wasm.bg_touch_down(...state, ...ui, 7, 600, 360)).toBe(0);
  expect(wasm.bg_touch_down(...state, ...ui, 9, 680, 360)).toBe(1);
  expect(wasm.bg_touch_move(...state, ...ui, 9, 760, 360) & 2).toBe(2);
  expect(wasm.bg_touch_up(...state, ...ui, 9, 760, 360, hit, 3)).toBe(0);
  expect(wasm.bg_touch_up(...state, ...ui, 7, 600, 360, hit, 3)).toBe(0);
  wasm.bg_touch_down(...state, ...ui, 10, 640, 360);
  expect(wasm.bg_touch_move(...state, ...ui, 10, 680, 360) & 1).toBe(1);
  wasm.bg_touch_cancel(...state, ...ui, 10);
  expect(wasm.bg_touch_down(...state, ...ui, 11, 640, 360)).toBe(0);
  expect(wasm.bg_touch_up(...state, ...ui, 11, 640, 360, hit, 3)).toBe(1);

  const pick = alloc(25 * 4);
  words(pick, 25).fill(0);
  expect(wasm.bg_pick_nearest(pick, 25, 5, 5, 30, 40, 32, 42)).toBe(0);
  words(pick, 25).set([42, 0, 0, 0, 0, 0, 0, 0x80000001]);
  expect(wasm.bg_pick_nearest(pick, 25, 5, 5, 30, 40, 32, 42) >>> 0).toBe(0x80000001);
  expect(wasm.bg_pick_nearest(pick, 9, 3, 3, 0, 0, 0, 0)).toBe(42);

  const points = length => text(length).trim().split(/\s+/).map(pair => pair.split(',').map(Number));
  for (let rate = 1; rate <= 24; rate++) wasm.bg_record_rate(...ui, rate, html, 512);
  const scope = points(wasm.bg_record_rate(...ui, 25, html, 512));
  expect(scope).toHaveLength(24);
  expect(scope.at(-1)).toEqual([63, 1]);
  const loss = (value, reset) => points(wasm.bg_record_loss(...ui, value, reset, html, 512));
  expect(loss(3, 1)).toEqual([[1, 2]]);
  expect(loss(1, 0).map(([, y]) => y)).toEqual([2, 22]);
  expect(loss(2, 1)).toEqual([[1, 2]]);
  const tape = alloc(32);
  bytes(tape, 32).fill(0);
  expect(wasm.bg_sample_tape(tape, 32, ...ui, html, 96)).toBe(0);
  bytes(tape + 16, 16).set(genome);
  expect(text(wasm.bg_sample_tape(tape, 32, ...ui, html, 96))).toBe(line);
  expect(Array.from({ length: 11 }, (_, i) => wasm.bg_grow_step(i) >>> 0))
    .toEqual([0, 200, 500, 1000, 2000, 4000, 7000, 11000, 15000, 20000, 0xffffffff]);

  const out = alloc(16);
  expect(wasm.bg_pop_action(...ui, out, 4)).toBe(0);
  wasm.bg_queue_action(...ui, 2, 0, -3, 512);
  wasm.bg_queue_action(...ui, 1, 6, 1024, 9);
  expect(wasm.bg_pop_action(...ui, out, 4)).toBe(1);
  expect([...words(out, 4)]).toEqual([2, 0, 0, 511]);
  expect(wasm.bg_pop_action(...ui, out, 4)).toBe(1);
  expect([...words(out, 4)]).toEqual([1, 6, 1023, 9]);
  wasm.bg_queue_flight(...ui, 12, 6, 30, 40);
  expect(wasm.bg_pop_flight(...ui, 11, out, 3)).toBe(0);
  expect(wasm.bg_pop_flight(...ui, 12, out, 3)).toBe(1);
  expect([...words(out, 3)]).toEqual([30, 40, 6]);
  wasm.bg_queue_action(...ui, 5, 1, 0, 0);
  wasm.bg_queue_flight(...ui, 15, 6, 30, 40);
  wasm.bg_clear_queues(...ui);
  expect(wasm.bg_pop_action(...ui, out, 4)).toBe(0);
  expect(wasm.bg_pop_flight(...ui, 15, out, 3)).toBe(0);
});

test('the import-free Blood engine serves full gardens and sparse packets through workers', async () => {
  const { module, instance } = await WebAssembly.instantiate(await asset('blood_engine.wasm').arrayBuffer());
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const name of ['constants', 'init_masks', 'init_weights', 'gen_corpus', 'breed_corpus', 'breed_patch', 'train_steps',
    'decode_chunk', 'unmasked_legality', 'clear_sim', 'spring_flow', 'init_world', 'eco_step', 'fire_ignite', 'fire_step',
    'bridge_init', 'bridge_slice', 'bridge_route', 'bridge_record_decode', 'bridge_record_train',
    'bridge_record_patch', 'bridge_after_fire', 'bridge_headers']) {
    expect(typeof instance.exports[`eng_${name}`]).toBe('function');
  }
  expect(instance.exports.eng_breed_patch.length).toBe(27);
  expect(instance.exports.eng_init_world.length).toBe(13);
  expect(instance.exports.eng_eco_step.length).toBe(31);
  const { createWasmEngine } = await import('./engine_bridge.js');
  const { post, destroy } = await createWasmEngine();
  const status = await post('/api/status');
  expect(status.headers.get('X-Total-Steps')).toBe('20000');
  expect(status.headers.get('X-Epoch')).toBe('0');
  const startUrl = '/api/grow/start?mode=wetland_surge&seed=1051';
  const start = post(startUrl);
  const controller = new AbortController();
  const cancelled = post('/api/grow/step?steps=100', controller.signal);
  controller.abort();
  await expect(cancelled).rejects.toHaveProperty('name', 'AbortError');
  expect((await start).headers.get('X-Selection-Mode')).toBe('wetland_surge');
  const garden = await post('/api/grow/step?steps=200&final=1');
  expect(garden.headers.get('X-Step')).toBe('200');
  const aliveCount = Number(garden.headers.get('X-Alive-Plants'));
  expect(aliveCount).toBeGreaterThan(450000);
  expect(aliveCount).toBeLessThan(500000);
  expect(garden.data.byteLength).toBe(8388608);
  const raw = new Uint8Array(garden.data);
  let living = 0;
  for (let i = 0; i < raw.length; i += 16) {
    const water = raw[i + 1] >= 7 || (raw[i + 1] >= 6 && raw[i] <= 1);
    if (raw[i + 15] !== 0) {
      expect(raw[i + 15]).toBe(2);
      if (water) expect([88, 120]).toContain(raw[i + 4]);
      living++;
    } else {
      expect(water).toBe(true);
    }
  }
  expect(living).toBe(aliveCount);
  const initial = await post('/api/eco/step?tick=0');
  expect(initial.data.ground.every((b, i) => i % 4 < 2 || b === 128)).toBe(true);
  expect(initial.data.fauna.filter((value, i) => i % 8 === 4 && value === 3).length).toBe(192);
  const spring = await post('/api/spring?x=512&y=256');
  expect(new TextDecoder().decode(spring.data.slice(0, 4))).toBe('BGPT');
  expect(Number(spring.headers.get('X-Total-Tokens'))).toBe(15728640 + new DataView(spring.data).getUint32(8, true));
  let totalTokens = Number(spring.headers.get('X-Total-Tokens'));
  let landed = false;
  for (let tick = 1; tick <= 20; tick++) {
    const { data, headers } = await post(`/api/eco/step?tick=${tick}&wx=1&wy=0.2&la=1&lx=512&ly=256`);
    expect(data.fauna).toBeInstanceOf(Float32Array);
    expect(data.seeds).toBeInstanceOf(Float32Array);
    expect(data.fauna.length).toBe(32768);
    expect(data.seeds.length).toBe(32768);
    expect(data.stats.length).toBe(5);
    expect(data.stats[1]).toBeGreaterThan(0);
    expect(data.stats[2]).toBeGreaterThan(0);
    if (tick === 1 || tick % 10 === 0) {
      expect(data.ground.byteLength).toBe(2097152);
      expect(data.ground.some((b, i) => i % 4 >= 2 && b !== 128)).toBe(true);
    } else expect(data.ground).toBeUndefined();
    const patch = new DataView(data.patch.buffer);
    expect(patch.getUint32(0, true)).toBe(0x54504742);
    expect(patch.getUint32(4, true)).toBe(data.stats[0]);
    totalTokens += data.stats[4];
    expect(Number(headers.get('X-Total-Tokens'))).toBe(totalTokens);
    if (data.stats[0] && !landed) {
      const { data: lineage } = await post(`/api/lineage?slot=${patch.getUint32(16, true)}`);
      expect(lineage.parentage >>> 24).toBeGreaterThan(0);
      expect(lineage.ground & 255).toBeLessThanOrEqual(7);
      landed = true;
    }
  }
  expect(landed).toBe(true);
  const distant = await post('/api/lineage?slot=1025');
  const breed = await post('/api/breed?x=512&y=256&radius=36');
  const patch = new DataView(breed.data);
  expect(patch.getUint32(0, true)).toBe(0x54504742);
  const count = patch.getUint32(4, true);
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(16384);
  expect(patch.byteLength).toBe(16 + 20 * count);
  expect(patch.getUint32(8, true)).toBe(count * 15);
  expect(Number(breed.headers.get('X-Total-Tokens'))).toBe(totalTokens + count * 15);
  const slots = Array.from({ length: count }, (_, i) => patch.getUint32(16 + 20 * i, true));
  expect(new Set(slots).size).toBe(count);
  expect(slots.every(slot => Math.hypot(slot % 1024 - 512, Math.floor(slot / 1024) - 256) < 80)).toBe(true);
  expect((await post('/api/lineage?slot=1025')).data).toEqual(distant.data);
  const burst = await post('/api/burst');
  expect(Number(burst.headers.get('X-Alive-Plants'))).toBeLessThan(524288);
  for (const url of ['/api/fire/ignite?x=64&y=256', '/api/fire/step?dt=0.05']) {
    const fire = await post(url);
    expect(new TextDecoder().decode(fire.data.slice(0, 4))).toBe('BGFR');
  }
  await post(startUrl);
  const again = await post('/api/grow/step?steps=200&final=1');
  expect(Bun.hash(again.data)).toEqual(Bun.hash(garden.data));
  const reset = await post('/api/eco/step?tick=0');
  expect(Bun.hash(reset.data.ground)).toEqual(Bun.hash(initial.data.ground));
  expect(Bun.hash(reset.data.fauna)).toEqual(Bun.hash(initial.data.fauna));
  destroy();
}, 30000);

test('early Spring takes priority over growth and keeps the channel open through later checkpoints', async () => {
  const { createWasmEngine } = await import('./engine_bridge.js');
  const { post, destroy } = await createWasmEngine();
  try {
    const initial = post('/api/grow/start?mode=wetland_surge&seed=1051');
    const channel = new Set();
    function checkChannel(garden) {
      const records = new Uint8Array(garden.data);
      for (const slot of channel) {
        expect(records[slot * 16 + 1]).toBe(7);
        if (records[slot * 16 + 3] < 4) expect(records[slot * 16 + 15]).toBe(0);
      }
    }
    for (const [steps, x, y] of [[200,512,256], [300,790,40]]) {
      const growth = post(`/api/grow/step?steps=${steps}&final=0`);
      // Queue the first Spring alongside growth and the second after dispatch.
      if (steps === 300) await Promise.resolve();
      const spring = post(`/api/spring?x=${x}&y=${y}`);
      const first = await Promise.race([growth, spring]);
      const soil = new Uint8Array((await initial).data);
      if (steps === 200) expect(first.headers.get('X-Step')).toBe('0');
      expect(first.headers.get('X-Rivers')).toBe('1');
      expect(first.headers.get('X-Ground-Sync')).toBe('1');
      const before = channel.size;
      let coast = false;
      function collect({ data }) {
        const patch = new DataView(data);
        expect(patch.getUint32(0, true)).toBe(0x54504742);
        for (let i = 0; i < patch.getUint32(4, true); i++) {
          const at = 16 + 20 * i, slot = patch.getUint32(at, true);
          if (patch.getUint8(at + 5) !== 7) continue;
          if (slot % 1024 === 0) coast = true;
          if (soil[slot * 16 + 1] < 6) channel.add(slot);
        }
      }
      collect(first);
      expect(coast).toBe(false);
      expect(channel.size).toBeGreaterThan(before);
      const step = () => post('/api/river/step?dt=0.05');
      let result = await step();
      checkChannel(await growth);
      collect(result);
      for (let tick = 1; tick < 600 && result.headers.get('X-Rivers') !== '0'; tick++) {
        result = await step();
        collect(result);
      }
      expect(result.headers.get('X-Rivers')).toBe('0');
      expect(result.headers.get('X-Ground-Sync')).toBe('1');
      expect(coast).toBe(true);
      expect(channel.size - before).toBeGreaterThan(100);
      const ground = new Uint8Array((await post('/api/ground')).data);
      expect(ground.byteLength).toBe(2097152);
      expect(ground.some((byte, i) => i % 4 >= 2 && byte !== 128)).toBe(true);
    }
    checkChannel(await post('/api/grow/step?steps=500&final=1'));
  } finally { destroy(); }
}, 30000);

async function shaderSources() {
  const names = ['common', 'cull_recruit', 'bake_atlas', 'splat_vis', 'resolve_dither', 'fauna_seeds', 'blit'];
  return Object.fromEntries(await Promise.all(names.map(async name =>
    [name, await asset(`shaders/${name}.wgsl`).text()])));
}

test('WebGPU compiles the garden shaders', async () => {
  const sources = await shaderSources();
  expect(sources.resolve_dither).toMatch(/@binding\(16\)\s+var<storage, read> groundField: array<u32>/);
  expect(sources.resolve_dither).not.toContain('plantState');
  // Run Dawn with a null backend so shader validation works on machines without a GPU.
  const compiler = Bun.spawn([process.execPath, '-e', `
    import { create } from 'webgpu@0.6.2';
    const gpu = create(['backend=null']);
    const device = await (await gpu.requestAdapter()).requestDevice();
    const sources = await Bun.stdin.json();
    device.pushErrorScope('validation');
    for (const [label, source] of Object.entries(sources)) {
      const code = label === 'blit' || label === 'common' ? source : sources.common + '\\n' + source;
      const module = device.createShaderModule({ label, code });
      const info = await module.getCompilationInfo();
      for (const m of info.messages) {
        if (m.type === 'error') throw new Error(label + ':' + m.lineNum + ' ' + m.message);
      }
      if (label === 'blit') device.createRenderPipeline({ layout: 'auto',
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'bgra8unorm' }] } });
      const entryPoints = label === 'fauna_seeds'
        ? ['faunaSeeds']
        : Array.from(source.matchAll(/@compute\\s+@workgroup_size\\([^)]+\\)\\s+fn\\s+(\\w+)/g), match => match[1]);
      for (const entryPoint of entryPoints) {
        device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
      }
    }
    const error = await device.popErrorScope();
    if (error) throw new Error(error.message);
    device.destroy();
  `], { stdin: new Blob([JSON.stringify(sources)]), stderr: 'inherit' });
  expect(await compiler.exited).toBe(0);
}, 30000);

test.skipIf(process.platform !== 'darwin')('Metal: ten botanical lifecycles, windfall, fire tile edges, groundcover and palette resolve', async () => {
  const runner = Bun.spawn([process.execPath, '-e', `
    import { create, globals } from 'webgpu@0.6.2';
    import assert from 'node:assert/strict';
    // Keep Dawn's instance alive while its asynchronous readback callbacks run.
    globalThis.gpu = create(['backend=metal']);
    const { instance } = await WebAssembly.instantiate(await Bun.file(${JSON.stringify(asset('blood_client.wasm').name)}).arrayBuffer());
    instance.exports.__wasm_call_ctors?.();
    await (${checkWoodland})(gpu, globals, await Bun.stdin.json(), assert, instance.exports, ${checkTurf});
    delete globalThis.gpu;
  `], { stdin: new Blob([JSON.stringify(await shaderSources())]), stderr: 'inherit' });
  expect(await runner.exited).toBe(0);
}, 30000);

async function checkWoodland(gpu, globals, sources, assert, wasm, checkTurf) {
  const { GPUBufferUsage: B, GPUTextureUsage: T, GPUMapMode } = globals;
  const device = await (await gpu.requestAdapter()).requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: 8 } });
  try {
    device.pushErrorScope('validation');
    const trees = [64,65,66,67,68,69,70,71,113,122,64]; // Last pine grows at elevation 5.
    const woody = [...trees,22,72,73,74,75,96,97,105,112,119];
    const plants = [...woody,49,50,51,79,89,90,76,80,85,88,16];
    const traits = new Map([
      [49, [6,9,12,10,1,0,0,12,9,9]], // Festuca rubra
      [76, [13,11,14,10,4,5,0,1,10,11]], // Dryopteris filix-mas
      [80, [14,12,14,10,0,1,0,0,9,4]], // Sphagnum palustre
      [85, [15,14,1,11,4,1,4,12,9,8]], // Sempervivum tectorum
      [88, [15,13,15,2,4,9,1,0,10,0]], // Nymphaea alba
      [16, [1,4,8,0,4,13,1,9,8,7]], // Leucanthemum vulgare
    ]);
    const genomes = Uint8Array.from(plants.flatMap((token, i) =>
      [i === trees.length - 1 ? 5 : 2,4,5,6,token,...(traits.get(token) ?? [1,2,0,2,0,4,4,0,8,15]),1]));
    const pixels = 128 * 128;
    const bytes = plants.length * pixels * 4;
    const wilts = [0,0,0,0,0.14,0.36,0.69,0.87,0.999,0,0.4,0.001,0.57,0.95];
    const sampleBytes = (wilts.length+1)*bytes;
    const screenBytes = 1280*720*4;
    const scenes = [0,0.36,0.87,0.999,'fire'];
    const overviewSteps = [0.17,0.84,0.999];
    const buf = (size, usage = B.STORAGE) => device.createBuffer({ size, usage: usage | B.COPY_SRC | B.COPY_DST });
    const atlas = device.createTexture({ size: [4096,128,6], format: 'r32uint',
      usage: T.TEXTURE_BINDING | T.STORAGE_BINDING }).createView({ dimension: '2d-array' });
    const habitats = [
      { name: 'woodland', groundInk: 1, elev: 2, moist: 4, canopy: 1, pitch: 24 },
      { name: 'scree', groundInk: 5, elev: 7, moist: 1, canopy: 7, pitch: 24 },
      { name: 'water', groundInk: 7, elev: 2, moist: 7, canopy: 1, pitch: 24 },
      { name: 'overview', groundInk: 1, elev: 2, moist: 4, canopy: 1, pitch: 3 },
    ];
    const stripBytes = 1280*64*4;
    const cells = 1024*32;
    const buffers = [buf(304,B.UNIFORM),buf(2048),buf(cells*16),buf(2048),buf(4096),buf(32+524288*8+65536*4),
      buf(698880*8),buf(48,B.STORAGE|B.INDIRECT),atlas,atlas,buf(screenBytes),buf(16384,B.UNIFORM),buf(640,B.UNIFORM),
      buf(sampleBytes),buf(512),buf(524289*8),buf(524288*4),buf(28000*4),buf(28000*16),buf(16,B.UNIFORM),buf(2048),buf(2048)];
    const frame = new Uint32Array(76);
    const f = new Float32Array(frame.buffer);
    f[2] = 1;
    frame[8] = 6;
    frame[10] = 0xffffffff;
    frame[68] = 2;
    frame[70] = plants.length;
    const write = (index, data) => device.queue.writeBuffer(buffers[index], 0, data);
    const alloc = size => wasm.blood_alloc(size,16) >>> 0;
    const rgba = alloc(512), ramps = alloc(128), noise = alloc(16384);
    wasm.bg_init(alloc(512),512,rgba,128,ramps,32,noise,4096);
    write(11,new Uint32Array(wasm.memory.buffer,noise,4096));
    device.queue.writeBuffer(buffers[12],512,wasm.memory.buffer,ramps,128);
    write(0, frame);
    write(2, genomes);
    function pass(code, entryPoint, indices, constants = {}) {
      const module = device.createShaderModule({ code: sources.common + '\n' + code });
      const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint, constants } });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: indices.map(binding =>
        ({ binding, resource: buffers[binding] === atlas ? atlas : { buffer: buffers[binding] } })) });
      return (x,y=1,z=1) => {
        const encoder = device.createCommandEncoder();
        if (entryPoint === 'cullRecruit') encoder.clearBuffer(buffers[5],0,32);
        const compute = encoder.beginComputePass();
        compute.setPipeline(pipeline);
        compute.setBindGroup(0, group);
        if (entryPoint.startsWith('splat')) compute.dispatchWorkgroupsIndirect(buffers[7],x);
        else compute.dispatchWorkgroups(x,y,z);
        compute.end();
        device.queue.submit([encoder.finish()]);
      };
    }
    const landscapeBytes = plants.length*16*16*4;
    const sceneBytes = (scenes.length*3+overviewSteps.length*2+2)*screenBytes;
    const patchBytes = 6*buffers[1].size;
    const censusBytes = 112*4*4; // Guild flags, area, ivory count and maximum ink.
    const transitionBytes = 9*16+8;
    const stage = device.createBuffer({ size: sampleBytes+8*buffers[3].size+buffers[14].size+landscapeBytes+sceneBytes+habitats.length*stripBytes+censusBytes+transitionBytes+patchBytes+32,
      usage: B.MAP_READ | B.COPY_DST });
    let offset = 0;
    function capture(index, size = buffers[index].size) {
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(buffers[index], 0, stage, offset, size);
      device.queue.submit([encoder.finish()]);
      const start = offset;
      offset += size;
      return () => new Uint32Array(readback,start,size/4);
    }
    const cull = pass(sources.cull_recruit, 'cullRecruit', [0,1,2,3,4,5,6,14,15]);
    const bake = pass(sources.bake_atlas, 'bakeAtlas', [0,1,4,5,8]);
    const sample = pass(`@compute @workgroup_size(8,8)
      fn sample(@builtin(global_invocation_id) id: vec3u) {
        let step = id.z / ${plants.length}u;
        let slot = id.z % ${plants.length}u;
        var v = views[slot];
        v.growth = array<f32,4>(0.25,0.55,0.85,1.)[min(3u,step)];
        let wilt = array<f32,${wilts.length}>(${wilts.join(',')})[step];
        let ready = step!=9u && step!=10u;
        v.pose.w = pack2x16unorm(vec2f(wilt,select(0.,0.5,ready)));
        v.pose.z = pack2x16unorm(vec2f(1.));
        let hit = plantTap(slot,v,vec2i(id.xy),true);
        if step==3u {
            let original = loadPlate(v,vec2f(id.xy)+0.5);
            resolved[${wilts.length*plants.length}u*16384u+id.z%${plants.length}u*16384u+id.y*128u+id.x] = original & 0xffffffu;
        }
        let material = select(0u,hit.mat,hit.ink!=0u);
        resolved[id.z*16384u+id.y*128u+id.x] = (hit.ink & 0xffffffu) | (material << 24u);
      }`, 'sample', [1,4,9,13]);
    cull(1);
    const jobs = capture(5,32);
    bake(256,plants.length);
    sample(16,16,plants.length*wilts.length);
    const platesAtSteps = capture(13);
    const classify = pass(`@compute @workgroup_size(112)
      fn classify(@builtin(global_invocation_id) id: vec3u) {
        let g = vec4u(0u,id.x+16u,0u,0u);
        resolved[id.x] = guild(g) | (u32(isCanopy(g)) << 4u) | (u32(isShrub(g)) << 5u);
      }`, 'classify', [13]);
    classify(1);
    const guilds = capture(13,112*4);

    // Use the real splat and resolve pipelines on separated plates. A vertical
    // minification probe must reconstruct the same winner under nonzero wind.
    const arrange = pass(`@compute @workgroup_size(${plants.length})
      fn arrange(@builtin(global_invocation_id) id: vec3u) {
        let centre = vec2i(80+160*i32(id.x%8u),140+175*i32(id.x/8u));
        views[id.x].origin = centre-rootAnchorFor(isCanopy(activeGenomes[id.x]));
        views[id.x].pose.w = pack2x16unorm(vec2f(frame.waveAge,0.82));
        views[id.x].pose.z = pack2x16unorm(vec2f(1.));
      }`, 'arrange', [0,1,4]);
    const prepare = pass(sources.cull_recruit,'prepareDispatch',[0,5,7,15]);
    const splat = pass(sources.splat_vis,'splatTiles',[0,1,4,5,9,10]);
    const canopy = pass(sources.splat_vis,'splatCanopy',[0,1,4,5,9,10]);
    const makeResolve = (constants, extra = '', entry = 'resolveDither') =>
      pass(sources.resolve_dither + extra,entry,[0,1,2,4,5,9,10,11,12,13,14,16],constants);
    const resolve = makeResolve();
    const screens = scenes.map(scene => {
      if (scene === 'fire') {
        write(14,new Uint32Array(woody.length).fill(230));
        f[2] = 1;
        write(0,frame);
        cull(1);
      }
      f[2] = 44;
      f[65] = scene === 'fire' ? 0 : scene;
      write(0,frame);
      write(10,new Uint32Array(screenBytes/4));
      arrange(1);
      prepare(1);
      splat(24);
      canopy(36);
      const before = capture(10);
      resolve(160,90);
      return { before, after: capture(10), ink: capture(13,screenBytes) };
    });
    write(14,new Uint32Array(woody.length).fill(0x01000000));
    cull(1);
    const ash = capture(1);
    write(14,new Uint32Array(woody.length));
    f[2] = 1;
    write(0,frame);
    cull(1);
    // An older checkpoint can remain live past the herb lifespan. A local replacement is explicit.
    const state = new Uint32Array(512);
    const age = new Float32Array(state.buffer);
    const previous = genomes.slice();
    for (const i of plants.keys()) {
      age[i*4] = 90;
      age[i*4+1] = 1;
      state[i*4+3] = 257;
      genomes[i*16+1]++;
      genomes[i*16+15]++;
    }
    f[67] = 1;
    frame[68] = 3;
    write(0,frame);
    write(2,genomes);
    write(3,state);
    cull(1);
    const refined = capture(1,32), refinedState = capture(3,32);
    frame[68] = 1;
    write(0,frame);
    write(2,previous.subarray(0,32));
    cull(1);
    const climate = capture(3,16);
    write(2,new Uint32Array(4));
    write(14,new Uint32Array([0x06000000,0x06000000]));
    cull(1);
    const flooded = capture(1,32), washed = capture(3,32), consumed = capture(14,8);
    frame[68] = 0;
    write(0,frame);
    write(1,previous);
    write(2,genomes);
    write(3,state);
    cull(1);
    const aged = capture(3);
    write(14,new Uint32Array(woody.length).fill(0x02000000));
    cull(1);
    const landed = capture(3);
    const fire = capture(14);
    const advance = dt => {
      f[64] = dt;
      write(0,frame);
      cull(1);
      return capture(3);
    };
    const lifetimes = [2.6,4.2,9.5,17];
    const bandOf = token => {
      if (trees.includes(token)) return 3;
      if (woody.includes(token)) return 2;
      return [16,85,88].includes(token) ? 0 : 1;
    };
    const timed = lifetimes.map((time,i) => advance(time - (lifetimes[i-1] ?? 0)));
    write(1,genomes);
    write(3,Uint32Array.from(state,(word,i) => i%4 === 3 ? word : 0));
    const growing = advance(1);
    // Load the same specimens at a landscape rung, including hidden branches.
    frame[8] = 3;
    frame[68] = 2;
    write(0,frame);
    cull(1);
    bake(256,1);
    const landscape = pass(`@compute @workgroup_size(8,8)
      fn landscape(@builtin(global_invocation_id) id: vec3u) {
        resolved[id.z*256u+id.y*16u+id.x] = plantTap(id.z,views[id.z],vec2i(id.xy),true).ink;
      }`, 'landscape', [1,4,9,13]);
    landscape(2,2,plants.length);
    const distant = capture(13,landscapeBytes);
    const overview = pass(sources.splat_vis,'splatOverview',[0,4,5,10]);
    frame[8] = 0;
    frame[68] = 0;
    f[2] = 16;
    f[64] = 0;
    write(0,frame);
    const dots = overviewSteps.map(w => {
      for (const [i,token] of plants.entries()) {
        age[4*i] = w*lifetimes[bandOf(token)];
        state[4*i+3] = 259;
      }
      write(3,state);
      write(10,new Uint32Array(screenBytes/4));
      cull(1);
      prepare(1);
      overview(12);
      resolve(160,90);
      return { visible: capture(10), ink: capture(13,screenBytes) };
    });
    const targets = [2, 4].map(pitch => {
      f[2] = pitch;
      f[13] = 36;
      f[16] = f[17] = 0.25;
      write(0,frame);
      resolve(160,90);
      return capture(13,screenBytes);
    });
    // Place the top left pixel at the garden origin and resolve 64 rows without plants.
    write(10,new Uint32Array(screenBytes/4));
    f[0] = 640;
    f[1] = 360;
    f[13] = 0;
    const floors = habitats.map(({ elev, moist, canopy, pitch }) => {
      f[2] = pitch;
      write(0,frame);
      write(2,new Uint32Array(cells*4).fill(elev | moist << 8 | 5 << 16 | 6 << 24));
      write(16,new Uint32Array(cells).fill(canopy | 210 << 8 | 0x80800000));
      resolve(160,8);
      return capture(13,stripBytes);
    });
    // Rung six fits 32 plates per atlas row. Count only plant hits, under fixed daylight.
    const audit = pass(sources.resolve_dither + `
      @group(0) @binding(17) var<storage, read_write> counts: array<atomic<u32>>;
      @compute @workgroup_size(8,8)
      fn audit(@builtin(global_invocation_id) id: vec3u) {
        let v = views[id.z];
        let d = vec2i(id.xy);
        if samplePlant(id.z,v,d).ink==0u { return; }
        let ink = plantInk(v.origin+d,id.z,0u,Light(1.,0.));
        atomicAdd(&counts[id.z*3u],1u);
        atomicAdd(&counts[id.z*3u+1u],u32(ink==12u));
        atomicMax(&counts[id.z*3u+2u],ink);
      }`, 'audit', [0,1,2,4,9,10,11,12,14,16,17]);
    frame.fill(0);
    frame[8] = 6;
    frame[10] = 0xffffffff;
    frame[68] = 2;
    frame[70] = 32;
    f[3] = 8.9;
    const census = [16,48,80,112].map(first => {
      const count = Math.min(32,128-first);
      const batch = new Uint8Array(128*16);
      for (let i = 0; i < count; i++) batch.set([2,4,5,6,first+i,1,4,8,0,4,8,1,8,8,8,1],i*16);
      write(2,batch);
      f[2] = 1;
      write(0,frame);
      cull(1);
      bake(256,count);
      f[2] = 64;
      write(0,frame);
      write(17,new Uint32Array(count*3));
      audit(40,40,count);
      return capture(17,count*12);
    });
    const scatter = pass(sources.splat_vis,'scatterPatch',[1,17,18,19,20,21]);
    const scattered = (published, uploading) => {
      write(19,new Uint32Array([2,0,published,uploading]));
      scatter(1);
      return [capture(1),capture(20),capture(21)];
    };
    write(1,new Uint32Array(512).fill(1));
    write(17,new Uint32Array([127,3,4]));
    write(18,new Uint32Array([2,3,4,5,6,7,8,9,10,11,12,13]));
    const breed = scattered(1,0);
    write(18,new Uint32Array([14,15,16,17,18,19,20,21]));
    const spring = scattered(0,1);
    await stage.mapAsync(GPUMapMode.READ);
    const readback = stage.getMappedRange().slice(0);
    stage.destroy();
    const validation = await device.popErrorScope();
    assert.equal(validation,null,validation?.message);
    assert.equal(jobs()[0],plants.length-trees.length,'non-canopy splats');
    assert.equal(jobs()[7],trees.length,'canopy splats');
    const patched = new Uint32Array(512);
    patched.set([2,3,4,5],127*4);
    patched.set([6,7,8,9],3*4);
    const active = new Uint32Array(512).fill(1);
    assert.deepEqual(breed[0](),active);
    assert.deepEqual(breed[1](),new Uint32Array(512));
    assert.deepEqual(breed[2](),patched);
    patched.set([14,15,16,17],127*4);
    patched.set([18,19,20,21],3*4);
    assert.deepEqual(spring[0](),active,'cull consumes the scour cause after upload');
    assert.deepEqual(spring[1](),patched);
    assert.deepEqual(spring[2](),patched);
    for (const [i, read] of floors.entries()) {
      const { name, groundInk } = habitats[i];
      const inks = new Set(read());
      assert([...inks].every(id => id < 32), `off palette on ${name}`);
      assert(inks.has(groundInk), `missing terrain on ${name}`);
      for (const id of [12,13,14,17,18]) {
        assert.equal(inks.has(id), name === 'woodland', `fungi ink ${id} on ${name}`);
      }
    }
    for (const [i, read] of targets.entries()) {
      const ink = read();
      const center = 180 * 1280 + 320, radius = 72 * (i + 1);
      assert.equal(ink[center], 8, 'Breed centre');
      assert.equal(ink[center + radius + 1 + 1280], 0, 'outside the ring');
      assert.equal(ink[center + radius + 1280], 8, 'Breed radius scales with pitch');
      assert.equal(ink[center + radius - 1280], 0, 'gap between dashes');
    }
    const organ = m => (m >>> 12) & 7;
    const ramp = m => (m >>> 8) & 7;
    const render = step => plants.map((_,i) => {
      const start = (step*plants.length+i)*pixels;
      return platesAtSteps().subarray(start,start+pixels);
    });
    const mature = render(3), flush = render(4), drift = render(5), snag = render(6), flat = render(7);
    const gone = render(8), miss = render(9), dyingMiss = render(10), onset = render(11), settling = render(12), buried = render(13);
    const original = render(wilts.length);
    const mat = m => m >>> 24;
    const area = plate => plate.filter(Boolean).length;
    for (const [i,token] of plants.entries()) {
      assert(mature[i].every((m,p) => m === original[i][p]), `fully open live plate ${token}`);
      assert(onset[i].every((m,p) => m === mature[i][p]), `live threshold ${token}`);
      assert(area(mature[i]) > 0, `empty mature plant ${token}`);
      assert.equal(area(gone[i]),0, `residue ${token}`);
      assert.equal(area(dyingMiss[i]),0, `dying seedling on atlas miss ${token}`);
    }
    for (const [step,growth] of [0.25,0.55,0.85,1].entries()) {
      const plates = render(step);
      for (const [i,token] of woody.entries()) {
        const plate = plates[i];
        assert(plate.filter(m => organ(m) === 2).length > 12, `crown ${token} at ${growth}`);
        if (growth < 0.82) assert(!plate.some(m => organ(m) >= 4), `fruit ${token} at ${growth}`);
        if (i < trees.length) {
          const top = plate.findIndex(Boolean)/128;
          const root = plate.findLastIndex(Boolean)/128;
          assert(root >= 124 && top < 116, `root and crown ${token} at ${growth}`);
          assert(plate.subarray(0, Math.floor((top+root)/2)*128).some(m => organ(m) === 2), `upper canopy ${token}`);
        }
      }
    }
    for (const [i,token] of woody.entries()) {
      const ink = mature[i];
      assert(ink.some(m => m & 0x800), `hidden wood ${token}`);
      assert(ink.some(m => organ(m) >= 4), `flowers or fruit ${token}`);
      const evergreen = [64,65,73,74,75,96,97,112].includes(token);
      assert(flush[i].some(m => mat(m) === (evergreen ? 2 : 1)), `first colour ${token}`);
      assert(drift[i].some(m => mat(m) === 2), `russet ${token}`);
      assert(ink.every((m,p) => organ(m) !== 1 || drift[i][p] === m), `stationary wood ${token}`);
      assert(ink.every((m,p) => p >= 114*128 || organ(snag[i][p]) === Number(organ(m) === 1 || !!(m & 0x800))), `snag ${token}`);
      if (token === 70) assert(ink.some((m,p) => (m & 0x800800) === 0x800800 && ramp(snag[i][p]) === 1));
      assert(!miss[i].some(Boolean), `floating bud on atlas miss ${token}`);
      assert(distant().subarray(i*256,(i+1)*256).some(m => m & 0x800), `landscape wood ${token}`);
    }
    const groups = [[66,67,68,69,70,71,113,122],[22,72,105,119],[73,74,75,96,97,112],[64,65],
      [49,50,51,79,89,90],[76,77,78],[80,81,82],[88,120],[83,84,85,86,87,117]];
    for (const [genus,packed] of guilds().entries()) {
      const token = genus+16;
      const start = genus%32*3;
      const [area,ivory,maxInk] = census[genus >> 5]().subarray(start,start+3);
      assert(area >= 16, `genus ${token}: only ${area} pixels`);
      assert(maxInk < 32, `genus ${token}: off-palette ink ${maxInk}`);
      const limit = packed & 0x30 ? 0.35 : 0.70;
      assert(ivory <= area*limit, `genus ${token}: ${ivory}/${area} ivory pixels exceeds ${limit*100}%`);
      const kind = groups.findIndex(group => group.includes(token))+1 || 10;
      const form = 16*Number(trees.includes(token))+32*Number(woody.includes(token) && !trees.includes(token));
      assert.equal(packed,kind | form,`guild and wood flags ${token}`);
    }
    const [oak,pine,grass,fern,moss,rosette,lily,herb] = [67,64,49,76,80,85,88,16].map(t => plants.indexOf(t));
    const top = plate => Math.floor(plate.findIndex(Boolean)/128);
    for (const [i,material,organId] of [[oak,2,2],[pine,2,2],[grass,3,4],[herb,7,4]]) {
      const airborne = drift[i].filter((m,p) => mat(m) === material && organ(m) === organId && !mature[i][p] && p < 112*128);
      assert(airborne.length > 12, `detached organs ${plants[i]}`);
    }
    assert(snag[oak].some((m,p) => p >= 118*128 && !mature[oak][p] && mat(m) === 2), 'leaf duff');
    assert(flat[oak].some((m,p) => organ(m) === 1 && p%128 === 64 && Math.floor(p/128) === 116), 'upright weathering snag');
    assert(top(flat[oak]) > top(snag[oak]) && area(buried[oak]) < area(flat[oak]), 'snag weathers down into humus');
    assert(top(flat[grass]) > top(drift[grass]) && area(buried[grass]) < area(flat[grass]), 'grass cures and weathers in place');
    assert(flush[fern].some(m => mat(m) === 2) && top(flat[fern]) > top(drift[fern]), 'fronds brown and recede in place');
    for (const [i,material] of [[moss,5],[rosette,7],[lily,6]]) {
      assert(drift[i].some(m => mat(m) === material) && drift[i].some(m => m && !mat(m)), `drying front ${plants[i]}`);
      assert(snag[i].every(m => !m || mat(m) === material || mat(m) === 4), `settled material ${plants[i]}`);
      assert(area(snag[i]) > 0 && area(snag[i]) <= area(drift[i]) && area(flat[i]) < area(snag[i]), `receding rim ${plants[i]}`);
    }
    assert(drift[lily].filter(m => organ(m) === 4).length < mature[lily].filter(m => organ(m) === 4).length, 'closing cup');
    assert(area(flat[lily]) > 0 && area(flat[lily]) < area(snag[lily]), 'last pad rim at the waterline');
    assert(settling[herb].some((m,p) => mat(m) === 7 && p%128 > 90), 'petals move downwind');
    assert(top(flat[herb]) > top(drift[herb]) && area(buried[herb]) < area(flat[herb]), 'stem dries and recedes cleanly');
    for (const [i,scene] of scenes.entries()) {
      const { before, after, ink } = screens[i];
      const winners = after();
      assert.equal(before().findIndex((key,p) => key !== winners[p]),-1, `splat/resolve mismatch at ${scene}`);
      assert.equal(ink().findIndex(id => id >= 32),-1, `off palette at ${scene}`);
      assert.equal(winners.some(Boolean),scene !== 0.999, `coverage at ${scene}`);
    }
    const overviewCounts = dots.map(({ visible }) => {
      const counts = new Uint8Array(plants.length);
      for (const key of visible()) if (key) counts[key & 0x7ffff]++;
      return counts;
    });
    const [tinted,exiting,empty] = overviewCounts;
    assert(tinted.every(Boolean) && exiting.some(Boolean) && exiting.some(n => !n) && !empty.some(Boolean), 'staggered plant exit');
    assert(exiting.every((n,i) => !n || n === tinted[i]), 'whole overview plants exit together');
    const pairs = [[13,14],[13,14],[15,18],[15,18],[14,5],[15,18],[15,4],[7,1],[5,4],[5,4]];
    const colours = dots[0].ink();
    assert(dots[0].visible().every((key,p) => {
      if (!key) return true;
      const kind = guilds()[plants[key & 0x7ffff]-16] & 15;
      return pairs[kind-1].includes(colours[p]);
    }), 'overview guild tint');
    const burning = screens.at(-1);
    const chars = burning.ink();
    for (const i of [oak,pine]) {
      const belongs = key => key && (key & 0x7ffff) === i;
      const wood = burning.after().filter(belongs);
      assert(wood.length > 100 && wood.length === screens[0].after().filter(belongs).length, 'burning tree stays standing');
      assert(burning.after().every((key,p) => !belongs(key) || [6,0,18,15].includes(chars[p])), 'char and embers');
      assert.equal(ash()[i*4+3],0,'ash clears the plant');
    }
    assert(mature[0].findIndex(Boolean) < mature[trees.length-1].findIndex(Boolean) - 32*128);
    assert.deepEqual(refined(),new Uint32Array(genomes.buffer,0,8),'training replaces woody genomes');
    assert.equal(refinedState()[3],513,'training revises the plate without wilt');
    assert.equal(new Float32Array(refinedState().buffer,refinedState().byteOffset)[1],1,'training retains mature growth');
    assert(climate()[3] & 2,'climate starts woody senescence');
    assert.deepEqual(flooded().subarray(0,4),new Uint32Array(4),'scour clears a wilting tree immediately');
    assert.deepEqual(flooded().subarray(4),new Uint32Array(previous.buffer,16,4),'scour replaces a tree with a shoot');
    assert.deepEqual([...washed()],[0,0,0,513,0,0,0,769],'scour clears age, growth and wilt');
    assert(!consumed().some(Boolean),'scour and landing flags consumed');
    assert.deepEqual(plants.map((_,i) => !!(aged()[i*4+3] & 2)),plants.map((_,i) => i >= woody.length));
    assert(woody.every((_,i) => landed()[i*4+3] & 2));
    assert(!fire().some(Boolean), 'landing flags consumed');
    const ranges = [[4,6.5],[6,9],[12,18],[28,42]];
    for (const [i,token] of plants.entries()) {
      const band = bandOf(token);
      const [lo,hi] = ranges[band];
      const duration = 1 / new Float32Array(growing().buffer, growing().byteOffset)[4*i+1];
      assert(duration >= lo - 0.001 && duration <= hi + 0.001, `growth ${token}: ${duration}`);
      assert.deepEqual(timed.map(read => !!(read()[i*4+3] & 2)), lifetimes.map(t => t < lifetimes[band]), `senescence ${token}`);
    }
    await checkTurf({ device, buffers, buf, write, makeResolve, assert, B, GPUMapMode, stripBytes });
  } finally { device.destroy(); }
}

async function checkTurf({ device, buffers, buf, write, makeResolve, assert, B, GPUMapMode, stripBytes }) {
  device.pushErrorScope('validation');
  const cells = 1024*512;
  buffers[1] = buf(cells*16);
  buffers[2] = buf(cells*16);
  buffers[4] = buf(cells*32);
  buffers[14] = buf(cells*4);
  const resolve = makeResolve();
  const bare = makeResolve({ TURF: 0 });
  const error = await device.popErrorScope();
  assert.equal(error,null,error?.message);
  const frame = new Uint32Array(76);
  const f = new Float32Array(frame.buffer);
  f[4] = 4;
  f[18] = 512;
  f[19] = 256;
  frame[8] = 4;
  frame[10] = 0xffffffff;
  const stage = device.createBuffer({ size: stripBytes, usage: B.MAP_READ | B.COPY_DST });
  async function strip(pitch, wind = 0, draw = resolve) {
    f[2] = pitch;
    f[7] = wind;
    // Centre the sampled rows in the garden even at pitch 1.
    f[1] = 360;
    write(0,frame);
    draw(160,8);
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(buffers[13],0,stage,0,stripBytes);
    device.queue.submit([encoder.finish()]);
    await stage.mapAsync(GPUMapMode.READ);
    const pixels = new Uint32Array(stage.getMappedRange()).slice();
    stage.unmap();
    return pixels;
  }
  function habitat({ elev = 2, moist = 4, canopy = 7, ash = 0, flowX = 0 } = {}) {
    // Soil 0 and light 1 keep the meadow substrate below ink 2.
    write(2,new Uint32Array(cells*4).fill(elev | moist << 8 | 1 << 24));
    write(16,new Uint32Array(cells).fill(canopy | 210 << 8 | (128 + flowX*64) << 16 | 128 << 24));
    write(14,new Uint32Array(cells).fill(ash << 8));
  }
  habitat();
  const pitches = [1,4,5,6.5,8,12,16,32];
  const turf = ink => [2,10,11].includes(ink);
  for (const pitch of pitches) {
    const soil = await strip(pitch);
    assert(soil.includes(1) && !soil.some(turf), `bare meadow at ${pitch}`);
  }
  write(1,Uint32Array.from({ length: cells*4 },(_,i) => i%4 === 3 ? 1 << 24 : 0));
  const setGrowth = g => {
    const viewData = new Float32Array(cells*8);
    for (let i = 0; i < cells; i++) viewData[i*8 + 3] = g;
    write(4,viewData);
  };
  setGrowth(0);
  assert(!(await strip(12)).some(turf), 'no turf pop-in at growth 0');
  setGrowth(0.3);
  const partialCount = (await strip(12)).filter(turf).length;
  setGrowth(1);
  const fullCount = (await strip(12)).filter(turf).length;
  assert(partialCount > 0 && partialCount < fullCount, 'turf grows in smoothly with plant growth');
  for (const pitch of pitches) {
    const ground = await strip(pitch,0,bare);
    const meadow = await strip(pitch);
    const marks = meadow.filter((ink,i) => ink !== ground[i]);
    assert(marks.every(turf) && marks.includes(11), `meadow inks at ${pitch}`);
    assert(marks.length > meadow.length*0.01 && marks.length <= meadow.length*0.28, `coverage at ${pitch}`);
    assert(marks.filter(ink => ink === 10).length <= marks.length*0.03, `highlights at ${pitch}`);
  }
  frame[71] = 63 << 8;
  const beforeWrap = await strip(4);
  frame[71] = 0;
  f[19] += 0.25;
  const afterWrap = await strip(4);
  f[19] -= 0.25;
  assert.deepEqual(beforeWrap.subarray(1280),afterWrap.subarray(0,-1280),'world dashes across camera wrap');
  const west = await strip(32,-4), east = await strip(32,4);
  const moved = west.filter((ink,i) => ink !== east[i]).length;
  const anchored = west.filter((ink,i) => turf(ink) && ink === east[i]).length;
  assert(west.includes(10) && moved > 500, 'swaying meadow tips');
  assert(anchored > moved * 0.4, 'anchored grass roots');
  habitat({ elev: 5 });
  const alpine = await strip(32), alpineSoil = await strip(32,0,bare);
  const sedge = alpine.filter((ink,i) => ink !== alpineSoil[i]);
  assert(sedge.length > 0 && sedge.length < west.filter(turf).length && sedge.every(ink => ink === 11), 'thin alpine sedge');
  habitat({ canopy: 1 });
  const floor = await strip(32,0,bare), woods = await strip(32,4);
  const moss = woods.filter((ink,i) => ink !== floor[i]);
  assert(moss.includes(2) && moss.includes(11) && moss.every(ink => ink === 2 || ink === 11), 'moss cushions');
  assert.deepEqual(woods,await strip(32,-4),'wind-still forest floor');
  for (const cap of [12,13,14,17,18]) {
    assert(floor.includes(cap) && floor.every((ink,i) => ink !== cap || woods[i] === cap), `fungi ink ${cap}`);
  }
  for (const scene of [{ ash: 20 }, { moist: 7 }, { elev: 7 }]) {
    habitat(scene);
    assert.deepEqual(await strip(32),await strip(32,0,bare),JSON.stringify(scene));
  }
  habitat({ moist: 7, flowX: -0.25 });
  const delta = await strip(24);
  assert.deepEqual(new Set(delta),new Set([1,7]),'quiet blue delta without foam');
  f[4] += 0.25;
  assert.notDeepEqual(await strip(24),delta,'drifting delta ripples');
  habitat({ moist: 7, flowX: -1.75 });
  const rapids = await strip(24);
  const foam = rapids.filter(ink => ink === 24).length;
  assert(foam > rapids.length * 0.03 && foam < rapids.length * 0.4,'whitewater highlights over blue rapids');

  // Force the full 5x5 scan. Record the tile decision above the palette bits.
  device.pushErrorScope('validation');
  const unskipped = makeResolve({}, `
    @compute @workgroup_size(8,8)
    fn allFire(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
      let hot = fireTileHot(vec2i(id.xy),lane);
      resolvePixel(id,true);
      if hot { resolved[id.y*1280u+id.x] |= 256u; }
    }`, 'allFire');
  const fireError = await device.popErrorScope();
  assert.equal(fireError,null,fireError?.message);
  habitat({ moist: 7 });
  frame[71] = 0x100000;
  frame[12] = 1;
  f.set([0.25,0.04],16);
  for (const pitch of [1,24]) {
    frame[8] = pitch === 1 ? 0 : 4;
    const fire = new Uint32Array(cells);
    // At pitch 1 the bottom-right halo cell is lane 15's third read (index 143).
    fire[265*1024+521] = 255;
    // The flame starts at a workgroup corner (640,24) at both pitches.
    fire[(256+24/pitch)*1024+512] = 255;
    fire[257*1024+503] = 255 << 16;
    fire[257*1024+530] = 220 << 8;
    write(14,fire);
    frame[11] = 1;
    f.set([512-320/pitch,256+32/pitch,1,1],20);
    const reference = await strip(pitch,0,unskipped);
    const actual = await strip(pitch);
    const edge = 7*1280 + (pitch === 1 ? 647 : 607);
    assert(reference[edge] & 256, `two-cell fire halo at ${pitch}`);
    assert.equal(reference[32*1280+320] & 256,0, `cold orb tile at ${pitch}`);
    assert.equal(actual.findIndex((ink,i) => ink !== (reference[i] & 255)),-1, `fire tile clipping at ${pitch}`);
    const row = y => actual.subarray(y*1280+640,y*1280+640+pitch);
    assert(row(24).some(ink => [12,13,17,18].includes(ink)), `flame at tile edge at ${pitch}`);
    assert(row(23).some(ink => ink === 14 || ink === 15), `firelight across tile edge at ${pitch}`);
    assert(actual[32*1280+320] >= 12, `cold tile orb at ${pitch}`);
  }
  stage.destroy();
}
