import { describe, expect, it } from 'vitest';
import {
  CAT_DIMENSIONS,
  COS_ELEV,
  DEG,
  ELEVATION_DEG,
  SIN_ELEV,
  TAU,
  clonePose,
  createRestPose,
  createRootTransform,
  len3,
  lerpPose,
  makePose,
  mergePose,
  projectPoint,
  solveSkeleton,
  solveTwoBoneIK,
  sub3,
  vec3,
  wrapAngle,
} from '../src/index.js';
import type { CatPoseData, SolvedSkeleton, Vec3 } from '../src/index.js';

function assertFiniteVec3(v: Vec3, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x should be finite`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y should be finite`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z should be finite`).toBe(true);
}

function assertSkeletonFinite(skel: SolvedSkeleton): void {
  assertFiniteVec3(skel.root, 'root');
  assertFiniteVec3(skel.pelvis, 'pelvis');
  assertFiniteVec3(skel.spine, 'spine');
  assertFiniteVec3(skel.chest, 'chest');
  assertFiniteVec3(skel.neck, 'neck');
  assertFiniteVec3(skel.head, 'head');
  assertFiniteVec3(skel.earL.base, 'earL.base');
  assertFiniteVec3(skel.earL.tip, 'earL.tip');
  assertFiniteVec3(skel.earR.base, 'earR.base');
  assertFiniteVec3(skel.earR.tip, 'earR.tip');
  assertFiniteVec3(skel.headAxes.x, 'headAxes.x');
  assertFiniteVec3(skel.headAxes.y, 'headAxes.y');
  assertFiniteVec3(skel.headAxes.z, 'headAxes.z');

  for (const legName of ['legFL', 'legFR', 'legBL', 'legBR'] as const) {
    const leg = skel[legName];
    assertFiniteVec3(leg.hip, `${legName}.hip`);
    assertFiniteVec3(leg.knee, `${legName}.knee`);
    assertFiniteVec3(leg.paw, `${legName}.paw`);
    assertFiniteVec3(leg.foot, `${legName}.foot`);
    assertFiniteVec3(leg.toe, `${legName}.toe`);
    assertFiniteVec3(leg.dir, `${legName}.dir`);
    assertFiniteVec3(leg.floor, `${legName}.floor`);
  }

  for (let i = 0; i < skel.tail.length; i++) {
    assertFiniteVec3(skel.tail[i], `tail[${i}]`);
  }
}

describe('math utilities', () => {
  describe('wrapAngle', () => {
    it('keeps angles inside [-PI, PI)', () => {
      expect(wrapAngle(0)).toBeCloseTo(0, 10);
      expect(wrapAngle(1.23)).toBeCloseTo(1.23, 10);
      expect(wrapAngle(-2.5)).toBeCloseTo(-2.5, 10);
    });

    it('wraps positive and negative multiples of TAU into [-PI, PI)', () => {
      expect(wrapAngle(TAU)).toBeCloseTo(0, 10);
      expect(wrapAngle(-TAU)).toBeCloseTo(0, 10);
      expect(wrapAngle(3 * TAU + 0.4)).toBeCloseTo(0.4, 10);
      expect(wrapAngle(-4 * TAU - 0.7)).toBeCloseTo(-0.7, 10);
      expect(wrapAngle(Math.PI + 0.25)).toBeCloseTo(-Math.PI + 0.25, 10);
      expect(wrapAngle(-Math.PI - 0.25)).toBeCloseTo(Math.PI - 0.25, 10);
    });

    it('handles exact ±PI boundaries consistently', () => {
      const posPi = wrapAngle(Math.PI);
      const negPi = wrapAngle(-Math.PI);
      expect(posPi).toBeGreaterThanOrEqual(-Math.PI);
      expect(posPi).toBeLessThan(Math.PI);
      expect(negPi).toBeGreaterThanOrEqual(-Math.PI);
      expect(negPi).toBeLessThan(Math.PI);
      expect(Math.abs(posPi)).toBeCloseTo(Math.PI, 10);
      expect(Math.abs(negPi)).toBeCloseTo(Math.PI, 10);
    });
  });

  describe('projectPoint at 22° elevation', () => {
    it('uses exact 22 degree elevation constants', () => {
      expect(ELEVATION_DEG).toBe(22);
      expect(SIN_ELEV).toBeCloseTo(Math.sin(22 * DEG), 12);
      expect(COS_ELEV).toBeCloseTo(Math.cos(22 * DEG), 12);
    });

    it('projects canonical basis vectors accurately', () => {
      const px = projectPoint(vec3(15, 0, 0));
      expect(px.x).toBeCloseTo(15, 10);
      expect(px.y).toBeCloseTo(0, 10);
      expect(px.depth).toBeCloseTo(0, 10);

      // +Y is upward in 3D, so screen y is negative (-cos 22°)
      const py = projectPoint(vec3(0, 10, 0));
      expect(py.x).toBeCloseTo(0, 10);
      expect(py.y).toBeCloseTo(-10 * Math.cos(22 * DEG), 10);
      expect(py.depth).toBeCloseTo(10 * Math.sin(22 * DEG), 10);

      // +Z is toward viewer/down-screen (+sin 22°)
      const pz = projectPoint(vec3(0, 0, 10));
      expect(pz.x).toBeCloseTo(0, 10);
      expect(pz.y).toBeCloseTo(10 * Math.sin(22 * DEG), 10);
      expect(pz.depth).toBeCloseTo(10 * Math.cos(22 * DEG), 10);
    });

    it('preserves Euclidean length in the YZ projection plane', () => {
      const p = vec3(-7.5, 24.3, 18.9);
      const proj = projectPoint(p);
      expect(proj.x).toBeCloseTo(p.x, 10);
      const origYZSq = p.y * p.y + p.z * p.z;
      const projYZSq = proj.y * proj.y + proj.depth * proj.depth;
      expect(projYZSq).toBeCloseTo(origYZSq, 10);
    });
  });
});

describe('pose utilities', () => {
  describe('clonePose immutability', () => {
    it('deep-clones every section so mutations never leak between poses', () => {
      const original = createRestPose();
      const copy = clonePose(original);

      expect(copy).not.toBe(original);
      expect(copy).toEqual(original);

      const sections = Object.keys(original) as Array<keyof CatPoseData>;
      for (const section of sections) {
        expect(copy[section]).not.toBe(original[section]);
      }

      copy.root.x = 999;
      copy.pelvis.y = -42;
      copy.chest.roll = 1.2;
      copy.head.yaw = 0.8;
      copy.earL.pitch = 0.5;
      copy.earR.splay = 0.6;
      copy.legFL.z = 55;
      copy.legFR.curl = 1.1;
      copy.legBL.y = 12;
      copy.legBR.x = -30;
      copy.tail.lift = -0.9;
      copy.eyes.open = 0;
      copy.mouth.open = 1;
      copy.spinner.alpha = 1;
      copy.shadow.scale = 0.5;
      copy.fx.hearts = 1;

      const fresh = createRestPose();
      expect(original).toEqual(fresh);
    });

    it('mergePose does not mutate the base pose', () => {
      const base = createRestPose();
      const merged = mergePose(base, {
        head: { yaw: 0.7 },
        fx: { zzz: 1 },
      });

      expect(base.head.yaw).toBe(0);
      expect(base.fx.zzz).toBe(0);
      expect(merged.head.yaw).toBe(0.7);
      expect(merged.fx.zzz).toBe(1);
    });
  });

  describe('lerpPose angle wrapping across ±π boundary', () => {
    it('takes the shortest angular arc across +π / -π for root angles, head.yaw, and tail.phase', () => {
      const a = makePose({
        root: { yaw: Math.PI - 0.1, pitch: -Math.PI + 0.15, roll: Math.PI - 0.2 },
        head: { yaw: -Math.PI + 0.05 },
        tail: { phase: Math.PI - 0.1 },
      });
      const b = makePose({
        root: { yaw: -Math.PI + 0.1, pitch: Math.PI - 0.15, roll: -Math.PI + 0.2 },
        head: { yaw: Math.PI - 0.05 },
        tail: { phase: -Math.PI + 0.1 },
      });

      const mid = lerpPose(a, b, 0.5);

      // Halfway across ±π should sit at ±π, never at 0
      expect(Math.abs(wrapAngle(mid.root.yaw - Math.PI))).toBeLessThan(1e-6);
      expect(Math.abs(wrapAngle(mid.root.pitch - Math.PI))).toBeLessThan(1e-6);
      expect(Math.abs(wrapAngle(mid.root.roll - Math.PI))).toBeLessThan(1e-6);
      expect(Math.abs(wrapAngle(mid.head.yaw - Math.PI))).toBeLessThan(1e-6);
      expect(Math.abs(wrapAngle(mid.tail.phase - Math.PI))).toBeLessThan(1e-6);

      // Quarter way should advance +0.05 rad past Math.PI - 0.1
      const quarter = lerpPose(a, b, 0.25);
      expect(wrapAngle(quarter.root.yaw)).toBeCloseTo(Math.PI - 0.05, 6);
      expect(wrapAngle(quarter.root.pitch)).toBeCloseTo(-Math.PI + 0.075, 6);
    });

    it('interpolates linear channels accurately at endpoints and midpoint', () => {
      const a = makePose({ root: { x: -10, y: 2 }, eyes: { open: 0 }, fx: { stars: 0 } });
      const b = makePose({ root: { x: 30, y: 12 }, eyes: { open: 1 }, fx: { stars: 0.8 } });

      const mid = lerpPose(a, b, 0.5);
      expect(mid.root.x).toBeCloseTo(10, 6);
      expect(mid.root.y).toBeCloseTo(7, 6);
      expect(mid.eyes.open).toBeCloseTo(0.5, 6);
      expect(mid.fx.stars).toBeCloseTo(0.4, 6);
    });
  });
});

describe('solveTwoBoneIK', () => {
  const upperLen = CAT_DIMENSIONS.upper; // 10.5
  const lowerLen = CAT_DIMENSIONS.fore;  // 10.5
  const maxReach = upperLen + lowerLen;  // 21.0

  it('reaches interior targets exactly while preserving both bone lengths', () => {
    const hip = vec3(0, 20, 10);
    const poleDir = vec3(0, 0, -1);
    const targets = [
      vec3(0, 6, 10),
      vec3(3, 8, 16),
      vec3(-4, 12, 18),
      vec3(0, 14, 10),
    ];

    for (const target of targets) {
      const dist = len3(sub3(target, hip));
      expect(dist).toBeLessThan(maxReach * 0.92);

      const { knee, paw } = solveTwoBoneIK(hip, target, upperLen, lowerLen, poleDir);

      expect(len3(sub3(paw, target))).toBeLessThan(1e-4);
      expect(len3(sub3(knee, hip))).toBeCloseTo(upperLen, 4);
      expect(len3(sub3(paw, knee))).toBeCloseTo(lowerLen, 4);

      // Knee should bend toward poleDir (-Z) relative to hip-target midpoint
      const midZ = (hip.z + paw.z) * 0.5;
      expect(knee.z).toBeLessThan(midZ);
    }
  });

  it('applies soft-stretch clamp for distant targets without exploding leg length', () => {
    const hip = vec3(0, 20, 0);
    const poleDir = vec3(0, 0, -1);
    const softCeiling = maxReach * (0.92 + 0.22); // 1.14 * maxReach

    const nearOut = solveTwoBoneIK(hip, vec3(0, 20 - 30, 0), upperLen, lowerLen, poleDir);
    const farOut = solveTwoBoneIK(hip, vec3(0, 20 - 500, 0), upperLen, lowerLen, poleDir);

    const nearReach = len3(sub3(nearOut.paw, hip));
    const farReach = len3(sub3(farOut.paw, hip));

    expect(nearReach).toBeGreaterThan(maxReach * 0.92);
    expect(farReach).toBeGreaterThan(nearReach);
    expect(farReach).toBeLessThanOrEqual(softCeiling + 1e-6);

    // Limb remains continuous and maintains bone length ratio
    const farUpper = len3(sub3(farOut.knee, hip));
    const farLower = len3(sub3(farOut.paw, farOut.knee));
    expect(farUpper / farLower).toBeCloseTo(upperLen / lowerLen, 3);
    expect(farUpper + farLower).toBeGreaterThanOrEqual(farReach - 1e-4);
  });

  it('handles zero-distance and collinear pole edge cases without NaN', () => {
    const hip = vec3(5, 10, 2);
    const zero = solveTwoBoneIK(hip, hip, upperLen, lowerLen, vec3(0, 0, -1));
    assertFiniteVec3(zero.knee, 'zero.knee');
    assertFiniteVec3(zero.paw, 'zero.paw');
    expect(len3(sub3(zero.knee, hip))).toBeCloseTo(upperLen, 4);

    // Pole parallel to hip->target direction
    const collinear = solveTwoBoneIK(hip, vec3(5, 0, 2), upperLen, lowerLen, vec3(0, -1, 0));
    assertFiniteVec3(collinear.knee, 'collinear.knee');
    assertFiniteVec3(collinear.paw, 'collinear.paw');
    expect(len3(sub3(collinear.knee, hip))).toBeCloseTo(upperLen, 4);
    expect(len3(sub3(collinear.paw, collinear.knee))).toBeCloseTo(lowerLen, 4);
  });
});

describe('solveSkeleton', () => {
  it('produces 12 + 1 = 13 tail points with finite coordinates', () => {
    const skel = solveSkeleton(createRestPose());
    expect(skel.tail).toHaveLength(CAT_DIMENSIONS.tailSegments + 1);
    expect(skel.tail).toHaveLength(13);
    assertSkeletonFinite(skel);
  });

  it('keeps tail points at or above floor + radius when tail ground collision is active', () => {
    const lowTailPose = makePose({
      pelvis: { y: 12 },
      tail: {
        lift: -1.35,
        curlUp: -0.9,
        side: 0.25,
        wave: 0.3,
        phase: 0.5,
        ground: 1,
      },
    });
    const skel = solveSkeleton(lowTailPose);
    const { tailRadius } = skel.internal;

    for (let i = 1; i < skel.tail.length; i++) {
      const minY = tailRadius(i) * 0.85;
      expect(skel.tail[i].y).toBeGreaterThanOrEqual(minY - 1e-5);
    }

    // Disabling ground collision allows the tail to dip below floor level
    const noGroundPose = makePose({
      pelvis: { y: 12 },
      tail: {
        lift: -1.35,
        curlUp: -0.9,
        side: 0.25,
        ground: 0,
      },
    });
    const noGroundSkel = solveSkeleton(noGroundPose);
    const lowestY = Math.min(...noGroundSkel.tail.map((p) => p.y));
    expect(lowestY).toBeLessThan(0);
  });

  it('applies ground lift clamping when root drops low or rolls around a pivot', () => {
    const lowRootPose = makePose({
      root: { y: -18, squash: 0.2 },
    });
    const lowTransform = createRootTransform(lowRootPose.root);
    expect(lowTransform.lift).toBeGreaterThanOrEqual(18 - 1e-6);

    const lowSkel = solveSkeleton(lowRootPose);
    expect(lowSkel.root.y).toBeGreaterThanOrEqual(-1e-6);
    expect(lowSkel.pelvis.y).toBeGreaterThan(0);
    expect(lowSkel.chest.y).toBeGreaterThan(0);
    expect(lowSkel.head.y).toBeGreaterThan(0);

    // Squashing around a raised pivot or rolling around a low pivot triggers ground lift
    const squashedPose = makePose({
      root: { y: 0, squash: 0.5, pivotY: 12 },
    });
    const squashedSkel = solveSkeleton(squashedPose);
    expect(squashedSkel.internal.transform.lift).toBeGreaterThan(0);
    expect(squashedSkel.root.y).toBeGreaterThanOrEqual(-1e-6);
    expect(squashedSkel.pelvis.y).toBeGreaterThan(0);
    expect(squashedSkel.chest.y).toBeGreaterThan(0);
    expect(squashedSkel.head.y).toBeGreaterThan(0);

    const rolledPose = makePose({
      root: { y: 0, roll: Math.PI, pivotY: 4 },
      pelvis: { y: 12 },
      chest: { y: 12 },
      head: { y: 14 },
    });
    const rolledSkel = solveSkeleton(rolledPose);
    expect(rolledSkel.internal.transform.lift).toBeGreaterThan(0);
    expect(rolledSkel.pelvis.y).toBeGreaterThanOrEqual(-1e-6);
    expect(rolledSkel.chest.y).toBeGreaterThanOrEqual(-1e-6);
    expect(rolledSkel.head.y).toBeGreaterThanOrEqual(-1e-6);
  });

  it('produces 100% finite coordinates across extreme rotations and squash values', () => {
    const extremeCases = [
      { yaw: 100 * Math.PI, pitch: -50 * Math.PI, roll: 75 * Math.PI, squash: -5, pivotY: 30 },
      { yaw: Math.PI * 0.5, pitch: Math.PI * 0.5, roll: Math.PI * 0.5, squash: 5, pivotY: -10 },
      { yaw: -Math.PI, pitch: Math.PI, roll: -Math.PI, squash: 0.99, pivotY: 26 },
      { yaw: 1e5, pitch: -1e5, roll: 1e5, squash: -0.99, pivotY: 0 },
    ];

    for (const rootPatch of extremeCases) {
      const pose = makePose({
        root: rootPatch,
        pelvis: { x: 0, y: 25, z: -15, roll: 3.14 },
        chest: { x: 0, y: 25, z: -15, roll: -3.14 }, // collapsed spine edge case
        head: { yaw: 12, pitch: -9, roll: 7 },
        earL: { pitch: 6, splay: -4 },
        earR: { pitch: -6, splay: 4 },
        legFL: { x: -200, y: 150, z: 300, curl: 5 },
        legFR: { x: 200, y: -50, z: -300, curl: -2 },
        tail: { lift: 10, side: -10, curlUp: 8, curlSide: -8, wave: 5, phase: 20, ground: 1 },
      });

      const skel = solveSkeleton(pose);
      assertSkeletonFinite(skel);
    }
  });
});
