const SLOTS = 524288, DOCS = 44000;

async function loadEngine() {
  const response = await fetch(new URL('./blood_engine.wasm', import.meta.url));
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
        const { startSlot, count, climateC, canopy, generation, driftSeed, enforceMasks, bareIfIllegal } = data;
        model().set(data.weights);
        if (data.overrides) bytes(overrides).set(data.overrides);
        const alive = wasm.eng_decode_chunk(...weights, ...masks, ...overrides, startSlot, count,
          climateC, canopy, generation, driftSeed, enforceMasks, bareIfIllegal, ...outChunk) >>> 0;
        const buffer = bytes(outChunk).slice(0, count * 16).buffer;
        return { buffer, startSlot, count, alive };
      },
    };
  }

  const adamM = alloc(7456, Float32Array), adamV = alloc(7456, Float32Array);
  const corpus = alloc(DOCS * 15), fireBuf = alloc(SLOTS * 5), garden = alloc(SLOTS * 16);
  const packetOut = alloc(2 * 1024 * 1024), focusOut = alloc(64), tokensOut = alloc(1, Uint32Array);
  const packet = size => bytes(packetOut).slice(0, size >>> 0).buffer;
  const clear = () => wasm.eng_clear_sim(...overrides, ...fireBuf);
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
      if (!preserveTerrain) clear();
      wasm.eng_init_weights(seed, ...weights, ...adamM, ...adamV);
      wasm.eng_gen_corpus(seed, DOCS, mode, ...corpus);
      return { weights: model().slice(), overrides: bytes(overrides).slice(), loss: 4.64 };
    },
    train_steps: train,
    breed_start({ cx, cy, radius, seed, numSteps }) {
      const length = wasm.eng_breed_corpus(...garden, cx, cy, radius, seed, DOCS, ...corpus, ...focusOut) >>> 0;
      const focus = new TextDecoder().decode(bytes(focusOut).subarray(0, length));
      wasm.eng_init_weights(seed, ...weights, ...adamM, ...adamV);
      return { focus, ...train({ startStep: 0, numSteps, totalSteps: numSteps }) };
    },
    set_garden({ buffer, driftSeed }) {
      bytes(garden).set(new Uint8Array(buffer));
      bytes(fireBuf).fill(0);
      return { legality: wasm.eng_unmasked_legality(...weights, ...masks, 2000, driftSeed) };
    },
    spring({ cx, cy, climateC, canopy, generation }) {
      const start = performance.now();
      const size = wasm.eng_spring(cx, cy, climateC, canopy, generation, ...weights, ...masks,
        ...overrides, ...fireBuf, ...garden, ...packetOut);
      const decodeMs = performance.now() - start;
      const count = new DataView(wasm.memory.buffer, packetOut[0]).getUint32(4, true);
      const records = bytes(garden);
      let alive = 0;
      for (let i = 15; i < records.length; i += 16) if (records[i]) alive++;
      return { packet: packet(size), overrides: bytes(overrides).slice(), decodeMs, count, alive };
    },
    fire_ignite({ cx, cy, radius }) {
      return { packet: packet(wasm.eng_fire_ignite(cx, cy, radius, ...fireBuf, ...garden, ...packetOut)) };
    },
    fire_step({ dt, windX, windY, generation }) {
      const size = wasm.eng_fire_step(dt, windX, windY, generation, ...weights, ...masks,
        ...overrides, ...fireBuf, ...garden, ...packetOut, ...tokensOut);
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
