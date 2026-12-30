const SLOTS = 524288, DOCS = 44000;

async function loadEngine() {
  const url = new URL('./blood_engine.wasm?v=15', import.meta.url);
  if (url.protocol === 'file:') url.search = '';
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Blood engine: HTTP ${response.status}`);
  try {
    return (await WebAssembly.instantiateStreaming(response.clone())).instance.exports;
  } catch {
    return (await WebAssembly.instantiate(await response.arrayBuffer())).instance.exports;
  }
}

function allocate(wasm, { role, startSlot, count, workerCount }) {
  wasm.__wasm_call_ctors?.();
  function alloc(length, Type = Uint8Array) {
    const ptr = wasm.blood_alloc(length * Type.BYTES_PER_ELEMENT, 16) >>> 0;
    if (!ptr) throw new Error(`Blood engine allocation failed: ${length} elements`);
    return [ptr, length];
  }
  const bytes = ([ptr, length]) => new Uint8Array(wasm.memory.buffer, ptr, length);
  const weights = alloc(7456, Float32Array), masks = alloc(1120, Uint16Array);
  const model = () => new Float32Array(wasm.memory.buffer, ...weights);
  const rules = () => new Uint16Array(wasm.memory.buffer, ...masks);
  const overrides = alloc(SLOTS * 4);
  if (role === 'decode') {
    const outChunk = alloc(count * 16), plan = alloc(count), lights = alloc(count);
    let handle;
    function setWeights(next) {
      // Masks are fixed at init. Compare every weight bit, including signed zero.
      const current = new Uint32Array(wasm.memory.buffer, ...weights);
      const incoming = new Uint32Array(next.buffer, next.byteOffset, next.length);
      if (handle && current.every((word, i) => word === incoming[i])) return;
      if (handle) wasm.eng_decoder_drop(handle);
      model().set(next);
      handle = wasm.eng_decoder_new(...weights);
    }
    return {
      init(data) { rules().set(data.masks); return {}; },
      set_static(data) {
        bytes(overrides).set(data.overrides);
        return {};
      },
      decode(data) {
        const { climate, generation, drift, enforce } = data;
        setWeights(data.weights);
        if (data.overrides) bytes(overrides).set(data.overrides);
        wasm.eng_decode_chunk(handle, ...masks, ...overrides, startSlot, count,
          climate, 0, generation, drift, enforce, 1 - enforce, ...outChunk);
        return { buffer: bytes(outChunk).slice().buffer };
      },
      layer({ part, shrub, generation, seed }) {
        bytes(lights).set(part.subarray(0, count));
        if (shrub) {
          bytes(plan).set(part.subarray(count, count * 2));
          bytes(outChunk).set(part.subarray(count * 2));
        }
        wasm.eng_settle_range(handle, ...masks, ...overrides, startSlot, generation, seed, shrub,
          ...outChunk, ...plan, ...lights);
        return { buffer: bytes(outChunk).slice().buffer };
      },
    };
  }

  const adamM = alloc(7456, Float32Array), adamV = alloc(7456, Float32Array);
  const corpus = alloc(DOCS * 15), fireBuf = alloc(SLOTS * 5), garden = alloc(SLOTS * 16);
  const localWeights = alloc(7456, Float32Array);
  const localM = alloc(7456, Float32Array), localV = alloc(7456, Float32Array);
  const localDocs = 16000, localSteps = 3200, localCorpus = alloc(localDocs * 15);
  const plan = alloc(SLOTS), lights = alloc(SLOTS);
  const groundField = alloc(SLOTS * 4), pollenBuf = alloc(SLOTS * 2, Uint32Array);
  const parentageBuf = alloc(SLOTS, Uint32Array), faunaBuf = alloc(4096 * 8, Float32Array);
  const seedsBuf = alloc(4096 * 8, Float32Array);
  const ecoStats = alloc(6, Uint32Array), ecoPatch = alloc(2576);
  const floats = slice => new Float32Array(wasm.memory.buffer, ...slice).slice();
  const words = slice => new Uint32Array(wasm.memory.buffer, ...slice);
  const drain = alloc(SLOTS), river = alloc(16 + 8 * (16 + 3072 * 8), Float32Array);
  const riverOwner = alloc(SLOTS, Uint16Array), riverStats = alloc(4, Uint32Array);
  // The river ABI addresses the shared fire and pollen storage in 32- and 64-bit words.
  const riverFire = [fireBuf[0], fireBuf[1] / 4], riverPollen = [pollenBuf[0], SLOTS];
  let groundDirty = false, activeRivers = 0;
  const packetOut = alloc(16 + 16384 * 20), focusOut = alloc(16), tokensOut = alloc(1, Uint32Array);
  const packet = size => bytes(packetOut).slice(0, size >>> 0).buffer;
  function clear() {
    wasm.eng_clear_sim(...overrides, ...fireBuf);
    wasm.eng_river_clear(...river, ...riverOwner);
    activeRivers = 0;
  }
  function aliveCount() {
    const records = bytes(garden);
    let alive = 0;
    for (let i = 15; i < records.length; i += 16) if (records[i]) alive++;
    return alive;
  }
  const br = alloc(256), ints = alloc(8, Uint32Array), params = alloc(8, Float32Array);
  const urlIn = alloc(4096), headerOut = alloc(512), slice = alloc(2, Uint32Array);
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  // Bridge state offsets in engine-wasm/src/bridge.blood, refreshed after memory growth.
  const word = offset => words([br[0] + offset, 1])[0];
  const seed = () => word(12), generation = () => word(16), alive = () => word(24), drift = () => word(64);
  function reply(data, focusLength = 0) {
    const length = wasm.eng_bridge_headers(...br, focusOut[0], focusLength, ...headerOut);
    if (!length) throw new Error('Invalid Blood headers');
    return { data, headers: decoder.decode(bytes([headerOut[0], length])) };
  }
  function train(start, steps, total) {
    if (!steps) return;
    const now = performance.now();
    const loss = wasm.eng_train_steps(...corpus, DOCS, start, steps, total, ...weights, ...adamM, ...adamV);
    wasm.eng_bridge_record_train(...br, loss, performance.now() - now, start + steps);
  }
  function decode(enforce, reset) {
    const climate = new Float32Array(wasm.memory.buffer, br[0] + 32, 1)[0];
    return { decode: { weights: model().slice(), overrides: reset ? bytes(overrides).slice() : undefined,
      climate, generation: generation(), drift: drift(), enforce } };
  }
  function afterFire(size, tokens) {
    wasm.eng_bridge_after_fire(...br, packetOut[0], size, tokens);
    return reply(packet(size));
  }
  function route({ url }) {
    const input = encoder.encode(url);
    if (input.length > urlIn[1]) throw new Error('Garden URL too long');
    bytes(urlIn).set(input);
    const id = wasm.eng_bridge_route(...br, urlIn[0], input.length, ...ints, ...params);
    const [a, b, c, d] = words(ints), [x, y, z, w] = floats(params);
    switch (id) {
      case 1: return reply(null);
      case 2: case 4: {
        if (id === 4 && !b) return decode(1, false);
        if (id === 2) { clear(); bytes(groundField).fill(0); }
        wasm.eng_init_weights(seed(), ...weights, ...adamM, ...adamV);
        wasm.eng_gen_corpus(seed(), DOCS, a, ...corpus);
        if (id === 4) train(0, d, d);
        return decode(Number(id === 4), true);
      }
      case 3:
        train(a, b, c);
        return decode(d, false);
      case 5: return decode(1, false);
      case 6: {
        words(ecoStats)[5] = activeRivers;
        const size = wasm.eng_eco_step(a, x, y, b, z, w, c, ...weights, ...masks, ...overrides, ...groundField,
          ...fireBuf, ...pollenBuf, ...parentageBuf, ...faunaBuf, ...seedsBuf, ...garden, ...ecoPatch, ...ecoStats);
        const ground = groundDirty || a % 10 === 0 ? bytes(groundField).slice() : undefined;
        groundDirty = false;
        const stats = [...words(ecoStats).subarray(0, 5)];
        wasm.eng_bridge_record_patch(...br, stats[4], alive());
        return reply({ patch: bytes(ecoPatch).slice(0, size), fauna: floats(faunaBuf), seeds: floats(seedsBuf), ground, stats });
      }
      case 7: return reply({ parentage: words(parentageBuf)[a], ground: words([groundField[0], SLOTS])[a] });
      case 8: {
        const length = wasm.eng_breed_corpus(...garden, x, y, z, a, localDocs, ...localCorpus, ...focusOut);
        // Fine-tune an isolated copy of the valley. Adam moments belong to this patch only.
        new Float32Array(wasm.memory.buffer, ...localWeights).set(model());
        new Float32Array(wasm.memory.buffer, ...localM).fill(0);
        new Float32Array(wasm.memory.buffer, ...localV).fill(0);
        wasm.eng_train_steps(...localCorpus, localDocs, 0, localSteps, localSteps, ...localWeights, ...localM, ...localV);
        const size = wasm.eng_breed_patch(x, y, z, b, a, ...localWeights, ...masks, ...overrides,
          ...groundField, ...fireBuf, ...pollenBuf, ...parentageBuf, ...seedsBuf, ...garden, ...packetOut, ecoStats[0], 3);
        const [, tokens, living] = words(ecoStats);
        wasm.eng_bridge_record_patch(...br, tokens, living);
        groundDirty = true;
        return reply(packet(size), length);
      }
      case 9: case 12: {
        const world = [...weights, ...masks, ...overrides, ...groundField, ...riverFire, ...riverPollen, ...parentageBuf, ...garden];
        const state = [...river, ...riverOwner, ...packetOut, ...riverStats];
        const size = id === 9
          ? wasm.eng_spring_flow(x, y, a, ...world, ...drain, ...state)
          : wasm.eng_river_step(x, a, ...world, ...state);
        const [, tokens, active, wet] = words(riverStats);
        activeRivers = active;
        if (wet) groundDirty = true;
        wasm.eng_bridge_record_river(...br, tokens, aliveCount(), active);
        return { ...reply(packet(size)), overrides: wet ? bytes(overrides).slice() : undefined };
      }
      case 13: return reply(bytes(groundField).slice().buffer);
      case 10: return afterFire(wasm.eng_fire_ignite(x, y, z, ...fireBuf, ...garden, ...packetOut), 0);
      case 11: {
        const size = wasm.eng_fire_step(x, y, z, a, ...weights, ...masks, ...overrides, ...groundField,
          ...fireBuf, ...garden, ...packetOut, ...tokensOut);
        return afterFire(size, words(tokensOut)[0]);
      }
      default: throw new Error('Invalid garden request');
    }
  }
  wasm.eng_bridge_init(...br, workerCount);
  const slices = Array.from({ length: workerCount }, (_, i) => {
    wasm.eng_bridge_slice(...br, i, ...slice);
    const [startSlot, count] = words(slice);
    return { startSlot, count };
  });
  function join(buffers) {
    for (const [i, buffer] of buffers.entries()) bytes(garden).set(new Uint8Array(buffer), slices[i].startSlot * 16);
  }
  return {
    init() {
      wasm.eng_init_masks(...masks);
      wasm.eng_river_init(...drain);
      clear();
      return { masks: rules().slice(), slices };
    },
    route,
    settle({ buffers, shrub }) {
      join(buffers);
      if (!wasm.eng_settle_canopy(...garden, ...overrides, generation(), seed(), shrub, ...plan, ...lights)) return {};
      const data = slices.map(({ startSlot, count }) => {
        const end = startSlot + count;
        const part = new Uint8Array(count * (shrub ? 18 : 1));
        part.set(bytes(lights).subarray(startSlot, end));
        if (shrub) {
          part.set(bytes(plan).subarray(startSlot, end), count);
          part.set(bytes(garden).subarray(startSlot * 16, end * 16), count * 2);
        }
        return part;
      });
      return { data, generation: generation(), seed: seed() };
    },
    finish({ buffers, decodeMs, enforce }) {
      join(buffers);
      bytes(fireBuf).fill(0);
      wasm.eng_init_world(...garden, ...groundField, ...pollenBuf, ...parentageBuf, ...faunaBuf, ...seedsBuf, seed());
      groundDirty = true;
      const living = aliveCount();
      const legality = enforce ? wasm.eng_unmasked_legality(...weights, ...masks, 2000, drift()) : living * 100 / SLOTS;
      wasm.eng_bridge_record_decode(...br, SLOTS * 15, decodeMs, living, enforce, legality);
      return reply(bytes(garden).slice().buffer);
    },
  };
}

let handlers;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') handlers = allocate(await loadEngine(), data);
    const result = handlers[data.type](data);
    const transfers = [...Object.values(result), ...Object.values(result.data ?? result.decode ?? {})].flatMap(value => {
      if (value instanceof ArrayBuffer) return [value];
      return ArrayBuffer.isView(value) ? [value.buffer] : [];
    });
    self.postMessage(result, transfers);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
