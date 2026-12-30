import type {
  CatPoseData,
  SolvedEar,
  SolvedLeg,
  SolvedSkeleton,
  SpeciesId,
  Vec2,
  Vec3,
} from './types.js';
import {
  COS_ELEV,
  SIN_ELEV,
  TAU,
  clamp,
  cross3,
  dot3,
  len3,
  lerp,
  lerp3,
  norm3,
  projectPoint,
  quadBezier3,
  smoothstep,
  sub3,
} from './math.js';
import { CAT_DIMENSIONS } from './skeleton.js';

export const PART_TORSO = 1 << 0;
export const PART_HEAD = 1 << 1;
export const PART_EAR = 1 << 2;
export const PART_LEG_FL = 1 << 3;
export const PART_LEG_FR = 1 << 4;
export const PART_LEG_BL = 1 << 5;
export const PART_LEG_BR = 1 << 6;
export const PART_TAIL = 1 << 7;

const GROUP_TORSO = 0;
const GROUP_LIMBS = 1;
const GROUP_HEAD = 2;
const GROUP_EARS = 3;
const GROUP_TAIL = 4;

const NUM_DIRS = 48;
const DIR_X = new Float32Array(NUM_DIRS);
const DIR_Y = new Float32Array(NUM_DIRS);
for (let k = 0; k < NUM_DIRS; k++) {
  const a = (k * TAU) / NUM_DIRS;
  DIR_X[k] = Math.cos(a);
  DIR_Y[k] = Math.sin(a);
}

const INF = 1e6;

export interface ProjectedEllipsoid {
  sx: number;
  sy: number;
  sd: number;
  sxx: number;
  sxy: number;
  syy: number;
  qxx: number;
  qxy: number;
  qyy: number;
  kx: number;
  ky: number;
  varD: number;
  boundX: number;
  boundY: number;
  partMask: number;
  group: number;
  supportOffset: number;
}

export interface CatSdfScene {
  ellipsoids: ProjectedEllipsoid[];
  silhouetteLoops: Vec2[][];
  outlineLoops: Vec2[][];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  skullEllipsoid: ProjectedEllipsoid;
  sampleDepthAt: (x: number, y: number, excludeMask?: number) => number;
  samplePartAt: (
    x: number,
    y: number,
    excludeMask?: number
  ) => { depth: number; partMask: number; ellipsoid: ProjectedEllipsoid | null };
}

interface HullPair {
  a: number;
  b: number;
  group: number;
}

// Reusable scratch buffers to keep 60fps rendering allocation-free in hot loops
let gridCapacity = 0;
let gridTorso = new Float32Array(0);
let gridLimbs = new Float32Array(0);
let gridHead = new Float32Array(0);
let gridEars = new Float32Array(0);
let gridTail = new Float32Array(0);
let gridCombined = new Float32Array(0);
let gridSmooth = new Float32Array(0);
let gridTemp = new Float32Array(0);

let supportCapacity = 0;
let supportCache = new Float32Array(0);
const pairSupport = new Float32Array(NUM_DIRS);

let edgeCapacity = 0;
let edgeNext = new Int32Array(0);
let edgeX = new Float32Array(0);
let edgeY = new Float32Array(0);
let edgeVisited = new Uint8Array(0);
let activeEdges = new Int32Array(0);

function ensureGridBuffers(size: number): void {
  if (size <= gridCapacity) return;
  const nextCap = Math.max(size, Math.ceil(size * 1.25));
  gridCapacity = nextCap;
  gridTorso = new Float32Array(nextCap);
  gridLimbs = new Float32Array(nextCap);
  gridHead = new Float32Array(nextCap);
  gridEars = new Float32Array(nextCap);
  gridTail = new Float32Array(nextCap);
  gridCombined = new Float32Array(nextCap);
  gridSmooth = new Float32Array(nextCap);
  gridTemp = new Float32Array(nextCap);
}

function ensureSupportCache(ellipsoidCount: number): void {
  const needed = ellipsoidCount * NUM_DIRS;
  if (needed <= supportCapacity) return;
  supportCapacity = Math.max(needed, ellipsoidCount * NUM_DIRS * 2);
  supportCache = new Float32Array(supportCapacity);
}

function ensureEdgeBuffers(edgeCount: number): void {
  if (edgeCount <= edgeCapacity) return;
  const nextCap = Math.max(edgeCount, Math.ceil(edgeCount * 1.25));
  edgeCapacity = nextCap;
  edgeNext = new Int32Array(nextCap);
  edgeX = new Float32Array(nextCap);
  edgeY = new Float32Array(nextCap);
  edgeVisited = new Uint8Array(nextCap);
  activeEdges = new Int32Array(nextCap);
}

function projectSphere(
  c: Vec3,
  r: number,
  partMask: number,
  group: number,
  supportOffset: number
): ProjectedEllipsoid {
  const p = projectPoint(c);
  const r2 = Math.max(0.04, r * r);
  const invR2 = 1 / r2;
  const bound = Math.sqrt(r2);
  return {
    sx: p.x,
    sy: p.y,
    sd: p.depth,
    sxx: r2,
    sxy: 0,
    syy: r2,
    qxx: invR2,
    qxy: 0,
    qyy: invR2,
    kx: 0,
    ky: 0,
    varD: r2,
    boundX: bound,
    boundY: bound,
    partMask,
    group,
    supportOffset,
  };
}

function projectEllipsoid(
  c: Vec3,
  ax: Vec3,
  ay: Vec3,
  az: Vec3,
  rx: number,
  ry: number,
  rz: number,
  partMask: number,
  group: number,
  supportOffset: number
): ProjectedEllipsoid {
  const p = projectPoint(c);

  // Project scaled basis columns into (x, y, depth)
  const b0x = ax.x * rx;
  const b0y = (ax.z * SIN_ELEV - ax.y * COS_ELEV) * rx;
  const b0d = (ax.z * COS_ELEV + ax.y * SIN_ELEV) * rx;

  const b1x = ay.x * ry;
  const b1y = (ay.z * SIN_ELEV - ay.y * COS_ELEV) * ry;
  const b1d = (ay.z * COS_ELEV + ay.y * SIN_ELEV) * ry;

  const b2x = az.x * rz;
  const b2y = (az.z * SIN_ELEV - az.y * COS_ELEV) * rz;
  const b2d = (az.z * COS_ELEV + az.y * SIN_ELEV) * rz;

  // 3x3 covariance Sigma = B * B^T
  const sxx = b0x * b0x + b1x * b1x + b2x * b2x + 1e-4;
  const sxy = b0x * b0y + b1x * b1y + b2x * b2y;
  const syy = b0y * b0y + b1y * b1y + b2y * b2y + 1e-4;
  const sxd = b0x * b0d + b1x * b1d + b2x * b2d;
  const syd = b0y * b0d + b1y * b1d + b2y * b2d;
  const sdd = b0d * b0d + b1d * b1d + b2d * b2d;

  const det = Math.max(1e-6, sxx * syy - sxy * sxy);
  const invDet = 1 / det;

  const qxx = syy * invDet;
  const qxy = -sxy * invDet;
  const qyy = sxx * invDet;

  // Schur complement for analytic front-surface depth
  const kx = (sxd * syy - syd * sxy) * invDet;
  const ky = (syd * sxx - sxd * sxy) * invDet;
  const varD = Math.max(0, sdd - (sxd * kx + syd * ky));

  return {
    sx: p.x,
    sy: p.y,
    sd: p.depth,
    sxx,
    sxy,
    syy,
    qxx,
    qxy,
    qyy,
    kx,
    ky,
    varD,
    boundX: Math.sqrt(sxx),
    boundY: Math.sqrt(syy),
    partMask,
    group,
    supportOffset,
  };
}

function fillSupportCache(ellipsoids: ProjectedEllipsoid[]): void {
  ensureSupportCache(ellipsoids.length);
  for (let i = 0; i < ellipsoids.length; i++) {
    const e = ellipsoids[i];
    const off = e.supportOffset;
    const sx = e.sx;
    const sy = e.sy;
    const sxx = e.sxx;
    const sxy2 = 2 * e.sxy;
    const syy = e.syy;
    for (let k = 0; k < NUM_DIRS; k++) {
      const nx = DIR_X[k];
      const ny = DIR_Y[k];
      const quad = sxx * nx * nx + sxy2 * nx * ny + syy * ny * ny;
      supportCache[off + k] = sx * nx + sy * ny + Math.sqrt(quad > 0 ? quad : 0);
    }
  }
}

function catmullRomMid(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3): Vec3 {
  return {
    x: (-p0.x + 9 * p1.x + 9 * p2.x - p3.x) * 0.0625,
    y: (-p0.y + 9 * p1.y + 9 * p2.y - p3.y) * 0.0625,
    z: (-p0.z + 9 * p1.z + 9 * p2.z - p3.z) * 0.0625,
  };
}

function smin(a: number, b: number, k: number): number {
  const diff = a - b;
  const absDiff = diff < 0 ? -diff : diff;
  if (absDiff >= k) return a < b ? a : b;
  const h = (k - absDiff) / k;
  return (a < b ? a : b) - h * h * k * 0.25;
}

export interface SpeciesTailChain {
  points: Vec3[];
  radii: number[];
}

export function getSpeciesTailChain(
  skeleton: SolvedSkeleton,
  species: SpeciesId,
  hiRes = true
): SpeciesTailChain {
  const { transform, tailRadius } = skeleton.internal;
  const tailPts = skeleton.tail;
  const nTail = tailPts.length;
  const points: Vec3[] = [];
  const radii: number[] = [];

  if (species === 'capybara') {
    const count = Math.min(2, nTail);
    for (let i = 0; i < count; i++) {
      points.push(tailPts[i]);
      radii.push(tailRadius(i) * 0.78);
    }
    return { points, radii };
  }

  if (species === 'corgi') {
    points.push(tailPts[0]);
    radii.push(6.2);
    if (nTail > 1) {
      points.push(lerp3(tailPts[0], tailPts[1], 0.35));
      radii.push(5.2);
    }
    return { points, radii };
  }

  if (species === 'panda') {
    points.push(tailPts[0]);
    radii.push(6.8);
    if (nTail > 1) {
      points.push(lerp3(tailPts[0], tailPts[1], 0.32));
      radii.push(6.2);
    }
    return { points, radii };
  }

  if (species === 'bunny') {
    points.push(tailPts[0]);
    radii.push(7.4);
    if (nTail > 1) {
      points.push(lerp3(tailPts[0], tailPts[1], 0.48));
      radii.push(9.8);
    }
    return { points, radii };
  }

  if (species === 'duck') {
    const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
    const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
    const duckRadii = [6.8, 5.4, 3.6, 1.9];
    const base = tailPts[0];
    for (let i = 0; i < duckRadii.length; i++) {
      const u = i / (duckRadii.length - 1);
      const backDist = u * 12.5;
      const liftDist = u * u * 7.8 + u * 2.2;
      points.push({
        x: base.x - bodyFwd.x * backDist + bodyUp.x * liftDist,
        y: base.y - bodyFwd.y * backDist + bodyUp.y * liftDist,
        z: base.z - bodyFwd.z * backDist + bodyUp.z * liftDist,
      });
      radii.push(duckRadii[i]);
    }
    return { points, radii };
  }

  if (species === 'shiba') {
    // Tightly curled donut tail arching upward and forward over the rump
    const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
    const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
    const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
    const base = tailPts[0];

    // Extract gentle lateral wag from solved tail mid-point
    const midDelta = sub3(tailPts[Math.min(6, nTail - 1)], base);
    const wagLateral = clamp(dot3(midDelta, bodyRight) * 0.22, -4.5, 4.5);

    const center: Vec3 = {
      x: base.x + bodyUp.x * 11.2 + bodyFwd.x * 2.4 + bodyRight.x * (wagLateral * 0.4),
      y: base.y + bodyUp.y * 11.2 + bodyFwd.y * 2.4 + bodyRight.y * (wagLateral * 0.4),
      z: base.z + bodyUp.z * 11.2 + bodyFwd.z * 2.4 + bodyRight.z * (wagLateral * 0.4),
    };
    const steps = hiRes ? 11 : 8;
    const startAngle = -Math.PI * 0.56;
    const endAngle = Math.PI * 1.18;
    const ringR = 9.4;

    for (let i = 0; i < steps; i++) {
      const u = i / (steps - 1);
      const a = lerp(startAngle, endAngle, u);
      const rCur = ringR * (1 - u * 0.22);
      const fwdOff = -Math.cos(a) * rCur;
      const upOff = Math.sin(a) * rCur;
      const sideOff = Math.sin(u * Math.PI) * (1.8 + wagLateral * 0.55);

      points.push({
        x: center.x + bodyFwd.x * fwdOff + bodyUp.x * upOff + bodyRight.x * sideOff,
        y: center.y + bodyFwd.y * fwdOff + bodyUp.y * upOff + bodyRight.y * sideOff,
        z: center.z + bodyFwd.z * fwdOff + bodyUp.z * upOff + bodyRight.z * sideOff,
      });
      radii.push(lerp(6.4, 4.1, u * 0.85));
    }
    return { points, radii };
  }

  // Full tail for 'cat' and 'redPanda' (redPanda is 1.55x extra thick & fluffy!)
  const isRedPanda = species === 'redPanda';
  const radiusFor = (idx: number): number => {
    const baseR = tailRadius(idx);
    if (!isRedPanda) return baseR;
    const u = clamp(idx / Math.max(1, nTail - 1), 0, 1);
    const bushBoost = 1.55 + Math.sin(u * Math.PI) * 0.14;
    return baseR * bushBoost;
  };

  for (let i = 0; i < nTail; i++) {
    points.push(tailPts[i]);
    radii.push(radiusFor(i));

    if (hiRes && i < nTail - 1) {
      const p0 = tailPts[Math.max(0, i - 1)];
      const p1 = tailPts[i];
      const p2 = tailPts[i + 1];
      const p3 = tailPts[Math.min(nTail - 1, i + 2)];
      points.push(catmullRomMid(p0, p1, p2, p3));
      radii.push(radiusFor(i + 0.5));
    }
  }

  return { points, radii };
}

export function getBunnyEarSpine(
  ear: SolvedEar,
  side: -1 | 1,
  skeleton: SolvedSkeleton
): Vec3[] {
  const { x: hx, y: hy, z: hz } = skeleton.headAxes;
  const axisVec = sub3(ear.tip, ear.base);
  const hs = CAT_DIMENSIONS.headScale;
  const tList = [0.0, 0.22, 0.46, 0.68, 0.86, 1.0];
  const pts: Vec3[] = [];

  for (let i = 0; i < tList.length; i++) {
    const t = tList[i];
    // 1.75x taller than cat ears with gentle outward splay and adorable soft floppy tip
    const tall = t * 1.75;
    const splay = side * (t * 6.8 + t * t * 3.2) * hs;
    const flopFwd = t > 0.6 ? Math.pow((t - 0.6) / 0.4, 1.7) * 5.2 * hs : 0;
    const flopDrop = t > 0.72 ? Math.pow((t - 0.72) / 0.28, 1.8) * 3.6 * hs : 0;

    pts.push({
      x: ear.base.x + axisVec.x * tall + hx.x * splay + hz.x * flopFwd - hy.x * flopDrop,
      y: ear.base.y + axisVec.y * tall + hx.y * splay + hz.y * flopFwd - hy.y * flopDrop,
      z: ear.base.z + axisVec.z * tall + hx.z * splay + hz.z * flopFwd - hy.z * flopDrop,
    });
  }
  return pts;
}

export function getDuckWingTransforms(skeleton: SolvedSkeleton): Array<{
  side: -1 | 1;
  center: Vec3;
  right: Vec3;
  up: Vec3;
  fwd: Vec3;
}> {
  const { transform, spineMid } = skeleton.internal;
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
  const midTorso = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.46);

  return ([-1, 1] as const).map((side) => ({
    side,
    center: {
      x: midTorso.x + bodyRight.x * (side * 16.2) - bodyUp.x * 1.2 - bodyFwd.x * 2.2,
      y: midTorso.y + bodyRight.y * (side * 16.2) - bodyUp.y * 1.2 - bodyFwd.y * 2.2,
      z: midTorso.z + bodyRight.z * (side * 16.2) - bodyUp.z * 1.2 - bodyFwd.z * 2.2,
    },
    right: bodyRight,
    up: bodyUp,
    fwd: bodyFwd,
  }));
}

function buildGeometry(
  skeleton: SolvedSkeleton,
  hiRes: boolean,
  species: SpeciesId,
  extraCheeks: boolean
): {
  ellipsoids: ProjectedEllipsoid[];
  pairs: HullPair[];
  skullEllipsoid: ProjectedEllipsoid;
} {
  const ellipsoids: ProjectedEllipsoid[] = [];
  const pairs: HullPair[] = [];

  const pushSphere = (c: Vec3, r: number, partMask: number, group: number): number => {
    const idx = ellipsoids.length;
    ellipsoids.push(projectSphere(c, r, partMask, group, idx * NUM_DIRS));
    return idx;
  };

  const pushEllipsoid = (
    c: Vec3,
    ax: Vec3,
    ay: Vec3,
    az: Vec3,
    rx: number,
    ry: number,
    rz: number,
    partMask: number,
    group: number
  ): number => {
    const idx = ellipsoids.length;
    ellipsoids.push(
      projectEllipsoid(c, ax, ay, az, rx, ry, rz, partMask, group, idx * NUM_DIRS)
    );
    return idx;
  };

  const { transform, spineMid, neckControl, headPoint } = skeleton.internal;

  // 1. Torso: Species-tailored extra-chonky loaf body
  const spineT = [-0.1, 0.12, 0.34, 0.56, 0.78, 1.0];
  let spineR: number[];
  if (species === 'capybara') {
    spineR = [16.8, 19.2, 20.0, 19.5, 18.0, 16.8];
  } else if (species === 'corgi') {
    spineR = [17.8, 19.4, 19.2, 18.4, 16.8, 15.6];
  } else if (species === 'panda') {
    spineR = [16.8, 19.4, 20.4, 19.8, 18.0, 16.6];
  } else if (species === 'duck') {
    spineR = [14.8, 17.8, 19.4, 19.2, 17.4, 15.4];
  } else if (species === 'bunny') {
    spineR = [16.4, 18.4, 18.8, 18.2, 16.6, 15.4];
  } else {
    spineR = [15.4, 17.8, 18.6, 18.2, 16.8, 15.6];
  }

  let prevIdx = -1;
  for (let i = 0; i < spineT.length; i++) {
    const t = spineT[i];
    const pos =
      t < 0
        ? {
            x: skeleton.pelvis.x + (skeleton.pelvis.x - spineMid.x) * (-t * 1.4),
            y: skeleton.pelvis.y + (skeleton.pelvis.y - spineMid.y) * (-t * 1.4),
            z: skeleton.pelvis.z + (skeleton.pelvis.z - spineMid.z) * (-t * 1.4),
          }
        : quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, t);
    const idx = pushSphere(pos, spineR[i], PART_TORSO, GROUP_TORSO);
    if (prevIdx >= 0) pairs.push({ a: prevIdx, b: idx, group: GROUP_TORSO });
    prevIdx = idx;
  }

  // Soft round chubby belly pouch hanging gently beneath mid-torso
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
  const bellyBase = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.44);
  const bellyCenter: Vec3 = {
    x: bellyBase.x - bodyUp.x * 4.2,
    y: Math.max(12.5, bellyBase.y - bodyUp.y * 4.2),
    z: bellyBase.z - bodyUp.z * 4.2,
  };
  const bellyDims: [number, number, number] =
    species === 'capybara'
      ? [19.6, 15.8, 20.0]
      : species === 'panda'
        ? [19.8, 16.0, 19.8]
        : species === 'duck'
          ? [19.0, 15.4, 19.6]
          : [18.2, 14.6, 18.6];
  const bellyIdx = pushEllipsoid(
    bellyCenter,
    bodyRight,
    bodyUp,
    bodyFwd,
    bellyDims[0],
    bellyDims[1],
    bellyDims[2],
    PART_TORSO,
    GROUP_TORSO
  );
  pairs.push({ a: bellyIdx, b: bellyIdx, group: GROUP_TORSO });

  // Corgi super plump bread-loaf rump puff
  if (species === 'corgi') {
    const rumpCenter: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * 5.8 + bodyUp.x * 1.2,
      y: skeleton.pelvis.y - bodyFwd.y * 5.8 + bodyUp.y * 1.2,
      z: skeleton.pelvis.z - bodyFwd.z * 5.8 + bodyUp.z * 1.2,
    };
    const rumpIdx = pushEllipsoid(
      rumpCenter,
      bodyRight,
      bodyUp,
      bodyFwd,
      16.8,
      15.2,
      13.6,
      PART_TORSO,
      GROUP_TORSO
    );
    pairs.push({ a: rumpIdx, b: rumpIdx, group: GROUP_TORSO });
  }

  // Duck short chubby side wing ellipsoids tucked neatly on torso flanks
  if (species === 'duck') {
    const wings = getDuckWingTransforms(skeleton);
    for (let i = 0; i < wings.length; i++) {
      const w = wings[i];
      const wIdx = pushEllipsoid(
        w.center,
        w.right,
        w.up,
        w.fwd,
        5.8,
        9.4,
        13.6,
        PART_TORSO,
        GROUP_TORSO
      );
      pairs.push({ a: wIdx, b: wIdx, group: GROUP_TORSO });
    }
  }

  const neckT = [0.28, 0.56, 0.82];
  const neckR =
    species === 'capybara' ? [15.4, 14.6, 13.8] : [13.8, 12.8, 11.8];
  for (let i = 0; i < neckT.length; i++) {
    const pos = quadBezier3(skeleton.chest, neckControl, skeleton.head, neckT[i]);
    const idx = pushSphere(pos, neckR[i], PART_TORSO, GROUP_TORSO);
    pairs.push({ a: prevIdx, b: idx, group: GROUP_TORSO });
    prevIdx = idx;
  }

  // 2. 4 IK Legs + Species-tuned Paw / Webbed Foot Ellipsoids (IK bone lengths unchanged)
  const upAxis = bodyUp;
  const legScale = species === 'panda' ? 1.12 : species === 'duck' ? 0.84 : 1.0;
  const addLeg = (leg: SolvedLeg, partMask: number): void => {
    const hipR = (leg.front ? 7.6 : 8.8) * legScale;
    const midUpR = (leg.front ? 6.4 : 7.2) * legScale;
    const kneeR = (leg.front ? 5.5 : 6.0) * legScale;
    const midLowR = (leg.front ? 5.0 : 5.3) * legScale;
    const pawR = 4.8 * legScale;

    const i0 = pushSphere(leg.hip, hipR, partMask, GROUP_LIMBS);
    const i1 = pushSphere(lerp3(leg.hip, leg.knee, 0.5), midUpR, partMask, GROUP_LIMBS);
    const i2 = pushSphere(leg.knee, kneeR, partMask, GROUP_LIMBS);
    const i3 = pushSphere(lerp3(leg.knee, leg.paw, 0.5), midLowR, partMask, GROUP_LIMBS);
    const i4 = pushSphere(leg.paw, pawR, partMask, GROUP_LIMBS);

    // Foot ellipsoid elongated along foot direction
    const fFwd = norm3(leg.dir);
    let fSide = cross3(upAxis, fFwd);
    if (len3(fSide) < 1e-4) fSide = transform.dir({ x: 1, y: 0, z: 0 });
    else fSide = norm3(fSide);
    const fUp = norm3(cross3(fFwd, fSide));

    const footCenter = lerp3(leg.foot, leg.toe, 0.32);
    const footRx = species === 'duck' ? 5.5 : species === 'corgi' ? 4.8 : 4.4;
    const footRy = species === 'duck' ? 2.7 : 3.6;
    const footRz = species === 'duck' ? 5.6 : species === 'corgi' ? 4.9 : 4.6;
    const toeR = species === 'duck' ? 4.2 : 3.6;

    const i5 = pushEllipsoid(
      footCenter,
      fSide,
      fUp,
      fFwd,
      footRx,
      footRy,
      footRz,
      partMask,
      GROUP_LIMBS
    );
    const i6 = pushSphere(leg.toe, toeR, partMask, GROUP_LIMBS);

    pairs.push(
      { a: i0, b: i1, group: GROUP_LIMBS },
      { a: i1, b: i2, group: GROUP_LIMBS },
      { a: i2, b: i3, group: GROUP_LIMBS },
      { a: i3, b: i4, group: GROUP_LIMBS },
      { a: i4, b: i5, group: GROUP_LIMBS },
      { a: i5, b: i6, group: GROUP_LIMBS }
    );
  };

  addLeg(skeleton.legFL, PART_LEG_FL);
  addLeg(skeleton.legFR, PART_LEG_FR);
  addLeg(skeleton.legBL, PART_LEG_BL);
  addLeg(skeleton.legBR, PART_LEG_BR);

  // 3. Species-Aware Tail
  const tailChain = getSpeciesTailChain(skeleton, species, hiRes);
  let prevTail = -1;
  for (let i = 0; i < tailChain.points.length; i++) {
    const idx = pushSphere(
      tailChain.points[i],
      tailChain.radii[i],
      PART_TAIL,
      GROUP_TAIL
    );
    if (prevTail >= 0) pairs.push({ a: prevTail, b: idx, group: GROUP_TAIL });
    else if (tailChain.points.length === 1) pairs.push({ a: idx, b: idx, group: GROUP_TAIL });
    prevTail = idx;
  }

  // 4. Skull + Species Snout / Beak / Cheek Fullness
  const hs = CAT_DIMENSIONS.headScale;
  const [skX, skY, skZ] = CAT_DIMENSIONS.skull;
  const { x: hx, y: hy, z: hz } = skeleton.headAxes;
  const skullRx =
    species === 'duck'
      ? skX * 0.92 * hs
      : species === 'capybara'
        ? skX * 0.94 * hs
        : skX * hs;
  const skullRy = species === 'duck' ? skY * 1.02 * hs : skY * hs;
  const skullRz =
    species === 'duck'
      ? skZ * 0.96 * hs
      : species === 'capybara'
        ? skZ * 1.02 * hs
        : skZ * hs;

  const skullIdx = pushEllipsoid(
    skeleton.head,
    hx,
    hy,
    hz,
    skullRx,
    skullRy,
    skullRz,
    PART_HEAD,
    GROUP_HEAD
  );
  const skullEllipsoid = ellipsoids[skullIdx];
  pairs.push({ a: skullIdx, b: skullIdx, group: GROUP_HEAD });

  // Cheek puff geometry
  let cheekX = 14.2;
  let cheekY = -6.2;
  let cheekZ = 4.4;
  let cheekRx = 10.4;
  let cheekRy = 8.4;
  let cheekRz = 9.0;

  if (extraCheeks) {
    // British Shorthair extra plush chubby cheeks
    cheekX = 15.4;
    cheekY = -6.8;
    cheekZ = 5.2;
    cheekRx = 12.8;
    cheekRy = 10.4;
    cheekRz = 10.4;
  } else if (species === 'panda') {
    cheekX = 14.8;
    cheekY = -6.4;
    cheekZ = 4.8;
    cheekRx = 12.4;
    cheekRy = 10.0;
    cheekRz = 10.2;
  } else if (species === 'shiba' || species === 'corgi' || species === 'redPanda') {
    cheekX = 14.6;
    cheekY = -6.2;
    cheekZ = 4.6;
    cheekRx = 11.6;
    cheekRy = 9.2;
    cheekRz = 9.6;
  } else if (species === 'duck') {
    cheekX = 12.4;
    cheekY = -5.4;
    cheekZ = 3.6;
    cheekRx = 8.6;
    cheekRy = 7.2;
    cheekRz = 7.8;
  }

  const cheekL = pushEllipsoid(
    headPoint(-cheekX, cheekY, cheekZ),
    hx,
    hy,
    hz,
    cheekRx * hs,
    cheekRy * hs,
    cheekRz * hs,
    PART_HEAD,
    GROUP_HEAD
  );
  const cheekR = pushEllipsoid(
    headPoint(cheekX, cheekY, cheekZ),
    hx,
    hy,
    hz,
    cheekRx * hs,
    cheekRy * hs,
    cheekRz * hs,
    PART_HEAD,
    GROUP_HEAD
  );
  pairs.push(
    { a: cheekL, b: cheekL, group: GROUP_HEAD },
    { a: cheekR, b: cheekR, group: GROUP_HEAD }
  );

  // Species-specific protruding snouts & beak
  if (species === 'capybara') {
    // Big boxy-round capybara snout protruding forward
    const snoutIdx = pushEllipsoid(
      headPoint(0, -3.5, 21),
      hx,
      hy,
      hz,
      15.2 * hs,
      12.2 * hs,
      13.4 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    const bridgeIdx = pushEllipsoid(
      headPoint(0, 3.0, 14),
      hx,
      hy,
      hz,
      14.0 * hs,
      9.6 * hs,
      11.2 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    pairs.push({ a: bridgeIdx, b: snoutIdx, group: GROUP_HEAD });
  } else if (species === 'duck') {
    // 3D protruding flat chubby duck beak ellipsoid
    const beakIdx = pushEllipsoid(
      headPoint(0, -4.5, 24.5),
      hx,
      hy,
      hz,
      11.6 * hs,
      4.6 * hs,
      10.4 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    pairs.push({ a: skullIdx, b: beakIdx, group: GROUP_HEAD });
  } else if (species === 'shiba' || species === 'corgi') {
    const muzzleIdx = pushEllipsoid(
      headPoint(0, -5.0, 17.5),
      hx,
      hy,
      hz,
      9.6 * hs,
      7.0 * hs,
      8.2 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    pairs.push({ a: muzzleIdx, b: muzzleIdx, group: GROUP_HEAD });
  } else if (species === 'redPanda') {
    const muzzleIdx = pushEllipsoid(
      headPoint(0, -5.0, 17.0),
      hx,
      hy,
      hz,
      8.8 * hs,
      6.6 * hs,
      7.6 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    pairs.push({ a: muzzleIdx, b: muzzleIdx, group: GROUP_HEAD });
  }

  // 5. Species-Specific Ears
  const addPointedEar = (
    ear: SolvedEar,
    side: -1 | 1,
    lenScale: number,
    outwardShift: number,
    rSide: number[],
    rUp: number[],
    rFront: number[]
  ): void => {
    const rawAxis = sub3(ear.tip, ear.base);
    const scaledTip: Vec3 = {
      x: ear.base.x + rawAxis.x * lenScale + hx.x * (side * outwardShift * hs),
      y: ear.base.y + rawAxis.y * lenScale + hx.y * (side * outwardShift * hs),
      z: ear.base.z + rawAxis.z * lenScale + hx.z * (side * outwardShift * hs),
    };
    const axisVec = sub3(scaledTip, ear.base);
    const earLen = len3(axisVec);
    if (earLen < 1e-4) return;
    const eUp = { x: axisVec.x / earLen, y: axisVec.y / earLen, z: axisVec.z / earLen };

    const dotF = dot3(hz, eUp);
    let eFront: Vec3 = {
      x: hz.x - eUp.x * dotF,
      y: hz.y - eUp.y * dotF,
      z: hz.z - eUp.z * dotF,
    };
    if (len3(eFront) < 1e-4) eFront = hx;
    else eFront = norm3(eFront);
    const eSide = norm3(cross3(eUp, eFront));

    const tList = [0.0, 0.25, 0.52, 0.78, 1.0];
    let prevEar = -1;
    for (let i = 0; i < tList.length; i++) {
      const pos = lerp3(ear.base, scaledTip, tList[i]);
      const idx = pushEllipsoid(
        pos,
        eSide,
        eUp,
        eFront,
        rSide[i] * hs,
        rUp[i] * hs,
        rFront[i] * hs,
        PART_EAR,
        GROUP_EARS
      );
      if (prevEar >= 0) pairs.push({ a: prevEar, b: idx, group: GROUP_EARS });
      prevEar = idx;
    }
  };

  if (species === 'duck') {
    // Ducks have NO ears!
  } else if (species === 'capybara') {
    // Small round side-mounted ears
    for (const side of [-1, 1] as const) {
      const earIdx = pushEllipsoid(
        headPoint(side * 19.5, 14.2, -5.2),
        hx,
        hy,
        hz,
        5.8 * hs,
        5.2 * hs,
        4.5 * hs,
        PART_EAR,
        GROUP_EARS
      );
      pairs.push({ a: earIdx, b: earIdx, group: GROUP_EARS });
    }
  } else if (species === 'panda') {
    // Round semi-circular bear ears (fat spheres on top sides of skull)
    for (const side of [-1, 1] as const) {
      const earIdx = pushSphere(
        headPoint(side * 19.2, 22.0, -3.5),
        10.0 * hs,
        PART_EAR,
        GROUP_EARS
      );
      pairs.push({ a: earIdx, b: earIdx, group: GROUP_EARS });
    }
  } else if (species === 'bunny') {
    // Tall expressive floppy-tipped bunny ears (~1.75x taller with outward splay)
    const rSide = [6.4, 7.4, 7.8, 7.4, 6.2, 4.2];
    const rUp = [3.6, 3.6, 3.6, 3.4, 3.2, 2.8];
    const rFront = [4.2, 3.8, 3.4, 3.0, 2.6, 2.2];
    for (const [ear, side] of [
      [skeleton.earL, -1] as const,
      [skeleton.earR, 1] as const,
    ]) {
      const spinePts = getBunnyEarSpine(ear, side, skeleton);
      let prevEar = -1;
      for (let i = 0; i < spinePts.length; i++) {
        const pPrev = spinePts[Math.max(0, i - 1)];
        const pNext = spinePts[Math.min(spinePts.length - 1, i + 1)];
        const seg = sub3(pNext, pPrev);
        const segLen = len3(seg);
        const eUp = segLen > 1e-4 ? { x: seg.x / segLen, y: seg.y / segLen, z: seg.z / segLen } : hy;
        const dotF = dot3(hz, eUp);
        let eFront: Vec3 = {
          x: hz.x - eUp.x * dotF,
          y: hz.y - eUp.y * dotF,
          z: hz.z - eUp.z * dotF,
        };
        if (len3(eFront) < 1e-4) eFront = hx;
        else eFront = norm3(eFront);
        const eSide = norm3(cross3(eUp, eFront));

        const idx = pushEllipsoid(
          spinePts[i],
          eSide,
          eUp,
          eFront,
          rSide[i] * hs,
          rUp[i] * hs,
          rFront[i] * hs,
          PART_EAR,
          GROUP_EARS
        );
        if (prevEar >= 0) pairs.push({ a: prevEar, b: idx, group: GROUP_EARS });
        prevEar = idx;
      }
    }
  } else if (species === 'corgi') {
    // Big wide fox-like corgi ears
    addPointedEar(
      skeleton.earL,
      -1,
      1.26,
      5.5,
      [10.4, 9.6, 7.8, 5.2, 2.2],
      [3.5, 2.9, 2.3, 1.7, 1.2],
      [5.2, 4.2, 3.2, 2.2, 1.3]
    );
    addPointedEar(
      skeleton.earR,
      1,
      1.26,
      5.5,
      [10.4, 9.6, 7.8, 5.2, 2.2],
      [3.5, 2.9, 2.3, 1.7, 1.2],
      [5.2, 4.2, 3.2, 2.2, 1.3]
    );
  } else if (species === 'shiba') {
    // Plump fluffy triangle shiba ears
    addPointedEar(
      skeleton.earL,
      -1,
      1.02,
      2.2,
      [9.4, 7.8, 5.8, 3.6, 1.9],
      [3.4, 2.8, 2.2, 1.65, 1.15],
      [5.6, 4.5, 3.4, 2.4, 1.5]
    );
    addPointedEar(
      skeleton.earR,
      1,
      1.02,
      2.2,
      [9.4, 7.8, 5.8, 3.6, 1.9],
      [3.4, 2.8, 2.2, 1.65, 1.15],
      [5.6, 4.5, 3.4, 2.4, 1.5]
    );
  } else if (species === 'redPanda') {
    // Fluffy rounded red panda ears
    addPointedEar(
      skeleton.earL,
      -1,
      0.98,
      2.8,
      [9.2, 8.2, 6.6, 4.6, 2.6],
      [3.4, 2.8, 2.3, 1.8, 1.35],
      [5.4, 4.4, 3.4, 2.4, 1.6]
    );
    addPointedEar(
      skeleton.earR,
      1,
      0.98,
      2.8,
      [9.2, 8.2, 6.6, 4.6, 2.6],
      [3.4, 2.8, 2.3, 1.8, 1.35],
      [5.4, 4.4, 3.4, 2.4, 1.6]
    );
  } else {
    // Classic extra-chonky cat ears
    addPointedEar(
      skeleton.earL,
      -1,
      1.0,
      0,
      [8.2, 6.6, 4.7, 2.65, 1.05],
      [3.3, 2.65, 2.1, 1.55, 0.95],
      [4.9, 3.8, 2.8, 1.75, 0.95]
    );
    addPointedEar(
      skeleton.earR,
      1,
      1.0,
      0,
      [8.2, 6.6, 4.7, 2.65, 1.05],
      [3.3, 2.65, 2.1, 1.55, 0.95],
      [4.9, 3.8, 2.8, 1.75, 0.95]
    );
  }

  return { ellipsoids, pairs, skullEllipsoid };
}

function evaluateGroupPairs(
  ellipsoids: ProjectedEllipsoid[],
  pairs: HullPair[],
  grids: Float32Array[],
  cols: number,
  rows: number,
  minX: number,
  minY: number,
  step: number
): void {
  const pad = 10.5;
  const invStep = 1 / step;

  for (let p = 0; p < pairs.length; p++) {
    const pair = pairs[p];
    const ea = ellipsoids[pair.a];
    const eb = ellipsoids[pair.b];
    const grid = grids[pair.group];

    const offA = ea.supportOffset;
    const offB = eb.supportOffset;
    if (pair.a === pair.b) {
      for (let k = 0; k < NUM_DIRS; k++) {
        pairSupport[k] = supportCache[offA + k];
      }
    } else {
      for (let k = 0; k < NUM_DIRS; k++) {
        const ha = supportCache[offA + k];
        const hb = supportCache[offB + k];
        pairSupport[k] = ha > hb ? ha : hb;
      }
    }

    const pMinX = Math.min(ea.sx - ea.boundX, eb.sx - eb.boundX) - pad;
    const pMaxX = Math.max(ea.sx + ea.boundX, eb.sx + eb.boundX) + pad;
    const pMinY = Math.min(ea.sy - ea.boundY, eb.sy - eb.boundY) - pad;
    const pMaxY = Math.max(ea.sy + ea.boundY, eb.sy + eb.boundY) + pad;

    const i0 = Math.max(1, Math.floor((pMinX - minX) * invStep));
    const i1 = Math.min(cols - 2, Math.ceil((pMaxX - minX) * invStep));
    const j0 = Math.max(1, Math.floor((pMinY - minY) * invStep));
    const j1 = Math.min(rows - 2, Math.ceil((pMaxY - minY) * invStep));

    for (let j = j0; j <= j1; j++) {
      const y = minY + j * step;
      const rowOff = j * cols;
      for (let i = i0; i <= i1; i++) {
        const idx = rowOff + i;
        const cur = grid[idx];
        const x = minX + i * step;

        // Exact lower-bound early-out using 8 octant directions (step 6)
        let d = x * DIR_X[0] + y * DIR_Y[0] - pairSupport[0];
        if (d >= cur) continue;
        let v = x * DIR_X[6] + y * DIR_Y[6] - pairSupport[6];
        if (v > d) d = v;
        if (d >= cur) continue;
        v = x * DIR_X[12] + y * DIR_Y[12] - pairSupport[12];
        if (v > d) d = v;
        if (d >= cur) continue;
        v = x * DIR_X[18] + y * DIR_Y[18] - pairSupport[18];
        if (v > d) d = v;
        if (d >= cur) continue;
        v = x * DIR_X[24] + y * DIR_Y[24] - pairSupport[24];
        if (v > d) d = v;
        if (d >= cur) continue;
        v = x * DIR_X[30] + y * DIR_Y[30] - pairSupport[30];
        if (v > d) d = v;
        if (d >= cur) continue;
        v = x * DIR_X[36] + y * DIR_Y[36] - pairSupport[36];
        if (v > d) d = v;
        if (d >= cur) continue;
        v = x * DIR_X[42] + y * DIR_Y[42] - pairSupport[42];
        if (v > d) d = v;
        if (d >= cur) continue;

        // Remaining 40 directions for exact 48-gon convex-hull signed distance
        for (let k = 1; k < NUM_DIRS; k++) {
          if (k % 6 === 0) continue;
          const dk = x * DIR_X[k] + y * DIR_Y[k] - pairSupport[k];
          if (dk > d) {
            d = dk;
            if (d >= cur) break;
          }
        }

        if (d < cur) {
          grid[idx] = d;
        }
      }
    }
  }
}

function binomialSmoothGrid(
  src: Float32Array,
  earGrid: Float32Array,
  headGrid: Float32Array,
  dst: Float32Array,
  cols: number,
  rows: number
): void {
  const total = cols * rows;
  // Horizontal [1, 2, 1] / 4 pass into gridTemp
  for (let i = 0; i < total; i++) gridTemp[i] = src[i];
  for (let j = 1; j < rows - 1; j++) {
    const rowOff = j * cols;
    for (let i = 1; i < cols - 1; i++) {
      const idx = rowOff + i;
      const c = src[idx];
      if (c > 24) continue;
      gridTemp[idx] = (src[idx - 1] + c * 2 + src[idx + 1]) * 0.25;
    }
  }

  // Vertical [1, 2, 1] / 4 pass blended with ear-tip preservation
  for (let i = 0; i < total; i++) dst[i] = src[i];
  for (let j = 1; j < rows - 1; j++) {
    const rowOff = j * cols;
    for (let i = 1; i < cols - 1; i++) {
      const idx = rowOff + i;
      const orig = src[idx];
      if (orig > 24) continue;
      const blurred = (gridTemp[idx - cols] + gridTemp[idx] * 2 + gridTemp[idx + cols]) * 0.25;

      // Preserve sharp ear tips: reduce smoothing where ear SDF dominates far from skull
      const dEar = earGrid[idx];
      const dHead = headGrid[idx];
      let weight = 0.56;
      if (dEar < 4.0 && dHead > 2.5) {
        const tipProtect = smoothstep(2.5, 7.0, dHead) * (1 - smoothstep(0.0, 4.0, dEar));
        weight = lerp(0.56, 0.06, tipProtect);
      }
      dst[idx] = orig + (blurred - orig) * weight;
    }
  }
}

function extractContours(
  grid: Float32Array,
  cols: number,
  rows: number,
  minX: number,
  minY: number,
  step: number,
  iso: number
): Vec2[][] {
  const totalEdges = cols * rows * 2;
  ensureEdgeBuffers(totalEdges);

  let activeCount = 0;

  const interpEdge = (
    edgeId: number,
    ax: number,
    ay: number,
    va: number,
    bx: number,
    by: number,
    vb: number
  ): void => {
    const denom = vb - va;
    const t = Math.abs(denom) > 1e-6 ? clamp((iso - va) / denom, 0.001, 0.999) : 0.5;
    edgeX[edgeId] = ax + (bx - ax) * t;
    edgeY[edgeId] = ay + (by - ay) * t;
  };

  const link = (inEdge: number, outEdge: number): void => {
    edgeNext[inEdge] = outEdge;
    edgeVisited[inEdge] = 0;
    activeEdges[activeCount++] = inEdge;
  };

  // Edge IDs:
  //   Top edge of cell (i, j)    = (j * cols + i) * 2
  //   Left edge of cell (i, j)   = (j * cols + i) * 2 + 1
  //   Bottom edge of cell (i, j) = ((j + 1) * cols + i) * 2
  //   Right edge of cell (i, j)  = (j * cols + (i + 1)) * 2 + 1
  for (let j = 0; j < rows - 1; j++) {
    const y0 = minY + j * step;
    const y1 = y0 + step;
    const r0 = j * cols;
    const r1 = r0 + cols;

    for (let i = 0; i < cols - 1; i++) {
      const v0 = grid[r0 + i]; // TL
      const v1 = grid[r0 + i + 1]; // TR
      const v2 = grid[r1 + i + 1]; // BR
      const v3 = grid[r1 + i]; // BL

      const mask =
        (v0 < iso ? 1 : 0) |
        (v1 < iso ? 2 : 0) |
        (v2 < iso ? 4 : 0) |
        (v3 < iso ? 8 : 0);

      if (mask === 0 || mask === 15) continue;

      const x0 = minX + i * step;
      const x1 = x0 + step;

      const eT = (r0 + i) * 2;
      const eL = eT + 1;
      const eB = (r1 + i) * 2;
      const eR = (r0 + i + 1) * 2 + 1;

      // Compute intersection coordinates on edges that cross iso
      if (((mask & 1) !== 0) !== ((mask & 2) !== 0)) {
        interpEdge(eT, x0, y0, v0, x1, y0, v1);
      }
      if (((mask & 2) !== 0) !== ((mask & 4) !== 0)) {
        interpEdge(eR, x1, y0, v1, x1, y1, v2);
      }
      if (((mask & 4) !== 0) !== ((mask & 8) !== 0)) {
        interpEdge(eB, x0, y1, v3, x1, y1, v2);
      }
      if (((mask & 8) !== 0) !== ((mask & 1) !== 0)) {
        interpEdge(eL, x0, y0, v0, x0, y1, v3);
      }

      // Consistent winding: inside (< iso) is always on the RIGHT of directed segment inEdge -> outEdge
      switch (mask) {
        case 1:
          link(eT, eL);
          break;
        case 2:
          link(eR, eT);
          break;
        case 3:
          link(eR, eL);
          break;
        case 4:
          link(eB, eR);
          break;
        case 5: {
          const center = (v0 + v1 + v2 + v3) * 0.25;
          if (center < iso) {
            link(eT, eR);
            link(eB, eL);
          } else {
            link(eT, eL);
            link(eB, eR);
          }
          break;
        }
        case 6:
          link(eB, eT);
          break;
        case 7:
          link(eB, eL);
          break;
        case 8:
          link(eL, eB);
          break;
        case 9:
          link(eT, eB);
          break;
        case 10: {
          const center = (v0 + v1 + v2 + v3) * 0.25;
          if (center < iso) {
            link(eR, eB);
            link(eL, eT);
          } else {
            link(eR, eT);
            link(eL, eB);
          }
          break;
        }
        case 11:
          link(eR, eB);
          break;
        case 12:
          link(eL, eR);
          break;
        case 13:
          link(eT, eR);
          break;
        case 14:
          link(eL, eT);
          break;
      }
    }
  }

  const loops: Vec2[][] = [];
  for (let a = 0; a < activeCount; a++) {
    const start = activeEdges[a];
    if (edgeVisited[start]) continue;

    const raw: Vec2[] = [];
    let cur = start;
    let guard = 0;
    const maxSteps = activeCount + 4;
    while (!edgeVisited[cur] && guard < maxSteps) {
      edgeVisited[cur] = 1;
      raw.push({ x: edgeX[cur], y: edgeY[cur] });
      cur = edgeNext[cur];
      guard++;
      if (cur === start) break;
    }

    if (raw.length < 4) continue;

    // Corner-preserving gentle vertex relaxation (keeps sharp ear tips crisp!)
    const n = raw.length;
    const smoothed: Vec2[] = new Array(n);
    for (let k = 0; k < n; k++) {
      const prev = raw[(k - 1 + n) % n];
      const curr = raw[k];
      const next = raw[(k + 1) % n];

      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);

      let w = 0.28;
      if (l1 > 1e-4 && l2 > 1e-4) {
        const cosTurn = (v1x * v2x + v1y * v2y) / (l1 * l2);
        // Preserve sharp corners (e.g. ear tips where cosTurn < 0.45)
        if (cosTurn < 0.5) {
          w = lerp(0.02, 0.28, clamp((cosTurn + 0.3) / 0.8, 0, 1));
        }
      }

      const avgX = (prev.x + next.x) * 0.5;
      const avgY = (prev.y + next.y) * 0.5;
      smoothed[k] = {
        x: curr.x + (avgX - curr.x) * w,
        y: curr.y + (avgY - curr.y) * w,
      };
    }

    loops.push(smoothed);
  }

  return loops;
}

export function traceSmoothLoops(ctx: CanvasRenderingContext2D, loops: Vec2[][]): void {
  for (let l = 0; l < loops.length; l++) {
    const pts = loops[l];
    const n = pts.length;
    if (n < 3) continue;

    const first = pts[0];
    const last = pts[n - 1];
    ctx.moveTo((last.x + first.x) * 0.5, (last.y + first.y) * 0.5);

    for (let i = 0; i < n; i++) {
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      ctx.quadraticCurveTo(
        curr.x,
        curr.y,
        (curr.x + next.x) * 0.5,
        (curr.y + next.y) * 0.5
      );
    }
    ctx.closePath();
  }
}

export function buildCatSdf(
  skeleton: SolvedSkeleton,
  options?: {
    hiRes?: boolean;
    includeOutline?: boolean;
    species?: SpeciesId;
    extraCheeks?: boolean;
  }
): CatSdfScene {
  const hiRes = options?.hiRes ?? true;
  const includeOutline = options?.includeOutline ?? true;
  const species: SpeciesId = options?.species ?? 'cat';
  const extraCheeks = options?.extraCheeks ?? false;

  const { ellipsoids, pairs, skullEllipsoid } = buildGeometry(
    skeleton,
    hiRes,
    species,
    extraCheeks
  );
  fillSupportCache(ellipsoids);

  // Compute tight 2D bounding box across all ellipsoids
  let minX = INF;
  let minY = INF;
  let maxX = -INF;
  let maxY = -INF;
  for (let i = 0; i < ellipsoids.length; i++) {
    const e = ellipsoids[i];
    if (e.sx - e.boundX < minX) minX = e.sx - e.boundX;
    if (e.sx + e.boundX > maxX) maxX = e.sx + e.boundX;
    if (e.sy - e.boundY < minY) minY = e.sy - e.boundY;
    if (e.sy + e.boundY > maxY) maxY = e.sy + e.boundY;
  }

  const margin = 14.5;
  const gridMinX = minX - margin;
  const gridMinY = minY - margin;
  const gridMaxX = maxX + margin;
  const gridMaxY = maxY + margin;

  const step = hiRes ? 2.0 : 2.8;
  const cols = Math.max(8, Math.ceil((gridMaxX - gridMinX) / step) + 1);
  const rows = Math.max(8, Math.ceil((gridMaxY - gridMinY) / step) + 1);
  const total = cols * rows;

  ensureGridBuffers(total);

  gridTorso.fill(INF, 0, total);
  gridLimbs.fill(INF, 0, total);
  gridHead.fill(INF, 0, total);
  gridEars.fill(INF, 0, total);
  gridTail.fill(INF, 0, total);

  const grids = [gridTorso, gridLimbs, gridHead, gridEars, gridTail];
  evaluateGroupPairs(ellipsoids, pairs, grids, cols, rows, gridMinX, gridMinY, step);

  // Combine groups with tailored smooth-min radii (ears weld at base while keeping tips crisp)
  for (let i = 0; i < total; i++) {
    const dTorso = gridTorso[i];
    const dLimbs = gridLimbs[i];
    const dHead = gridHead[i];
    const dEars = gridEars[i];
    const dTail = gridTail[i];

    const dHeadEar = smin(dHead, dEars, 2.5);
    const dBody = smin(dTorso, dLimbs, 5.2);
    const dBodyHead = smin(dBody, dHeadEar, 4.0);
    gridCombined[i] = smin(dBodyHead, dTail, 3.0);
  }

  binomialSmoothGrid(gridCombined, gridEars, gridHead, gridSmooth, cols, rows);

  const silhouetteLoops = extractContours(
    gridSmooth,
    cols,
    rows,
    gridMinX,
    gridMinY,
    step,
    0
  );
  const outlineLoops = includeOutline
    ? extractContours(
        gridSmooth,
        cols,
        rows,
        gridMinX,
        gridMinY,
        step,
        CAT_DIMENSIONS.outlineWidth
      )
    : [];

  const samplePartAt = (
    x: number,
    y: number,
    excludeMask = 0
  ): { depth: number; partMask: number; ellipsoid: ProjectedEllipsoid | null } => {
    let bestDepth = -INF;
    let bestMask = 0;
    let bestEllipsoid: ProjectedEllipsoid | null = null;

    for (let i = 0; i < ellipsoids.length; i++) {
      const e = ellipsoids[i];
      if ((e.partMask & excludeMask) !== 0) continue;

      const dx = x - e.sx;
      if (dx < -e.boundX || dx > e.boundX) continue;
      const dy = y - e.sy;
      if (dy < -e.boundY || dy > e.boundY) continue;

      const q = e.qxx * dx * dx + 2 * e.qxy * dx * dy + e.qyy * dy * dy;
      if (q > 1) continue;

      const d = e.sd + e.kx * dx + e.ky * dy + Math.sqrt(e.varD * (1 - q));
      if (d > bestDepth) {
        bestDepth = d;
        bestMask = e.partMask;
        bestEllipsoid = e;
      }
    }

    return { depth: bestDepth, partMask: bestMask, ellipsoid: bestEllipsoid };
  };

  const sampleDepthAt = (x: number, y: number, excludeMask = 0): number => {
    let bestDepth = -INF;
    for (let i = 0; i < ellipsoids.length; i++) {
      const e = ellipsoids[i];
      if ((e.partMask & excludeMask) !== 0) continue;

      const dx = x - e.sx;
      if (dx < -e.boundX || dx > e.boundX) continue;
      const dy = y - e.sy;
      if (dy < -e.boundY || dy > e.boundY) continue;

      const q = e.qxx * dx * dx + 2 * e.qxy * dx * dy + e.qyy * dy * dy;
      if (q > 1) continue;

      const d = e.sd + e.kx * dx + e.ky * dy + Math.sqrt(e.varD * (1 - q));
      if (d > bestDepth) bestDepth = d;
    }
    return bestDepth;
  };

  return {
    ellipsoids,
    silhouetteLoops,
    outlineLoops,
    bounds: { minX, minY, maxX, maxY },
    skullEllipsoid,
    sampleDepthAt,
    samplePartAt,
  };
}

export function drawGroundShadow(
  ctx: CanvasRenderingContext2D,
  skeleton: SolvedSkeleton,
  pose: CatPoseData
): void {
  const alpha = clamp(pose.shadow.alpha, 0, 1);
  const scale = Math.max(0.1, pose.shadow.scale);
  if (alpha < 0.005) return;

  // Project pelvis, chest, and head straight down onto ground plane y = 0
  const pPelvis = projectPoint({ x: skeleton.pelvis.x, y: 0, z: skeleton.pelvis.z });
  const pChest = projectPoint({ x: skeleton.chest.x, y: 0, z: skeleton.chest.z });
  const pHead = projectPoint({ x: skeleton.head.x, y: 0, z: skeleton.head.z });

  const bodyX = (pPelvis.x + pChest.x) * 0.5;
  const bodyY = (pPelvis.y + pChest.y) * 0.5;

  const avgHeight = Math.max(0, (skeleton.pelvis.y + skeleton.chest.y) * 0.5 - 16);
  const heightFade = 1 / (1 + avgHeight * 0.022);
  const heightSpread = 1 + avgHeight * 0.008;

  const dx = pChest.x - pPelvis.x;
  const dy = pChest.y - pPelvis.y;
  const span = Math.hypot(dx, dy);
  const angle = span > 1 ? Math.atan2(dy, dx) : 0;

  const rxBase = (18 + span * 0.55) * scale * heightSpread;
  const ryBase = (10.5 + span * 0.14) * scale * heightSpread;

  ctx.save();

  // Layer 1: Smooth multi-pass feathered body shadow (zero concentric ring banding)
  const layers = 6;
  ctx.save();
  ctx.translate(bodyX, bodyY + 1.2);
  ctx.rotate(angle);
  for (let i = 0; i < layers; i++) {
    const f = i / (layers - 1); // 0 = widest/softest, 1 = tight core
    const spread = lerp(1.24, 0.72, f);
    const layerAlpha = (0.036 * alpha * heightFade).toFixed(4);
    ctx.fillStyle = `rgba(12, 12, 18, ${layerAlpha})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rxBase * spread, ryBase * spread, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  // Layer 2: Soft feathered head shadow when head extends out from torso
  const headH = Math.max(0, skeleton.head.y - 16);
  const headFade = 1 / (1 + headH * 0.025);
  for (let i = 0; i < 3; i++) {
    const spread = lerp(1.18, 0.76, i / 2);
    ctx.fillStyle = `rgba(12, 12, 18, ${(0.026 * alpha * headFade).toFixed(4)})`;
    ctx.beginPath();
    ctx.ellipse(
      pHead.x,
      pHead.y + 0.8,
      12.2 * scale * spread * (1 + headH * 0.005),
      6.8 * scale * spread * (1 + headH * 0.005),
      0,
      0,
      TAU
    );
    ctx.fill();
  }

  // Layer 4: Crisp contact shadows directly beneath low/grounded paws
  const legs = [skeleton.legFL, skeleton.legFR, skeleton.legBL, skeleton.legBR];
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    const pawH = Math.max(0, leg.paw.y - 3.5);
    const contact = clamp(1 - pawH / 16, 0, 1);
    if (contact <= 0.04) continue;
    const pPaw = projectPoint({ x: leg.foot.x, y: 0, z: leg.foot.z });
    ctx.fillStyle = `rgba(10, 10, 16, ${(0.14 * alpha * contact).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(
      pPaw.x,
      pPaw.y + 0.5,
      5.2 * scale * (0.7 + 0.3 * contact),
      2.6 * scale * (0.7 + 0.3 * contact),
      0,
      0,
      TAU
    );
    ctx.fill();
  }

  // Layer 5: Subtle ground shadow beneath low tail segments
  const tail = skeleton.tail;
  ctx.lineCap = 'round';
  for (let i = 2; i < tail.length; i += 2) {
    const pt = tail[i];
    const h = Math.max(0, pt.y - 3);
    const contact = clamp(1 - h / 26, 0, 1);
    if (contact <= 0.08) continue;
    const pTail = projectPoint({ x: pt.x, y: 0, z: pt.z });
    const r = skeleton.internal.tailRadius(i) * scale;
    ctx.fillStyle = `rgba(12, 12, 18, ${(0.1 * alpha * contact).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(pTail.x, pTail.y + 0.8, r * 1.45, r * 0.72, 0, 0, TAU);
    ctx.fill();
  }

  ctx.restore();
}
