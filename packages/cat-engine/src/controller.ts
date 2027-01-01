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
import { SIN_ELEV, TAU, clamp, lerp, projectPoint, smoothstep, wrapAngle } from './math.js';
import { clonePose, createRestPose, lerpPose } from './pose.js';
import { solveSkeleton } from './skeleton.js';
import {
  CLIPS,
  MEOW_TIMING,
  STRIDE_LENGTHS,
  applyMeowOverlay,
  computeStretchPose,
  getClipPose,
} from './clips.js';

export const CONTROLLER_TUNING = {
  pawReach: 44,
  standoffDistance: 42,
  deadzone: 3,
  backingThreshold: 14,
  backingSpeed: 115,
  dashDistance: 170,
  dashMaxSpeed: 1650,
  maxFollowSpeed: 840,
  followStiffness: 20.0,
  dashStiffness: 30.0,
  tow: 0.014,
  towMax: 44,
  backLag: 0.034,
  pounceMinDistPx: 75,
  pounceMaxDistPx: 360,
  pounceTriggerDistPx: 235,
  pounceMinDuration: 0.2,
  pounceMaxDuration: 0.3,
  swatNearMaxSpeed: 540,
  walkEnterSpeed: 14,
  walkExitSpeed: 6,
  runEnterSpeed: 155,
  runExitSpeed: 100,
  walkOn: 14,
  walkOff: 6,
  runOn: 155,
  runOff: 100,
  walkRate: 4.2,
  runRate: 5.6,
  yawStiffness: 28.0,
  turn: 28,
  turnMax: 24,
  yawHysteresisRad: 0.3,
  crossfadeNormal: 0.09,
  crossfadeFast: 0.055,
  crossfadeGentle: 0.13,
  faceCameraDelay: 1.8,
  sitDelay: 5.2,
  lieDownDelay: 13.5,
  wakePx: 3,
  briskWakeSpeed: 135,
  briskWakeJump: 55,
  rollImpulseScale: 0.011,
  rollTriggerVelocity: 0.45,
  rollMaxVelocity: 5.2,
  rollFriction: 2.5,
  rollStopThreshold: 0.3,
  shakeCooldownMs: 2200,
  petCooldownMs: 2000,
  stepLockThreshold: 6.5,
  stepDuration: 0.13,
  stepHeight: 5.4,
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
    this.windowMs = options.windowMs ?? 550;
    this.shakeCooldownMs = options.shakeCooldownMs ?? CONTROLLER_TUNING.shakeCooldownMs;
    this.petCooldownMs = options.petCooldownMs ?? CONTROLLER_TUNING.petCooldownMs;
    this.minReversalsShake = options.minReversalsShake ?? 4;
    this.minReversalsPet = options.minReversalsPet ?? 3;
    this.shakePeakSpeed = options.shakePeakSpeed ?? 1150;
    this.shakeMinPath = options.shakeMinPath ?? 200;
    this.petMinAvgSpeed = options.petMinAvgSpeed ?? 100;
    this.petMaxAvgSpeed = options.petMaxAvgSpeed ?? 950;
    this.petMaxPeakSpeed = options.petMaxPeakSpeed ?? 1120;
    this.petMinSpan = options.petMinSpan ?? 20;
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

function stepUnderdampedSpring(
  spring: Spring1D,
  target: number,
  omega: number,
  zeta: number,
  dt: number
): number {
  const steps = Math.max(1, Math.ceil(dt / 0.02));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const accel = omega * omega * (target - spring.value) - 2 * zeta * omega * spring.velocity;
    spring.velocity += accel * h;
    spring.value += spring.velocity * h;
    spring.value = clamp(spring.value, -0.14, 0.14);
  }
  return spring.value;
}

function stepCriticallyDampedAngle(
  current: number,
  velocity: number,
  target: number,
  omega: number,
  dt: number,
  lastTurnSign: number,
  hysteresisRad: number,
  maxSpeed: number = CONTROLLER_TUNING.turnMax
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
  const nextVel = clamp((velocity - omega * temp) * exp, -maxSpeed, maxSpeed);
  const deltaAngle = clamp(diff + (change + temp) * exp, -maxSpeed * dt, maxSpeed * dt);
  const nextAngle = wrapAngle(current + deltaAngle);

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
  legBL: 0.36,
  legFL: 0.61,
  legBR: 0.86,
  legFR: 0.11,
};

const RUN_TOUCHDOWN_PHASES: Record<LegName, number> = {
  legBL: 0.25,
  legBR: 0.37,
  legFL: 0.73,
  legFR: 0.85,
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
  let smoothedSpeed = 0;
  let runBlend = 0;
  let prevSpeed = 0;
  let idleTimer = 0;
  let loading = false;
  let wakeFast = false;

  // Swat, pounce leap & chaining state
  let activeSwatSide: PawSide | null = null;
  let swatHitEmitted = false;
  let swatTargetWx = catWx;
  let swatTargetWz = catWz;
  let swatTargetScreenX = initScreenX;
  let swatTargetScreenY = initScreenY;
  let swatAimYaw = heading;
  let queuedSwat: { side: PawSide; x: number; y: number } | null = null;

  // Parabolic pounce-to-swat state (replaces jarring teleportation on mid/far clicks)
  let pounceActive = false;
  let pounceElapsed = 0;
  let pounceDuration = 0.24;
  let pounceFromWx = catWx;
  let pounceFromWz = catWz;
  let pounceToWx = catWx;
  let pounceToWz = catWz;
  let pounceArcHeight = 24;
  let pendingPounce: { side: PawSide; x: number; y: number; createdAtMs: number } | null = null;

  /**
   * Builds a lively anticipation crouch -> parabolic airborne leap -> paw-extended dive pose
   * for mid/far clicks so the companion leaps cleanly to the click spot instead of teleporting.
   */
  function buildPouncePose(
    side: PawSide,
    u: number,
    arcHeight: number,
    clip: ClipName,
    aimHeading: number
  ): CatPoseData {
    const t = clamp(u, 0, 1);
    const pose = createRestPose();
    const crouchEnd = 0.22;

    if (t < crouchEnd) {
      const c = smoothstep(0, 1, t / crouchEnd);
      pose.root.y = 0;
      pose.root.pitch = 0.14 * c;
      pose.root.squash = 0.16 * c;
      pose.pelvis.y -= 4.8 * c;
      pose.chest.y -= 6.2 * c;
      pose.head.y -= 5.4 * c;
      pose.head.pitch -= 0.16 * c;
      pose.earL.pitch = -0.22 * c;
      pose.earR.pitch = -0.22 * c;
      pose.legFL.z -= 3.2 * c;
      pose.legFR.z -= 3.2 * c;
      pose.legFL.curl = 0.42 * c;
      pose.legFR.curl = 0.42 * c;
      pose.legBL.z += 3.2 * c;
      pose.legBR.z += 3.2 * c;
      pose.legBL.curl = 0.52 * c;
      pose.legBR.curl = 0.52 * c;
      pose.tail.lift = -0.14 * c;
      pose.tail.wave = 0.35 * c;
      pose.tail.phase = t * TAU * 4;
      pose.eyes.open = 1.16;
      pose.eyes.derp = 0.22 * c;
      pose.fx.blush = 0.32 * c;
      return pose;
    }

    const airU = (t - crouchEnd) / (1 - crouchEnd);
    const arc = Math.sin(airU * Math.PI);
    const reachPhase = smoothstep(0.18, 0.92, airU);

    pose.root.y = arc * arcHeight;
    pose.root.pitch = lerp(-0.34, 0.22, smoothstep(0.04, 0.92, airU));
    pose.root.squash = -0.15 * arc + 0.11 * smoothstep(0.84, 1.0, airU);
    pose.chest.y += 2.4 * arc;
    pose.head.pitch = lerp(-0.2, 0.15, airU);
    pose.earL.pitch = -0.34 * arc;
    pose.earR.pitch = -0.34 * arc;
    pose.earL.splay = 0.22 * arc;
    pose.earR.splay = 0.22 * arc;

    // Extend the striking paw(s) toward the landing click point while trailing hind legs gracefully
    if (side === 'left' || side === 'both') {
      pose.legFL.z += 19 * reachPhase;
      pose.legFL.y += 10.5 * arc + 1.8 * reachPhase;
      pose.legFL.x += (side === 'left' ? 3.0 : 0.8) * reachPhase;
      pose.legFL.curl = 0.18 * (1 - reachPhase);
    } else {
      pose.legFL.y += 7.5 * arc;
      pose.legFL.z -= 4.5 * arc;
      pose.legFL.curl = 0.65 * arc;
    }

    if (side === 'right' || side === 'both') {
      pose.legFR.z += 19 * reachPhase;
      pose.legFR.y += 10.5 * arc + 1.8 * reachPhase;
      pose.legFR.x -= (side === 'right' ? 3.0 : 0.8) * reachPhase;
      pose.legFR.curl = 0.18 * (1 - reachPhase);
    } else {
      pose.legFR.y += 7.5 * arc;
      pose.legFR.z -= 4.5 * arc;
      pose.legFR.curl = 0.65 * arc;
    }

    pose.legBL.z -= 13.5 * arc;
    pose.legBR.z -= 13.5 * arc;
    pose.legBL.y += 9.5 * arc;
    pose.legBR.y += 9.5 * arc;
    pose.legBL.curl = 0.28 * (1 - arc);
    pose.legBR.curl = 0.28 * (1 - arc);

    pose.tail.lift = 0.28 * arc;
    pose.tail.curlUp = 0.18 * arc;
    pose.eyes.open = 1.2;
    pose.eyes.derp = 0.34;
    pose.mouth.open = 0.22 * arc;
    pose.mouth.blep = 0.38 * arc;
    pose.fx.blush = 0.48;
    pose.shadow.scale = 1 - 0.38 * arc;
    pose.shadow.alpha = 1 - 0.42 * arc;

    // Smoothly blend the final 16% of landing directly into the swat impact pose (zero pop!)
    const hitBlend = smoothstep(0.84, 1.0, airU);
    if (hitBlend > 0.001) {
      const def = CLIPS[clip];
      const hitPose = def.pose(def.hitAt ?? 0.34, aimHeading);
      return lerpPose(pose, hitPose, hitBlend);
    }
    return pose;
  }

  function clampWorldToBounds(wx: number, wz: number): { x: number; z: number } {
    if (!bounds) return { x: wx, z: wz };
    const margin = CONTROLLER_TUNING.boundsMargin;
    const scr = worldToScreen(wx, wz);
    const cx = clamp(scr.x, margin, Math.max(margin, bounds.width - margin));
    const cy = clamp(scr.y, margin, Math.max(margin, bounds.height - margin));
    return screenToWorld(cx, cy);
  }

  function computeSwatIdealRoot(
    clip: ClipName,
    sx: number,
    sy: number,
    aimYaw: number
  ): { x: number; z: number } {
    const pawScreenOff = computeSwatPawScreenOffset(clip, aimYaw);
    const raw = screenToWorld(sx - pawScreenOff.x * scale, sy - pawScreenOff.y * scale);
    return clampWorldToBounds(raw.x, raw.z);
  }

  /**
   * Computes the exact projected screen-space offset (at scale = 1) from root (0,0,0)
   * to the striking paw tip at the clip's hitAt impact moment, accounting for 3D paw Y
   * elevation and root yaw/pitch/roll so the striking paw lands directly on the click point.
   */
  function computeSwatPawScreenOffset(clip: ClipName, yaw: number): Vec2 {
    const def = CLIPS[clip];
    const hitT = def.hitAt ?? 0.34;
    const pose = def.pose(hitT, yaw);
    pose.root.yaw += yaw;
    const skel = solveSkeleton(pose);
    if (clip === 'pawLeft') {
      const p = projectPoint(skel.legFL.toe);
      return { x: p.x, y: p.y };
    }
    if (clip === 'pawRight') {
      const p = projectPoint(skel.legFR.toe);
      return { x: p.x, y: p.y };
    }
    const pL = projectPoint(skel.legFL.toe);
    const pR = projectPoint(skel.legFR.toe);
    return { x: (pL.x + pR.x) * 0.5, y: (pL.y + pR.y) * 0.5 };
  }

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

  // Secondary spring inertia, jelly squash-and-stretch, close-up derp & gaze tracking
  const leanPitchSpring: Spring1D = { value: 0, velocity: 0 };
  const bankRollSpring: Spring1D = { value: 0, velocity: 0 };
  const tailWhipSpring: Spring1D = { value: 0, velocity: 0 };
  const squashSpring: Spring1D = { value: 0, velocity: 0 };
  const gazeYawSpring: Spring1D = { value: 0, velocity: 0 };
  const gazeLookXSpring: Spring1D = { value: 0, velocity: 0 };
  const gazeLookYSpring: Spring1D = { value: 0, velocity: 0 };
  let closeUpDerp = 0;

  function pulseJellySquash(impulse: number): void {
    if (reducedMotion) return;
    squashSpring.velocity = clamp(squashSpring.velocity + impulse, -4.5, 4.5);
  }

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
      pounceActive = false;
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
    const toClickX = w.x - catWx;
    const toClickZ = w.z - catWz;
    swatAimYaw = Math.hypot(toClickX, toClickZ) > 4 ? Math.atan2(toClickX, toClickZ) : heading;
    activeSwatSide = side;
    swatHitEmitted = false;
    idleTimer = 0;
    rollVelocity = 0;
    gripActive = false;
    gripUntilMs = null;

    const idealRoot = computeSwatIdealRoot(clip, sx, sy, swatAimYaw);
    const curScreen = worldToScreen(catWx, catWz);
    const idealScreen = worldToScreen(idealRoot.x, idealRoot.z);
    const errScreenDist = Math.hypot(idealScreen.x - curScreen.x, idealScreen.y - curScreen.y);

    if (!reducedMotion && errScreenDist > CONTROLLER_TUNING.pounceMinDistPx) {
      // Mid-range click: lively crouch -> parabolic pounce leap -> exact impact swat!
      pounceActive = true;
      pounceElapsed = 0;
      pounceDuration = clamp(
        0.16 + errScreenDist / 1600,
        CONTROLLER_TUNING.pounceMinDuration,
        CONTROLLER_TUNING.pounceMaxDuration
      );
      pounceFromWx = catWx;
      pounceFromWz = catWz;
      pounceToWx = idealRoot.x;
      pounceToWz = idealRoot.z;
      pounceArcHeight = clamp((errScreenDist / Math.max(0.35, scale)) * 0.22, 18, 46);
    } else {
      pounceActive = false;
    }

    const prev = state;
    crossfadeFromPose = clonePose(lastLocalPose);
    crossfadeElapsed = 0;
    crossfadeDuration = CONTROLLER_TUNING.crossfadeFast;
    state = clip;
    clipTime = 0;
    pulseJellySquash(pounceActive ? 1.0 : 1.4);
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

    if (jumpWorld > 1.2) {
      idleTimer = 0;
    }

    // Snappy wake from sleep or lieDown on motion (fast hop on brisk motion)
    if ((state === 'sleep' || state === 'lieDown') && jumpWorld > CONTROLLER_TUNING.wakePx) {
      const brisk =
        pointerWorldSpeed >= CONTROLLER_TUNING.briskWakeSpeed ||
        jumpWorld >= CONTROLLER_TUNING.briskWakeJump;
      transitionTo('wake', brisk ? 0.06 : 0.11);
      pulseJellySquash(-1.5);
      if (brisk) {
        wakeFast = true;
        // Skip straight past the slow stretch into the brisk shake/stand recovery
        clipTime = CLIPS.wake.duration * 0.6;
      }
      return;
    }

    if (state === 'sit' && jumpWorld > 5) {
      transitionTo('idle', 0.09);
      pulseJellySquash(-0.9);
    }

    // Gesture classification (petting -> purr360, vigorous shake -> spinFall)
    if (!gripActive && !loading && !isSwatState(state) && state !== 'spinFall' && state !== 'purr360') {
      const gesture = shakeDetector.sample(x, y, ts);
      if (gesture === 'spinFall') {
        if (!reducedMotion) {
          transitionTo('spinFall', 0.07);
          pulseJellySquash(1.6);
        } else {
          transitionTo('purr360', 0.09);
        }
      } else if (gesture === 'purr360') {
        transitionTo('purr360', 0.09);
        pulseJellySquash(-1.2);
      }
    }
  }

  function pointerLeave(): void {
    pointerPresent = false;
    shakeDetector.reset();
  }

  function press(side: PawSide, x?: number, y?: number, timestampMs?: number): void {
    const ts = timestampMs ?? nowMsFallback();
    const sx = x ?? targetScreenX;
    const sy = y ?? targetScreenY;
    if (x !== undefined && y !== undefined) {
      targetScreenX = sx;
      targetScreenY = sy;
      const w = screenToWorld(sx, sy);
      targetWx = w.x;
      targetWz = w.z;
      pointerPresent = true;
      lastPointerMoveMs = ts;
    }

    if (isSwatState(state)) {
      // Queue one follow-up swat for smooth combo chaining
      queuedSwat = { side, x: sx, y: sy };
      return;
    }

    queuedSwat = null;

    // Check screen distance to ideal strike spot:
    // - Near (<= 75px): instant nimble 1-step swat
    // - Mid (75..360px): immediate parabolic pounce leap into impact swat
    // - Far (> 360px): brisk run approach, then parabolic pounce leap into impact swat (zero teleport!)
    const clip: ClipName =
      side === 'left' ? 'pawLeft' : side === 'right' ? 'pawRight' : 'pawBoth';
    const w = screenToWorld(sx, sy);
    const toClickX = w.x - catWx;
    const toClickZ = w.z - catWz;
    const aimYaw = Math.hypot(toClickX, toClickZ) > 4 ? Math.atan2(toClickX, toClickZ) : heading;
    const idealRoot = computeSwatIdealRoot(clip, sx, sy, aimYaw);
    const curScreen = worldToScreen(catWx, catWz);
    const idealScreen = worldToScreen(idealRoot.x, idealRoot.z);
    const errScreenDist = Math.hypot(idealScreen.x - curScreen.x, idealScreen.y - curScreen.y);

    if (!reducedMotion && errScreenDist > CONTROLLER_TUNING.pounceMaxDistPx) {
      pendingPounce = { side, x: sx, y: sy, createdAtMs: ts };
      idleTimer = 0;
      rollVelocity = 0;
      gripActive = false;
      gripUntilMs = null;
      if (state === 'sleep' || state === 'lieDown' || state === 'sit' || state === 'wake') {
        transitionTo('idle', 0.06);
      }
      return;
    }

    pendingPounce = null;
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
      transitionTo('roll', CONTROLLER_TUNING.crossfadeFast);
      pulseJellySquash(1.5);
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
    pulseJellySquash(-1.1 * loud);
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
      transitionTo('stretch', 0.09);
      pulseJellySquash(-1.3);
    }
    return true;
  }

  function drop(): void {
    if (!gripActive && state !== 'stretch') return;
    gripActive = false;
    gripUntilMs = null;
    if (state === 'stretch') {
      transitionTo('idle', 0.11);
      pulseJellySquash(1.8);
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
      transitionTo('loading', 0.1);
    } else if (state === 'loading') {
      transitionTo('idle', 0.1);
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
    pounceActive = false;
    pendingPounce = null;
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

    const invScale = clamp(1 / scale, 0.75, 4.0);

    // Handle far-click run-up -> pounce transition (zero teleport!)
    if (pendingPounce && !isSwatState(state)) {
      const elapsedMs = ts - pendingPounce.createdAtMs;
      const pointerDrift = Math.hypot(
        targetScreenX - pendingPounce.x,
        targetScreenY - pendingPounce.y
      );
      if (elapsedMs > 1200 || pointerDrift > 220 || gripActive || loading) {
        pendingPounce = null;
      } else {
        const clip: ClipName =
          pendingPounce.side === 'left'
            ? 'pawLeft'
            : pendingPounce.side === 'right'
              ? 'pawRight'
              : 'pawBoth';
        const pw = screenToWorld(pendingPounce.x, pendingPounce.y);
        const toX = pw.x - catWx;
        const toZ = pw.z - catWz;
        const aimYaw = Math.hypot(toX, toZ) > 4 ? Math.atan2(toX, toZ) : heading;
        const idealRoot = computeSwatIdealRoot(clip, pendingPounce.x, pendingPounce.y, aimYaw);
        const curScr = worldToScreen(catWx, catWz);
        const idealScr = worldToScreen(idealRoot.x, idealRoot.z);
        const errScr = Math.hypot(idealScr.x - curScr.x, idealScr.y - curScr.y);

        if (errScr <= CONTROLLER_TUNING.pounceTriggerDistPx || elapsedMs > 850) {
          const pp = pendingPounce;
          pendingPounce = null;
          startSwat(pp.side, pp.x, pp.y);
        }
      }
    }

    if (isSwatState(state) && activeSwatSide) {
      const clipDef = CLIPS[state];

      const yawStep = stepCriticallyDampedAngle(
        heading,
        yawVel,
        swatAimYaw,
        CONTROLLER_TUNING.yawStiffness * 2.6,
        dt,
        lastTurnSign,
        CONTROLLER_TUNING.yawHysteresisRad,
        CONTROLLER_TUNING.turnMax * 2.4
      );
      heading = yawStep.angle;
      yawVel = yawStep.velocity;
      lastTurnSign = yawStep.turnSign;

      if (pounceActive) {
        // Smooth parabolic pounce leap (crouch anticipation -> airborne flight -> exact landing)
        pounceElapsed += dt;
        const u = clamp(pounceElapsed / pounceDuration, 0, 1);
        const crouchEnd = 0.22;
        const prevX = catWx;
        const prevZ = catWz;

        if (u < crouchEnd) {
          // Subtle coil-back anticipation during crouch
          const coil = smoothstep(0, 1, u / crouchEnd);
          const back = localToWorldXZ(0, -2.5 * coil, swatAimYaw);
          catWx = pounceFromWx + back.x;
          catWz = pounceFromWz + back.z;
        } else {
          // Smooth eased horizontal flight along the parabolic arc
          const airU = (u - crouchEnd) / (1 - crouchEnd);
          const horizT = smoothstep(0, 1, airU);
          const startX = pounceFromWx + localToWorldXZ(0, -2.5, swatAimYaw).x;
          const startZ = pounceFromWz + localToWorldXZ(0, -2.5, swatAimYaw).z;
          // Refresh landing spot for final heading accuracy while keeping trajectory continuous
          const exactLand = computeSwatIdealRoot(state, swatTargetScreenX, swatTargetScreenY, heading);
          pounceToWx = lerp(pounceToWx, exactLand.x, 0.35);
          pounceToWz = lerp(pounceToWz, exactLand.z, 0.35);
          catWx = lerp(startX, pounceToWx, horizT);
          catWz = lerp(startZ, pounceToWz, horizT);
        }

        velWx = dt > 1e-4 ? (catWx - prevX) / dt : 0;
        velWz = dt > 1e-4 ? (catWz - prevZ) / dt : 0;

        if (pounceElapsed >= pounceDuration) {
          pounceActive = false;
          const finalLand = computeSwatIdealRoot(state, swatTargetScreenX, swatTargetScreenY, heading);
          catWx = finalLand.x;
          catWz = finalLand.z;
          velWx *= 0.2;
          velWz *= 0.2;
          // Land directly onto the impact frame so paw slap + impact sparks trigger on touchdown!
          clipTime = (clipDef.hitAt ?? 0.34) * clipDef.duration;
          crossfadeFromPose = null;
          pulseJellySquash(2.4);
        }
      } else {
        // Near-range nimble 1-step swat alignment (capped speed -> zero teleport feel!)
        const idealRootW = computeSwatIdealRoot(state, swatTargetScreenX, swatTargetScreenY, heading);
        const errX = idealRootW.x - catWx;
        const errZ = idealRootW.z - catWz;
        const errDist = Math.hypot(errX, errZ);

        if (errDist > 0.35) {
          const pull = 1 - Math.exp(-18 * dt);
          const maxStep = CONTROLLER_TUNING.swatNearMaxSpeed * invScale * dt;
          const stepLen = Math.min(errDist, Math.min(errDist * pull * 1.45, maxStep));
          const invErr = 1 / errDist;
          const stepX = errX * invErr * stepLen;
          const stepZ = errZ * invErr * stepLen;
          catWx += stepX;
          catWz += stepZ;
          velWx = dt > 1e-4 ? stepX / dt : 0;
          velWz = dt > 1e-4 ? stepZ / dt : 0;
        } else {
          velWx *= Math.exp(-22 * dt);
          velWz *= Math.exp(-22 * dt);
        }
      }
    } else if (canTranslate && state !== 'roll' && state !== 'wake') {
      let desiredWx = catWx;
      let desiredWz = catWz;
      let stiffness: number = CONTROLLER_TUNING.followStiffness;
      let maxSpeed: number = CONTROLLER_TUNING.maxFollowSpeed * invScale;
      let lagTau: number = CONTROLLER_TUNING.tow;

      if (pendingPounce) {
        // Sprint briskly toward the far click's pounce launch zone with natural run motion
        const pw = screenToWorld(pendingPounce.x, pendingPounce.y);
        desiredWx = pw.x;
        desiredWz = pw.z;
        stiffness = CONTROLLER_TUNING.dashStiffness;
        maxSpeed = CONTROLLER_TUNING.dashMaxSpeed * invScale;
      } else if (distToTarget > CONTROLLER_TUNING.standoffDistance + CONTROLLER_TUNING.deadzone) {
        // Snappy tow follow keeping cat at paw reach behind cursor hotspot
        const ux = dxToTarget / distToTarget;
        const uz = dzToTarget / distToTarget;
        desiredWx = targetWx - ux * CONTROLLER_TUNING.standoffDistance;
        desiredWz = targetWz - uz * CONTROLLER_TUNING.standoffDistance;

        if (distToTarget > CONTROLLER_TUNING.dashDistance * invScale) {
          stiffness = CONTROLLER_TUNING.dashStiffness;
          maxSpeed = CONTROLLER_TUNING.dashMaxSpeed * invScale;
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
        lagTau = CONTROLLER_TUNING.backLag;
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

      const blend = 1 - Math.exp(-dt / Math.max(0.004, lagTau));
      velWx = lerp(velWx, clampedVx, blend);
      velWz = lerp(velWz, clampedVz, blend);
      let stepX = velWx * dt;
      let stepZ = velWz * dt;
      const stepLen = Math.hypot(stepX, stepZ);
      const maxTowStep = CONTROLLER_TUNING.towMax * invScale;
      if (stepLen > maxTowStep && stepLen > 1e-4) {
        const s = maxTowStep / stepLen;
        stepX *= s;
        stepZ *= s;
      }
      catWx += stepX;
      catWz += stepZ;
    } else if (state === 'roll') {
      // Gentle forward travel along roll direction
      const rollTravel = clamp(rollVelocity * 55, -240, 240);
      const fwd = localToWorldXZ(0, rollTravel, heading);
      velWx = lerp(velWx, fwd.x, 1 - Math.exp(-14 * dt));
      velWz = lerp(velWz, fwd.z, 1 - Math.exp(-14 * dt));
      catWx += velWx * dt;
      catWz += velWz * dt;
    } else {
      const damp = Math.exp(-16 * dt);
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

    // Smooth speed & continuous walk <-> run gait blend factor (tau ~ 0.09s)
    smoothedSpeed = lerp(smoothedSpeed, speed, 1 - Math.exp(-dt / 0.045));
    const targetRunBlend = smoothstep(
      CONTROLLER_TUNING.runExitSpeed,
      CONTROLLER_TUNING.runEnterSpeed,
      smoothedSpeed
    );
    runBlend = lerp(runBlend, targetRunBlend, 1 - Math.exp(-dt / 0.09));

    // Trigger anime jelly squash-and-stretch impulses on sudden accelerations & hard stops
    if (!reducedMotion && dt > 1e-4) {
      const speedAccel = (speed - prevSpeed) / dt;
      if (speedAccel > 420) {
        pulseJellySquash(-clamp((speedAccel - 420) * 0.0014, 0, 1.4));
      } else if (speedAccel < -420) {
        pulseJellySquash(clamp((-speedAccel - 420) * 0.0018, 0, 1.8));
      }
    }
    prevSpeed = speed;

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
        CONTROLLER_TUNING.turn,
        dt,
        lastTurnSign,
        CONTROLLER_TUNING.yawHysteresisRad,
        CONTROLLER_TUNING.turnMax
      );
      heading = yawStep.angle;
      yawVel = yawStep.velocity;
      lastTurnSign = yawStep.turnSign;
    } else {
      yawVel *= Math.exp(-14 * dt);
    }

    // 3. State machine transitions & continuous walk <-> run gait phase advancement
    if (isLocomotionState(state)) {
      if (state === 'idle' && speed > CONTROLLER_TUNING.walkEnterSpeed) {
        idleTimer = 0;
        transitionTo('walk', 0.08);
      } else if (state === 'walk') {
        idleTimer = 0;
        if (speed > CONTROLLER_TUNING.runEnterSpeed || runBlend > 0.55) {
          // Seamless walk -> run label switch: unified gaitPhase & runBlend prevent any pose pop
          const prev = state;
          state = 'run';
          emit('state', { state: 'run', prev });
        } else if (speed < CONTROLLER_TUNING.walkExitSpeed) {
          transitionTo('idle', 0.11);
        }
      } else if (state === 'run') {
        idleTimer = 0;
        if (speed < CONTROLLER_TUNING.runExitSpeed && runBlend < 0.45) {
          const prev = state;
          state = 'walk';
          emit('state', { state: 'walk', prev });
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

    // Advance clip time / unified continuous gait phase
    const activeClip = CLIPS[state];
    let evalPhase = 0;

    if (state === 'walk' || state === 'run') {
      const blendedStride = lerp(STRIDE_LENGTHS.walk, STRIDE_LENGTHS.run, runBlend);
      const maxHz = lerp(CONTROLLER_TUNING.walkRate, CONTROLLER_TUNING.runRate, runBlend);
      const minHz = lerp(0.95, 1.5, runBlend);
      const gaitHz = clamp(speed / blendedStride, minHz, maxHz);
      const prevGait = gaitPhase;
      gaitPhase = (gaitPhase + dt * gaitHz) % 1;
      evalPhase = gaitPhase;

      // Emit step events on leg touchdowns synchronized to dominant gait
      const table = runBlend > 0.5 ? RUN_TOUCHDOWN_PHASES : WALK_TOUCHDOWN_PHASES;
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
        const stepAmt = clamp(diff, -2.8 * dt, 2.8 * dt);
        rollPhase += stepAmt;
        if (Math.abs(targetPhase - rollPhase) < 0.025) {
          rollPhase = 0;
          rollVelocity = 0;
          rollFinishing = false;
          transitionTo(speed > CONTROLLER_TUNING.walkEnterSpeed ? 'walk' : 'idle', 0.09);
        }
      }
      evalPhase = ((rollPhase % 1) + 1) % 1;
    } else if (state === 'stretch') {
      clipTime = (clipTime + dt) % activeClip.duration;
      evalPhase = clipTime / activeClip.duration;
    } else if (isSwatState(state) && pounceActive) {
      // Hold clipTime during parabolic pounce flight until touchdown triggers impact
      evalPhase = 0;
    } else {
      const speedMult = state === 'wake' && wakeFast ? 2.4 : 1;
      clipTime += dt * speedMult;
      evalPhase = activeClip.loop
        ? (clipTime % activeClip.duration) / activeClip.duration
        : clamp(clipTime / activeClip.duration, 0, 1);

      // Swat hit emission & combo chaining
      if (isSwatState(state) && activeSwatSide) {
        const hitAt = activeClip.hitAt ?? 0.34;
        if (!swatHitEmitted && evalPhase >= hitAt) {
          swatHitEmitted = true;
          pulseJellySquash(2.1);
          emit('hit', {
            side: activeSwatSide,
            x: swatTargetScreenX,
            y: swatTargetScreenY,
          });
        }
        // If another swat was queued, chain briskly after follow-through
        if (queuedSwat && evalPhase >= 0.66) {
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
          transitionTo(nextClip, 0.09);
          evalPhase = 0;
        }
      }
    }

    // 4. Evaluate base clip pose (with silky continuous walk <-> run gait blending & pounce leap)
    let localPose: CatPoseData;
    if (isSwatState(state) && pounceActive && activeSwatSide) {
      const u = clamp(pounceElapsed / pounceDuration, 0, 1);
      localPose = buildPouncePose(activeSwatSide, u, pounceArcHeight, state, heading);
    } else if (state === 'stretch') {
      localPose = computeStretchPose(evalPhase, gripHeight);
    } else if (state === 'walk' || state === 'run') {
      if (runBlend <= 0.02) {
        localPose = CLIPS.walk.pose(evalPhase, heading);
      } else if (runBlend >= 0.98) {
        localPose = CLIPS.run.pose(evalPhase, heading);
      } else {
        localPose = lerpPose(
          CLIPS.walk.pose(evalPhase, heading),
          CLIPS.run.pose(evalPhase, heading),
          runBlend
        );
      }
    } else {
      localPose = getClipPose(state, evalPhase, heading);
    }

    // Continuous stride stretching for walk / run
    if (state === 'walk' || state === 'run') {
      const blendedStride = lerp(STRIDE_LENGTHS.walk, STRIDE_LENGTHS.run, runBlend);
      const blendedDur = lerp(CLIPS.walk.duration, CLIPS.run.duration, runBlend);
      const nominalSpeed = blendedStride / blendedDur;
      const stretchScale = clamp(speed / nominalSpeed, 0.75, 1.24);
      for (const leg of LEG_NAMES) {
        localPose[leg].z = restPose[leg].z + (localPose[leg].z - restPose[leg].z) * stretchScale;
      }
    }

    // 5. Secondary spring inertia + anime jelly squash-and-stretch spring
    if (!reducedMotion && dt > 1e-4) {
      const accWx = clamp((velWx - prevVelWx) / dt, -1600, 1600);
      const accWz = clamp((velWz - prevVelWz) / dt, -1600, 1600);
      const localAcc = worldToLocalXZ(accWx, accWz, heading);

      const targetPitch = clamp(-localAcc.z * 0.00016, -0.14, 0.14);
      const targetRoll = clamp(localAcc.x * 0.0002 - yawVel * 0.036, -0.18, 0.18);
      const targetTailWhip = clamp(-yawVel * 0.22, -0.85, 0.85);

      const leanPitch = stepCriticallyDamped(leanPitchSpring, targetPitch, 14, dt);
      const bankRoll = stepCriticallyDamped(bankRollSpring, targetRoll, 15, dt);
      const tailWhip = stepCriticallyDamped(tailWhipSpring, targetTailWhip, 10, dt);
      const jellyVal = stepUnderdampedSpring(squashSpring, 0, 18, 0.38, dt);

      const inertiaWeight =
        state === 'sleep' || state === 'roll' || state === 'spinFall'
          ? 0.1
          : isSwatState(state)
            ? 0.15
            : 1;

      localPose.root.pitch += leanPitch * inertiaWeight;
      localPose.root.roll += bankRoll * inertiaWeight;
      localPose.chest.roll += bankRoll * 0.4 * inertiaWeight;
      localPose.head.roll -= bankRoll * 0.35 * inertiaWeight;

      if (state !== 'sleep') {
        localPose.root.squash = clamp(
          localPose.root.squash + clamp(jellyVal, -0.1, 0.1),
          -0.32,
          0.32
        );
      }

      const speedEarPin = clamp(speed / 420, 0, 0.25) * inertiaWeight;
      localPose.earL.pitch -= speedEarPin;
      localPose.earR.pitch -= speedEarPin;

      localPose.tail.side += tailWhip * inertiaWeight;
      localPose.tail.curlSide += tailWhip * 0.5 * inertiaWeight;
    }

    // 6. Gaze tracking + adorable close-up cross-eyed derp when pointer hovers near face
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

    const gYaw = stepCriticallyDamped(gazeYawSpring, targetGazeYaw, 18, dt);
    const gLookX = stepCriticallyDamped(gazeLookXSpring, targetLookX, 20, dt);
    const gLookY = stepCriticallyDamped(gazeLookYSpring, targetLookY, 20, dt);

    localPose.head.yaw += gYaw;
    localPose.eyes.lookX = clamp(localPose.eyes.lookX + gLookX * 0.65, -1, 1);
    localPose.eyes.lookY = clamp(localPose.eyes.lookY + gLookY * 0.5, -1, 1);

    const targetCloseDerp =
      pointerPresent && (state === 'idle' || state === 'sit') && distToTarget < 64
        ? 1 - smoothstep(14, 64, distToTarget)
        : 0;
    closeUpDerp = lerp(closeUpDerp, targetCloseDerp, 1 - Math.exp(-dt / 0.08));
    if (closeUpDerp > 0.005) {
      localPose.eyes.derp = clamp(localPose.eyes.derp + closeUpDerp * 0.55, -1, 1);
      localPose.fx.blush = clamp(localPose.fx.blush + closeUpDerp * 0.2, 0, 1);
    }

    // 7. 4-foot IK foot-locking step planner (restricted to idle pivoting so it never double-steps on poseWalk)
    const runLockFade = 1 - smoothstep(0.1, 0.55, runBlend);
    const speedLockFade =
      1 -
      smoothstep(
        CONTROLLER_TUNING.walkExitSpeed * 0.5,
        CONTROLLER_TUNING.walkEnterSpeed,
        speed
      );
    const footLockInfluence = state === 'idle' ? runLockFade * speedLockFade : 0;

    if (footLockInfluence > 0.02) {
      // Check which diagonal group is currently stepping so adjacent feet alternate cleanly
      let group0Stepping = false;
      let group1Stepping = false;
      for (const leg of LEG_NAMES) {
        if (footLocks[leg].stepping) {
          if (LEG_DIAGONAL_GROUP[leg] === 0) group0Stepping = true;
          else group1Stepping = true;
        }
      }

      const maxCorr = CONTROLLER_TUNING.stepMaxCorrection * footLockInfluence;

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
            if (footLockInfluence > 0.5) {
              emit('step', { leg, speed: Math.max(speed, Math.abs(yawVel) * 20) });
            }
          } else {
            const ease = quinticEase(fl.stepT);
            const curWx = lerp(fl.fromWx, fl.toWx, ease);
            const curWz = lerp(fl.fromWz, fl.toWz, ease);
            const errLocal = worldToLocalXZ(curWx - idealWx, curWz - idealWz, heading);
            const arc = Math.sin(fl.stepT * Math.PI);
            localPose[leg].x += clamp(errLocal.x * footLockInfluence, -maxCorr, maxCorr);
            localPose[leg].z += clamp(errLocal.z * footLockInfluence, -maxCorr, maxCorr);
            localPose[leg].y += CONTROLLER_TUNING.stepHeight * arc * footLockInfluence;
            localPose[leg].curl += 0.45 * arc * footLockInfluence;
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
            localPose[leg].x += clamp(errLocal.x * footLockInfluence, -maxCorr, maxCorr);
            localPose[leg].z += clamp(errLocal.z * footLockInfluence, -maxCorr, maxCorr);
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
