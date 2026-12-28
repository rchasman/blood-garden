const SLOTS = 524288, DOCS = 44000;

async function loadEngine() {
  const url = new URL('./blood_engine.wasm', import.meta.url);
  if (url.protocol !== 'file:') url.search = '?v=8';
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Blood engine: HTTP ${response.status}`);
  try {
    return (await WebAssembly.instantiateStreaming(response.clone())).instance.exports;
  } catch {
    return (await WebAssembly.instantiate(await response.arrayBuffer())).instance.exports;
  }
}

function allocate(wasm, role, maxCount) {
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
    const outChunk = alloc(maxCount * 16);
    return {
      init: () => ({}),
      set_static(data) {
        if (data.masks) rules().set(data.masks);
        if (data.overrides) bytes(overrides).set(data.overrides);
        return {};
      },
      decode(data) {
        const { startSlot, count, climateC, generation, driftSeed, enforceMasks, bareIfIllegal } = data;
        model().set(data.weights);
        if (data.overrides) bytes(overrides).set(data.overrides);
        wasm.eng_decode_chunk(...weights, ...masks, ...overrides, startSlot, count,
          climateC, 0, generation, driftSeed, enforceMasks, bareIfIllegal, ...outChunk);
        const buffer = bytes(outChunk).slice(0, count * 16).buffer;
        return { buffer, startSlot };
      },
    };
  }

  const adamM = alloc(7456, Float32Array), adamV = alloc(7456, Float32Array);
  const corpus = alloc(DOCS * 15), fireBuf = alloc(SLOTS * 5), garden = alloc(SLOTS * 16);
  const localWeights = alloc(7456, Float32Array);
  const localM = alloc(7456, Float32Array), localV = alloc(7456, Float32Array);
  const localDocs = 16000, localSteps = 8000, localCorpus = alloc(localDocs * 15);
  const groundField = alloc(SLOTS * 4), pollenBuf = alloc(SLOTS * 2, Uint32Array);
  const parentageBuf = alloc(SLOTS, Uint32Array), faunaBuf = alloc(4096 * 8, Float32Array);
  const seedsBuf = alloc(4096 * 8, Float32Array);
  const ecoStats = alloc(5, Uint32Array), ecoPatch = alloc(2576);
  const floats = slice => new Float32Array(wasm.memory.buffer, ...slice).slice();
  const words = slice => new Uint32Array(wasm.memory.buffer, ...slice);
  let groundDirty = false;
  const packetOut = alloc(16 + Math.max(28000, 16384) * 20), focusOut = alloc(16), tokensOut = alloc(1, Uint32Array);
  const packet = size => bytes(packetOut).slice(0, size >>> 0).buffer;
  const clear = () => wasm.eng_clear_sim(...overrides, ...fireBuf);
  function aliveCount() {
    const records = bytes(garden);
    let alive = 0;
    for (let i = 15; i < records.length; i += 16) if (records[i]) alive++;
    return alive;
  }
  function train({ startStep, numSteps, totalSteps }) {
    const start = performance.now();
    const loss = wasm.eng_train_steps(...corpus, DOCS, startStep, numSteps, totalSteps, ...weights, ...adamM, ...adamV);
    return { trainMs: performance.now() - start, weights: model().slice(), loss };
  }
  return {
    init() {
      wasm.eng_init_masks(...masks);
      clear();
      return { masks: rules().slice() };
    },
    grow_start({ seed, mode, preserveTerrain }) {
      if (!preserveTerrain) {
        clear();
        bytes(groundField).fill(0);
      }
      wasm.eng_init_weights(seed, ...weights, ...adamM, ...adamV);
      wasm.eng_gen_corpus(seed, DOCS, mode, ...corpus);
      return { weights: model().slice(), overrides: bytes(overrides).slice(), loss: 4.64 };
    },
    train_steps: train,
    breed_patch({ cx, cy, radius, generation, seed }) {
      const length = wasm.eng_breed_corpus(...garden, cx, cy, radius, seed, localDocs, ...localCorpus, ...focusOut) >>> 0;
      const focus = new TextDecoder().decode(bytes(focusOut).subarray(0, length));
      wasm.eng_init_weights(seed, ...localWeights, ...localM, ...localV);
      wasm.eng_train_steps(...localCorpus, localDocs, 0, localSteps, localSteps, ...localWeights, ...localM, ...localV);
      const size = wasm.eng_breed_patch(cx, cy, radius, generation, seed, ...localWeights, ...masks, ...overrides,
        ...groundField, ...fireBuf, ...pollenBuf, ...parentageBuf, ...seedsBuf, ...garden, ...packetOut, ecoStats[0], 3);
      const [, tokens, alive] = words(ecoStats);
      groundDirty = true;
      return { packet: packet(size), focus, tokens, alive, ground: bytes(groundField).slice() };
    },
    set_garden({ buffer, driftSeed, seed, generation, enforceMasks }) {
      bytes(garden).set(new Uint8Array(buffer));
      wasm.eng_settle_canopy(...garden, ...overrides, ...weights, ...masks, generation, seed);
      bytes(fireBuf).fill(0);
      wasm.eng_init_world(...garden, ...groundField, ...pollenBuf, ...parentageBuf, ...faunaBuf, ...seedsBuf, seed);
      groundDirty = true;
      const alive = aliveCount();
      const legality = enforceMasks ? wasm.eng_unmasked_legality(...weights, ...masks, 2000, driftSeed) : alive * 100 / SLOTS;
      return { buffer: bytes(garden).slice().buffer, legality, alive };
    },
    eco_step({ tick, windX, windY, lantern, lx, ly, generation }) {
      const size = wasm.eng_eco_step(tick, windX, windY, lantern, lx, ly, generation, ...weights, ...masks,
        ...overrides, ...groundField, ...fireBuf, ...pollenBuf, ...parentageBuf, ...faunaBuf, ...seedsBuf,
        ...garden, ...ecoPatch, ...ecoStats) >>> 0;
      const ground = groundDirty || tick % 10 === 0 ? bytes(groundField).slice() : undefined;
      groundDirty = false;
      return { patch: bytes(ecoPatch).slice(0, size), fauna: floats(faunaBuf), seeds: floats(seedsBuf),
        ground, stats: [...words(ecoStats)] };
    },
    lineage({ slot }) {
      const ground = new DataView(wasm.memory.buffer, groundField[0]).getUint32(slot * 4, true);
      return { parentage: words(parentageBuf)[slot], ground };
    },
    spring({ cx, cy, generation }) {
      const start = performance.now();
      const size = wasm.eng_spring_flow(cx, cy, generation, ...weights, ...masks,
        ...overrides, ...groundField, ...fireBuf, ...garden, ...packetOut, ecoStats[0], 2);
      groundDirty = true;
      const decodeMs = performance.now() - start;
      const [count, tokens] = words(ecoStats);
      const patch = new DataView(wasm.memory.buffer, packetOut[0]);
      const parents = words(parentageBuf), pollen = words(pollenBuf);
      for (let i = 0; i < count; i++) {
        const slot = patch.getUint32(16 + 20 * i, true);
        parents[slot] = 0;
        pollen.fill(0, slot * 2, slot * 2 + 2);
      }
      return { packet: packet(size), overrides: bytes(overrides).slice(), decodeMs, tokens, alive: aliveCount() };
    },
    fire_ignite({ cx, cy, radius }) {
      return { packet: packet(wasm.eng_fire_ignite(cx, cy, radius, ...fireBuf, ...garden, ...packetOut)) };
    },
    fire_step({ dt, windX, windY, generation }) {
      const size = wasm.eng_fire_step(dt, windX, windY, generation, ...weights, ...masks,
        ...overrides, ...groundField, ...fireBuf, ...garden, ...packetOut, ...tokensOut);
      return { packet: packet(size), pioneerTokens: new Uint32Array(wasm.memory.buffer, ...tokensOut)[0] };
    },
  };
}

let handlers;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') handlers = allocate(await loadEngine(), data.role, data.maxCount);
    const result = handlers[data.type](data);
    const transfers = Object.values(result).flatMap(value => {
      if (value instanceof ArrayBuffer) return [value];
      return ArrayBuffer.isView(value) ? [value.buffer] : [];
    });
    self.postMessage(result, transfers);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
