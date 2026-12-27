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
    'format_tape_line', 'format_specimen', 'format_specimen_lineage', 'replay_encode', 'replay_decode']) {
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
  expect(wasm.bg_tick(...state, 1 / 60, 1, frame, 304, placement, 4, event, 25) & 12).toBe(12);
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
  expect(record).toContain('share-plant');
  expect(record).toContain('6 m');
  const carried = wasm.bg_format_specimen_lineage(pioneer, 16, 0x05061010, 0x80808007, 42, html, 4096);
  expect(new TextDecoder().decode(bytes(html, carried))).toContain('Carried by bird');
  const { replayCodec } = await import('./replay.js');
  const codec = replayCodec(wasm, alloc);
  const events = Array.from({ length: 64 }, (_, i) => ({ tickDelta: 500 + i, kind: i % 5 + 1, param: 2, x: 1000, y: 511 }));
  const code = codec.encode(0xfedcba98, events);
  expect(code.length).toBe(694);
  expect(codec.decode(code)).toEqual({ seed: 0xfedcba98, events });
  expect(codec.decode('!')).toBeNull();
  expect(codec.decode(codec.encode(42, []))).toEqual({ seed: 42, events: [] });

  const hit = alloc(12);
  const dock = (await asset('index.html').text()).split('id="tools"')[1];
  const buttons = [...dock.matchAll(/aria-keyshortcuts="(\d)".*?<\/svg>(\w+)<\/button>/g)];
  expect(buttons.map(([, key, name]) => [key, name])).toEqual([
    ['1', 'Inspect'], ['2', 'Fireball'], ['3', 'Spring'], ['4', 'Breed'],
  ]);
  for (const [tool, action] of [1, 2, 3, 4].entries()) {
    wasm.bg_set_tool(...state, tool);
    wasm.bg_tick(...state, 1 / 60, 2, frame, 304, placement, 4, event, 25);
    expect(words(frame + 48, 1)[0]).toBe(Number(tool === 0));
    wasm.bg_pointer_down(...state, 640, 360);
    expect(wasm.bg_pointer_up(...state, 640, 360, hit, 3)).toBe(action);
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
  const n = wasm.bg_format_tape_line(pioneer, 16, html, 96);
  expect(new TextDecoder().decode(bytes(html, n))).toMatch(/^.{15} · Leucanthemum vulgare$/);
});

test('the import-free Blood engine serves full gardens and sparse packets through workers', async () => {
  const { module, instance } = await WebAssembly.instantiate(await asset('blood_engine.wasm').arrayBuffer());
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const name of ['constants', 'init_masks', 'init_weights', 'gen_corpus', 'breed_corpus', 'train_steps',
    'decode_chunk', 'unmasked_legality', 'clear_sim', 'spring_flow', 'init_world', 'eco_step', 'sound_metrics', 'fire_ignite', 'fire_step']) {
    expect(typeof instance.exports[`eng_${name}`]).toBe('function');
  }
  expect(instance.exports.eng_init_world.length).toBe(15);
  expect(instance.exports.eng_eco_step.length).toBe(33);
  expect(instance.exports.eng_sound_metrics.length).toBe(17);
  const { createWasmEngine } = await import('./engine_bridge.js');
  const { post, destroy } = await createWasmEngine();
  const startUrl = '/api/grow/start?mode=wetland_surge&seed=1051';
  const start = post(startUrl);
  const controller = new AbortController();
  const cancelled = post('/api/grow/step?steps=100', controller.signal);
  controller.abort();
  await expect(cancelled).rejects.toHaveProperty('name', 'AbortError');
  expect((await start).headers.get('X-Selection-Mode')).toBe('wetland_surge');
  const garden = await post('/api/grow/step?steps=200&final=1');
  expect(garden.headers.get('X-Step')).toBe('200');
  expect(garden.headers.get('X-Alive-Plants')).toBe('524288');
  expect(garden.data.byteLength).toBe(8388608);
  expect(new Uint8Array(garden.data).every((byte, i) => i % 16 !== 15 || byte === 2)).toBe(true);
  const initial = await post('/api/eco/step?tick=0');
  expect(initial.data.ground.every((b, i) => i % 4 < 2 || b === 128)).toBe(true);
  const guilds = initial.data.birds.filter((_, i) => i % 12 === 4);
  expect([0, 1, 2].map(guild => guilds.filter(value => value === guild).length)).toEqual([160, 64, 4]);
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
    expect(data.birds).toBeInstanceOf(Float32Array);
    expect(data.birds.length).toBe(228 * 12);
    expect(data.birds.every(Number.isFinite)).toBe(true);
    expect(data.stats.length).toBe(6);
    expect(data.stats[5]).toBeGreaterThan(0);
    expect(data.stats[5]).toBe(data.birds.filter((n, i) => i % 12 === 5 && n > 0).length);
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
  const { data: metrics } = await post('/api/sound/metrics?cx=512&cy=256&vw=128&vh=72&wind=1');
  expect(metrics).toBeInstanceOf(Float32Array);
  expect(metrics.length).toBe(11);
  expect(metrics.every(n => n >= 0 && n <= 1)).toBe(true);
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
  expect(Bun.hash(reset.data.birds)).toEqual(Bun.hash(initial.data.birds));
  destroy();
}, 30000);

test('WebGPU compiles the garden shaders', async () => {
  const names = ['common', 'cull_recruit', 'bake_atlas', 'splat_vis', 'resolve_dither', 'fauna_seeds', 'blit'];
  const sources = Object.fromEntries(await Promise.all(names.map(async name =>
    [name, await asset(`shaders/${name}.wgsl`).text()])));
  expect(sources.resolve_dither).toMatch(/@binding\(17\)\s+var<storage, read> groundField: array<u32>/);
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
        ? ['birdShadows', 'faunaSeeds', 'birdBodies']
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
