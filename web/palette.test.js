import { expect, test } from 'bun:test';
import { createGardenRenderer } from './renderer.js';
import {
  BLUE_NOISE, INKS, LINEAR_RGB, RAMPS, RGB, cellToWorld, packGenome16,
  unpackGenome16, worldToCell,
} from './palette.js';

const expectedInks = [
  '#090909', '#131513', '#1D211B', '#2C3129',
  '#464B41', '#6A6B5D', '#040404', '#1A3642',
  '#C1E696', '#81AD58', '#47783C', '#234829',
  '#FFFDF0', '#FFE47A', '#E9AB2E', '#B5701A',
  '#FF9675', '#F05336', '#B82F21', '#6B1C18',
  '#FFACC4', '#E65B89', '#A72D58', '#571832',
  '#B9C6FF', '#7987E4', '#454DA8', '#232557',
  '#FF9BDA', '#DF4C9D', '#982668', '#4C1034',
];

test('all 32 dark inks have the expected order, sRGB and linear channels', () => {
  expect(INKS).toEqual(expectedInks);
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

function canvasTest(name, run, options) {
  test(name, async () => {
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
    const renderer = createGardenRenderer(canvas, options);
    try {
      await run(renderer, time => frame(time), () => image);
    } finally {
      renderer.destroy();
      if (oldFrame) globalThis.requestAnimationFrame = oldFrame;
      else delete globalThis.requestAnimationFrame;
    }
  });
}

// Pack RGBA in the same native byte order as a view over ImageData.
const rgba = expectedInks.map(hex => new Uint32Array(Uint8Array.of(
  ...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)), 255).buffer)[0]);

function frameInks(image) {
  const pixels = new Set(new Uint32Array(image.buffer));
  const indices = [...pixels].map(pixel => rgba.indexOf(pixel));
  expect(indices).not.toContain(-1);
  return indices.sort((a, b) => a - b);
}

function uniformHabitat(cell) {
  const habitat = new Uint8Array(524288 * 4);
  for (let i = 0; i < habitat.length; i += 4) habitat.set(cell, i);
  return habitat;
}

for (const zoomOctave of [0, 1]) {
  canvasTest(`generation zero restores bare terrain at frozen mortality, k=${zoomOctave}`, async (renderer, frame, image) => {
    const slot = worldToCell(512, 256);
    const records = new Uint8Array(524288 * 16);
    const daisy = records.subarray(slot * 16, slot * 16 + 16);
    daisy.set([2,4,4,5,16,1,4,8,0,4,13,1,9,8,7,0]);
    renderer.setState({ zoomOctave, season: 8.9, mortalityRate: 0, windSpeed: 0 });
    renderer.setHabitat(uniformHabitat(daisy.subarray(0, 4)));
    renderer.setGenomes(records.buffer, 1, true);
    await renderer.ready;
    const terrain = image().slice();
    expect(renderer.getStats().visiblePlants).toBe(0);
    expect(await renderer.pickPlant(320, 180)).toBeNull();

    const now = performance.now();
    daisy[15] = 1;
    renderer.setGenomes(records.buffer, 200, true);
    frame(now + 250);
    expect(renderer.getStats().visiblePlants).toBe(1);
    const live = image();
    expect(frameInks(live).some(ink => ink === 12 || ink === 13)).toBe(true);
    const pixel = Math.floor(live.findIndex((byte, i) => byte !== terrain[i]) / 4);
    expect(pixel).toBeGreaterThanOrEqual(0);
    const pick = () => renderer.pickPlant((pixel % 1280) / 2, Math.floor(pixel / 1280) / 2);
    expect((await pick())?.genome).toEqual(daisy);

    daisy[15] = 0;
    renderer.setGenomes(records.buffer, 0, true);
    frame(now + 500);
    expect(renderer.getStats().visiblePlants).toBe(0);
    expect(await pick()).toBeNull();
    expect(Bun.deepEquals(image(), terrain)).toBe(true);
    expect(frameInks(terrain)).toEqual(zoomOctave === 0 ? [0, 1, 2] : [1, 2]);
  });
}

canvasTest('water, loam and scree each use their own pair of terrain inks', async (renderer, frame, image) => {
  renderer.setState({ zoomOctave: 1 });
  await renderer.ready;
  const now = performance.now();
  for (const [i, [cell, inks]] of [
    [[0, 7, 0, 5], [1, 7]],
    [[2, 4, 4, 5], [1, 2]],
    [[7, 3, 5, 7], [4, 5]],
  ].entries()) {
    renderer.setHabitat(uniformHabitat(cell));
    frame(now + (i + 1) * 250);
    expect(frameInks(image())).toEqual(inks);
  }
});

// The mock presents a 1280×720 frame at half size. Scan actual ink instead of
// assuming a particular stem pixel survives changes in jitter or plant form.
async function findPlant(renderer, image, slot, left = 0, top = 0, width = 1280, height = 720) {
  const pixels = new Uint32Array(image.buffer);
  for (let y = top; y < top + height; y++) {
    for (let x = left; x < left + width; x++) {
      if (pixels[y * 1280 + x] === rgba[0]) continue;
      const hit = await renderer.pickPlant(x / 2, y / 2);
      if (hit?.slot === slot) return { x, y, genome: hit.genome };
    }
  }
  throw new Error(`No pickable ink for slot ${slot} in ${left},${top} ${width}×${height}`);
}

canvasTest('identical genomes in slots 10 and 11 have distinct flower silhouettes', async (renderer, frame, image) => {
  const records = new Uint8Array(524288 * 16);
  const daisy = [2,4,5,6,16,1,4,8,0,4,13,1,9,8,7,1];
  renderer.setState({ cameraX: 11, cameraY: 0.5, zoomOctave: 6, windSpeed: 0, season: 8.9 });
  await renderer.ready;
  const terrain = new Uint32Array(image().buffer).slice();
  const now = performance.now();
  async function silhouette(slot) {
    records.fill(0);
    records.set(daisy, slot * 16);
    renderer.setGenomes(records, 1, true);
    frame(now + (slot - 9) * 250);
    const pixels = new Uint32Array(image().buffer);
    const rows = [];
    for (let y = 0; y < 720; y++) {
      const row = [];
      for (let x = 0; x < 1280; x++) {
        const i = y * 1280 + x;
        if (pixels[i] !== terrain[i] && (await renderer.pickPlant(x / 2, y / 2))?.slot === slot) row.push(x);
      }
      if (row.length) rows.push(row.map(x => x - row[0]));
    }
    expect(rows.length).toBeGreaterThan(30);
    // Compare the head, not the lean of the stem or the colour of the dither.
    return rows.slice(0, Math.ceil(rows.length / 3));
  }
  expect(Bun.deepEquals(await silhouette(10), await silhouette(11))).toBe(false);
});

const testPlates = Array.from({ length: 10 }, (_, i) => ({
  genome: Uint8Array.of(2,4,5,6,16,1,4,8,0,4,13,1 + i % 7,9,8,7,i + 1),
}));

canvasTest('the reference gallery has two rows of five pickable specimens', async (renderer, frame, image) => {
  renderer.setState({ plateGalleryMode: true, zoomOctave: 6, windSpeed: 0 });
  await renderer.ready;
  expect(renderer.getStats().visiblePlants).toBe(10);
  for (let slot = 0; slot < 10; slot++) {
    const x = [216, 428, 640, 852, 1064][slot % 5];
    const y = slot < 5 ? 215 : 505;
    const hit = await findPlant(renderer, image(), slot, x - 12, y - 12, 25, 25);
    expect(hit.genome).toEqual(testPlates[slot].genome);
  }
}, { testPlates });

canvasTest('daylight and lantern combinations produce distinct, strictly palette-bound frames', async (renderer, frame, image) => {
  renderer.setState({ plateGalleryMode: true, zoomOctave: 6, windSpeed: 0, pointerX: 0.3, pointerY: 0.3 });
  await renderer.ready;
  const now = performance.now();
  const frames = new Set();
  for (const timeOfDay of [0, 0.35, 0.45, 0.7, 1]) {
    for (const lanternOn of [0, 1]) {
      renderer.setState({ timeOfDay, lanternOn });
      frame(now + 250);
      expect(frameInks(image()).length).toBeGreaterThan(1);
      frames.add(Bun.hash(image()));
    }
  }
  expect(frames.size).toBe(10);
}, { testPlates });

canvasTest('the lantern follows the pointer without covering the soil', async (renderer, frame, image) => {
  renderer.setHabitat(uniformHabitat([2, 4, 4, 5]));
  renderer.setState({ zoomOctave: 6, timeOfDay: 1, lanternOn: 1, pointerX: 0.3, pointerY: 0.3 });
  await renderer.ready;
  const pixels = () => new Uint32Array(image().buffer);
  function amber(x, y) {
    let count = 0;
    for (let j = y - 8; j <= y + 8; j++) for (let i = x - 8; i <= x + 8; i++) {
      const pixel = pixels()[j * 1280 + i];
      expect(pixel).not.toBe(rgba[12]);
      if (pixel === rgba[13] || pixel === rgba[15]) count++;
    }
    expect(count).toBeLessThan(50);
    return count;
  }
  expect(amber(384, 216)).toBeGreaterThan(amber(896, 504));
  renderer.setState({ pointerX: 0.7, pointerY: 0.7 });
  frame(performance.now() + 250);
  expect(amber(896, 504)).toBeGreaterThan(amber(384, 216));
});

canvasTest('software renderer preserves living records, wraps generations and isolates plate previews', async (renderer, frame, image) => {
  const initial = new Uint8Array(8388608);
  const slot = worldToCell(512, 256);
  const daisy = Uint8Array.of(2,4,5,6,16,1,4,8,0,4,13,1,9,8,7,255);
  const orchid = Uint8Array.of(2,3,6,6,20,4,5,5,1,4,1,4,10,7,6,1);
  initial.set(daisy, slot * 16);
  renderer.setState({ plateSlot: slot, mortalityRate: 0, windSpeed: 0, cameraX: 510, cameraY: 256, zoomOctave: 5 });
  renderer.setGenomes(initial.buffer, 255, true);
  expect((await renderer.ready).backend).toBe('canvas2d');
  expect(renderer.getStats().visiblePlants).toBe(1);
  expect(renderer.getCamera()).toEqual({ x: 510, y: 256, zoomOctave: 5 });
  expect(image()).toHaveLength(1280 * 720 * 4);
  expect([...image().slice(0, 4)]).toEqual([9, 9, 9, 255]);
  const pick = async () => (await findPlant(renderer, image(), slot)).genome;
  expect(await pick()).toEqual(daisy);
  const now = performance.now();
  initial.set(orchid, slot * 16);
  renderer.setGenomes(initial.buffer, 256);
  frame(now + 250);
  expect(await pick()).toEqual(daisy);
  renderer.setState({ mortalityRate: 1000 });
  frame(now + 500);
  expect(await pick()).toEqual(daisy);
  for (let i = 1; i <= 28; i++) frame(now + 500 + i * 34);
  expect(await pick()).toEqual(orchid);
  expect(renderer.getStats().recruitedTotal).toBe(1);
  renderer.renderSpecimenPlate(daisy);
  frame(now + 1750);
  expect(await pick()).toEqual(daisy);
  renderer.setState({ plateSlot: -1, plateGalleryMode: true });
  frame(now + 2000);
  expect(renderer.getStats().visiblePlants).toBe(5);
  const gallery = frameInks(image());
  // Lit foliage, ivory, gold, rose and indigo must survive the plate treatment.
  for (const ink of [8, 9, 12, 14, 21, 25]) expect(gallery).toContain(ink);
  expect([...image().slice(0, 4)]).toEqual([9, 9, 9, 255]);
  renderer.setState({ plateSlot: slot, plateGalleryMode: false });
  frame(now + 2250);
  expect(await pick()).toEqual(orchid);
  const outside = renderer.pickPlant(-1, 100);
  expect(outside).toBeInstanceOf(Promise);
  expect(await outside).toBeNull();
});

canvasTest('selection keeps both plants in place and pickable while panning', async (renderer, frame, image) => {
  const records = new Uint8Array(524288 * 16);
  const slot = worldToCell(512, 256);
  const slots = [slot, slot + 1];
  for (const id of slots) records.set([2,4,5,6,16,1,4,8,0,4,13,1,9,8,7,1], id * 16);
  renderer.setState({ cameraX: 510, cameraY: 256, zoomOctave: 6, windSpeed: 0, season: 8.9 });
  renderer.setGenomes(records, 1, true);
  await renderer.ready;
  const now = performance.now();
  const positions = () => Promise.all(slots.map(id => findPlant(renderer, image(), id)));
  const before = await positions();
  renderer.setState({ plateSlot: slot });
  frame(now + 250);
  expect(await positions()).toEqual(before);
  renderer.setState({ cameraX: 511 });
  frame(now + 500);
  // At octave six a one-cell pan moves every plant by 80 virtual pixels.
  expect(await positions()).toEqual(before.map(hit => ({ ...hit, x: hit.x - 80 })));
});

canvasTest('an immediate reset clears a pinned specimen and its picking key', async (renderer, frame, image) => {
  const records = new Uint8Array(524288 * 16);
  const slot = worldToCell(512, 256);
  const daisy = records.subarray(slot * 16, slot * 16 + 16);
  daisy.set([2,4,5,6,16,1,4,8,0,4,13,1,9,8,7,1]);
  renderer.setState({ cameraX: 512.25, cameraY: 256.25, zoomOctave: 6, windSpeed: 0 });
  renderer.setGenomes(records, 200, true);
  renderer.renderSpecimenPlate(daisy);
  await renderer.ready;
  const { x, y } = await findPlant(renderer, image(), slot);
  const inFlight = renderer.pickPlant(x / 2, y / 2);
  daisy[15] = 0;
  renderer.setGenomes(records, 0, true);
  expect(await inFlight).toBeNull();
  expect(await renderer.pickPlant(x / 2, y / 2)).toBeNull();
  frame(performance.now() + 16);
  expect(renderer.getStats().visiblePlants).toBe(0);
  expect(await renderer.pickPlant(x / 2, y / 2)).toBeNull();
  expect(frameInks(image())).toEqual([0]);
});

canvasTest('queued checkpoints publish complete rows and support cancellable waves', async (renderer, frame, image) => {
  await renderer.ready;
  const records = new Uint8Array(524288 * 16);
  const slot = worldToCell(512, 256);
  records.set(testPlates[0].genome, slot * 16);
  renderer.setState({ zoomOctave: 6, windSpeed: 0 });
  renderer.setTurnover('snap');
  const now = performance.now();
  const upload = renderer.queueGenomes(records.buffer, { bytesPerFrame: records.length / 2 });
  frame(now + 100);
  expect(renderer.getStats().visiblePlants).toBe(0);
  frame(now + 250);
  await upload;
  frame(now + 500);
  const hit = await findPlant(renderer, image(), slot);
  expect((await renderer.pickPlant(hit.x / 2, hit.y / 2)).habitat).toEqual(records.slice(slot * 16, slot * 16 + 4));
  const wave = renderer.playWave({ id: 2, span: 0.2, share: 1 });
  frame(now + 750);
  await wave;
  const controller = new AbortController();
  const settle = renderer.settleWave({ signal: controller.signal });
  controller.abort();
  await expect(settle).rejects.toHaveProperty('name', 'AbortError');
});

canvasTest('BGFR burns a plant, paints ash and steam, recruits a pioneer and clears fire', async (renderer, frame, image) => {
  const slot = worldToCell(512, 256);
  const records = new Uint8Array(524288 * 16);
  records.set(testPlates[0].genome, slot * 16);
  renderer.setState({ zoomOctave: 6, windSpeed: 0 });
  renderer.setGenomes(records, 1, true);
  await renderer.ready;
  const now = performance.now();
  const packet = new ArrayBuffer(52);
  const view = new DataView(packet);
  for (const [i, word] of [0x52464742, 2, 1, 7, slot, 0x0100fffe, slot + 1, 0x00ff0000, slot - 1].entries()) {
    view.setUint32(i * 4, word, true);
  }
  const pioneer = testPlates[3].genome;
  new Uint8Array(packet, 36).set(pioneer);
  expect(renderer.applyFirePacket(packet)).toEqual({ fireCount: 2, pioneerCount: 1, remainingActive: 7 });
  frame(now + 34);
  const burnt = frameInks(image());
  for (const ink of [6, 18, 24]) expect(burnt).toContain(ink);
  expect(renderer.getStats().visiblePlants).toBe(1);
  expect(renderer.getStats().recruitedTotal).toBe(1);
  expect(burnt.some(ink => ink >= 8 && ink <= 11)).toBe(false);
  frame(now + 150);
  expect((await findPlant(renderer, image(), slot - 1, 530, 400, 120, 110)).genome).toEqual(pioneer);
  const impact = renderer.launchFireball(512, 256);
  frame(impact);
  expect(new Uint32Array(image().buffer)[360 * 1280 + 640]).toBe(rgba[12]);
  renderer.clearFire();
  frame(impact + 16);
  const cleared = frameInks(image());
  for (const ink of [6, 12, 18, 24]) expect(cleared).not.toContain(ink);
  expect(cleared.some(ink => ink >= 8 && ink <= 11)).toBe(true);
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
