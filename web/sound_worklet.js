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
  nextSong = 0.1;
  nextTick = 0.015;

  sample(density, alarm, dt, random) {
    const calm = 1 - alarm;
    this.nextSong -= density * calm * dt;
    this.nextTick -= density * alarm * dt;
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
          this.nextTick = 0.09 + 0.15 * random();
          this.startHz[j] = this.endHz[j] = 3800 + 1100 * random();
          this.dur[j] = 0.018 + 0.014 * random();
          this.amp[j] = 0.16;
        } else {
          if (!this.notesLeft[j]) {
            if (this.nextSong > 0 || calm <= 0.001) continue;
            this.nextSong = (0.6 + 0.8 * random()) / 0.9;
            this.notesLeft[j] = 2 + Math.floor(4 * random());
            this.amp[j] = 0.13 + 0.03 * random();
          }
          this.tick[j] = 0;
          this.notesLeft[j]--;
          this.gap[j] = 0.025 + 0.075 * random();
          this.startHz[j] = 2600 + 2600 * random();
          this.endHz[j] = 2600 + 2600 * random();
          this.dur[j] = 0.04 + 0.07 * random();
        }
        this.age[j] = 0;
        this.phase[j] = 0;
      }
      const u = this.age[j] / this.dur[j];
      const hz = this.startHz[j] + u * (this.endHz[j] - this.startHz[j]);
      this.phase[j] += tau * hz * dt;
      this.age[j] += dt;
      sum += (this.tick[j] ? alarm : calm) * this.amp[j] * hann(u) * Math.sin(this.phase[j]);
    }
    return sum * density;
  }
}

class FrogChorus {
  age = new Float64Array(3);
  dur = new Float64Array(3);
  hz = new Float64Array(3);
  nextCall = 0.06;

  sample(density, dt, random) {
    this.nextCall -= density * dt;
    if (this.nextCall <= 0) {
      let delay = 0;
      for (let j = 0; j < this.age.length; j++) {
        if (j > 0) delay += 0.15 + 0.2 * random();
        this.age[j] = -delay;
        this.dur[j] = 0.25 + 0.15 * random();
        this.hz[j] = 620 + 280 * random();
      }
      this.nextCall = delay + 0.5 + 0.65 * random();
    }
    let sum = 0;
    for (let j = 0; j < this.age.length; j++) {
      const age = this.age[j];
      if (age >= this.dur[j]) continue;
      this.age[j] += dt;
      if (age < 0) continue;
      const phase = tau * age * this.hz[j];
      const pulse = 0.65 + 0.35 * Math.sin(tau * age * 28);
      sum += hann(age / this.dur[j]) * pulse * (Math.sin(phase) + 0.18 * Math.sin(2 * phase));
    }
    return 0.14 * density * sum;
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
  bubble = 0;
  ember = 0;
  rumble = 0;
  previousWhite = 0;
  beePhase = 0;
  wingPhase = 0;
  hum = 0;
  pink = pinkNoise();
  time = 0;

  constructor(rate, random = Math.random) {
    this.random = random;
    this.dt = 1 / rate;
    this.smoothing = -Math.expm1(-this.dt / 0.15);
    this.bubbleDecay = Math.exp(-this.dt / 0.075);
    this.emberDecay = Math.exp(-this.dt / 0.004);
    this.roarCutoff = 1 - Math.exp(-tau * 140 * this.dt);
    this.humCutoff = 1 - Math.exp(-tau * 410 * this.dt);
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
      const gust = 0.22 * Math.sin(t * 0.13) + 0.15 * Math.sin(t * 0.31);
      const center = (780 - 440 * m[0] + 80 * m[7]) * (1 + gust * 0.35);
      const rustle = this.wind.sample(this.pink(2 * random() - 1), Math.tan(Math.PI * dt * center), 0.72);
      const windLevel = Math.sqrt(m[1]);
      const wind = windLevel * (0.95 + gust) * rustle * 4.5;

      const water = Math.pow(m[3], 0.42);
      this.bubble *= this.bubbleDecay;
      if (random() < (8 + 18 * water) * water * dt) this.bubble = 0.35 + random() * 0.65;
      const flowHz = 520 + 45 * Math.sin(t * 0.71);
      const eddyHz = 1350 + 95 * Math.sin(t * 1.17) + 160 * this.bubble;
      const flow = this.currentFlow.sample(2 * random() - 1, Math.tan(Math.PI * dt * flowHz), 0.36);
      const eddy = this.eddies.sample(2 * random() - 1, Math.tan(Math.PI * dt * eddyHz), 0.22);
      const river = water * (0.68 * flow + (0.35 + 0.65 * this.bubble) * eddy) * 2.4;

      const heat = Math.pow(m[2], 0.4);
      const white = 2 * random() - 1;
      this.rumble += this.roarCutoff * (white - this.rumble);
      this.ember *= this.emberDecay;
      if (random() < (6 + 22 * heat) * heat * dt) this.ember = 0.18 + 0.42 * random();
      const fire = heat * (this.rumble * 2.2 + this.ember * (white - this.previousWhite) * 3.0);
      this.previousWhite = white;

      const drift = Math.sin(t * 0.43);
      this.beePhase = (this.beePhase + tau * dt * (195 + 2 * drift)) % tau;
      this.wingPhase = (this.wingPhase + tau * dt * (293 + 3 * Math.sin(t * 0.67))) % tau;
      const buzz = Math.sin(this.beePhase) + (0.48 + 0.2 * m[5]) * Math.sin(this.wingPhase);
      this.hum += this.humCutoff * (buzz - this.hum);
      const beeLevel = Math.pow(m[4], 0.55);
      const meadow = this.hum * beeLevel * (0.14 + 0.24 * m[6]) * (1 + 0.24 * drift);

      const birds = m[8] > 0.001 ? this.birds.sample(m[8], m[10], dt, random) : 0;
      const frogs = m[9] > 0.001 ? this.frogs.sample(m[9], dt, random) : 0;
      const mix = wind + river + fire + meadow + birds + frogs;
      output[i] = Number.isFinite(mix) ? 0.55 * Math.tanh(mix) : 0;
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
