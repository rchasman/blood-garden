// Preserve the original 64 symbols. Printable ASCII without '?' leaves three slots.
const alphabet = '0123456789abcdefABCDEFGHIJKLMNOPQRSTUVWXYZghijklmnopqrstuvwxyz-_' +
  '!"#$%&\'()*+,./:;<=>@[\\]^`{|}~£§µ';
const morphology = [
  ['inflorescence', 'Inflorescence'], ['symmetry', 'Symmetry'], ['corolla', 'Corolla'],
  ['stamenCarpel', 'Stamen / carpel'], ['phyllotaxis', 'Phyllotaxis'], ['leaf', 'Leaf'],
  ['pigment', 'Pigment chemistry'], ['pattern', 'Pattern'], ['bloom', 'Peak bloom'],
  ['statureCm', 'Stature'],
];

export function formatGenomeString(genome16) {
  let text = '';
  for (let i = 0; i < 15; i++) {
    const symbol = alphabet[genome16[i]];
    if (!symbol) throw new RangeError(`Invalid botanical token at position ${i}`);
    text += symbol;
  }
  return text;
}

export function matchSpecies(genome16, catalog) {
  const genus = catalog.genera.find(g => g.token === genome16[4]);
  if (!genus) throw new RangeError(`Unknown genus token ${genome16[4]}`);

  // Categorical Hamming distance. Neither habitat nor generation is a species trait.
  let distance = Infinity;
  let closest;
  for (const species of catalog.species) {
    if (species.genusId !== genus.id) continue;
    let differences = 0;
    for (let i = 0; i < 10; i++) {
      if (species.traits[i] !== genome16[i + 5]) differences++;
    }
    if (differences < distance) {
      distance = differences;
      closest = species;
    }
  }

  const base = { genus: genus.name, familyId: genus.familyId, distance };
  if (distance > 2) {
    return { ...base, kind: 'novel', name: `${genus.name} sp.`, note: 'Novel Blood recombination' };
  }
  const binomial = `${genus.name} ${closest.epithet}`;
  if (distance === 0) {
    return { ...base, kind: 'exact', name: binomial, common: closest.common };
  }
  return {
    ...base, kind: 'near', name: `${genus.name} cf. ${closest.epithet}`,
    note: `Closest species: ${binomial} (${distance === 1 ? '1 trait differs' : '2 traits differ'})`,
  };
}

export function decodeSpecimenDetails(genome16, catalog) {
  const match = matchSpecies(genome16, catalog);
  const family = catalog.families.find(f => f.id === match.familyId);
  const traits = morphology.map(([key], i) => [key, catalog.fieldNames[key][genome16[i + 5]]]);
  return {
    match, family: family.name, formula: family.formula, ...Object.fromEntries(traits),
    habitat: Array.from(genome16.slice(0, 4)), genome: formatGenomeString(genome16),
    generation: genome16[15],
  };
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function showPlate(panel, genome16, catalog, epoch) {
  const details = decodeSpecimenDetails(genome16, catalog);
  const { match } = details;
  const title = panel.querySelector('h2');
  // Botanical qualifiers stay roman, unlike the genus and specific epithet.
  title.replaceChildren(...match.name.split(/( cf\. | sp\.)/).map((part, i) =>
    i % 2 ? part : element('i', part)));
  panel.querySelector('.identification').textContent = match.common || match.note;
  panel.querySelector('.family').textContent = details.family;
  panel.querySelector('.formula').textContent = details.formula;
  panel.querySelector('.accession').textContent = `Epoch ${epoch} / Gen. ${details.generation}`;
  panel.querySelector('code').textContent = details.genome;

  const coordinates = ['Elev', 'Moisture F', 'Soil R', 'Light L'];
  panel.querySelector('.coordinates').replaceChildren(...details.habitat.map((value, i) => {
    const row = element('div', coordinates[i]);
    const bar = element('span', '');
    bar.style.setProperty('--level', `${(value + 1) * 12.5}%`);
    row.append(bar, element('b', value));
    return row;
  }));

  panel.querySelector('tbody').replaceChildren(...morphology.map(([key, label]) => {
    const row = document.createElement('tr');
    const heading = element('th', label);
    heading.scope = 'row';
    row.append(heading, element('td', key === 'statureCm' ? `${details[key]} cm` : details[key]));
    return row;
  }));
  // Use a rounded metric extent, not the logarithmic stature token, for the ruler.
  const extent = [5, 10, 25, 50, 100, 200, 250].find(cm => cm >= details.statureCm);
  const scale = panel.querySelector('.scale');
  scale.style.setProperty('--height', `${100 * details.statureCm / extent}%`);
  scale.lastElementChild.textContent = `${extent} cm`;
  if (panel.hidden) {
    panel.hidden = false;
    panel.scrollTop = 0;
    panel.querySelector('button').focus({ preventScroll: true });
  }
}
