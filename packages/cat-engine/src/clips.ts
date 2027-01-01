import type {
  CatPoseData,
  ClipDefinition,
  ClipName,
  DeepPartialPose,
} from './types.js';
import { TAU, clamp, lerp } from './math.js';
import { clonePose, createRestPose } from './pose.js';

export type TangentMode = 'auto' | 'linear' | 'flat' | 'hit';

export interface PoseKeyframe {
  t: number;
  pose: DeepPartialPose;
  tangent?: TangentMode;
}

export interface FollowThroughLag {
  head?: number;
  ears?: number;
  tail?: number;
}

interface SequenceSpec {
  loop: boolean;
  keys: PoseKeyframe[];
  lag?: FollowThroughLag;
}

type PoseSectionKey = keyof CatPoseData;

/**
 * Sections whose numeric channels are interpreted as deltas added onto createRestPose().
 * Direct channels (eyes, mouth, spinner, shadow, fx, tail.ground, tail.phase) interpolate
 * directly from rest value to keyframe value.
 */
const ADDITIVE_FIELDS: { [K in PoseSectionKey]?: ReadonlyArray<keyof CatPoseData[K]> } = {
  root: ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'squash'],
  pelvis: ['x', 'y', 'z', 'roll'],
  chest: ['x', 'y', 'z', 'roll'],
  head: ['x', 'y', 'z', 'yaw', 'pitch', 'roll'],
  earL: ['pitch', 'splay'],
  earR: ['pitch', 'splay'],
  legFL: ['x', 'y', 'z', 'curl'],
  legFR: ['x', 'y', 'z', 'curl'],
  legBL: ['x', 'y', 'z', 'curl'],
  legBR: ['x', 'y', 'z', 'curl'],
  tail: ['lift', 'side', 'curlUp', 'curlSide', 'wave'],
};

const DIRECT_FIELDS: { [K in PoseSectionKey]?: ReadonlyArray<keyof CatPoseData[K]> } = {
  root: ['pivotY'],
  tail: ['phase', 'ground'],
  eyes: ['open', 'lookX', 'lookY', 'happy', 'dizzy', 'derp', 'phase'],
  mouth: ['open', 'blep'],
  spinner: ['alpha', 'phase'],
  shadow: ['alpha', 'scale'],
  fx: [
    'zzz',
    'hearts',
    'stars',
    'impactL',
    'impactR',
    'purr',
    'meow',
    'loud',
    'boil',
    'blush',
    'sweat',
    'snot',
    'phase',
  ],
};

let cachedRestPose: CatPoseData | null = null;

function getRest(): CatPoseData {
  if (!cachedRestPose) {
    cachedRestPose = createRestPose();
  }
  return cachedRestPose;
}

function wrap01(t: number): number {
  const r = t % 1;
  return r < 0 ? r + 1 : r;
}

function shiftTime(t: number, delta: number, loop: boolean): number {
  return loop ? wrap01(t + delta) : clamp(t + delta, 0, 1);
}

function sstep(edge0: number, edge1: number, x: number): number {
  const u = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return u * u * (3 - 2 * u);
}

function hermiteScalar(
  v0: number,
  m0Out: number,
  v1: number,
  m1In: number,
  dt: number,
  u: number
): number {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * v0 + h10 * (m0Out * dt) + h01 * v1 + h11 * (m1In * dt);
}

interface KeyPoint {
  t: number;
  v: number;
  tangent: TangentMode;
}

function computeTangents(
  points: KeyPoint[],
  index: number,
  loop: boolean
): { mIn: number; mOut: number } {
  const n = points.length;
  const curr = points[index];
  const mode = curr.tangent;

  if (mode === 'flat' || n <= 1) {
    return { mIn: 0, mOut: 0 };
  }

  let prevVal: number;
  let prevDt: number;
  let hasPrev = true;

  if (index > 0) {
    prevVal = points[index - 1].v;
    prevDt = Math.max(1e-5, curr.t - points[index - 1].t);
  } else if (loop && n > 2) {
    // Wrap to the keyframe before the closing duplicate keyframe when t=1 matches t=0
    const prevIdx = points[n - 1].t >= 0.9999 && points[0].t <= 0.0001 ? n - 2 : n - 1;
    prevVal = points[prevIdx].v;
    prevDt = Math.max(1e-5, curr.t + (1 - points[prevIdx].t));
  } else {
    hasPrev = false;
    prevVal = curr.v;
    prevDt = 1;
  }

  let nextVal: number;
  let nextDt: number;
  let hasNext = true;

  if (index < n - 1) {
    nextVal = points[index + 1].v;
    nextDt = Math.max(1e-5, points[index + 1].t - curr.t);
  } else if (loop && n > 2) {
    const nextIdx = points[n - 1].t >= 0.9999 && points[0].t <= 0.0001 ? 1 : 0;
    nextVal = points[nextIdx].v;
    nextDt = Math.max(1e-5, points[nextIdx].t + (1 - curr.t));
  } else {
    hasNext = false;
    nextVal = curr.v;
    nextDt = 1;
  }

  const sPrev = hasPrev ? (curr.v - prevVal) / prevDt : 0;
  const sNext = hasNext ? (nextVal - curr.v) / nextDt : 0;

  if (mode === 'linear') {
    return { mIn: sPrev, mOut: sNext };
  }

  if (mode === 'hit') {
    // Fast ballistic acceleration into impact (<= 2.2x secant stays monotonic), crisp damped rebound out.
    return {
      mIn: hasPrev ? sPrev * 2.2 : 0,
      mOut: hasNext ? sNext * 0.2 : 0,
    };
  }

  // 'auto': monotonic Catmull-Rom tangent to prevent overshoot at extrema.
  if (!hasPrev || !hasNext) {
    return { mIn: 0, mOut: 0 };
  }
  if (sPrev * sNext <= 0) {
    return { mIn: 0, mOut: 0 };
  }
  const avg = 0.5 * (sPrev + sNext);
  const maxMag = 2.4 * Math.min(Math.abs(sPrev), Math.abs(sNext));
  const clamped = Math.sign(avg) * Math.min(Math.abs(avg), maxMag);
  return { mIn: clamped, mOut: clamped };
}

function sampleTrack(points: KeyPoint[], t: number, loop: boolean): number {
  const n = points.length;
  if (n === 0) return 0;
  if (n === 1) return points[0].v;

  const uTime = loop ? wrap01(t) : clamp(t, 0, 1);

  if (uTime <= points[0].t) {
    if (!loop) return points[0].v;
    const last = points[n - 1];
    const dt = Math.max(1e-5, 1 - last.t + points[0].t);
    const localU = clamp((uTime + (1 - last.t)) / dt, 0, 1);
    const tLast = computeTangents(points, n - 1, true);
    const tFirst = computeTangents(points, 0, true);
    return hermiteScalar(last.v, tLast.mOut, points[0].v, tFirst.mIn, dt, localU);
  }

  if (uTime >= points[n - 1].t) {
    if (!loop) return points[n - 1].v;
    const last = points[n - 1];
    const first = points[0];
    const dt = Math.max(1e-5, 1 - last.t + first.t);
    const localU = clamp((uTime - last.t) / dt, 0, 1);
    const tLast = computeTangents(points, n - 1, true);
    const tFirst = computeTangents(points, 0, true);
    return hermiteScalar(last.v, tLast.mOut, first.v, tFirst.mIn, dt, localU);
  }

  let hi = 1;
  while (hi < n - 1 && points[hi].t < uTime) {
    hi++;
  }
  const lo = hi - 1;
  const p0 = points[lo];
  const p1 = points[hi];
  const dt = Math.max(1e-5, p1.t - p0.t);
  const localU = clamp((uTime - p0.t) / dt, 0, 1);
  const t0 = computeTangents(points, lo, loop);
  const t1 = computeTangents(points, hi, loop);
  return hermiteScalar(p0.v, t0.mOut, p1.v, t1.mIn, dt, localU);
}

interface CompiledChannel {
  section: PoseSectionKey;
  field: string;
  additive: boolean;
  points: KeyPoint[];
}

interface CompiledSequence {
  loop: boolean;
  lagHead: number;
  lagEars: number;
  lagTail: number;
  channels: CompiledChannel[];
}

function compileSequence(spec: SequenceSpec): CompiledSequence {
  const rest = getRest();
  const keys = [...spec.keys].sort((a, b) => a.t - b.t);
  const channels: CompiledChannel[] = [];

  const addSectionChannels = (
    section: PoseSectionKey,
    fields: ReadonlyArray<string> | undefined,
    additive: boolean
  ) => {
    if (!fields) return;
    for (const field of fields) {
      let touched = false;
      for (const k of keys) {
        const sec = k.pose[section] as Record<string, number | undefined> | undefined;
        if (sec && sec[field] !== undefined) {
          touched = true;
          break;
        }
      }
      if (!touched) continue;

      const defaultVal = additive
        ? 0
        : (rest[section] as unknown as Record<string, number>)[field];
      const points: KeyPoint[] = keys.map((k) => {
        const sec = k.pose[section] as Record<string, number | undefined> | undefined;
        return {
          t: k.t,
          v: sec && sec[field] !== undefined ? sec[field]! : defaultVal,
          tangent: k.tangent ?? 'auto',
        };
      });
      channels.push({ section, field, additive, points });
    }
  };

  for (const section of Object.keys(ADDITIVE_FIELDS) as PoseSectionKey[]) {
    addSectionChannels(section, ADDITIVE_FIELDS[section] as ReadonlyArray<string>, true);
  }
  for (const section of Object.keys(DIRECT_FIELDS) as PoseSectionKey[]) {
    addSectionChannels(section, DIRECT_FIELDS[section] as ReadonlyArray<string>, false);
  }

  return {
    loop: spec.loop,
    lagHead: spec.lag?.head ?? 0,
    lagEars: spec.lag?.ears ?? 0,
    lagTail: spec.lag?.tail ?? 0,
    channels,
  };
}

function evaluateSequence(compiled: CompiledSequence, t: number): CatPoseData {
  const pose = clonePose(getRest());
  const baseT = compiled.loop ? wrap01(t) : clamp(t, 0, 1);
  const headT = compiled.lagHead ? shiftTime(baseT, -compiled.lagHead, compiled.loop) : baseT;
  const earsT = compiled.lagEars ? shiftTime(baseT, -compiled.lagEars, compiled.loop) : baseT;
  const tailT = compiled.lagTail ? shiftTime(baseT, -compiled.lagTail, compiled.loop) : baseT;

  for (const ch of compiled.channels) {
    let sampleT = baseT;
    if (ch.section === 'head') sampleT = headT;
    else if (ch.section === 'earL' || ch.section === 'earR') sampleT = earsT;
    else if (ch.section === 'tail') sampleT = tailT;

    const val = sampleTrack(ch.points, sampleT, compiled.loop);
    const target = pose[ch.section] as unknown as Record<string, number>;
    target[ch.field] = ch.additive ? target[ch.field] + val : val;
  }

  return pose;
}

function lazySequence(builder: () => SequenceSpec): (t: number) => CatPoseData {
  let compiled: CompiledSequence | null = null;
  return (t: number) => {
    if (!compiled) {
      compiled = compileSequence(builder());
    }
    return evaluateSequence(compiled, t);
  };
}

// ============================================================================
// Meow timing, envelope & composable overlay
// ============================================================================

export const MEOW_TIMING = {
  duration: 0.92,
  attackEnd: 0.14,
  sustainEnd: 0.64,
  releaseEnd: 0.94,
  boilHz: 10,
} as const;

/**
 * Smooth vocal envelope in [0, 1] over normalized meow time t in [0, 1].
 */
export function meowEnvelope(t: number): number {
  if (t <= 0 || t >= 1) return 0;
  if (t < MEOW_TIMING.attackEnd) {
    return sstep(0, MEOW_TIMING.attackEnd, t);
  }
  if (t < MEOW_TIMING.sustainEnd) {
    // Subtle organic vocal swell across the "mee-a-ow!" sustain
    const u = (t - MEOW_TIMING.attackEnd) / (MEOW_TIMING.sustainEnd - MEOW_TIMING.attackEnd);
    return 0.92 + 0.08 * Math.sin(u * Math.PI);
  }
  if (t < MEOW_TIMING.releaseEnd) {
    return 1 - sstep(MEOW_TIMING.sustainEnd, MEOW_TIMING.releaseEnd, t);
  }
  return 0;
}

/**
 * Composes an expressive cartoon meow (bouncy upward stretch, tilted head, sparkling wide eyes,
 * blush, vibrating open mouth, ear perk, and animated boil speech bubble) onto any existing pose.
 */
export function applyMeowOverlay(
  pose: CatPoseData,
  t: number,
  loudness = 0.75
): CatPoseData {
  const out = clonePose(pose);
  const u = clamp(t, 0, 1);
  const loud = clamp(loudness, 0.1, 1);
  const env = meowEnvelope(u);

  if (env <= 1e-4) {
    return out;
  }

  const intensity = env * (0.68 + 0.32 * loud);
  const vibrato = 0.86 + 0.14 * Math.sin(u * TAU * 9.5);
  const pop = Math.sin(clamp(u / 0.22, 0, 1) * Math.PI);
  const boilStep = Math.floor(u * MEOW_TIMING.duration * MEOW_TIMING.boilHz) % 3;

  // Bouncy cartoon stretch upward on vocal pop
  out.root.y += (1.5 * env + 1.2 * pop) * (0.7 + 0.3 * loud);
  out.root.squash -= 0.065 * intensity;
  out.chest.y += 2.2 * intensity;

  out.head.pitch -= 0.32 * intensity;
  out.head.y += 3.0 * intensity;
  out.head.roll += 0.11 * Math.sin(u * TAU * 1.5) * intensity;

  out.earL.pitch += 0.22 * intensity;
  out.earR.pitch += 0.22 * intensity;
  out.earL.splay += 0.12 * intensity;
  out.earR.splay += 0.12 * intensity;

  // Big cartoon open mouth, sparkling wide eyes & bright anime blush
  out.mouth.open = clamp(Math.max(out.mouth.open, env * vibrato * (0.82 + 0.18 * loud)), 0, 1);
  out.eyes.open = clamp(Math.max(out.eyes.open, 1 + 0.16 * env), 0, 1.2);
  out.eyes.happy = clamp(Math.max(out.eyes.happy, 0.45 * env), 0, 1);

  out.fx.meow = clamp(Math.max(out.fx.meow, env), 0, 1);
  out.fx.loud = clamp(Math.max(out.fx.loud, loud), 0, 1);
  out.fx.blush = clamp(Math.max(out.fx.blush, 0.85 * env), 0, 1);
  out.fx.boil = boilStep / 2;
  out.fx.phase = u * TAU;

  return out;
}

// ============================================================================
// Elongated Stretch / Grip Pose
// ============================================================================

/**
 * Computes the dramatic long noodle-cat reaching grip pose for `stretch` and drag-grab.
 * `phase` is normalized loop time in [0, 1]; `liftHeight` scales elongation (default 1).
 */
export function computeStretchPose(phase: number, liftHeight = 1): CatPoseData {
  const p = wrap01(phase);
  const s = clamp(liftHeight > 2.2 ? liftHeight / 36 : liftHeight, 0.25, 1.65);
  const pose = clonePose(getRest());

  const breathe = Math.sin(p * TAU * 2);
  const sway = Math.sin(p * TAU);
  const kneadL = 0.5 + 0.5 * Math.sin(p * TAU * 2);
  const kneadR = 0.5 + 0.5 * Math.sin(p * TAU * 2 + Math.PI);

  pose.root.y += 4.2 * s + 0.85 * breathe;
  pose.root.pitch -= 0.46 * s;
  pose.root.roll += 0.06 * sway;
  pose.root.squash -= 0.135 * s + 0.025 * breathe;

  pose.chest.y += 12.2 * s + 1.0 * breathe;
  pose.chest.z += 7.0 * s;
  pose.chest.roll += 0.055 * sway;

  pose.pelvis.y -= 6.5 * s - 0.6 * breathe;
  pose.pelvis.z -= 8.0 * s;
  pose.pelvis.roll -= 0.06 * sway;

  pose.head.y += 11.4 * s + 0.7 * breathe;
  pose.head.z += 6.2 * s;
  pose.head.pitch -= 0.25 * s;
  pose.head.roll += 0.13 * sway;

  pose.earL.pitch += 0.22 + 0.06 * breathe;
  pose.earR.pitch += 0.22 - 0.06 * breathe;
  pose.earL.splay += 0.09 * Math.sin(p * TAU * 3);
  pose.earR.splay -= 0.09 * Math.sin(p * TAU * 3);

  // Front paws gripping & kneading eagerly up high (legFL at x=-10, legFR at x=+10)
  pose.legFL.x += 1.8;
  pose.legFL.y += 16.5 * s + 1.8 * kneadL;
  pose.legFL.z += 17.5 * s + 1.3 * kneadL;
  pose.legFL.curl += 0.48 + 0.22 * kneadL;

  pose.legFR.x -= 1.8;
  pose.legFR.y += 16.5 * s + 1.8 * kneadR;
  pose.legFR.z += 17.5 * s + 1.3 * kneadR;
  pose.legFR.curl += 0.48 + 0.22 * kneadR;

  // Hind legs stretched long & dangling softly
  pose.legBL.z -= 10.5 * s;
  pose.legBL.y += 2.2 * s + 1.0 * Math.sin(p * TAU + 0.5);
  pose.legBL.curl += 0.24;

  pose.legBR.z -= 10.5 * s;
  pose.legBR.y += 2.2 * s + 1.0 * Math.sin(p * TAU + Math.PI + 0.5);
  pose.legBR.curl += 0.24;

  // Lazy dangling tail sway
  pose.tail.lift -= 0.38;
  pose.tail.side += 0.44 * sway;
  pose.tail.curlSide += 0.36 * Math.sin(p * TAU - 0.6);
  pose.tail.wave = 0.32;
  pose.tail.phase = p * TAU;

  // Curious upward gaze + gentle blink near p = 0.72 + playful blep & blush
  const blink =
    p > 0.68 && p < 0.76
      ? 1 - Math.sin(((p - 0.68) / 0.08) * Math.PI)
      : 1;
  pose.eyes.open = clamp(blink * 1.06, 0, 1.2);
  pose.eyes.lookY = 0.58;
  pose.eyes.lookX = 0.22 * sway;
  pose.eyes.derp = 0.22;
  pose.mouth.blep = 0.4;
  pose.fx.blush = 0.4;

  pose.shadow.scale = clamp(1 - 0.16 * s, 0.7, 1);
  pose.shadow.alpha = clamp(1 - 0.14 * s, 0.7, 1);

  return pose;
}

// ============================================================================
// Procedural Clip Builders (all 16 clips)
// ============================================================================

// 1. IDLE (4.0s loop, 32f) - derpy & cute curious anime head tilts, periodic blep, cozy blush
const evalIdleSeq = lazySequence(() => ({
  loop: true,
  lag: { head: 0.025, ears: 0.05, tail: 0.08 },
  keys: [
    {
      t: 0.0,
      pose: {
        root: { squash: 0.0 },
        chest: { y: 0.0 },
        pelvis: { y: 0.0 },
        head: { roll: 0.03, yaw: 0.0, pitch: 0.0 },
        earL: { pitch: 0.0, splay: 0.0 },
        earR: { pitch: 0.0, splay: 0.0 },
        tail: { side: 0.0, curlSide: 0.0, lift: 0.08 },
        eyes: { open: 1.04, lookX: 0, derp: 0.35 },
        mouth: { blep: 0.15 },
        fx: { blush: 0.25 },
      },
    },
    {
      // Big curious anime head tilt right + goofy blep + lively left ear flick
      t: 0.24,
      pose: {
        root: { squash: -0.04 },
        chest: { y: 1.6, roll: 0.04 },
        pelvis: { y: 0.7 },
        head: { roll: 0.22, yaw: 0.12, pitch: -0.05 },
        earL: { pitch: 0.28, splay: 0.22 },
        earR: { pitch: -0.04, splay: 0.04 },
        tail: { side: 0.42, curlSide: 0.34, lift: 0.18 },
        eyes: { open: 1.08, lookX: 0.22, derp: 0.35 },
        mouth: { blep: 0.85 },
        fx: { blush: 0.28 },
      },
    },
    {
      // Hold curious blep briefly with bouncy exhale squash
      t: 0.42,
      pose: {
        root: { squash: 0.036 },
        chest: { y: -1.1, roll: 0.02 },
        pelvis: { y: -0.5 },
        head: { roll: 0.16, yaw: 0.06, pitch: 0.02 },
        earL: { pitch: 0.04, splay: 0.04 },
        earR: { pitch: 0.02, splay: 0.02 },
        tail: { side: 0.12, curlSide: 0.06, lift: 0.08 },
        eyes: { open: 1.02, lookX: 0.06, derp: 0.35 },
        mouth: { blep: 0.72 },
        fx: { blush: 0.25 },
      },
    },
    {
      t: 0.54,
      tangent: 'flat',
      pose: {
        root: { squash: 0.018 },
        chest: { y: -0.5 },
        pelvis: { y: -0.25 },
        head: { roll: -0.06, yaw: -0.06, pitch: 0.02 },
        tail: { side: -0.2, curlSide: -0.24, lift: 0.04 },
        eyes: { open: 1.02, lookX: -0.14, derp: 0.35 },
        mouth: { blep: 0.12 },
        fx: { blush: 0.25 },
      },
    },
    {
      // Quick crisp anime blink
      t: 0.58,
      tangent: 'hit',
      pose: {
        root: { squash: 0.022 },
        chest: { y: -0.4 },
        pelvis: { y: -0.2 },
        head: { roll: -0.09, yaw: -0.07, pitch: 0.03 },
        tail: { side: -0.28, curlSide: -0.28, lift: 0.04 },
        eyes: { open: 0, lookX: -0.14, derp: 0.35 },
        mouth: { blep: 0.1 },
        fx: { blush: 0.25 },
      },
    },
    {
      t: 0.62,
      tangent: 'flat',
      pose: {
        root: { squash: -0.01 },
        chest: { y: 0.3 },
        pelvis: { y: 0.15 },
        head: { roll: -0.1, yaw: -0.06, pitch: 0.01 },
        tail: { side: -0.34, curlSide: -0.32, lift: 0.08 },
        eyes: { open: 1.06, lookX: -0.1, derp: 0.35 },
        mouth: { blep: 0.22 },
        fx: { blush: 0.25 },
      },
    },
    {
      // Opposite curious tilt + ear flick + cute mini-blep
      t: 0.78,
      pose: {
        root: { squash: -0.038 },
        chest: { y: 1.5, roll: -0.04 },
        pelvis: { y: 0.65 },
        head: { roll: -0.2, yaw: -0.1, pitch: -0.04 },
        earL: { pitch: -0.03, splay: 0.04 },
        earR: { pitch: 0.3, splay: 0.24 },
        tail: { side: -0.4, curlSide: -0.32, lift: 0.18 },
        eyes: { open: 1.06, lookX: -0.16, derp: 0.35 },
        mouth: { blep: 0.62 },
        fx: { blush: 0.27 },
      },
    },
    {
      t: 1.0,
      pose: {
        root: { squash: 0.0 },
        chest: { y: 0.0 },
        pelvis: { y: 0.0 },
        head: { roll: 0.03, yaw: 0.0, pitch: 0.0 },
        earL: { pitch: 0.0, splay: 0.0 },
        earR: { pitch: 0.0, splay: 0.0 },
        tail: { side: 0.0, curlSide: 0.0, lift: 0.08 },
        eyes: { open: 1.04, lookX: 0, derp: 0.35 },
        mouth: { blep: 0.15 },
        fx: { blush: 0.25 },
      },
    },
  ],
}));

function poseIdle(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalIdleSeq(u);
  pose.tail.wave = 0.28;
  pose.tail.phase = u * TAU;
  return pose;
}

// 2. WALK (0.60s loop, 16f, stride 44) - bouncy chibi anime trot with floppy ears & micro-squash
function evalWalkLeg(phase: number, offset: number): { y: number; z: number; curl: number } {
  const p = wrap01(phase - offset);
  const swingFrac = 0.36;
  if (p < swingFrac) {
    const u = p / swingFrac;
    const ease = u * u * (3 - 2 * u);
    const arc = Math.sin(u * Math.PI);
    return {
      z: lerp(-13.5, 13.5, ease),
      y: 7.4 * Math.pow(arc, 0.82),
      curl: 0.72 * Math.sin(Math.min(1, u * 1.15) * Math.PI),
    };
  }
  const u = (p - swingFrac) / (1 - swingFrac);
  return {
    z: lerp(13.5, -13.5, u),
    y: 0,
    curl: 0,
  };
}

function poseWalk(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = clonePose(getRest());

  // 4-beat feline sequence: BL (0.00) -> FL (0.25) -> BR (0.50) -> FR (0.75)
  const bl = evalWalkLeg(u, 0.0);
  const fl = evalWalkLeg(u, 0.25);
  const br = evalWalkLeg(u, 0.5);
  const fr = evalWalkLeg(u, 0.75);

  pose.legBL.y += bl.y;
  pose.legBL.z += bl.z;
  pose.legBL.curl += bl.curl;

  pose.legFL.y += fl.y;
  pose.legFL.z += fl.z;
  pose.legFL.curl += fl.curl;

  pose.legBR.y += br.y;
  pose.legBR.z += br.z;
  pose.legBR.curl += br.curl;

  pose.legFR.y += fr.y;
  pose.legFR.z += fr.z;
  pose.legFR.curl += fr.curl;

  // Bouncy double-beat chibi bob + playful micro-squash (±0.055)
  const bob = Math.sin(u * TAU * 2);
  const bobCos = Math.cos(u * TAU * 2);
  const sway = Math.sin(u * TAU);

  pose.root.y += 2.3 * (0.5 + 0.5 * bob);
  pose.root.x += 1.35 * sway;
  pose.root.pitch += 0.055 * bobCos;
  pose.root.squash -= 0.055 * bob;

  pose.pelvis.y += 1.55 * Math.sin(u * TAU * 2 + 0.35);
  pose.pelvis.roll += 0.11 * sway;
  pose.pelvis.x += 1.0 * sway;

  pose.chest.y += 1.65 * Math.sin(u * TAU * 2 - 0.35);
  pose.chest.roll -= 0.1 * Math.sin(u * TAU + 0.2);
  pose.chest.x -= 0.7 * sway;

  // Cute chibi head bob & jaunty side tilt with follow-through lag
  const headU = wrap01(u - 0.045);
  pose.head.y += 0.95 * Math.sin(headU * TAU * 2 - 0.15);
  pose.head.z += 1.4;
  pose.head.pitch -= 0.045 * Math.cos(headU * TAU * 2);
  pose.head.roll += 0.08 * Math.sin(headU * TAU);

  // Floppy anime ear bounce
  const earU = wrap01(u - 0.08);
  pose.earL.pitch += 0.15 * Math.sin(earU * TAU * 2);
  pose.earR.pitch += 0.15 * Math.sin(earU * TAU * 2 + 0.35);
  pose.earL.splay += 0.09 * Math.cos(earU * TAU * 2);
  pose.earR.splay += 0.09 * Math.cos(earU * TAU * 2 + 0.35);

  // Jaunty swaying tail
  const tailU = wrap01(u - 0.11);
  pose.tail.lift += 0.42 + 0.1 * Math.sin(tailU * TAU * 2);
  pose.tail.side += 0.44 * Math.sin(tailU * TAU);
  pose.tail.curlSide += 0.34 * Math.cos(tailU * TAU);
  pose.tail.wave = 0.44;
  pose.tail.phase = tailU * TAU;

  // Cute subtle blush & bright eyes
  pose.eyes.open = 1.04;
  pose.fx.blush = 0.22;

  pose.shadow.scale = 1 - 0.06 * (0.5 + 0.5 * bob);

  return pose;
}

// 3. RUN (0.40s loop, 16f, stride 106) - silky-smooth C∞ harmonic feline rotary gallop
function evalRunLeg(
  u: number,
  phaseOffset: number,
  isFront: boolean
): { y: number; z: number; curl: number } {
  const phi = (u - phaseOffset) * TAU;
  // Pure C∞ harmonic elliptical flight arc:
  // swing = (0.5 + 0.5*cos(phi))^2 peaks smoothly at mid-swing (phi=0) and sits flat at 0 on ground (phi=PI)
  const swing = 0.5 + 0.5 * Math.cos(phi);
  const lift = (isFront ? 10.6 : 11.4) * swing * swing;
  // Smooth forward reach & propulsive backward sweep with 2nd harmonic asymmetry
  const z =
    (isFront ? 16.4 : 17.4) * Math.sin(phi) -
    1.8 * Math.sin(2 * phi) +
    (isFront ? 2.4 : -1.5);
  // Gentle paw tuck peaking during forward recovery
  const tuck = 0.5 + 0.5 * Math.cos(phi + 0.42);
  const curl = 0.08 + 0.64 * tuck * tuck;
  return { y: lift, z, curl };
}

function poseRun(t: number): CatPoseData {
  const u = wrap01(t);
  const theta = u * TAU;
  const pose = clonePose(getRest());

  // Fluid rotary gallop asymmetric leg phases: BL(0.00), BR(0.12), FL(0.48), FR(0.60)
  const bl = evalRunLeg(u, 0.0, false);
  const br = evalRunLeg(u, 0.12, false);
  const fl = evalRunLeg(u, 0.48, true);
  const fr = evalRunLeg(u, 0.6, true);

  pose.legBL.y += bl.y;
  pose.legBL.z += bl.z;
  pose.legBL.curl += bl.curl;

  pose.legBR.y += br.y;
  pose.legBR.z += br.z;
  pose.legBR.curl += br.curl;

  pose.legFL.y += fl.y;
  pose.legFL.z += fl.z;
  pose.legFL.curl += fl.curl;

  pose.legFR.y += fr.y;
  pose.legFR.z += fr.z;
  pose.legFR.curl += fr.curl;

  // Smooth C∞ aerial suspension & cushioned landing squash (±0.09)
  const airWave = Math.sin(theta - 0.46 * TAU);
  pose.root.y += 5.4 + 4.4 * airWave + 1.1 * Math.cos(2 * theta - 0.3);
  pose.root.pitch += 0.17 * Math.cos(theta - 0.08 * TAU);
  pose.root.roll += 0.045 * Math.sin(theta);
  pose.root.squash += 0.072 * Math.sin(theta + 0.04 * TAU) + 0.018 * Math.cos(2 * theta);

  // Rhythmic undulating cheetah-like spine wave (pelvis & chest offset by 0.22 cycle)
  const chestTheta = theta - 0.22 * TAU;
  pose.pelvis.z += 4.6 * Math.sin(theta);
  pose.pelvis.y += 2.2 * Math.cos(theta);
  pose.pelvis.roll += 0.06 * Math.sin(theta + 0.3);

  pose.chest.z -= 4.8 * Math.sin(chestTheta);
  pose.chest.y -= 2.0 * Math.cos(chestTheta);
  pose.chest.roll -= 0.05 * Math.sin(chestTheta);

  // Joyful forward-leaning stabilized head with subtle lag
  const headTheta = theta - 0.06 * TAU;
  pose.head.z += 3.6 - 1.4 * Math.sin(headTheta);
  pose.head.y += 0.6 + 1.2 * Math.cos(headTheta);
  pose.head.pitch -= 0.08 + 0.11 * Math.cos(headTheta);
  pose.head.roll += 0.045 * Math.sin(headTheta);

  // Streamlined laid-back ears with gentle wind flutter
  const earTheta = theta - 0.1 * TAU;
  pose.earL.pitch -= 0.38 + 0.05 * Math.sin(earTheta);
  pose.earR.pitch -= 0.38 + 0.05 * Math.sin(earTheta + 0.25);
  pose.earL.splay += 0.27 + 0.04 * Math.cos(earTheta);
  pose.earR.splay += 0.27 + 0.04 * Math.cos(earTheta + 0.25);

  // Smoothly waving horizontal tail streaming behind
  const tailU = wrap01(u - 0.16);
  const tailTheta = tailU * TAU;
  pose.tail.lift += -0.04 + 0.14 * Math.sin(tailTheta);
  pose.tail.curlUp -= 0.2 + 0.08 * Math.cos(tailTheta);
  pose.tail.side += 0.16 * Math.sin(tailTheta);
  pose.tail.curlSide += 0.14 * Math.cos(tailTheta);
  pose.tail.wave = 0.44;
  pose.tail.phase = tailTheta;

  // Joyful zoomies expression: wide bright eyes, tiny happy mouth/blep, cute blush
  pose.eyes.open = 1.08;
  pose.mouth.open = 0.16 + 0.05 * Math.sin(theta);
  pose.mouth.blep = 0.65;
  pose.fx.blush = 0.35;

  // Smooth aerial shadow scaling synchronized to suspension height
  const airNorm = clamp(pose.root.y / 11, 0, 1);
  pose.shadow.scale = lerp(0.96, 0.66, airNorm);
  pose.shadow.alpha = lerp(0.95, 0.6, airNorm);

  return pose;
}

// 4. SIT (4.0s loop, 32f) - cozy loaf sit with periodic blep, happy tilt & soft blush
const SIT_BASE_POSE: DeepPartialPose = {
  root: { y: 0, pitch: -0.12 },
  pelvis: { y: -10.5, z: -4.0 },
  chest: { y: 4.5, z: -3.5 },
  head: { y: 4.5, z: -5.5, pitch: 0.1 },
  legFL: { x: 2.2, y: 0, z: -2.0, curl: 0.05 },
  legFR: { x: -2.2, y: 0, z: -2.0, curl: 0.05 },
  legBL: { x: -1.2, y: 0.8, z: 9.5, curl: 0.72 },
  legBR: { x: 1.2, y: 0.8, z: 9.5, curl: 0.72 },
  tail: { lift: -0.58, side: 0.75, curlSide: 1.25, ground: 1 },
  shadow: { scale: 0.94, alpha: 1 },
};

const evalSitSeq = lazySequence(() => ({
  loop: true,
  lag: { head: 0.03, ears: 0.055, tail: 0.08 },
  keys: [
    {
      t: 0.0,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.01 },
        eyes: { open: 1.02, lookX: 0, derp: 0.22 },
        mouth: { blep: 0.2 },
        fx: { blush: 0.3 },
      },
    },
    {
      // Cozy tilt + cute blep + gentle left ear twitch
      t: 0.28,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: -0.035 },
        chest: { y: 5.7, z: -3.5 },
        head: { y: 5.4, z: -5.5, pitch: 0.06, roll: 0.14, yaw: 0.08 },
        earL: { pitch: 0.22, splay: 0.15 },
        tail: { lift: -0.58, side: 0.82, curlSide: 1.38, ground: 1 },
        eyes: { open: 1.04, lookX: 0.16, derp: 0.25 },
        mouth: { blep: 0.75 },
        fx: { blush: 0.32 },
      },
    },
    {
      t: 0.55,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.028 },
        chest: { y: 3.9, z: -3.5 },
        head: { y: 4.1, z: -5.5, pitch: 0.12, roll: -0.06, yaw: -0.06 },
        tail: { lift: -0.58, side: 0.7, curlSide: 1.18, ground: 1 },
        eyes: { open: 1.0, lookX: -0.1, derp: 0.22 },
        mouth: { blep: 0.25 },
        fx: { blush: 0.3 },
      },
    },
    {
      // Cozy slow blink
      t: 0.59,
      tangent: 'hit',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.025 },
        chest: { y: 4.0, z: -3.5 },
        head: { y: 4.1, z: -5.5, pitch: 0.12, roll: -0.07, yaw: -0.06 },
        tail: { lift: -0.58, side: 0.72, curlSide: 1.2, ground: 1 },
        eyes: { open: 0, lookX: -0.1, derp: 0.22 },
        mouth: { blep: 0.2 },
        fx: { blush: 0.3 },
      },
    },
    {
      t: 0.63,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.005 },
        chest: { y: 4.5, z: -3.5 },
        head: { y: 4.5, z: -5.5, pitch: 0.1, roll: -0.07, yaw: -0.04 },
        tail: { lift: -0.58, side: 0.75, curlSide: 1.25, ground: 1 },
        eyes: { open: 1.02, lookX: -0.08, derp: 0.22 },
        mouth: { blep: 0.3 },
        fx: { blush: 0.3 },
      },
    },
    {
      // Opposite soft tilt + ear twitch + blep
      t: 0.82,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: -0.032 },
        chest: { y: 5.5, z: -3.5 },
        head: { y: 5.3, z: -5.5, pitch: 0.08, roll: -0.13, yaw: -0.05 },
        earR: { pitch: 0.24, splay: 0.18 },
        tail: { lift: -0.58, side: 0.84, curlSide: 1.4, ground: 1 },
        eyes: { open: 1.04, lookX: -0.08, derp: 0.25 },
        mouth: { blep: 0.68 },
        fx: { blush: 0.32 },
      },
    },
    {
      t: 1.0,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.01 },
        eyes: { open: 1.02, lookX: 0, derp: 0.22 },
        mouth: { blep: 0.2 },
        fx: { blush: 0.3 },
      },
    },
  ],
}));

function poseSit(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalSitSeq(u);
  pose.tail.wave = 0.16;
  pose.tail.phase = u * TAU;
  return pose;
}

// 5. LOADING (3.0s loop, 32f) - "no thoughts, head empty" wall-eyed derp, full blep, sweat drop
const evalLoadingSeq = lazySequence(() => ({
  loop: true,
  lag: { ears: 0.05, tail: 0.08 },
  keys: [
    {
      t: 0.0,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.02 },
        head: { y: 4.8, z: -2.2, pitch: 0.12, roll: 0.0, yaw: 0.0 },
        earL: { pitch: 0.1, splay: 0.08 },
        earR: { pitch: 0.1, splay: 0.08 },
        eyes: { open: 1.12, lookX: 0, lookY: 0.18, derp: -0.88 },
        mouth: { blep: 1.0 },
        spinner: { alpha: 1 },
        fx: { sweat: 0.45, blush: 0.28 },
      },
    },
    {
      t: 0.25,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: -0.03 },
        chest: { y: 4.2, z: -2.0, roll: 0.09 },
        head: { y: 5.0, z: -2.1, pitch: 0.08, roll: 0.34, yaw: 0.18 },
        earL: { pitch: 0.24, splay: 0.22 },
        earR: { pitch: -0.1, splay: 0.06 },
        eyes: { open: 1.14, lookX: 0.32, lookY: 0.24, derp: -0.88 },
        mouth: { blep: 1.0 },
        tail: { lift: -0.36, side: 0.78, curlSide: 1.24, ground: 0.92 },
        spinner: { alpha: 1 },
        fx: { sweat: 0.45, blush: 0.28 },
      },
    },
    {
      t: 0.5,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.02 },
        head: { y: 4.8, z: -2.2, pitch: 0.12, roll: 0.0, yaw: 0.0 },
        earL: { pitch: 0.1, splay: 0.08 },
        earR: { pitch: 0.1, splay: 0.08 },
        eyes: { open: 1.12, lookX: 0, lookY: 0.18, derp: -0.88 },
        mouth: { blep: 1.0 },
        spinner: { alpha: 1 },
        fx: { sweat: 0.45, blush: 0.28 },
      },
    },
    {
      t: 0.75,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: -0.03 },
        chest: { y: 4.2, z: -2.0, roll: -0.09 },
        head: { y: 5.0, z: -2.1, pitch: 0.08, roll: -0.34, yaw: -0.18 },
        earL: { pitch: -0.1, splay: 0.06 },
        earR: { pitch: 0.24, splay: 0.22 },
        eyes: { open: 1.14, lookX: -0.32, lookY: 0.24, derp: -0.88 },
        mouth: { blep: 1.0 },
        tail: { lift: -0.36, side: 0.6, curlSide: 1.02, ground: 0.92 },
        spinner: { alpha: 1 },
        fx: { sweat: 0.45, blush: 0.28 },
      },
    },
    {
      t: 1.0,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.02 },
        head: { y: 4.8, z: -2.2, pitch: 0.12, roll: 0.0, yaw: 0.0 },
        earL: { pitch: 0.1, splay: 0.08 },
        earR: { pitch: 0.1, splay: 0.08 },
        eyes: { open: 1.12, lookX: 0, lookY: 0.18, derp: -0.88 },
        mouth: { blep: 1.0 },
        spinner: { alpha: 1 },
        fx: { sweat: 0.45, blush: 0.28 },
      },
    },
  ],
}));

function poseLoading(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalLoadingSeq(u);
  pose.spinner.alpha = 1;
  pose.spinner.phase = u * TAU * 2;
  pose.tail.wave = 0.18;
  pose.tail.phase = u * TAU;
  pose.fx.phase = u * TAU;
  return pose;
}

// 6. LIE DOWN (1.75s once, 28f, next 'sleep') - standing -> sitting -> crouching -> curled mochi
const SLEEP_CURLED_POSE: DeepPartialPose = {
  root: { y: 0, pitch: 0.04, roll: 0.26, pivotY: 12, squash: 0.125 },
  pelvis: { x: -2.0, y: -14.0, z: -1.5, roll: 0.24 },
  chest: { x: 1.5, y: -15.0, z: -2.5, roll: 0.18 },
  head: { x: 9.5, y: -29.0, z: -12.0, yaw: 0.95, pitch: 0.16, roll: -0.2 },
  earL: { pitch: -0.14, splay: 0.16 },
  earR: { pitch: -0.14, splay: 0.16 },
  legFL: { x: 2.5, y: 0.8, z: -7.5, curl: 0.88 },
  legFR: { x: -3.5, y: 0.6, z: -6.0, curl: 0.85 },
  legBL: { x: -1.2, y: 1.0, z: 9.5, curl: 0.9 },
  legBR: { x: 1.2, y: 1.0, z: 8.5, curl: 0.88 },
  tail: { lift: -0.7, side: 0.95, curlSide: 1.48, ground: 1 },
  eyes: { open: 0, happy: 0.25 },
  mouth: { blep: 0.65 },
  fx: { blush: 0.3 },
  shadow: { scale: 1.15, alpha: 1 },
};

const evalLieDownSeq = lazySequence(() => ({
  loop: false,
  lag: { head: 0.025, ears: 0.045, tail: 0.07 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1 },
        mouth: { blep: 0.1 },
        fx: { blush: 0.2 },
        shadow: { scale: 1, alpha: 1 },
      },
    },
    {
      // Seated phase
      t: 0.3,
      pose: {
        ...SIT_BASE_POSE,
        eyes: { open: 0.8 },
        mouth: { blep: 0.25 },
        fx: { blush: 0.25 },
      },
    },
    {
      // Crouching loaf phase
      t: 0.62,
      pose: {
        root: { y: 0, pitch: 0.04, roll: 0.04, pivotY: 10, squash: 0.08 },
        pelvis: { y: -12.5, z: -1.5 },
        chest: { y: -12.0, z: -1.5 },
        head: { y: -18.0, z: -4.0, yaw: 0.2, pitch: 0.1 },
        earL: { pitch: -0.06, splay: 0.08 },
        earR: { pitch: -0.06, splay: 0.08 },
        legFL: { x: 2.5, y: 0.6, z: -6.5, curl: 0.8 },
        legFR: { x: -2.5, y: 0.6, z: -6.5, curl: 0.8 },
        legBL: { x: -1.0, y: 0.8, z: 9.0, curl: 0.84 },
        legBR: { x: 1.0, y: 0.8, z: 9.0, curl: 0.84 },
        tail: { lift: -0.65, side: 0.82, curlSide: 1.32, ground: 1 },
        eyes: { open: 0.3 },
        mouth: { blep: 0.45 },
        fx: { blush: 0.28 },
        shadow: { scale: 1.09, alpha: 1 },
      },
    },
    {
      // Curled on side
      t: 1.0,
      tangent: 'flat',
      pose: SLEEP_CURLED_POSE,
    },
  ],
}));

function poseLieDown(t: number): CatPoseData {
  return evalLieDownSeq(clamp(t, 0, 1));
}

// 7. SLEEP (3.4s loop, 32f) - plush mochi breathing (±0.085), sleepy blep, blush, Zzz + snot bubble!
const evalSleepSeq = lazySequence(() => ({
  loop: true,
  keys: [
    {
      t: 0.0,
      pose: {
        ...SLEEP_CURLED_POSE,
        root: { y: 0, pitch: 0.04, roll: 0.26, pivotY: 12, squash: 0.125 },
        fx: { zzz: 1, snot: 1, blush: 0.3 },
      },
    },
    {
      // Big plush mochi inhale puff
      t: 0.46,
      pose: {
        ...SLEEP_CURLED_POSE,
        root: { y: 0, pitch: 0.025, roll: 0.26, pivotY: 12, squash: -0.045 },
        pelvis: { x: -2.0, y: -12.0, z: -1.5, roll: 0.24 },
        chest: { x: 1.5, y: -12.2, z: -2.5, roll: 0.18 },
        head: { x: 9.5, y: -27.2, z: -12.0, yaw: 0.95, pitch: 0.12, roll: -0.2 },
        earL: { pitch: -0.06, splay: 0.22 },
        earR: { pitch: -0.06, splay: 0.22 },
        tail: { lift: -0.7, side: 1.0, curlSide: 1.54, ground: 1 },
        mouth: { blep: 0.65 },
        shadow: { scale: 1.22, alpha: 1 },
        fx: { zzz: 1, snot: 1, blush: 0.3 },
      },
    },
    {
      t: 1.0,
      pose: {
        ...SLEEP_CURLED_POSE,
        root: { y: 0, pitch: 0.04, roll: 0.26, pivotY: 12, squash: 0.125 },
        fx: { zzz: 1, snot: 1, blush: 0.3 },
      },
    },
  ],
}));

function poseSleep(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalSleepSeq(u);
  pose.fx.zzz = 1;
  pose.fx.snot = 1;
  pose.fx.blush = 0.3;
  pose.mouth.blep = 0.65;
  // Exact wrap for renderer's (fx.phase * 0.38) Zzz & snot bubble inflation cycle
  pose.fx.phase = u / 0.38;
  pose.eyes.open = 0;
  return pose;
}

// 8. WAKE (2.1s once, 36f, next 'idle') - brisker stretch bow & energetic ear-flapping head shake!
const evalWakeSeq = lazySequence(() => ({
  loop: false,
  lag: { ears: 0.025, tail: 0.045 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: SLEEP_CURLED_POSE,
    },
    {
      // Brisk stir & pop awake
      t: 0.14,
      pose: {
        root: { y: 0.8, pitch: 0.04, roll: 0.04, pivotY: 0, squash: 0.06 },
        pelvis: { y: -5.5, z: -1.0 },
        chest: { y: -7.0, z: 1.2 },
        head: { x: 1.2, y: -9.5, z: 1.2, yaw: 0.1, pitch: -0.08, roll: 0 },
        legFL: { y: 0.2, z: 4.0, curl: 0.2 },
        legFR: { y: 0.2, z: 4.0, curl: 0.2 },
        legBL: { y: 0.2, z: 1.5, curl: 0.22 },
        legBR: { y: 0.2, z: 1.5, curl: 0.22 },
        tail: { lift: 0.16, side: 0.2, curlSide: 0.2, ground: 1 },
        eyes: { open: 0.85, happy: 0.25 },
        mouth: { blep: 0.3 },
        fx: { blush: 0.35 },
        shadow: { scale: 1.04, alpha: 1 },
      },
    },
    {
      // Deep noodle-cat stretch bow + proud high tail + cute yawn
      t: 0.38,
      tangent: 'flat',
      pose: {
        root: { y: 0, pitch: 0.16, pivotY: 0, squash: -0.05 },
        pelvis: { y: 6.5, z: -6.0 },
        chest: { y: -13.0, z: 7.5 },
        head: { y: -17.5, z: 9.5, pitch: -0.38, roll: 0 },
        earL: { pitch: -0.14, splay: 0.26 },
        earR: { pitch: -0.14, splay: 0.26 },
        legFL: { x: -1.0, y: 0, z: 17.5, curl: 0.3 },
        legFR: { x: 1.0, y: 0, z: 17.5, curl: 0.3 },
        legBL: { y: 0, z: -5.0, curl: 0 },
        legBR: { y: 0, z: -5.0, curl: 0 },
        tail: { lift: 1.04, side: 0, curlUp: 0.54, curlSide: 0, ground: 1 },
        eyes: { open: 0.35, happy: 0.85 },
        mouth: { open: 0.58 },
        fx: { blush: 0.45 },
        shadow: { scale: 1.1, alpha: 1 },
      },
    },
    {
      // Hold luxury stretch briefly
      t: 0.5,
      pose: {
        root: { y: 0, pitch: 0.11, pivotY: 0, squash: -0.02 },
        pelvis: { y: 5.0, z: -4.5 },
        chest: { y: -10.0, z: 5.5 },
        head: { y: -13.5, z: 7.0, pitch: -0.28, roll: 0 },
        earL: { pitch: -0.08, splay: 0.18 },
        earR: { pitch: -0.08, splay: 0.18 },
        legFL: { x: -0.8, y: 0, z: 14.0, curl: 0.22 },
        legFR: { x: 0.8, y: 0, z: 14.0, curl: 0.22 },
        legBL: { y: 0, z: -3.5, curl: 0 },
        legBR: { y: 0, z: -3.5, curl: 0 },
        tail: { lift: 0.92, curlUp: 0.44, ground: 1 },
        eyes: { open: 0.72, happy: 0.6 },
        mouth: { open: 0.15 },
        fx: { blush: 0.38 },
        shadow: { scale: 1.06, alpha: 1 },
      },
    },
    {
      // Energetic ear-flapping head shake right!
      t: 0.63,
      pose: {
        root: { y: 1.4, pitch: -0.04, squash: -0.04 },
        head: { y: 1.4, z: 0.6, roll: 0.44, yaw: 0.26 },
        earL: { pitch: -0.28, splay: 0.48 },
        earR: { pitch: 0.22, splay: 0.48 },
        tail: { lift: 0.5, curlUp: 0.22, ground: 1 },
        eyes: { open: 0.25, happy: 0.15, derp: 0.3 },
        mouth: { open: 0 },
        fx: { blush: 0.3 },
      },
    },
    {
      // Energetic ear-flapping head shake left!
      t: 0.71,
      pose: {
        root: { y: 0.8, pitch: 0, squash: 0.02 },
        head: { y: 1.0, z: 0.5, roll: -0.46, yaw: -0.28 },
        earL: { pitch: 0.24, splay: 0.5 },
        earR: { pitch: -0.3, splay: 0.5 },
        tail: { lift: 0.38, curlUp: 0.18, ground: 1 },
        eyes: { open: 0.22, derp: 0.35 },
        fx: { blush: 0.28 },
      },
    },
    {
      // Second whip right
      t: 0.79,
      pose: {
        root: { y: 0.4, pitch: 0, squash: -0.02 },
        head: { y: 0.6, z: 0.3, roll: 0.34, yaw: 0.18 },
        earL: { pitch: -0.18, splay: 0.38 },
        earR: { pitch: 0.18, splay: 0.38 },
        tail: { lift: 0.26, curlUp: 0.12, ground: 1 },
        eyes: { open: 0.68, derp: 0.2 },
        fx: { blush: 0.24 },
      },
    },
    {
      // Rebound left & settle wide-eyed
      t: 0.87,
      pose: {
        root: { y: 0, pitch: 0, squash: 0.02 },
        head: { y: 0.2, z: 0, roll: -0.16, yaw: -0.08 },
        earL: { pitch: 0.08, splay: 0.18 },
        earR: { pitch: -0.08, splay: 0.18 },
        tail: { lift: 0.14, ground: 1 },
        eyes: { open: 1.08, derp: 0.1 },
        fx: { blush: 0.2 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1 },
        shadow: { scale: 1, alpha: 1 },
      },
    },
  ],
}));

function poseWake(t: number): CatPoseData {
  return evalWakeSeq(clamp(t, 0, 1));
}

// 9 & 10. PAW LEFT / PAW RIGHT (0.32s once, 16f, hitAt 0.34, reach {x: ±5, z: 40})
// Skeleton leg sign: legFL is side = -1 (x = -10), legFR is side = +1 (x = +10)
function buildPawSequence(side: -1 | 1): SequenceSpec {
  const activeLeg = side === -1 ? 'legFL' : 'legFR';
  const supportLeg = side === -1 ? 'legFR' : 'legFL';
  const impactField = side === -1 ? 'impactL' : 'impactR';

  return {
    loop: false,
    lag: { ears: 0.025, tail: 0.05 },
    keys: [
      {
        t: 0.0,
        tangent: 'flat',
        pose: {
          eyes: { open: 1.05, derp: 0.1 },
          fx: { [impactField]: 0, blush: 0.15 },
        },
      },
      {
        // Big cartoon anticipation squash (+0.14) + eager wide derpy eyes + paw coiled high!
        t: 0.16,
        tangent: 'flat',
        pose: {
          root: {
            x: -2.8 * side,
            y: 1.2,
            z: -4.2,
            yaw: 0.26 * side,
            pitch: -0.24,
            roll: 0.14 * side,
            squash: 0.14,
          },
          chest: { y: 2.2, z: -2.8, roll: 0.18 * side },
          head: { y: 1.4, z: -1.4, yaw: -0.2 * side, pitch: -0.1, roll: -0.12 * side },
          earL: { pitch: 0.26, splay: 0.14 },
          earR: { pitch: 0.26, splay: 0.14 },
          [activeLeg]: { x: 6.5 * side, y: 18.5, z: -5.5, curl: 0.85 },
          [supportLeg]: { x: -1.2 * side, y: 0, z: 1.8, curl: 0 },
          tail: { lift: 0.45, side: -0.45 * side, curlUp: 0.25 },
          eyes: { open: 1.18, derp: 0.35 },
          mouth: { blep: 0.25 },
          fx: { [impactField]: 0, blush: 0.45 },
        },
      },
      {
        // Explosive reach & slap at hitAt = 0.34!
        t: 0.34,
        tangent: 'hit',
        pose: {
          root: {
            x: 2.0 * side,
            y: 0,
            z: 5.2,
            yaw: -0.24 * side,
            pitch: 0.18,
            roll: -0.13 * side,
            squash: -0.09,
          },
          chest: { y: -3.2, z: 4.5, roll: -0.16 * side },
          head: { y: -2.2, z: 3.4, yaw: 0.14 * side, pitch: 0.14 },
          earL: { pitch: -0.22, splay: 0.24 },
          earR: { pitch: -0.22, splay: 0.24 },
          [activeLeg]: { x: -4.4 * side, y: 1.2, z: 21.5, curl: 0.08 },
          [supportLeg]: { x: -1.6 * side, y: 0, z: -2.4, curl: 0 },
          tail: { lift: 0.65, side: 0.55 * side, curlUp: 0.32 },
          eyes: { open: 1.18, derp: 0.35 },
          mouth: { open: 0.28, blep: 0.35 },
          fx: { [impactField]: 1, blush: 0.45 },
        },
      },
      {
        // Cartoon squash overshoot rebound & impact decay
        t: 0.52,
        pose: {
          root: {
            x: 0.9 * side,
            y: 0.8,
            z: 2.4,
            yaw: -0.1 * side,
            pitch: 0.06,
            roll: -0.05 * side,
            squash: 0.07,
          },
          chest: { y: -1.2, z: 1.8, roll: -0.06 * side },
          head: { y: -0.5, z: 1.2, yaw: 0.05 * side, pitch: 0.05 },
          [activeLeg]: { x: -2.0 * side, y: 3.2, z: 11.5, curl: 0.32 },
          tail: { lift: 0.38, side: 0.24 * side },
          eyes: { open: 1.1, derp: 0.2 },
          mouth: { open: 0.05, blep: 0.15 },
          fx: { [impactField]: 0.56, blush: 0.32 },
        },
      },
      {
        t: 0.78,
        pose: {
          root: { squash: -0.025 },
          eyes: { open: 1.02, derp: 0.05 },
          fx: { [impactField]: 0.14, blush: 0.12 },
        },
      },
      {
        t: 0.92,
        pose: {
          eyes: { open: 1, derp: 0 },
          fx: { [impactField]: 0, blush: 0.04 },
        },
      },
      {
        t: 1.0,
        tangent: 'flat',
        pose: {
          eyes: { open: 1, derp: 0 },
          fx: { [impactField]: 0, blush: 0 },
        },
      },
    ],
  };
}

const evalPawLeftSeq = lazySequence(() => buildPawSequence(-1));
const evalPawRightSeq = lazySequence(() => buildPawSequence(1));

function applyHeadingReadability(
  pose: CatPoseData,
  t: number,
  side: -1 | 1,
  heading: number
): CatPoseData {
  // Heading-aware camera-readable wind-up: when viewing from side profile or behind,
  // elevate and fan the swatting paw slightly outward so the silhouette reads cleanly.
  const u = clamp(t, 0, 1);
  const windupBell = Math.sin(clamp(u / 0.4, 0, 1) * Math.PI);
  const facingBack = Math.max(0, -Math.cos(heading));
  const sideOcclusion = Math.max(0, Math.sin(heading) * side);
  const boost = (0.45 * facingBack + 0.55 * sideOcclusion) * windupBell;

  if (boost > 1e-3) {
    const leg = side === -1 ? pose.legFL : pose.legFR;
    leg.y += 4.8 * boost;
    leg.x += 3.8 * side * boost;
    pose.chest.roll += 0.14 * side * boost;
    pose.root.yaw += 0.1 * side * boost;
  }

  pose.fx.phase = u * TAU;
  return pose;
}

function posePawLeft(t: number, heading = 0): CatPoseData {
  return applyHeadingReadability(evalPawLeftSeq(clamp(t, 0, 1)), t, -1, heading);
}

function posePawRight(t: number, heading = 0): CatPoseData {
  return applyHeadingReadability(evalPawRightSeq(clamp(t, 0, 1)), t, 1, heading);
}

// 11. PAW BOTH (0.40s once, 20f, hitAt 0.35, reach {x: 0, z: 40})
const evalPawBothSeq = lazySequence(() => ({
  loop: false,
  lag: { ears: 0.025, tail: 0.05 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1.05, derp: 0.1 },
        fx: { impactL: 0, impactR: 0, blush: 0.15 },
      },
    },
    {
      // Big cartoon anticipation squash (+0.14) & eager rear-up with wide derpy eyes
      t: 0.17,
      tangent: 'flat',
      pose: {
        root: { y: 4.8, z: -4.8, pitch: -0.48, squash: 0.14 },
        pelvis: { y: -4.0, z: -2.2 },
        chest: { y: 7.2, z: -2.8 },
        head: { y: 6.2, z: -2.2, pitch: 0.24 },
        earL: { pitch: 0.3, splay: 0.18 },
        earR: { pitch: 0.3, splay: 0.18 },
        legFL: { x: -6.8, y: 20.5, z: -2.5, curl: 0.85 },
        legFR: { x: 6.8, y: 20.5, z: -2.5, curl: 0.85 },
        legBL: { y: 0, z: 2.2, curl: 0.18 },
        legBR: { y: 0, z: 2.2, curl: 0.18 },
        tail: { lift: -0.25, curlUp: -0.18 },
        eyes: { open: 1.18, derp: 0.35 },
        mouth: { open: 0.25, blep: 0.25 },
        shadow: { scale: 0.86, alpha: 0.88 },
        fx: { impactL: 0, impactR: 0, blush: 0.45 },
      },
    },
    {
      // Explosive double pounce slap forward at hitAt = 0.35!
      t: 0.35,
      tangent: 'hit',
      pose: {
        root: { y: 0, z: 5.5, pitch: 0.24, squash: -0.09 },
        pelvis: { y: 1.2, z: -1.2 },
        chest: { y: -5.2, z: 4.8 },
        head: { y: -4.6, z: 4.2, pitch: 0.14 },
        earL: { pitch: -0.26, splay: 0.28 },
        earR: { pitch: -0.26, splay: 0.28 },
        legFL: { x: 4.6, y: 0.8, z: 21.0, curl: 0.1 },
        legFR: { x: -4.6, y: 0.8, z: 21.0, curl: 0.1 },
        legBL: { y: 0, z: -3.5, curl: 0 },
        legBR: { y: 0, z: -3.5, curl: 0 },
        tail: { lift: 0.78, curlUp: 0.36 },
        eyes: { open: 1.18, derp: 0.35 },
        mouth: { open: 0.36, blep: 0.35 },
        shadow: { scale: 1.14, alpha: 1 },
        fx: { impactL: 1, impactR: 1, blush: 0.45 },
      },
    },
    {
      // Bouncy jelly squash rebound
      t: 0.54,
      pose: {
        root: { y: 1.0, z: 2.2, pitch: 0.08, squash: 0.085 },
        chest: { y: -1.8, z: 1.6 },
        legFL: { x: 2.0, y: 3.0, z: 10.5, curl: 0.32 },
        legFR: { x: -2.0, y: 3.0, z: 10.5, curl: 0.32 },
        tail: { lift: 0.44, curlUp: 0.18 },
        eyes: { open: 1.1, derp: 0.2 },
        mouth: { open: 0.08, blep: 0.15 },
        fx: { impactL: 0.56, impactR: 0.56, blush: 0.32 },
      },
    },
    {
      t: 0.78,
      pose: {
        root: { squash: -0.03 },
        eyes: { open: 1.02, derp: 0.05 },
        fx: { impactL: 0.14, impactR: 0.14, blush: 0.12 },
      },
    },
    {
      t: 0.92,
      pose: {
        eyes: { open: 1, derp: 0 },
        fx: { impactL: 0, impactR: 0, blush: 0.04 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, derp: 0 },
        fx: { impactL: 0, impactR: 0, blush: 0 },
      },
    },
  ],
}));

function posePawBoth(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const pose = evalPawBothSeq(u);
  pose.fx.phase = u * TAU;
  return pose;
}

// 12. SPIN FALL (2.9s once, 48f, next 'idle')
// snappy spin-up -> dizzy stagger -> big splat squash + jelly bounce -> frantic paw flails,
// dizzy spiral eyes, full goofy blep, sweat drop, orbiting stars -> bouncy hop-up shake
const evalSpinFallSeq = lazySequence(() => ({
  loop: false,
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, dizzy: 0 },
        mouth: { blep: 0 },
        fx: { stars: 0, sweat: 0, blush: 0 },
        shadow: { scale: 1, alpha: 1 },
      },
    },
    {
      // Snappy coil wind-up
      t: 0.06,
      tangent: 'flat',
      pose: {
        root: { y: 0, pitch: 0.09, squash: 0.14 },
        pelvis: { y: -5.5 },
        chest: { y: -6.0 },
        head: { y: -8.0 },
        earL: { pitch: -0.28, splay: 0.24 },
        earR: { pitch: -0.28, splay: 0.24 },
        eyes: { open: 1.15, dizzy: 0 },
        mouth: { blep: 0.2 },
        fx: { stars: 0, sweat: 0.35, blush: 0.3 },
        shadow: { scale: 1.08, alpha: 1 },
      },
    },
    {
      // Peak of 3 fast snappy spins
      t: 0.33,
      pose: {
        root: { y: 2.8, pitch: -0.08, roll: 0.1, squash: -0.06 },
        earL: { pitch: -0.38, splay: 0.36 },
        earR: { pitch: -0.38, splay: 0.36 },
        tail: { lift: 0.38, side: -1.0, curlSide: -0.8 },
        eyes: { open: 1.1, dizzy: 0.55 },
        mouth: { blep: 0.7 },
        fx: { stars: 0.45, sweat: 0.85, blush: 0.5 },
        shadow: { scale: 0.92, alpha: 0.92 },
      },
    },
    {
      // Dizzy stagger left
      t: 0.41,
      pose: {
        root: { x: 5.0, y: 0.3, roll: 0.38, pivotY: 16, squash: 0.04 },
        head: { roll: 0.42, yaw: 0.26 },
        earL: { pitch: -0.2, splay: 0.36 },
        earR: { pitch: -0.3, splay: 0.36 },
        tail: { lift: 0.24, side: 0.58 },
        eyes: { open: 1.05, dizzy: 1 },
        mouth: { blep: 1.0 },
        fx: { stars: 1, sweat: 1, blush: 0.55 },
      },
    },
    {
      // Dizzy stagger right
      t: 0.48,
      pose: {
        root: { x: -4.0, y: 0, roll: -0.34, pivotY: 16, squash: 0.04 },
        head: { roll: -0.38, yaw: -0.24 },
        tail: { lift: 0.18, side: -0.58 },
        eyes: { open: 1.05, dizzy: 1 },
        mouth: { blep: 1.0 },
        fx: { stars: 1, sweat: 1, blush: 0.55 },
      },
    },
    {
      // Big cartoon SPLAT onto side!
      t: 0.55,
      tangent: 'hit',
      pose: {
        root: { x: 2.5, y: 0, pitch: 0.06, roll: 1.38, pivotY: 18, squash: 0.17 },
        pelvis: { y: -8.5, roll: 0.18 },
        chest: { y: -8.5, roll: 0.12 },
        head: { y: -11.5, roll: -0.22, pitch: -0.12 },
        earL: { pitch: -0.32, splay: 0.4 },
        earR: { pitch: -0.32, splay: 0.4 },
        tail: { lift: -0.22, side: 0.78, ground: 1 },
        eyes: { open: 1.05, dizzy: 1 },
        mouth: { blep: 1.0 },
        fx: { stars: 1, sweat: 1, blush: 0.55 },
        shadow: { scale: 1.24, alpha: 1 },
      },
    },
    {
      // Jelly bounce rebound right after splat!
      t: 0.61,
      pose: {
        root: { x: 2.2, y: 2.2, pitch: 0.03, roll: 1.26, pivotY: 18, squash: -0.05 },
        pelvis: { y: -7.0, roll: 0.12 },
        chest: { y: -7.0, roll: 0.06 },
        head: { y: -10.0, roll: -0.14, pitch: -0.06 },
        earL: { pitch: -0.2, splay: 0.32 },
        earR: { pitch: -0.2, splay: 0.32 },
        tail: { lift: -0.18, side: 0.68, ground: 1 },
        eyes: { open: 1.05, dizzy: 1 },
        mouth: { blep: 1.0 },
        fx: { stars: 1, sweat: 1, blush: 0.55 },
        shadow: { scale: 1.12, alpha: 0.94 },
      },
    },
    {
      // Settle on side dizzily with frantic cute paw flails
      t: 0.76,
      tangent: 'flat',
      pose: {
        root: { x: 2.0, y: 0, pitch: 0.04, roll: 1.3, pivotY: 18, squash: 0.09 },
        pelvis: { y: -7.6, roll: 0.15 },
        chest: { y: -7.6, roll: 0.09 },
        head: { y: -10.6, roll: -0.16, pitch: -0.08 },
        earL: { pitch: -0.25, splay: 0.34 },
        earR: { pitch: -0.25, splay: 0.34 },
        tail: { lift: -0.2, side: 0.68, ground: 1 },
        eyes: { open: 1.05, dizzy: 1 },
        mouth: { blep: 1.0 },
        fx: { stars: 1, sweat: 1, blush: 0.5 },
        shadow: { scale: 1.18, alpha: 1 },
      },
    },
    {
      // Bouncy spring hop back upright!
      t: 0.84,
      pose: {
        root: { x: 0, y: 12.8, pitch: -0.14, roll: 0.1, pivotY: 0, squash: -0.12 },
        head: { y: 1.4, roll: 0 },
        legFL: { y: 8.5, curl: 0.62 },
        legFR: { y: 8.5, curl: 0.62 },
        legBL: { y: 9.0, curl: 0.62 },
        legBR: { y: 9.0, curl: 0.62 },
        tail: { lift: 0.58, side: 0, ground: 1 },
        eyes: { open: 1.1, dizzy: 0.3 },
        mouth: { blep: 0.35 },
        fx: { stars: 0.3, sweat: 0.35, blush: 0.35 },
        shadow: { scale: 0.66, alpha: 0.62 },
      },
    },
    {
      // Cushioned landing squash + energetic shake right
      t: 0.9,
      tangent: 'hit',
      pose: {
        root: { x: 0, y: 0, pitch: 0.05, roll: 0, pivotY: 0, squash: 0.11 },
        pelvis: { y: -2.4 },
        chest: { y: -2.4 },
        head: { y: -2.2, roll: 0.38, yaw: 0.22 },
        earL: { pitch: -0.22, splay: 0.42 },
        earR: { pitch: 0.2, splay: 0.42 },
        eyes: { open: 0.35, dizzy: 0 },
        mouth: { blep: 0.1 },
        fx: { stars: 0, sweat: 0.1, blush: 0.2 },
        shadow: { scale: 1.07, alpha: 1 },
      },
    },
    {
      // Energetic shake left
      t: 0.95,
      pose: {
        root: { y: 0.4, squash: -0.03 },
        head: { roll: -0.32, yaw: -0.18 },
        earL: { pitch: 0.18, splay: 0.32 },
        earR: { pitch: -0.18, splay: 0.32 },
        eyes: { open: 0.9, dizzy: 0 },
        mouth: { blep: 0 },
        fx: { stars: 0, sweat: 0, blush: 0.1 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, dizzy: 0 },
        mouth: { blep: 0 },
        fx: { stars: 0, sweat: 0, blush: 0 },
        shadow: { scale: 1, alpha: 1 },
      },
    },
  ],
}));

function poseSpinFall(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const pose = evalSpinFallSeq(u);

  // 3 fast snappy 360-degree spins from t = 0.06 to 0.36
  if (u > 0.06 && u < 0.37) {
    const spinU = sstep(0.06, 0.36, u);
    pose.root.yaw += spinU * 3 * TAU;

    const stepEnv = Math.sin(clamp((u - 0.06) / 0.3, 0, 1) * Math.PI);
    const stepRate = u * TAU * 16;
    pose.legFL.y += Math.max(0, Math.sin(stepRate)) * 5.6 * stepEnv;
    pose.legBR.y += Math.max(0, Math.sin(stepRate + 0.4)) * 5.6 * stepEnv;
    pose.legFR.y += Math.max(0, Math.sin(stepRate + Math.PI)) * 5.6 * stepEnv;
    pose.legBL.y += Math.max(0, Math.sin(stepRate + Math.PI + 0.4)) * 5.6 * stepEnv;
    pose.legFL.curl += 0.45 * stepEnv;
    pose.legFR.curl += 0.45 * stepEnv;
    pose.legBL.curl += 0.45 * stepEnv;
    pose.legBR.curl += 0.45 * stepEnv;
  }

  // Frantic cute paw flails while toppled on side (t = 0.54..0.80)
  if (u > 0.54 && u < 0.8) {
    const flailEnv = Math.sin(clamp((u - 0.54) / 0.26, 0, 1) * Math.PI);
    const flail = u * TAU * 20;
    pose.legFL.y += (5.8 + 4.2 * Math.sin(flail)) * flailEnv;
    pose.legFL.z += 6.5 * Math.cos(flail) * flailEnv;
    pose.legFL.curl += 0.62 * flailEnv;

    pose.legFR.y += (5.8 + 4.2 * Math.sin(flail + Math.PI)) * flailEnv;
    pose.legFR.z += 6.5 * Math.cos(flail + Math.PI) * flailEnv;
    pose.legFR.curl += 0.62 * flailEnv;

    pose.legBL.y += (5.0 + 3.6 * Math.sin(flail + 1.4)) * flailEnv;
    pose.legBL.z += 5.4 * Math.cos(flail + 1.4) * flailEnv;
    pose.legBL.curl += 0.56 * flailEnv;

    pose.legBR.y += (5.0 + 3.6 * Math.sin(flail + Math.PI + 1.4)) * flailEnv;
    pose.legBR.z += 5.4 * Math.cos(flail + Math.PI + 1.4) * flailEnv;
    pose.legBR.curl += 0.56 * flailEnv;
  }

  // Spinning spiral eyes & orbiting stars
  pose.eyes.phase = u * TAU * 10;
  pose.fx.phase = u * TAU * 5;

  return pose;
}

// 13. PURR 360 (2.4s once, 40f, next 'idle')
// joyful bouncy hop-prance 360°, bright happy eyes, full anime blush (1.0), cute blep (0.5), hearts & purr!
const evalPurr360Seq = lazySequence(() => ({
  loop: false,
  lag: { ears: 0.025, tail: 0.04 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, happy: 0 },
        mouth: { blep: 0 },
        fx: { purr: 0, hearts: 0, blush: 0 },
      },
    },
    {
      t: 0.14,
      pose: {
        root: { y: 2.4, pitch: -0.1, squash: -0.055 },
        chest: { y: 2.6 },
        head: { y: 2.2, pitch: -0.15, roll: 0.2 },
        earL: { pitch: 0.24, splay: 0.1 },
        earR: { pitch: 0.24, splay: 0.1 },
        tail: { lift: 1.05, curlUp: 0.58 },
        eyes: { open: 1.05, happy: 1 },
        mouth: { blep: 0.5 },
        fx: { purr: 1, hearts: 0.95, blush: 1.0 },
      },
    },
    {
      t: 0.5,
      pose: {
        root: { y: 3.2, pitch: -0.12, squash: -0.065 },
        chest: { y: 3.0 },
        head: { y: 2.5, pitch: -0.18, roll: -0.2 },
        earL: { pitch: 0.26, splay: 0.12 },
        earR: { pitch: 0.26, splay: 0.12 },
        tail: { lift: 1.12, curlUp: 0.64 },
        eyes: { open: 1.05, happy: 1 },
        mouth: { blep: 0.5 },
        fx: { purr: 1, hearts: 1, blush: 1.0 },
      },
    },
    {
      t: 0.84,
      pose: {
        root: { y: 2.0, pitch: -0.08, squash: -0.04 },
        chest: { y: 1.8 },
        head: { y: 1.6, pitch: -0.1, roll: 0.14 },
        tail: { lift: 0.9, curlUp: 0.46 },
        eyes: { open: 1.02, happy: 0.92 },
        mouth: { blep: 0.4 },
        fx: { purr: 0.88, hearts: 0.8, blush: 0.85 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, happy: 0 },
        mouth: { blep: 0 },
        fx: { purr: 0, hearts: 0, blush: 0 },
      },
    },
  ],
}));

function posePurr360(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const pose = evalPurr360Seq(u);

  // Smooth joyful 360-degree pirouette
  const turnU = sstep(0.05, 0.9, u);
  pose.root.yaw += turnU * TAU;

  // Bouncy joyful hop-prance with anime squash-and-stretch
  const pranceEnv = Math.sin(clamp((u - 0.03) / 0.9, 0, 1) * Math.PI);
  const prancePhase = u * TAU * 6;
  const bounce = Math.abs(Math.sin(prancePhase));
  const liftA = Math.max(0, Math.sin(prancePhase));
  const liftB = Math.max(0, Math.sin(prancePhase + Math.PI));

  pose.root.y += 3.6 * bounce * pranceEnv;
  pose.root.squash += (0.065 - 0.12 * bounce) * pranceEnv;

  pose.legFL.y += 7.8 * liftA * pranceEnv;
  pose.legFL.curl += 0.65 * liftA * pranceEnv;
  pose.legBR.y += 6.6 * liftA * pranceEnv;
  pose.legBR.curl += 0.58 * liftA * pranceEnv;

  pose.legFR.y += 7.8 * liftB * pranceEnv;
  pose.legFR.curl += 0.65 * liftB * pranceEnv;
  pose.legBL.y += 6.6 * liftB * pranceEnv;
  pose.legBL.curl += 0.58 * liftB * pranceEnv;

  // High happy quivering tail
  pose.tail.wave = 0.55 * pranceEnv;
  pose.tail.side += 0.24 * Math.sin(u * TAU * 10) * pranceEnv;
  pose.tail.phase = u * TAU * 6;

  pose.fx.phase = u * TAU * 2.8;
  pose.shadow.scale = 1 - 0.12 * bounce * pranceEnv;

  return pose;
}

// 14. STRETCH (2.6s loop, 24f)
function poseStretch(t: number): CatPoseData {
  return computeStretchPose(t, 1);
}

// 15. MEOW (0.92s once, 28f, next 'idle')
function poseMeow(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const base = clonePose(getRest());
  const env = meowEnvelope(u);
  // Proud bouncy stance under the expressive meow overlay
  base.root.y += 1.2 * env;
  base.root.pitch -= 0.09 * env;
  base.tail.lift += 0.55 * env;
  base.tail.curlUp += 0.32 * env;
  base.tail.wave = 0.28;
  base.tail.phase = u * TAU;
  return applyMeowOverlay(base, u, 0.85);
}

// 16. ROLL (0.50s loop, 24f) - brisk bouncy rubber-ball somersault with squash-and-stretch & derp!
function poseRoll(t: number): CatPoseData {
  const u = wrap01(t);
  const rest = getRest();
  const pose = clonePose(rest);

  // Rotate around torso center (pelvis.y=25, chest.y=27) so the ball rolls cleanly across the ground
  pose.root.pivotY = 26;
  pose.root.pitch += u * TAU;
  const arc = 0.5 - 0.5 * Math.cos(u * TAU);
  pose.root.y += 2.6 + 4.8 * arc;
  // Rubber-ball jelly squash-and-stretch synced to bounce peaks
  pose.root.squash += 0.1 + 0.075 * Math.cos(u * TAU);

  // Tightly tucked plush ball torso around (0, 26, 0)
  pose.pelvis.z += 6.8;
  pose.pelvis.y -= 1.0;
  pose.chest.z -= 5.8;
  pose.chest.y -= 1.0;

  pose.head.z -= 11.2;
  pose.head.y -= 16.2;
  pose.head.pitch += 0.65;

  pose.earL.pitch -= 0.34;
  pose.earL.splay += 0.26;
  pose.earR.pitch -= 0.34;
  pose.earR.splay += 0.26;

  // All four paws tucked neatly into the bouncing rubber ball
  pose.legFL.z -= 9.5;
  pose.legFL.y += 12.2;
  pose.legFL.curl += 0.96;

  pose.legFR.z -= 9.5;
  pose.legFR.y += 12.2;
  pose.legFR.curl += 0.96;

  pose.legBL.z += 9.5;
  pose.legBL.y += 12.2;
  pose.legBL.curl += 0.96;

  pose.legBR.z += 9.5;
  pose.legBR.y += 12.2;
  pose.legBR.curl += 0.96;

  // Tail hugged tightly along the curled back
  pose.tail.lift += 0.45;
  pose.tail.curlUp += 0.95;
  pose.tail.wave = 0.14;
  pose.tail.phase = u * TAU;

  pose.eyes.open = 1.05;
  pose.eyes.happy = 0.72;
  pose.eyes.derp = 0.5;
  pose.mouth.blep = 0.35;
  pose.fx.blush = 0.5;

  pose.shadow.scale = 0.92 - 0.16 * arc;
  pose.shadow.alpha = 0.92 - 0.16 * arc;

  return pose;
}

// ============================================================================
// Public Registry & Exports
// ============================================================================

export const STRIDE_LENGTHS = {
  walk: 44,
  run: 106,
} as const;

export const CLIP_NAMES: readonly ClipName[] = [
  'idle',
  'walk',
  'run',
  'sit',
  'loading',
  'lieDown',
  'sleep',
  'wake',
  'pawLeft',
  'pawRight',
  'pawBoth',
  'spinFall',
  'purr360',
  'stretch',
  'meow',
  'roll',
] as const;

export const CLIPS: Record<ClipName, ClipDefinition> = {
  idle: {
    id: 'idle',
    label: 'Idle',
    duration: 4.0,
    loop: true,
    frames: 32,
    pose: poseIdle,
  },
  walk: {
    id: 'walk',
    label: 'Walk',
    duration: 0.6,
    loop: true,
    frames: 16,
    strideLength: STRIDE_LENGTHS.walk,
    pose: poseWalk,
  },
  run: {
    id: 'run',
    label: 'Run',
    duration: 0.4,
    loop: true,
    frames: 16,
    strideLength: STRIDE_LENGTHS.run,
    pose: poseRun,
  },
  sit: {
    id: 'sit',
    label: 'Sit',
    duration: 4.0,
    loop: true,
    frames: 32,
    pose: poseSit,
  },
  loading: {
    id: 'loading',
    label: 'Loading',
    duration: 3.0,
    loop: true,
    frames: 32,
    pose: poseLoading,
  },
  lieDown: {
    id: 'lieDown',
    label: 'Lie Down',
    duration: 1.75,
    loop: false,
    frames: 28,
    next: 'sleep',
    pose: poseLieDown,
  },
  sleep: {
    id: 'sleep',
    label: 'Sleep',
    duration: 3.4,
    loop: true,
    frames: 32,
    pose: poseSleep,
  },
  wake: {
    id: 'wake',
    label: 'Wake',
    duration: 2.1,
    loop: false,
    frames: 36,
    next: 'idle',
    pose: poseWake,
  },
  pawLeft: {
    id: 'pawLeft',
    label: 'Paw Left',
    duration: 0.32,
    loop: false,
    frames: 16,
    hitAt: 0.34,
    reach: { x: -5, z: 40 },
    pose: posePawLeft,
  },
  pawRight: {
    id: 'pawRight',
    label: 'Paw Right',
    duration: 0.32,
    loop: false,
    frames: 16,
    hitAt: 0.34,
    reach: { x: 5, z: 40 },
    pose: posePawRight,
  },
  pawBoth: {
    id: 'pawBoth',
    label: 'Paw Both',
    duration: 0.4,
    loop: false,
    frames: 20,
    hitAt: 0.35,
    reach: { x: 0, z: 40 },
    pose: posePawBoth,
  },
  spinFall: {
    id: 'spinFall',
    label: 'Spin Fall',
    duration: 2.9,
    loop: false,
    frames: 48,
    next: 'idle',
    pose: poseSpinFall,
  },
  purr360: {
    id: 'purr360',
    label: 'Purr 360',
    duration: 2.4,
    loop: false,
    frames: 40,
    next: 'idle',
    pose: posePurr360,
  },
  stretch: {
    id: 'stretch',
    label: 'Stretch',
    duration: 2.6,
    loop: true,
    frames: 24,
    pose: poseStretch,
  },
  meow: {
    id: 'meow',
    label: 'Meow',
    duration: 0.92,
    loop: false,
    frames: 28,
    next: 'idle',
    pose: poseMeow,
  },
  roll: {
    id: 'roll',
    label: 'Roll',
    duration: 0.5,
    loop: true,
    frames: 24,
    pose: poseRoll,
  },
};

export function getClipPose(clip: ClipName, t: number, heading = 0): CatPoseData {
  const def = CLIPS[clip] ?? CLIPS.idle;
  const normalized = def.loop ? wrap01(t) : clamp(t, 0, 1);
  return def.pose(normalized, heading);
}
