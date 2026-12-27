import { expect, test } from 'bun:test';
import { GardenSynth } from './sound_worklet.js';
import { createSoundscape } from './sound.js';

const rate = 48000;
const silent = new Float32Array(8);
const rms = samples => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);

function render(synth, metrics, length = rate) {
  synth.update(metrics);
  const samples = new Float32Array(length);
  synth.render(samples);
  expect(samples.every(x => Number.isFinite(x) && Math.abs(x) <= 0.18)).toBe(true);
  return samples;
}

function garden() {
  let seed = 42;
  return new GardenSynth(rate, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  });
}

// Average Goertzel power over 100 ms windows, at 10 Hz intervals.
function power(samples, low, high) {
  let sum = 0;
  for (let hz = low; hz <= high; hz += 10) {
    const coefficient = 2 * Math.cos(2 * Math.PI * hz / rate);
    for (let start = 0; start < samples.length; start += rate / 10) {
      let a = 0, b = 0;
      for (let i = start; i < start + rate / 10; i++) {
        const next = samples[i] + coefficient * a - b;
        b = a;
        a = next;
      }
      sum += a * a + b * b - coefficient * a * b;
    }
  }
  return sum / (1 + (high - low) / 10);
}

test('empty viewport and malformed metrics stay silent', () => {
  const synth = new GardenSynth(rate);
  expect(rms(render(synth, silent))).toBe(0);
  expect(rms(render(synth, [1, NaN, Infinity, -1, -Infinity, 1, 1, 1]))).toBe(0);
});

for (const [name, index, bands] of [
  ['wind', 1, [[650, 950]]],
  ['fire', 2, [[30, 140]]],
  ['river', 3, [[450, 590], [1250, 1450]]],
  ['bees', 4, [[190, 200], [290, 300]]],
]) {
  test(`${name} alone has quiet energy in its own bands and fades to silence`, () => {
    const synth = garden();
    const metrics = silent.with(index, 1);
    render(synth, metrics);
    const samples = render(synth, metrics);
    expect(rms(samples)).toBeGreaterThan(0.001);
    expect(rms(samples)).toBeLessThan(0.035);
    for (const [low, high] of bands) {
      expect(power(samples, low, high)).toBeGreaterThan(5 * power(samples, 3400, 3600));
    }
    render(synth, silent);
    expect(rms(render(synth, silent))).toBeLessThan(0.00001);
  });
}

test('viewport changes fade in and out over several render blocks', () => {
  const synth = garden();
  const full = new Float32Array(8).fill(1);
  const onset = render(synth, full, 128);
  const steady = render(synth, full).subarray(rate / 2);
  expect(rms(onset)).toBeLessThan(rms(steady) * 0.04);
  const tail = render(synth, silent);
  expect(rms(tail.subarray(0, 128))).toBeGreaterThan(0.001);
  expect(rms(tail.subarray(-128))).toBeLessThan(0.0001);
});

test('missing Web Audio leaves all controls usable', async () => {
  expect(globalThis.AudioContext).toBeUndefined();
  const sound = createSoundscape();
  sound.setMuted(true);
  await sound.unlock();
  expect(sound.isMuted()).toBe(true);
  sound.update(silent);
  await sound.pause();
  await sound.setMuted(false);
  expect(sound.isMuted()).toBe(false);
  await sound.resume();
  await sound.destroy();
});
