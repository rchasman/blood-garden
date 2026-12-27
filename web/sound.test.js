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
  expect(samples.every(x => Number.isFinite(x) && Math.abs(x) <= 0.30)).toBe(true);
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
    expect(rms(samples)).toBeGreaterThan(0.002);
    expect(rms(samples)).toBeLessThan(0.16);
    for (const [low, high] of bands) {
      expect(power(samples, low, high)).toBeGreaterThan(5 * power(samples, 3400, 3600));
    }
    // With heat raised to 0.4, the longest gain decay is 150 ms / 0.4.
    render(synth, silent, 4 * rate);
    expect(rms(render(synth, silent))).toBeLessThan(0.00001);
  });
}

const habitat = new Float32Array(11);

test('woodland song has clear high sweeps and eight metrics clear the flock', () => {
  const synth = garden();
  const song = render(synth, habitat.with(8, 1), 3 * rate);
  expect(rms(song)).toBeGreaterThan(0.006);
  expect(power(song, 2600, 5200)).toBeGreaterThan(20 * power(song, 1200, 2400));
  expect(power(song, 2600, 3700)).toBeGreaterThan(5 * power(song, 5300, 6000));
  render(synth, silent);
  expect(rms(render(synth, silent, 2 * rate))).toBeLessThan(0.00001);
  const legacy = render(garden(), silent.with(1, 1));
  expect(legacy).toEqual(render(garden(), habitat.with(1, 1)));
});

function burstLengthsMs(samples) {
  const lengths = [];
  const ms = rate / 1000;
  let length = 0;
  for (let i = 0; i < samples.length; i += ms) {
    if (rms(samples.subarray(i, i + ms)) > 0.001) length++;
    else if (length) {
      lengths.push(length);
      length = 0;
    }
  }
  return lengths;
}

test('fleeing birds switch from long sweeps to short high alarm ticks', () => {
  const synth = garden();
  const flock = habitat.with(8, 1);
  const calm = render(synth, flock);
  expect(Math.max(...burstLengthsMs(calm))).toBeGreaterThan(35);
  const ticks = render(synth, flock.with(10, 1), 3 * rate).subarray(rate);
  const lengths = burstLengthsMs(ticks);
  expect(lengths.length).toBeGreaterThan(5);
  expect(Math.max(...lengths)).toBeLessThanOrEqual(32);
  expect(rms(ticks)).toBeGreaterThan(0.006);
  expect(power(ticks, 3800, 4900)).toBeGreaterThan(20 * power(ticks, 2600, 3700));
});

test('marsh frogs answer in the low band and fade when the marsh leaves view', () => {
  const synth = garden();
  const calls = render(synth, habitat.with(9, 1), 3 * rate);
  expect(rms(calls)).toBeGreaterThan(0.009);
  expect(power(calls, 600, 920)).toBeGreaterThan(10 * power(calls, 1200, 1840));
  expect(power(calls, 1200, 1840)).toBeGreaterThan(5 * power(calls, 2100, 2400));
  expect(rms(calls.subarray(rate / 2, rate * 0.8))).toBeGreaterThan(0.004);
  render(synth, habitat);
  expect(rms(render(synth, habitat, 2 * rate))).toBeLessThan(0.00001);
});

test('viewport changes fade in and out over several render blocks', () => {
  const synth = garden();
  const full = new Float32Array(8).fill(1);
  const onset = render(synth, full, 128);
  const steady = render(synth, full).subarray(rate / 2);
  expect(rms(onset)).toBeLessThan(rms(steady) * 0.25);
  const tail = render(synth, silent, 4 * rate);
  expect(rms(tail.subarray(0, 128))).toBeGreaterThan(0.001);
  expect(rms(tail.subarray(rate - 128, rate))).toBeLessThan(rms(steady) * 0.1);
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
