import { createGardenRenderer } from './renderer.js';
import { showPlate } from './plate_overlay.js';

const $ = id => document.getElementById(id);
const canvas = $('garden-canvas');
// WebGPU can enlarge the backing store after startup. Keep the native grid.
const { width: sourceWidth, height: sourceHeight } = canvas;
const plate = $('plate');
const ecology = $('ecology');
const timeSlider = $('time-of-day');
const climate = $('climate');
const canopy = $('canopy');
const lifecycle = new AbortController();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const checkpoints = [0, 200, 300, 500, 1000, 2000, 3000, 4000, 4000, 5000];
const totalSteps = checkpoints.reduce((sum, delta) => sum + delta, 0);
const plantCount = 524288;
const format = value => value.toLocaleString('en-US');
const losses = [];
let renderer, catalog, epoch, latestGenomes, openPlant;
let trainingStep = 0;
let pickSerial = 0;
let previousTime = 0;

function message(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

function toggleControls() {
  pickSerial++;
  document.body.classList.toggle('expanded');
  canvas.focus({ preventScroll: true });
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

function updateTokens(headers) {
  const total = headers.get('X-Total-Tokens');
  if (total !== null && Number.isFinite(Number(total))) $('tokens').textContent = `${(Number(total) / 1e6).toFixed(1)}M tok`;
}

function updateTelemetry(headers, checkpoint) {
  const number = (key, fallback = NaN) => {
    const raw = headers.get(`X-${key}`);
    return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
  };
  const alive = number('Alive-Plants');
  const fixed = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : '…';
  const speed = number('Tok-Per-Sec') / 1e6;
  const loss = number('Loss');
  $('speed').textContent = `${fixed(speed, 1)}M tok/s`;

  updateTokens(headers);
  $('count').textContent = `${Number.isFinite(alive) ? format(alive) : '…'} alive`;

  trainingStep = number('Step', checkpoint ?? trainingStep);
  if (checkpoint !== undefined) {
    if (Number.isFinite(loss)) losses.push(loss);
    plotLoss();
  }
  $('progress').textContent = `step ${format(trainingStep)} / ${format(totalSteps)} · loss ${fixed(loss, 2)}`;
  $('training').hidden = checkpoint === undefined || trainingStep >= totalSteps;
}

function latestGenome(slot) {
  const offset = slot * 16;
  return new Uint8Array(latestGenomes.slice(offset, offset + 16));
}

let deferSnap = false;
async function installGarden({ buffer, headers }, signal, checkpoint) {
  signal.throwIfAborted();
  const nextEpoch = headers.get('X-Epoch') ?? '…';
  const growing = checkpoint !== undefined;
  const snap = ecology.querySelector('[value=snap]');
  if (growing || !snap.checked) {
    deferSnap = true;
    await renderer.queueGenomes(buffer, { signal, bytesPerFrame: 262144 });
    signal.throwIfAborted();
    deferSnap = growing;
  }
  if (!growing && snap.checked) buffer = renderer.setGenomes(buffer, nextEpoch, true);
  if (!latestGenomes) syncControls(headers);
  epoch = nextEpoch;
  latestGenomes = buffer;
  updateTelemetry(headers, checkpoint);
  if (openPlant) {
    const genome = latestGenome(openPlant.slot);
    if (!genome[15]) return closePlate();
    showPlate(plate, genome, catalog, epoch);
  }
}

function setEcology(open) {
  if (open) pickSerial++;
  if (open && openPlant) closePlate();
  ecology.hidden = !open;
  $('ecology-toggle').setAttribute('aria-expanded', String(open));
}

// One owner of the garden at a time, including during debounce and visual beats.
let growthAbort, debounce;
function cancelGrowth() {
  $('training').hidden = true;
  clearTimeout(debounce);
  growthAbort?.abort();
  fireSession = null;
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
  await renderer.playWave({ id: step, signal, ...successionPace(step) });
}

function runGrowthFromScratch() {
  return runStream(async signal => {
    pickSerial++;
    renderer.clearFire();
    if (openPlant) exitFocus();
    // An aborted start can already have reset the server. Do not reuse that model.
    trainingStep = 0;
    losses.length = 0;
    plotLoss();
    message('Preparing bare soil…');
    const restorePace = () => renderer.setTurnover('natural');
    signal.addEventListener('abort', restorePace, { once: true });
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
    await renderer.settleWave({ signal });
    signal.throwIfAborted();
    signal.removeEventListener('abort', restorePace);
    restorePace();
    deferSnap = false;
  });
}

function toggleTurbo() {
  if ($('turbo').getAttribute('aria-pressed') === 'true') return cancelGrowth();
  return runStream(async signal => {
    renderer.clearFire();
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
      renderer.clearFire();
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
  $('ecology-toggle').disabled = $('grow').disabled = $('turbo').disabled = false;
  $('grow').onclick = () => {
    setEcology(false);
    runGrowthFromScratch();
  };
  $('turbo').onclick = toggleTurbo;
  ecology.onchange = event => {
    if (event.target.name === 'mode') runGrowthFromScratch();
    if (event.target.name === 'pace' && event.target.value === 'snap' && latestGenomes && !deferSnap) {
      latestGenomes = renderer.setGenomes(latestGenomes, epoch, true);
    }
  };
  $('wind').onclick = () => {
    const enabled = $('wind').getAttribute('aria-pressed') !== 'true';
    $('wind').setAttribute('aria-pressed', String(enabled));
    renderer.setState({ windSpeed: enabled ? 1 : 0 });
  };
}

let fireSession;
function throwFireball(x, y) {
  const { x: wx, y: wy } = renderer.canvasToWorld(x, y);
  const radius = Math.round(14 - renderer.getCamera().zoomOctave * 8 / 6);
  const shot = {
    impact: renderer.launchFireball(wx, wy),
    url: `/api/fire/ignite?x=${wx.toFixed(1)}&y=${wy.toFixed(1)}&radius=${radius}`,
  };
  if (fireSession) {
    fireSession.push(shot);
    return;
  }
  return runStream(async signal => {
    const shots = [shot];
    fireSession = shots;
    let stepAt = Infinity;
    while (shots.length || Number.isFinite(stepAt)) {
      const next = Math.min(shots[0]?.impact ?? Infinity, stepAt);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, next - performance.now())));
      signal.throwIfAborted();
      const start = performance.now();
      const ignite = shots[0]?.impact <= stepAt;
      const url = ignite ? shots.shift().url : '/api/fire/step?dt=0.06&windX=1.1&windY=0.18';
      const response = await request(url, 'POST', signal);
      const packet = await response.arrayBuffer();
      signal.throwIfAborted();
      const { remainingActive } = renderer.applyFirePacket(packet);
      updateTokens(response.headers);
      if (openPlant && latestGenomes && !latestGenome(openPlant.slot)[15]) exitFocus();
      if (!remainingActive) stepAt = Infinity;
      else if (!ignite || !Number.isFinite(stepAt)) stepAt = start + 50;
    }
    fireSession = null;
  });
}

const TOOLS = [
  {
    name: 'Inspect', key: '1', click: inspect,
    icon: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  },
  {
    name: 'Lantern', key: '2', lantern: true,
    icon: 'M9 6V5a3 3 0 0 1 6 0v1M6 9l3-3h6l3 3H6Zm2 0L6 19h12L16 9M5 21h14m-7-9c-1 2-2 2-2 3a2 2 0 0 0 4 0c0-1-1-2-2-3Z',
  },
  {
    id: 'fireball', name: 'Fireball', key: '3', click: throwFireball,
    icon: 'M12 22a8 8 0 0 1-8-8c0-3 2-6 4-7 0 2 1 3 2 4 3-3 3-6 2-9 5 3 8 8 8 12a8 8 0 0 1-8 8Zm0 0a3.5 3.5 0 0 1-3-5c2 0 3-2 4-4 4 5 2 9-1 9Z',
  },
];
let activeTool = TOOLS[0];

function selectTool(tool) {
  pickSerial++;
  if (openPlant && tool !== activeTool) exitFocus();
  activeTool = tool;
  renderer.setState({ lanternOn: Boolean(tool.lantern) });
  for (const button of $('tools').children) {
    const active = button.getAttribute('aria-keyshortcuts') === tool.key;
    button.setAttribute('aria-pressed', String(active));
    button.tabIndex = active ? 0 : -1;
  }
}

function connectTools() {
  timeSlider.oninput = () => renderer.setState({ timeOfDay: timeSlider.valueAsNumber });
  const tools = $('tools');
  for (const tool of TOOLS) {
    const button = document.createElement('button');
    if (tool.id) button.id = tool.id;
    button.title = `${tool.name} (${tool.key})`;
    button.setAttribute('aria-keyshortcuts', tool.key);
    button.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${tool.icon}"/></svg>${tool.name}`;
    button.onclick = () => selectTool(tool);
    tools.append(button);
  }
  tools.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = (TOOLS.indexOf(activeTool) + delta + TOOLS.length) % TOOLS.length;
    selectTool(TOOLS[next]);
    tools.children[next].focus();
  };
  selectTool(activeTool);
}

function frame(time) {
  if (!renderer || !catalog) return;
  const dt = clamp((time - previousTime) / 1000, 0, 0.1);
  previousTime = time;
  if (flight) moveCamera(time);
  else if (glide) stepZoom(dt);
}

// The 2:1 planted extent occupies 640 of the virtual frame's 720 rows.
const overview = { x: 512, y: 256, zoomOctave: Math.log2(sourceHeight / (sourceWidth / 2)) };
let flight, glide, returnView;
let size = { width: innerWidth, height: innerHeight };
const resize = new ResizeObserver(([entry]) => {
  size = entry.contentRect;
  glide = null;
});
resize.observe(canvas);

function position({ x, y, zoomOctave }) {
  renderer.setState({ cameraX: x, cameraY: y, zoomOctave });
}

function flyTo(to, duration = 360) {
  glide = null;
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
  pickSerial++;
  openPlant = null;
  flight = glide = null;
  plate.hidden = true;
}

async function inspect(x, y) {
  const token = ++pickSerial;
  const plant = await renderer.pickPlant(x, y);
  if (token !== pickSerial || lifecycle.signal.aborted) return;
  if (!plant || plant.slot === openPlant?.slot) {
    if (openPlant) closePlate();
    return;
  }
  if (document.body.classList.contains('expanded')) toggleControls();
  setEcology(false);
  const switching = Boolean(openPlant);
  if (!switching) returnView = renderer.getCamera();
  else plate.scrollTop = 0;
  openPlant = plant;
  showPlate(plate, plant.genome, catalog, epoch);
  flyTo({ x: plant.x + 0.5, y: plant.y + 0.5, zoomOctave: 5.2 }, switching ? 260 : 500);
}

function closePlate(restoreFocus = false) {
  exitFocus();
  flyTo(returnView, 440);
  if (restoreFocus) canvas.focus({ preventScroll: true });
}

function boundedCamera(x, y, zoomOctave) {
  const { scaleX, scaleY } = renderer.canvasToFrame(0, 0, size);
  const units = 1024 / sourceWidth / 2 ** zoomOctave;
  const halfWidth = Math.min(512, size.width * scaleX * units / 2);
  const halfHeight = Math.min(256, size.height * scaleY * units / 2);
  return {
    x: clamp(x, halfWidth, 1024 - halfWidth), y: clamp(y, halfHeight, 512 - halfHeight), zoomOctave,
  };
}

function stepZoom(dt) {
  const { zoomOctave: z } = renderer.getCamera();
  const gap = glide.target - z;
  const done = Math.abs(gap) < 0.0001;
  const next = done ? glide.target : z + clamp(gap * (1 - Math.exp(-dt / 0.07)), -6 * dt, 6 * dt);
  const units = 1024 / sourceWidth / 2 ** next;
  position(boundedCamera(glide.x - glide.dx * units, glide.y - glide.dy * units, next));
  if (done) glide = null;
}

function connectCamera() {
  plate.querySelector('.close').onclick = event => closePlate(event.detail === 0);
  let drag;
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    if (drag || !event.deltaY) return;
    pickSerial++;
    if (openPlant) exitFocus();
    flight = null;
    const unit = [1, 16, size.height][event.deltaMode];
    const camera = renderer.getCamera();
    const base = glide?.target ?? camera.zoomOctave;
    const target = clamp(base - event.deltaY * unit / 260, overview.zoomOctave, 6);
    const { clientX, clientY } = event;
    if (!glide || Math.hypot(clientX - glide.clientX, clientY - glide.clientY) > 0.5) {
      const { scaleX, scaleY } = renderer.canvasToFrame(clientX, clientY, size);
      const dx = (clientX - size.width / 2) * scaleX;
      const dy = (clientY - size.height / 2) * scaleY;
      const units = 1024 / sourceWidth / 2 ** camera.zoomOctave;
      glide = { clientX, clientY, dx, dy, target, x: camera.x + dx * units, y: camera.y + dy * units };
      renderer.setState({ anchorX: glide.x, anchorY: glide.y });
    } else glide.target = target;
  }, { passive: false });

  function trackPointer(event) {
    const point = renderer.canvasToFrame(event.clientX, event.clientY, size);
    renderer.setState({ pointerX: point.x / sourceWidth, pointerY: point.y / sourceHeight });
    return point;
  }
  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    pickSerial++;
    flight = glide = null;
    trackPointer(event);
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: renderer.getCamera() };
    setEcology(false);
  };
  canvas.onpointermove = event => {
    const point = trackPointer(event);
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    canvas.classList.add('dragging');
    const { x, y, zoomOctave } = drag.camera;
    const scale = 1024 / sourceWidth / 2 ** zoomOctave;
    position(boundedCamera(x - dx * point.scaleX * scale, y - dy * point.scaleY * scale, zoomOctave));
  };
  canvas.onpointerup = event => {
    if (drag?.id !== event.pointerId || drag.moved) return;
    activeTool.click?.(event.clientX, event.clientY);
  };
  canvas.onlostpointercapture = () => {
    drag = null;
    canvas.classList.remove('dragging');
  };
}

function shortcuts(event) {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  const tool = TOOLS.find(item => item.key === event.key);
  if (tool) return selectTool(tool);
  if (event.key.toLowerCase() === 'h') return toggleControls();
  if (event.key === 'Escape') {
    pickSerial++;
    if (!plate.hidden) closePlate(true);
    else if (!ecology.hidden) setEcology(false);
    else if (document.body.classList.contains('expanded')) toggleControls();
  } else if (event.key === '0') {
    exitFocus();
    setEcology(false);
    flyTo(overview);
  } else if (event.key.toLowerCase() === 'r') {
    $('grow').click();
    canvas.focus({ preventScroll: true });
  } else if (event.key === 'Enter' && event.target === canvas) {
    activeTool.click?.(size.width / 2, size.height / 2);
  }
}

async function boot() {
  const flora = await request('/api/flora');
  catalog = await flora.json();
  renderer = createGardenRenderer(canvas, {
    beforeFrame: frame,
    state: { zoomOctave: overview.zoomOctave, timeOfDay: timeSlider.valueAsNumber },
  });
  await renderer.ready;
  if (lifecycle.signal.aborted) return;
  connectCamera();
  connectEcology();
  connectTools();
  window.addEventListener('keydown', shortcuts);
  await runGrowthFromScratch();
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  resize.disconnect();
  lifecycle.abort();
  cancelGrowth();
  renderer?.destroy();
});
boot().catch(error => {
  message(`Transect unavailable: ${error.message}. Reload to retry.`);
  renderer?.destroy();
});
