export function createSoundscape() {
  let context, node;
  let muted = false, paused = false, destroyed = false;
  const latest = new Float32Array(11);

  async function syncPlayback() {
    if (!context || destroyed) return;
    try {
      if (muted || paused) await context.suspend();
      else await context.resume();
    } catch {
      // Browser policy can block resume until the next gesture.
    }
  }

  async function destroy() {
    if (destroyed) return;
    destroyed = true;
    node?.disconnect();
    node?.port.close();
    node = undefined;
    if (context && context.state !== 'closed') await context.close().catch(() => {});
    context = undefined;
  }

  async function unlock() {
    if (destroyed || !globalThis.AudioContext || !globalThis.AudioWorkletNode) return;
    if (context) return syncPlayback();
    try {
      context = new AudioContext();
      if (!context.audioWorklet) return destroy();
      // Request playback within the gesture, before awaiting module loading.
      const playback = syncPlayback();
      await context.audioWorklet.addModule(new URL('./sound_worklet.js', import.meta.url));
      if (destroyed) return;
      node = new AudioWorkletNode(context, 'garden-synth', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
      });
      node.port.postMessage(latest);
      node.connect(context.destination);
      await playback;
    } catch {
      await destroy();
    }
  }

  return {
    unlock,
    update(metrics) {
      if (destroyed) return;
      latest.set(metrics);
      latest.fill(0, metrics.length);
      node?.port.postMessage(latest);
    },
    setMuted(value) {
      muted = value;
      return syncPlayback();
    },
    isMuted: () => muted,
    pause() {
      paused = true;
      return syncPlayback();
    },
    resume() {
      paused = false;
      return syncPlayback();
    },
    destroy,
  };
}
