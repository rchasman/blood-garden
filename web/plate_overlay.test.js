import { describe, expect, test } from 'bun:test';
import { decodeSpecimenDetails, formatGenomeString, matchSpecies, showPlate } from './plate_overlay.js';

const traits = [1, 4, 8, 0, 4, 13, 1, 9, 8, 7];
const plant = Uint8Array.of(2, 4, 5, 6, 16, ...traits, 1);
const formula = '✶ K∞ (pappus) C(5) A(5) G(2), inferior';
const field = (index, label) => Array(index).fill('').concat(label);
const catalog = {
  families: [{ id: 0, name: 'Asteraceae', formula }],
  genera: [
    { id: 18, token: 34, name: 'Daucus', familyId: 6 },
    { id: 0, token: 16, name: 'Leucanthemum', familyId: 0 },
  ],
  species: [
    { genusId: 18, epithet: 'carota', traits: [...traits.slice(0, 9), 6] },
    { genusId: 0, epithet: 'maximum', traits: [...traits.slice(0, 8), 10, 12] },
    { genusId: 0, epithet: 'vulgare', common: 'Oxeye Daisy', traits },
  ],
  fieldNames: {
    inflorescence: ['Solitary', 'Capitulum'], symmetry: field(4, 'Actinomorphic'),
    corolla: field(8, 'Ligulate ray / disc'), stamenCarpel: ['A5 G2 inferior'],
    phyllotaxis: field(4, 'Basal rosette'), leaf: field(13, 'Lyrate pinnatifid'),
    pigment: ['Chlorophyll green', 'Flavonol white'], pattern: field(9, 'Bicolor disc / ray'),
    bloom: field(8, 'Early Jun'), statureCm: [3, 4, 6, 8, 11, 15, 20, 28, 38, 52, 70, 95, 125, 160, 190, 220],
  },
};

test('opening a plate focuses close and scrolls to top, but refreshing only updates the specimen', () => {
  const createElement = () => ({
    append() {}, replaceChildren() {}, style: { setProperty() {} }, lastElementChild: {},
  });
  const nodes = {};
  const panel = {
    hidden: true, scrollTop: 40,
    querySelector(selector) { return nodes[selector] ??= createElement(); },
  };
  let focused;
  const close = panel.querySelector('button');
  close.focus = () => { focused = close; };
  const previous = globalThis.document;
  globalThis.document = { createElement };
  try {
    showPlate(panel, plant, catalog, 1);
    expect(panel.hidden).toBe(false);
    expect(panel.scrollTop).toBe(0);
    expect(focused).toBe(close);
    expect(nodes.code.textContent).toBe('2456A14804d1987');

    panel.scrollTop = 80;
    focused = 'season';
    const next = plant.slice();
    next[14] = 6;
    showPlate(panel, next, catalog, 2);
    expect(nodes.code.textContent).toBe('2456A14804d1986');
    expect([panel.scrollTop, focused]).toEqual([80, 'season']);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

describe('species key', () => {
  test('finds the exact binomial independently of habitat, generation and catalog order', () => {
    const record = Uint8Array.of(7, 0, 3, 2, 16, ...traits, 250);
    expect(matchSpecies(record, catalog)).toMatchObject({
      name: 'Leucanthemum vulgare', common: 'Oxeye Daisy', distance: 0, kind: 'exact',
    });
  });

  test('one or two differing traits give cf., even with a perfect match in another genus', () => {
    const record = plant.slice();
    record[14] = 6;
    expect(matchSpecies(record, catalog)).toMatchObject({
      name: 'Leucanthemum cf. vulgare', distance: 1, kind: 'near',
    });
    record[11] = 7;
    const result = matchSpecies(record, catalog);
    expect(result.distance).toBe(2);
    expect(result.note).toContain('Leucanthemum vulgare');
  });

  test('three differing traits identify a novel recombination, not a named species', () => {
    const record = plant.slice();
    record.set([0, 2, 1], 5);
    expect(matchSpecies(record, catalog)).toMatchObject({
      name: 'Leucanthemum sp.', kind: 'novel', distance: 3, note: 'Novel Blood recombination',
    });
    expect(matchSpecies(plant, { ...catalog, species: [] }).kind).toBe('novel');
  });
});

test('prints the 15 tokens, never the generation or BOS', () => {
  expect(formatGenomeString(plant)).toBe('2456A14804d1987');
  expect(formatGenomeString([0, 9, 10, 15, 16, 17, 41, 42, 43, 61, 62, 63, 11, 12, 13, 255]))
    .toBe('09afABZghz-_bcd');
  expect(() => formatGenomeString([96, ...plant])).toThrow(RangeError);
});

test('all 16 traits and 80 genera have distinct printable single-character tokens', () => {
  const symbols = new Set();
  for (let token = 0; token <= 95; token++) {
    const record = plant.slice();
    record[4] = token;
    const genome = formatGenomeString(record);
    expect(genome).toMatch(/^[\p{L}\p{N}\p{P}\p{S}]{15}$/u);
    expect(genome).not.toContain('?');
    symbols.add(genome[4]);
  }
  expect(symbols.size).toBe(96);
});

test('decodes every field by its wire position and preserves the family formula', () => {
  expect(decodeSpecimenDetails(plant, catalog)).toMatchObject({
    family: 'Asteraceae', formula, generation: 1, genome: '2456A14804d1987',
    habitat: [2, 4, 5, 6], inflorescence: 'Capitulum', symmetry: 'Actinomorphic',
    corolla: 'Ligulate ray / disc', stamenCarpel: 'A5 G2 inferior', phyllotaxis: 'Basal rosette',
    leaf: 'Lyrate pinnatifid', pigment: 'Flavonol white', pattern: 'Bicolor disc / ray',
    bloom: 'Early Jun', statureCm: 28,
  });
});
