const preference = 'ricochet.sound';
const musicLevel = 0.28;

export class ArenaAudio {
  enabled = localStorage.getItem(preference) !== 'muted';
  playing = false;
  clips = new Map();
  voices = new Set();
  lastShot = [];
  lastBounce = -Infinity;

  async loadClip(type, url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('音频加载失败 ' + url);
    this.clips.set(type, await this.context.decodeAudioData(await response.arrayBuffer()));
  }

  unlock() {
    if (!this.enabled) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!this.context) {
      const ctx = this.context = new AudioContext();
      this.mix = ctx.createDynamicsCompressor();
      this.mix.threshold.value = -14;
      this.mix.ratio.value = 4;
      this.mix.attack.value = 0.003;
      this.mix.release.value = 0.17;
      this.master = ctx.createGain();
      this.mix.connect(this.master).connect(ctx.destination);
      this.music = new Audio();
      this.music.loop = true;
      this.music.preload = 'none';
      this.music.src = '/audio/determined-pursuit.mp3';
      this.bed = ctx.createGain();
      this.bed.gain.value = musicLevel;
      ctx.createMediaElementSource(this.music).connect(this.bed).connect(this.mix);
      void Promise.all([
        this.loadClip('fire', '/audio/cannon.wav'), this.loadClip('hit', '/audio/armor-hit.wav'),
        this.loadClip('metal', '/audio/metal.wav'),
      ]).catch(error => console.warn(error.message));
    }
    void this.context.resume().then(() => this.syncMusic()).catch(error => console.warn(error.message));
  }

  toggle() {
    this.enabled = !this.enabled;
    localStorage.setItem(preference, this.enabled ? 'on' : 'muted');
    if (this.enabled) this.unlock();
    if (this.master) this.master.gain.setTargetAtTime(this.enabled ? 1 : 0, this.context.currentTime, 0.012);
    this.syncMusic();
    return this.enabled;
  }

  setPlaying(playing) {
    if (this.playing === playing) return;
    this.playing = playing;
    this.syncMusic();
  }

  syncMusic() {
    if (!this.music) return;
    if (this.enabled && this.playing && !document.hidden && this.context.state === 'running') {
      if (this.music.paused) void this.music.play().catch(error => {
        if (error.name !== 'AbortError' && error.name !== 'NotAllowedError') console.warn(error.message);
      });
    } else this.music.pause();
  }

  sample(buffer, pan, volume, rate, delay = 0) {
    const ctx = this.context;
    if (this.voices.size >= 16) {
      const oldest = this.voices.values().next().value;
      oldest.stop(); this.voices.delete(oldest);
    }
    const source = ctx.createBufferSource(), gain = ctx.createGain(), position = ctx.createStereoPanner();
    source.buffer = buffer; source.playbackRate.value = rate;
    gain.gain.value = volume; position.pan.value = pan;
    source.connect(gain).connect(position).connect(this.mix);
    this.voices.add(source);
    source.onended = () => {
      this.voices.delete(source); source.disconnect(); gain.disconnect(); position.disconnect();
    };
    source.start(ctx.currentTime + delay);
  }

  play(event, mapWidth) {
    if (!this.enabled || !this.playing || document.hidden || this.context?.state !== 'running') return;
    const buffer = this.clips.get(event.type === 'upgrade' || event.type === 'bounce' ? 'metal' : event.type);
    if (!buffer) return;
    const now = this.context.currentTime, pan = Math.max(-0.72, Math.min(0.72, (2 * event.x / mapWidth - 1) * 0.72));
    if (event.type === 'fire') {
      if (now - (this.lastShot[event.owner] ?? -Infinity) < 0.085) return;
      this.lastShot[event.owner] = now;
      const triple = event.count === 3;
      this.sample(buffer, pan, triple ? 0.65 : 0.52, (triple ? 0.85 : 0.97) + event.owner * 0.014);
      if (triple) this.sample(buffer, pan * 0.8, 0.27, 1.12, 0.034);
    } else if (event.type === 'hit') {
      this.sample(buffer, pan, 0.94, 0.93);
      this.bed.gain.cancelScheduledValues(now);
      this.bed.gain.setTargetAtTime(musicLevel * 0.42, now, 0.015);
      this.bed.gain.setTargetAtTime(musicLevel, now + 0.27, 0.24);
    } else if (event.type === 'upgrade') {
      this.sample(buffer, pan, 0.82, 0.92);
      this.sample(buffer, pan, 0.68, 1.32, 0.13);
    } else if (event.type === 'bounce' && now - this.lastBounce >= 0.18) {
      this.lastBounce = now;
      this.sample(buffer, pan, 0.16, 1.45 + event.owner * 0.055);
    }
  }
}
