/** Synthesised sound: twin-engine drone, wind and water. No audio files. */
export class GameAudio {
  muted = false;
  private ctx?: AudioContext;
  private master?: GainNode;
  private engine?: { a: OscillatorNode; b: OscillatorNode; gain: GainNode };
  private wind?: GainNode;
  private water?: GainNode;
  /** Depth of the rotor "chop" that pulses the engine and wind sound. Zero for the aeroplane. */
  private chop?: GainNode;

  /** Must be called from a click or key press; browsers block sound before that. */
  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.6;
    this.master.connect(ctx.destination);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 520;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const a = ctx.createOscillator();
    a.type = 'sawtooth';
    const b = ctx.createOscillator();
    b.type = 'sawtooth';
    a.connect(lowpass);
    b.connect(lowpass);
    lowpass.connect(gain).connect(this.master);
    a.start();
    b.start();
    this.engine = { a, b, gain };

    // Rotor blades passing overhead: a slow pulse on the engine note.
    const blades = ctx.createOscillator();
    blades.type = 'sine';
    blades.frequency.value = 17;
    this.chop = ctx.createGain();
    this.chop.gain.value = 0;
    blades.connect(this.chop).connect(gain.gain);
    blades.start();

    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    noise.start();

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 500;
    windFilter.Q.value = 0.5;
    this.wind = ctx.createGain();
    this.wind.gain.value = 0;
    noise.connect(windFilter).connect(this.wind).connect(this.master);

    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'highpass';
    waterFilter.frequency.value = 1800;
    this.water = ctx.createGain();
    this.water.gain.value = 0;
    noise.connect(waterFilter).connect(this.water).connect(this.master);
  }

  update(throttle: number, speed: number, onWater: boolean, dropping: boolean, running: boolean, heli = false): void {
    if (!this.ctx || !this.engine || !this.wind || !this.water || !this.chop) return;
    const t = this.ctx.currentTime;
    const f = heli ? 44 + throttle * 14 : 62 + throttle * 42;
    this.chop.gain.setTargetAtTime(running && heli ? 0.06 : 0, t, 0.1);
    this.engine.a.frequency.setTargetAtTime(f, t, 0.15);
    this.engine.b.frequency.setTargetAtTime(f * 1.012 + 0.6, t, 0.15);
    this.engine.gain.gain.setTargetAtTime(running ? 0.07 + throttle * 0.05 : 0, t, 0.1);
    this.wind.gain.setTargetAtTime(running ? Math.min(0.06, speed * 0.0006) : 0, t, 0.2);
    this.water.gain.setTargetAtTime(running ? (onWater ? 0.11 : dropping ? 0.07 : 0) : 0, t, 0.08);
  }

  toggleMute(): void {
    this.muted = !this.muted;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.6, this.ctx.currentTime, 0.05);
  }
}
