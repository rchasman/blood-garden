const SLOTS = 524288, STEPS = 20000, DRIFT = 0xc0a57a1;
const MODES = ['balanced', 'pollinator_loss', 'alpine_radiation', 'wetland_surge', 'meadow_fire'];

function endpoint() {
  const worker = new Worker(new URL('./engine_worker.js', import.meta.url), { type: 'module' });
  // A rejected Promise.all can leave other slices in flight. Finish each before reusing its worker.
  let ready = Promise.resolve();
  const call = (type, payload = {}, transfer = []) => {
    const result = ready.then(() => new Promise((resolve, reject) => {
      worker.onerror = event => reject(new Error(event.message || 'Blood worker failed'));
      worker.onmessageerror = () => reject(new Error('Invalid Blood worker reply'));
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.postMessage({ type, ...payload }, transfer);
    }));
    ready = result.then(() => {}, () => {});
    return result;
  };
  call.terminate = () => worker.terminate();
  return call;
}

export async function createWasmEngine() {
  const n = Math.min(6, Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
  const sim = endpoint();
  const decoders = Array.from({ length: n }, (_, i) => {
    const startSlot = Math.floor(i * SLOTS / n);
    return { call: endpoint(), startSlot, count: Math.floor((i + 1) * SLOTS / n) - startSlot };
  });
  const [{ masks }] = await Promise.all([sim('init', { role: 'sim' }),
    ...decoders.map(({ call, count }) => call('init', { role: 'decode', maxCount: count }))]);
  await Promise.all(decoders.map(({ call }) => call('set_static', { masks })));
  let weights, unsynced, step = 0, seed = 42, mode = 0, climateC = 0;
  let epoch = 0, generation = 0, alive = 0, totalTokens = 0;
  let loss = 4.64, trainMs = 0, decodeMs = 0, tokPerSec = 0, masked = 0, unmasked = 0;

  function reply(data, extra) {
    return { data, headers: new Headers({
      'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'X-Epoch': epoch, 'X-Step': step, 'X-Total-Steps': STEPS, 'X-Loss': loss,
      'X-Train-Ms': trainMs, 'X-Decode-Ms': decodeMs, 'X-Tok-Per-Sec': tokPerSec,
      'X-Total-Tokens': totalTokens, 'X-Alive-Plants': alive, 'X-Params': weights.length,
      'X-Climate-Shift-C': climateC, 'X-Selection-Mode': MODES[mode],
      'X-Unmasked-Legal-Pct': unmasked, 'X-Masked-Legal-Pct': masked, ...extra,
    }) };
  }
  function record(tokens, elapsed) {
    totalTokens += tokens;
    decodeMs = elapsed;
    tokPerSec = tokens / (elapsed / 1000);
  }
  async function syncGarden() {
    if (!unsynced) return;
    const buffer = unsynced.data.slice(0);
    const result = await sim('set_garden', { buffer, seed, driftSeed: unsynced.driftSeed }, [buffer]);
    if (masked) unmasked = result.legality;
    unsynced = undefined;
  }
  async function decodeAll({ weights, overridesChanged, enforceMasks = 1, bareIfIllegal = 0,
    driftSeed = DRIFT, focus }) {
    generation = epoch % 255 + 1;
    const start = performance.now();
    const chunks = await Promise.all(decoders.map(({ call, startSlot, count }) => call('decode', {
      weights, overrides: overridesChanged, startSlot, count, climateC, generation,
      driftSeed, enforceMasks, bareIfIllegal,
    })));
    const garden = new Uint8Array(SLOTS * 16);
    alive = chunks.reduce((sum, chunk) => {
      garden.set(new Uint8Array(chunk.buffer), chunk.startSlot * 16);
      return sum + chunk.alive;
    }, 0);
    record(SLOTS * 15, performance.now() - start);
    epoch++;
    masked = enforceMasks * 100;
    unmasked = alive * 100 / SLOTS;
    // An interrupted growth wave only needs a simulation copy if a brush follows.
    unsynced = { data: garden.buffer, driftSeed };
    if (enforceMasks) await syncGarden();
    return reply(garden.buffer, focus === undefined ? {} : { 'X-Breed-Focus': focus });
  }
  async function train(steps) {
    const numSteps = Math.min(steps, STEPS - step);
    if (!numSteps) return;
    ({ weights, loss, trainMs } = await sim('train_steps', { startStep: step, numSteps, totalSteps: STEPS }));
    step += numSteps;
  }
  async function route(url) {
    const { pathname, searchParams: query } = new URL(url, import.meta.url);
    function number(key, fallback) {
      const raw = query.get(key) ?? fallback;
      const value = Number(raw);
      if (raw === '' || !Number.isFinite(Math.fround(value))) throw new Error(`Invalid ${key}`);
      return value;
    }
    function point() {
      const cx = number('x'), cy = number('y');
      if (pathname !== '/api/fire/ignite' && (cx < 0 || cy < 0 || cx >= 1024 || cy >= 512)) {
        throw new Error('Brush outside the garden');
      }
      return { cx, cy };
    }
    trainMs = 0;
    if (pathname === '/api/grow/start' || pathname === '/api/evolve') {
      const grow = pathname === '/api/grow/start';
      const nextMode = Math.max(0, MODES.indexOf(query.get('mode') ?? MODES[mode]));
      const climate = number('climate', climateC);
      const retrain = number('retrain', 0);
      if (![0, 1].includes(retrain)) throw new Error('Invalid garden controls');
      climateC = Math.max(-1, Math.min(4, climate));
      if (grow || !weights || retrain || mode !== nextMode) {
        if (grow) {
          seed = number('seed', seed + 1009) >>> 0;
          epoch = 0;
        } else if (retrain) seed += 1009;
        mode = nextMode;
        const initial = await sim('grow_start', { seed, mode, preserveTerrain: !grow });
        ({ weights, loss } = initial);
        step = 0;
        if (!grow) await train(STEPS);
        return decodeAll({ weights, overridesChanged: initial.overrides,
          enforceMasks: Number(!grow), bareIfIllegal: Number(grow) });
      }
      return decodeAll({ weights });
    }
    if (!weights) throw new Error('Select Grow first');
    if (pathname === '/api/grow/step') {
      const steps = number('steps'), final = number('final', 0);
      if (!Number.isInteger(steps) || steps < 0 || ![0, 1].includes(final)) throw new Error('Invalid growth step');
      await train(steps);
      return decodeAll({ weights, enforceMasks: final, bareIfIllegal: 1 - final });
    }
    if (pathname === '/api/burst') return decodeAll({ weights, driftSeed: DRIFT + epoch + 1 });
    await syncGarden();
    if (pathname === '/api/eco/step') {
      const tick = number('tick'), lantern = number('la', 0);
      if (!Number.isInteger(tick) || tick < 0 || tick > 0xffffffff || ![0, 1].includes(lantern)) throw new Error('Invalid ecosystem tick');
      const result = await sim('eco_step', { tick, generation, lantern, windX: number('wx', 0), windY: number('wy', 0),
        lx: number('lx', 0), ly: number('ly', 0) });
      if (result.stats.length !== 6 || !(result.birds instanceof Float32Array)) {
        throw new Error('Invalid ecosystem worker reply');
      }
      totalTokens += result.stats[4];
      return reply(result);
    }
    if (pathname === '/api/lineage') {
      const slot = number('slot');
      if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new Error('Invalid slot');
      return reply(await sim('lineage', { slot }));
    }
    if (pathname === '/api/sound/metrics') {
      const { metrics } = await sim('sound_metrics', { cx: number('cx'), cy: number('cy'), vw: number('vw'),
        vh: number('vh'), wind: number('wind') });
      return reply(metrics);
    }
    if (pathname === '/api/breed') {
      const brush = { ...point(), radius: number('radius') };
      seed += 1009;
      const result = await sim('breed_start', { ...brush, seed, numSteps: STEPS });
      ({ weights, loss, trainMs } = result);
      step = STEPS;
      return decodeAll({ weights, focus: result.focus });
    }
    if (pathname === '/api/spring') {
      const result = await sim('spring', { ...point(), generation });
      totalTokens += result.tokens;
      alive = result.alive;
      await Promise.all(decoders.map(({ call }) => call('set_static', { overrides: result.overrides })));
      return reply(result.packet);
    }
    if (pathname === '/api/fire/ignite') {
      const { packet } = await sim('fire_ignite', { ...point(), radius: number('radius', 6) });
      return reply(packet);
    }
    if (pathname === '/api/fire/step') {
      const dt = number('dt'), windX = number('windX', 0), windY = number('windY', 0);
      if (dt <= 0) throw new Error('Invalid fire timestep');
      const { packet, pioneerTokens } = await sim('fire_step', { dt: 0.05, windX, windY, generation });
      totalTokens += pioneerTokens;
      alive += pioneerTokens / 15;
      const cells = new DataView(packet).getUint32(4, true);
      const bytes = new Uint8Array(packet);
      for (let i = 0; i < cells; i++) alive -= bytes[23 + i * 8] & 1;
      return reply(packet);
    }
    throw new Error(`Unknown garden route: ${pathname}`);
  }

  let pending = Promise.resolve();
  function post(url, signal) {
    const task = pending.then(() => {
      signal?.throwIfAborted();
      return route(url);
    });
    // Abort the caller immediately, but drain in-flight worker replies before dispatching again.
    pending = task.then(() => {}, () => {});
    if (!signal) return task;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }
  function destroy() {
    sim.terminate();
    for (const { call } of decoders) call.terminate();
  }
  return { post, destroy };
}
