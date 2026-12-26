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
  eyes: ['open', 'lookX', 'lookY', 'happy', 'dizzy', 'phase'],
  mouth: ['open'],
  spinner: ['alpha', 'phase'],
  shadow: ['alpha', 'scale'],
  fx: ['zzz', 'hearts', 'stars', 'impactL', 'impactR', 'purr', 'meow', 'loud', 'boil', 'phase'],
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
  duration: 1.1,
  attackEnd: 0.16,
  sustainEnd: 0.62,
  releaseEnd: 0.94,
  boilHz: 9,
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
    // Subtle organic vocal dip across the "mee-a-ow" sustain
    const u = (t - MEOW_TIMING.attackEnd) / (MEOW_TIMING.sustainEnd - MEOW_TIMING.attackEnd);
    return 0.92 + 0.08 * Math.sin(u * Math.PI);
  }
  if (t < MEOW_TIMING.releaseEnd) {
    return 1 - sstep(MEOW_TIMING.sustainEnd, MEOW_TIMING.releaseEnd, t);
  }
  return 0;
}

/**
 * Composes an expressive meow (tilted head, vibrating open mouth, ear perk,
 * and animated boil speech bubble) onto any existing pose without mutating it.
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

  const intensity = env * (0.65 + 0.35 * loud);
  const vibrato = 0.84 + 0.16 * Math.sin(u * TAU * 8.5);
  const boilStep = Math.floor(u * MEOW_TIMING.duration * MEOW_TIMING.boilHz) % 3;

  out.head.pitch -= 0.28 * intensity;
  out.head.y += 2.4 * intensity;
  out.head.roll += 0.06 * Math.sin(u * TAU * 1.5) * intensity;
  out.chest.y += 1.6 * intensity;

  out.earL.pitch += 0.14 * intensity;
  out.earR.pitch += 0.14 * intensity;
  out.earL.splay += 0.08 * intensity;
  out.earR.splay += 0.08 * intensity;

  out.mouth.open = clamp(Math.max(out.mouth.open, env * vibrato * (0.72 + 0.28 * loud)), 0, 1);
  out.eyes.happy = clamp(Math.max(out.eyes.happy, 0.38 * env), 0, 1);

  out.fx.meow = clamp(Math.max(out.fx.meow, env), 0, 1);
  out.fx.loud = clamp(Math.max(out.fx.loud, loud), 0, 1);
  out.fx.boil = boilStep / 2;
  out.fx.phase = u * TAU;

  return out;
}

// ============================================================================
// Elongated Stretch / Grip Pose
// ============================================================================

/**
 * Computes the elongated reaching grip pose for the `stretch` clip and drag-grab interaction.
 * `phase` is normalized loop time in [0, 1]; `liftHeight` scales elongation (default 1).
 */
export function computeStretchPose(phase: number, liftHeight = 1): CatPoseData {
  const p = wrap01(phase);
  const s = clamp(liftHeight > 2.2 ? liftHeight / 36 : liftHeight, 0.25, 1.65);
  const pose = clonePose(getRest());

  const breathe = Math.sin(p * TAU * 2);
  const sway = Math.sin(p * TAU);
  const kneadL = Math.max(0, Math.sin(p * TAU * 2));
  const kneadR = Math.max(0, Math.sin(p * TAU * 2 + Math.PI));

  pose.root.y += 3.2 * s + 0.6 * breathe;
  pose.root.pitch -= 0.42 * s;
  pose.root.roll += 0.04 * sway;
  pose.root.squash -= 0.1 * s + 0.015 * breathe;

  pose.chest.y += 9.5 * s + 0.8 * breathe;
  pose.chest.z += 5.5 * s;
  pose.chest.roll += 0.04 * sway;

  pose.pelvis.y -= 5.0 * s - 0.5 * breathe;
  pose.pelvis.z -= 6.0 * s;
  pose.pelvis.roll -= 0.05 * sway;

  pose.head.y += 9.0 * s + 0.5 * breathe;
  pose.head.z += 5.0 * s;
  pose.head.pitch -= 0.22 * s;
  pose.head.roll += 0.08 * sway;

  pose.earL.pitch += 0.18;
  pose.earR.pitch += 0.18;
  pose.earL.splay += 0.05 * Math.sin(p * TAU * 3);
  pose.earR.splay -= 0.05 * Math.sin(p * TAU * 3);

  // Front paws gripping & gently kneading up high (legFL at x=-10, legFR at x=+10)
  pose.legFL.x += 1.6;
  pose.legFL.y += 14.5 * s + 1.2 * kneadL;
  pose.legFL.z += 15.5 * s + 1.0 * kneadL;
  pose.legFL.curl += 0.45 + 0.18 * kneadL;

  pose.legFR.x -= 1.6;
  pose.legFR.y += 14.5 * s + 1.2 * kneadR;
  pose.legFR.z += 15.5 * s + 1.0 * kneadR;
  pose.legFR.curl += 0.45 + 0.18 * kneadR;

  // Hind legs stretched back & dangling softly
  pose.legBL.z -= 8.5 * s;
  pose.legBL.y += 1.8 * s + 0.8 * Math.sin(p * TAU + 0.5);
  pose.legBL.curl += 0.22;

  pose.legBR.z -= 8.5 * s;
  pose.legBR.y += 1.8 * s + 0.8 * Math.sin(p * TAU + Math.PI + 0.5);
  pose.legBR.curl += 0.22;

  // Lazy dangling tail sway
  pose.tail.lift -= 0.35;
  pose.tail.side += 0.38 * sway;
  pose.tail.curlSide += 0.32 * Math.sin(p * TAU - 0.6);
  pose.tail.wave = 0.28;
  pose.tail.phase = p * TAU;

  // Curious upward gaze + gentle blink near p = 0.72
  const blink =
    p > 0.68 && p < 0.76
      ? 1 - Math.sin(((p - 0.68) / 0.08) * Math.PI)
      : 1;
  pose.eyes.open = clamp(blink, 0, 1);
  pose.eyes.lookY = 0.55;
  pose.eyes.lookX = 0.2 * sway;

  pose.shadow.scale = clamp(1 - 0.14 * s, 0.72, 1);
  pose.shadow.alpha = clamp(1 - 0.12 * s, 0.72, 1);

  return pose;
}

// ============================================================================
// Procedural Clip Builders (all 16 clips)
// ============================================================================

// 1. IDLE (4.0s loop, 32f)
const evalIdleSeq = lazySequence(() => ({
  loop: true,
  lag: { head: 0.03, ears: 0.06, tail: 0.09 },
  keys: [
    {
      t: 0.0,
      pose: {
        root: { squash: 0 },
        chest: { y: 0 },
        pelvis: { y: 0 },
        head: { roll: 0.02, yaw: 0.0, pitch: 0.0 },
        earL: { pitch: 0.0, splay: 0.0 },
        earR: { pitch: 0.0, splay: 0.0 },
        tail: { side: 0.0, curlSide: 0.0, lift: 0.05 },
        eyes: { open: 1, lookX: 0 },
      },
    },
    {
      t: 0.25,
      pose: {
        root: { squash: -0.022 },
        chest: { y: 1.1 },
        pelvis: { y: 0.5 },
        head: { roll: 0.09, yaw: 0.08, pitch: -0.03 },
        earL: { pitch: 0.16, splay: 0.12 },
        earR: { pitch: 0.02, splay: 0.0 },
        tail: { side: 0.34, curlSide: 0.28, lift: 0.12 },
        eyes: { open: 1, lookX: 0.18 },
      },
    },
    {
      t: 0.5,
      pose: {
        root: { squash: 0.018 },
        chest: { y: -0.8 },
        pelvis: { y: -0.4 },
        head: { roll: -0.04, yaw: -0.04, pitch: 0.02 },
        earL: { pitch: 0.0, splay: 0.0 },
        earR: { pitch: 0.0, splay: 0.0 },
        tail: { side: 0.0, curlSide: -0.1, lift: 0.04 },
        eyes: { open: 1, lookX: -0.12 },
      },
    },
    {
      t: 0.56,
      tangent: 'flat',
      pose: {
        root: { squash: 0.01 },
        chest: { y: -0.4 },
        pelvis: { y: -0.2 },
        head: { roll: -0.06, yaw: -0.06, pitch: 0.02 },
        tail: { side: -0.18, curlSide: -0.22, lift: 0.02 },
        eyes: { open: 1, lookX: -0.14 },
      },
    },
    {
      t: 0.595,
      tangent: 'hit',
      pose: {
        root: { squash: 0.01 },
        chest: { y: -0.3 },
        pelvis: { y: -0.15 },
        head: { roll: -0.07, yaw: -0.06, pitch: 0.03 },
        tail: { side: -0.24, curlSide: -0.26, lift: 0.02 },
        eyes: { open: 0, lookX: -0.12 },
      },
    },
    {
      t: 0.635,
      tangent: 'flat',
      pose: {
        root: { squash: -0.005 },
        chest: { y: 0.2 },
        pelvis: { y: 0.1 },
        head: { roll: -0.07, yaw: -0.05, pitch: 0.01 },
        tail: { side: -0.3, curlSide: -0.28, lift: 0.05 },
        eyes: { open: 1, lookX: -0.08 },
      },
    },
    {
      t: 0.78,
      pose: {
        root: { squash: -0.024 },
        chest: { y: 1.15 },
        pelvis: { y: 0.5 },
        head: { roll: -0.08, yaw: -0.05, pitch: -0.02 },
        earL: { pitch: 0.0, splay: 0.0 },
        earR: { pitch: 0.18, splay: 0.14 },
        tail: { side: -0.32, curlSide: -0.26, lift: 0.12 },
        eyes: { open: 1, lookX: -0.1 },
      },
    },
    {
      t: 1.0,
      pose: {
        root: { squash: 0 },
        chest: { y: 0 },
        pelvis: { y: 0 },
        head: { roll: 0.02, yaw: 0.0, pitch: 0.0 },
        earL: { pitch: 0.0, splay: 0.0 },
        earR: { pitch: 0.0, splay: 0.0 },
        tail: { side: 0.0, curlSide: 0.0, lift: 0.05 },
        eyes: { open: 1, lookX: 0 },
      },
    },
  ],
}));

function poseIdle(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalIdleSeq(u);
  pose.tail.wave = 0.24;
  pose.tail.phase = u * TAU;
  return pose;
}

// 2. WALK (0.72s loop, 16f, stride 40) - 4-beat feline walk: BL -> FL -> BR -> FR
function evalWalkLeg(phase: number, offset: number): { y: number; z: number; curl: number } {
  const p = wrap01(phase - offset);
  const swingFrac = 0.34;
  if (p < swingFrac) {
    // Swing forward: arc paw up and curl gracefully
    const u = p / swingFrac;
    const ease = u * u * (3 - 2 * u);
    const arc = Math.sin(u * Math.PI);
    return {
      z: lerp(-12.5, 12.5, ease),
      y: 6.4 * Math.pow(arc, 0.85),
      curl: 0.65 * Math.sin(Math.min(1, u * 1.15) * Math.PI),
    };
  }
  // Stance: linear sweep backward matching ground travel
  const u = (p - swingFrac) / (1 - swingFrac);
  return {
    z: lerp(12.5, -12.5, u),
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

  // Double-frequency vertical bob & opposing pelvis/chest roll
  const bob = Math.sin(u * TAU * 2);
  const sway = Math.sin(u * TAU);

  pose.root.y += 1.6 * Math.max(0, bob);
  pose.root.x += 1.1 * sway;
  pose.root.pitch += 0.04 * Math.cos(u * TAU * 2);
  pose.root.squash -= 0.02 * bob;

  pose.pelvis.y += 1.2 * Math.sin(u * TAU * 2 + 0.35);
  pose.pelvis.roll += 0.09 * Math.sin(u * TAU);
  pose.pelvis.x += 0.9 * sway;

  pose.chest.y += 1.0 * Math.sin(u * TAU * 2 - 0.45);
  pose.chest.roll -= 0.08 * Math.sin(u * TAU + 0.25);
  pose.chest.x -= 0.6 * sway;

  // Feline stabilized head with slight follow-through lag
  const headU = wrap01(u - 0.05);
  pose.head.y -= 0.55 * Math.sin(headU * TAU * 2);
  pose.head.z += 1.2;
  pose.head.pitch -= 0.03 * Math.cos(headU * TAU * 2);
  pose.head.roll += 0.03 * Math.sin(headU * TAU);

  // Ears bob gently with lag
  const earU = wrap01(u - 0.09);
  pose.earL.pitch += 0.05 * Math.sin(earU * TAU * 2);
  pose.earR.pitch += 0.05 * Math.sin(earU * TAU * 2 + 0.3);

  // Sinuous tail waving gracefully behind
  const tailU = wrap01(u - 0.12);
  pose.tail.lift += 0.32 + 0.06 * Math.sin(tailU * TAU * 2);
  pose.tail.side += 0.36 * Math.sin(tailU * TAU);
  pose.tail.curlSide += 0.28 * Math.cos(tailU * TAU);
  pose.tail.wave = 0.38;
  pose.tail.phase = tailU * TAU;

  pose.shadow.scale = 1 - 0.04 * Math.max(0, bob);

  return pose;
}

// 3. RUN (0.44s loop, 12f, stride 100) - energetic gallop with airborne suspension
const evalRunSeq = lazySequence(() => ({
  loop: true,
  lag: { head: 0.035, ears: 0.06, tail: 0.1 },
  keys: [
    {
      // Hind drive / gather
      t: 0.0,
      pose: {
        root: { y: 1.5, pitch: -0.18, squash: 0.06 },
        pelvis: { y: -1.5, z: 3.5 },
        chest: { y: 2.0, z: -2.0 },
        head: { y: 1.0, z: 2.0, pitch: 0.14 },
        earL: { pitch: -0.36, splay: 0.26 },
        earR: { pitch: -0.36, splay: 0.26 },
        legFL: { y: 7.5, z: 10, curl: 0.65 },
        legFR: { y: 9.0, z: 14, curl: 0.55 },
        legBL: { y: 0.0, z: 7, curl: 0.1 },
        legBR: { y: 1.5, z: 11, curl: 0.2 },
        tail: { lift: 0.08, curlUp: -0.15 },
        shadow: { scale: 0.94, alpha: 0.92 },
      },
    },
    {
      // Launch into extended airborne suspension
      t: 0.35,
      pose: {
        root: { y: 10.5, pitch: -0.04, squash: -0.08 },
        pelvis: { y: 1.5, z: -5.0 },
        chest: { y: 1.5, z: 5.5 },
        head: { y: 0.5, z: 4.5, pitch: 0.05 },
        earL: { pitch: -0.42, splay: 0.3 },
        earR: { pitch: -0.42, splay: 0.3 },
        legFL: { y: 6.5, z: 18, curl: 0.25 },
        legFR: { y: 8.0, z: 16, curl: 0.35 },
        legBL: { y: 9.5, z: -18, curl: 0.3 },
        legBR: { y: 8.0, z: -15, curl: 0.35 },
        tail: { lift: -0.04, curlUp: -0.22 },
        shadow: { scale: 0.66, alpha: 0.6 },
      },
    },
    {
      // Front strike & vault
      t: 0.68,
      tangent: 'hit',
      pose: {
        root: { y: 1.0, pitch: 0.22, squash: 0.08 },
        pelvis: { y: 3.0, z: -1.0 },
        chest: { y: -2.0, z: 2.5 },
        head: { y: -1.5, z: 3.5, pitch: -0.16 },
        earL: { pitch: -0.32, splay: 0.22 },
        earR: { pitch: -0.32, splay: 0.22 },
        legFL: { y: 0.0, z: 8, curl: 0.05 },
        legFR: { y: 1.0, z: 3, curl: 0.1 },
        legBL: { y: 8.5, z: -5, curl: 0.65 },
        legBR: { y: 7.0, z: -1, curl: 0.6 },
        tail: { lift: 0.18, curlUp: -0.1 },
        shadow: { scale: 0.96, alpha: 0.94 },
      },
    },
    {
      // Compressed mid-gather
      t: 0.86,
      pose: {
        root: { y: 3.5, pitch: 0.04, squash: 0.04 },
        pelvis: { y: 0.0, z: 4.5 },
        chest: { y: 0.5, z: -3.5 },
        head: { y: 0.5, z: 1.5, pitch: 0.04 },
        earL: { pitch: -0.38, splay: 0.28 },
        earR: { pitch: -0.38, splay: 0.28 },
        legFL: { y: 6.5, z: -12, curl: 0.65 },
        legFR: { y: 8.0, z: -9, curl: 0.68 },
        legBL: { y: 4.5, z: 14, curl: 0.45 },
        legBR: { y: 3.0, z: 16, curl: 0.35 },
        tail: { lift: 0.12, curlUp: -0.14 },
        shadow: { scale: 0.85, alpha: 0.82 },
      },
    },
    {
      t: 1.0,
      pose: {
        root: { y: 1.5, pitch: -0.18, squash: 0.06 },
        pelvis: { y: -1.5, z: 3.5 },
        chest: { y: 2.0, z: -2.0 },
        head: { y: 1.0, z: 2.0, pitch: 0.14 },
        earL: { pitch: -0.36, splay: 0.26 },
        earR: { pitch: -0.36, splay: 0.26 },
        legFL: { y: 7.5, z: 10, curl: 0.65 },
        legFR: { y: 9.0, z: 14, curl: 0.55 },
        legBL: { y: 0.0, z: 7, curl: 0.1 },
        legBR: { y: 1.5, z: 11, curl: 0.2 },
        tail: { lift: 0.08, curlUp: -0.15 },
        shadow: { scale: 0.94, alpha: 0.92 },
      },
    },
  ],
}));

function poseRun(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalRunSeq(u);
  pose.tail.wave = 0.48;
  pose.tail.phase = u * TAU * 2;
  pose.tail.side += 0.12 * Math.sin(u * TAU);
  return pose;
}

// 4. SIT (4.0s loop, 32f)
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
  lag: { head: 0.03, ears: 0.06, tail: 0.08 },
  keys: [
    {
      t: 0.0,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0 },
        eyes: { open: 1, lookX: 0 },
      },
    },
    {
      t: 0.28,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: -0.022 },
        chest: { y: 5.5, z: -3.5 },
        head: { y: 5.2, z: -5.5, pitch: 0.08, roll: 0.07, yaw: 0.06 },
        earL: { pitch: 0.15, splay: 0.1 },
        tail: { lift: -0.58, side: 0.8, curlSide: 1.35, ground: 1 },
        eyes: { open: 1, lookX: 0.14 },
      },
    },
    {
      t: 0.56,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.015 },
        chest: { y: 4.0, z: -3.5 },
        head: { y: 4.2, z: -5.5, pitch: 0.12, roll: -0.04, yaw: -0.05 },
        tail: { lift: -0.58, side: 0.7, curlSide: 1.18, ground: 1 },
        eyes: { open: 1, lookX: -0.1 },
      },
    },
    {
      t: 0.6,
      tangent: 'hit',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.012 },
        chest: { y: 4.1, z: -3.5 },
        head: { y: 4.2, z: -5.5, pitch: 0.12, roll: -0.05, yaw: -0.05 },
        tail: { lift: -0.58, side: 0.72, curlSide: 1.2, ground: 1 },
        eyes: { open: 0, lookX: -0.1 },
      },
    },
    {
      t: 0.64,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0.0 },
        chest: { y: 4.5, z: -3.5 },
        head: { y: 4.5, z: -5.5, pitch: 0.1, roll: -0.05, yaw: -0.04 },
        tail: { lift: -0.58, side: 0.75, curlSide: 1.25, ground: 1 },
        eyes: { open: 1, lookX: -0.08 },
      },
    },
    {
      t: 0.82,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: -0.02 },
        chest: { y: 5.3, z: -3.5 },
        head: { y: 5.1, z: -5.5, pitch: 0.09, roll: -0.06, yaw: -0.04 },
        earR: { pitch: 0.18, splay: 0.14 },
        tail: { lift: -0.58, side: 0.82, curlSide: 1.38, ground: 1 },
        eyes: { open: 1, lookX: -0.06 },
      },
    },
    {
      t: 1.0,
      pose: {
        ...SIT_BASE_POSE,
        root: { y: 0, pitch: -0.12, squash: 0 },
        eyes: { open: 1, lookX: 0 },
      },
    },
  ],
}));

function poseSit(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalSitSeq(u);
  pose.tail.wave = 0.12;
  pose.tail.phase = u * TAU;
  return pose;
}

// 5. LOADING (3.2s loop, 32f) - seated curious tilts + forehead spinner active
const evalLoadingSeq = lazySequence(() => ({
  loop: true,
  lag: { ears: 0.05, tail: 0.08 },
  keys: [
    {
      t: 0.0,
      pose: {
        ...SIT_BASE_POSE,
        head: { y: 4.6, z: -2.4, pitch: 0.14, roll: 0.0, yaw: 0.0 },
        earL: { pitch: 0.08, splay: 0.04 },
        earR: { pitch: 0.08, splay: 0.04 },
        eyes: { open: 1, lookX: 0, lookY: 0.15 },
        spinner: { alpha: 1 },
      },
    },
    {
      t: 0.25,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        chest: { y: 4.1, z: -2.0, roll: 0.06 },
        head: { y: 4.8, z: -2.3, pitch: 0.1, roll: 0.27, yaw: 0.16 },
        earL: { pitch: 0.18, splay: 0.12 },
        earR: { pitch: -0.04, splay: 0.02 },
        eyes: { open: 1, lookX: 0.32, lookY: 0.24 },
        tail: { lift: -0.38, side: 0.76, curlSide: 1.2, ground: 0.92 },
        spinner: { alpha: 1 },
      },
    },
    {
      t: 0.5,
      pose: {
        ...SIT_BASE_POSE,
        head: { y: 4.6, z: -2.4, pitch: 0.14, roll: 0.0, yaw: 0.0 },
        earL: { pitch: 0.08, splay: 0.04 },
        earR: { pitch: 0.08, splay: 0.04 },
        eyes: { open: 1, lookX: 0, lookY: 0.15 },
        spinner: { alpha: 1 },
      },
    },
    {
      t: 0.75,
      tangent: 'flat',
      pose: {
        ...SIT_BASE_POSE,
        chest: { y: 4.1, z: -2.0, roll: -0.06 },
        head: { y: 4.8, z: -2.3, pitch: 0.1, roll: -0.27, yaw: -0.16 },
        earL: { pitch: -0.04, splay: 0.02 },
        earR: { pitch: 0.18, splay: 0.12 },
        eyes: { open: 1, lookX: -0.32, lookY: 0.24 },
        tail: { lift: -0.38, side: 0.62, curlSide: 1.05, ground: 0.92 },
        spinner: { alpha: 1 },
      },
    },
    {
      t: 1.0,
      pose: {
        ...SIT_BASE_POSE,
        head: { y: 4.6, z: -2.4, pitch: 0.14, roll: 0.0, yaw: 0.0 },
        earL: { pitch: 0.08, splay: 0.04 },
        earR: { pitch: 0.08, splay: 0.04 },
        eyes: { open: 1, lookX: 0, lookY: 0.15 },
        spinner: { alpha: 1 },
      },
    },
  ],
}));

function poseLoading(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalLoadingSeq(u);
  pose.spinner.alpha = 1;
  pose.spinner.phase = u * TAU * 2;
  pose.tail.wave = 0.15;
  pose.tail.phase = u * TAU;
  return pose;
}

// 6. LIE DOWN (2.1s once, 32f, next 'sleep') - standing -> sitting -> crouching -> curled on side
// Note: lower pelvis/chest/head Y rather than root.y so ground-lift clamp keeps the cat grounded.
const SLEEP_CURLED_POSE: DeepPartialPose = {
  root: { y: 0, pitch: 0.04, roll: 0.26, pivotY: 12, squash: 0.08 },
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
  eyes: { open: 0, happy: 0.2 },
  shadow: { scale: 1.14, alpha: 1 },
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
        shadow: { scale: 1, alpha: 1 },
      },
    },
    {
      // Seated phase
      t: 0.3,
      pose: {
        ...SIT_BASE_POSE,
        eyes: { open: 0.85 },
      },
    },
    {
      // Crouching loaf phase
      t: 0.62,
      pose: {
        root: { y: 0, pitch: 0.04, roll: 0.04, pivotY: 10, squash: 0.06 },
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
        eyes: { open: 0.35 },
        shadow: { scale: 1.08, alpha: 1 },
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

// 7. SLEEP (3.6s loop, 32f) - curled loaf nap, slow breathing squash, closed eyes, fx.zzz = 1
const evalSleepSeq = lazySequence(() => ({
  loop: true,
  keys: [
    {
      t: 0.0,
      pose: {
        ...SLEEP_CURLED_POSE,
        fx: { zzz: 1 },
      },
    },
    {
      t: 0.45,
      pose: {
        ...SLEEP_CURLED_POSE,
        root: { y: 0, pitch: 0.03, roll: 0.26, pivotY: 12, squash: 0.02 },
        pelvis: { x: -2.0, y: -12.8, z: -1.5, roll: 0.24 },
        chest: { x: 1.5, y: -13.2, z: -2.5, roll: 0.18 },
        head: { x: 9.5, y: -28.0, z: -12.0, yaw: 0.95, pitch: 0.14, roll: -0.2 },
        earL: { pitch: -0.1, splay: 0.18 },
        earR: { pitch: -0.1, splay: 0.18 },
        tail: { lift: -0.7, side: 0.98, curlSide: 1.52, ground: 1 },
        shadow: { scale: 1.18, alpha: 1 },
        fx: { zzz: 1 },
      },
    },
    {
      t: 1.0,
      pose: {
        ...SLEEP_CURLED_POSE,
        fx: { zzz: 1 },
      },
    },
  ],
}));

function poseSleep(t: number): CatPoseData {
  const u = wrap01(t);
  const pose = evalSleepSeq(u);
  pose.fx.zzz = 1;
  // Exact wrap for renderer's (fx.phase * 0.38) Zzz cycle
  pose.fx.phase = u / 0.38;
  pose.eyes.open = 0;
  return pose;
}

// 8. WAKE (2.8s once, 42f, next 'idle') - wake -> cat stretch bow + high tail -> brisk head shake -> stand
const evalWakeSeq = lazySequence(() => ({
  loop: false,
  lag: { ears: 0.03, tail: 0.05 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: SLEEP_CURLED_POSE,
    },
    {
      // Stir awake & unroll
      t: 0.16,
      pose: {
        root: { y: 0, pitch: 0.04, roll: 0.04, pivotY: 0, squash: 0.04 },
        pelvis: { y: -6.0, z: -1.0 },
        chest: { y: -7.5, z: 1.0 },
        head: { x: 1.5, y: -10.0, z: 1.0, yaw: 0.12, pitch: -0.06, roll: 0 },
        legFL: { y: 0.2, z: 3.5, curl: 0.2 },
        legFR: { y: 0.2, z: 3.5, curl: 0.2 },
        legBL: { y: 0.2, z: 1.5, curl: 0.25 },
        legBR: { y: 0.2, z: 1.5, curl: 0.25 },
        tail: { lift: 0.1, side: 0.2, curlSide: 0.2, ground: 1 },
        eyes: { open: 0.75, happy: 0.2 },
        shadow: { scale: 1.04, alpha: 1 },
      },
    },
    {
      // Deep front-leg cat stretch bow + proud high tail + little yawn
      t: 0.42,
      tangent: 'flat',
      pose: {
        root: { y: 0, pitch: 0.14, pivotY: 0, squash: 0.04 },
        pelvis: { y: 5.5, z: -5.0 },
        chest: { y: -12.0, z: 6.5 },
        head: { y: -16.5, z: 8.5, pitch: -0.34, roll: 0 },
        earL: { pitch: -0.12, splay: 0.22 },
        earR: { pitch: -0.12, splay: 0.22 },
        legFL: { x: -1.0, y: 0, z: 16.0, curl: 0.28 },
        legFR: { x: 1.0, y: 0, z: 16.0, curl: 0.28 },
        legBL: { y: 0, z: -4.5, curl: 0 },
        legBR: { y: 0, z: -4.5, curl: 0 },
        tail: { lift: 0.96, side: 0, curlUp: 0.48, curlSide: 0, ground: 1 },
        eyes: { open: 0.4, happy: 0.78 },
        mouth: { open: 0.48 },
        shadow: { scale: 1.08, alpha: 1 },
      },
    },
    {
      // Hold luxury stretch briefly
      t: 0.56,
      pose: {
        root: { y: 0, pitch: 0.1, pivotY: 0, squash: 0.02 },
        pelvis: { y: 4.5, z: -4.0 },
        chest: { y: -9.5, z: 5.0 },
        head: { y: -13.0, z: 6.5, pitch: -0.26, roll: 0 },
        earL: { pitch: -0.06, splay: 0.16 },
        earR: { pitch: -0.06, splay: 0.16 },
        legFL: { x: -0.8, y: 0, z: 13.5, curl: 0.22 },
        legFR: { x: 0.8, y: 0, z: 13.5, curl: 0.22 },
        legBL: { y: 0, z: -3.5, curl: 0 },
        legBR: { y: 0, z: -3.5, curl: 0 },
        tail: { lift: 0.88, curlUp: 0.4, ground: 1 },
        eyes: { open: 0.65, happy: 0.55 },
        mouth: { open: 0.12 },
        shadow: { scale: 1.05, alpha: 1 },
      },
    },
    {
      // Rise into standing + begin brisk head shake
      t: 0.68,
      pose: {
        root: { y: 0.8, pitch: -0.04, squash: -0.03 },
        head: { y: 1.0, z: 0.5, roll: 0.34, yaw: 0.2 },
        earL: { pitch: -0.18, splay: 0.35 },
        earR: { pitch: 0.14, splay: 0.35 },
        tail: { lift: 0.45, curlUp: 0.2, ground: 1 },
        eyes: { open: 0.3, happy: 0.1 },
        mouth: { open: 0 },
      },
    },
    {
      t: 0.74,
      pose: {
        root: { y: 0.4, pitch: 0, squash: -0.01 },
        head: { y: 0.8, z: 0.4, roll: -0.36, yaw: -0.22 },
        earL: { pitch: 0.16, splay: 0.38 },
        earR: { pitch: -0.2, splay: 0.38 },
        tail: { lift: 0.35, curlUp: 0.15, ground: 1 },
        eyes: { open: 0.25 },
      },
    },
    {
      t: 0.8,
      pose: {
        root: { y: 0.2, pitch: 0, squash: 0 },
        head: { y: 0.5, z: 0.2, roll: 0.26, yaw: 0.14 },
        earL: { pitch: -0.1, splay: 0.28 },
        earR: { pitch: 0.1, splay: 0.28 },
        tail: { lift: 0.22, curlUp: 0.1, ground: 1 },
        eyes: { open: 0.6 },
      },
    },
    {
      t: 0.86,
      pose: {
        root: { y: 0, pitch: 0, squash: 0 },
        head: { y: 0.2, z: 0, roll: -0.12, yaw: -0.06 },
        earL: { pitch: 0.04, splay: 0.12 },
        earR: { pitch: -0.04, splay: 0.12 },
        tail: { lift: 0.12, ground: 1 },
        eyes: { open: 1 },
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

// 9 & 10. PAW LEFT / PAW RIGHT (0.42s once, 16f, hitAt 0.4, reach {x: ±5, z: 40})
// Skeleton leg sign: legFL is side = -1 (x = -10), legFR is side = +1 (x = +10)
function buildPawSequence(side: -1 | 1): SequenceSpec {
  const activeLeg = side === -1 ? 'legFL' : 'legFR';
  const supportLeg = side === -1 ? 'legFR' : 'legFL';
  const impactField = side === -1 ? 'impactL' : 'impactR';

  return {
    loop: false,
    lag: { ears: 0.03, tail: 0.06 },
    keys: [
      {
        t: 0.0,
        tangent: 'flat',
        pose: {
          fx: { [impactField]: 0 },
        },
      },
      {
        // Snappy wind-up coil: shift weight away from swatting paw, raise paw high & outward
        t: 0.2,
        tangent: 'flat',
        pose: {
          root: { x: -2.2 * side, y: 1.8, z: -3.2, yaw: 0.2 * side, pitch: -0.2, roll: 0.1 * side, squash: -0.04 },
          chest: { y: 2.8, z: -2.0, roll: 0.14 * side },
          head: { y: 1.5, z: -1.0, yaw: -0.16 * side, pitch: -0.08, roll: -0.08 * side },
          earL: { pitch: 0.18, splay: 0.08 },
          earR: { pitch: 0.18, splay: 0.08 },
          [activeLeg]: { x: 5.5 * side, y: 16.5, z: -4.0, curl: 0.78 },
          [supportLeg]: { x: -1.0 * side, y: 0, z: 1.5, curl: 0 },
          tail: { lift: 0.35, side: -0.35 * side, curlUp: 0.2 },
          fx: { [impactField]: 0 },
        },
      },
      {
        // Crisp strike hit at t = 0.40 reaching forward to z = 40
        t: 0.4,
        tangent: 'hit',
        pose: {
          root: { x: 1.5 * side, y: 0, z: 4.0, yaw: -0.18 * side, pitch: 0.14, roll: -0.09 * side, squash: 0.08 },
          chest: { y: -2.5, z: 3.5, roll: -0.12 * side },
          head: { y: -1.8, z: 2.5, yaw: 0.1 * side, pitch: 0.12 },
          earL: { pitch: -0.14, splay: 0.16 },
          earR: { pitch: -0.14, splay: 0.16 },
          [activeLeg]: { x: -4.0 * side, y: 1.5, z: 19.5, curl: 0.12 },
          [supportLeg]: { x: -1.5 * side, y: 0, z: -2.0, curl: 0 },
          tail: { lift: 0.55, side: 0.45 * side, curlUp: 0.25 },
          fx: { [impactField]: 1 },
        },
      },
      {
        // Brief contact stick + impact burst decay
        t: 0.56,
        pose: {
          root: { x: 0.8 * side, y: 0, z: 2.4, yaw: -0.1 * side, pitch: 0.07, roll: -0.04 * side, squash: 0.03 },
          chest: { y: -1.2, z: 1.8, roll: -0.06 * side },
          head: { y: -0.6, z: 1.2, yaw: 0.05 * side, pitch: 0.06 },
          [activeLeg]: { x: -2.0 * side, y: 2.2, z: 12.0, curl: 0.25 },
          tail: { lift: 0.35, side: 0.22 * side },
          fx: { [impactField]: 0.22 },
        },
      },
      {
        t: 0.72,
        pose: {
          fx: { [impactField]: 0 },
        },
      },
      {
        t: 1.0,
        tangent: 'flat',
        pose: {
          fx: { [impactField]: 0 },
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
  const windupBell = Math.sin(clamp(u / 0.45, 0, 1) * Math.PI);
  const facingBack = Math.max(0, -Math.cos(heading));
  const sideOcclusion = Math.max(0, Math.sin(heading) * side);
  const boost = (0.45 * facingBack + 0.55 * sideOcclusion) * windupBell;

  if (boost > 1e-3) {
    const leg = side === -1 ? pose.legFL : pose.legFR;
    leg.y += 4.5 * boost;
    leg.x += 3.5 * side * boost;
    pose.chest.roll += 0.12 * side * boost;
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

// 11. PAW BOTH (0.52s once, 20f, hitAt 0.4, reach {x: 0, z: 40})
const evalPawBothSeq = lazySequence(() => ({
  loop: false,
  lag: { ears: 0.03, tail: 0.06 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        fx: { impactL: 0, impactR: 0 },
      },
    },
    {
      // Rear up wide with both paws raised high (legFL at -10 -> -16, legFR at +10 -> +16)
      t: 0.22,
      tangent: 'flat',
      pose: {
        root: { y: 4.5, z: -4.2, pitch: -0.44, squash: -0.08 },
        pelvis: { y: -3.5, z: -2.0 },
        chest: { y: 6.5, z: -2.5 },
        head: { y: 5.5, z: -2.0, pitch: 0.22 },
        earL: { pitch: 0.24, splay: 0.14 },
        earR: { pitch: 0.24, splay: 0.14 },
        legFL: { x: -6.0, y: 19.0, z: -2.0, curl: 0.78 },
        legFR: { x: 6.0, y: 19.0, z: -2.0, curl: 0.78 },
        legBL: { y: 0, z: 2.0, curl: 0.15 },
        legBR: { y: 0, z: 2.0, curl: 0.15 },
        tail: { lift: -0.22, curlUp: -0.15 },
        shadow: { scale: 0.88, alpha: 0.9 },
        fx: { impactL: 0, impactR: 0 },
      },
    },
    {
      // Double pounce slap forward reaching { x: 0, z: 40 }
      t: 0.4,
      tangent: 'hit',
      pose: {
        root: { y: 0, z: 4.5, pitch: 0.2, squash: 0.12 },
        pelvis: { y: 1.0, z: -1.0 },
        chest: { y: -4.5, z: 4.0 },
        head: { y: -4.0, z: 3.5, pitch: 0.12 },
        earL: { pitch: -0.22, splay: 0.22 },
        earR: { pitch: -0.22, splay: 0.22 },
        legFL: { x: 4.5, y: 1.0, z: 19.0, curl: 0.14 },
        legFR: { x: -4.5, y: 1.0, z: 19.0, curl: 0.14 },
        legBL: { y: 0, z: -3.0, curl: 0 },
        legBR: { y: 0, z: -3.0, curl: 0 },
        tail: { lift: 0.68, curlUp: 0.3 },
        shadow: { scale: 1.1, alpha: 1 },
        fx: { impactL: 1, impactR: 1 },
      },
    },
    {
      // Follow-through rebound
      t: 0.58,
      pose: {
        root: { y: 0, z: 2.2, pitch: 0.08, squash: 0.04 },
        chest: { y: -1.8, z: 1.6 },
        legFL: { x: 2.0, y: 2.2, z: 10.5, curl: 0.25 },
        legFR: { x: -2.0, y: 2.2, z: 10.5, curl: 0.25 },
        tail: { lift: 0.4, curlUp: 0.15 },
        fx: { impactL: 0.2, impactR: 0.2 },
      },
    },
    {
      t: 0.74,
      pose: {
        fx: { impactL: 0, impactR: 0 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        fx: { impactL: 0, impactR: 0 },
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

// 12. SPIN FALL (3.6s once, 48f, next 'idle')
// crouch -> 3 fast spins with stepping feet -> dizzy stagger -> topple on side with flailing paws,
// spiral eyes (eyes.dizzy), orbiting stars (fx.stars) -> hop up & shake head
const evalSpinFallSeq = lazySequence(() => ({
  loop: false,
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, dizzy: 0 },
        fx: { stars: 0 },
        shadow: { scale: 1, alpha: 1 },
      },
    },
    {
      // Quick crouch wind-up
      t: 0.07,
      tangent: 'flat',
      pose: {
        root: { y: 0, pitch: 0.08, squash: 0.11 },
        pelvis: { y: -5.0 },
        chest: { y: -5.5 },
        head: { y: -7.5 },
        earL: { pitch: -0.25, splay: 0.2 },
        earR: { pitch: -0.25, splay: 0.2 },
        eyes: { open: 1, dizzy: 0 },
        fx: { stars: 0 },
        shadow: { scale: 1.06, alpha: 1 },
      },
    },
    {
      // Peak of 3 fast spins (yaw handled smoothly in post-pass)
      t: 0.36,
      pose: {
        root: { y: 2.0, pitch: -0.06, roll: 0.08, squash: -0.04 },
        earL: { pitch: -0.34, splay: 0.32 },
        earR: { pitch: -0.34, splay: 0.32 },
        tail: { lift: 0.35, side: -0.95, curlSide: -0.75 },
        eyes: { open: 1, dizzy: 0.45 },
        fx: { stars: 0.35 },
        shadow: { scale: 0.94, alpha: 0.95 },
      },
    },
    {
      // Dizzy stagger left
      t: 0.44,
      pose: {
        root: { x: 4.5, y: 0.2, roll: 0.32, pivotY: 16, squash: 0.02 },
        head: { roll: 0.36, yaw: 0.22 },
        earL: { pitch: -0.18, splay: 0.32 },
        earR: { pitch: -0.26, splay: 0.32 },
        tail: { lift: 0.2, side: 0.5 },
        eyes: { open: 1, dizzy: 1 },
        fx: { stars: 1 },
      },
    },
    {
      // Dizzy stagger right
      t: 0.51,
      pose: {
        root: { x: -3.5, y: 0, roll: -0.28, pivotY: 16, squash: 0.02 },
        head: { roll: -0.34, yaw: -0.2 },
        tail: { lift: 0.15, side: -0.5 },
        eyes: { open: 1, dizzy: 1 },
        fx: { stars: 1 },
      },
    },
    {
      // Comedic topple onto side!
      t: 0.58,
      tangent: 'hit',
      pose: {
        root: { x: 2.0, y: 0, pitch: 0.05, roll: 1.32, pivotY: 18, squash: 0.11 },
        pelvis: { y: -8.0, roll: 0.15 },
        chest: { y: -8.0, roll: 0.1 },
        head: { y: -11.0, roll: -0.18, pitch: -0.1 },
        earL: { pitch: -0.28, splay: 0.35 },
        earR: { pitch: -0.28, splay: 0.35 },
        tail: { lift: -0.2, side: 0.7, ground: 1 },
        eyes: { open: 1, dizzy: 1 },
        fx: { stars: 1 },
        shadow: { scale: 1.18, alpha: 1 },
      },
    },
    {
      // Lying on side dizzily with flailing paws (flail added procedurally)
      t: 0.77,
      tangent: 'flat',
      pose: {
        root: { x: 2.0, y: 0, pitch: 0.04, roll: 1.28, pivotY: 18, squash: 0.06 },
        pelvis: { y: -7.5, roll: 0.14 },
        chest: { y: -7.5, roll: 0.08 },
        head: { y: -10.5, roll: -0.15, pitch: -0.08 },
        earL: { pitch: -0.24, splay: 0.3 },
        earR: { pitch: -0.24, splay: 0.3 },
        tail: { lift: -0.2, side: 0.65, ground: 1 },
        eyes: { open: 1, dizzy: 1 },
        fx: { stars: 1 },
        shadow: { scale: 1.16, alpha: 1 },
      },
    },
    {
      // Hop back upright!
      t: 0.85,
      pose: {
        root: { x: 0, y: 11.0, pitch: -0.12, roll: 0.1, pivotY: 0, squash: -0.1 },
        head: { y: 1.0, roll: 0 },
        legFL: { y: 7.5, curl: 0.55 },
        legFR: { y: 7.5, curl: 0.55 },
        legBL: { y: 8.0, curl: 0.55 },
        legBR: { y: 8.0, curl: 0.55 },
        tail: { lift: 0.5, side: 0, ground: 1 },
        eyes: { open: 1, dizzy: 0.35 },
        fx: { stars: 0.35 },
        shadow: { scale: 0.7, alpha: 0.65 },
      },
    },
    {
      // Land cleanly
      t: 0.9,
      tangent: 'hit',
      pose: {
        root: { x: 0, y: 0, pitch: 0.04, roll: 0, pivotY: 0, squash: 0.07 },
        pelvis: { y: -2.0 },
        chest: { y: -2.0 },
        head: { y: -2.0, roll: 0.28, yaw: 0.16 },
        earL: { pitch: -0.12, splay: 0.28 },
        earR: { pitch: 0.12, splay: 0.28 },
        eyes: { open: 0.4, dizzy: 0 },
        fx: { stars: 0 },
        shadow: { scale: 1.04, alpha: 1 },
      },
    },
    {
      // Quick shake recovery
      t: 0.95,
      pose: {
        root: { y: 0, squash: 0 },
        head: { roll: -0.24, yaw: -0.14 },
        earL: { pitch: 0.1, splay: 0.2 },
        earR: { pitch: -0.1, splay: 0.2 },
        eyes: { open: 0.85, dizzy: 0 },
        fx: { stars: 0 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, dizzy: 0 },
        fx: { stars: 0 },
        shadow: { scale: 1, alpha: 1 },
      },
    },
  ],
}));

function poseSpinFall(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const pose = evalSpinFallSeq(u);

  // 3 fast 360-degree spins from t = 0.07 to 0.39
  if (u > 0.07 && u < 0.4) {
    const spinU = sstep(0.07, 0.39, u);
    pose.root.yaw += spinU * 3 * TAU;

    // Rapid stepping feet during spin
    const stepEnv = Math.sin(clamp((u - 0.07) / 0.32, 0, 1) * Math.PI);
    const stepRate = u * TAU * 14;
    pose.legFL.y += Math.max(0, Math.sin(stepRate)) * 5.0 * stepEnv;
    pose.legBR.y += Math.max(0, Math.sin(stepRate + 0.4)) * 5.0 * stepEnv;
    pose.legFR.y += Math.max(0, Math.sin(stepRate + Math.PI)) * 5.0 * stepEnv;
    pose.legBL.y += Math.max(0, Math.sin(stepRate + Math.PI + 0.4)) * 5.0 * stepEnv;
    pose.legFL.curl += 0.4 * stepEnv;
    pose.legFR.curl += 0.4 * stepEnv;
    pose.legBL.curl += 0.4 * stepEnv;
    pose.legBR.curl += 0.4 * stepEnv;
  }

  // Flailing paws while toppled on side (t = 0.56..0.80)
  if (u > 0.55 && u < 0.81) {
    const flailEnv = Math.sin(clamp((u - 0.55) / 0.26, 0, 1) * Math.PI);
    const flail = u * TAU * 16;
    pose.legFL.y += (5.0 + 3.5 * Math.sin(flail)) * flailEnv;
    pose.legFL.z += 5.5 * Math.cos(flail) * flailEnv;
    pose.legFL.curl += 0.55 * flailEnv;

    pose.legFR.y += (5.0 + 3.5 * Math.sin(flail + Math.PI)) * flailEnv;
    pose.legFR.z += 5.5 * Math.cos(flail + Math.PI) * flailEnv;
    pose.legFR.curl += 0.55 * flailEnv;

    pose.legBL.y += (4.5 + 3.0 * Math.sin(flail + 1.4)) * flailEnv;
    pose.legBL.z += 4.5 * Math.cos(flail + 1.4) * flailEnv;
    pose.legBL.curl += 0.5 * flailEnv;

    pose.legBR.y += (4.5 + 3.0 * Math.sin(flail + Math.PI + 1.4)) * flailEnv;
    pose.legBR.z += 4.5 * Math.cos(flail + Math.PI + 1.4) * flailEnv;
    pose.legBR.curl += 0.5 * flailEnv;
  }

  // Spinning spiral eyes & orbiting stars
  pose.eyes.phase = u * TAU * 9;
  pose.fx.phase = u * TAU * 4.5;

  return pose;
}

// 13. PURR 360 (2.6s once, 40f, next 'idle')
// joyful 360 pirouette prance, happy arched eyes, high quivering tail, fx.purr & fx.hearts
const evalPurr360Seq = lazySequence(() => ({
  loop: false,
  lag: { ears: 0.03, tail: 0.04 },
  keys: [
    {
      t: 0.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, happy: 0 },
        fx: { purr: 0, hearts: 0 },
      },
    },
    {
      t: 0.14,
      pose: {
        root: { y: 1.8, pitch: -0.08, squash: -0.04 },
        chest: { y: 2.0 },
        head: { y: 1.8, pitch: -0.12, roll: 0.14 },
        earL: { pitch: 0.18, splay: 0.06 },
        earR: { pitch: 0.18, splay: 0.06 },
        tail: { lift: 0.98, curlUp: 0.52 },
        eyes: { open: 1, happy: 1 },
        fx: { purr: 1, hearts: 0.9 },
      },
    },
    {
      t: 0.5,
      pose: {
        root: { y: 2.4, pitch: -0.1, squash: -0.05 },
        chest: { y: 2.4 },
        head: { y: 2.0, pitch: -0.15, roll: -0.14 },
        earL: { pitch: 0.2, splay: 0.08 },
        earR: { pitch: 0.2, splay: 0.08 },
        tail: { lift: 1.05, curlUp: 0.58 },
        eyes: { open: 1, happy: 1 },
        fx: { purr: 1, hearts: 1 },
      },
    },
    {
      t: 0.84,
      pose: {
        root: { y: 1.5, pitch: -0.06, squash: -0.03 },
        chest: { y: 1.4 },
        head: { y: 1.4, pitch: -0.08, roll: 0.1 },
        tail: { lift: 0.85, curlUp: 0.42 },
        eyes: { open: 1, happy: 0.9 },
        fx: { purr: 0.85, hearts: 0.75 },
      },
    },
    {
      t: 1.0,
      tangent: 'flat',
      pose: {
        eyes: { open: 1, happy: 0 },
        fx: { purr: 0, hearts: 0 },
      },
    },
  ],
}));

function posePurr360(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const pose = evalPurr360Seq(u);

  // Smooth joyful 360-degree pirouette
  const turnU = sstep(0.06, 0.9, u);
  pose.root.yaw += turnU * TAU;

  // Bouncy diagonal prance steps during pirouette
  const pranceEnv = Math.sin(clamp((u - 0.04) / 0.88, 0, 1) * Math.PI);
  const prancePhase = u * TAU * 6;
  const liftA = Math.max(0, Math.sin(prancePhase));
  const liftB = Math.max(0, Math.sin(prancePhase + Math.PI));

  pose.root.y += 2.2 * Math.abs(Math.sin(prancePhase)) * pranceEnv;
  pose.legFL.y += 6.5 * liftA * pranceEnv;
  pose.legFL.curl += 0.58 * liftA * pranceEnv;
  pose.legBR.y += 5.5 * liftA * pranceEnv;
  pose.legBR.curl += 0.52 * liftA * pranceEnv;

  pose.legFR.y += 6.5 * liftB * pranceEnv;
  pose.legFR.curl += 0.58 * liftB * pranceEnv;
  pose.legBL.y += 5.5 * liftB * pranceEnv;
  pose.legBL.curl += 0.52 * liftB * pranceEnv;

  // High happy quivering tail
  pose.tail.wave = 0.48 * pranceEnv;
  pose.tail.side += 0.18 * Math.sin(u * TAU * 10) * pranceEnv;
  pose.tail.phase = u * TAU * 6;

  pose.fx.phase = u * TAU * 2.5;
  pose.shadow.scale = 1 - 0.08 * Math.abs(Math.sin(prancePhase)) * pranceEnv;

  return pose;
}

// 14. STRETCH (2.8s loop, 24f)
function poseStretch(t: number): CatPoseData {
  return computeStretchPose(t, 1);
}

// 15. MEOW (1.1s once, 28f, next 'idle')
function poseMeow(t: number): CatPoseData {
  const u = clamp(t, 0, 1);
  const base = clonePose(getRest());
  const env = meowEnvelope(u);
  // Subtle proud stance under the composable meow overlay
  base.root.y += 0.8 * env;
  base.root.pitch -= 0.06 * env;
  base.tail.lift += 0.45 * env;
  base.tail.curlUp += 0.25 * env;
  base.tail.wave = 0.22;
  base.tail.phase = u * TAU;
  return applyMeowOverlay(base, u, 0.85);
}

// 16. ROLL (0.64s loop, 24f) - curled ball forward 360 somersault
function poseRoll(t: number): CatPoseData {
  const u = wrap01(t);
  const rest = getRest();
  const pose = clonePose(rest);

  // Rotate around torso center (pelvis.y=25, chest.y=27) so the ball rolls cleanly across the ground
  pose.root.pivotY = 26;
  pose.root.pitch += u * TAU;
  const arc = Math.sin(u * Math.PI);
  pose.root.y += 2.0 + 3.5 * arc;
  pose.root.squash += 0.08 + 0.03 * Math.cos(u * TAU);

  // Tightly tucked ball torso around (0, 26, 0)
  pose.pelvis.z += 6.5;
  pose.pelvis.y -= 1.0;
  pose.chest.z -= 5.5;
  pose.chest.y -= 1.0;

  pose.head.z -= 11.0;
  pose.head.y -= 16.0;
  pose.head.pitch += 0.62;

  pose.earL.pitch -= 0.32;
  pose.earL.splay += 0.22;
  pose.earR.pitch -= 0.32;
  pose.earR.splay += 0.22;

  // All four paws tucked neatly into the rolling ball
  pose.legFL.z -= 9.5;
  pose.legFL.y += 12.0;
  pose.legFL.curl += 0.95;

  pose.legFR.z -= 9.5;
  pose.legFR.y += 12.0;
  pose.legFR.curl += 0.95;

  pose.legBL.z += 9.5;
  pose.legBL.y += 12.0;
  pose.legBL.curl += 0.95;

  pose.legBR.z += 9.5;
  pose.legBR.y += 12.0;
  pose.legBR.curl += 0.95;

  // Tail hugged tightly along the curled back
  pose.tail.lift += 0.45;
  pose.tail.curlUp += 0.95;
  pose.tail.wave = 0.1;
  pose.tail.phase = u * TAU;

  pose.eyes.happy = 0.65;
  pose.shadow.scale = 0.9 - 0.12 * arc;
  pose.shadow.alpha = 0.9 - 0.12 * arc;

  return pose;
}

// ============================================================================
// Public Registry & Exports
// ============================================================================

export const STRIDE_LENGTHS = {
  walk: 40,
  run: 100,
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
    duration: 0.72,
    loop: true,
    frames: 16,
    strideLength: STRIDE_LENGTHS.walk,
    pose: poseWalk,
  },
  run: {
    id: 'run',
    label: 'Run',
    duration: 0.44,
    loop: true,
    frames: 12,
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
    duration: 3.2,
    loop: true,
    frames: 32,
    pose: poseLoading,
  },
  lieDown: {
    id: 'lieDown',
    label: 'Lie Down',
    duration: 2.1,
    loop: false,
    frames: 32,
    next: 'sleep',
    pose: poseLieDown,
  },
  sleep: {
    id: 'sleep',
    label: 'Sleep',
    duration: 3.6,
    loop: true,
    frames: 32,
    pose: poseSleep,
  },
  wake: {
    id: 'wake',
    label: 'Wake',
    duration: 2.8,
    loop: false,
    frames: 42,
    next: 'idle',
    pose: poseWake,
  },
  pawLeft: {
    id: 'pawLeft',
    label: 'Paw Left',
    duration: 0.42,
    loop: false,
    frames: 16,
    hitAt: 0.4,
    reach: { x: -5, z: 40 },
    pose: posePawLeft,
  },
  pawRight: {
    id: 'pawRight',
    label: 'Paw Right',
    duration: 0.42,
    loop: false,
    frames: 16,
    hitAt: 0.4,
    reach: { x: 5, z: 40 },
    pose: posePawRight,
  },
  pawBoth: {
    id: 'pawBoth',
    label: 'Paw Both',
    duration: 0.52,
    loop: false,
    frames: 20,
    hitAt: 0.4,
    reach: { x: 0, z: 40 },
    pose: posePawBoth,
  },
  spinFall: {
    id: 'spinFall',
    label: 'Spin Fall',
    duration: 3.6,
    loop: false,
    frames: 48,
    next: 'idle',
    pose: poseSpinFall,
  },
  purr360: {
    id: 'purr360',
    label: 'Purr 360',
    duration: 2.6,
    loop: false,
    frames: 40,
    next: 'idle',
    pose: posePurr360,
  },
  stretch: {
    id: 'stretch',
    label: 'Stretch',
    duration: 2.8,
    loop: true,
    frames: 24,
    pose: poseStretch,
  },
  meow: {
    id: 'meow',
    label: 'Meow',
    duration: 1.1,
    loop: false,
    frames: 28,
    next: 'idle',
    pose: poseMeow,
  },
  roll: {
    id: 'roll',
    label: 'Roll',
    duration: 0.64,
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
