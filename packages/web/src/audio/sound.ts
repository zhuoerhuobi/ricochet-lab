import type { GameEvent } from '@ricochet/shared';
import { storage, onPreference } from '../lib/storage';

type Clip = 'fire' | 'hit' | 'bounce';
export class AudioMixer {
  private ctx?: AudioContext;
  private master?: GainNode;
  private music?: HTMLAudioElement;
  private clips = new Map<Clip, AudioBuffer>();
  private voices = new Set<AudioBufferSourceNode>();
  private shots = new Map<number, number>();
  private lastBounce = -Infinity;
  private active = 0;
  attach() {
    const sync = () => this.sync();
    const unlock = () => {
      void this.unlock();
    };
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('keydown', unlock, true);
    document.addEventListener('visibilitychange', sync);
    const off = onPreference(sync);
    return () => {
      off();
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
      document.removeEventListener('visibilitychange', sync);
      this.music?.pause();
    };
  }
  async unlock() {
    if (storage.preference('audioMuted')) return;
    if (!this.ctx) {
      const Constructor =
        window.AudioContext ??
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Constructor) return;
      const ctx = (this.ctx = new Constructor());
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.ratio.value = 4;
      this.master = ctx.createGain();
      this.master.connect(compressor).connect(ctx.destination);
      this.music = new Audio('/audio/determined-pursuit.mp3');
      this.music.loop = true;
      this.music.preload = 'none';
      const bed = ctx.createGain();
      bed.gain.value = 0.22;
      ctx.createMediaElementSource(this.music).connect(bed).connect(this.master);
      for (const [key, file] of [
        ['fire', 'cannon'],
        ['hit', 'armor-hit'],
        ['bounce', 'metal'],
      ] as const) {
        void fetch('/audio/' + file + '.wav')
          .then(r => r.arrayBuffer())
          .then(data => ctx.decodeAudioData(data))
          .then(buffer => this.clips.set(key, buffer))
          .catch(() => {
            /* A missing clip must not interrupt play. */
          });
      }
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    this.sync();
  }
  playing() {
    this.active++;
    this.sync();
    return () => {
      this.active--;
      this.sync();
    };
  }
  private sync() {
    if (!this.ctx || !this.master || !this.music) return;
    const audible = !storage.preference('audioMuted') && !document.hidden && this.active > 0;
    this.master.gain.setTargetAtTime(audible ? 1 : 0, this.ctx.currentTime, 0.012);
    if (audible && storage.preference('bgmEnabled') && this.ctx.state === 'running') {
      if (this.music.paused) void this.music.play().catch(() => {});
    } else if (!this.music.paused) this.music.pause();
  }
  private tone(hz: number, delay: number, level: number, duration: number) {
    const ctx = this.ctx!,
      oscillator = ctx.createOscillator(),
      gain = ctx.createGain(),
      start = ctx.currentTime + delay;
    oscillator.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain).connect(this.master!);
    oscillator.start(start);
    oscillator.stop(start + duration);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
  }
  play(event: GameEvent, width: number) {
    const ctx = this.ctx;
    if (
      !ctx ||
      ctx.state !== 'running' ||
      !this.active ||
      document.hidden ||
      storage.preference('audioMuted')
    )
      return;
    if (event.type === 'upgrade') {
      this.tone(523.25, 0, 0.1, 0.19);
      this.tone(783.99, 0.07, 0.085, 0.25);
      return;
    }
    if (event.type === 'zone_change') {
      this.tone(349.23, 0, 0.055, 0.28);
      return;
    }
    if (event.type !== 'fire' && event.type !== 'hit' && event.type !== 'bounce') return;
    const buffer = this.clips.get(event.type),
      now = ctx.currentTime;
    if (!buffer) return;
    if (event.type === 'bounce') {
      if (now - this.lastBounce < 0.125) return;
      this.lastBounce = now;
    }
    if (event.type === 'fire') {
      if (now - (this.shots.get(event.owner) ?? -Infinity) < 0.085) return;
      this.shots.set(event.owner, now);
    }
    if (this.voices.size >= 18) {
      const oldest = this.voices.values().next().value!;
      oldest.stop();
      this.voices.delete(oldest);
    }
    const source = ctx.createBufferSource(),
      gain = ctx.createGain(),
      pan = ctx.createStereoPanner();
    source.buffer = buffer;
    source.playbackRate.value = (event.type === 'bounce' ? 1.4 : 1) * (0.94 + Math.random() * 0.12);
    pan.pan.value = Math.max(-0.72, Math.min(0.72, ((2 * event.x) / width - 1) * 0.72));
    gain.gain.value = event.type === 'hit' ? 0.8 : event.type === 'fire' ? 0.46 : 0.075;
    source.connect(gain).connect(pan).connect(this.master!);
    this.voices.add(source);
    source.onended = () => {
      this.voices.delete(source);
      source.disconnect();
      gain.disconnect();
      pan.disconnect();
    };
    source.start();
  }
}
export const audio = new AudioMixer();
