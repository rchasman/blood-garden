const tau = 2 * Math.PI;

// Two-pole state-variable filter with trapezoidal integration for moving cutoffs.
class Bandpass {
  low = 0;
  band = 0;

  sample(input, g, damping) {
    const band = (this.band + g * (input - this.low)) / (1 + g * (g + damping));
    this.low += 2 * g * band;
    this.band = 2 * band - this.band;
    return damping * band;
  }
}

// Paul Kellet's pink noise filter.
function pinkNoise() {
  let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, delay = 0;
  return white => {
    a = 0.99886 * a + white * 0.0555179;
    b = 0.99332 * b + white * 0.0750759;
    c = 0.969 * c + white * 0.153852;
    d = 0.8665 * d + white * 0.3104856;
    e = 0.55 * e + white * 0.5329522;
    f = -0.7616 * f - white * 0.016898;
    const pink = a + b + c + d + e + f + delay + white * 0.5362;
    delay = white * 0.115926;
    return pink * 0.11;
  };
}

function hann(u) {
  return 0.5 * (1 - Math.cos(tau * u));
}

class Birdsong {
  phase = new Float64Array(4);
  startHz = new Float64Array(4);
  endHz = new Float64Array(4);
  age = new Float64Array(4);
  dur = new Float64Array(4);
  notesLeft = new Uint8Array(4);
  gap = new Float64Array(4);
  amp = new Float64Array(4);
  tick = new Uint8Array(4);
  nextSong = 0.18;
  nextTick = 0.02;

  sample(density, alarm, dt, random) {
    const calm = 1 - alarm;
    const drive = Math.sqrt(density);
    this.nextSong -= drive * calm * dt;
    this.nextTick -= drive * alarm * dt;
    let sum = 0;
    for (let j = 0; j < this.phase.length; j++) {
      if (this.age[j] >= this.dur[j]) {
        if (calm <= 0.001) this.notesLeft[j] = 0;
        if (this.notesLeft[j] && this.gap[j] > 0) {
          this.gap[j] -= dt;
          continue;
        }
        if (!this.notesLeft[j] && alarm > 0.001 && this.nextTick <= 0) {
          this.tick[j] = 1;
          this.nextTick = 0.11 + 0.16 * random();
          this.startHz[j] = 4000 + 800 * random();
          this.endHz[j] = this.startHz[j] - 250;
          this.dur[j] = 0.02 + 0.012 * random();
          this.amp[j] = 0.24;
        } else {
          if (!this.notesLeft[j]) {
            if (this.nextSong > 0 || calm <= 0.001) continue;
            this.nextSong = 0.45 + 0.95 * random();
            this.notesLeft[j] = 2 + Math.floor(3 * random());
            this.amp[j] = 0.24 + 0.10 * random();
          }
          this.tick[j] = 0;
          this.notesLeft[j]--;
          this.gap[j] = 0.045 + 0.085 * random();
          const base = 2650 + 1350 * random();
          const leap = (random() - 0.35) * 900;
          this.startHz[j] = Math.max(2600, Math.min(4800, base));
          this.endHz[j] = Math.max(2600, Math.min(5000, base + leap));
          this.dur[j] = 0.055 + 0.055 * random();
        }
        this.age[j] = 0;
        this.phase[j] = 0;
      }
      const u = this.age[j] / this.dur[j];
      const curved = u * u * (3 - 2 * u);
      const hz = this.startHz[j] + curved * (this.endHz[j] - this.startHz[j]);
      this.phase[j] += tau * hz * dt;
      this.age[j] += dt;
      const env = hann(u);
      const tone = Math.sin(this.phase[j]) + 0.08 * Math.sin(2 * this.phase[j]);
      sum += (this.tick[j] ? alarm : calm) * this.amp[j] * env * tone;
    }
    return sum * drive;
  }
}

class FrogChorus {
  age = new Float64Array(3);
  dur = new Float64Array(3);
  hz = new Float64Array(3);
  nextCall = 0.08;

  sample(density, dt, random) {
    const drive = Math.sqrt(density);
    this.nextCall -= drive * dt;
    if (this.nextCall <= 0) {
      let delay = 0;
      for (let j = 0; j < this.age.length; j++) {
        if (j > 0) delay += 0.18 + 0.24 * random();
        this.age[j] = -delay;
        this.dur[j] = 0.24 + 0.14 * random();
        this.hz[j] = 630 + 230 * random();
      }
      this.nextCall = delay + 0.65 + 1.1 * random();
    }
    let sum = 0;
    for (let j = 0; j < this.age.length; j++) {
      const age = this.age[j];
      if (age >= this.dur[j]) continue;
      this.age[j] += dt;
      if (age < 0) continue;
      const phase = tau * age * this.hz[j];
      const pulse = 0.55 + 0.45 * Math.sin(tau * age * 26);
      sum += hann(age / this.dur[j]) * pulse * (Math.sin(phase) + 0.16 * Math.sin(2 * phase));
    }
    return 0.22 * drive * sum;
  }
}

export class GardenSynth {
  frogs = new FrogChorus();
  target = new Float64Array(11);
  current = new Float64Array(11);
  birds = new Birdsong();
  wind = new Bandpass();
  currentFlow = new Bandpass();
  eddies = new Bandpass();
  crackleFilter = new Bandpass();
  dropPhase = 0;
  dropHz = 900;
  dropEnv = 0;
  ember = 0;
  rumble = 0;
  beePhase = 0;
  wingPhase = 0;
  hum = 0;
  pink = pinkNoise();
  time = 0;

  constructor(rate, random = Math.random) {
    this.random = random;
    this.dt = 1 / rate;
    this.smoothing = -Math.expm1(-this.dt / 0.15);
    this.dropDecay = Math.exp(-this.dt / 0.022);
    this.emberDecay = Math.exp(-this.dt / 0.005);
    this.roarCutoff = 1 - Math.exp(-tau * 110 * this.dt);
    this.humCutoff = 1 - Math.exp(-tau * 360 * this.dt);
  }

  update(metrics) {
    for (let i = 0; i < this.target.length; i++) {
      const value = metrics?.[i];
      this.target[i] = Number.isFinite(value) ? Math.max(0, Math.min(value, 1)) : 0;
    }
  }

  render(output) {
    const m = this.current;
    const { dt, random } = this;
    for (let i = 0; i < output.length; i++) {
      for (let k = 0; k < m.length; k++) m[k] += (this.target[k] - m[k]) * this.smoothing;
      const t = this.time * tau;
      this.time += dt;

      // Soft airy leaf breeze that swells gently and leaves peaceful quiet between gusts.
      const breath = 0.28 + 0.72 * Math.pow(0.5 + 0.5 * Math.sin(t * 0.09 + 0.6 * Math.sin(t * 0.037)), 1.6);
      const center = (900 - 240 * m[0] + 120 * m[7]) * (0.9 + 0.22 * breath);
      const rustle = this.wind.sample(this.pink(2 * random() - 1), Math.tan(Math.PI * dt * center), 0.55);
      const wind = Math.sqrt(m[1]) * breath * rustle * 0.62;

      // Clear brook trickle with soft resonant water-droplet plinks.
      const water = Math.pow(m[3], 0.5);
      this.dropEnv *= this.dropDecay;
      if (water > 0.001 && random() < (5 + 16 * water) * water * dt) {
        this.dropHz = 620 + 820 * random();
        this.dropEnv = 0.12 + 0.18 * random();
        this.dropPhase = 0;
      }
      this.dropPhase += tau * (this.dropHz + 180 * (1 - this.dropEnv)) * dt;
      const droplet = this.dropEnv * Math.sin(this.dropPhase);
      const flowHz = 520 + 35 * Math.sin(t * 0.53);
      const eddyHz = 1350 + 70 * Math.sin(t * 0.91);
      const flow = this.currentFlow.sample(2 * random() - 1, Math.tan(Math.PI * dt * flowHz), 0.28);
      const eddy = this.eddies.sample(2 * random() - 1, Math.tan(Math.PI * dt * eddyHz), 0.18);
      const river = water * (0.48 * flow + 0.34 * eddy + 0.85 * droplet);

      // Light hearth warmth + crisp dry-twig snaps only when fire is actually in view.
      const heat = Math.pow(m[2], 0.5);
      const white = 2 * random() - 1;
      this.rumble += this.roarCutoff * (white - this.rumble);
      this.ember *= this.emberDecay;
      if (heat > 0.001 && random() < (9 + 24 * heat) * heat * dt) this.ember = 0.35 + 0.65 * random();
      const snap = this.crackleFilter.sample(white * this.ember, Math.tan(Math.PI * dt * 2400), 0.35);
      const fire = heat * (this.rumble * 0.62 + snap * 2.4);

      // Fleeting meadow bee pass-by (gentle rise and fade, never a constant motor drone).
      const drift = Math.sin(t * 0.43);
      const passBy = 0.18 + 0.82 * Math.pow(Math.max(0, Math.sin(t * 0.14 + 0.4)), 2.2);
      this.beePhase = (this.beePhase + tau * dt * (195 + 3 * drift)) % tau;
      this.wingPhase = (this.wingPhase + tau * dt * (293 + 4 * Math.sin(t * 0.67))) % tau;
      const buzz = Math.sin(this.beePhase) + (0.42 + 0.16 * m[5]) * Math.sin(this.wingPhase);
      this.hum += this.humCutoff * (buzz - this.hum);
      const meadow = this.hum * Math.pow(m[4], 0.7) * passBy * (0.045 + 0.065 * m[6]);

      const birds = m[8] > 0.001 ? this.birds.sample(m[8], m[10], dt, random) : 0;
      const frogs = m[9] > 0.001 ? this.frogs.sample(m[9], dt, random) : 0;
      const mix = wind + river + fire + meadow + birds + frogs;
      output[i] = Number.isFinite(mix) ? 0.30 * Math.tanh(mix) : 0;
    }
  }
}

if (typeof AudioWorkletProcessor !== 'undefined') {
  registerProcessor('garden-synth', class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.synth = new GardenSynth(sampleRate);
      this.port.onmessage = event => this.synth.update(event.data);
    }

    process(inputs, outputs) {
      this.synth.render(outputs[0][0]);
      return true;
    }
  });
}
