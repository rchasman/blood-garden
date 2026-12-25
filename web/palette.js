// Obsidian plate: terrain runs dark to light, pigment ramps light to dark.
// Ink numbers, not RGB values, are the contract with the material atlas.
export const INKS = [
  '#090909', '#131513', '#1D211B', '#2C3129',
  '#464B41', '#6A6B5D', '#040404', '#1A3642',
  '#C1E696', '#81AD58', '#47783C', '#234829',
  '#FFFDF0', '#FFE47A', '#E9AB2E', '#B5701A',
  '#FF9675', '#F05336', '#B82F21', '#6B1C18',
  '#FFACC4', '#E65B89', '#A72D58', '#571832',
  '#B9C6FF', '#7987E4', '#454DA8', '#232557',
  '#FF9BDA', '#DF4C9D', '#982668', '#4C1034',
];

export const RGB = new Float32Array(INKS.flatMap(hex =>
  [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)));
export const LINEAR_RGB = RGB.map(c =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

// Indexed by pigment * 4 + shade. Each row stays within one physical ink ramp.
export const RAMPS = new Uint32Array([
  8, 9, 10, 11,
  12, 13, 14, 15,
  12, 13, 14, 15,
  16, 17, 18, 19,
  20, 21, 22, 23,
  24, 25, 26, 27,
  16, 17, 18, 19,
  28, 29, 30, 31,
]);

export function cellToWorld(slot) {
  return { x: slot & 1023, y: slot >>> 10 };
}

export function worldToCell(x, y) {
  return y * 1024 + x;
}

// Genus on the wire is a token (16..63), not a zero-based catalog index.
const fields = [
  'elev', 'moist', 'soil', 'light', 'genus', 'inflorescence', 'symmetry',
  'corolla', 'stamenCarpel', 'phyllotaxis', 'leaf', 'pigment', 'pattern',
  'bloom', 'stature', 'generation',
];

export function unpackGenome16(bytes, offset = 0) {
  const genome = {};
  for (let i = 0; i < fields.length; i++) genome[fields[i]] = bytes[offset + i];
  return genome;
}

export function packGenome16(genome) {
  return Uint8Array.from(fields, field => genome[field]);
}

// Void-and-cluster threshold tile. Update only the local Gaussian footprint
// after each move. Integer weights make removing a point exactly reversible.
function blueNoise() {
  const size = 64;
  const count = size * size;
  const occupied = new Uint8Array(count);
  const density = new Int32Array(count);
  const kernel = [];
  for (let y = -6; y <= 6; y++) {
    for (let x = -6; x <= 6; x++) {
      const weight = Math.round(1e6 * Math.exp(-(x*x + y*y) / (2 * 1.5 ** 2)));
      if (weight) kernel.push({ x, y, weight });
    }
  }

  function change(index, delta) {
    occupied[index] += delta;
    const x = index % size;
    const y = Math.floor(index / size);
    for (const k of kernel) {
      const row = (y + k.y) & (size - 1);
      const col = (x + k.x) & (size - 1);
      density[row * size + col] += delta * k.weight;
    }
  }

  function extreme(cluster) {
    let best = -1;
    let score = cluster ? -Infinity : Infinity;
    for (let i = 0; i < count; i++) {
      if (occupied[i] !== cluster) continue;
      if (cluster ? density[i] > score : density[i] < score) {
        best = i;
        score = density[i];
      }
    }
    return best;
  }

  // Relax a reproducible sparse seed until no point benefits from moving.
  const initial = count >> 3;
  let seed = 0x7a51;
  for (let n = 0; n < initial;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const i = seed >>> 20;
    if (!occupied[i]) {
      change(i, 1);
      n++;
    }
  }
  for (let n = 0; n < count; n++) {
    const tightest = extreme(1);
    change(tightest, -1);
    const voidIndex = extreme(0);
    change(voidIndex, 1);
    if (voidIndex === tightest) break;
  }

  const tile = new Uint8Array(count);
  const start = occupied.slice();
  const startDensity = density.slice();
  for (let rank = initial - 1; rank >= 0; rank--) {
    const i = extreme(1);
    tile[i] = rank >> 4;
    change(i, -1);
  }
  occupied.set(start);
  density.set(startDensity);
  // On a torus the emptiest void is also the densest cluster of holes,
  // so the same search handles both sides of the halfway point.
  for (let rank = initial; rank < count; rank++) {
    const i = extreme(0);
    tile[i] = rank >> 4;
    change(i, 1);
  }
  return tile;
}

export const BLUE_NOISE = blueNoise();
