import { createGardenRenderer } from './renderer.js';
import { worldToCell } from './palette.js';
import { showPlate } from './plate_overlay.js';

const $ = id => document.getElementById(id);
const canvas = $('garden-canvas');
// WebGPU can enlarge the backing store after startup. Keep the native grid.
const { width: sourceWidth, height: sourceHeight } = canvas;
const plate = $('plate');
const ecology = $('ecology');
const views = [...$('views').children, $('plates')];
const lights = [...$('lighting').children];
const climate = $('climate');
const canopy = $('canopy');
const season = $('season');
const lifecycle = new AbortController();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const checkpoints = [0, 200, 300, 500, 1000, 2000, 3000, 4000, 4000, 5000];
const totalSteps = checkpoints.reduce((sum, delta) => sum + delta, 0);
const plantCount = 524288;
const format = value => value.toLocaleString('en-US');
const losses = [];
let renderer, catalog, epoch, latestGenomes, openPlant;
let decodedTokens = 0;
let trainingStep = 0;
let gallery = false;
let playing = false;
let seasonPosition = season.valueAsNumber;
let previousTime = 0;

function message(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

function toggleControls() {
  const hidden = document.body.classList.toggle('expanded');
  $('show').hidden = !hidden;
  (hidden ? canvas : $('expand')).focus({ preventScroll: true });
}

async function request(url, method = 'GET', signal = lifecycle.signal) {
  const response = await fetch(url, { method, signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`${url.split('?')[0]} returned ${response.status}`);
  return response;
}

async function garden(url, signal) {
  const response = await request(url, 'POST', signal);
  const buffer = await response.arrayBuffer();
  signal.throwIfAborted();
  if (buffer.byteLength !== plantCount * 16) throw new Error('Incomplete garden record');
  return { buffer, headers: response.headers };
}

// Habitat and generation (zero means bare earth) belong to the same epoch.
function extractHabitat(buffer) {
  const bytes = new Uint8Array(buffer);
  const habitat = new Uint8Array(plantCount * 4);
  let alive = 0;
  for (let src = 0, dest = 0; src < bytes.length; src += 16, dest += 4) {
    habitat[dest] = bytes[src];
    habitat[dest + 1] = bytes[src + 1];
    habitat[dest + 2] = bytes[src + 2];
    habitat[dest + 3] = bytes[src + 3];
    if (bytes[src + 15]) alive++;
  }
  return { habitat, alive };
}

function updateEcologyLabels() {
  $('temperature').value = `${climate.valueAsNumber > 0 ? '+' : ''}${climate.value} °C`;
  $('shade').value = canopy.value;
}

function syncControls(headers) {
  if (headers.has('X-Climate-Shift-C')) climate.value = headers.get('X-Climate-Shift-C');
  if (headers.has('X-Canopy-Shade')) canopy.value = headers.get('X-Canopy-Shade');
  const mode = headers.get('X-Selection-Mode');
  for (const radio of ecology.querySelectorAll('[name=mode]')) {
    if (radio.value === mode) radio.checked = true;
  }
  updateEcologyLabels();
}

function plotLoss() {
  const high = Math.max(...losses), low = Math.min(...losses);
  const points = losses.map((value, index) => {
    const x = 1 + 98 * index / (checkpoints.length - 1);
    const y = 2 + 20 * (high - value) / (high - low || 1);
    return `${x},${y}`;
  });
  $('sparkline').querySelector('polyline').setAttribute('points', points.join(' '));
}

function updateTelemetry(headers, liveRecords, checkpoint) {
  const number = (key, fallback = NaN) => {
    const raw = headers.get(`X-${key}`);
    return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
  };
  const alive = number('Alive-Plants', liveRecords);
  const fixed = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : '…';
  const speed = number('Tok-Per-Sec') / 1e6;
  const loss = number('Loss');
  $('speed').textContent = `${fixed(speed, 1)}M tok/s`;

  // Server totals include waves that completed after a client cancelled a POST.
  // On older responses count 15 tokens per record, excluding the generation.
  decodedTokens = number('Total-Tokens', decodedTokens + plantCount * 15);
  $('tokens').textContent = `${(decodedTokens / 1e6).toFixed(1)}M tok`;
  $('count').textContent = `${format(alive)} alive`;
  $('flora-bar').style.transform = `scaleX(${clamp(alive / plantCount, 0, 1)})`;

  trainingStep = number('Step', checkpoint ?? trainingStep);
  if (checkpoint !== undefined) {
    if (Number.isFinite(loss)) losses.push(loss);
    plotLoss();
  }
  const legal = fixed(number('Unmasked-Legal-Pct'), 1);
  $('training').textContent = `step ${format(trainingStep)} / ${format(totalSteps)} · loss ${fixed(loss, 2)} · ${legal}% legal`;
  $('training').hidden = checkpoint === undefined || trainingStep >= totalSteps;
}

function latestGenome(slot) {
  const offset = slot * 16;
  return new Uint8Array(latestGenomes.slice(offset, offset + 16));
}

function supportsWaves() {
  return renderer.queueGenomes && renderer.playWave && renderer.settleWave && renderer.setTurnover;
}

let deferSnap = false;
async function installGarden({ buffer, headers }, signal, checkpoint) {
  signal.throwIfAborted();
  const nextEpoch = headers.get('X-Epoch') ?? '…';
  const growing = checkpoint !== undefined;
  let replace = growing ? !supportsWaves() : ecology.querySelector('[value=snap]').checked;
  let alive;
  if (renderer.queueGenomes && !replace) {
    deferSnap = true;
    await renderer.queueGenomes(buffer, { signal, bytesPerFrame: 262144 });
    signal.throwIfAborted();
    deferSnap = growing;
    replace = !growing && ecology.querySelector('[value=snap]').checked;
  }
  if (!renderer.queueGenomes || replace) {
    if (!renderer.queueGenomes) {
      const records = extractHabitat(buffer);
      renderer.setHabitat(records.habitat);
      alive = records.alive;
    }
    renderer.setGenomes(buffer, nextEpoch, replace);
  }
  if (!latestGenomes) syncControls(headers);
  epoch = nextEpoch;
  latestGenomes = buffer;
  if (replace && openPlant?.reference) renderer.renderSpecimenPlate(openPlant.genome);
  updateTelemetry(headers, alive, checkpoint);
  if (openPlant && !openPlant.reference) {
    openPlant.genome = latestGenome(openPlant.slot);
    if (!openPlant.genome[15]) return closePlate();
    showPlate(plate, openPlant.genome, catalog, epoch);
  }
}

function setEcology(open) {
  if (open && !plate.hidden) closePlate();
  ecology.hidden = !open;
  $('ecology-toggle').setAttribute('aria-expanded', String(open));
}

// One owner of the garden at a time, including during debounce and visual beats.
let growthAbort, debounce;
function cancelGrowth() {
  $('training').hidden = true;
  clearTimeout(debounce);
  growthAbort?.abort();
  deferSnap = false;
  $('turbo').setAttribute('aria-pressed', 'false');
  message('');
}

async function runStream(work, turbo = false) {
  cancelGrowth();
  growthAbort = new AbortController();
  const { signal } = growthAbort;
  $('turbo').setAttribute('aria-pressed', String(turbo));
  try {
    await work(signal);
  } catch (error) {
    if (!signal.aborted) {
      cancelGrowth();
      message(`${error.message}. Select Grow to retry.`);
    }
  }
}

function ecologyParams() {
  return new URLSearchParams({
    climate: climate.value, canopy: canopy.value,
    mode: ecology.querySelector('[name=mode]:checked').value,
  });
}

function successionPace(step) {
  if (step === 0) return { span: 0.65, share: 1.0 };
  if (step === 200) return { span: 2.2, share: 1.0 };
  if (step === totalSteps) return { span: 3.4, share: 1.0 };
  return { span: 1.5, share: 0.35 };
}

async function showCheckpoint(data, step, signal) {
  await installGarden(data, signal, step);
  signal.throwIfAborted();
  message(step === 0 ? 'Step 0 · Bare soil' : '');
  if (supportsWaves()) {
    await renderer.playWave({ id: step, signal, ...successionPace(step) });
  } else if (step <= 2000) {
    await new Promise(resolve => setTimeout(resolve, step === 0 ? 260 : 90));
  }
}

function runGrowthFromScratch() {
  return runStream(async signal => {
    if (gallery || openPlant?.reference) goToView(0);
    else if (openPlant) exitFocus();
    // An aborted start can already have reset the server. Do not reuse that model.
    trainingStep = 0;
    losses.length = 0;
    plotLoss();
    message('Preparing bare soil…');
    const restorePace = () => renderer.setTurnover('natural');
    if (supportsWaves()) signal.addEventListener('abort', restorePace, { once: true });
    let data = await garden(`/api/grow/start?${ecologyParams()}`, signal);
    let step = 0;
    for (const delta of checkpoints.slice(1)) {
      signal.throwIfAborted();
      const final = step + delta === totalSteps;
      const url = `/api/grow/step?steps=${delta}&final=${final ? 1 : 0}`;
      const [next] = await Promise.all([garden(url, signal), showCheckpoint(data, step, signal)]);
      data = next;
      step += delta;
    }
    await showCheckpoint(data, step, signal);
    if (supportsWaves()) {
      await renderer.settleWave({ signal });
      signal.throwIfAborted();
      signal.removeEventListener('abort', restorePace);
      restorePace();
      deferSnap = false;
    }
  });
}

function toggleTurbo() {
  if ($('turbo').getAttribute('aria-pressed') === 'true') return cancelGrowth();
  return runStream(async signal => {
    while (!signal.aborted) {
      const data = await garden('/api/burst', signal);
      await installGarden(data, signal);
    }
  }, true);
}

function queueEvolution() {
  updateEcologyLabels();
  cancelGrowth();
  debounce = setTimeout(() => {
    if (trainingStep < totalSteps) return runGrowthFromScratch();
    runStream(async signal => {
      message('Updating the transect…');
      const data = await garden(`/api/evolve?${ecologyParams()}&retrain=0`, signal);
      await installGarden(data, signal);
      message('');
    });
  }, 220);
}

function connectEcology() {
  $('ecology-toggle').onclick = () => setEcology(ecology.hidden);
  ecology.querySelector('.close').onclick = () => {
    setEcology(false);
    $('ecology-toggle').focus();
  };
  climate.oninput = canopy.oninput = queueEvolution;
  $('warm').onclick = () => {
    climate.value = 2;
    queueEvolution();
  };
  $('grow').disabled = $('turbo').disabled = false;
  $('grow').onclick = () => {
    setEcology(false);
    runGrowthFromScratch();
  };
  $('turbo').onclick = toggleTurbo;
  ecology.onchange = event => {
    if (event.target.name === 'mode') runGrowthFromScratch();
    if (event.target.name === 'pace' && event.target.value === 'snap' && latestGenomes && !deferSnap) {
      renderer.setGenomes(latestGenomes, epoch, true);
    }
  };
  $('wind').onclick = () => {
    const enabled = $('wind').getAttribute('aria-pressed') !== 'true';
    $('wind').setAttribute('aria-pressed', String(enabled));
    renderer.setState({ windSpeed: enabled ? 1 : 0 });
  };
}

let lightMode = 0;
function setLighting(index) {
  lightMode = index;
  renderer.setState({ lightMode });
  lights.forEach((button, i) => button.setAttribute('aria-pressed', String(i === lightMode)));
}

function setSeason(position) {
  seasonPosition = position;
  season.value = position;
  const date = catalog.fieldNames.bloom[Math.round(position)];
  if ($('date').value !== date) {
    $('date').value = date;
    season.setAttribute('aria-valuetext', date);
  }
  renderer.setState({ season: position });
}

function play(enabled) {
  playing = enabled;
  const action = playing ? 'Pause season' : 'Play season';
  $('play').title = `${action} (Space)`;
  $('play').setAttribute('aria-label', action);
  $('play').querySelector('path').setAttribute('d', playing ? 'M2 1H6V15H2ZM9 1H13V15H9Z' : 'M2 1L13 8L2 15Z');
}

function frame(time) {
  const elapsed = Math.min(100, time - previousTime);
  previousTime = time;
  if (playing) setSeason((seasonPosition + elapsed / 2000) % 15);
  if (flight) moveCamera(time);
  if (!lifecycle.signal.aborted) requestAnimationFrame(frame);
}

// The 2:1 planted extent occupies 640 of the virtual frame's 720 rows.
const overview = { x: 512, y: 256, zoomOctave: Math.log2(sourceHeight / (sourceWidth / 2)) };
const presets = [overview, ...[72, 256, 512, 952].map(x => ({ x, y: 256, zoomOctave: 3 }))];
let flight;
let returnView;
let activeView = 0;

function selectView(index) {
  activeView = index;
  views.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
}

function cameraReadout(zoomOctave) {
  $('magnification').value = `${Number((2 ** (zoomOctave - overview.zoomOctave)).toFixed(1))}×`;
  $('instruments').hidden = gallery;
  $('gallery').hidden = !gallery;
}

function position({ x, y, zoomOctave }) {
  renderer.setState({ cameraX: x, cameraY: y, zoomOctave });
  cameraReadout(zoomOctave);
}

function flyTo(to, duration = 360) {
  if (reducedMotion.matches) {
    flight = null;
    position(to);
    return;
  }
  flight = { from: renderer.getCamera(), to, start: performance.now(), duration };
}

function moveCamera(time) {
  const { from, to, start, duration } = flight;
  const t = clamp((time - start) / duration, 0, 1);
  if (t === 1) {
    flight = null;
    return position(to);
  }
  const ease = 1 - (1 - t) ** 3;
  const z = from.zoomOctave + (to.zoomOctave - from.zoomOctave) * ease;
  // Interpolate in visible world width, not linear camera X/Y. This keeps the
  // same point beneath the pointer throughout an octave change, not just at rest.
  const mix = from.zoomOctave === to.zoomOctave ? ease :
    (2 ** -z - 2 ** -from.zoomOctave) / (2 ** -to.zoomOctave - 2 ** -from.zoomOctave);
  position({ x: from.x + (to.x - from.x) * mix, y: from.y + (to.y - from.y) * mix, zoomOctave: z });
}

function exitFocus() {
  openPlant = null;
  flight = null;
  gallery = false;
  plate.hidden = true;
  renderer.setState({ plateGalleryMode: false, plateSlot: -1 });
  cameraReadout(renderer.getCamera().zoomOctave);
}

function goToView(index) {
  const toggleOff = gallery && index === 5;
  exitFocus();
  setEcology(false);
  if (toggleOff) index = 0;
  selectView(index);
  if (index === 5) {
    gallery = true;
    renderer.setState({ plateGalleryMode: true });
    cameraReadout(6);
  } else {
    flyTo(presets[index]);
  }
}

function inspect(plant, switching = false) {
  if (!plant || (!plate.hidden && !switching)) return;
  if (document.body.classList.contains('expanded')) toggleControls();
  const reference = gallery;
  // Natural mortality may still be showing the previous occupant in the field.
  const genome = reference ? plant.genome : latestGenomes && latestGenome(plant.slot);
  if (!genome?.[15]) return;
  setEcology(false);
  if (!switching) {
    returnView = { camera: renderer.getCamera(), index: activeView };
    exitFocus();
    selectView(-1);
  } else {
    if (openPlant.reference) renderer.setState({ plateSlot: -1 });
    plate.scrollTop = 0;
  }
  openPlant = { ...plant, reference, genome };
  showPlate(plate, genome, catalog, epoch);
  if (reference) {
    const camera = renderer.getCamera();
    position({ x: Math.floor(camera.x) + 0.5, y: Math.floor(camera.y) + 0.5, zoomOctave: 6 });
    renderer.renderSpecimenPlate(genome);
    // The custom plate occupies a field cell, not its gallery index.
    const { x, y } = renderer.getCamera();
    openPlant.slot = worldToCell(Math.floor(x), Math.floor(y));
  } else {
    flyTo({ x: plant.x + 0.5, y: plant.y + 0.5, zoomOctave: 5.2 }, switching ? 260 : 500);
  }
}

function closePlate(restoreFocus = false) {
  exitFocus();
  if (returnView.index === 5) goToView(5);
  else {
    selectView(returnView.index);
    flyTo(returnView.camera, 440);
  }
  if (restoreFocus) canvas.focus({ preventScroll: true });
}

function boundedCamera(x, y, zoomOctave) {
  const { scaleX, scaleY } = renderer.canvasToFrame(0, 0);
  const units = 1024 / sourceWidth / 2 ** zoomOctave;
  const halfWidth = Math.min(512, canvas.clientWidth * scaleX * units / 2);
  const halfHeight = Math.min(256, canvas.clientHeight * scaleY * units / 2);
  return {
    x: clamp(x, halfWidth, 1024 - halfWidth), y: clamp(y, halfHeight, 512 - halfHeight), zoomOctave,
  };
}

function zoom(delta, px = 0, py = 0) {
  if (gallery || !plate.hidden) {
    if (delta < 0) gallery ? goToView(0) : closePlate();
    return;
  }
  const camera = renderer.getCamera();
  const z = clamp((flight?.to.zoomOctave ?? camera.zoomOctave) + delta, overview.zoomOctave, 6);
  const scaleChange = 1024 / sourceWidth * (2 ** -camera.zoomOctave - 2 ** -z);
  selectView(z === overview.zoomOctave ? 0 : -1);
  flyTo(boundedCamera(camera.x + px * scaleChange, camera.y + py * scaleChange, z), 180);
}

function connectCamera() {
  views.forEach((button, index) => { button.onclick = () => goToView(index); });
  lights.forEach((button, index) => { button.onclick = () => setLighting(index); });
  plate.querySelector('.close').onclick = event => closePlate(event.detail === 0);
  for (const specimen of catalog.testPlates) {
    const button = document.createElement('button');
    button.textContent = specimen.label;
    button.onclick = () => inspect({ genome: Uint8Array.from(specimen.genome) });
    $('gallery').append(button);
  }
  $('zoom').firstElementChild.onclick = () => zoom(-1);
  $('zoom').lastElementChild.onclick = () => zoom(1);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const unit = [1, 16, rect.height][event.deltaMode];
    const { x, y } = renderer.canvasToFrame(event.clientX - rect.left, event.clientY - rect.top);
    zoom(-event.deltaY * unit / 260, x - sourceWidth / 2, y - sourceHeight / 2);
  }, { passive: false });

  let drag;
  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    flight = null;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: renderer.getCamera() };
    setEcology(false);
  };
  canvas.onpointermove = event => {
    const rect = canvas.getBoundingClientRect();
    const point = renderer.canvasToFrame(event.clientX - rect.left, event.clientY - rect.top);
    renderer.setState({ pointerX: point.x / sourceWidth, pointerY: point.y / sourceHeight });
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved && openPlant?.reference) renderer.setState({ plateSlot: -1 });
    drag.moved = true;
    if (gallery) return;
    canvas.classList.add('dragging');
    const { x, y, zoomOctave } = drag.camera;
    const scale = 1024 / sourceWidth / 2 ** zoomOctave;
    selectView(-1);
    position(boundedCamera(x - dx * point.scaleX * scale, y - dy * point.scaleY * scale, zoomOctave));
  };
  canvas.onpointerup = event => {
    if (drag?.id !== event.pointerId || drag.moved) return;
    const rect = canvas.getBoundingClientRect();
    const hit = renderer.pickPlant(event.clientX - rect.left, event.clientY - rect.top);
    if (plate.hidden) inspect(hit);
    else if (!hit || hit.slot === openPlant?.slot) closePlate(false);
    else inspect(hit, true);
  };
  canvas.onlostpointercapture = () => {
    drag = null;
    canvas.classList.remove('dragging');
  };
}

function shortcuts(event) {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key.toLowerCase() === 'h') return toggleControls();
  if (event.key === 'Escape') {
    if (!plate.hidden) closePlate(true);
    else if (!ecology.hidden) setEcology(false);
    else if (gallery) goToView(0);
    else if (document.body.classList.contains('expanded')) toggleControls();
  } else if (event.code === 'Space' && !event.target.closest('button, input[type=radio]')) {
    event.preventDefault();
    play(!playing);
  } else if (/^[1-6]$/.test(event.key)) goToView(Number(event.key) - 1);
  else if (event.key.toLowerCase() === 'l') setLighting((lightMode + 1) % lights.length);
  else if (event.key.toLowerCase() === 'r') {
    const dismissing = plate.contains(document.activeElement) || $('gallery').contains(document.activeElement);
    runGrowthFromScratch();
    if (dismissing) canvas.focus({ preventScroll: true });
  } else if (event.key === 'Enter' && event.target === canvas) {
    inspect(renderer.pickPlant(canvas.clientWidth / 2, canvas.clientHeight / 2));
  }
}

async function boot() {
  const flora = await request('/api/flora');
  catalog = await flora.json();
  renderer = createGardenRenderer(canvas, { testPlates: catalog.testPlates, state: { zoomOctave: overview.zoomOctave } });
  await renderer.ready;
  if (lifecycle.signal.aborted) return;
  connectCamera();
  connectEcology();
  setSeason(seasonPosition);
  season.oninput = () => { play(false); setSeason(season.valueAsNumber); };
  $('play').onclick = () => play(!playing);
  $('expand').onclick = $('show').onclick = toggleControls;
  window.addEventListener('keydown', shortcuts);
  requestAnimationFrame(frame);
  await runGrowthFromScratch();
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  lifecycle.abort();
  cancelGrowth();
  renderer?.destroy();
});
boot().catch(error => {
  message(`Transect unavailable: ${error.message}. Reload to retry.`);
  renderer?.destroy();
});
