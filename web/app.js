import { createGardenRenderer } from './renderer.js';
import { showPlate } from './plate_overlay.js';

const $ = id => document.getElementById(id);
const canvas = $('garden-canvas');
const plate = $('plate');
const ecology = $('ecology');
const views = [...$('views').children];
const climate = $('climate');
const canopy = $('canopy');
const season = $('season');
const lifecycle = new AbortController();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
let renderer, catalog, epoch, latestGenomes;
let gallery = false;
let playing = false;
let seasonPosition = season.valueAsNumber;
let previousTime = 0;
let statsTime = 0;

function message(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

// Use integral enlargement. Only shrink the plate if native size will not fit.
function sizeSheet() {
  const { width, height } = $('stage').getBoundingClientRect();
  const fit = Math.min(width / canvas.width, height / canvas.height);
  const scale = fit >= 1 ? Math.floor(fit) : fit;
  $('sheet').style.setProperty('--canvas-width', `${canvas.width * scale}px`);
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

async function request(url, method = 'GET') {
  const response = await fetch(url, { method, signal: lifecycle.signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`${url.split('?')[0]} returned ${response.status}`);
  return response;
}

async function garden(url, method) {
  const response = await request(url, method);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== 524288 * 16) throw new Error('Incomplete garden record');
  return { buffer, headers: response.headers };
}

function installGarden({ buffer, headers }, initial = false) {
  const number = key => Number(headers.get(`X-${key}`));
  epoch = number('Epoch');
  latestGenomes = buffer;
  renderer.setGenomes(buffer, epoch, initial || $('ecology').querySelector('[value=snap]').checked);
  const params = number('Params');
  $('epoch').textContent = `Epoch #${epoch}`;
  $('blood').textContent = `Blood: ${params.toLocaleString('en-US')} params (${(params * 4 / 1000).toFixed(1)} KB)`;
  $('train').textContent = `Train: ${number('Train-Ms').toFixed(0)} ms`;
  $('decode').textContent = `Decode: ${number('Decode-Ms').toFixed(0)} ms (${(number('Tok-Per-Sec') / 1e6).toFixed(1)} M tok/s)`;
  $('legal').textContent = `Unmasked Legal: ${number('Unmasked-Legal-Pct').toFixed(1)}% / Masked: 100%`;
}

function updateStats() {
  const { backend, frameMs, fps } = renderer.getStats();
  const label = backend === 'webgpu' ? 'GPU' : 'CPU';
  $('gpu').textContent = `${label}: ${frameMs.toFixed(1)} ms (${Math.round(fps)} fps) [${backend === 'webgpu' ? 'WebGPU' : 'Canvas2D'}]`;
}

function setEcology(open) {
  ecology.hidden = !open;
  $('ecology-toggle').setAttribute('aria-expanded', String(open));
  if (open && !plate.hidden) closePlate();
}

// A POST mutates the server epoch. Never start a second one while the first is
// decoding or transferring; retain just the last control state and retrain intent.
let debounce;
let inFlight = false;
let pending = false;
let retrain = false;
function queueEvolution(train = false) {
  pending = true;
  retrain ||= train;
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = undefined;
    evolve();
  }, train ? 0 : 220);
}

async function evolve() {
  if (inFlight || !pending || debounce || lifecycle.signal.aborted) return;
  const params = new URLSearchParams({
    climate: climate.value, canopy: canopy.value,
    mode: ecology.querySelector('[name=mode]:checked').value, retrain: retrain ? '1' : '0',
  });
  message(retrain ? 'Retraining Blood…' : 'Updating the transect…');
  inFlight = true;
  pending = retrain = false;
  $('retrain').disabled = true;
  try {
    const data = await garden(`/api/evolve?${params}`, 'POST');
    if (!pending) installGarden(data);
    message('');
  } catch (error) {
    if (!lifecycle.signal.aborted) message(`${error.message}. Retry with Retrain Blood.`);
  } finally {
    inFlight = false;
    $('retrain').disabled = false;
    if (pending) evolve();
  }
}

function connectEcology() {
  $('ecology-toggle').onclick = () => setEcology(ecology.hidden);
  ecology.querySelector('.close').onclick = () => {
    setEcology(false);
    $('ecology-toggle').focus();
  };
  climate.oninput = () => {
    $('temperature').value = `${climate.valueAsNumber > 0 ? '+' : ''}${climate.value} °C`;
    queueEvolution();
  };
  canopy.oninput = () => {
    $('shade').value = canopy.value;
    queueEvolution();
  };
  $('warm').onclick = () => {
    climate.value = 2;
    climate.oninput();
  };
  $('retrain').onclick = () => queueEvolution(true);
  ecology.onchange = event => {
    if (event.target.name === 'pace' && event.target.value === 'snap') {
      renderer.setGenomes(latestGenomes, epoch, true);
    }
  };
  $('wind').onclick = () => {
    const enabled = $('wind').getAttribute('aria-pressed') !== 'true';
    $('wind').setAttribute('aria-pressed', String(enabled));
    renderer.setState({ windSpeed: enabled ? 1 : 0 });
  };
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

function flyTo(to, duration = 360, onArrival) {
  if (reducedMotion.matches) {
    flight = null;
    position(to);
    onArrival?.();
    return;
  }
  flight = { from: renderer.getCamera(), to, start: performance.now(), duration, onArrival };
}

function moveCamera(time) {
  const { from, to, start, duration, onArrival } = flight;
  const t = clamp((time - start) / duration, 0, 1);
  const ease = 1 - (1 - t) ** 3;
  const z = from.zoomOctave + (to.zoomOctave - from.zoomOctave) * ease;
  // Interpolate in visible world width, not linear camera X/Y. This keeps the
  // same point beneath the pointer throughout an octave change, not just at rest.
  const mix = from.zoomOctave === to.zoomOctave ? ease :
    (2 ** -z - 2 ** -from.zoomOctave) / (2 ** -to.zoomOctave - 2 ** -from.zoomOctave);
  position({ x: from.x + (to.x - from.x) * mix, y: from.y + (to.y - from.y) * mix, zoomOctave: z });
  if (t === 1) {
    flight = null;
    onArrival?.();
  }
}

function exitFocus() {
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

function inspect(plant) {
  if (!plant || !plate.hidden) return;
  setEcology(false);
  returnView = { camera: renderer.getCamera(), index: activeView };
  const reference = gallery;
  exitFocus();
  selectView(-1);
  showPlate(plate, plant.genome, catalog, epoch);
  const focus = () => {
    if (!reference) renderer.setState({ plateSlot: plant.slot });
    renderer.renderSpecimenPlate(plant.genome);
  };
  if (reference) {
    focus();
    cameraReadout(6);
  } else {
    flyTo({ x: plant.x + 0.5, y: plant.y + 0.5, zoomOctave: 6 }, 500, focus);
  }
}

function closePlate() {
  exitFocus();
  if (returnView.index === 5) goToView(5);
  else {
    selectView(returnView.index);
    flyTo(returnView.camera, 440);
  }
  canvas.focus({ preventScroll: true });
}

function boundedCamera(x, y, zoomOctave) {
  const halfWidth = 512 / 2 ** zoomOctave;
  const halfHeight = Math.min(256, halfWidth * canvas.height / canvas.width);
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
  plate.querySelector('.close').onclick = closePlate;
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
    if (!event.isPrimary || event.button !== 0 || !plate.hidden) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: renderer.getCamera() };
    setEcology(false);
  };
  canvas.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    if (gallery) return;
    flight = null;
    canvas.classList.add('dragging');
    const { x, y, zoomOctave } = drag.camera;
    const scale = 1024 / canvas.getBoundingClientRect().width / 2 ** zoomOctave;
    selectView(zoomOctave ? -1 : 0);
    position(boundedCamera(x - dx * scale, y - dy * scale, zoomOctave));
  };
  canvas.onpointerup = event => {
    if (drag?.id !== event.pointerId || drag.moved) return;
    const rect = canvas.getBoundingClientRect();
    inspect(renderer.pickPlant(event.clientX - rect.left, event.clientY - rect.top));
  };
  canvas.onlostpointercapture = () => {
    drag = null;
    canvas.classList.remove('dragging');
  };
}

function shortcuts(event) {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'Escape') {
    if (!plate.hidden) closePlate();
    else if (!ecology.hidden) setEcology(false);
    else if (gallery) goToView(0);
    else if (document.body.classList.contains('expanded')) toggleControls();
  } else if (event.code === 'Space' && !event.target.closest('button, input[type=radio]')) {
    event.preventDefault();
    play(!playing);
  } else if (/^[1-6]$/.test(event.key)) goToView(Number(event.key) - 1);
  else if (event.key.toLowerCase() === 'r' && !inFlight) queueEvolution(true);
  else if (event.key === 'Enter' && event.target === canvas) {
    inspect(renderer.pickPlant(canvas.clientWidth / 2, canvas.clientHeight / 2));
  }
}

async function boot() {
  const [flora, habitat, data] = await Promise.all([
    request('/api/flora').then(response => response.json()),
    request('/api/habitat.bin').then(response => response.arrayBuffer()),
    garden('/api/garden.bin'),
  ]);
  catalog = flora;
  renderer = createGardenRenderer(canvas, { testPlates: catalog.testPlates });
  await renderer.ready;
  renderer.setHabitat(new Uint8Array(habitat));
  installGarden(data, true);
  $('count').textContent = `${catalog.plantCount.toLocaleString('en-US')} plants`;
  connectCamera();
  connectEcology();
  setSeason(seasonPosition);
  season.oninput = () => { play(false); setSeason(season.valueAsNumber); };
  $('play').onclick = () => play(!playing);
  $('expand').onclick = toggleControls;
  window.addEventListener('keydown', shortcuts);
  message('');
  requestAnimationFrame(frame);
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  lifecycle.abort();
  clearTimeout(debounce);
  renderer?.destroy();
});
boot().catch(error => {
  message(`Transect unavailable: ${error.message}. Reload to retry.`);
  renderer?.destroy();
});
