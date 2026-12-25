import { createGardenRenderer } from './renderer.js';
import { worldToCell } from './palette.js';
import { showPlate } from './plate_overlay.js';

const $ = id => document.getElementById(id);
const canvas = $('garden-canvas');
// WebGPU can enlarge the backing store after startup. Keep the native grid.
const { width: sourceWidth, height: sourceHeight } = canvas;
const plate = $('plate');
const ecology = $('ecology');
const views = [...$('views').children];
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
let trainingGoal = totalSteps;
let gallery = false;
let playing = false;
let seasonPosition = season.valueAsNumber;
let previousTime = 0;
let statsTime = 0;

function message(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

// Align each source pixel to an integer number of physical pixels when possible.
function sizeSheet() {
  const { width, height } = $('stage').getBoundingClientRect();
  const fit = Math.min(width / sourceWidth, height / sourceHeight);
  const k = Math.floor(fit * devicePixelRatio);
  const scale = k >= 1 ? k / devicePixelRatio : fit;
  $('sheet').style.setProperty('--canvas-width', `${sourceWidth * scale}px`);
}

function toggleControls() {
  const hidden = document.body.classList.toggle('expanded');
  setEcology(false);
  const button = $('expand');
  button.title = hidden ? 'Show field controls' : 'Hide field controls';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(hidden));
}
new ResizeObserver(sizeSheet).observe($('stage'));
window.addEventListener('resize', sizeSheet);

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

function fill(id, fraction) {
  $(id).style.width = `${clamp(fraction, 0, 1) * 100}%`;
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
  trainingGoal = number('Total-Steps', totalSteps);
  const fixed = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : '…';
  const speed = number('Tok-Per-Sec') / 1e6;
  const trainMs = number('Train-Ms');
  const loss = number('Loss');
  const params = number('Params');
  if (Number.isFinite(params)) $('params').textContent = `${format(params)} params`;
  $('epoch').textContent = `Epoch #${epoch}`;
  $('train').textContent = trainMs === 0 ? 'Train: reused' : `Train: ${fixed(trainMs, 0)} ms`;
  $('speed').textContent = `${fixed(speed, 1)} M tok/s`;
  $('decode').textContent = `${fixed(number('Decode-Ms'), 0)} ms / 524k plants`;
  fill('speed-bar', (speed || 0) / 200);

  // Server totals include waves that completed after a client cancelled a POST.
  // On older responses count 15 tokens per record, excluding the generation.
  decodedTokens = number('Total-Tokens', decodedTokens + plantCount * 15);
  const waves = Math.floor(decodedTokens / (plantCount * 15));
  $('tokens').textContent = format(decodedTokens);
  $('waves').textContent = `${format(waves)} ${waves === 1 ? 'wave' : 'waves'}`;
  fill('token-bar', ((waves - 1) % checkpoints.length + 1) / checkpoints.length);
  $('count').textContent = format(alive);
  $('coverage').textContent = `${(100 * alive / plantCount).toFixed(1)}%`;
  fill('flora-bar', alive / plantCount);

  trainingStep = number('Step', checkpoint ?? trainingStep);
  if (checkpoint !== undefined) {
    if (Number.isFinite(loss)) losses.push(loss);
    plotLoss();
  }
  $('step').textContent = format(trainingStep);
  $('total-steps').textContent = format(trainingGoal);
  fill('training-bar', trainingStep / trainingGoal);
  $('loss').textContent = `Loss ${fixed(loss, 3)}`;
  const unmasked = fixed(number('Unmasked-Legal-Pct'), 1);
  const masked = fixed(number('Masked-Legal-Pct'), 1).replace(/\.0$/, '');
  $('legal').textContent = `Legal ${unmasked}% / ${masked}% masked`;
}

function latestGenome(slot) {
  const offset = slot * 16;
  return new Uint8Array(latestGenomes.slice(offset, offset + 16));
}

function installGarden({ buffer, headers }, immediate = false, checkpoint) {
  if (!latestGenomes) syncControls(headers);
  epoch = headers.get('X-Epoch') ?? '…';
  latestGenomes = buffer;
  const { habitat, alive } = extractHabitat(buffer);
  renderer.setHabitat(habitat);
  renderer.setGenomes(buffer, epoch, immediate || ecology.querySelector('[value=snap]').checked);
  updateTelemetry(headers, alive, checkpoint);
  if (openPlant && !openPlant.reference) {
    openPlant.genome = latestGenome(openPlant.slot);
    if (!openPlant.genome[15]) return closePlate();
    showPlate(plate, openPlant.genome, catalog, epoch);
  }
}

function updateStats() {
  const { backend, frameMs, fps } = renderer.getStats();
  $('gpu').textContent = `Frame: ${frameMs.toFixed(1)} ms (${Math.round(fps)} fps) [${backend === 'webgpu' ? 'WebGPU' : 'Canvas2D'}]`;
}

function setEcology(open) {
  if (open && !plate.hidden) closePlate();
  ecology.hidden = !open;
  $('ecology-toggle').setAttribute('aria-expanded', String(open));
}

// One owner of the garden at a time, including during debounce and visual beats.
let growthAbort, debounce;
function cancelGrowth() {
  clearTimeout(debounce);
  growthAbort?.abort();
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
      $('turbo').setAttribute('aria-pressed', 'false');
      message(`${error.message}. Select Grow from scratch to retry.`);
    }
  }
}

function ecologyParams() {
  return new URLSearchParams({
    climate: climate.value, canopy: canopy.value,
    mode: ecology.querySelector('[name=mode]:checked').value,
  });
}

function runGrowthFromScratch() {
  return runStream(async signal => {
    if (gallery || openPlant) {
      exitFocus();
      selectView(0);
      position(overview);
    }
    // An aborted start can already have reset the server. Do not reuse that model.
    trainingStep = 0;
    losses.length = 0;
    plotLoss();
    message('Preparing bare soil…');
    let step = 0;
    for (const [index, delta] of checkpoints.entries()) {
      const final = index === checkpoints.length - 1;
      const url = index === 0 ? `/api/grow/start?${ecologyParams()}`
        : `/api/grow/step?steps=${delta}&final=${final ? 1 : 0}`;
      const data = await garden(url, signal);
      step += delta;
      installGarden(data, true, step);
      message(index === 0 ? 'Step 0 · Bare soil' : '');
      if (step <= 2000) {
        await new Promise(resolve => setTimeout(resolve, index === 0 ? 260 : 90));
        if (signal.aborted) return;
      }
    }
  });
}

function toggleTurbo() {
  if ($('turbo').getAttribute('aria-pressed') === 'true') return cancelGrowth();
  return runStream(async signal => {
    while (!signal.aborted) {
      const data = await garden('/api/burst', signal);
      installGarden(data);
    }
  }, true);
}

function queueEvolution() {
  updateEcologyLabels();
  cancelGrowth();
  debounce = setTimeout(() => {
    if (trainingStep < trainingGoal) return runGrowthFromScratch();
    runStream(async signal => {
      message('Updating the transect…');
      const data = await garden(`/api/evolve?${ecologyParams()}&retrain=0`, signal);
      installGarden(data);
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
  $('grow').onclick = $('retrain').onclick = runGrowthFromScratch;
  $('turbo').onclick = toggleTurbo;
  ecology.onchange = event => {
    if (event.target.name === 'mode') runGrowthFromScratch();
    if (event.target.name === 'pace' && event.target.value === 'snap' && latestGenomes) {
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
  if (time - statsTime >= 500) {
    updateStats();
    statsTime = time;
  }
  if (!lifecycle.signal.aborted) requestAnimationFrame(frame);
}

const overview = { x: 512, y: 256, zoomOctave: 0 };
const presets = [overview, ...[72, 256, 512, 952].map(x => ({ x, y: 256, zoomOctave: 3 }))];
let flight;
let returnView;
let activeView = 0;

function selectView(index) {
  activeView = index;
  views.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
}

function cameraReadout(zoomOctave) {
  $('magnification').value = `${Number((2 ** zoomOctave).toFixed(1))}×`;
  $('elevation').hidden = gallery || zoomOctave > 0.001 || !plate.hidden;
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
  const ease = 1 - (1 - t) ** 3;
  const z = from.zoomOctave + (to.zoomOctave - from.zoomOctave) * ease;
  // Interpolate in visible world width, not linear camera X/Y. This keeps the
  // same point beneath the pointer throughout an octave change, not just at rest.
  const mix = from.zoomOctave === to.zoomOctave ? ease :
    (2 ** -z - 2 ** -from.zoomOctave) / (2 ** -to.zoomOctave - 2 ** -from.zoomOctave);
  position({ x: from.x + (to.x - from.x) * mix, y: from.y + (to.y - from.y) * mix, zoomOctave: z });
  if (t === 1) flight = null;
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
    renderer.renderSpecimenPlate(genome);
    // The custom plate occupies a field cell, not its gallery index.
    const { x, y } = renderer.getCamera();
    openPlant.slot = worldToCell(Math.floor(x), Math.floor(y));
    cameraReadout(6);
  } else {
    // A renderer plateSlot locks the camera at 64× and prevents panning.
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
  const halfWidth = 512 / 2 ** zoomOctave;
  const halfHeight = Math.min(256, halfWidth * sourceHeight / sourceWidth);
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
  const z = clamp((flight?.to.zoomOctave ?? camera.zoomOctave) + delta, 0, 6);
  const scaleChange = 1024 / canvas.getBoundingClientRect().width * (2 ** -camera.zoomOctave - 2 ** -z);
  selectView(z === 0 ? 0 : -1);
  flyTo(boundedCamera(camera.x + px * scaleChange, camera.y + py * scaleChange, z), 180);
}

function connectCamera() {
  views.forEach((button, index) => { button.onclick = () => goToView(index); });
  lights.forEach((button, index) => { button.onclick = () => setLighting(index); });
  plate.querySelector('.close').onclick = event => closePlate(event.detail === 0);
  $('stage').onclick = event => {
    if (!plate.hidden && event.target !== canvas && !plate.contains(event.target)) closePlate(false);
  };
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
    zoom(-event.deltaY * unit / 260, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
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
    renderer.setState({
      pointerX: clamp((event.clientX - rect.left) / rect.width, 0, 1),
      pointerY: clamp((event.clientY - rect.top) / rect.height, 0, 1),
    });
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved && openPlant?.reference) renderer.setState({ plateSlot: -1 });
    drag.moved = true;
    if (gallery) return;
    canvas.classList.add('dragging');
    const { x, y, zoomOctave } = drag.camera;
    const scale = 1024 / rect.width / 2 ** zoomOctave;
    selectView(zoomOctave ? -1 : 0);
    position(boundedCamera(x - dx * scale, y - dy * scale, zoomOctave));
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
  const { testPlates } = catalog;
  try {
    renderer = createGardenRenderer(canvas, { testPlates });
  } catch (error) {
    // Older renderers have five preview slots. Keep all ten selectors usable.
    if (!(error instanceof RangeError) || testPlates.length !== 10 ||
        error.message !== 'The gallery requires five genomes') throw error;
    renderer = createGardenRenderer(canvas, { testPlates: testPlates.slice(0, 5) });
  }
  await renderer.ready;
  if (lifecycle.signal.aborted) return;
  connectCamera();
  connectEcology();
  setSeason(seasonPosition);
  season.oninput = () => { play(false); setSeason(season.valueAsNumber); };
  $('play').onclick = () => play(!playing);
  $('expand').onclick = toggleControls;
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
