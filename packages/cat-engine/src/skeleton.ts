import type {
  CatPoseData,
  HeadAxes,
  PoseEar,
  PoseLeg,
  PoseRoot,
  RootTransform,
  SolvedEar,
  SolvedLeg,
  SolvedSkeleton,
  Vec3,
} from './types.js';
import {
  add3,
  clamp,
  cross3,
  dot3,
  len3,
  lerp,
  norm3,
  quadBezier3,
  sub3,
  vec3,
} from './math.js';

export const CAT_DIMENSIONS = {
  skull: [27.5, 21.8, 22.8] as const,
  thigh: 11.5,
  shin: 11,
  upper: 10.5,
  fore: 10.5,
  tailSegments: 12,
  tailLength: 52,
  tailRadiusStart: 4.8,
  tailRadiusEnd: 2.1,
  outlineWidth: 3.1,
  eyeAz: 0.445,
  eyeEl: 0.06,
  eyeRadius: 7.0,
  eyeStroke: 1.65,
  spinnerEl: 0.99,
  spinnerRadius: 7.4,
  spokeLength: 5.4,
  spokeWidth: 3.5,
  headScale: 0.93,
  headPull: 0.82,
  earTipX: 15.5,
  earTipY: 43.5,
  earTipZ: -2.5,
  earHeight: 27,
} as const;

function scale3(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function rotateRollPitchYaw(
  v: Vec3,
  sr: number,
  cr: number,
  sp: number,
  cp: number,
  sy: number,
  cy: number
): Vec3 {
  // 1. Roll around Z
  const x1 = v.x * cr - v.y * sr;
  const y1 = v.x * sr + v.y * cr;
  const z1 = v.z;
  // 2. Pitch around X
  const y2 = y1 * cp - z1 * sp;
  const z2 = y1 * sp + z1 * cp;
  // 3. Yaw around Y
  return {
    x: x1 * cy + z2 * sy,
    y: y2,
    z: -x1 * sy + z2 * cy,
  };
}

export function createRootTransform(root: PoseRoot): RootTransform {
  const squashY = clamp(1 + root.squash, 0.45, 1.65);
  const scaleXZ = 1 / Math.sqrt(squashY);
  const pivotY = root.pivotY;

  const sr = Math.sin(root.roll);
  const cr = Math.cos(root.roll);
  const sp = Math.sin(root.pitch);
  const cp = Math.cos(root.pitch);
  const sy = Math.sin(root.yaw);
  const cy = Math.cos(root.yaw);

  const dir = (v: Vec3): Vec3 => rotateRollPitchYaw(v, sr, cr, sp, cp, sy, cy);

  const vec = (v: Vec3): Vec3 =>
    rotateRollPitchYaw(
      { x: v.x * scaleXZ, y: v.y * squashY, z: v.z * scaleXZ },
      sr,
      cr,
      sp,
      cp,
      sy,
      cy
    );

  // Compute ground-lift clamp so squashing/rolling around pivotY never sinks the cat under y = 0
  const rawY0 =
    rotateRollPitchYaw(
      { x: 0, y: -pivotY * squashY, z: 0 },
      sr,
      cr,
      sp,
      cp,
      sy,
      cy
    ).y +
    pivotY +
    root.y;
  const rawY14 =
    rotateRollPitchYaw(
      { x: 0, y: (14 - pivotY) * squashY, z: 0 },
      sr,
      cr,
      sp,
      cp,
      sy,
      cy
    ).y +
    pivotY +
    root.y;
  const lift = Math.max(0, -Math.min(rawY0, rawY14));

  const point = (v: Vec3): Vec3 => {
    const rot = rotateRollPitchYaw(
      { x: v.x * scaleXZ, y: (v.y - pivotY) * squashY, z: v.z * scaleXZ },
      sr,
      cr,
      sp,
      cp,
      sy,
      cy
    );
    return {
      x: rot.x + root.x,
      y: rot.y + pivotY + root.y + lift,
      z: rot.z + root.z,
    };
  };

  return {
    lift,
    scaleXZ,
    squashY,
    dir,
    vec,
    point,
  };
}

export function solveTwoBoneIK(
  hip: Vec3,
  target: Vec3,
  upperLen: number,
  lowerLen: number,
  poleDir: Vec3
): { knee: Vec3; paw: Vec3 } {
  const toTarget = sub3(target, hip);
  const rawDist = len3(toTarget);

  if (rawDist < 1e-5) {
    const pole = norm3(poleDir);
    const knee = add3(hip, scale3(pole, upperLen));
    return { knee, paw: { ...target } };
  }

  const dir = scale3(toTarget, 1 / rawDist);
  const maxReach = upperLen + lowerLen;
  const minReach = Math.abs(upperLen - lowerLen) + 0.5;

  // Soft reach extension: smoothly approaches maxReach and allows gentle elastic stretch beyond maxReach
  const softStart = maxReach * 0.92;
  const softSpan = maxReach * 0.22;
  let reachDist = rawDist;
  if (rawDist > softStart) {
    reachDist = softStart + softSpan * Math.tanh((rawDist - softStart) / softSpan);
  }
  const d = Math.max(minReach, reachDist);

  // If softly extended past rigid maxReach, scale both bone segments slightly so the limb stays continuous
  let uLen = upperLen;
  let lLen = lowerLen;
  if (d > maxReach * 0.996) {
    const ext = d / (maxReach * 0.996);
    uLen *= ext;
    lLen *= ext;
  }

  const cosAlpha = clamp(
    (uLen * uLen + d * d - lLen * lLen) / Math.max(1e-6, 2 * uLen * d),
    -1,
    1
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  // Project pole vector orthogonal to hip->target direction
  let pole = sub3(poleDir, scale3(dir, dot3(poleDir, dir)));
  let poleLen = len3(pole);
  if (poleLen < 1e-4) {
    const fallback = Math.abs(dir.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
    pole = cross3(dir, fallback);
    poleLen = len3(pole);
  }
  const poleNorm = poleLen > 1e-6 ? scale3(pole, 1 / poleLen) : vec3(0, 0, 1);

  const along = uLen * cosAlpha;
  const perp = uLen * sinAlpha;

  const knee: Vec3 = {
    x: hip.x + dir.x * along + poleNorm.x * perp,
    y: hip.y + dir.y * along + poleNorm.y * perp,
    z: hip.z + dir.z * along + poleNorm.z * perp,
  };
  const paw: Vec3 = {
    x: hip.x + dir.x * reachDist,
    y: hip.y + dir.y * reachDist,
    z: hip.z + dir.z * reachDist,
  };

  return { knee, paw };
}

function solveEar(
  ear: PoseEar,
  side: 1 | -1,
  headPoint: (x: number, y: number, z: number) => Vec3
): SolvedEar {
  const baseX = side * (CAT_DIMENSIONS.earTipX * 0.66);
  const baseY = CAT_DIMENSIONS.earTipY - CAT_DIMENSIONS.earHeight;
  const baseZ = CAT_DIMENSIONS.earTipZ + 1.0;

  let rx = side * CAT_DIMENSIONS.earTipX - baseX;
  let ry = CAT_DIMENSIONS.earTipY - baseY;
  let rz = CAT_DIMENSIONS.earTipZ - baseZ;

  // Splay outward around Z (-side * splay flares both left and right ears outward)
  const splayAngle = -side * ear.splay;
  if (Math.abs(splayAngle) > 1e-6) {
    const cs = Math.cos(splayAngle);
    const ss = Math.sin(splayAngle);
    const nx = rx * cs - ry * ss;
    const ny = rx * ss + ry * cs;
    rx = nx;
    ry = ny;
  }

  // Pitch forward/backward around X
  if (Math.abs(ear.pitch) > 1e-6) {
    const cp = Math.cos(ear.pitch);
    const sp = Math.sin(ear.pitch);
    const ny = ry * cp - rz * sp;
    const nz = ry * sp + rz * cp;
    ry = ny;
    rz = nz;
  }

  return {
    base: headPoint(baseX, baseY, baseZ),
    tip: headPoint(baseX + rx, baseY + ry, baseZ + rz),
  };
}

function solveLeg(
  leg: PoseLeg,
  anchorLocal: Vec3,
  anchorRoll: number,
  side: 1 | -1,
  front: boolean,
  transform: RootTransform
): SolvedLeg {
  // Rotate shoulder/hip offset slightly with torso roll
  const ox = side * (front ? 7.6 : 7.8);
  const oy = front ? -6.2 : -4.5;
  const oz = front ? 1.5 : -0.5;
  const cr = Math.cos(anchorRoll);
  const sr = Math.sin(anchorRoll);

  const hipLocal: Vec3 = {
    x: anchorLocal.x + (ox * cr - oy * sr),
    y: anchorLocal.y + (ox * sr + oy * cr),
    z: anchorLocal.z + oz,
  };

  // Offset target Y by paw radius so leg.y = 0 places paw pad cleanly on the floor
  const pawPadOffset = 3.2;
  const targetLocal: Vec3 = {
    x: leg.x,
    y: leg.y + pawPadOffset,
    z: leg.z,
  };

  const hip = transform.point(hipLocal);
  const target = transform.point(targetLocal);
  const floor = transform.point({ x: leg.x, y: 0, z: leg.z });

  // Front elbow bends backward (-Z); back haunch/knee bends forward (+Z)
  const poleDir = transform.dir(
    front
      ? { x: side * 0.22, y: 0.08, z: -1 }
      : { x: side * 0.22, y: 0.14, z: 1 }
  );

  const upperLen = front ? CAT_DIMENSIONS.upper : CAT_DIMENSIONS.thigh;
  const lowerLen = front ? CAT_DIMENSIONS.fore : CAT_DIMENSIONS.shin;

  const { knee, paw } = solveTwoBoneIK(hip, target, upperLen, lowerLen, poleDir);

  const forward = transform.dir({ x: 0, y: 0, z: 1 });
  const up = transform.dir({ x: 0, y: 1, z: 0 });
  const shinDir = norm3(sub3(paw, knee));
  const curl = clamp(leg.curl, 0, 1.5);

  // Foot direction tilts downward/inward as curl increases
  const rawDir: Vec3 = {
    x: forward.x * (1 - 0.55 * curl) - shinDir.x * (0.35 * curl),
    y: forward.y * (1 - 0.55 * curl) - up.y * (0.5 * curl) - shinDir.y * (0.25 * curl),
    z: forward.z * (1 - 0.55 * curl) - shinDir.z * (0.35 * curl),
  };
  const dir = len3(rawDir) > 1e-4 ? norm3(rawDir) : forward;

  const foot: Vec3 = {
    x: paw.x + dir.x * 1.6 - up.x * 0.9,
    y: paw.y + dir.y * 1.6 - up.y * 0.9,
    z: paw.z + dir.z * 1.6 - up.z * 0.9,
  };
  const toeLen = 3.5 * (1 - 0.3 * Math.min(1, curl));
  const toe: Vec3 = {
    x: foot.x + dir.x * toeLen,
    y: foot.y + dir.y * toeLen,
    z: foot.z + dir.z * toeLen,
  };

  return {
    hip,
    knee,
    paw,
    foot,
    toe,
    dir,
    side,
    front,
    floor,
  };
}

export function solveSkeleton(pose: CatPoseData): SolvedSkeleton {
  const transform = createRootTransform(pose.root);
  const root = transform.point({ x: 0, y: 0, z: 0 });

  const pelvisLocal: Vec3 = { x: pose.pelvis.x, y: pose.pelvis.y, z: pose.pelvis.z };
  const chestLocal: Vec3 = { x: pose.chest.x, y: pose.chest.y, z: pose.chest.z };

  const pelvis = transform.point(pelvisLocal);
  const chest = transform.point(chestLocal);

  const spineVec = sub3(chest, pelvis);
  const spineLength = Math.max(1, len3(spineVec));
  const spineDir = scale3(spineVec, 1 / spineLength);

  // Uprightness: ~0 when horizontal, ~0.7-0.95 when sitting upright
  const upright = clamp((chestLocal.y - pelvisLocal.y) / spineLength, -1, 1);

  // Back normal perpendicular to spine pointing dorsally out of the cat's back
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  let backNormal = cross3(spineDir, bodyRight);
  if (len3(backNormal) < 1e-4) {
    backNormal = transform.dir({ x: 0, y: 1, z: 0 });
  } else {
    backNormal = norm3(backNormal);
  }

  // Spine mid control point with subtle feline dorsal arch
  const archAmount = 2.4 + clamp((28 - spineLength) * 0.25, -2.5, 5.5);
  const spineMid: Vec3 = {
    x: (pelvis.x + chest.x) * 0.5 + backNormal.x * archAmount,
    y: (pelvis.y + chest.y) * 0.5 + backNormal.y * archAmount,
    z: (pelvis.z + chest.z) * 0.5 + backNormal.z * archAmount,
  };
  const spine = quadBezier3(pelvis, spineMid, chest, 0.5);

  // Head pulled gently toward chest for compact cute proportions
  const headPull = CAT_DIMENSIONS.headPull;
  const headLocal: Vec3 = {
    x: chestLocal.x + (pose.head.x - chestLocal.x) * headPull,
    y: chestLocal.y + (pose.head.y - chestLocal.y) * headPull,
    z: chestLocal.z + (pose.head.z - chestLocal.z) * headPull,
  };
  const head = transform.point(headLocal);

  const neckControl: Vec3 = {
    x: (chest.x + head.x) * 0.5 + backNormal.x * 2.2,
    y: (chest.y + head.y) * 0.5 + backNormal.y * 2.2,
    z: (chest.z + head.z) * 0.5 + backNormal.z * 2.2,
  };
  const neck = quadBezier3(chest, neckControl, head, 0.5);

  // Head local orthonormal axes (roll -> pitch -> yaw in body frame, then root transform)
  const hsr = Math.sin(pose.head.roll);
  const hcr = Math.cos(pose.head.roll);
  const hsp = Math.sin(pose.head.pitch);
  const hcp = Math.cos(pose.head.pitch);
  const hsy = Math.sin(pose.head.yaw);
  const hcy = Math.cos(pose.head.yaw);

  const headAxes: HeadAxes = {
    x: norm3(transform.dir(rotateRollPitchYaw(vec3(1, 0, 0), hsr, hcr, hsp, hcp, hsy, hcy))),
    y: norm3(transform.dir(rotateRollPitchYaw(vec3(0, 1, 0), hsr, hcr, hsp, hcp, hsy, hcy))),
    z: norm3(transform.dir(rotateRollPitchYaw(vec3(0, 0, 1), hsr, hcr, hsp, hcp, hsy, hcy))),
  };

  const hs = CAT_DIMENSIONS.headScale;
  const headPoint = (x: number, y: number, z: number): Vec3 => ({
    x: head.x + (headAxes.x.x * x + headAxes.y.x * y + headAxes.z.x * z) * hs,
    y: head.y + (headAxes.x.y * x + headAxes.y.y * y + headAxes.z.y * z) * hs,
    z: head.z + (headAxes.x.z * x + headAxes.y.z * y + headAxes.z.z * z) * hs,
  });

  // Ears
  const earL = solveEar(pose.earL, -1, headPoint);
  const earR = solveEar(pose.earR, 1, headPoint);

  // 4 IK Legs
  const legFL = solveLeg(pose.legFL, chestLocal, pose.chest.roll, -1, true, transform);
  const legFR = solveLeg(pose.legFR, chestLocal, pose.chest.roll, 1, true, transform);
  const legBL = solveLeg(pose.legBL, pelvisLocal, pose.pelvis.roll, -1, false, transform);
  const legBR = solveLeg(pose.legBR, pelvisLocal, pose.pelvis.roll, 1, false, transform);

  // 12-segment 3D Tail FK with wave, curl, and ground-sliding collision
  const segCount = CAT_DIMENSIONS.tailSegments;
  const segLen = CAT_DIMENSIONS.tailLength / segCount;
  const tailRadius = (index: number): number => {
    const u = clamp(index / segCount, 0, 1);
    return lerp(
      CAT_DIMENSIONS.tailRadiusStart,
      CAT_DIMENSIONS.tailRadiusEnd,
      Math.pow(u, 0.78)
    );
  };

  const tailBaseLocal: Vec3 = {
    x: pelvisLocal.x,
    y: pelvisLocal.y + 2.2,
    z: pelvisLocal.z - 8.2,
  };
  const tail: Vec3[] = new Array(segCount + 1);
  tail[0] = transform.point(tailBaseLocal);

  const groundFactor = clamp(pose.tail.ground, 0, 1);
  let pitchAcc = pose.tail.lift;
  let yawAcc = pose.tail.side;

  for (let i = 1; i <= segCount; i++) {
    const u = i / segCount;
    // Progressive curl along tail length (stronger toward the graceful tip)
    pitchAcc += (pose.tail.curlUp * (0.55 + 0.9 * u)) / segCount;
    yawAcc += (pose.tail.curlSide * (0.55 + 0.9 * u)) / segCount;

    const waveYaw =
      pose.tail.wave * Math.sin(pose.tail.phase - u * 4.4) * (0.35 + 0.85 * u);
    const wavePitch =
      pose.tail.wave * 0.22 * Math.cos(pose.tail.phase - u * 4.4) * u;

    const totalPitch = pitchAcc + wavePitch;
    const totalYaw = yawAcc + waveYaw;

    // Base tail direction is backward (-Z), lifted upward (+Y) by pitch, swung laterally by yaw
    const cosP = Math.cos(totalPitch);
    const sinP = Math.sin(totalPitch);
    const cosY = Math.cos(totalYaw);
    const sinY = Math.sin(totalYaw);

    const localStep: Vec3 = {
      x: Math.sin(totalYaw) * cosP * segLen,
      y: sinP * segLen,
      z: -cosY * cosP * segLen,
    };

    const worldStep = transform.vec(localStep);
    const prev = tail[i - 1];
    let nx = prev.x + worldStep.x;
    let ny = prev.y + worldStep.y;
    let nz = prev.z + worldStep.z;

    // Ground-sliding collision: prevent tail from piercing y = 0 and slide excess length horizontally
    if (groundFactor > 0.001) {
      const minY = tailRadius(i) * 0.85;
      if (ny < minY) {
        const clampedY = lerp(ny, minY, groundFactor);
        const dy = clampedY - prev.y;
        const stepLenWorld = len3(worldStep);
        const horizNeededSq = Math.max(0, stepLenWorld * stepLenWorld - dy * dy);
        const curHoriz = Math.hypot(worldStep.x, worldStep.z);
        if (curHoriz > 1e-4) {
          const horizScale = Math.sqrt(horizNeededSq) / curHoriz;
          nx = prev.x + worldStep.x * horizScale;
          nz = prev.z + worldStep.z * horizScale;
        }
        ny = clampedY;
      }
    }

    tail[i] = { x: nx, y: ny, z: nz };
  }

  return {
    root,
    pelvis,
    spine,
    chest,
    neck,
    head,
    earL,
    earR,
    legFL,
    legFR,
    legBL,
    legBR,
    tail,
    headAxes,
    internal: {
      transform,
      spineMid,
      neckControl,
      backNormal,
      upright,
      spineLength,
      tailRadius,
      headPoint,
      chestSphereIndex: 5,
    },
  };
}
