import type { CatAudioEngine, SoundKind } from './types.js';
import { clamp } from './math.js';

interface PurrHandle {
  stop: (fadeSec?: number) => void;
}

type AudioContextCtor = new () => AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/**
 * Zero-asset Web Audio API procedural cat sound synthesizer.
 * Safe to construct and invoke in non-browser / SSR environments.
 */
export function createCatAudio(): CatAudioEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let activePurr: PurrHandle | null = null;

  let enabled = true;
  let volume = 0.65;
  let disposed = false;
  let unlocked = false;

  function createContext(): AudioContext | null {
    if (disposed) return null;
    if (!ctx) {
      const Ctor = resolveAudioContextCtor();
      if (!Ctor) return null;
      try {
        ctx = new Ctor();
        masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(enabled ? volume : 0, ctx.currentTime);

        compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-12, ctx.currentTime);
        compressor.knee.setValueAtTime(18, ctx.currentTime);
        compressor.ratio.setValueAtTime(6, ctx.currentTime);
        compressor.attack.setValueAtTime(0.004, ctx.currentTime);
        compressor.release.setValueAtTime(0.12, ctx.currentTime);

        masterGain.connect(compressor);
        compressor.connect(ctx.destination);
      } catch {
        ctx = null;
        masterGain = null;
        compressor = null;
        return null;
      }
    }

    return ctx;
  }

  function getRunningContext(): AudioContext | null {
    if (disposed || !enabled) return null;
    if (!ctx) {
      if (!unlocked) return null;
      createContext();
    }
    if (!ctx || !masterGain || ctx.state !== 'running') {
      return null;
    }
    return ctx;
  }

  function getNoiseBuffer(audioCtx: AudioContext): AudioBuffer {
    if (noiseBuffer && noiseBuffer.sampleRate === audioCtx.sampleRate) {
      return noiseBuffer;
    }
    const length = Math.max(1, Math.floor(audioCtx.sampleRate * 1.0));
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBuffer = buffer;
    return buffer;
  }

  function updateMasterGain(): void {
    if (!ctx || !masterGain) return;
    const target = enabled ? volume : 0;
    try {
      masterGain.gain.setTargetAtTime(target, ctx.currentTime, 0.02);
    } catch {
      masterGain.gain.value = target;
    }
  }

  function unlock(): void {
    if (disposed) return;
    unlocked = true;
    if (!enabled) return;
    const audioCtx = createContext();
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  function setEnabled(nextEnabled: boolean): void {
    enabled = Boolean(nextEnabled);
    if (!enabled) {
      stopPurr();
    }
    updateMasterGain();
  }

  function isEnabled(): boolean {
    return enabled;
  }

  function setVolume(nextVolume: number): void {
    volume = clamp(Number.isFinite(nextVolume) ? nextVolume : volume, 0, 1);
    updateMasterGain();
  }

  function getVolume(): number {
    return volume;
  }

  function stopPurr(): void {
    if (activePurr) {
      const handle = activePurr;
      activePurr = null;
      handle.stop(0.16);
    }
  }

  /**
   * Bright, sweet, expressive feline meow with playful inflection variants & cute chirp onset.
   */
  function playFelineMeow(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const now = audioCtx.currentTime;
    const variant = Math.floor(Math.random() * 3); // 0: sweet classic, 1: chirpy "mew?!", 2: bouncy "me-eow!"
    const duration =
      variant === 1
        ? randRange(0.28, 0.36) + loud * 0.06
        : randRange(0.35, 0.46) + loud * 0.09;
    const baseFreq = randRange(590, 740) + loud * 85;

    // Dual vocal oscillators: bright sawtooth + sweet slightly detuned triangle octave
    const osc1 = audioCtx.createOscillator();
    osc1.type = 'sawtooth';
    const osc2 = audioCtx.createOscillator();
    osc2.type = 'triangle';

    const osc1Gain = audioCtx.createGain();
    osc1Gain.gain.setValueAtTime(0.58, now);
    const osc2Gain = audioCtx.createGain();
    osc2Gain.gain.setValueAtTime(0.34, now);

    // Lively cute vocal vibrato
    const vibrato = audioCtx.createOscillator();
    vibrato.type = 'sine';
    vibrato.frequency.setValueAtTime(randRange(5.8, 7.2), now);
    const vibratoDepth = audioCtx.createGain();
    vibratoDepth.gain.setValueAtTime(baseFreq * 0.024, now);
    vibrato.connect(vibratoDepth);
    vibratoDepth.connect(osc1.frequency);
    vibratoDepth.connect(osc2.frequency);

    // Playful feline pitch contour variants
    const schedulePitch = (param: AudioParam, mult: number) => {
      if (variant === 1) {
        // Chirpy inquisitive "mew?!" rising hook
        param.setValueAtTime(baseFreq * 0.88 * mult, now);
        param.exponentialRampToValueAtTime(baseFreq * 1.38 * mult, now + duration * 0.32);
        param.exponentialRampToValueAtTime(baseFreq * 1.24 * mult, now + duration * 0.62);
        param.exponentialRampToValueAtTime(baseFreq * 1.46 * mult, now + duration);
      } else if (variant === 2) {
        // Playful bouncy double-lift "me-eow!"
        param.setValueAtTime(baseFreq * 0.84 * mult, now);
        param.exponentialRampToValueAtTime(baseFreq * 1.32 * mult, now + duration * 0.22);
        param.exponentialRampToValueAtTime(baseFreq * 1.08 * mult, now + duration * 0.44);
        param.exponentialRampToValueAtTime(baseFreq * 1.26 * mult, now + duration * 0.64);
        param.exponentialRampToValueAtTime(baseFreq * 0.82 * mult, now + duration);
      } else {
        // Classic sweet bright "mrr-ee-ow!"
        param.setValueAtTime(baseFreq * 0.82 * mult, now);
        param.exponentialRampToValueAtTime(baseFreq * 1.36 * mult, now + duration * 0.24);
        param.exponentialRampToValueAtTime(baseFreq * 1.2 * mult, now + duration * 0.58);
        param.exponentialRampToValueAtTime(baseFreq * 0.78 * mult, now + duration);
      }
    };
    schedulePitch(osc1.frequency, 1);
    schedulePitch(osc2.frequency, 2.003);

    // Cute tiny feline onset chirp ("prr/mrr" spark)
    const chirp = audioCtx.createOscillator();
    chirp.type = 'sine';
    chirp.frequency.setValueAtTime(baseFreq * 0.72, now);
    chirp.frequency.exponentialRampToValueAtTime(baseFreq * 1.42, now + 0.055);
    const chirpGain = audioCtx.createGain();
    chirpGain.gain.setValueAtTime(0.0001, now);
    chirpGain.gain.linearRampToValueAtTime(0.16 * (0.5 + 0.5 * loud), now + 0.012);
    chirpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
    chirp.connect(chirpGain);
    chirpGain.connect(masterGain);

    const sourceSum = audioCtx.createGain();
    osc1.connect(osc1Gain);
    osc2.connect(osc2Gain);
    osc1Gain.connect(sourceSum);
    osc2Gain.connect(sourceSum);

    // Brighter sweet feline vocal formants (vowel sweep "ee -> aa -> oo")
    const formant1 = audioCtx.createBiquadFilter();
    formant1.type = 'bandpass';
    formant1.Q.setValueAtTime(4.0, now);
    formant1.frequency.setValueAtTime(880, now);
    formant1.frequency.exponentialRampToValueAtTime(1580, now + duration * 0.32);
    formant1.frequency.exponentialRampToValueAtTime(720, now + duration);

    const formant2 = audioCtx.createBiquadFilter();
    formant2.type = 'bandpass';
    formant2.Q.setValueAtTime(5.4, now);
    formant2.frequency.setValueAtTime(2350, now);
    formant2.frequency.exponentialRampToValueAtTime(3050, now + duration * 0.28);
    formant2.frequency.exponentialRampToValueAtTime(1680, now + duration);

    const f1Gain = audioCtx.createGain();
    f1Gain.gain.setValueAtTime(0.86, now);
    const f2Gain = audioCtx.createGain();
    f2Gain.gain.setValueAtTime(0.52, now);

    const warmthLP = audioCtx.createBiquadFilter();
    warmthLP.type = 'lowpass';
    warmthLP.frequency.setValueAtTime(4100, now);

    const ampEnv = audioCtx.createGain();
    const peakAmp = 0.26 * (0.48 + 0.52 * loud);
    ampEnv.gain.setValueAtTime(0.0001, now);
    ampEnv.gain.linearRampToValueAtTime(peakAmp, now + 0.026);
    ampEnv.gain.setValueAtTime(peakAmp * 0.92, now + duration * 0.56);
    ampEnv.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    sourceSum.connect(formant1);
    sourceSum.connect(formant2);
    formant1.connect(f1Gain);
    formant2.connect(f2Gain);
    f1Gain.connect(warmthLP);
    f2Gain.connect(warmthLP);
    warmthLP.connect(ampEnv);
    ampEnv.connect(masterGain);

    const stopAt = now + duration + 0.04;
    osc1.start(now);
    osc2.start(now);
    vibrato.start(now);
    chirp.start(now);
    osc1.stop(stopAt);
    osc2.stop(stopAt);
    vibrato.stop(stopAt);
    chirp.stop(now + 0.075);
  }

  /**
   * Spooky-cute descending sine+triangle "booo~" with gentle ghostly vibrato.
   */
  function playGhostBoo(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const now = audioCtx.currentTime;
    const duration = randRange(0.46, 0.58) + loud * 0.08;
    const startFreq = randRange(540, 630);

    const osc1 = audioCtx.createOscillator();
    osc1.type = 'sine';
    const osc2 = audioCtx.createOscillator();
    osc2.type = 'triangle';

    osc1.frequency.setValueAtTime(startFreq * 0.92, now);
    osc1.frequency.exponentialRampToValueAtTime(startFreq * 1.12, now + duration * 0.22);
    osc1.frequency.exponentialRampToValueAtTime(startFreq * 0.52, now + duration);

    osc2.frequency.setValueAtTime(startFreq * 1.84, now);
    osc2.frequency.exponentialRampToValueAtTime(startFreq * 2.24, now + duration * 0.22);
    osc2.frequency.exponentialRampToValueAtTime(startFreq * 1.04, now + duration);

    const vib = audioCtx.createOscillator();
    vib.type = 'sine';
    vib.frequency.setValueAtTime(randRange(5.6, 6.8), now);
    const vibDepth = audioCtx.createGain();
    vibDepth.gain.setValueAtTime(22, now);
    vib.connect(vibDepth);
    vibDepth.connect(osc1.frequency);
    vibDepth.connect(osc2.frequency);

    const g1 = audioCtx.createGain();
    g1.gain.setValueAtTime(0.7, now);
    const g2 = audioCtx.createGain();
    g2.gain.setValueAtTime(0.22, now);

    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1600, now);

    const env = audioCtx.createGain();
    const peak = 0.22 * (0.5 + 0.5 * loud);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.065);
    env.gain.setValueAtTime(peak * 0.85, now + duration * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc1.connect(g1);
    osc2.connect(g2);
    g1.connect(lp);
    g2.connect(lp);
    lp.connect(env);
    env.connect(masterGain);

    const stopAt = now + duration + 0.04;
    osc1.start(now);
    osc2.start(now);
    vib.start(now);
    osc1.stop(stopAt);
    osc2.stop(stopAt);
    vib.stop(stopAt);
  }

  /**
   * Snappy bright double-tap "bork! / arf!" (short pitched noise + triangle bark burst).
   */
  function playBark(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const triggerYip = (offsetSec: number, pitchMul: number, ampMul: number) => {
      const start = audioCtx.currentTime + offsetSec;
      const dur = 0.12;
      const f0 = randRange(360, 440) * pitchMul;

      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f0 * 0.78, start);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.18, start + 0.025);
      osc.frequency.exponentialRampToValueAtTime(f0 * 0.44, start + dur);

      const saw = audioCtx.createOscillator();
      saw.type = 'sawtooth';
      saw.frequency.setValueAtTime(f0 * 0.78, start);
      saw.frequency.exponentialRampToValueAtTime(f0 * 0.44, start + dur);
      const sawGain = audioCtx.createGain();
      sawGain.gain.setValueAtTime(0.32, start);

      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(2.6, start);
      bp.frequency.setValueAtTime(980 * pitchMul, start);
      bp.frequency.exponentialRampToValueAtTime(520 * pitchMul, start + dur);

      const env = audioCtx.createGain();
      const peak = 0.28 * (0.5 + 0.5 * loud) * ampMul;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(peak, start + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(bp);
      saw.connect(sawGain);
      sawGain.connect(bp);
      bp.connect(env);
      env.connect(masterGain!);

      // Pitched breathy bark burst noise
      const noise = audioCtx.createBufferSource();
      noise.buffer = getNoiseBuffer(audioCtx);
      const nbp = audioCtx.createBiquadFilter();
      nbp.type = 'bandpass';
      nbp.frequency.setValueAtTime(1180 * pitchMul, start);
      nbp.Q.setValueAtTime(2.8, start);
      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.0001, start);
      nGain.gain.linearRampToValueAtTime(0.14 * ampMul * (0.5 + 0.5 * loud), start + 0.008);
      nGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.085);

      noise.connect(nbp);
      nbp.connect(nGain);
      nGain.connect(masterGain!);

      osc.start(start);
      saw.start(start);
      noise.start(start);
      osc.stop(start + dur + 0.03);
      saw.stop(start + dur + 0.03);
      noise.stop(start + 0.1);
    };

    triggerYip(0, 1.0, 1.0);
    triggerYip(0.135, 1.12, 0.82);
  }

  /**
   * Unmistakable nasal sawtooth + formant bandpass "quack!"
   */
  function playQuack(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const now = audioCtx.currentTime;
    const dur = randRange(0.18, 0.23);
    const baseFreq = randRange(235, 275);

    const osc = audioCtx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(baseFreq * 1.12, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.94, now + dur * 0.55);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.78, now + dur);

    // Dual nasal duck formants ("waa-ack!")
    const f1 = audioCtx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.Q.setValueAtTime(6.2, now);
    f1.frequency.setValueAtTime(760, now);
    f1.frequency.exponentialRampToValueAtTime(1480, now + dur * 0.28);
    f1.frequency.exponentialRampToValueAtTime(840, now + dur);

    const f2 = audioCtx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.Q.setValueAtTime(7.0, now);
    f2.frequency.setValueAtTime(1950, now);
    f2.frequency.exponentialRampToValueAtTime(2650, now + dur * 0.28);
    f2.frequency.exponentialRampToValueAtTime(1650, now + dur);

    const g1 = audioCtx.createGain();
    g1.gain.setValueAtTime(0.95, now);
    const g2 = audioCtx.createGain();
    g2.gain.setValueAtTime(0.65, now);

    const env = audioCtx.createGain();
    const peak = 0.3 * (0.5 + 0.5 * loud);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.014);
    env.gain.setValueAtTime(peak * 0.85, now + dur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(f1);
    osc.connect(f2);
    f1.connect(g1);
    f2.connect(g2);
    g1.connect(env);
    g2.connect(env);
    env.connect(masterGain);

    osc.start(now);
    osc.stop(now + dur + 0.03);
  }

  /**
   * Adorable high-pitched chirpy "squeak-eep!"
   */
  function playSqueak(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const triggerChirp = (offsetSec: number, baseHz: number, dur: number, ampMul: number) => {
      const start = audioCtx.currentTime + offsetSec;
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseHz, start);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 1.56, start + dur * 0.45);
      osc.frequency.exponentialRampToValueAtTime(baseHz * 1.18, start + dur);

      const overtone = audioCtx.createOscillator();
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(baseHz * 2.0, start);
      overtone.frequency.exponentialRampToValueAtTime(baseHz * 3.12, start + dur * 0.45);
      overtone.frequency.exponentialRampToValueAtTime(baseHz * 2.36, start + dur);
      const ovGain = audioCtx.createGain();
      ovGain.gain.setValueAtTime(0.22, start);

      const env = audioCtx.createGain();
      const peak = 0.2 * (0.5 + 0.5 * loud) * ampMul;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(peak, start + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(env);
      overtone.connect(ovGain);
      ovGain.connect(env);
      env.connect(masterGain!);

      osc.start(start);
      overtone.start(start);
      osc.stop(start + dur + 0.02);
      overtone.stop(start + dur + 0.02);
    };

    const f0 = randRange(1320, 1520);
    triggerChirp(0, f0, 0.12, 1.0);
    triggerChirp(0.11, f0 * 1.14, 0.1, 0.78);
  }

  /**
   * Warm low cozy capybara/panda "hup / mmmph" soft purr-grunt.
   */
  function playGrunt(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const now = audioCtx.currentTime;
    const dur = randRange(0.22, 0.28);
    const baseFreq = randRange(135, 165);

    const osc1 = audioCtx.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(baseFreq * 1.18, now);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq * 0.76, now + dur);

    const osc2 = audioCtx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(baseFreq * 0.59, now);
    osc2.frequency.exponentialRampToValueAtTime(baseFreq * 0.42, now + dur);
    const g2 = audioCtx.createGain();
    g2.gain.setValueAtTime(0.65, now);

    // Subtle cozy vocal purr-texture LFO
    const lfo = audioCtx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(22, now);
    const lfoDepth = audioCtx.createGain();
    lfoDepth.gain.setValueAtTime(10, now);
    lfo.connect(lfoDepth);
    lfoDepth.connect(osc1.frequency);

    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(440, now);

    const env = audioCtx.createGain();
    const peak = 0.26 * (0.5 + 0.5 * loud);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.024);
    env.gain.setValueAtTime(peak * 0.82, now + dur * 0.48);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc1.connect(lp);
    osc2.connect(g2);
    g2.connect(lp);
    lp.connect(env);
    env.connect(masterGain);

    const stopAt = now + dur + 0.03;
    osc1.start(now);
    osc2.start(now);
    lfo.start(now);
    osc1.stop(stopAt);
    osc2.stop(stopAt);
    lfo.stop(stopAt);
  }

  /**
   * Playful bouncy rising pitch-sweep "boing!" for bunny hops.
   */
  function playBoing(audioCtx: AudioContext, loud: number): void {
    if (!masterGain) return;
    const now = audioCtx.currentTime;
    const dur = randRange(0.3, 0.36);

    const osc = audioCtx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(185, now);
    osc.frequency.exponentialRampToValueAtTime(590, now + dur * 0.42);
    osc.frequency.exponentialRampToValueAtTime(420, now + dur);

    const tri = audioCtx.createOscillator();
    tri.type = 'triangle';
    tri.frequency.setValueAtTime(185, now);
    tri.frequency.exponentialRampToValueAtTime(590, now + dur * 0.42);
    tri.frequency.exponentialRampToValueAtTime(420, now + dur);
    const triGain = audioCtx.createGain();
    triGain.gain.setValueAtTime(0.35, now);

    const springLfo = audioCtx.createOscillator();
    springLfo.type = 'sine';
    springLfo.frequency.setValueAtTime(16.5, now);
    const springDepth = audioCtx.createGain();
    springDepth.gain.setValueAtTime(46, now);
    springDepth.gain.exponentialRampToValueAtTime(8, now + dur);
    springLfo.connect(springDepth);
    springDepth.connect(osc.frequency);
    springDepth.connect(tri.frequency);

    const env = audioCtx.createGain();
    const peak = 0.24 * (0.5 + 0.5 * loud);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.015);
    env.gain.setValueAtTime(peak * 0.85, now + dur * 0.45);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(env);
    tri.connect(triGain);
    triGain.connect(env);
    env.connect(masterGain);

    const stopAt = now + dur + 0.03;
    osc.start(now);
    tri.start(now);
    springLfo.start(now);
    osc.stop(stopAt);
    tri.stop(stopAt);
    springLfo.stop(stopAt);
  }

  /**
   * Play a species-specific synthesized cry sound.
   */
  function playCry(soundKind: SoundKind, loudness = 0.75): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    const loud = clamp(loudness, 0.1, 1);
    switch (soundKind) {
      case 'ghost':
        playGhostBoo(audioCtx, loud);
        break;
      case 'bark':
        playBark(audioCtx, loud);
        break;
      case 'quack':
        playQuack(audioCtx, loud);
        break;
      case 'squeak':
        playSqueak(audioCtx, loud);
        break;
      case 'grunt':
        playGrunt(audioCtx, loud);
        break;
      case 'boing':
        playBoing(audioCtx, loud);
        break;
      case 'meow':
      default:
        playFelineMeow(audioCtx, loud);
        break;
    }
  }

  /**
   * Play meow (or optional species soundKind by delegating to playCry).
   */
  function playMeow(loudness = 0.75, soundKind: SoundKind = 'meow'): void {
    playCry(soundKind, loudness);
  }

  /**
   * Crisp playful cartoon "bop/pop" + soft paw tap (double bop when `both` is true).
   */
  function playSwat(both = false): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    const triggerTap = (offsetSec: number, pitchScale: number, gainScale: number) => {
      const start = audioCtx.currentTime + offsetSec;

      // Crisp cartoon bubble "pop/bop" pitch-drop
      const popOsc = audioCtx.createOscillator();
      popOsc.type = 'sine';
      const popStart = randRange(340, 420) * pitchScale;
      popOsc.frequency.setValueAtTime(popStart, start);
      popOsc.frequency.exponentialRampToValueAtTime(108 * pitchScale, start + 0.055);

      const popGain = audioCtx.createGain();
      popGain.gain.setValueAtTime(0.0001, start);
      popGain.gain.linearRampToValueAtTime(0.2 * gainScale, start + 0.003);
      popGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.062);

      popOsc.connect(popGain);
      popGain.connect(masterGain!);
      popOsc.start(start);
      popOsc.stop(start + 0.07);

      // Soft padded paw-tap thump underneath
      const thumpOsc = audioCtx.createOscillator();
      thumpOsc.type = 'triangle';
      const startFreq = randRange(175, 205) * pitchScale;
      thumpOsc.frequency.setValueAtTime(startFreq, start);
      thumpOsc.frequency.exponentialRampToValueAtTime(64 * pitchScale, start + 0.065);

      const thumpGain = audioCtx.createGain();
      thumpGain.gain.setValueAtTime(0.0001, start);
      thumpGain.gain.linearRampToValueAtTime(0.16 * gainScale, start + 0.004);
      thumpGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.075);

      thumpOsc.connect(thumpGain);
      thumpGain.connect(masterGain!);
      thumpOsc.start(start);
      thumpOsc.stop(start + 0.085);

      // Soft furry swipe brush noise
      const noise = audioCtx.createBufferSource();
      noise.buffer = getNoiseBuffer(audioCtx);
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(randRange(960, 1240) * pitchScale, start);
      bp.Q.setValueAtTime(2.0, start);

      const noiseGain = audioCtx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, start);
      noiseGain.gain.linearRampToValueAtTime(0.07 * gainScale, start + 0.006);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.048);

      noise.connect(bp);
      bp.connect(noiseGain);
      noiseGain.connect(masterGain!);
      noise.start(start);
      noise.stop(start + 0.055);
    };

    triggerTap(0, 1, 1);
    if (both) {
      triggerTap(0.036, 1.14, 0.94);
    }
  }

  /**
   * Warm 26Hz amplitude-modulated feline purr rumble.
   */
  function playPurr(durationSec = 2.4): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    stopPurr();

    const dur = clamp(durationSec, 0.3, 12);
    const now = audioCtx.currentTime;

    // Warm low harmonic carriers
    const carrier1 = audioCtx.createOscillator();
    carrier1.type = 'sine';
    carrier1.frequency.setValueAtTime(randRange(50, 54), now);

    const carrier2 = audioCtx.createOscillator();
    carrier2.type = 'triangle';
    carrier2.frequency.setValueAtTime(randRange(75, 81), now);

    const c2Gain = audioCtx.createGain();
    c2Gain.gain.setValueAtTime(0.35, now);

    // Subtle breath texture
    const breathNoise = audioCtx.createBufferSource();
    breathNoise.buffer = getNoiseBuffer(audioCtx);
    breathNoise.loop = true;
    const breathBP = audioCtx.createBiquadFilter();
    breathBP.type = 'bandpass';
    breathBP.frequency.setValueAtTime(165, now);
    breathBP.Q.setValueAtTime(1.4, now);
    const breathGain = audioCtx.createGain();
    breathGain.gain.setValueAtTime(0.08, now);

    const toneFilter = audioCtx.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.setValueAtTime(220, now);

    // 26 Hz feline purr motor amplitude modulation
    const modGain = audioCtx.createGain();
    modGain.gain.setValueAtTime(0.62, now);

    const lfo26 = audioCtx.createOscillator();
    lfo26.type = 'sine';
    lfo26.frequency.setValueAtTime(randRange(25.2, 26.8), now);
    const lfo26Depth = audioCtx.createGain();
    lfo26Depth.gain.setValueAtTime(0.38, now);
    lfo26.connect(lfo26Depth);
    lfo26Depth.connect(modGain.gain);

    // Slow breathing swell (~0.45 Hz)
    const envGain = audioCtx.createGain();
    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(0.24, now + Math.min(0.28, dur * 0.25));
    const fadeStart = now + Math.max(0.15, dur - 0.35);
    envGain.gain.setValueAtTime(0.22, fadeStart);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    carrier1.connect(toneFilter);
    carrier2.connect(c2Gain);
    c2Gain.connect(toneFilter);
    breathNoise.connect(breathBP);
    breathBP.connect(breathGain);
    breathGain.connect(toneFilter);

    toneFilter.connect(modGain);
    modGain.connect(envGain);
    envGain.connect(masterGain);

    carrier1.start(now);
    carrier2.start(now);
    breathNoise.start(now);
    lfo26.start(now);

    let stopped = false;
    const stopAllAt = (stopTime: number) => {
      try {
        carrier1.stop(stopTime);
        carrier2.stop(stopTime);
        breathNoise.stop(stopTime);
        lfo26.stop(stopTime);
      } catch {
        // Ignore already-stopped nodes
      }
    };

    const autoStopTime = now + dur + 0.04;
    stopAllAt(autoStopTime);

    const handle: PurrHandle = {
      stop(fadeSec = 0.16) {
        if (stopped) return;
        stopped = true;
        if (activePurr === handle) {
          activePurr = null;
        }
        const t = audioCtx.currentTime;
        try {
          envGain.gain.cancelScheduledValues(t);
          envGain.gain.setValueAtTime(Math.max(0.0001, envGain.gain.value), t);
          envGain.gain.exponentialRampToValueAtTime(0.0001, t + fadeSec);
        } catch {
          // Safe fallback
        }
        stopAllAt(t + fadeSec + 0.03);
      },
    };

    activePurr = handle;
  }

  /**
   * Hilarious cartoon springy boing-wobble & sparkling star-twinkle chimes.
   */
  function playDizzy(): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    const now = audioCtx.currentTime;

    // Springy cartoon "boing-oing-oing" pitch bounce
    const boing = audioCtx.createOscillator();
    boing.type = 'triangle';
    boing.frequency.setValueAtTime(210, now);
    boing.frequency.exponentialRampToValueAtTime(520, now + 0.09);
    boing.frequency.exponentialRampToValueAtTime(260, now + 0.22);
    boing.frequency.exponentialRampToValueAtTime(165, now + 0.42);

    const boingSub = audioCtx.createOscillator();
    boingSub.type = 'sine';
    boingSub.frequency.setValueAtTime(140, now);
    boingSub.frequency.exponentialRampToValueAtTime(340, now + 0.09);
    boingSub.frequency.exponentialRampToValueAtTime(125, now + 0.42);

    const wobLfo = audioCtx.createOscillator();
    wobLfo.type = 'sine';
    wobLfo.frequency.setValueAtTime(18.5, now);
    const wobDepth = audioCtx.createGain();
    wobDepth.gain.setValueAtTime(54, now);
    wobDepth.gain.exponentialRampToValueAtTime(10, now + 0.42);
    wobLfo.connect(wobDepth);
    wobDepth.connect(boing.frequency);
    wobDepth.connect(boingSub.frequency);

    const boingLP = audioCtx.createBiquadFilter();
    boingLP.type = 'lowpass';
    boingLP.frequency.setValueAtTime(1800, now);

    const boingGain = audioCtx.createGain();
    boingGain.gain.setValueAtTime(0.0001, now);
    boingGain.gain.linearRampToValueAtTime(0.18, now + 0.014);
    boingGain.gain.setValueAtTime(0.15, now + 0.16);
    boingGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.44);

    boing.connect(boingLP);
    boingSub.connect(boingLP);
    boingLP.connect(boingGain);
    boingGain.connect(masterGain);

    boing.start(now);
    boingSub.start(now);
    wobLfo.start(now);
    boing.stop(now + 0.46);
    boingSub.stop(now + 0.46);
    wobLfo.stop(now + 0.46);

    // Sparkling cartoon star-twinkle chimes
    const chimes = [1174.7, 1480.0, 1760.0, 2349.3, 2637.0];
    chimes.forEach((freq, idx) => {
      const start = now + 0.12 + idx * 0.075;
      const bell = audioCtx.createOscillator();
      bell.type = 'sine';
      bell.frequency.setValueAtTime(freq * randRange(0.985, 1.015), start);
      bell.frequency.exponentialRampToValueAtTime(freq * 1.03, start + 0.18);

      const bellGain = audioCtx.createGain();
      bellGain.gain.setValueAtTime(0.0001, start);
      bellGain.gain.linearRampToValueAtTime(0.085, start + 0.008);
      bellGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);

      bell.connect(bellGain);
      bellGain.connect(masterGain!);
      bell.start(start);
      bell.stop(start + 0.33);
    });
  }

  /**
   * Subtle cozy paw-pad micro-step.
   */
  function playStep(intensity = 0.5): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    const amt = clamp(intensity, 0.1, 1);
    const now = audioCtx.currentTime;

    const osc = audioCtx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(randRange(110, 135), now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.036);

    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.055 * amt, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);

    osc.connect(g);
    g.connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  /**
   * Soft airy tumble whoosh for somersault rolling.
   */
  function playRoll(speed = 1): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    const spd = clamp(speed, 0.3, 2.5);
    const now = audioCtx.currentTime;
    const dur = 0.18 / Math.sqrt(spd);

    const noise = audioCtx.createBufferSource();
    noise.buffer = getNoiseBuffer(audioCtx);

    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(2.2, now);
    bp.frequency.setValueAtTime(240, now);
    bp.frequency.exponentialRampToValueAtTime(480 * Math.min(1.4, spd), now + dur * 0.5);
    bp.frequency.exponentialRampToValueAtTime(210, now + dur);

    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.075, now + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    noise.connect(bp);
    bp.connect(g);
    g.connect(masterGain);
    noise.start(now);
    noise.stop(now + dur + 0.03);
  }

  /**
   * Extra adorable affectionate feline "mrrp!" wake-up trill.
   */
  function playWake(): void {
    const audioCtx = getRunningContext();
    if (!audioCtx || !masterGain) return;

    const now = audioCtx.currentTime;
    const dur = 0.24;
    const f0 = randRange(415, 480);

    const osc = audioCtx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.48, now + dur * 0.52);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.92, now + dur * 0.92);

    // Sweet upper harmonic sparkle for cute "mrrp!" overtone
    const harm = audioCtx.createOscillator();
    harm.type = 'sine';
    harm.frequency.setValueAtTime(f0 * 2.0, now);
    harm.frequency.exponentialRampToValueAtTime(f0 * 2.96, now + dur * 0.52);
    harm.frequency.exponentialRampToValueAtTime(f0 * 3.84, now + dur * 0.92);
    const harmGain = audioCtx.createGain();
    harmGain.gain.setValueAtTime(0.28, now);

    // Classic bubbly feline wake-up trill modulation (~27 Hz)
    const trill = audioCtx.createOscillator();
    trill.type = 'sine';
    trill.frequency.setValueAtTime(27, now);
    const trillDepth = audioCtx.createGain();
    trillDepth.gain.setValueAtTime(24, now);
    trill.connect(trillDepth);
    trillDepth.connect(osc.frequency);
    trillDepth.connect(harm.frequency);

    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2400, now);

    const g = audioCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.025);
    g.gain.setValueAtTime(0.13, now + dur * 0.65);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(lp);
    harm.connect(harmGain);
    harmGain.connect(lp);
    lp.connect(g);
    g.connect(masterGain);

    osc.start(now);
    harm.start(now);
    trill.start(now);
    osc.stop(now + dur + 0.03);
    harm.stop(now + dur + 0.03);
    trill.stop(now + dur + 0.03);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    stopPurr();
    if (ctx) {
      const closing = ctx;
      ctx = null;
      masterGain = null;
      compressor = null;
      noiseBuffer = null;
      closing.close().catch(() => {});
    }
  }

  return {
    unlock,
    setEnabled,
    isEnabled,
    setVolume,
    getVolume,
    playMeow,
    playCry,
    playSwat,
    playPurr,
    stopPurr,
    playDizzy,
    playStep,
    playRoll,
    playWake,
    dispose,
  };
}
