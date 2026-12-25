import { expect, test } from 'bun:test';
import { createGardenRenderer } from './renderer.js';
import {
  BLUE_NOISE, INKS, LINEAR_RGB, RAMPS, RGB, cellToWorld, packGenome16,
  unpackGenome16, worldToCell,
} from './palette.js';

test('all 32 inks match the spec in order, with flat sRGB and linear channels', async () => {
  const spec = await Bun.file(new URL('../docs/SPEC.md', import.meta.url)).text();
  const palette = spec.split('## 4.')[1].split('## 5.')[0];
  expect(INKS).toHaveLength(32);
  expect(INKS).toEqual(palette.match(/#[0-9A-F]{6}/g));
  for (const channels of [RGB, LINEAR_RGB]) {
    expect(channels).toBeInstanceOf(Float32Array);
    expect(channels).toHaveLength(96);
  }
  INKS.forEach((hex, i) => {
    const color = parseInt(hex.slice(1), 16);
    for (let j = 0; j < 3; j++) {
      const c = ((color >>> (16 - 8 * j)) & 255) / 255;
      expect(RGB[i * 3 + j]).toBeCloseTo(c, 6);
      expect(LINEAR_RGB[i * 3 + j]).toBeCloseTo(
        c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4), 6);
    }
  });
});

test('each pigment has four inks with decreasing linear luminance', () => {
  expect(RAMPS).toBeInstanceOf(Uint32Array);
  expect(RAMPS).toHaveLength(32);
  const ramps = Array.from({ length: 8 }, (_, i) => [...RAMPS.slice(i * 4, i * 4 + 4)]);
  expect(ramps).toEqual([
    [8, 9, 10, 11], [12, 13, 14, 15], [12, 13, 14, 15], [16, 17, 18, 19],
    [20, 21, 22, 23], [24, 25, 26, 27], [16, 17, 18, 19], [28, 29, 30, 31],
  ]);
  for (const ramp of ramps) {
    let previous = Infinity;
    for (const ink of ramp) {
      const [r, g, b] = LINEAR_RGB.subarray(3 * ink, 3 * ink + 3);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expect(luma).toBeLessThan(previous);
      previous = luma;
    }
  }
});

test('genomes use the exact 16-byte wire layout, including genus token and generation', () => {
  const bytes = Uint8Array.of(2, 4, 5, 6, 16, 1, 4, 8, 0, 4, 13, 1, 9, 8, 7, 255);
  const genome = {
    elev: 2, moist: 4, soil: 5, light: 6, genus: 16, inflorescence: 1,
    symmetry: 4, corolla: 8, stamenCarpel: 0, phyllotaxis: 4, leaf: 13,
    pigment: 1, pattern: 9, bloom: 8, stature: 7, generation: 255,
  };
  expect(packGenome16(genome)).toEqual(bytes);
  expect(unpackGenome16(bytes)).toEqual(genome);
  const records = new Uint8Array(32);
  records.set(bytes, 16);
  expect(unpackGenome16(records, 16)).toEqual(genome);
  expect(packGenome16(unpackGenome16(records))).toEqual(new Uint8Array(16));
});

test('every slot maps to integer row-major world coordinates and back', () => {
  for (let slot = 0; slot < 524288; slot++) {
    const { x, y } = cellToWorld(slot);
    if (x !== slot % 1024 || y !== Math.floor(slot / 1024) || worldToCell(x, y) !== slot) {
      throw new Error(`Invalid cell mapping at slot ${slot}: ${x}, ${y}`);
    }
  }
});

test('64² blue noise has uniform thresholds and dispersed dots, including across seams', () => {
  expect(BLUE_NOISE).toBeInstanceOf(Uint8Array);
  expect(BLUE_NOISE).toHaveLength(4096);
  const histogram = new Uint16Array(256);
  for (const v of BLUE_NOISE) histogram[v]++;
  expect(histogram).toEqual(new Uint16Array(256).fill(16));
  for (const lit of [v => v < 64, v => v >= 192]) {
    let neighbors = 0;
    let seamNeighbors = 0;
    for (let i = 0; i < 4096; i++) {
      if (!lit(BLUE_NOISE[i])) continue;
      for (const j of [i % 64 === 63 ? i - 63 : i + 1, (i + 64) % 4096]) {
        if (!lit(BLUE_NOISE[j])) continue;
        neighbors++;
        if (j < i) seamNeighbors++;
      }
    }
    // Independent noise at 25% coverage averages 512 pairs (8 at seams).
    expect(neighbors).toBeLessThan(256);
    expect(seamNeighbors).toBeLessThan(6);
  }
});

// Sum squared Fourier amplitudes for wavelengths of at least eight pixels.
// Only one half-plane is needed: real tiles have conjugate symmetry.
function lowFrequencyEnergy(tile) {
  const cos = Array.from({ length: 64 }, (_, i) => Math.cos(2 * Math.PI * i / 64));
  const sin = Array.from({ length: 64 }, (_, i) => Math.sin(2 * Math.PI * i / 64));
  let energy = 0;
  for (let v = 0; v <= 8; v++) {
    for (let u = v === 0 ? 1 : -8; u <= 8; u++) {
      if (u * u + v * v > 64) continue;
      let real = 0;
      let imaginary = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const phase = (u * x + v * y) & 63;
          const value = tile[y * 64 + x] - 127.5;
          real += value * cos[phase];
          imaginary -= value * sin[phase];
        }
      }
      energy += real * real + imaginary * imaginary;
    }
  }
  return energy;
}

test('blue noise has mid-gray mean and less low-frequency energy than seeded white noise', () => {
  const mean = BLUE_NOISE.reduce((sum, byte) => sum + byte, 0) / BLUE_NOISE.length;
  expect(mean).toBe(127.5);
  let seed = 0xa53c9;
  const white = Uint8Array.from({ length: 4096 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  });
  expect(lowFrequencyEnergy(BLUE_NOISE)).toBeLessThan(0.1 * lowFrequencyEnergy(white));
});

test('software renderer preserves living records, wraps generations and isolates plate previews', async () => {
  let frame;
  let image;
  const oldFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = draw => { frame = draw; return 1; };
  const canvas = {
    style: {},
    getBoundingClientRect: () => ({ width: 640, height: 360 }),
    getContext: kind => kind === '2d' ? {
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: data => { image = data.data; },
    } : null,
  };
  const renderer = createGardenRenderer(canvas);
  try {
    const initial = new Uint8Array(8388608);
    const slot = worldToCell(512, 256);
    const daisy = Uint8Array.of(2,4,5,6,16,1,4,8,0,4,13,1,9,8,7,255);
    const orchid = Uint8Array.of(2,3,6,6,20,4,5,5,1,4,1,4,10,7,6,1);
    initial.set(daisy, slot * 16);
    renderer.setState({ plateSlot: slot, mortalityRate: 0 });
    renderer.setGenomes(initial.buffer, 255, true);
    expect((await renderer.ready).backend).toBe('canvas2d');
    expect(renderer.getStats().visiblePlants).toBe(1);
    expect(renderer.getCamera()).toEqual({ x: 512.5, y: 256.5, zoomOctave: 6 });
    expect(image).toHaveLength(1280 * 720 * 4);
    expect([...image.slice(0, 4)]).toEqual([244, 239, 226, 255]);
    const pick = () => renderer.pickPlant(320, 209)?.genome;
    expect(pick()).toEqual(daisy);
    const now = performance.now();
    initial.set(orchid, slot * 16);
    renderer.setGenomes(initial.buffer, 256);
    frame(now + 250);
    expect(pick()).toEqual(daisy);
    renderer.setState({ mortalityRate: 1000 });
    frame(now + 500);
    expect(pick()).toEqual(orchid);
    expect(renderer.getStats().recruitedTotal).toBe(1);
    renderer.renderSpecimenPlate(daisy);
    frame(now + 750);
    expect(pick()).toEqual(daisy);
    renderer.setState({ plateSlot: -1, plateGalleryMode: true });
    frame(now + 1000);
    expect(renderer.getStats().visiblePlants).toBe(5);
    renderer.setState({ plateSlot: slot, plateGalleryMode: false });
    frame(now + 1250);
    expect(pick()).toEqual(orchid);
    expect(renderer.pickPlant(-1, 100)).toBeNull();
  } finally {
    renderer.destroy();
    if (oldFrame) globalThis.requestAnimationFrame = oldFrame;
    else delete globalThis.requestAnimationFrame;
  }
});

const shaders = {
  common: [],
  cull_recruit: ['cullRecruit', 'prepareDispatch'],
  bake_atlas: ['bakeAtlas'],
  splat_vis: ['splatOverview', 'splatTiles'],
  resolve_dither: ['resolveDither'],
  blit: ['vertexMain', 'fragmentMain'],
};

test('WGSL manifest covers every shader file', () => {
  const files = new Bun.Glob('**/*.wgsl').scanSync(`${import.meta.dir}/shaders`);
  expect([...files].sort()).toEqual(Object.keys(shaders).map(name => `${name}.wgsl`).sort());
});

for (const [name, entries] of Object.entries(shaders)) {
  test(`WGSL ${name} has balanced delimiters and expected entry points`, async () => {
    const source = await Bun.file(new URL(`./shaders/${name}.wgsl`, import.meta.url)).text();
    const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    expect(code.trim().length).toBeGreaterThan(0);
    const pairs = { '(': ')', '[': ']', '{': '}' };
    const stack = [];
    for (const char of code.match(/[(){}[\]]/g) ?? []) {
      if (pairs[char]) stack.push(pairs[char]);
      else expect(stack.pop()).toBe(char);
    }
    expect(stack).toHaveLength(0);
    const functions = [...code.matchAll(/@(compute|vertex|fragment)\b[^{};]*?\bfn\s+(\w+)\s*\(/g)];
    if (name === 'common') expect(functions).toHaveLength(0);
    for (const entry of entries) {
      const stage = name === 'blit' ? entry.replace('Main', '') : 'compute';
      expect(functions.some(([, s, fn]) => s === stage && fn === entry)).toBe(true);
    }
  });
}
