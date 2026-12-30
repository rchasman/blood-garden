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
  const decoders = Array.from({ length: n }, endpoint);
  try {
    const { slices, masks } = await sim('init', { role: 'sim', workerCount: n });
    await Promise.all(decoders.map((call, i) => call('init', { role: 'decode', masks, ...slices[i] })));
  } catch (error) {
    destroy();
    throw error;
  }

  const foreground = [], growth = [];
  let running = false, springVersion = 0;
  async function route(url, growing) {
    let result = await sim('route', { url });
    if (result.decode) {
      if (growing) await drainTools();
      const start = performance.now();
      let version, chunks;
      do {
        version = springVersion;
        chunks = await Promise.all(decoders.map(call => call('decode', result.decode)));
        // The sim is idle during decode. Never settle slices from before a new channel.
        if (growing) await drainTools();
      } while (version !== springVersion);
      const decodeMs = performance.now() - start;
      let buffers = chunks.map(chunk => chunk.buffer);
      // Join every range before the next light snapshot. Keep each plan on its decoder.
      for (const shrub of [1, 0]) {
        const phase = await sim('settle', { buffers, shrub }, buffers);
        if (!phase.data) { buffers = []; break; }
        chunks = await Promise.all(decoders.map((call, i) => {
          const part = phase.data[i];
          return call('layer', { part, shrub, generation: phase.generation, seed: phase.seed }, [part.buffer]);
        }));
        buffers = chunks.map(chunk => chunk.buffer);
      }
      result = await sim('finish', { buffers, decodeMs, enforce: result.decode.enforce }, buffers);
    }
    if (result.overrides) {
      await Promise.all(decoders.map(call => call('set_static', { overrides: result.overrides })));
      springVersion++;
    }
    const headers = new Headers(result.headers.trimEnd().split('\n').map(line => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1)];
    }));
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Cache-Control', 'no-store');
    return { data: result.data, headers };
  }

  async function drainTools() {
    // A new session must initialize before its tools can change the world.
    while (foreground[0]?.interactive) await foreground.shift().run();
  }
  async function drain() {
    while (foreground.length || growth.length) {
      const next = foreground.shift() ?? growth.shift();
      await next.run();
    }
    running = false;
  }
  function post(url, signal) {
    const path = url.split('?')[0];
    const interactive = ['/api/spring', '/api/river/step', '/api/ground', '/api/fire/ignite', '/api/fire/step'].includes(path);
    const growing = path === '/api/grow/step';
    const queue = growing ? growth : foreground;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      async function run() {
        try {
          if (!signal?.aborted) resolve(await route(url, growing));
        } catch (error) { reject(error); }
        finally { signal?.removeEventListener('abort', abort); }
      }
      queue.push({ interactive, run });
      if (!running) {
        running = true;
        queueMicrotask(drain);
      }
    });
  }
  function destroy() {
    sim.terminate();
    for (const call of decoders) call.terminate();
  }
  return { post, destroy };
}
