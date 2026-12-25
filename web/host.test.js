import { expect, test } from 'bun:test';

const asset = name => Bun.file(new URL(name, import.meta.url));

test('garden entry point loads the import-free Blood client and its WebGPU shaders', async () => {
  expect(await asset('index.html').text()).toContain('<script type="module" src="./host.js"></script>');
  expect(await asset('host.js').exists()).toBe(true);
  const { module, instance } = await WebAssembly.instantiate(await asset('blood_client.wasm').arrayBuffer());
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const wasm = instance.exports;
  for (const name of ['state_size', 'frame_size', 'init', 'set_viewport', 'tick', 'wheel', 'pointer_down',
    'pointer_move', 'pointer_move_tool', 'pointer_up', 'set_tool', 'set_wind', 'set_turnover', 'set_uploading',
    'set_burning', 'play_wave', 'select_slot', 'reset_view', 'parse_fire', 'parse_patch', 'parse_empires', 'clear_empires',
    'format_tape_line', 'format_specimen']) {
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

  const hit = alloc(12);
  for (const tool of [3, 4, 5, 6]) {
    wasm.bg_set_tool(...state, tool);
    wasm.bg_pointer_down(...state, 640, 360);
    expect(wasm.bg_pointer_up(...state, 640, 360, hit, 3)).toBe(tool);
    if (tool === 4 || tool === 5) {
      wasm.bg_pointer_down(...state, 640, 360);
      expect(wasm.bg_pointer_move_tool(...state, 680, 360, hit, 3)).toBe(tool);
      expect(wasm.bg_pointer_up(...state, 680, 360, hit, 3)).toBe(0);
    }
  }
  const patch = alloc(64), summaryOut = alloc(44);
  words(patch, 5).set([0x54504742, 1, 15, 1, 33]);
  bytes(patch + 20, 16).set(genome);
  expect(wasm.bg_parse_patch(patch, 36, slots, 1, pioneer, 16, summaryOut, 3)).toBe(1);
  expect(words(slots, 1)[0]).toBe(33);
  expect([...words(summaryOut, 3)]).toEqual([1, 15, 1]);
  const n = wasm.bg_format_tape_line(pioneer, 16, html, 96);
  expect(new TextDecoder().decode(bytes(html, n))).toMatch(/^.{15} · Leucanthemum vulgare$/);
  words(patch, 12).set([0x4d454742, 1, 1, 15, 1, 0, 0, 0, 0, 0, 3, 1]);
  bytes(patch + 48, 16).set(genome);
  expect(wasm.bg_parse_empires(patch, 64, fire, 524288, slots, 1, pioneer, 16, summaryOut, 11)).toBe(1);
  expect([...words(summaryOut, 11)]).toEqual([1, 1, 15, 3, 3, 1, 0, 0, 0, 0, 0]);
  expect(words(fire, 4)[3]).toBe(0x03070809);
  wasm.bg_clear_empires(fire, 524288);
  expect(words(fire, 4)[3]).toBe(0x01070809);
});

test('WebGPU compiles the frontier lookup and garden shaders', async () => {
  const names = ['common', 'cull_recruit', 'bake_atlas', 'splat_vis', 'resolve_dither', 'blit'];
  const sources = Object.fromEntries(await Promise.all(names.map(async name =>
    [name, await asset(`shaders/${name}.wgsl`).text()])));
  // Run Dawn with a null backend so shader validation works on machines without a GPU.
  const compiler = Bun.spawn([process.execPath, '-e', `
    import { create } from 'webgpu@0.6.2';
    const gpu = create(['backend=null']);
    const device = await (await gpu.requestAdapter()).requestDevice();
    const { common, ...modules } = await Bun.stdin.json();
    for (const [label, source] of Object.entries(modules)) {
      const code = label === 'blit' ? source : common + '\\n' + source;
      const info = await device.createShaderModule({ label, code }).getCompilationInfo();
      for (const m of info.messages) {
        if (m.type === 'error') throw new Error(label + ':' + m.lineNum + ' ' + m.message);
      }
    }
    device.destroy();
  `], { stdin: new Blob([JSON.stringify(sources)]), stderr: 'inherit' });
  expect(await compiler.exited).toBe(0);
  expect(sources.resolve_dither).toContain('empireAt(cell)');
}, 30000);
