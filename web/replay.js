export function replayCodec(wasm, alloc) {
  const records = alloc(512), encoded = alloc(694), seedOut = alloc(4);
  const view = () => new DataView(wasm.memory.buffer, records, 512);
  return {
    encode(seed, events) {
      if (events.length > 64) throw new Error('Garden link exceeds 64 events');
      const bytes = view();
      for (const [i, event] of events.entries()) {
        const offset = i * 8;
        bytes.setUint16(offset, event.tickDelta, true);
        bytes.setUint8(offset + 2, event.kind);
        bytes.setUint8(offset + 3, event.param);
        bytes.setUint16(offset + 4, event.x, true);
        bytes.setUint16(offset + 6, event.y, true);
      }
      const length = wasm.bg_replay_encode(seed, records, events.length * 8, events.length, encoded, 694) >>> 0;
      if (!length) throw new Error('Invalid garden events');
      return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, encoded, length));
    },
    decode(code) {
      if (code.length > 694 || !/^[A-Za-z0-9_-]+$/.test(code)) return null;
      new Uint8Array(wasm.memory.buffer, encoded, 694).set(new TextEncoder().encode(code));
      const count = wasm.bg_replay_decode(encoded, code.length, seedOut, 1, records, 512) >>> 0;
      if (count > 64) return null;
      const bytes = view();
      const events = Array.from({ length: count }, (_, i) => {
        const offset = i * 8;
        return { tickDelta: bytes.getUint16(offset, true), kind: bytes.getUint8(offset + 2),
          param: bytes.getUint8(offset + 3), x: bytes.getUint16(offset + 4, true), y: bytes.getUint16(offset + 6, true) };
      });
      if (events.some(event => event.x >= 1024 || event.y >= 512)) return null;
      return { seed: new Uint32Array(wasm.memory.buffer, seedOut, 1)[0], events };
    },
  };
}
