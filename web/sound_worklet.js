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

export class GardenSynth {
  target = new Float64Array(8);
  current = new Float64Array(8);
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
      const gust = 0.18 * Math.sin(t * 0.13) + 0.12 * Math.sin(t * 0.31);
      const center = (850 - 510 * m[0] + 70 * m[7]) * (1 + gust * 0.35);
      const rustle = this.wind.sample(this.pink(2 * random() - 1), Math.tan(Math.PI * dt * center), 0.72);
      const wind = m[1] * (0.8 + gust) * rustle;

      const water = m[3];
      this.bubble *= this.bubbleDecay;
      if (random() < 7 * water * dt) this.bubble = 0.3 + random() * 0.7;
      const flowHz = 520 + 45 * Math.sin(t * 0.71);
      const eddyHz = 1350 + 95 * Math.sin(t * 1.17) + 130 * this.bubble;
      const flow = this.currentFlow.sample(2 * random() - 1, Math.tan(Math.PI * dt * flowHz), 0.36);
      const eddy = this.eddies.sample(2 * random() - 1, Math.tan(Math.PI * dt * eddyHz), 0.22);
      const river = water * (0.68 * flow + (0.32 + 0.55 * this.bubble) * eddy);

      const heat = m[2];
      const white = 2 * random() - 1;
      this.rumble += this.roarCutoff * (white - this.rumble);
      this.ember *= this.emberDecay;
      if (random() < 4 * heat * dt) this.ember = 0.05 + 0.14 * random();
      const fire = heat * (this.rumble + this.ember * (white - this.previousWhite));
      this.previousWhite = white;

      const drift = Math.sin(t * 0.43);
      this.beePhase = (this.beePhase + tau * dt * (195 + 2 * drift)) % tau;
      this.wingPhase = (this.wingPhase + tau * dt * (293 + 3 * Math.sin(t * 0.67))) % tau;
      const buzz = Math.sin(this.beePhase) + (0.48 + 0.2 * m[5]) * Math.sin(this.wingPhase);
      this.hum += this.humCutoff * (buzz - this.hum);
      const meadow = this.hum * m[4] * (0.014 + 0.038 * m[6]) * (1 + 0.22 * drift);

      const mix = wind + river + fire + meadow;
      output[i] = Number.isFinite(mix) ? 0.18 * Math.tanh(mix) : 0;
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
