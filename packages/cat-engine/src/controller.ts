import type {
  CatControllerInstance,
  CatPoseData,
  ClipName,
  ControllerEventMap,
  ControllerOptions,
  ControllerSnapshot,
  GrabOptions,
  LegName,
  PawSide,
  Vec2,
} from './types.js';
import { SIN_ELEV, TAU, clamp, lerp, wrapAngle } from './math.js';
import { clonePose, createRestPose, lerpPose } from './pose.js';
import {
  CLIPS,
  MEOW_TIMING,
  STRIDE_LENGTHS,
  applyMeowOverlay,
  computeStretchPose,
  getClipPose,
} from './clips.js';

export const CONTROLLER_TUNING = {
  pawReach: 40,
  standoffDistance: 38,
  deadzone: 4,
  backingThreshold: 15,
  backingSpeed: 68,
  dashDistance: 240,
  dashMaxSpeed: 880,
  maxFollowSpeed: 380,
  followStiffness: 9.5,
  dashStiffness: 16.0,
  walkEnterSpeed: 18,
  walkExitSpeed: 10,
  runEnterSpeed: 145,
  runExitSpeed: 112,
  yawStiffness: 14.0,
  yawHysteresisRad: 0.36,
  crossfadeNormal: 0.18,
  crossfadeFast: 0.08,
  crossfadeGentle: 0.28,
  faceCameraDelay: 2.2,
  sitDelay: 5.5,
  lieDownDelay: 14.0,
  briskWakeSpeed: 180,
  briskWakeJump: 85,
  rollImpulseScale: 0.0085,
  rollTriggerVelocity: 0.55,
  rollMaxVelocity: 4.5,
  rollFriction: 2.4,
  rollStopThreshold: 0.32,
  shakeCooldownMs: 3200,
  petCooldownMs: 2800,
  stepLockThreshold: 7.5,
  stepDuration: 0.16,
  stepHeight: 5.2,
  stepMaxCorrection: 13.0,
  boundsMargin: 28,
} as const;

export type ShakeGesture = 'purr360' | 'spinFall' | null;

export interface ShakeDetectorOptions {
  windowMs?: number;
  shakeCooldownMs?: number;
  petCooldownMs?: number;
  minReversalsShake?: number;
  minReversalsPet?: number;
  shakePeakSpeed?: number;
  shakeMinPath?: number;
  petMinAvgSpeed?: number;
  petMaxAvgSpeed?: number;
  petMaxPeakSpeed?: number;
  petMinSpan?: number;
  petMaxSpan?: number;
}

interface PointerSample {
  x: number;
  y: number;
  t: number;
}

/**
 * Classifies cursor back-and-forth gestures:
 * - gentle rhythmic petting -> 'purr360'
 * - rapid vigorous shaking -> 'spinFall'
 * Includes independent cooldowns so gestures never spam.
 */
export class ShakeDetector {
  private samples: PointerSample[] = [];
  private lastShakeAt = -Infinity;
  private lastPetAt = -Infinity;

  private readonly windowMs: number;
  private readonly shakeCooldownMs: number;
  private readonly petCooldownMs: number;
  private readonly minReversalsShake: number;
  private readonly minReversalsPet: number;
  private readonly shakePeakSpeed: number;
  private readonly shakeMinPath: number;
  private readonly petMinAvgSpeed: number;
  private readonly petMaxAvgSpeed: number;
  private readonly petMaxPeakSpeed: number;
  private readonly petMinSpan: number;
  private readonly petMaxSpan: number;

  constructor(options: ShakeDetectorOptions = {}) {
    this.windowMs = options.windowMs ?? 650;
    this.shakeCooldownMs = options.shakeCooldownMs ?? CONTROLLER_TUNING.shakeCooldownMs;
    this.petCooldownMs = options.petCooldownMs ?? CONTROLLER_TUNING.petCooldownMs;
    this.minReversalsShake = options.minReversalsShake ?? 4;
    this.minReversalsPet = options.minReversalsPet ?? 3;
    this.shakePeakSpeed = options.shakePeakSpeed ?? 1350;
    this.shakeMinPath = options.shakeMinPath ?? 240;
    this.petMinAvgSpeed = options.petMinAvgSpeed ?? 120;
    this.petMaxAvgSpeed = options.petMaxAvgSpeed ?? 950;
    this.petMaxPeakSpeed = options.petMaxPeakSpeed ?? 1250;
    this.petMinSpan = options.petMinSpan ?? 24;
    this.petMaxSpan = options.petMaxSpan ?? 240;
  }

  reset(): void {
    this.samples.length = 0;
  }

  sample(x: number, y: number, timestampMs: number): ShakeGesture {
    if (this.samples.length > 0 && timestampMs < this.samples[this.samples.length - 1].t) {
      this.samples.length = 0;
    }

    this.samples.push({ x, y, t: timestampMs });

    const cutoff = timestampMs - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }

    if (this.samples.length < 5) {
      return null;
    }

    let reversals = 0;
    let totalPath = 0;
    let peakSpeed = 0;
    let prevDirX = 0;
    let prevDirY = 0;
    let hasDir = false;

    let minX = this.samples[0].x;
    let maxX = minX;
    let minY = this.samples[0].y;
    let maxY = minY;

    for (let i = 1; i < this.samples.length; i++) {
      const a = this.samples[i - 1];
      const b = this.samples[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const dtSec = Math.max(0.004, (b.t - a.t) / 1000);

      if (b.x < minX) minX = b.x;
      if (b.x > maxX) maxX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.y > maxY) maxY = b.y;

      totalPath += dist;
      const speed = dist / dtSec;
      if (speed > peakSpeed) peakSpeed = speed;

      if (dist >= 5) {
        const ux = dx / dist;
        const uy = dy / dist;
        if (hasDir) {
          const dot = ux * prevDirX + uy * prevDirY;
          if (dot < -0.35) {
            reversals++;
            prevDirX = ux;
            prevDirY = uy;
          } else if (dot > 0.25) {
            prevDirX = ux;
            prevDirY = uy;
          }
        } else {
          prevDirX = ux;
          prevDirY = uy;
          hasDir = true;
        }
      }
    }

    const durationSec = Math.max(
      0.08,
      (this.samples[this.samples.length - 1].t - this.samples[0].t) / 1000
    );
    const avgSpeed = totalPath / durationSec;
    const span = Math.hypot(maxX - minX, maxY - minY);

    if (
      reversals >= this.minReversalsShake &&
      peakSpeed >= this.shakePeakSpeed &&
      totalPath >= this.shakeMinPath &&
      timestampMs - this.lastShakeAt >= this.shakeCooldownMs
    ) {
      this.lastShakeAt = timestampMs;
      this.samples.length = 0;
      return 'spinFall';
    }

    if (
      reversals >= this.minReversalsPet &&
      avgSpeed >= this.petMinAvgSpeed &&
      avgSpeed <= this.petMaxAvgSpeed &&
      peakSpeed < this.petMaxPeakSpeed &&
      span >= this.petMinSpan &&
      span <= this.petMaxSpan &&
      timestampMs - this.lastPetAt >= this.petCooldownMs
    ) {
      this.lastPetAt = timestampMs;
      this.samples.length = 0;
      return 'purr360';
    }

    return null;
  }
}

// ============================================================================
// Math & Spring Utilities
// ============================================================================

/** C2 quintic Hermite smoothstep: zero 1st and 2nd derivatives at 0 and 1. */
function quinticEase(u: number): number {
  const t = clamp(u, 0, 1);
  return t * t * t * (t * (6 * t - 15) + 10);
}

interface Spring1D {
  value: number;
  velocity: number;
}

function stepCriticallyDamped(
  spring: Spring1D,
  target: number,
  omega: number,
  dt: number
): number {
  const exp = Math.exp(-omega * dt);
  const diff = spring.value - target;
  const temp = (spring.velocity + omega * diff) * dt;
  spring.velocity = (spring.velocity - omega * temp) * exp;
  spring.value = target + (diff + temp) * exp;
  return spring.value;
}

function stepCriticallyDampedAngle(
  current: number,
  velocity: number,
  target: number,
  omega: number,
  dt: number,
  lastTurnSign: number,
  hysteresisRad: number
): { angle: number; velocity: number; turnSign: number } {
  let diff = wrapAngle(target - current);
  let turnSign = lastTurnSign;

  if (Math.abs(diff) > Math.PI - hysteresisRad) {
    // 180-degree turn hysteresis: stay committed to the previous turning side
    const desiredSign = turnSign !== 0 ? turnSign : diff >= 0 ? 1 : -1;
    if (Math.sign(diff) !== desiredSign) {
      diff = diff + desiredSign * TAU;
    }
    turnSign = desiredSign;
  } else if (Math.abs(diff) > 0.08) {
    turnSign = diff >= 0 ? 1 : -1;
  }

  const exp = Math.exp(-omega * dt);
  const change = -diff;
  const temp = (velocity + omega * change) * dt;
  const nextVel = (velocity - omega * temp) * exp;
  const nextAngle = wrapAngle(current + diff + (change + temp) * exp);

  return { angle: nextAngle, velocity: nextVel, turnSign };
}

function worldToLocalXZ(
  wx: number,
  wz: number,
  heading: number
): { x: number; z: number } {
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  // Forward = (sin h, cos h), Left = (cos h, -sin h)
  return {
    x: wx * c - wz * s,
    z: wx * s + wz * c,
  };
}

function localToWorldXZ(
  lx: number,
  lz: number,
  heading: number
): { x: number; z: number } {
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  return {
    x: lx * c + lz * s,
    z: -lx * s + lz * c,
  };
}

// ============================================================================
// 4-Foot IK Foot-Locking Step Planner
// ============================================================================

const LEG_NAMES: readonly LegName[] = ['legFL', 'legFR', 'legBL', 'legBR'] as const;

const LEG_LOCAL_ANCHORS: Record<LegName, { x: number; z: number }> = {
  legFL: { x: -10, z: 17 },
  legFR: { x: 10, z: 17 },
  legBL: { x: -10, z: -17 },
  legBR: { x: 10, z: -17 },
};

// Diagonal pair grouping: (FL, BR) = 0, (FR, BL) = 1 so adjacent legs don't lift simultaneously
const LEG_DIAGONAL_GROUP: Record<LegName, 0 | 1> = {
  legFL: 0,
  legBR: 0,
  legFR: 1,
  legBL: 1,
};

interface FootLockState {
  plantedWx: number;
  plantedWz: number;
  stepping: boolean;
  stepT: number;
  fromWx: number;
  fromWz: number;
  toWx: number;
  toWz: number;
}

// ============================================================================
// Main Controller Factory
// ============================================================================

const WALK_TOUCHDOWN_PHASES: Record<LegName, number> = {
  legBL: 0.34,
  legFL: 0.59,
  legBR: 0.84,
  legFR: 0.09,
};

const RUN_TOUCHDOWN_PHASES: Record<LegName, number> = {
  legBL: 0.04,
  legBR: 0.14,
  legFL: 0.68,
  legFR: 0.78,
};

function crossedPhase(prev: number, next: number, threshold: number): boolean {
  if (next >= prev) {
    return prev < threshold && next >= threshold;
  }
  // Wrapped around 1 -> 0
  return prev < threshold || next >= threshold;
}

function nowMsFallback(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function createCatController(
  options: ControllerOptions = {}
): CatControllerInstance {
  let scale = Math.max(
    0.1,
    options.scale !== undefined && Number.isFinite(options.scale) ? options.scale : 1
  );
  let reducedMotion = options.reducedMotion ?? false;
  let bounds: { width: number; height: number } | null = null;

  const initScreenX = options.x ?? 0;
  const initScreenY = options.y ?? 0;

  let catWx = initScreenX / scale;
  let catWz = initScreenY / (scale * SIN_ELEV);
  let velWx = 0;
  let velWz = 0;
  let prevVelWx = 0;
  let prevVelWz = 0;

  let targetScreenX = initScreenX;
  let targetScreenY = initScreenY;
  let targetWx = catWx;
  let targetWz = catWz;
  let lastPointerMoveMs = 0;
  let pointerPresent = true;

  let heading = wrapAngle(options.heading ?? 0);
  let yawVel = 0;
  let lastTurnSign = 1;

  let state: ClipName = 'idle';
  let clipTime = 0;
  let gaitPhase = 0;
  let idleTimer = 0;
  let loading = false;
  let wakeFast = false;

  // Swat & chaining state
  let activeSwatSide: PawSide | null = null;
  let swatHitEmitted = false;
  let swatTargetWx = catWx;
  let swatTargetWz = catWz;
  let swatTargetScreenX = initScreenX;
  let swatTargetScreenY = initScreenY;
  let queuedSwat: { side: PawSide; x: number; y: number } | null = null;

  // Roll state
  let rollVelocity = 0;
  let rollPhase = 0;
  let rollFinishing = false;

  // Grab / stretch state
  let gripActive = false;
  let gripAmount = 0;
  let gripHeight = 1;
  let gripUntilMs: number | null = null;

  // Composable meow overlay state
  let meowActive = false;
  let meowElapsed = 0;
  let meowLoudness = 0.75;

  // Secondary spring inertia & gaze tracking
  const leanPitchSpring: Spring1D = { value: 0, velocity: 0 };
  const bankRollSpring: Spring1D = { value: 0, velocity: 0 };
  const tailWhipSpring: Spring1D = { value: 0, velocity: 0 };
  const gazeYawSpring: Spring1D = { value: 0, velocity: 0 };
  const gazeLookXSpring: Spring1D = { value: 0, velocity: 0 };
  const gazeLookYSpring: Spring1D = { value: 0, velocity: 0 };

  // Cached rest pose reference for stride scaling
  const restPose = createRestPose();

  // C2 quintic pose crossfade
  let lastLocalPose: CatPoseData = clonePose(restPose);
  let crossfadeFromPose: CatPoseData | null = null;
  let crossfadeElapsed = 0;
  let crossfadeDuration: number = CONTROLLER_TUNING.crossfadeNormal;

  // Shake/pet detector
  const shakeDetector = new ShakeDetector();

  // 4-foot IK foot-locking planner
  const footLocks: Record<LegName, FootLockState> = {
    legFL: createFootLock('legFL'),
    legFR: createFootLock('legFR'),
    legBL: createFootLock('legBL'),
    legBR: createFootLock('legBR'),
  };

  function createFootLock(leg: LegName): FootLockState {
    const anchor = LEG_LOCAL_ANCHORS[leg];
    const worldOff = localToWorldXZ(anchor.x, anchor.z, heading);
    return {
      plantedWx: catWx + worldOff.x,
      plantedWz: catWz + worldOff.z,
      stepping: false,
      stepT: 0,
      fromWx: catWx + worldOff.x,
      fromWz: catWz + worldOff.z,
      toWx: catWx + worldOff.x,
      toWz: catWz + worldOff.z,
    };
  }

  function syncFootLocksToCurrent(): void {
    for (const leg of LEG_NAMES) {
      const anchor = LEG_LOCAL_ANCHORS[leg];
      const worldOff = localToWorldXZ(anchor.x, anchor.z, heading);
      const fl = footLocks[leg];
      fl.plantedWx = catWx + worldOff.x;
      fl.plantedWz = catWz + worldOff.z;
      fl.stepping = false;
      fl.stepT = 0;
    }
  }

  // Event emitter
  const listeners: {
    [K in keyof ControllerEventMap]: Set<(payload: ControllerEventMap[K]) => void>;
  } = {
    state: new Set(),
    hit: new Set(),
    meow: new Set(),
    step: new Set(),
  };

  function emit<K extends keyof ControllerEventMap>(
    event: K,
    payload: ControllerEventMap[K]
  ): void {
    for (const fn of listeners[event]) {
      fn(payload);
    }
  }

  function screenToWorld(sx: number, sy: number): { x: number; z: number } {
    return {
      x: sx / scale,
      z: sy / (scale * SIN_ELEV),
    };
  }

  function worldToScreen(wx: number, wz: number): Vec2 {
    return {
      x: wx * scale,
      y: wz * SIN_ELEV * scale,
    };
  }

  function isSwatState(s: ClipName): boolean {
    return s === 'pawLeft' || s === 'pawRight' || s === 'pawBoth';
  }

  function isLocomotionState(s: ClipName): boolean {
    return s === 'idle' || s === 'walk' || s === 'run';
  }

  function transitionTo(next: ClipName, fadeSec?: number): void {
    if (next === state && !isSwatState(next)) {
      return;
    }
    const prev = state;
    crossfadeFromPose = clonePose(lastLocalPose);
    crossfadeElapsed = 0;
    const defaultFade = isSwatState(next) || next === 'roll'
      ? CONTROLLER_TUNING.crossfadeFast
      : next === 'sit' || next === 'lieDown' || next === 'sleep'
        ? CONTROLLER_TUNING.crossfadeGentle
        : CONTROLLER_TUNING.crossfadeNormal;
    crossfadeDuration = reducedMotion
      ? Math.min(fadeSec ?? defaultFade, 0.08)
      : (fadeSec ?? defaultFade);

    state = next;
    clipTime = 0;

    if (!isSwatState(next)) {
      activeSwatSide = null;
      swatHitEmitted = false;
    }
    if (next !== 'wake') {
      wakeFast = false;
    }
    if (next !== 'roll') {
      rollFinishing = false;
    }

    if (prev !== next) {
      emit('state', { state: next, prev });
    }
  }

  function startSwat(side: PawSide, sx: number, sy: number): void {
    const clip: ClipName =
      side === 'left' ? 'pawLeft' : side === 'right' ? 'pawRight' : 'pawBoth';
    const w = screenToWorld(sx, sy);
    swatTargetScreenX = sx;
    swatTargetScreenY = sy;
    swatTargetWx = w.x;
    swatTargetWz = w.z;
    activeSwatSide = side;
    swatHitEmitted = false;
    idleTimer = 0;
    rollVelocity = 0;
    gripActive = false;
    gripUntilMs = null;

    const prev = state;
    crossfadeFromPose = clonePose(lastLocalPose);
    crossfadeElapsed = 0;
    crossfadeDuration = CONTROLLER_TUNING.crossfadeFast;
    state = clip;
    clipTime = 0;
    emit('state', { state: clip, prev });
  }

  // ==========================================================================
  // Public Control API
  // ==========================================================================

  function pointerMove(x: number, y: number, timestampMs?: number): void {
    const ts = timestampMs ?? nowMsFallback();
    const prevTargetWx = targetWx;
    const prevTargetWz = targetWz;

    targetScreenX = x;
    targetScreenY = y;
    const w = screenToWorld(x, y);
    targetWx = w.x;
    targetWz = w.z;
    pointerPresent = true;

    const dtSec = Math.max(0.008, (ts - (lastPointerMoveMs || ts - 16)) / 1000);
    const jumpWorld = Math.hypot(targetWx - prevTargetWx, targetWz - prevTargetWz);
    const pointerWorldSpeed = jumpWorld / dtSec;
    lastPointerMoveMs = ts;

    if (jumpWorld > 1.5) {
      idleTimer = 0;
    }

    // Wake from sleep or lieDown on motion (fast hop on brisk motion)
    if ((state === 'sleep' || state === 'lieDown') && jumpWorld > 4) {
      const brisk =
        pointerWorldSpeed >= CONTROLLER_TUNING.briskWakeSpeed ||
        jumpWorld >= CONTROLLER_TUNING.briskWakeJump;
      transitionTo('wake', brisk ? 0.08 : 0.16);
      if (brisk) {
        wakeFast = true;
        // Skip straight past the slow stretch into the brisk shake/stand recovery
        clipTime = CLIPS.wake.duration * 0.64;
      }
      return;
    }

    if (state === 'sit' && jumpWorld > 8) {
      transitionTo('idle', 0.14);
    }

    // Gesture classification (petting -> purr360, vigorous shake -> spinFall)
    if (!gripActive && !loading && !isSwatState(state) && state !== 'spinFall' && state !== 'purr360') {
      const gesture = shakeDetector.sample(x, y, ts);
      if (gesture === 'spinFall') {
        if (!reducedMotion) {
          transitionTo('spinFall', 0.1);
        } else {
          transitionTo('purr360', 0.14);
        }
      } else if (gesture === 'purr360') {
        transitionTo('purr360', 0.14);
      }
    }
  }

  function pointerLeave(): void {
    pointerPresent = false;
    shakeDetector.reset();
  }

  function press(side: PawSide, x?: number, y?: number, timestampMs?: number): void {
    const sx = x ?? targetScreenX;
    const sy = y ?? targetScreenY;
    if (x !== undefined && y !== undefined) {
      targetScreenX = sx;
      targetScreenY = sy;
      const w = screenToWorld(sx, sy);
      targetWx = w.x;
      targetWz = w.z;
      pointerPresent = true;
      lastPointerMoveMs = timestampMs ?? nowMsFallback();
    }

    if (isSwatState(state)) {
      // Queue one follow-up swat for smooth combo chaining
      queuedSwat = { side, x: sx, y: sy };
      return;
    }

    queuedSwat = null;
    startSwat(side, sx, sy);
  }

  function scroll(deltaX: number, deltaY: number, _timestampMs?: number): void {
    idleTimer = 0;
    if (reducedMotion || gripActive || loading) {
      return;
    }
    const mag = deltaY + deltaX * 0.5;
    if (Math.abs(mag) < 2) return;

    const impulse = mag * CONTROLLER_TUNING.rollImpulseScale;
    rollVelocity = clamp(
      rollVelocity + impulse,
      -CONTROLLER_TUNING.rollMaxVelocity,
      CONTROLLER_TUNING.rollMaxVelocity
    );

    if (
      state !== 'roll' &&
      !isSwatState(state) &&
      Math.abs(rollVelocity) >= CONTROLLER_TUNING.rollTriggerVelocity
    ) {
      rollPhase = 0;
      rollFinishing = false;
      transitionTo('roll', 0.09);
    } else if (state === 'roll') {
      rollFinishing = false;
    }
  }

  function meow(loudness = 0.75): void {
    const loud = clamp(loudness, 0.1, 1);
    meowActive = true;
    meowElapsed = 0;
    meowLoudness = loud;
    idleTimer = 0;
    emit('meow', { loud });
  }

  function grab(grabOptions?: GrabOptions): boolean {
    const height = grabOptions?.height ?? (grabOptions?.dy !== undefined ? Math.abs(grabOptions.dy) / 32 : 1);
    gripHeight = clamp(height, 0.25, 1.65);
    gripUntilMs = grabOptions?.until ?? null;
    gripActive = true;
    idleTimer = 0;
    rollVelocity = 0;
    if (state !== 'stretch') {
      transitionTo('stretch', 0.14);
    }
    return true;
  }

  function drop(): void {
    if (!gripActive && state !== 'stretch') return;
    gripActive = false;
    gripUntilMs = null;
    if (state === 'stretch') {
      transitionTo('idle', 0.18);
    }
  }

  function trigger(clip: ClipName): void {
    if (!(clip in CLIPS)) return;
    idleTimer = 0;
    gripActive = clip === 'stretch';
    gripUntilMs = null;
    if (clip === 'roll') {
      rollVelocity = 1.8;
      rollPhase = 0;
      rollFinishing = false;
    }
    if (isSwatState(clip)) {
      const side: PawSide =
        clip === 'pawLeft' ? 'left' : clip === 'pawRight' ? 'right' : 'both';
      startSwat(side, targetScreenX, targetScreenY);
      return;
    }
    transitionTo(clip);
    if (clip === 'meow') {
      emit('meow', { loud: 0.85 });
    }
  }

  function setLoading(nextLoading: boolean): void {
    if (loading === nextLoading) return;
    loading = nextLoading;
    if (loading) {
      gripActive = false;
      gripUntilMs = null;
      transitionTo('loading', 0.18);
    } else if (state === 'loading') {
      transitionTo('idle', 0.18);
    }
  }

  function setBounds(width: number, height: number): void {
    if (width > 0 && height > 0) {
      bounds = { width, height };
    } else {
      bounds = null;
    }
  }

  function setScale(nextScale: number): void {
    if (!Number.isFinite(nextScale)) return;
    const clamped = Math.max(0.1, nextScale);
    if (clamped === scale) return;
    const screen = worldToScreen(catWx, catWz);
    scale = clamped;
    const nextW = screenToWorld(screen.x, screen.y);
    catWx = nextW.x;
    catWz = nextW.z;
    const nextTargetW = screenToWorld(targetScreenX, targetScreenY);
    targetWx = nextTargetW.x;
    targetWz = nextTargetW.z;
    syncFootLocksToCurrent();
  }

  function setReducedMotion(nextReduced: boolean): void {
    reducedMotion = nextReduced;
    if (reducedMotion && (state === 'roll' || state === 'spinFall')) {
      rollVelocity = 0;
      transitionTo('idle', 0.1);
    }
  }

  function on<K extends keyof ControllerEventMap>(
    event: K,
    listener: (payload: ControllerEventMap[K]) => void
  ): () => void {
    listeners[event].add(listener);
    return () => {
      listeners[event].delete(listener);
    };
  }

  // ==========================================================================
  // Per-Frame Simulation Update
  // ==========================================================================

  function update(dtSeconds: number, timestampMs?: number): ControllerSnapshot {
    const dt = clamp(Number.isFinite(dtSeconds) ? dtSeconds : 0.016, 0, 0.1);
    const ts = timestampMs ?? nowMsFallback();

    if (gripActive && gripUntilMs !== null && ts >= gripUntilMs) {
      drop();
    }

    gripAmount = lerp(gripAmount, gripActive ? 1 : 0, 1 - Math.exp(-12 * dt));

    // 1. Follow kinematics (responsive tow + backing + dash catch-up + swat alignment)
    prevVelWx = velWx;
    prevVelWz = velWz;

    const dxToTarget = targetWx - catWx;
    const dzToTarget = targetWz - catWz;
    const distToTarget = Math.hypot(dxToTarget, dzToTarget);

    const canTranslate =
      !loading &&
      !gripActive &&
      state !== 'sleep' &&
      state !== 'lieDown' &&
      state !== 'spinFall' &&
      state !== 'purr360';

    if (isSwatState(state) && activeSwatSide) {
      // Position cat cleanly so paw reach lands directly on the click point
      const clipDef = CLIPS[state];
      const reach = clipDef.reach ?? { x: 0, z: CONTROLLER_TUNING.pawReach };
      const toClickX = swatTargetWx - catWx;
      const toClickZ = swatTargetWz - catWz;
      const clickDist = Math.hypot(toClickX, toClickZ);
      const aimYaw = clickDist > 2 ? Math.atan2(toClickX, toClickZ) : heading;

      const yawStep = stepCriticallyDampedAngle(
        heading,
        yawVel,
        aimYaw,
        CONTROLLER_TUNING.yawStiffness * 1.6,
        dt,
        lastTurnSign,
        CONTROLLER_TUNING.yawHysteresisRad
      );
      heading = yawStep.angle;
      yawVel = yawStep.velocity;
      lastTurnSign = yawStep.turnSign;

      // Ideal root world position so transformed local reach hits swatTarget
      const reachWorld = localToWorldXZ(reach.x, reach.z, heading);
      const idealRootX = swatTargetWx - reachWorld.x;
      const idealRootZ = swatTargetWz - reachWorld.z;
      const errX = idealRootX - catWx;
      const errZ = idealRootZ - catWz;
      const errDist = Math.hypot(errX, errZ);

      if (errDist > 1) {
        const pull = 1 - Math.exp(-14 * dt);
        const stepX = clamp(errX * pull, -260 * dt, 260 * dt);
        const stepZ = clamp(errZ * pull, -260 * dt, 260 * dt);
        catWx += stepX;
        catWz += stepZ;
        velWx = dt > 1e-4 ? stepX / dt : 0;
        velWz = dt > 1e-4 ? stepZ / dt : 0;
      } else {
        velWx *= Math.exp(-18 * dt);
        velWz *= Math.exp(-18 * dt);
      }
    } else if (canTranslate && state !== 'roll' && state !== 'wake') {
      let desiredWx = catWx;
      let desiredWz = catWz;
      let stiffness: number = CONTROLLER_TUNING.followStiffness;
      let maxSpeed: number = CONTROLLER_TUNING.maxFollowSpeed;

      if (distToTarget > CONTROLLER_TUNING.standoffDistance + CONTROLLER_TUNING.deadzone) {
        // Tow follow keeping cat at paw reach behind cursor hotspot
        const ux = dxToTarget / distToTarget;
        const uz = dzToTarget / distToTarget;
        desiredWx = targetWx - ux * CONTROLLER_TUNING.standoffDistance;
        desiredWz = targetWz - uz * CONTROLLER_TUNING.standoffDistance;

        if (distToTarget > CONTROLLER_TUNING.dashDistance) {
          stiffness = CONTROLLER_TUNING.dashStiffness;
          maxSpeed = CONTROLLER_TUNING.dashMaxSpeed;
        }
      } else if (
        distToTarget < CONTROLLER_TUNING.backingThreshold &&
        pointerPresent &&
        state !== 'sit'
      ) {
        // Gently back away when cursor sits right on top of the cat
        const ux = distToTarget > 1 ? dxToTarget / distToTarget : Math.sin(heading);
        const uz = distToTarget > 1 ? dzToTarget / distToTarget : Math.cos(heading);
        desiredWx = targetWx - ux * (CONTROLLER_TUNING.standoffDistance * 0.72);
        desiredWz = targetWz - uz * (CONTROLLER_TUNING.standoffDistance * 0.72);
        maxSpeed = CONTROLLER_TUNING.backingSpeed;
      }

      const deltaX = desiredWx - catWx;
      const deltaZ = desiredWz - catWz;
      const desiredVx = deltaX * stiffness;
      const desiredVz = deltaZ * stiffness;
      const desiredSpd = Math.hypot(desiredVx, desiredVz);

      let clampedVx = desiredVx;
      let clampedVz = desiredVz;
      if (desiredSpd > maxSpeed && desiredSpd > 1e-4) {
        const s = maxSpeed / desiredSpd;
        clampedVx *= s;
        clampedVz *= s;
      }

      const blend = 1 - Math.exp(-14 * dt);
      velWx = lerp(velWx, clampedVx, blend);
      velWz = lerp(velWz, clampedVz, blend);
      catWx += velWx * dt;
      catWz += velWz * dt;
    } else if (state === 'roll') {
      // Gentle forward travel along roll direction
      const rollTravel = clamp(rollVelocity * 55, -240, 240);
      const fwd = localToWorldXZ(0, rollTravel, heading);
      velWx = lerp(velWx, fwd.x, 1 - Math.exp(-10 * dt));
      velWz = lerp(velWz, fwd.z, 1 - Math.exp(-10 * dt));
      catWx += velWx * dt;
      catWz += velWz * dt;
    } else {
      const damp = Math.exp(-12 * dt);
      velWx *= damp;
      velWz *= damp;
    }

    // Soft viewport bounds clamping
    if (bounds) {
      const margin = CONTROLLER_TUNING.boundsMargin;
      const scr = worldToScreen(catWx, catWz);
      const clampedX = clamp(scr.x, margin, Math.max(margin, bounds.width - margin));
      const clampedY = clamp(scr.y, margin, Math.max(margin, bounds.height - margin));
      if (clampedX !== scr.x || clampedY !== scr.y) {
        const boundedW = screenToWorld(clampedX, clampedY);
        catWx = boundedW.x;
        catWz = boundedW.z;
      }
    }

    const speed = Math.hypot(velWx, velWz);

    // 2. Smooth critically-damped yaw with 180° hysteresis
    if (!isSwatState(state) && state !== 'sleep' && state !== 'lieDown') {
      let desiredYaw = heading;
      if (speed > CONTROLLER_TUNING.walkExitSpeed) {
        desiredYaw = Math.atan2(velWx, velWz);
      } else if (
        state === 'idle' &&
        idleTimer >= CONTROLLER_TUNING.faceCameraDelay
      ) {
        // Face camera smoothly during idle progression
        desiredYaw = 0;
      } else if (state === 'sit' || state === 'loading') {
        desiredYaw = 0;
      } else if (distToTarget > 6 && pointerPresent) {
        desiredYaw = Math.atan2(dxToTarget, dzToTarget);
      }

      const yawStep = stepCriticallyDampedAngle(
        heading,
        yawVel,
        desiredYaw,
        CONTROLLER_TUNING.yawStiffness,
        dt,
        lastTurnSign,
        CONTROLLER_TUNING.yawHysteresisRad
      );
      heading = yawStep.angle;
      yawVel = yawStep.velocity;
      lastTurnSign = yawStep.turnSign;
    } else {
      yawVel *= Math.exp(-10 * dt);
    }

    // 3. State machine transitions & clip phase advancement
    if (isLocomotionState(state)) {
      if (state === 'idle' && speed > CONTROLLER_TUNING.walkEnterSpeed) {
        idleTimer = 0;
        transitionTo('walk', 0.14);
      } else if (state === 'walk') {
        idleTimer = 0;
        if (speed > CONTROLLER_TUNING.runEnterSpeed) {
          transitionTo('run', 0.14);
        } else if (speed < CONTROLLER_TUNING.walkExitSpeed) {
          transitionTo('idle', 0.16);
        }
      } else if (state === 'run') {
        idleTimer = 0;
        if (speed < CONTROLLER_TUNING.runExitSpeed) {
          transitionTo('walk', 0.16);
        }
      }
    }

    // Idle progression: face camera -> sit -> lieDown -> sleep
    if (state === 'idle' && speed < CONTROLLER_TUNING.walkExitSpeed && !loading) {
      idleTimer += dt;
      if (idleTimer >= CONTROLLER_TUNING.sitDelay) {
        transitionTo('sit', CONTROLLER_TUNING.crossfadeGentle);
      }
    } else if (state === 'sit' && !loading) {
      idleTimer += dt;
      if (idleTimer >= CONTROLLER_TUNING.sitDelay + CONTROLLER_TUNING.lieDownDelay) {
        transitionTo('lieDown', CONTROLLER_TUNING.crossfadeGentle);
      }
    }

    // Advance clip time / gait phase
    const activeClip = CLIPS[state];
    let evalPhase = 0;

    if (state === 'walk' || state === 'run') {
      const stride = state === 'run' ? STRIDE_LENGTHS.run : STRIDE_LENGTHS.walk;
      const nominalSpeed = stride / activeClip.duration;
      const cadenceRate = clamp(speed / nominalSpeed, 0.55, 1.7);
      const prevGait = gaitPhase;
      gaitPhase = (gaitPhase + (dt / activeClip.duration) * cadenceRate) % 1;
      evalPhase = gaitPhase;

      // Emit step events on leg touchdowns
      const table = state === 'run' ? RUN_TOUCHDOWN_PHASES : WALK_TOUCHDOWN_PHASES;
      for (const leg of LEG_NAMES) {
        if (crossedPhase(prevGait, gaitPhase, table[leg])) {
          emit('step', { leg, speed });
        }
      }
    } else if (state === 'roll') {
      if (!rollFinishing) {
        rollPhase += rollVelocity * dt;
        rollVelocity *= Math.exp(-CONTROLLER_TUNING.rollFriction * dt);
        if (Math.abs(rollVelocity) < CONTROLLER_TUNING.rollStopThreshold) {
          rollFinishing = true;
        }
      } else {
        // Finish upright cleanly (nearest integer phase)
        const targetPhase = Math.round(rollPhase);
        const diff = targetPhase - rollPhase;
        const stepAmt = clamp(diff, -2.4 * dt, 2.4 * dt);
        rollPhase += stepAmt;
        if (Math.abs(targetPhase - rollPhase) < 0.025) {
          rollPhase = 0;
          rollVelocity = 0;
          rollFinishing = false;
          transitionTo(speed > CONTROLLER_TUNING.walkEnterSpeed ? 'walk' : 'idle', 0.14);
        }
      }
      evalPhase = ((rollPhase % 1) + 1) % 1;
    } else if (state === 'stretch') {
      clipTime = (clipTime + dt) % activeClip.duration;
      evalPhase = clipTime / activeClip.duration;
    } else {
      const speedMult = state === 'wake' && wakeFast ? 2.2 : 1;
      clipTime += dt * speedMult;
      evalPhase = activeClip.loop
        ? (clipTime % activeClip.duration) / activeClip.duration
        : clamp(clipTime / activeClip.duration, 0, 1);

      // Swat hit emission & combo chaining
      if (isSwatState(state) && activeSwatSide) {
        const hitAt = activeClip.hitAt ?? 0.4;
        if (!swatHitEmitted && evalPhase >= hitAt) {
          swatHitEmitted = true;
          emit('hit', {
            side: activeSwatSide,
            x: swatTargetScreenX,
            y: swatTargetScreenY,
          });
        }
        // If another swat was queued, chain briskly after follow-through
        if (queuedSwat && evalPhase >= 0.72) {
          const next = queuedSwat;
          queuedSwat = null;
          startSwat(next.side, next.x, next.y);
          evalPhase = 0;
        }
      }

      // One-shot clip completion
      if (!activeClip.loop && clipTime >= activeClip.duration) {
        if (isSwatState(state) && queuedSwat) {
          const next = queuedSwat;
          queuedSwat = null;
          startSwat(next.side, next.x, next.y);
          evalPhase = 0;
        } else {
          const nextClip: ClipName =
            activeClip.next ??
            (loading ? 'loading' : speed > CONTROLLER_TUNING.walkEnterSpeed ? 'walk' : 'idle');
          transitionTo(nextClip, 0.16);
          evalPhase = 0;
        }
      }
    }

    // 4. Evaluate base clip pose
    let localPose: CatPoseData =
      state === 'stretch'
        ? computeStretchPose(evalPhase, gripHeight)
        : getClipPose(state, evalPhase, heading);

    // Stride stretching for walk / run
    if (state === 'walk' || state === 'run') {
      const stride = state === 'run' ? STRIDE_LENGTHS.run : STRIDE_LENGTHS.walk;
      const nominalSpeed = stride / CLIPS[state].duration;
      const stretchScale = clamp(speed / nominalSpeed, 0.72, 1.28);
      for (const leg of LEG_NAMES) {
        localPose[leg].z = restPose[leg].z + (localPose[leg].z - restPose[leg].z) * stretchScale;
      }
    }

    // 5. Secondary spring inertia (body/head/ear acceleration lean + angular velocity tail whip)
    if (!reducedMotion && dt > 1e-4) {
      const accWx = clamp((velWx - prevVelWx) / dt, -1400, 1400);
      const accWz = clamp((velWz - prevVelWz) / dt, -1400, 1400);
      const localAcc = worldToLocalXZ(accWx, accWz, heading);

      const targetPitch = clamp(-localAcc.z * 0.00018, -0.14, 0.14);
      const targetRoll = clamp(localAcc.x * 0.00022 - yawVel * 0.04, -0.18, 0.18);
      const targetTailWhip = clamp(-yawVel * 0.24, -0.85, 0.85);

      const leanPitch = stepCriticallyDamped(leanPitchSpring, targetPitch, 10, dt);
      const bankRoll = stepCriticallyDamped(bankRollSpring, targetRoll, 11, dt);
      const tailWhip = stepCriticallyDamped(tailWhipSpring, targetTailWhip, 8, dt);

      const inertiaWeight =
        state === 'sleep' || state === 'roll' || state === 'spinFall' ? 0.1 : 1;

      localPose.root.pitch += leanPitch * inertiaWeight;
      localPose.root.roll += bankRoll * inertiaWeight;
      localPose.chest.roll += bankRoll * 0.4 * inertiaWeight;
      localPose.head.roll -= bankRoll * 0.35 * inertiaWeight;

      const speedEarPin = clamp(speed / 420, 0, 0.25) * inertiaWeight;
      localPose.earL.pitch -= speedEarPin;
      localPose.earR.pitch -= speedEarPin;

      localPose.tail.side += tailWhip * inertiaWeight;
      localPose.tail.curlSide += tailWhip * 0.5 * inertiaWeight;
    }

    // 6. Gaze tracking (head yaw + eye lookX / lookY)
    const gazeWeight =
      state === 'sleep' || state === 'spinFall' || state === 'roll'
        ? 0
        : state === 'loading' || state === 'purr360'
          ? 0.25
          : 1;

    let targetGazeYaw = 0;
    let targetLookX = 0;
    let targetLookY = 0;

    if (gazeWeight > 0 && pointerPresent && distToTarget > 4) {
      const angleToTarget = Math.atan2(dxToTarget, dzToTarget);
      const relYaw = wrapAngle(angleToTarget - heading);
      targetGazeYaw = clamp(relYaw * 0.55, -0.52, 0.52) * gazeWeight;
      targetLookX = clamp(relYaw / 1.15, -1, 1) * gazeWeight;
      const screenCat = worldToScreen(catWx, catWz);
      targetLookY = clamp((screenCat.y - targetScreenY) / 180, -0.6, 0.6) * gazeWeight;
    }

    const gYaw = stepCriticallyDamped(gazeYawSpring, targetGazeYaw, 12, dt);
    const gLookX = stepCriticallyDamped(gazeLookXSpring, targetLookX, 14, dt);
    const gLookY = stepCriticallyDamped(gazeLookYSpring, targetLookY, 14, dt);

    localPose.head.yaw += gYaw;
    localPose.eyes.lookX = clamp(localPose.eyes.lookX + gLookX * 0.65, -1, 1);
    localPose.eyes.lookY = clamp(localPose.eyes.lookY + gLookY * 0.5, -1, 1);

    // 7. 4-foot IK foot-locking step planner (prevents foot skating during idle/turns)
    const useFootLocking =
      state === 'idle' && speed < CONTROLLER_TUNING.walkExitSpeed;

    if (useFootLocking) {
      // Check which diagonal group is currently stepping so adjacent feet alternate cleanly
      let group0Stepping = false;
      let group1Stepping = false;
      for (const leg of LEG_NAMES) {
        if (footLocks[leg].stepping) {
          if (LEG_DIAGONAL_GROUP[leg] === 0) group0Stepping = true;
          else group1Stepping = true;
        }
      }

      for (const leg of LEG_NAMES) {
        const fl = footLocks[leg];
        const anchor = LEG_LOCAL_ANCHORS[leg];
        const idealWorldOff = localToWorldXZ(anchor.x, anchor.z, heading);
        const idealWx = catWx + idealWorldOff.x;
        const idealWz = catWz + idealWorldOff.z;

        if (fl.stepping) {
          fl.stepT += dt / CONTROLLER_TUNING.stepDuration;
          if (fl.stepT >= 1) {
            fl.stepping = false;
            fl.stepT = 0;
            fl.plantedWx = fl.toWx;
            fl.plantedWz = fl.toWz;
            emit('step', { leg, speed: Math.max(speed, Math.abs(yawVel) * 20) });
          } else {
            const ease = quinticEase(fl.stepT);
            const curWx = lerp(fl.fromWx, fl.toWx, ease);
            const curWz = lerp(fl.fromWz, fl.toWz, ease);
            const errLocal = worldToLocalXZ(curWx - idealWx, curWz - idealWz, heading);
            const arc = Math.sin(fl.stepT * Math.PI);
            localPose[leg].x += clamp(
              errLocal.x,
              -CONTROLLER_TUNING.stepMaxCorrection,
              CONTROLLER_TUNING.stepMaxCorrection
            );
            localPose[leg].z += clamp(
              errLocal.z,
              -CONTROLLER_TUNING.stepMaxCorrection,
              CONTROLLER_TUNING.stepMaxCorrection
            );
            localPose[leg].y += CONTROLLER_TUNING.stepHeight * arc;
            localPose[leg].curl += 0.45 * arc;
          }
        } else {
          const slipDist = Math.hypot(idealWx - fl.plantedWx, idealWz - fl.plantedWz);
          const group = LEG_DIAGONAL_GROUP[leg];
          const otherGroupStepping = group === 0 ? group1Stepping : group0Stepping;

          if (slipDist > CONTROLLER_TUNING.stepLockThreshold && !otherGroupStepping) {
            fl.stepping = true;
            fl.stepT = 0;
            fl.fromWx = fl.plantedWx;
            fl.fromWz = fl.plantedWz;
            // Lead target slightly into turn direction
            const leadHeading = heading + clamp(yawVel * 0.12, -0.35, 0.35);
            const leadOff = localToWorldXZ(anchor.x, anchor.z, leadHeading);
            fl.toWx = catWx + leadOff.x;
            fl.toWz = catWz + leadOff.z;
            if (group === 0) group0Stepping = true;
            else group1Stepping = true;
          } else {
            const errLocal = worldToLocalXZ(
              fl.plantedWx - idealWx,
              fl.plantedWz - idealWz,
              heading
            );
            localPose[leg].x += clamp(
              errLocal.x,
              -CONTROLLER_TUNING.stepMaxCorrection,
              CONTROLLER_TUNING.stepMaxCorrection
            );
            localPose[leg].z += clamp(
              errLocal.z,
              -CONTROLLER_TUNING.stepMaxCorrection,
              CONTROLLER_TUNING.stepMaxCorrection
            );
          }
        }
      }
    } else {
      syncFootLocksToCurrent();
    }

    // 8. C2 quintic Hermite pose crossfade on clip switches
    if (crossfadeFromPose && crossfadeDuration > 1e-4) {
      crossfadeElapsed += dt;
      const u = clamp(crossfadeElapsed / crossfadeDuration, 0, 1);
      if (u < 1) {
        const alpha = quinticEase(u);
        const blended = lerpPose(crossfadeFromPose, localPose, alpha);
        // Shortest-arc blend on local yaw/head.yaw when not mid-spin
        if (state !== 'spinFall' && state !== 'purr360') {
          blended.root.yaw =
            crossfadeFromPose.root.yaw +
            wrapAngle(localPose.root.yaw - crossfadeFromPose.root.yaw) * alpha;
          blended.head.yaw =
            crossfadeFromPose.head.yaw +
            wrapAngle(localPose.head.yaw - crossfadeFromPose.head.yaw) * alpha;
        }
        localPose = blended;
      } else {
        crossfadeFromPose = null;
      }
    }

    lastLocalPose = clonePose(localPose);

    // 9. Composable meow overlay (applies on top of any active pose)
    let outputPose = clonePose(localPose);
    if (meowActive) {
      meowElapsed += dt;
      const meowU = meowElapsed / MEOW_TIMING.duration;
      if (meowU >= 1) {
        meowActive = false;
      } else if (state !== 'meow') {
        outputPose = applyMeowOverlay(outputPose, meowU, meowLoudness);
      }
    }

    // 10. Compose world heading into final output pose
    outputPose.root.yaw = heading + outputPose.root.yaw;

    const screenPos = worldToScreen(catWx, catWz);
    const gripSnapshot =
      gripActive || gripAmount > 0.01
        ? {
            x: targetScreenX,
            y: targetScreenY,
            gripAmount,
            active: gripActive,
          }
        : null;

    return {
      pose: outputPose,
      x: screenPos.x,
      y: screenPos.y,
      scale,
      state,
      heading,
      speed,
      hotspot: { x: targetScreenX, y: targetScreenY },
      grip: gripSnapshot,
      distanceFromTarget: Math.hypot(targetWx - catWx, targetWz - catWz),
    };
  }

  // ==========================================================================
  // DOM / Window Event Attachment
  // ==========================================================================

  function attach(
    target?: Window,
    attachOptions?: { touchLift?: number }
  ): () => void {
    const win = target ?? (typeof window !== 'undefined' ? window : undefined);
    if (!win) {
      return () => {};
    }

    const touchLift = attachOptions?.touchLift ?? 36;
    const doc = win.document;

    if (typeof win.innerWidth === 'number' && typeof win.innerHeight === 'number') {
      setBounds(win.innerWidth, win.innerHeight);
    }

    let lastWheelMs = 0;
    let lastScrollX = win.scrollX ?? 0;
    let lastScrollY = win.scrollY ?? 0;

    // Touch gesture tracking
    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartMs = 0;
    let touchMoved = false;
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let twoFingerMidX = 0;
    let twoFingerMidY = 0;
    let twoFingerActive = false;

    const clearLongPress = () => {
      if (longPressTimer !== null) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const onResize = () => {
      setBounds(win.innerWidth, win.innerHeight);
    };

    const onMouseMove = (e: MouseEvent) => {
      pointerMove(e.clientX, e.clientY, e.timeStamp || nowMsFallback());
    };

    const onMouseDown = (e: MouseEvent) => {
      const ts = e.timeStamp || nowMsFallback();
      const side: PawSide =
        e.button === 2
          ? 'right'
          : e.button === 1 || e.shiftKey
            ? 'both'
            : 'left';
      press(side, e.clientX, e.clientY, ts);
    };

    const onTouchStart = (e: TouchEvent) => {
      const ts = e.timeStamp || nowMsFallback();
      clearLongPress();
      const count = e.touches.length;

      if (count >= 3) {
        twoFingerActive = false;
        let avgX = 0;
        let avgY = 0;
        for (let i = 0; i < count; i++) {
          avgX += e.touches[i].clientX;
          avgY += e.touches[i].clientY;
        }
        avgX /= count;
        avgY /= count;
        press('both', avgX, avgY - touchLift, ts);
        return;
      }

      if (count === 2) {
        twoFingerActive = true;
        twoFingerMidX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        twoFingerMidY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
        return;
      }

      if (count === 1) {
        twoFingerActive = false;
        const t = e.touches[0];
        touchStartX = t.clientX;
        touchStartY = t.clientY;
        touchStartMs = ts;
        touchMoved = false;
        pointerMove(t.clientX, t.clientY - touchLift, ts);

        longPressTimer = setTimeout(() => {
          longPressTimer = null;
          if (!touchMoved) {
            grab({ height: 1 });
          }
        }, 420);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const ts = e.timeStamp || nowMsFallback();
      const count = e.touches.length;

      if (count === 2 && twoFingerActive) {
        const midX = (e.touches[0].clientX + e.touches[1].clientX) * 0.5;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) * 0.5;
        const dx = midX - twoFingerMidX;
        const dy = midY - twoFingerMidY;
        twoFingerMidX = midX;
        twoFingerMidY = midY;
        scroll(-dx * 2.2, -dy * 2.2, ts);
        return;
      }

      if (count === 1) {
        const t = e.touches[0];
        const moveDist = Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY);
        if (moveDist > 10) {
          touchMoved = true;
          clearLongPress();
        }
        pointerMove(t.clientX, t.clientY - touchLift, ts);
        if (gripActive) {
          grab({ dy: touchStartY - t.clientY });
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const ts = e.timeStamp || nowMsFallback();
      clearLongPress();

      if (e.touches.length < 2) {
        twoFingerActive = false;
      }

      if (e.touches.length === 0) {
        if (gripActive) {
          drop();
        } else if (!touchMoved && ts - touchStartMs < 260) {
          press('left', touchStartX, touchStartY - touchLift, ts);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      const ts = e.timeStamp || nowMsFallback();
      lastWheelMs = ts;
      scroll(e.deltaX, e.deltaY, ts);
    };

    const onScroll = () => {
      const ts = nowMsFallback();
      const sx = win.scrollX ?? 0;
      const sy = win.scrollY ?? 0;
      const dx = sx - lastScrollX;
      const dy = sy - lastScrollY;
      lastScrollX = sx;
      lastScrollY = sy;
      // Avoid double-impulse right after wheel event
      if (ts - lastWheelMs > 60 && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
        scroll(dx, dy, ts);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'AudioVolumeUp':
        case 'VolumeUp':
          meow(1.0);
          break;
        case 'AudioVolumeDown':
        case 'VolumeDown':
          meow(0.45);
          break;
        case 'AudioVolumeMute':
        case 'VolumeMute':
          meow(0.25);
          break;
        default:
          break;
      }
    };

    const onPointerLeave = () => {
      pointerLeave();
    };

    const onBlur = () => {
      clearLongPress();
      drop();
      pointerLeave();
    };

    const onVisibilityChange = () => {
      if (doc && doc.hidden) {
        clearLongPress();
        drop();
        pointerLeave();
      }
    };

    win.addEventListener('resize', onResize, { passive: true });
    win.addEventListener('mousemove', onMouseMove, { passive: true });
    win.addEventListener('mousedown', onMouseDown, { passive: true });
    win.addEventListener('touchstart', onTouchStart, { passive: true });
    win.addEventListener('touchmove', onTouchMove, { passive: true });
    win.addEventListener('touchend', onTouchEnd, { passive: true });
    win.addEventListener('touchcancel', onTouchEnd, { passive: true });
    win.addEventListener('wheel', onWheel, { passive: true });
    win.addEventListener('scroll', onScroll, { passive: true });
    win.addEventListener('keydown', onKeyDown, { passive: true });
    win.addEventListener('pointerleave', onPointerLeave, { passive: true });
    win.addEventListener('blur', onBlur);
    if (doc) {
      doc.addEventListener('mouseleave', onPointerLeave, { passive: true });
      doc.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      clearLongPress();
      win.removeEventListener('resize', onResize);
      win.removeEventListener('mousemove', onMouseMove);
      win.removeEventListener('mousedown', onMouseDown);
      win.removeEventListener('touchstart', onTouchStart);
      win.removeEventListener('touchmove', onTouchMove);
      win.removeEventListener('touchend', onTouchEnd);
      win.removeEventListener('touchcancel', onTouchEnd);
      win.removeEventListener('wheel', onWheel);
      win.removeEventListener('scroll', onScroll);
      win.removeEventListener('keydown', onKeyDown);
      win.removeEventListener('pointerleave', onPointerLeave);
      win.removeEventListener('blur', onBlur);
      if (doc) {
        doc.removeEventListener('mouseleave', onPointerLeave);
        doc.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }

  return {
    pointerMove,
    pointerLeave,
    press,
    scroll,
    meow,
    grab,
    drop,
    trigger,
    update,
    setLoading,
    setBounds,
    setScale,
    setReducedMotion,
    on,
    attach,
    get state() {
      return state;
    },
    get heading() {
      return heading;
    },
  };
}
