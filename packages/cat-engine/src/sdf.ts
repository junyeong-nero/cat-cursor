import type {
  CatPoseData,
  SolvedEar,
  SolvedLeg,
  SolvedSkeleton,
  SpeciesId,
  SpeciesRig,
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
  rotateAroundAxis,
  smoothstep,
  sub3,
} from './math.js';
import { CAT_DIMENSIONS } from './skeleton.js';
import { DEFAULT_CAT_RIG, getSpeciesRig } from './rigs.js';

export const PART_TORSO = 1 << 0;
export const PART_HEAD = 1 << 1;
export const PART_EAR = 1 << 2;
export const PART_LEG_FL = 1 << 3;
export const PART_LEG_FR = 1 << 4;
export const PART_LEG_BL = 1 << 5;
export const PART_LEG_BR = 1 << 6;
export const PART_TAIL = 1 << 7;
export const PART_BEAK = 1 << 8;
export const PART_WING = 1 << 9;
export const PART_SKIRT = 1 << 10;

const GROUP_TORSO = 0;
const GROUP_LIMBS = 1;
const GROUP_HEAD = 2;
const GROUP_EARS = 3;
const GROUP_TAIL = 4;
const GROUP_WINGS = 5;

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

export interface HullPair {
  a: number;
  b: number;
  group: number;
}

export interface CatSdfScene {
  ellipsoids: ProjectedEllipsoid[];
  pairs: readonly HullPair[];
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

// Reusable scratch buffers to keep 60fps rendering allocation-free in hot loops
let gridCapacity = 0;
let gridTorso = new Float32Array(0);
let gridLimbs = new Float32Array(0);
let gridHead = new Float32Array(0);
let gridEars = new Float32Array(0);
let gridTail = new Float32Array(0);
let gridWings = new Float32Array(0);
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
  gridWings = new Float32Array(nextCap);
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
  speciesOrRig: SpeciesId | SpeciesRig,
  hiRes = true
): SpeciesTailChain {
  const rig: SpeciesRig =
    typeof speciesOrRig === 'string'
      ? getSpeciesRig(speciesOrRig)
      : speciesOrRig;
  const { transform, tailRadius } = skeleton.internal;
  const tailPts = skeleton.tail;
  const nTail = tailPts.length;
  const points: Vec3[] = [];
  const radii: number[] = [];

  if (rig.tailStyle === 'none') {
    return { points, radii };
  }

  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });

  if (rig.tailStyle === 'pom') {
    // Prominent external pure-white pom-pom cotton tail placed cleanly OUTSIDE the rump SDF
    const inner: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * 14.2 + bodyUp.x * 2.2,
      y: skeleton.pelvis.y - bodyFwd.y * 14.2 + bodyUp.y * 2.2,
      z: skeleton.pelvis.z - bodyFwd.z * 14.2 + bodyUp.z * 2.2,
    };
    const pom: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * 19.2 + bodyUp.x * 2.6,
      y: skeleton.pelvis.y - bodyFwd.y * 19.2 + bodyUp.y * 2.6,
      z: skeleton.pelvis.z - bodyFwd.z * 19.2 + bodyUp.z * 2.6,
    };
    points.push(inner, pom);
    radii.push(6.4, 10.2);
    return { points, radii };
  }

  if (rig.tailStyle === 'stub') {
    // Small round panda stub tail placed OUTSIDE the huge chubby rump sphere so it is clearly visible
    const base: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * 17.5 + bodyUp.x * 2.6,
      y: skeleton.pelvis.y - bodyFwd.y * 17.5 + bodyUp.y * 2.6,
      z: skeleton.pelvis.z - bodyFwd.z * 17.5 + bodyUp.z * 2.6,
    };
    const tip: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * 22.0 + bodyUp.x * 3.0,
      y: skeleton.pelvis.y - bodyFwd.y * 22.0 + bodyUp.y * 3.0,
      z: skeleton.pelvis.z - bodyFwd.z * 22.0 + bodyUp.z * 3.0,
    };
    points.push(base, tip);
    radii.push(6.2, 7.4);
    return { points, radii };
  }

  if (rig.tailStyle === 'duck') {
    // Upturned rubber-ducky tail feather protruding cleanly from the egg rump
    const duckRadii = [7.2, 5.6, 3.8, 2.0];
    for (let i = 0; i < duckRadii.length; i++) {
      const u = i / (duckRadii.length - 1);
      const backDist = 11.5 + u * 13.5;
      const liftDist = 2.0 + u * 3.4 + u * u * 9.2;
      points.push({
        x: skeleton.pelvis.x - bodyFwd.x * backDist + bodyUp.x * liftDist,
        y: skeleton.pelvis.y - bodyFwd.y * backDist + bodyUp.y * liftDist,
        z: skeleton.pelvis.z - bodyFwd.z * backDist + bodyUp.z * liftDist,
      });
      radii.push(duckRadii[i]);
    }
    return { points, radii };
  }

  if (rig.tailStyle === 'curl') {
    // Big plush Shiba curled cinnamon-roll tail perched HIGH above the rump!
    const base = tailPts[0];
    const midDelta = sub3(tailPts[Math.min(6, nTail - 1)], base);
    const wagLateral = clamp(dot3(midDelta, bodyRight) * 0.22, -4.5, 4.5);

    const center: Vec3 = {
      x:
        skeleton.pelvis.x +
        bodyUp.x * 19.5 -
        bodyFwd.x * 8.2 +
        bodyRight.x * (wagLateral * 0.35),
      y:
        skeleton.pelvis.y +
        bodyUp.y * 19.5 -
        bodyFwd.y * 8.2 +
        bodyRight.y * (wagLateral * 0.35),
      z:
        skeleton.pelvis.z +
        bodyUp.z * 19.5 -
        bodyFwd.z * 8.2 +
        bodyRight.z * (wagLateral * 0.35),
    };
    const steps = hiRes ? 12 : 9;
    const startAngle = -Math.PI * 0.58;
    const endAngle = Math.PI * 1.24;
    const ringR = 10.4;

    for (let i = 0; i < steps; i++) {
      const u = i / (steps - 1);
      const a = lerp(startAngle, endAngle, u);
      const rCur = ringR * (1 - u * 0.24);
      const fwdOff = -Math.cos(a) * rCur;
      const upOff = Math.sin(a) * rCur;
      const sideOff = Math.sin(u * Math.PI) * (2.4 + wagLateral * 0.55);

      points.push({
        x: center.x + bodyFwd.x * fwdOff + bodyUp.x * upOff + bodyRight.x * sideOff,
        y: center.y + bodyFwd.y * fwdOff + bodyUp.y * upOff + bodyRight.y * sideOff,
        z: center.z + bodyFwd.z * fwdOff + bodyUp.z * upOff + bodyRight.z * sideOff,
      });
      radii.push(lerp(7.2, 5.0, u * 0.85));
    }
    return { points, radii };
  }

  // Full tail for 'cat', 'wisp' (ghost), and 'fluffy' (redPanda)
  const isFluffy = rig.tailStyle === 'fluffy';
  const skelRigScale = skeleton.internal.rig.tailThicknessScale || 1;
  const targetScale = rig.tailThicknessScale || 1;
  // Normalize in case buildCatSdf was called with a different species than solveSkeleton
  const thicknessAdjust = targetScale / skelRigScale;

  const radiusFor = (idx: number): number => {
    const baseR = tailRadius(idx) * thicknessAdjust;
    if (!isFluffy) return baseR;
    const u = clamp(idx / Math.max(1, nTail - 1), 0, 1);
    const bushBoost = 1.0 + Math.sin(u * Math.PI) * 0.16;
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
  const hs = skeleton.internal.rig.headScale;
  const rawAxis = sub3(ear.tip, ear.base);
  const rawLen = Math.max(1, len3(rawAxis));

  // Damp extreme ear pitch/splay so bunny ears stay lush & never scissor-kink in Side Run
  const pitchComp = clamp(dot3(rawAxis, hz) / rawLen, -0.32, 0.24);
  const splayComp = clamp(dot3(rawAxis, hx) / rawLen, -0.45, 0.45);
  const upComp = Math.max(0.75, dot3(rawAxis, hy) / rawLen);
  const cleanDir = norm3({
    x: hx.x * (splayComp * 0.65 + side * 0.14) + hy.x * upComp + hz.x * (pitchComp * 0.65),
    y: hx.y * (splayComp * 0.65 + side * 0.14) + hy.y * upComp + hz.y * (pitchComp * 0.65),
    z: hx.z * (splayComp * 0.65 + side * 0.14) + hy.z * upComp + hz.z * (pitchComp * 0.65),
  });

  const earSpan = 26.5 * 1.72 * hs;
  const tList = [0.0, 0.22, 0.46, 0.68, 0.86, 1.0];
  const pts: Vec3[] = [];

  for (let i = 0; i < tList.length; i++) {
    const t = tList[i];
    const along = t * earSpan;
    const splay = side * (t * 5.8 + t * t * 2.4) * hs;
    const flopFwd = t > 0.58 ? Math.pow((t - 0.58) / 0.42, 1.65) * 4.8 * hs : 0;
    const flopDrop = t > 0.7 ? Math.pow((t - 0.7) / 0.3, 1.75) * 3.4 * hs : 0;

    pts.push({
      x: ear.base.x + cleanDir.x * along + hx.x * splay + hz.x * flopFwd - hy.x * flopDrop,
      y: ear.base.y + cleanDir.y * along + hx.y * splay + hz.y * flopFwd - hy.y * flopDrop,
      z: ear.base.z + cleanDir.z * along + hx.z * splay + hz.z * flopFwd - hy.z * flopDrop,
    });
  }
  return pts;
}

export function getDuckWingTransforms(skeleton: SolvedSkeleton): Array<{
  side: -1 | 1;
  center: Vec3;
  tipCenter: Vec3;
  right: Vec3;
  up: Vec3;
  fwd: Vec3;
  flap: number;
}> {
  const { transform, spineMid, wingFlapL, wingFlapR } = skeleton.internal;
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
  const midTorso = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);

  return ([-1, 1] as const).map((side) => {
    const flap = side < 0 ? wingFlapL : wingFlapR;
    // Rotate wing outward/upward around bodyFwd axis during run/swat
    const flapAngle = side * (0.22 + flap * 0.62);
    const wRight = norm3(rotateAroundAxis(bodyRight, bodyFwd, flapAngle));
    const wUp = norm3(rotateAroundAxis(bodyUp, bodyFwd, flapAngle));

    const sideOut = 16.4 + Math.max(0, flap) * 2.0;
    const liftUp = 0.2 + Math.max(0, flap) * 3.2;
    const center: Vec3 = {
      x: midTorso.x + bodyRight.x * (side * sideOut) + bodyUp.x * liftUp - bodyFwd.x * 1.8,
      y: midTorso.y + bodyRight.y * (side * sideOut) + bodyUp.y * liftUp - bodyFwd.y * 1.8,
      z: midTorso.z + bodyRight.z * (side * sideOut) + bodyUp.z * liftUp - bodyFwd.z * 1.8,
    };
    const tipCenter: Vec3 = {
      x: center.x + wRight.x * (side * 4.2) - bodyFwd.x * 7.8 + wUp.x * 1.2,
      y: center.y + wRight.y * (side * 4.2) - bodyFwd.y * 7.8 + wUp.y * 1.2,
      z: center.z + wRight.z * (side * 4.2) - bodyFwd.z * 7.8 + wUp.z * 1.2,
    };

    return {
      side,
      center,
      tipCenter,
      right: wRight,
      up: wUp,
      fwd: bodyFwd,
      flap,
    };
  });
}

function buildGeometry(
  skeleton: SolvedSkeleton,
  hiRes: boolean,
  rig: SpeciesRig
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
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });

  // 1. Torso: Species-tailored volume from rig.spineRadii
  const spineT = [-0.1, 0.12, 0.34, 0.56, 0.78, 1.0];
  const spineR = rig.spineRadii;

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

  // Soft round belly pouch beneath mid-torso
  const bellyBase = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.44);
  const bellyMinY = rig.bodyHeightOffset < -3 ? 8.8 : 11.8;
  const bellyCenter: Vec3 = {
    x: bellyBase.x + bodyUp.x * rig.bellyOffsetY,
    y: Math.max(bellyMinY, bellyBase.y + bodyUp.y * rig.bellyOffsetY),
    z: bellyBase.z + bodyUp.z * rig.bellyOffsetY,
  };
  const bellyIdx = pushEllipsoid(
    bellyCenter,
    bodyRight,
    bodyUp,
    bodyFwd,
    rig.bellyDims[0],
    rig.bellyDims[1],
    rig.bellyDims[2],
    PART_TORSO,
    GROUP_TORSO
  );
  pairs.push({ a: bellyIdx, b: bellyIdx, group: GROUP_TORSO });

  // Corgi bilateral plump peach/heart rump lobes
  if (rig.rumpLobes) {
    const { sideX, upY, backZ, dims } = rig.rumpLobes;
    for (const side of [-1, 1] as const) {
      const lobeCenter: Vec3 = {
        x:
          skeleton.pelvis.x +
          bodyRight.x * (side * sideX) +
          bodyUp.x * upY +
          bodyFwd.x * backZ,
        y:
          skeleton.pelvis.y +
          bodyRight.y * (side * sideX) +
          bodyUp.y * upY +
          bodyFwd.y * backZ,
        z:
          skeleton.pelvis.z +
          bodyRight.z * (side * sideX) +
          bodyUp.z * upY +
          bodyFwd.z * backZ,
      };
      const lobeIdx = pushEllipsoid(
        lobeCenter,
        bodyRight,
        bodyUp,
        bodyFwd,
        dims[0],
        dims[1],
        dims[2],
        PART_TORSO,
        GROUP_TORSO
      );
      pairs.push({ a: lobeIdx, b: lobeIdx, group: GROUP_TORSO });
    }
  }

  // Duck distinct flapping side wings (PART_WING in GROUP_WINGS with tight smooth-min!)
  if (rig.id === 'duck') {
    const wings = getDuckWingTransforms(skeleton);
    for (let i = 0; i < wings.length; i++) {
      const w = wings[i];
      const wMain = pushEllipsoid(
        w.center,
        w.right,
        w.up,
        w.fwd,
        5.8,
        9.2,
        13.2,
        PART_WING,
        GROUP_WINGS
      );
      const wTip = pushEllipsoid(
        w.tipCenter,
        w.right,
        w.up,
        w.fwd,
        3.6,
        5.8,
        7.4,
        PART_WING,
        GROUP_WINGS
      );
      pairs.push({ a: wMain, b: wTip, group: GROUP_WINGS });
    }
  }

  // Neck chain connecting chest to head
  const neckT = [0.28, 0.56, 0.82];
  for (let i = 0; i < neckT.length; i++) {
    const pos = quadBezier3(skeleton.chest, neckControl, skeleton.head, neckT[i]);
    const idx = pushSphere(pos, rig.neckRadii[i], PART_TORSO, GROUP_TORSO);
    pairs.push({ a: prevIdx, b: idx, group: GROUP_TORSO });
    prevIdx = idx;
  }

  // 2. Limbs by rig.limbMode
  const addLeg = (leg: SolvedLeg, partMask: number, radiusScale = 1): void => {
    const thick = (leg.front ? rig.frontLegThickness : rig.backLegThickness) * radiusScale;
    const footDims = leg.front ? rig.frontFootDims : rig.backFootDims;

    const hipR = (leg.front ? 7.6 : 8.8) * thick;
    const midUpR = (leg.front ? 6.4 : 7.2) * thick;
    const kneeR = (leg.front ? 5.5 : 6.0) * thick;
    const midLowR = (leg.front ? 5.0 : 5.3) * thick;
    const pawR = 4.6 * thick;

    const i0 = pushSphere(leg.hip, hipR, partMask, GROUP_LIMBS);
    const i1 = pushSphere(lerp3(leg.hip, leg.knee, 0.5), midUpR, partMask, GROUP_LIMBS);
    const i2 = pushSphere(leg.knee, kneeR, partMask, GROUP_LIMBS);
    const i3 = pushSphere(lerp3(leg.knee, leg.paw, 0.5), midLowR, partMask, GROUP_LIMBS);
    const i4 = pushSphere(leg.paw, pawR, partMask, GROUP_LIMBS);

    // Foot ellipsoid elongated along foot direction
    const fFwd = norm3(leg.dir);
    let fSide = cross3(bodyUp, fFwd);
    if (len3(fSide) < 1e-4) fSide = bodyRight;
    else fSide = norm3(fSide);
    const fUp = norm3(cross3(fFwd, fSide));

    const footCenter = lerp3(leg.foot, leg.toe, 0.32);
    const i5 = pushEllipsoid(
      footCenter,
      fSide,
      fUp,
      fFwd,
      footDims[0] * radiusScale,
      footDims[1] * radiusScale,
      footDims[2] * radiusScale,
      partMask,
      GROUP_LIMBS
    );
    const i6 = pushSphere(leg.toe, footDims[3] * radiusScale, partMask, GROUP_LIMBS);

    pairs.push(
      { a: i0, b: i1, group: GROUP_LIMBS },
      { a: i1, b: i2, group: GROUP_LIMBS },
      { a: i2, b: i3, group: GROUP_LIMBS },
      { a: i3, b: i4, group: GROUP_LIMBS },
      { a: i4, b: i5, group: GROUP_LIMBS },
      { a: i5, b: i6, group: GROUP_LIMBS }
    );
  };

  if (rig.limbMode === 'biped') {
    // Duck: TRUE 2-LEGGED BIPED — ZERO front legs! Only webbed hind feet directly under COM
    addLeg(skeleton.legBL, PART_LEG_BL);
    addLeg(skeleton.legBR, PART_LEG_BR);
  } else if (rig.limbMode === 'ghost') {
    // Ghost Cat: ZERO walking hind legs! Emit a 3D ring of 6 undulating scalloped ghost-skirt hem lobes
    const skirtCenter = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);
    const phase = skeleton.internal.hoverLift * 0.42 + skeleton.tail[0].x * 0.04;
    const streamBack = clamp(
      len3(sub3(skeleton.legBL.paw, skeleton.legBR.paw)) * 0.25,
      0,
      5.5
    );
    const lobeCount = 6;
    const lobeIndices: number[] = [];

    for (let k = 0; k < lobeCount; k++) {
      const a = (k * TAU) / lobeCount + 0.32;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const rx = 14.5;
      const rz = 17.5;
      const waveY = Math.sin(phase * 2.4 + a * 3) * 2.2;
      const dropY = -12.8 + waveY;

      const lobeTop: Vec3 = {
        x:
          skirtCenter.x +
          bodyRight.x * (ca * rx * 0.92) +
          bodyFwd.x * (sa * rz * 0.92) +
          bodyUp.x * -5.2,
        y:
          skirtCenter.y +
          bodyRight.y * (ca * rx * 0.92) +
          bodyFwd.y * (sa * rz * 0.92) +
          bodyUp.y * -5.2,
        z:
          skirtCenter.z +
          bodyRight.z * (ca * rx * 0.92) +
          bodyFwd.z * (sa * rz * 0.92) +
          bodyUp.z * -5.2,
      };
      const lobeTip: Vec3 = {
        x:
          skirtCenter.x +
          bodyRight.x * (ca * rx) +
          bodyFwd.x * (sa * rz - streamBack) +
          bodyUp.x * dropY,
        y: Math.max(
          3.2,
          skirtCenter.y +
            bodyRight.y * (ca * rx) +
            bodyFwd.y * (sa * rz - streamBack) +
            bodyUp.y * dropY
        ),
        z:
          skirtCenter.z +
          bodyRight.z * (ca * rx) +
          bodyFwd.z * (sa * rz - streamBack) +
          bodyUp.z * dropY,
      };

      const tIdx = pushSphere(lobeTop, 7.6, PART_SKIRT, GROUP_LIMBS);
      const bIdx = pushEllipsoid(
        lobeTip,
        bodyRight,
        bodyUp,
        bodyFwd,
        5.8,
        7.2,
        5.8,
        PART_SKIRT,
        GROUP_LIMBS
      );
      pairs.push({ a: tIdx, b: bIdx, group: GROUP_LIMBS });
      lobeIndices.push(tIdx);
    }
    // Bridge upper skirt ring softly into a continuous ghost hem
    for (let k = 0; k < lobeIndices.length; k++) {
      pairs.push({
        a: lobeIndices[k],
        b: lobeIndices[(k + 1) % lobeIndices.length],
        group: GROUP_LIMBS,
      });
    }

    // Emit tiny wispy front mittens ONLY when actively reaching (swat / stretch) with smooth scale ramp
    for (const [leg, mask] of [
      [skeleton.legFL, PART_LEG_FL] as const,
      [skeleton.legFR, PART_LEG_FR] as const,
    ]) {
      const toPaw = sub3(leg.paw, skeleton.chest);
      const fwdReach = dot3(toPaw, bodyFwd);
      const upReach = dot3(toPaw, bodyUp);
      const reachW = Math.max(
        smoothstep(14.0, 17.8, fwdReach),
        smoothstep(1.0, 4.5, upReach)
      );
      if (reachW > 0.02) {
        addLeg(leg, mask, 0.35 + 0.65 * reachW);
      }
    }
  } else {
    // Quadruped & Hopper (bunny)
    addLeg(skeleton.legFL, PART_LEG_FL);
    addLeg(skeleton.legFR, PART_LEG_FR);
    addLeg(skeleton.legBL, PART_LEG_BL);
    addLeg(skeleton.legBR, PART_LEG_BR);

    // Extra chunky rabbit hind haunch bolster spheres for pear-shaped bunny silhouette
    if (rig.limbMode === 'hopper') {
      for (const [leg, mask] of [
        [skeleton.legBL, PART_LEG_BL] as const,
        [skeleton.legBR, PART_LEG_BR] as const,
      ]) {
        const haunchPos: Vec3 = {
          x: leg.hip.x + bodyRight.x * (leg.side * 2.8) - bodyFwd.x * 2.5 + bodyUp.x * 1.5,
          y: leg.hip.y + bodyRight.y * (leg.side * 2.8) - bodyFwd.y * 2.5 + bodyUp.y * 1.5,
          z: leg.hip.z + bodyRight.z * (leg.side * 2.8) - bodyFwd.z * 2.5 + bodyUp.z * 1.5,
        };
        const hIdx = pushEllipsoid(
          haunchPos,
          bodyRight,
          bodyUp,
          bodyFwd,
          9.4,
          10.8,
          11.2,
          mask,
          GROUP_LIMBS
        );
        pairs.push({ a: hIdx, b: hIdx, group: GROUP_LIMBS });
      }
    }
  }

  // 3. Species-Aware Tail
  const tailChain = getSpeciesTailChain(skeleton, rig, hiRes);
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

  // 4. Skull + Cheeks + Species Snout / Beak
  const hs = rig.headScale;
  const [skX, skY, skZ] = CAT_DIMENSIONS.skull;
  const { x: hx, y: hy, z: hz } = skeleton.headAxes;
  const skullRx = skX * rig.skullScale[0] * hs;
  const skullRy = skY * rig.skullScale[1] * hs;
  const skullRz = skZ * rig.skullScale[2] * hs;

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

  // Cheek puff geometry from rig
  const ck = rig.cheek;
  const cheekL = pushEllipsoid(
    headPoint(-ck.x, ck.y, ck.z),
    hx,
    hy,
    hz,
    ck.rx * hs,
    ck.ry * hs,
    ck.rz * hs,
    PART_HEAD,
    GROUP_HEAD
  );
  const cheekR = pushEllipsoid(
    headPoint(ck.x, ck.y, ck.z),
    hx,
    hy,
    hz,
    ck.rx * hs,
    ck.ry * hs,
    ck.rz * hs,
    PART_HEAD,
    GROUP_HEAD
  );
  pairs.push(
    { a: cheekL, b: cheekL, group: GROUP_HEAD },
    { a: cheekR, b: cheekR, group: GROUP_HEAD }
  );

  // Species-specific protruding snouts & beak
  if (rig.snoutStyle === 'capybara') {
    // Long flat-topped rectangular blocky snout (3 aligned ellipsoids for straight flat bridge & blunt squared nose!)
    const bridgeIdx = pushEllipsoid(
      headPoint(0, 4.2, 16.5),
      hx,
      hy,
      hz,
      13.8 * hs,
      8.2 * hs,
      12.2 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    const midBlockIdx = pushEllipsoid(
      headPoint(0, -1.0, 24.5),
      hx,
      hy,
      hz,
      14.0 * hs,
      10.4 * hs,
      13.0 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    const noseFrontIdx = pushEllipsoid(
      headPoint(0, -1.8, 30.5),
      hx,
      hy,
      hz,
      12.8 * hs,
      10.2 * hs,
      8.5 * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    pairs.push(
      { a: bridgeIdx, b: midBlockIdx, group: GROUP_HEAD },
      { a: midBlockIdx, b: noseFrontIdx, group: GROUP_HEAD }
    );
  } else if (rig.snoutStyle === 'duckBeak') {
    // Broad flat orange duck bill tagged PART_BEAK (NOT PART_HEAD!) so skull cleanly occludes it in Back 3/4!
    // Self-paired so no straight diagonal forehead-to-beak convex-hull web forms!
    const beakIdx = pushEllipsoid(
      headPoint(0, -4.4, 24.8),
      hx,
      hy,
      hz,
      12.4 * hs,
      4.4 * hs,
      11.2 * hs,
      PART_BEAK,
      GROUP_HEAD
    );
    pairs.push({ a: beakIdx, b: beakIdx, group: GROUP_HEAD });
  } else if (rig.snoutStyle === 'canine') {
    const isRedPanda = rig.id === 'redPanda';
    const muzzleIdx = pushEllipsoid(
      headPoint(0, -4.8, isRedPanda ? 18.0 : 19.4),
      hx,
      hy,
      hz,
      (isRedPanda ? 9.0 : 9.8) * hs,
      (isRedPanda ? 6.5 : 6.9) * hs,
      (isRedPanda ? 8.4 : 9.2) * hs,
      PART_HEAD,
      GROUP_HEAD
    );
    pairs.push({ a: muzzleIdx, b: muzzleIdx, group: GROUP_HEAD });
  }

  // 5. Species-Specific Ears by rig.earStyle
  const addPointedEar = (
    ear: SolvedEar,
    side: -1 | 1,
    lenScale: number,
    outwardShift: number,
    rSide: readonly number[],
    rUp: readonly number[],
    rFront: readonly number[]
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

  if (rig.earStyle === 'none') {
    // Ducks have NO ears
  } else if (rig.earStyle === 'sideRound') {
    // Tiny low-set semicircular capybara side ears
    for (const side of [-1, 1] as const) {
      const earIdx = pushEllipsoid(
        headPoint(side * 20.0, 12.2, -6.5),
        hx,
        hy,
        hz,
        5.4 * hs,
        5.2 * hs,
        4.2 * hs,
        PART_EAR,
        GROUP_EARS
      );
      pairs.push({ a: earIdx, b: earIdx, group: GROUP_EARS });
    }
  } else if (rig.earStyle === 'bear') {
    // Big round Mickey-ear Panda bear ears
    for (const side of [-1, 1] as const) {
      const earIdx = pushSphere(
        headPoint(side * 21.0, 22.8, -3.2),
        10.8 * hs,
        PART_EAR,
        GROUP_EARS
      );
      pairs.push({ a: earIdx, b: earIdx, group: GROUP_EARS });
    }
  } else if (rig.earStyle === 'bunny') {
    // Plump velvety round-tipped tall bunny ears in ALL angles (generous rFront!)
    const rSide = [6.8, 7.6, 8.0, 7.6, 6.6, 5.0];
    const rUp = [3.8, 3.8, 3.8, 3.6, 3.4, 3.2];
    const rFront = [5.4, 5.0, 4.7, 4.4, 4.1, 3.8];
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
        const eUp =
          segLen > 1e-4 ? { x: seg.x / segLen, y: seg.y / segLen, z: seg.z / segLen } : hy;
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
  } else {
    // 'pointed' or 'roundedCat' ears driven directly from rig ear parameters
    const rSide = rig.earRSide ?? DEFAULT_CAT_RIG.earRSide!;
    const rUp = rig.earRUp ?? DEFAULT_CAT_RIG.earRUp!;
    const rFront = rig.earRFront ?? DEFAULT_CAT_RIG.earRFront!;
    addPointedEar(
      skeleton.earL,
      -1,
      rig.earLenScale,
      rig.earOutwardShift,
      rSide,
      rUp,
      rFront
    );
    addPointedEar(
      skeleton.earR,
      1,
      rig.earLenScale,
      rig.earOutwardShift,
      rSide,
      rUp,
      rFront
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
    const pMaxY = Math.max(ea.sy + ea.boundY, eb.sy + ea.boundY) + pad;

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
  rows: number,
  preserveSharpTips: boolean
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
      const blurred =
        (gridTemp[idx - cols] + gridTemp[idx] * 2 + gridTemp[idx + cols]) * 0.25;

      let weight = 0.56;
      if (preserveSharpTips) {
        const dEar = earGrid[idx];
        const dHead = headGrid[idx];
        if (dEar < 4.0 && dHead > 2.5) {
          const tipProtect =
            smoothstep(2.5, 7.0, dHead) * (1 - smoothstep(0.0, 4.0, dEar));
          weight = lerp(0.56, 0.06, tipProtect);
        }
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

  const candidates: Array<{ loop: Vec2[]; area2: number }> = [];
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

    // Signed shoelace area (screen Y-down: solid outer loops have area2 > 0, enclosed holes have area2 < 0)
    let area2 = 0;
    for (let k = 0; k < n; k++) {
      const p0 = smoothed[k];
      const p1 = smoothed[(k + 1) % n];
      area2 += p0.x * p1.y - p1.x * p0.y;
    }

    // Discard tiny interior pinholes (area < 64 px^2) so crossing limbs/tails never punch 1-frame cutouts
    if (area2 < 0 && -area2 < 128) continue;

    candidates.push({ loop: smoothed, area2 });
  }

  // Keep the largest outer loop always; discard tiny detached specks (area2 < 48) when other loops exist
  let maxOuterIdx = -1;
  let maxOuterArea2 = -1;
  for (let c = 0; c < candidates.length; c++) {
    if (candidates[c].area2 > maxOuterArea2) {
      maxOuterArea2 = candidates[c].area2;
      maxOuterIdx = c;
    }
  }

  const loops: Vec2[][] = [];
  for (let c = 0; c < candidates.length; c++) {
    const cand = candidates[c];
    if (cand.area2 > 0 && cand.area2 < 48 && c !== maxOuterIdx) continue;
    loops.push(cand.loop);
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
    rig?: SpeciesRig;
  }
): CatSdfScene {
  const hiRes = options?.hiRes ?? true;
  const includeOutline = options?.includeOutline ?? true;
  const rig: SpeciesRig =
    options?.rig ??
    (options?.species !== undefined || options?.extraCheeks !== undefined
      ? getSpeciesRig(options?.species, options?.extraCheeks)
      : skeleton.internal.rig ?? DEFAULT_CAT_RIG);

  const { ellipsoids, pairs, skullEllipsoid } = buildGeometry(skeleton, hiRes, rig);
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
  gridWings.fill(INF, 0, total);

  const grids = [gridTorso, gridLimbs, gridHead, gridEars, gridTail, gridWings];
  evaluateGroupPairs(ellipsoids, pairs, grids, cols, rows, gridMinX, gridMinY, step);

  // Combine groups with tailored smooth-min radii
  const limbBlend = rig.limbMode === 'ghost' ? 3.2 : 5.2;
  const tailBlend = rig.tailStyle === 'pom' || rig.tailStyle === 'stub' ? 2.2 : 3.0;
  const earBlend = rig.earStyle === 'roundedCat' ? 3.2 : 2.5;
  for (let i = 0; i < total; i++) {
    const dTorso = smin(gridTorso[i], gridWings[i], 2.8);
    const dLimbs = gridLimbs[i];
    const dHead = gridHead[i];
    const dEars = gridEars[i];
    const dTail = gridTail[i];

    const dHeadEar = smin(dHead, dEars, earBlend);
    const dBody = smin(dTorso, dLimbs, limbBlend);
    const dBodyHead = smin(dBody, dHeadEar, 4.0);
    gridCombined[i] = smin(dBodyHead, dTail, tailBlend);
  }

  binomialSmoothGrid(
    gridCombined,
    gridEars,
    gridHead,
    gridSmooth,
    cols,
    rows,
    rig.earStyle === 'pointed'
  );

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
    pairs,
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

  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const hoverLift = skeleton.internal.hoverLift ?? 0;
  const isGhost = rig.limbMode === 'ghost';

  // Project pelvis, chest, and head straight down onto ground plane y = 0
  const pPelvis = projectPoint({ x: skeleton.pelvis.x, y: 0, z: skeleton.pelvis.z });
  const pChest = projectPoint({ x: skeleton.chest.x, y: 0, z: skeleton.chest.z });
  const pHead = projectPoint({ x: skeleton.head.x, y: 0, z: skeleton.head.z });

  const bodyX = (pPelvis.x + pChest.x) * 0.5;
  const bodyY = (pPelvis.y + pChest.y) * 0.5;

  const avgHeight =
    Math.max(0, (skeleton.pelvis.y + skeleton.chest.y) * 0.5 - 16) + hoverLift * 1.4;
  const heightFade = (1 / (1 + avgHeight * 0.022)) * (isGhost ? 0.72 : 1.0);
  const heightSpread = 1 + avgHeight * 0.008;

  const dx = pChest.x - pPelvis.x;
  const dy = pChest.y - pPelvis.y;
  const span = Math.hypot(dx, dy);
  const angle = span > 1 ? Math.atan2(dy, dx) : 0;

  const rxBase = (18 + span * 0.55) * scale * heightSpread;
  const ryBase = (10.5 + span * 0.14) * scale * heightSpread;

  ctx.save();

  // Layer 1: Smooth multi-pass feathered body shadow
  const layers = 6;
  ctx.save();
  ctx.translate(bodyX, bodyY + 1.2);
  ctx.rotate(angle);
  for (let i = 0; i < layers; i++) {
    const f = i / (layers - 1);
    const spread = lerp(1.24, 0.72, f);
    const layerAlpha = (0.036 * alpha * heightFade).toFixed(4);
    ctx.fillStyle = `rgba(12, 12, 18, ${layerAlpha})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rxBase * spread, ryBase * spread, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  // Layer 2: Soft feathered head shadow
  const headH = Math.max(0, skeleton.head.y - 16) + hoverLift * 1.4;
  const headFade = (1 / (1 + headH * 0.025)) * (isGhost ? 0.7 : 1.0);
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

  // Layer 3: Crisp contact shadows directly beneath low/grounded paws (respects rig.limbMode!)
  if (!isGhost) {
    const legs =
      rig.limbMode === 'biped'
        ? [skeleton.legBL, skeleton.legBR]
        : [skeleton.legFL, skeleton.legFR, skeleton.legBL, skeleton.legBR];

    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pawH = Math.max(0, leg.paw.y - 3.5);
      const contact = clamp(1 - pawH / 16, 0, 1);
      if (contact <= 0.04) continue;
      const pPaw = projectPoint({ x: leg.foot.x, y: 0, z: leg.foot.z });
      const footRx = rig.limbMode === 'biped' ? 7.0 : 5.2;
      const footRy = rig.limbMode === 'biped' ? 3.4 : 2.6;
      ctx.fillStyle = `rgba(10, 10, 16, ${(0.14 * alpha * contact).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(
        pPaw.x,
        pPaw.y + 0.5,
        footRx * scale * (0.7 + 0.3 * contact),
        footRy * scale * (0.7 + 0.3 * contact),
        0,
        0,
        TAU
      );
      ctx.fill();
    }
  }

  // Layer 4: Subtle ground shadow beneath low tail segments (zero for tailless/ghost rigs!)
  if (!isGhost && rig.tailStyle !== 'none') {
    const tailChain = getSpeciesTailChain(skeleton, rig, false);
    const pts = tailChain.points;
    const rads = tailChain.radii;
    for (let i = 1; i < pts.length; i += 2) {
      const pt = pts[i];
      const h = Math.max(0, pt.y - 3);
      const contact = clamp(1 - h / 26, 0, 1);
      if (contact <= 0.08) continue;
      const pTail = projectPoint({ x: pt.x, y: 0, z: pt.z });
      const r = rads[i] * scale;
      ctx.fillStyle = `rgba(12, 12, 18, ${(0.1 * alpha * contact).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(pTail.x, pTail.y + 0.8, r * 1.45, r * 0.72, 0, 0, TAU);
      ctx.fill();
    }
  }

  ctx.restore();
}
