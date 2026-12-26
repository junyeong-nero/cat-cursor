import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  COATS,
  COAT_LIST,
  DEFAULT_COAT,
  createCatAudio,
  createRestPose,
  getCoatStyle,
  solveSkeleton,
} from '../src/index.js';
import { buildCatSdf } from '../src/sdf.js';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

interface MockAudioParam {
  value: number;
  setValueAtTime: (value: number, startTime: number) => MockAudioParam;
  linearRampToValueAtTime: (value: number, endTime: number) => MockAudioParam;
  exponentialRampToValueAtTime: (value: number, endTime: number) => MockAudioParam;
  setTargetAtTime: (target: number, startTime: number, timeConstant: number) => MockAudioParam;
  cancelScheduledValues: (cancelTime: number) => MockAudioParam;
}

function createMockAudioParam(initial = 0): MockAudioParam {
  const param: MockAudioParam = {
    value: initial,
    setValueAtTime(value) {
      param.value = value;
      return param;
    },
    linearRampToValueAtTime(value) {
      param.value = value;
      return param;
    },
    exponentialRampToValueAtTime(value) {
      param.value = value;
      return param;
    },
    setTargetAtTime(target) {
      param.value = target;
      return param;
    },
    cancelScheduledValues() {
      return param;
    },
  };
  return param;
}

interface MockAudioStats {
  ctorCalls: number;
  oscillatorsCreated: number;
  bufferSourcesCreated: number;
  resumeCalls: number;
  closeCalls: number;
  lastInstance: MockAudioContextInstance | null;
}

interface MockAudioContextInstance {
  state: 'suspended' | 'running' | 'closed';
  currentTime: number;
  sampleRate: number;
  destination: Record<string, never>;
  resume: () => Promise<void>;
  close: () => Promise<void>;
  createGain: () => unknown;
  createDynamicsCompressor: () => unknown;
  createOscillator: () => unknown;
  createBiquadFilter: () => unknown;
  createBuffer: (channels: number, length: number, sampleRate: number) => unknown;
  createBufferSource: () => unknown;
}

function createMockAudioContextClass(
  initialState: 'suspended' | 'running',
  stats: MockAudioStats
): new () => MockAudioContextInstance {
  return class MockAudioContext implements MockAudioContextInstance {
    state: 'suspended' | 'running' | 'closed' = initialState;
    currentTime = 0;
    sampleRate = 48000;
    destination = {};

    constructor() {
      stats.ctorCalls += 1;
      stats.lastInstance = this;
    }

    resume(): Promise<void> {
      stats.resumeCalls += 1;
      return Promise.resolve();
    }

    close(): Promise<void> {
      stats.closeCalls += 1;
      this.state = 'closed';
      return Promise.resolve();
    }

    createGain() {
      return {
        gain: createMockAudioParam(1),
        connect() {
          return this;
        },
      };
    }

    createDynamicsCompressor() {
      return {
        threshold: createMockAudioParam(-12),
        knee: createMockAudioParam(18),
        ratio: createMockAudioParam(6),
        attack: createMockAudioParam(0.004),
        release: createMockAudioParam(0.12),
        connect() {
          return this;
        },
      };
    }

    createOscillator() {
      stats.oscillatorsCreated += 1;
      return {
        type: 'sine',
        frequency: createMockAudioParam(440),
        connect() {
          return this;
        },
        start() {},
        stop() {},
      };
    }

    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: createMockAudioParam(1000),
        Q: createMockAudioParam(1),
        connect() {
          return this;
        },
      };
    }

    createBuffer(_channels: number, length: number, sampleRate: number) {
      const channelData = new Float32Array(length);
      return {
        length,
        sampleRate,
        getChannelData: () => channelData,
      };
    }

    createBufferSource() {
      stats.bufferSourcesCreated += 1;
      return {
        buffer: null,
        loop: false,
        connect() {
          return this;
        },
        start() {},
        stop() {},
      };
    }
  };
}

describe('buildCatSdf', () => {
  it('produces non-empty silhouette and outline loops, finite bounds, and valid depth queries', () => {
    const skeleton = solveSkeleton(createRestPose());
    const scene = buildCatSdf(skeleton, { hiRes: true, includeOutline: true });

    expect(scene.silhouetteLoops.length).toBeGreaterThan(0);
    expect(scene.outlineLoops.length).toBeGreaterThan(0);

    for (const loop of [...scene.silhouetteLoops, ...scene.outlineLoops]) {
      expect(loop.length).toBeGreaterThanOrEqual(3);
      for (const pt of loop) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
    }

    expect(Number.isFinite(scene.bounds.minX)).toBe(true);
    expect(Number.isFinite(scene.bounds.minY)).toBe(true);
    expect(Number.isFinite(scene.bounds.maxX)).toBe(true);
    expect(Number.isFinite(scene.bounds.maxY)).toBe(true);
    expect(scene.bounds.maxX).toBeGreaterThan(scene.bounds.minX);
    expect(scene.bounds.maxY).toBeGreaterThan(scene.bounds.minY);

    // Inside the cat silhouette (skull center): finite depth above sentinel miss value
    const insideDepth = scene.sampleDepthAt(
      scene.skullEllipsoid.sx,
      scene.skullEllipsoid.sy
    );
    expect(Number.isFinite(insideDepth)).toBe(true);
    expect(insideDepth).toBeGreaterThan(-1e5);

    const insidePart = scene.samplePartAt(
      scene.skullEllipsoid.sx,
      scene.skullEllipsoid.sy
    );
    expect(insidePart.ellipsoid).not.toBeNull();
    expect(insidePart.partMask).toBeGreaterThan(0);
    expect(insidePart.depth).toBeCloseTo(insideDepth, 6);

    // Far outside the silhouette: returns sentinel miss depth (-1e6) and null part
    const outsideDepth = scene.sampleDepthAt(1e4, 1e4);
    expect(outsideDepth).toBeLessThanOrEqual(-1e6);

    const outsidePart = scene.samplePartAt(-1e4, -1e4);
    expect(outsidePart.depth).toBeLessThanOrEqual(-1e6);
    expect(outsidePart.partMask).toBe(0);
    expect(outsidePart.ellipsoid).toBeNull();

    // Respects includeOutline: false
    const noOutlineScene = buildCatSdf(skeleton, { hiRes: false, includeOutline: false });
    expect(noOutlineScene.silhouetteLoops.length).toBeGreaterThan(0);
    expect(noOutlineScene.outlineLoops).toHaveLength(0);
  });
});

describe('coats registry and getCoatStyle', () => {
  it('defines 6 unique coats with valid hex colors and falls back to DEFAULT_COAT', () => {
    expect(COAT_LIST).toHaveLength(6);
    expect(Object.keys(COATS)).toHaveLength(6);

    const ids = COAT_LIST.map((coat) => coat.id);
    expect(new Set(ids).size).toBe(6);

    for (const coat of COAT_LIST) {
      expect(COATS[coat.id]).toBe(coat);
      expect(getCoatStyle(coat.id)).toBe(coat);
      expect(coat.label.length).toBeGreaterThan(0);

      for (const color of [
        coat.swatch,
        coat.accent,
        coat.fur,
        coat.rim,
        coat.eye,
        coat.lid,
        coat.mouth,
        coat.tongue,
      ]) {
        expect(color).toMatch(HEX_COLOR_RE);
      }

      for (const optionalColor of [
        coat.pupil,
        coat.eyeSecondary,
        coat.stripeColor,
        coat.bibColor,
        coat.patchColor,
        coat.secondaryPatchColor,
        coat.pointColor,
      ]) {
        if (optionalColor != null) {
          expect(optionalColor).toMatch(HEX_COLOR_RE);
        }
      }

      expect(coat.spinnerColors).toHaveLength(2);
      for (const rgb of coat.spinnerColors) {
        expect(rgb).toHaveLength(3);
        for (const ch of rgb) {
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(255);
        }
      }
    }

    expect(getCoatStyle()).toBe(COATS[DEFAULT_COAT]);
    expect(getCoatStyle(undefined)).toBe(COATS[DEFAULT_COAT]);
    expect(getCoatStyle('nonexistent-coat')).toBe(COATS[DEFAULT_COAT]);
  });
});

describe('createCatAudio with mocked AudioContext', () => {
  const g = globalThis as unknown as {
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
  };
  let originalAudioContext: unknown;
  let originalWebkitAudioContext: unknown;

  beforeEach(() => {
    originalAudioContext = g.AudioContext;
    originalWebkitAudioContext = g.webkitAudioContext;
    delete g.webkitAudioContext;
  });

  afterEach(() => {
    if (originalAudioContext === undefined) {
      delete g.AudioContext;
    } else {
      g.AudioContext = originalAudioContext;
    }
    if (originalWebkitAudioContext === undefined) {
      delete g.webkitAudioContext;
    } else {
      g.webkitAudioContext = originalWebkitAudioContext;
    }
  });

  it('queues zero oscillators before unlock() or while AudioContext is suspended', () => {
    const stats: MockAudioStats = {
      ctorCalls: 0,
      oscillatorsCreated: 0,
      bufferSourcesCreated: 0,
      resumeCalls: 0,
      closeCalls: 0,
      lastInstance: null,
    };
    g.AudioContext = createMockAudioContextClass('suspended', stats);

    const audio = createCatAudio();

    // Playback calls before unlock() must not construct AudioContext or queue nodes
    audio.playStep(0.6);
    audio.playMeow(0.8);
    audio.playSwat(true);
    audio.playPurr(1.2);
    audio.playDizzy();
    audio.playRoll(1.0);
    audio.playWake();

    expect(stats.ctorCalls).toBe(0);
    expect(stats.oscillatorsCreated).toBe(0);
    expect(stats.bufferSourcesCreated).toBe(0);

    // Calling unlock() creates context and requests resume(), but while still 'suspended'
    // playback calls must still queue zero oscillators or buffer sources
    audio.unlock();
    expect(stats.ctorCalls).toBe(1);
    expect(stats.resumeCalls).toBe(1);

    audio.playStep(0.6);
    audio.playMeow(0.8);
    audio.playSwat(true);
    audio.playPurr(1.2);
    audio.playDizzy();
    audio.playRoll(1.0);
    audio.playWake();

    expect(stats.oscillatorsCreated).toBe(0);
    expect(stats.bufferSourcesCreated).toBe(0);

    // Once context transitions to 'running', playback synthesizes cleanly
    stats.lastInstance!.state = 'running';
    audio.playStep(0.7);
    expect(stats.oscillatorsCreated).toBeGreaterThan(0);

    audio.dispose();
    expect(stats.closeCalls).toBe(1);
  });

  it('runs all playback methods cleanly in running state and stops after dispose()', () => {
    const stats: MockAudioStats = {
      ctorCalls: 0,
      oscillatorsCreated: 0,
      bufferSourcesCreated: 0,
      resumeCalls: 0,
      closeCalls: 0,
      lastInstance: null,
    };
    g.AudioContext = createMockAudioContextClass('running', stats);

    const audio = createCatAudio();
    audio.unlock();

    expect(stats.ctorCalls).toBe(1);
    expect(stats.resumeCalls).toBe(0);

    expect(() => {
      audio.playMeow(0.8);
      audio.playSwat(false);
      audio.playSwat(true);
      audio.playPurr(1.5);
      audio.stopPurr();
      audio.playDizzy();
      audio.playStep(0.6);
      audio.playRoll(1.2);
      audio.playWake();
    }).not.toThrow();

    expect(stats.oscillatorsCreated).toBeGreaterThan(0);
    expect(stats.bufferSourcesCreated).toBeGreaterThan(0);

    const oscBeforeDisable = stats.oscillatorsCreated;
    audio.setEnabled(false);
    audio.playMeow(0.9);
    expect(stats.oscillatorsCreated).toBe(oscBeforeDisable);

    audio.setEnabled(true);
    audio.setVolume(0.5);
    audio.playStep(0.5);
    expect(stats.oscillatorsCreated).toBeGreaterThan(oscBeforeDisable);

    audio.dispose();
    expect(stats.closeCalls).toBe(1);

    const oscAfterDispose = stats.oscillatorsCreated;
    audio.playMeow(1.0);
    audio.playStep(1.0);
    expect(stats.oscillatorsCreated).toBe(oscAfterDispose);
  });
});
