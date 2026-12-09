import { randomFrom } from '../engine/maze.mjs';

function synthesizeImpact(context) {
  const rate = context.sampleRate, length = Math.round(rate * 0.19);
  const buffer = context.createBuffer(1, length, rate), samples = buffer.getChannelData(0);
  const random = randomFrom(5187);
  let phase = 0, lowNoise = 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const noise = random() * 2 - 1;
    lowNoise += (noise - lowNoise) * 0.09;
    phase += 2 * Math.PI * (43 + 95 * Math.exp(-28 * t)) / rate;
    const crack = (noise - lowNoise) * 0.28 * Math.exp(-95 * t);
    const body = (Math.sin(phase) * 0.38 + lowNoise * 0.33) * Math.exp(-27 * t);
    const metal = (Math.sin(t * 2 * Math.PI * 740) + Math.sin(t * 2 * Math.PI * 1113)) * 0.025 * Math.exp(-46 * t);
    samples[i] = (crack + body + metal) * Math.min(1, i / 18);
  }
  return buffer;
}

export class ArenaAudio {
  enabled = false;

  async toggle() {
    if (!this.enabled) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return false;
      if (!this.context) {
        this.context = new Audio();
        this.impact = synthesizeImpact(this.context);
      }
      await this.context.resume();
    }
    this.enabled = !this.enabled;
    return this.enabled;
  }

  play(type) {
    const audio = this.context;
    if (!this.enabled || audio?.state !== 'running') return;
    if (type === 'hit') {
      const source = audio.createBufferSource();
      source.buffer = this.impact; source.connect(audio.destination); source.start();
      return;
    }
    const firing = type === 'fire', osc = audio.createOscillator(), gain = audio.createGain();
    const t = audio.currentTime;
    osc.type = firing ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(firing ? 190 : 800, t);
    osc.frequency.exponentialRampToValueAtTime(firing ? 49 : 208, t + 0.055);
    gain.gain.setValueAtTime(0.065, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(gain); gain.connect(audio.destination); osc.start(t); osc.stop(t + 0.055);
  }
}
