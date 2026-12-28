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
    'format_tape_line', 'format_specimen', 'format_specimen_lineage']) {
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
  expect(record).not.toContain('share-plant');
  expect(record).toContain('6 m');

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
    'decode_chunk', 'unmasked_legality', 'clear_sim', 'spring_flow', 'init_world', 'eco_step', 'fire_ignite', 'fire_step']) {
    expect(typeof instance.exports[`eng_${name}`]).toBe('function');
  }
  expect(instance.exports.eng_init_world.length).toBe(13);
  expect(instance.exports.eng_eco_step.length).toBe(31);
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

async function shaderSources() {
  const names = ['common', 'cull_recruit', 'bake_atlas', 'splat_vis', 'resolve_dither', 'fauna_seeds', 'blit'];
  return Object.fromEntries(await Promise.all(names.map(async name =>
    [name, await asset(`shaders/${name}.wgsl`).text()])));
}

test('WebGPU compiles the garden shaders', async () => {
  const sources = await shaderSources();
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

test.skipIf(process.platform !== 'darwin')('Metal: woody saplings, autumn shedding and stationary snags', async () => {
  const runner = Bun.spawn([process.execPath, '-e', `
    import { create, globals } from 'webgpu@0.6.2';
    import assert from 'node:assert/strict';
    // Keep Dawn's instance alive while its asynchronous readback callbacks run.
    globalThis.gpu = create(['backend=metal']);
    await (${checkWoodland})(gpu, globals, await Bun.stdin.json(), assert);
    delete globalThis.gpu;
  `], { stdin: new Blob([JSON.stringify(await shaderSources())]), stderr: 'inherit' });
  expect(await runner.exited).toBe(0);
}, 30000);

async function checkWoodland(gpu, globals, sources, assert) {
  const { GPUBufferUsage: B, GPUTextureUsage: T, GPUMapMode } = globals;
  const device = await (await gpu.requestAdapter()).requestDevice();
  try {
    device.pushErrorScope('validation');
    const trees = [64,65,66,67,68,69,70,71,113,122,64]; // Last pine grows at elevation 5.
    const woody = [...trees,22,72,73,74,75,96,97,105,112,119];
    const plants = [...woody,49,50,51,79,89,90];
    const genomes = Uint8Array.from(plants.flatMap((token, i) =>
      [i === trees.length - 1 ? 5 : 2,4,5,6,token,1,2,0,2,0,4,4,0,8,15,1]));
    const pixels = 128 * 128;
    const bytes = plants.length * pixels * 4;
    const sampleBytes = 8*bytes;
    const buf = (size, usage = B.STORAGE) => device.createBuffer({ size, usage: usage | B.COPY_SRC | B.COPY_DST });
    const atlas = device.createTexture({ size: [4096,128,6], format: 'r32uint',
      usage: T.TEXTURE_BINDING | T.STORAGE_BINDING }).createView({ dimension: '2d-array' });
    const buffers = [buf(304,B.UNIFORM),buf(2048),buf(2048),buf(2048),buf(4096),buf(28+524288*8),
      buf(698880*8),null,atlas,atlas,null,null,null,buf(sampleBytes),buf(512),buf(16,B.UNIFORM),buf(524289*8)];
    const frame = new Uint32Array(76);
    const f = new Float32Array(frame.buffer);
    f[2] = 1;
    frame[8] = 6;
    frame[10] = 0xffffffff;
    frame[68] = 2;
    frame[70] = plants.length;
    const write = (index, data) => device.queue.writeBuffer(buffers[index], 0, data);
    write(0, frame);
    write(2, genomes);
    function pass(code, entryPoint, indices) {
      const module = device.createShaderModule({ code: sources.common + '\n' + code });
      const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: indices.map(binding =>
        ({ binding, resource: buffers[binding] === atlas ? atlas : { buffer: buffers[binding] } })) });
      return (x,y=1,z=1) => {
        const encoder = device.createCommandEncoder();
        const compute = encoder.beginComputePass();
        compute.setPipeline(pipeline);
        compute.setBindGroup(0, group);
        compute.dispatchWorkgroups(x,y,z);
        compute.end();
        device.queue.submit([encoder.finish()]);
      };
    }
    const landscapeBytes = plants.length*16*16*4;
    const stage = device.createBuffer({ size: sampleBytes+3*buffers[3].size+buffers[14].size+landscapeBytes,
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
    const cull = pass(sources.cull_recruit, 'cullRecruit', [0,1,2,3,4,5,6,14,15,16]);
    const bake = pass(sources.bake_atlas, 'bakeAtlas', [0,1,4,5,8]);
    const sample = pass(`@compute @workgroup_size(8,8)
      fn sample(@builtin(global_invocation_id) id: vec3u) {
        let step = id.z / ${plants.length}u;
        var v = views[id.z % ${plants.length}u];
        v.growth = array<f32,8>(0.25,0.55,0.85,1.,1.,1.,1.,1.)[step];
        let wilt = array<f32,8>(0.,0.,0.,0.,0.4,0.65,1.,0.)[step];
        v.pose.w = select(pack2x16unorm(vec2f(wilt,0.5)),0u,step==7u);
        resolved[id.z*16384u+id.y*128u+id.x] = grownInk(v, vec2i(id.xy));
      }`, 'sample', [4,9,13]);
    cull(1);
    bake(256,plants.length);
    sample(16,16,plants.length*8);
    const platesAtSteps = capture(13);
    // An older checkpoint can remain live past the herb lifespan. A local replacement is explicit.
    const state = new Uint32Array(512);
    const age = new Float32Array(state.buffer);
    for (const i of plants.keys()) {
      age[i*4] = 90;
      age[i*4+1] = 1;
      state[i*4+3] = 257;
      genomes[i*16+1]++;
      genomes[i*16+15]++;
    }
    frame[68] = 0;
    write(0,frame);
    write(2,genomes);
    write(3,state);
    cull(1);
    const aged = capture(3);
    write(14,new Uint32Array(woody.length).fill(0x02000000));
    cull(1);
    const landed = capture(3);
    const fire = capture(14);
    // After six seconds only the canopy trees should still be shedding.
    f[64] = 6;
    write(0,frame);
    cull(1);
    const sixSeconds = capture(3);
    // Load the same specimens at a landscape rung, including hidden branches.
    frame[8] = 3;
    frame[68] = 2;
    write(0,frame);
    write(5,new Uint32Array(2));
    cull(1);
    bake(256,1);
    const landscape = pass(`@compute @workgroup_size(8,8)
      fn landscape(@builtin(global_invocation_id) id: vec3u) {
        resolved[id.z*256u+id.y*16u+id.x] = grownInk(views[id.z],vec2i(id.xy));
      }`, 'landscape', [4,9,13]);
    landscape(2,2,plants.length);
    const distant = capture(13,landscapeBytes);
    await stage.mapAsync(GPUMapMode.READ);
    const readback = stage.getMappedRange().slice(0);
    stage.destroy();
    assert.equal(await device.popErrorScope(),null);
    const organ = m => (m >>> 12) & 7;
    const ramp = m => (m >>> 8) & 7;
    const render = step => plants.map((_,i) => {
      const start = (step*plants.length+i)*pixels;
      return platesAtSteps().subarray(start,start+pixels);
    });
    const mature = render(3), autumn = render(4), snag = render(5), gone = render(6), miss = render(7);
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
      assert(autumn[i].some(m => organ(m) === 2 && ramp(m) === 2), `gold ${token}`);
      assert(autumn[i].some(m => organ(m) === 2 && ramp(m) === 3), `russet ${token}`);
      assert(ink.every((m,p) => organ(m) !== 1 || autumn[i][p] === m), `stationary wood ${token}`);
      assert(ink.every((m,p) => organ(snag[i][p]) === Number(organ(m) === 1 || !!(m & 0x800))), `snag ${token}`);
      if (token === 70) assert(ink.some((m,p) => (m & 0x800800) === 0x800800 && ramp(snag[i][p]) === 1));
      assert(!gone[i].some(Boolean));
      assert(!miss[i].some(Boolean), `floating bud on atlas miss ${token}`);
      assert(distant().subarray(i*256,(i+1)*256).some(m => m & 0x800), `landscape wood ${token}`);
    }
    assert(mature[0].findIndex(Boolean) < mature[trees.length-1].findIndex(Boolean) - 32*128);
    assert.deepEqual(plants.map((_,i) => !!(aged()[i*4+3] & 2)),plants.map((_,i) => i >= woody.length));
    assert(woody.every((_,i) => landed()[i*4+3] & 2));
    assert(!fire().some(Boolean), 'landing flags consumed');
    assert.deepEqual(plants.map((_,i) => !!(sixSeconds()[i*4+3] & 2)),plants.map((_,i) => i < trees.length));
  } finally { device.destroy(); }
}
