import type {
  AccessoryId,
  CatPoseData,
  CoatStyle,
  RenderOptions,
  SolvedLeg,
  SolvedSkeleton,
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
  smoothstep,
  sub3,
} from './math.js';
import { clonePose } from './pose.js';
import { CAT_DIMENSIONS, solveSkeleton } from './skeleton.js';
import { getCoatStyle } from './coats.js';
import { DEFAULT_CAT_RIG, getCoatRig } from './rigs.js';
import {
  PART_BEAK,
  PART_EAR,
  PART_HEAD,
  PART_LEG_BL,
  PART_LEG_BR,
  PART_LEG_FL,
  PART_LEG_FR,
  PART_SKIRT,
  PART_TAIL,
  PART_TORSO,
  PART_WING,
  buildCatSdf,
  drawGroundShadow,
  getBunnyEarSpine,
  getDuckWingTransforms,
  getSpeciesTailChain,
  traceSmoothLoops,
  type CatSdfScene,
  type ProjectedEllipsoid,
} from './sdf.js';

const VIEW_DIR: Vec3 = { x: 0, y: SIN_ELEV, z: COS_ELEV };
const STICKER_OUTLINE_COLOR = '#F6F6F3';

interface SkullDecalFrame {
  px: number;
  py: number;
  depth: number;
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  facing: number;
}

function projectDir2D(v: Vec3): Vec2 {
  return {
    x: v.x,
    y: v.z * SIN_ELEV - v.y * COS_ELEV,
  };
}

function computeSkullDecalFrame(
  skeleton: SolvedSkeleton,
  az: number,
  el: number
): SkullDecalFrame {
  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const rx = CAT_DIMENSIONS.skull[0] * rig.skullScale[0];
  const ry = CAT_DIMENSIONS.skull[1] * rig.skullScale[1];
  const rz = CAT_DIMENSIONS.skull[2] * rig.skullScale[2];
  const cosE = Math.cos(el);
  const sinE = Math.sin(el);
  const cosA = Math.cos(az);
  const sinA = Math.sin(az);

  const lx = rx * cosE * sinA;
  const ly = ry * sinE;
  const lz = rz * cosE * cosA;

  const worldPos = skeleton.internal.headPoint(lx, ly, lz);
  const proj = projectPoint(worldPos);

  const { x: hx, y: hy, z: hz } = skeleton.headAxes;
  const toWorld = (vx: number, vy: number, vz: number): Vec3 => ({
    x: hx.x * vx + hy.x * vy + hz.x * vz,
    y: hx.y * vx + hy.y * vy + hz.y * vz,
    z: hx.z * vx + hy.z * vy + hz.z * vz,
  });

  // Outward unit normal on the species-scaled skull ellipsoid
  const nLocal = norm3({
    x: lx / (rx * rx),
    y: ly / (ry * ry),
    z: lz / (rz * rz),
  });
  const nWorld = norm3(toWorld(nLocal.x, nLocal.y, nLocal.z));
  const facing = dot3(nWorld, VIEW_DIR);

  // Surface tangents: +az (right) and +el (up)
  const dAzLocal = norm3({
    x: rx * cosA,
    y: 0,
    z: -rz * sinA,
  });
  const dElLocal = norm3({
    x: -rx * sinE * sinA,
    y: ry * cosE,
    z: -rz * sinE * cosA,
  });

  const tRight = norm3(toWorld(dAzLocal.x, dAzLocal.y, dAzLocal.z));
  const tUp = norm3(toWorld(dElLocal.x, dElLocal.y, dElLocal.z));

  const u2d = projectDir2D(tRight);
  const up2d = projectDir2D(tUp);

  return {
    px: proj.x,
    py: proj.y,
    depth: proj.depth,
    ux: u2d.x,
    uy: u2d.y,
    vx: -up2d.x,
    vy: -up2d.y,
    facing,
  };
}

function drawProjectedEllipsoidFill(
  ctx: CanvasRenderingContext2D,
  e: ProjectedEllipsoid,
  color: string,
  inflate = 1.0
): void {
  const tr = e.sxx + e.syy;
  const diff = e.sxx - e.syy;
  const disc = Math.sqrt(diff * diff + 4 * e.sxy * e.sxy);
  const r1 = Math.sqrt(Math.max(0.1, (tr + disc) * 0.5)) * inflate;
  const r2 = Math.sqrt(Math.max(0.1, (tr - disc) * 0.5)) * inflate;
  const theta = 0.5 * Math.atan2(2 * e.sxy, diff);

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(e.sx, e.sy, r1, r2, theta, 0, TAU);
  ctx.fill();
}

interface PainterEntry {
  depth: number;
  draw: () => void;
}

function paintDepthSortedEllipsoids(
  ctx: CanvasRenderingContext2D,
  scene: CatSdfScene,
  resolve: (
    e: ProjectedEllipsoid,
    legOrdinal: number
  ) => { color: string; inflate?: number } | null,
  extraEntries?: PainterEntry[]
): void {
  const legCounts: Record<number, number> = {
    [PART_LEG_FL]: 0,
    [PART_LEG_FR]: 0,
    [PART_LEG_BL]: 0,
    [PART_LEG_BR]: 0,
  };

  const entries: PainterEntry[] = extraEntries ? [...extraEntries] : [];
  const ellipsoids = scene.ellipsoids;
  for (let i = 0; i < ellipsoids.length; i++) {
    const e = ellipsoids[i];
    let ord = -1;
    if (
      e.partMask === PART_LEG_FL ||
      e.partMask === PART_LEG_FR ||
      e.partMask === PART_LEG_BL ||
      e.partMask === PART_LEG_BR
    ) {
      ord = legCounts[e.partMask]++;
    }
    const spec = resolve(e, ord);
    if (!spec) continue;
    const inflate = spec.inflate ?? 1.04;
    const color = spec.color;
    entries.push({
      depth: e.sd,
      draw: () => drawProjectedEllipsoidFill(ctx, e, color, inflate),
    });
  }

  entries.sort((a, b) => a.depth - b.depth);
  for (let i = 0; i < entries.length; i++) {
    entries[i].draw();
  }
}

function drawProjected3DPatch(
  ctx: CanvasRenderingContext2D,
  center3D: Vec3,
  normal3D: Vec3,
  rx: number,
  ry: number,
  angle: number,
  color: string,
  minFacing = -0.15,
  soft = false,
  scene?: CatSdfScene,
  excludeMask = 0,
  depthBias = 3.0
): void {
  const facing = dot3(normal3D, VIEW_DIR);
  const alpha = smoothstep(minFacing, minFacing + 0.35, facing);
  if (alpha <= 0.01) return;

  const p = projectPoint(center3D);
  if (scene) {
    const occ = scene.sampleDepthAt(p.x, p.y, excludeMask);
    if (occ > p.depth + depthBias) return;
  }

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.translate(p.x, p.y);
  ctx.rotate(angle);

  if (soft) {
    const rMax = Math.max(rx, ry);
    ctx.scale(rx / rMax, ry / rMax);
    const grad = ctx.createRadialGradient(0, 0, rMax * 0.12, 0, 0, rMax);
    grad.addColorStop(0, color);
    grad.addColorStop(0.65, color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rMax, 0, TAU);
    ctx.fill();
  } else {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawInnerEarTriangle(
  ctx: CanvasRenderingContext2D,
  skeleton: SolvedSkeleton,
  scene: CatSdfScene,
  color: string,
  alphaScale = 0.72,
  lenScale = 1.0,
  outwardShift = 0
): void {
  const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
  const earAlpha = smoothstep(0.08, 0.42, headFacing) * alphaScale;
  if (earAlpha <= 0.01) return;

  const { x: hx, z: hz } = skeleton.headAxes;
  const hs = skeleton.internal.rig.headScale;

  ctx.save();
  ctx.fillStyle = color;
  ctx.globalAlpha *= earAlpha;

  for (const [ear, side] of [
    [skeleton.earL, -1] as const,
    [skeleton.earR, 1] as const,
  ]) {
    const rawAxis = sub3(ear.tip, ear.base);
    const tip: Vec3 = {
      x: ear.base.x + rawAxis.x * lenScale + hx.x * (side * outwardShift * hs),
      y: ear.base.y + rawAxis.y * lenScale + hx.y * (side * outwardShift * hs),
      z: ear.base.z + rawAxis.z * lenScale + hx.z * (side * outwardShift * hs),
    };
    const mid = lerp3(ear.base, tip, 0.46);
    const pMid = projectPoint(mid);
    const occ = scene.sampleDepthAt(pMid.x, pMid.y, PART_EAR | PART_HEAD);
    if (occ > pMid.depth + 3.0) continue;

    const eUp = norm3(sub3(tip, ear.base));
    const eSide = norm3(cross3(eUp, hz));
    const baseCenter = lerp3(ear.base, tip, 0.16);
    const tipInner = lerp3(ear.base, tip, 0.76);
    const halfW = 3.8 * hs;

    const pL = projectPoint({
      x: baseCenter.x - eSide.x * halfW + hz.x * 1.4,
      y: baseCenter.y - eSide.y * halfW + hz.y * 1.4,
      z: baseCenter.z - eSide.z * halfW + hz.z * 1.4,
    });
    const pR = projectPoint({
      x: baseCenter.x + eSide.x * halfW + hz.x * 1.4,
      y: baseCenter.y + eSide.y * halfW + hz.y * 1.4,
      z: baseCenter.z + eSide.z * halfW + hz.z * 1.4,
    });
    const pT = projectPoint({
      x: tipInner.x + hz.x * 1.4,
      y: tipInner.y + hz.y * 1.4,
      z: tipInner.z + hz.z * 1.4,
    });

    ctx.beginPath();
    ctx.moveTo(pL.x, pL.y);
    ctx.lineTo(pT.x, pT.y);
    ctx.lineTo(pR.x, pR.y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawCoatPatterns(
  ctx: CanvasRenderingContext2D,
  skeleton: SolvedSkeleton,
  scene: CatSdfScene,
  coat: CoatStyle
): void {
  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const { transform, spineMid, backNormal, headPoint, tailRadius } = skeleton.internal;
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });

  // Solid coats with subtle signature charm (White pink inner ears, British Shorthair plush sheen)
  if (coat.pattern === 'solid') {
    if (coat.id === 'white' && coat.innerEarColor) {
      drawInnerEarTriangle(ctx, skeleton, scene, coat.innerEarColor, 0.78);
    } else if (coat.id === 'british') {
      // Soft lighter slate plush sheen on chest and chubby jowl cheeks
      const plush = 'rgba(154, 168, 184, 0.36)';
      const chestFront: Vec3 = {
        x: skeleton.chest.x + bodyFwd.x * 11.5 - backNormal.x * 2.5,
        y: skeleton.chest.y + bodyFwd.y * 11.5 - backNormal.y * 2.5,
        z: skeleton.chest.z + bodyFwd.z * 11.5 - backNormal.z * 2.5,
      };
      drawProjected3DPatch(
        ctx,
        chestFront,
        bodyFwd,
        11.5,
        10.0,
        0,
        plush,
        0.05,
        true,
        scene,
        PART_TORSO
      );
      for (const side of [-1, 1] as const) {
        const cheekPos = headPoint(side * 16.5, -6.4, 6.2);
        const cheekNorm = norm3({
          x: skeleton.headAxes.x.x * (side * 0.65) + skeleton.headAxes.z.x * 0.75,
          y: skeleton.headAxes.x.y * (side * 0.65) + skeleton.headAxes.z.y * 0.75,
          z: skeleton.headAxes.x.z * (side * 0.65) + skeleton.headAxes.z.z * 0.75,
        });
        drawProjected3DPatch(
          ctx,
          cheekPos,
          cheekNorm,
          10.2,
          7.8,
          side * 0.1,
          plush,
          0.08,
          true,
          scene,
          PART_HEAD
        );
      }
    }
    return;
  }

  if (coat.pattern === 'tabby' && coat.stripeColor) {
    const stripe = coat.stripeColor;
    ctx.save();
    ctx.lineCap = 'round';

    // 4 graceful dorsal mackerel saddle bands hugging the top spine (no floating belly barcodes!)
    const backDir2D = projectDir2D(backNormal);
    const stripeU = [0.16, 0.38, 0.6, 0.8];

    ctx.strokeStyle = stripe;
    for (let i = 0; i < stripeU.length; i++) {
      const u = stripeU[i];
      const spinePt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, u);
      const topPt: Vec3 = {
        x: spinePt.x + backNormal.x * 17.2,
        y: spinePt.y + backNormal.y * 17.2,
        z: spinePt.z + backNormal.z * 17.2,
      };
      const leftFlank: Vec3 = {
        x: spinePt.x - bodyRight.x * 15.8 + backNormal.x * 4.5,
        y: spinePt.y - bodyRight.y * 15.8 + backNormal.y * 4.5,
        z: spinePt.z - bodyRight.z * 15.8 + backNormal.z * 4.5,
      };
      const rightFlank: Vec3 = {
        x: spinePt.x + bodyRight.x * 15.8 + backNormal.x * 4.5,
        y: spinePt.y + bodyRight.y * 15.8 + backNormal.y * 4.5,
        z: spinePt.z + bodyRight.z * 15.8 + backNormal.z * 4.5,
      };

      const pTop = projectPoint(topPt);
      const pL = projectPoint(leftFlank);
      const pR = projectPoint(rightFlank);

      // Skip dorsal stripe if the head/skull passes cleanly in front of this spine band
      const headOcc = scene.sampleDepthAt(pTop.x, pTop.y, PART_TORSO | PART_TAIL);
      if (headOcc > pTop.depth + 5.0) continue;

      ctx.globalAlpha = 0.74;
      ctx.lineWidth = i === 1 || i === 2 ? 3.5 : 2.9;
      ctx.beginPath();
      ctx.moveTo(pL.x, pL.y);
      ctx.quadraticCurveTo(
        pTop.x + backDir2D.x * 1.8,
        pTop.y + backDir2D.y * 1.8,
        pR.x,
        pR.y
      );
      ctx.stroke();
    }

    // Subtle chest highlight
    const chestFront: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 10.5 - backNormal.x * 2,
      y: skeleton.chest.y + bodyFwd.y * 10.5 - backNormal.y * 2,
      z: skeleton.chest.z + bodyFwd.z * 10.5 - backNormal.z * 2,
    };
    drawProjected3DPatch(
      ctx,
      chestFront,
      bodyFwd,
      8.8,
      7.8,
      0,
      coat.id === 'greyTabby'
        ? 'rgba(232, 236, 242, 0.36)'
        : 'rgba(255, 224, 178, 0.35)',
      0.08,
      true,
      scene,
      PART_TORSO
    );

    // Forehead tabby "M" stripes on skull (depth-culled against paws/tail)
    const forehead = computeSkullDecalFrame(skeleton, 0, 0.72);
    const fhAlpha = smoothstep(0.08, 0.38, forehead.facing);
    if (fhAlpha > 0.01) {
      const occ = scene.sampleDepthAt(forehead.px, forehead.py, PART_HEAD | PART_EAR);
      if (occ <= forehead.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = 0.85 * fhAlpha;
        ctx.transform(
          forehead.ux,
          forehead.uy,
          forehead.vx,
          forehead.vy,
          forehead.px,
          forehead.py
        );
        ctx.strokeStyle = stripe;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(0, -4.5);
        ctx.lineTo(0, 3.8);
        ctx.moveTo(-4.6, -3.5);
        ctx.quadraticCurveTo(-3.2, 0.5, -5.6, 4.2);
        ctx.moveTo(4.6, -3.5);
        ctx.quadraticCurveTo(3.2, 0.5, 5.6, 4.2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Cheek tabby dashes
    for (const side of [-1, 1] as const) {
      const cheek = computeSkullDecalFrame(skeleton, side * 0.96, -0.14);
      const cAlpha = smoothstep(0.06, 0.35, cheek.facing);
      if (cAlpha <= 0.01) continue;
      const occ = scene.sampleDepthAt(cheek.px, cheek.py, PART_HEAD | PART_EAR);
      if (occ > cheek.depth + 2.8) continue;
      ctx.save();
      ctx.globalAlpha = 0.72 * cAlpha;
      ctx.transform(cheek.ux, cheek.uy, cheek.vx, cheek.vy, cheek.px, cheek.py);
      ctx.strokeStyle = stripe;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(-3.2, -1.5);
      ctx.lineTo(3.2, -0.8);
      ctx.moveTo(-2.8, 1.4);
      ctx.lineTo(2.8, 2.0);
      ctx.stroke();
      ctx.restore();
    }

    // Depth-culled tail tabby rings (NEVER paint on top of forehead!)
    const tail = skeleton.tail;
    ctx.strokeStyle = stripe;
    ctx.globalAlpha = 0.82;
    for (let i = 2; i < tail.length - 1; i += 2) {
      const pPrev = projectPoint(tail[i - 1]);
      const pCur = projectPoint(tail[i]);
      const pNext = projectPoint(tail[i + 1]);
      const occ = scene.sampleDepthAt(pCur.x, pCur.y, PART_TAIL);
      if (occ > pCur.depth + 2.5) continue;

      const tx = pNext.x - pPrev.x;
      const ty = pNext.y - pPrev.y;
      const tl = Math.hypot(tx, ty);
      if (tl < 0.5) continue;
      const nx = -ty / tl;
      const ny = tx / tl;
      const r = tailRadius(i) * 0.96;
      ctx.lineWidth = Math.max(1.8, r * 0.62);
      ctx.beginPath();
      ctx.moveTo(pCur.x - nx * r, pCur.y - ny * r);
      ctx.lineTo(pCur.x + nx * r, pCur.y + ny * r);
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'tuxedo' && coat.bibColor) {
    const bib = coat.bibColor;
    ctx.save();

    // Painter's-order depth-sorted white paws/socks (far-side paws occluded cleanly by torso!)
    paintDepthSortedEllipsoids(ctx, scene, (e, legOrd) => {
      if (legOrd >= 4 && legOrd <= 6) {
        return { color: bib, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // White chest bib / shirt-front
    const bibCenter: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 10.2 - backNormal.x * 3.8,
      y: skeleton.chest.y + bodyFwd.y * 10.2 - backNormal.y * 3.8,
      z: skeleton.chest.z + bodyFwd.z * 10.2 - backNormal.z * 3.8,
    };
    const bibNormal = norm3({
      x: bodyFwd.x * 0.85 - backNormal.x * 0.52,
      y: bodyFwd.y * 0.85 - backNormal.y * 0.52,
      z: bodyFwd.z * 0.85 - backNormal.z * 0.52,
    });
    drawProjected3DPatch(
      ctx,
      bibCenter,
      bibNormal,
      9.4,
      10.8,
      0,
      bib,
      0.04,
      false,
      scene,
      PART_TORSO
    );

    // Lower belly strip
    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.55);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 10.2,
      y: bellyPt.y - backNormal.y * 10.2,
      z: bellyPt.z - backNormal.z * 10.2,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      7.4,
      5.6,
      0,
      bib,
      -0.02,
      false,
      scene,
      PART_TORSO
    );

    // White muzzle / chin blaze
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.34);
    const mAlpha = smoothstep(0.08, 0.34, muzzle.facing);
    if (mAlpha > 0.01) {
      const occ = scene.sampleDepthAt(muzzle.px, muzzle.py, PART_HEAD | PART_EAR);
      if (occ <= muzzle.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = mAlpha;
        ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
        ctx.fillStyle = bib;
        ctx.beginPath();
        ctx.ellipse(0, 1.4, 9.2, 6.2, 0, 0, TAU);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, -7.8);
        ctx.lineTo(-4.6, 0.5);
        ctx.lineTo(4.6, 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'calico' && coat.patchColor && coat.secondaryPatchColor) {
    const orange = coat.patchColor;
    const dark = coat.secondaryPatchColor;
    ctx.save();

    // Enlarged & lifted dorsal saddle patches wrapping organically across top spine + balanced both side profiles
    const midBackPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.56);
    const orangeSaddle: Vec3 = {
      x: midBackPt.x - bodyRight.x * 7.8 + backNormal.x * 13.5,
      y: midBackPt.y - bodyRight.y * 7.8 + backNormal.y * 13.5,
      z: midBackPt.z - bodyRight.z * 7.8 + backNormal.z * 13.5,
    };
    const orangeNormal = norm3({
      x: -bodyRight.x * 0.55 + backNormal.x * 0.84,
      y: -bodyRight.y * 0.55 + backNormal.y * 0.84,
      z: -bodyRight.z * 0.55 + backNormal.z * 0.84,
    });
    drawProjected3DPatch(
      ctx,
      orangeSaddle,
      orangeNormal,
      16.8,
      13.4,
      -0.22,
      orange,
      -0.22,
      false,
      scene,
      PART_TORSO,
      4.5
    );

    // Balanced warm orange shoulder saddle visible on right side profile
    const shoulderPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.78);
    const orangeRight: Vec3 = {
      x: shoulderPt.x + bodyRight.x * 8.6 + backNormal.x * 10.5,
      y: shoulderPt.y + bodyRight.y * 8.6 + backNormal.y * 10.5,
      z: shoulderPt.z + bodyRight.z * 8.6 + backNormal.z * 10.5,
    };
    const orangeRightNorm = norm3({
      x: bodyRight.x * 0.72 + backNormal.x * 0.68,
      y: bodyRight.y * 0.72 + backNormal.y * 0.68,
      z: bodyRight.z * 0.72 + backNormal.z * 0.68,
    });
    drawProjected3DPatch(
      ctx,
      orangeRight,
      orangeRightNorm,
      13.6,
      11.0,
      0.18,
      orange,
      -0.18,
      false,
      scene,
      PART_TORSO,
      4.5
    );

    // Large dark espresso dorsal rump/haunch saddle wrapping over top rump
    const rumpPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.16);
    const darkSaddle: Vec3 = {
      x: rumpPt.x + bodyRight.x * 7.2 + backNormal.x * 13.0,
      y: rumpPt.y + bodyRight.y * 7.2 + backNormal.y * 13.0,
      z: rumpPt.z + bodyRight.z * 7.2 + backNormal.z * 13.0,
    };
    const darkNormal = norm3({
      x: bodyRight.x * 0.58 + backNormal.x * 0.81,
      y: bodyRight.y * 0.58 + backNormal.y * 0.81,
      z: bodyRight.z * 0.58 + backNormal.z * 0.81,
    });
    drawProjected3DPatch(
      ctx,
      darkSaddle,
      darkNormal,
      16.2,
      13.2,
      0.26,
      dark,
      -0.22,
      false,
      scene,
      PART_TORSO,
      4.5
    );

    // Balanced smaller dark hip accent on left flank
    const darkLeft: Vec3 = {
      x: rumpPt.x - bodyRight.x * 9.5 + backNormal.x * 7.2,
      y: rumpPt.y - bodyRight.y * 9.5 + backNormal.y * 7.2,
      z: rumpPt.z - bodyRight.z * 9.5 + backNormal.z * 7.2,
    };
    drawProjected3DPatch(
      ctx,
      darkLeft,
      norm3({
        x: -bodyRight.x * 0.78 + backNormal.x * 0.62,
        y: -bodyRight.y * 0.78 + backNormal.y * 0.62,
        z: -bodyRight.z * 0.78 + backNormal.z * 0.62,
      }),
      12.4,
      10.0,
      -0.2,
      dark,
      -0.12,
      false,
      scene,
      PART_TORSO,
      4.5
    );

    // Head crown asymmetric calico patches (espresso left ear/temple, orange right ear/temple)
    for (const [ear, side, col] of [
      [skeleton.earL, -1, dark] as const,
      [skeleton.earR, 1, orange] as const,
    ]) {
      const mid = lerp3(ear.base, ear.tip, 0.45);
      const pMid = projectPoint(mid);
      const occ = scene.sampleDepthAt(pMid.x, pMid.y, PART_EAR | PART_HEAD);
      if (occ <= pMid.depth + 3.5) {
        const pBase = projectPoint(ear.base);
        const pTip = projectPoint(ear.tip);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(
          lerp(pBase.x, pTip.x, 0.44),
          lerp(pBase.y, pTip.y, 0.44),
          10.8,
          13.6,
          Math.atan2(pTip.y - pBase.y, pTip.x - pBase.x) + Math.PI * 0.5,
          0,
          TAU
        );
        ctx.fill();
      }

      const temple = headPoint(side * 13, 12, 7);
      drawProjected3DPatch(
        ctx,
        temple,
        norm3({
          x:
            skeleton.headAxes.x.x * (side * 0.6) +
            skeleton.headAxes.y.x * 0.6 +
            skeleton.headAxes.z.x * 0.5,
          y:
            skeleton.headAxes.x.y * (side * 0.6) +
            skeleton.headAxes.y.y * 0.6 +
            skeleton.headAxes.z.y * 0.5,
          z:
            skeleton.headAxes.x.z * (side * 0.6) +
            skeleton.headAxes.y.z * 0.6 +
            skeleton.headAxes.z.z * 0.5,
        }),
        11.4,
        9.4,
        side * 0.28,
        col,
        -0.25,
        false,
        scene,
        PART_HEAD | PART_EAR
      );
    }

    // Depth-culled tail bands (mid orange + espresso tip)
    const tail = skeleton.tail;
    ctx.lineCap = 'round';
    if (tail.length >= 10) {
      for (let i = 4; i < tail.length; i++) {
        const p0 = projectPoint(tail[i - 1]);
        const p1 = projectPoint(tail[i]);
        const occ = scene.sampleDepthAt(p1.x, p1.y, PART_TAIL);
        if (occ > p1.depth + 2.5) continue;
        ctx.strokeStyle = i <= 7 ? orange : dark;
        ctx.lineWidth = i <= 7 ? 8.8 : 7.4;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'siamese' && coat.pointColor) {
    const point = coat.pointColor;
    ctx.save();

    // Painter's-order depth-sorted chocolate paws/lower legs (zero X-ray bleed!)
    paintDepthSortedEllipsoids(ctx, scene, (e, legOrd) => {
      if (legOrd >= 3 && legOrd <= 6) {
        return { color: point, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Soft-feathered chocolate face mask centered on nose/muzzle (depth-tested)
    const faceMask = computeSkullDecalFrame(skeleton, 0, -0.06);
    const fAlpha = smoothstep(0.05, 0.36, faceMask.facing);
    if (fAlpha > 0.01) {
      const occ = scene.sampleDepthAt(faceMask.px, faceMask.py, PART_HEAD | PART_EAR);
      if (occ <= faceMask.depth + 3.0) {
        ctx.save();
        ctx.globalAlpha = 0.94 * fAlpha;
        ctx.transform(
          faceMask.ux,
          faceMask.uy,
          faceMask.vx,
          faceMask.vy,
          faceMask.px,
          faceMask.py
        );
        const grad = ctx.createRadialGradient(0, 0.5, 4.5, 0, 0.5, 17.2);
        grad.addColorStop(0, point);
        grad.addColorStop(0.62, point);
        grad.addColorStop(1, 'rgba(68, 50, 38, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(0, 0.5, 17.2, 14.2, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }

    // Refined chocolate ears starting cleanly above the base so cream crown bridge stays clean!
    for (const ear of [skeleton.earL, skeleton.earR]) {
      const mid3 = lerp3(ear.base, ear.tip, 0.62);
      const pMid = projectPoint(mid3);
      const occ = scene.sampleDepthAt(pMid.x, pMid.y, PART_EAR);
      if (occ > pMid.depth + 3.5) continue;

      const pBase = projectPoint(lerp3(ear.base, ear.tip, 0.28));
      const pTip = projectPoint(ear.tip);
      const midX = lerp(pBase.x, pTip.x, 0.52);
      const midY = lerp(pBase.y, pTip.y, 0.52);
      const ang = Math.atan2(pTip.y - pBase.y, pTip.x - pBase.x);
      const len = Math.hypot(pTip.x - pBase.x, pTip.y - pBase.y);

      ctx.save();
      ctx.translate(midX, midY);
      ctx.rotate(ang);
      const grad = ctx.createLinearGradient(-len * 0.52, 0, len * 0.56, 0);
      grad.addColorStop(0, 'rgba(68, 50, 38, 0)');
      grad.addColorStop(0.42, point);
      grad.addColorStop(1, point);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(7, len * 0.64), 8.8, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Depth-culled gradient chocolate tail
    const tail = skeleton.tail;
    ctx.lineCap = 'round';
    for (let i = 3; i < tail.length; i++) {
      const p0 = projectPoint(tail[i - 1]);
      const p1 = projectPoint(tail[i]);
      const occ = scene.sampleDepthAt(p1.x, p1.y, PART_TAIL);
      if (occ > p1.depth + 2.5) continue;
      const t = smoothstep(3, tail.length - 2, i);
      ctx.globalAlpha = t * 0.96;
      ctx.strokeStyle = point;
      ctx.lineWidth = tailRadius(i) * 2.25;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'ghost') {
    // Vertical spectral gradient: milky white head -> translucent misty ice-blue scalloped hem!
    ctx.save();
    const { minY, maxY } = scene.bounds;
    const grad = ctx.createLinearGradient(0, minY, 0, maxY);
    grad.addColorStop(0, 'rgba(248, 251, 255, 0.95)');
    grad.addColorStop(0.52, 'rgba(235, 244, 255, 0.82)');
    grad.addColorStop(0.82, 'rgba(184, 214, 246, 0.78)');
    grad.addColorStop(1, 'rgba(154, 196, 242, 0.62)');
    ctx.fillStyle = grad;
    ctx.fillRect(
      scene.bounds.minX - 10,
      minY - 10,
      scene.bounds.maxX - scene.bounds.minX + 20,
      maxY - minY + 20
    );

    // Subtle scalloped hem highlight rim
    const pBelly = projectPoint(quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.45));
    const glow = ctx.createRadialGradient(pBelly.x, pBelly.y + 18, 4, pBelly.x, pBelly.y + 14, 44);
    glow.addColorStop(0, 'rgba(162, 206, 248, 0.36)');
    glow.addColorStop(1, 'rgba(162, 206, 248, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(pBelly.x, pBelly.y + 14, 44, 0, TAU);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (coat.pattern === 'capybara') {
    const dark = coat.pointColor ?? '#4B3524';
    ctx.save();

    // Painter's-order depth-sorted dark tiny side ears & smooth dark lower-foot socks (ZERO X-ray bleed, ZERO floating paw jellybeans!)
    paintDepthSortedEllipsoids(ctx, scene, (e, legOrd) => {
      if (e.partMask === PART_EAR) {
        return { color: dark, inflate: 1.08 };
      }
      if (legOrd >= 5 && legOrd <= 6) {
        return { color: dark, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      if (legOrd >= 0 && legOrd <= 4) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Warm dark-brown snout shading confined cleanly to the blunt rectangular muzzle tip
    // (keeps the half-closed deadpan zen eyes crisp and high-contrast!)
    const snoutTip = headPoint(0, -1.8, 29.5);
    drawProjected3DPatch(
      ctx,
      snoutTip,
      skeleton.headAxes.z,
      12.6,
      10.2,
      0,
      dark,
      -0.25,
      true,
      scene,
      PART_HEAD
    );

    ctx.restore();
    return;
  }

  if (coat.pattern === 'shiba') {
    const cream = coat.bibColor ?? '#FAF1DE';
    ctx.save();

    // Painter's-order depth-sorted cream socks on all 4 paws (ZERO white dots on orange back!)
    paintDepthSortedEllipsoids(ctx, scene, (e, legOrd) => {
      if (legOrd >= 4 && legOrd <= 6) {
        return { color: cream, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Cream chest bib & lower belly
    const bibCenter: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 10.0 - backNormal.x * 4.0,
      y: skeleton.chest.y + bodyFwd.y * 10.0 - backNormal.y * 4.0,
      z: skeleton.chest.z + bodyFwd.z * 10.0 - backNormal.z * 4.0,
    };
    const bibNormal = norm3({
      x: bodyFwd.x * 0.85 - backNormal.x * 0.52,
      y: bodyFwd.y * 0.85 - backNormal.y * 0.52,
      z: bodyFwd.z * 0.85 - backNormal.z * 0.52,
    });
    drawProjected3DPatch(
      ctx,
      bibCenter,
      bibNormal,
      11.8,
      12.2,
      0,
      cream,
      0.04,
      false,
      scene,
      PART_TORSO
    );

    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 11.4,
      y: bellyPt.y - backNormal.y * 11.4,
      z: bellyPt.z - backNormal.z * 11.4,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      11.4,
      7.8,
      0,
      cream,
      -0.05,
      false,
      scene,
      PART_TORSO
    );

    // Thick cream inner-coil shading on the big high curled cinnamon-roll tail (depth-tested!)
    const shibaTail = getSpeciesTailChain(skeleton, rig, false);
    if (shibaTail.points.length >= 4) {
      ctx.strokeStyle = cream;
      ctx.lineCap = 'round';
      ctx.globalAlpha = 0.88;
      ctx.lineWidth = 5.4;
      let drawing = false;
      for (let i = 2; i < shibaTail.points.length - 1; i++) {
        const pt = projectPoint(shibaTail.points[i]);
        const occ = scene.sampleDepthAt(pt.x, pt.y + 1.6, PART_TAIL);
        if (occ > pt.depth + 2.5) {
          if (drawing) {
            ctx.stroke();
            drawing = false;
          }
          continue;
        }
        if (!drawing) {
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y + 1.8);
          drawing = true;
        } else {
          ctx.lineTo(pt.x, pt.y + 1.8);
        }
      }
      if (drawing) ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Cream urajiro muzzle & plush mochi cheeks (strict minFacing >= 0.08 + depth test: ZERO back-of-head bleed!)
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.34);
    const mAlpha = smoothstep(0.08, 0.34, muzzle.facing);
    if (mAlpha > 0.01) {
      const occ = scene.sampleDepthAt(muzzle.px, muzzle.py, PART_HEAD | PART_EAR);
      if (occ <= muzzle.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = mAlpha;
        ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
        ctx.fillStyle = cream;
        ctx.beginPath();
        ctx.ellipse(0, 1.8, 17.5, 9.8, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }

    for (const side of [-1, 1] as const) {
      const cheekPos = headPoint(side * 16.0, -7.2, 6.6);
      const cheekNormal = norm3({
        x: skeleton.headAxes.x.x * (side * 0.65) + skeleton.headAxes.z.x * 0.76,
        y: skeleton.headAxes.x.y * (side * 0.65) + skeleton.headAxes.z.y * 0.76,
        z: skeleton.headAxes.x.z * (side * 0.65) + skeleton.headAxes.z.z * 0.76,
      });
      drawProjected3DPatch(
        ctx,
        cheekPos,
        cheekNormal,
        12.2,
        8.6,
        side * 0.14,
        cream,
        0.08,
        false,
        scene,
        PART_HEAD | PART_EAR
      );
    }

    // Larger crisp cream maro eyebrows above the eyes
    for (const side of [-1, 1] as const) {
      const brow = computeSkullDecalFrame(skeleton, side * 0.43, 0.45);
      const bAlpha = smoothstep(0.08, 0.36, brow.facing);
      if (bAlpha <= 0.01) continue;
      const occ = scene.sampleDepthAt(brow.px, brow.py, PART_HEAD | PART_EAR);
      if (occ > brow.depth + 2.8) continue;
      ctx.save();
      ctx.globalAlpha = bAlpha;
      ctx.transform(brow.ux, brow.uy, brow.vx, brow.vy, brow.px, brow.py);
      ctx.fillStyle = cream;
      ctx.beginPath();
      ctx.ellipse(0, 0, 3.6, 2.4, side * -0.18, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'corgi') {
    const white = coat.bibColor ?? '#FFFDF8';
    ctx.save();

    // Painter's-order depth-sorted crisp white corgi socks on the 4 stubby legs (ZERO X-ray bleed!)
    paintDepthSortedEllipsoids(ctx, scene, (e, legOrd) => {
      if (legOrd >= 3 && legOrd <= 6) {
        return { color: white, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Bilateral plump peach/heart rump breeching (cream/white fluffy breeching + cute peach heart sheen!)
    const rumpDir: Vec3 = { x: -bodyFwd.x, y: -bodyFwd.y, z: -bodyFwd.z };
    const rumpFacing = dot3(rumpDir, VIEW_DIR);
    for (const side of [-1, 1] as const) {
      const lobeBreech: Vec3 = {
        x:
          skeleton.pelvis.x +
          bodyRight.x * (side * 6.4) -
          bodyFwd.x * 14.5 -
          bodyUp.x * 2.2,
        y:
          skeleton.pelvis.y +
          bodyRight.y * (side * 6.4) -
          bodyFwd.y * 14.5 -
          bodyUp.y * 2.2,
        z:
          skeleton.pelvis.z +
          bodyRight.z * (side * 6.4) -
          bodyFwd.z * 14.5 -
          bodyUp.z * 2.2,
      };
      const lobeNorm = norm3({
        x: rumpDir.x * 0.8 + bodyRight.x * (side * 0.45) - bodyUp.x * 0.35,
        y: rumpDir.y * 0.8 + bodyRight.y * (side * 0.45) - bodyUp.y * 0.35,
        z: rumpDir.z * 0.8 + bodyRight.z * (side * 0.45) - bodyUp.z * 0.35,
      });
      drawProjected3DPatch(
        ctx,
        lobeBreech,
        lobeNorm,
        8.6,
        9.4,
        side * 0.12,
        white,
        -0.02,
        true,
        scene,
        PART_TORSO
      );
    }

    // Subtle central peach-heart cleft line when viewing corgi butt from behind
    const buttAlpha = smoothstep(0.18, 0.55, rumpFacing);
    if (buttAlpha > 0.02) {
      const cleftTop = projectPoint({
        x: skeleton.pelvis.x - bodyFwd.x * 16.5 + bodyUp.x * 5.2,
        y: skeleton.pelvis.y - bodyFwd.y * 16.5 + bodyUp.y * 5.2,
        z: skeleton.pelvis.z - bodyFwd.z * 16.5 + bodyUp.z * 5.2,
      });
      const cleftBot = projectPoint({
        x: skeleton.pelvis.x - bodyFwd.x * 16.2 - bodyUp.x * 4.0,
        y: skeleton.pelvis.y - bodyFwd.y * 16.2 - bodyUp.y * 4.0,
        z: skeleton.pelvis.z - bodyFwd.z * 16.2 - bodyUp.z * 4.0,
      });
      ctx.save();
      ctx.globalAlpha = 0.36 * buttAlpha;
      ctx.strokeStyle = coat.rim;
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cleftTop.x, cleftTop.y);
      ctx.lineTo(cleftBot.x, cleftBot.y);
      ctx.stroke();
      ctx.restore();
    }

    // Continuous white corgi chest ruff & belly strip (NO floating white back-of-neck egg!)
    const collarCenter: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 10.2 - backNormal.x * 2.8,
      y: skeleton.chest.y + bodyFwd.y * 10.2 - backNormal.y * 2.8,
      z: skeleton.chest.z + bodyFwd.z * 10.2 - backNormal.z * 2.8,
    };
    drawProjected3DPatch(
      ctx,
      collarCenter,
      bodyFwd,
      15.8,
      13.2,
      0,
      white,
      -0.08,
      false,
      scene,
      PART_TORSO
    );

    // Side ruff flares connecting chest ruff cleanly toward cheeks on side profiles
    for (const side of [-1, 1] as const) {
      const ruffSide: Vec3 = {
        x: skeleton.chest.x + bodyRight.x * (side * 12.2) + bodyFwd.x * 4.5 - bodyUp.x * 1.5,
        y: skeleton.chest.y + bodyRight.y * (side * 12.2) + bodyFwd.y * 4.5 - bodyUp.y * 1.5,
        z: skeleton.chest.z + bodyRight.z * (side * 12.2) + bodyFwd.z * 4.5 - bodyUp.z * 1.5,
      };
      drawProjected3DPatch(
        ctx,
        ruffSide,
        norm3({
          x: bodyRight.x * (side * 0.85) + bodyFwd.x * 0.52,
          y: bodyRight.y * (side * 0.85) + bodyFwd.y * 0.52,
          z: bodyRight.z * (side * 0.85) + bodyFwd.z * 0.52,
        }),
        9.4,
        10.2,
        side * -0.2,
        white,
        0.04,
        false,
        scene,
        PART_TORSO
      );
    }

    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 10.8,
      y: bellyPt.y - backNormal.y * 10.8,
      z: bellyPt.z - backNormal.z * 10.8,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      13.6,
      7.8,
      0,
      white,
      -0.08,
      false,
      scene,
      PART_TORSO
    );

    // Warm peach inner-ear triangles on huge rounded corgi fox ears
    drawInnerEarTriangle(
      ctx,
      skeleton,
      scene,
      '#F8C6AA',
      0.75,
      rig.earLenScale,
      rig.earOutwardShift
    );

    // White lower muzzle + vertical forehead blaze (strict minFacing + depth test)
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.32);
    const mAlpha = smoothstep(0.08, 0.34, muzzle.facing);
    if (mAlpha > 0.01) {
      const occ = scene.sampleDepthAt(muzzle.px, muzzle.py, PART_HEAD | PART_EAR);
      if (occ <= muzzle.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = mAlpha;
        ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
        ctx.fillStyle = white;
        ctx.beginPath();
        ctx.ellipse(0, 1.5, 14.5, 8.2, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }

    const blaze = computeSkullDecalFrame(skeleton, 0, 0.14);
    const bAlpha = smoothstep(0.08, 0.36, blaze.facing);
    if (bAlpha > 0.01) {
      const occ = scene.sampleDepthAt(blaze.px, blaze.py, PART_HEAD | PART_EAR);
      if (occ <= blaze.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = bAlpha;
        ctx.transform(blaze.ux, blaze.uy, blaze.vx, blaze.vy, blaze.px, blaze.py);
        ctx.fillStyle = white;
        ctx.beginPath();
        ctx.moveTo(0, -14.0);
        ctx.quadraticCurveTo(4.2, -5.0, 5.2, 7.5);
        ctx.lineTo(-5.2, 7.5);
        ctx.quadraticCurveTo(-4.2, -5.0, 0, -14.0);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'panda') {
    const black = coat.patchColor ?? '#1A1A1E';
    ctx.save();

    // Build dorsal black shoulder saddle arch connecting legFL.hip -> upper back -> legFR.hip
    // Inserted into the SAME painter's-order depth sort so the big round white belly & white chest stay CLEAN WHITE!
    const saddleExtras: PainterEntry[] = [];
    const upperBackBase = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.82);
    const saddlePoints: Array<{ pt: Vec3; r: number }> = [
      {
        pt: {
          x: upperBackBase.x - bodyRight.x * 13.5 + backNormal.x * 8.5,
          y: upperBackBase.y - bodyRight.y * 13.5 + backNormal.y * 8.5,
          z: upperBackBase.z - bodyRight.z * 13.5 + backNormal.z * 8.5,
        },
        r: 10.5,
      },
      {
        pt: {
          x: upperBackBase.x - bodyRight.x * 7.2 + backNormal.x * 13.2,
          y: upperBackBase.y - bodyRight.y * 7.2 + backNormal.y * 13.2,
          z: upperBackBase.z - bodyRight.z * 7.2 + backNormal.z * 13.2,
        },
        r: 10.8,
      },
      {
        pt: {
          x: upperBackBase.x + backNormal.x * 14.8,
          y: upperBackBase.y + backNormal.y * 14.8,
          z: upperBackBase.z + backNormal.z * 14.8,
        },
        r: 11.2,
      },
      {
        pt: {
          x: upperBackBase.x + bodyRight.x * 7.2 + backNormal.x * 13.2,
          y: upperBackBase.y + bodyRight.y * 7.2 + backNormal.y * 13.2,
          z: upperBackBase.z + bodyRight.z * 7.2 + backNormal.z * 13.2,
        },
        r: 10.8,
      },
      {
        pt: {
          x: upperBackBase.x + bodyRight.x * 13.5 + backNormal.x * 8.5,
          y: upperBackBase.y + bodyRight.y * 13.5 + backNormal.y * 8.5,
          z: upperBackBase.z + bodyRight.z * 13.5 + backNormal.z * 8.5,
        },
        r: 10.5,
      },
    ];
    for (let i = 0; i < saddlePoints.length; i++) {
      const sp = saddlePoints[i];
      const proj = projectPoint(sp.pt);
      saddleExtras.push({
        depth: proj.depth + 2.5,
        draw: () => {
          ctx.fillStyle = black;
          ctx.beginPath();
          ctx.arc(proj.x, proj.y, sp.r, 0, TAU);
          ctx.fill();
        },
      });
    }

    // Strict painter's-order depth sort: white torso/belly & white head stay CLEAN WHITE,
    // black legs, black ears, black stub tail, and dorsal shoulder saddle sort cleanly in 3D!
    paintDepthSortedEllipsoids(
      ctx,
      scene,
      (e, legOrd) => {
        if (legOrd >= 0) {
          return { color: black, inflate: 1.08 };
        }
        if (e.partMask === PART_EAR) {
          return { color: black, inflate: 1.08 };
        }
        if (e.partMask === PART_TAIL) {
          return { color: black, inflate: 1.06 };
        }
        if (e.partMask & (PART_TORSO | PART_HEAD)) {
          return { color: coat.fur, inflate: 1.02 };
        }
        return null;
      },
      saddleExtras
    );

    // Tightened slanted black panda eye patches (cleanly separated from chin/chest!)
    for (const side of [-1, 1] as const) {
      const eyePatch = computeSkullDecalFrame(skeleton, side * 0.5, 0.08);
      const epAlpha = smoothstep(0.06, 0.36, eyePatch.facing);
      if (epAlpha <= 0.01) continue;
      const occ = scene.sampleDepthAt(eyePatch.px, eyePatch.py, PART_HEAD | PART_EAR);
      if (occ > eyePatch.depth + 2.8) continue;
      ctx.save();
      ctx.globalAlpha = epAlpha;
      ctx.transform(
        eyePatch.ux,
        eyePatch.uy,
        eyePatch.vx,
        eyePatch.vy,
        eyePatch.px,
        eyePatch.py
      );
      ctx.fillStyle = black;
      ctx.beginPath();
      ctx.ellipse(side * 0.6, 0.4, 8.8, 7.2, side * 0.34, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'bunny') {
    const pink = coat.innerEarColor ?? '#F7B4C4';
    ctx.save();

    // Pure-white (#FFFFFF) prominent pom-pom cotton tail painted in painter's order so it pops crisply!
    paintDepthSortedEllipsoids(ctx, scene, (e) => {
      if (e.partMask === PART_TAIL) {
        return { color: '#FFFFFF', inflate: 1.06 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Plump soft-pink inner-ear ovals projected cleanly onto the tall velvety bunny ears
    const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
    const earAlpha = smoothstep(-0.04, 0.34, headFacing);
    if (earAlpha > 0.01) {
      ctx.fillStyle = pink;
      ctx.globalAlpha = 0.88 * earAlpha;
      for (const [ear, side] of [
        [skeleton.earL, -1] as const,
        [skeleton.earR, 1] as const,
      ]) {
        const spine = getBunnyEarSpine(ear, side, skeleton);
        const pMid = projectPoint(spine[2]);
        const occ = scene.sampleDepthAt(pMid.x, pMid.y, PART_EAR | PART_HEAD);
        if (occ > pMid.depth + 3.5) continue;

        const pStart = projectPoint(spine[1]);
        const pEnd = projectPoint(spine[4]);
        const cx = (pStart.x + pEnd.x) * 0.5;
        const cy = (pStart.y + pEnd.y) * 0.5;
        const ang = Math.atan2(pEnd.y - pStart.y, pEnd.x - pStart.x);
        const len = Math.max(8, Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) * 0.62);
        ctx.beginPath();
        ctx.ellipse(cx, cy, len, 4.0, ang, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Soft permanent bunny blush cheeks (strict minFacing + depth test)
    for (const side of [-1, 1] as const) {
      const cheek = computeSkullDecalFrame(skeleton, side * 0.78, -0.18);
      const cAlpha = smoothstep(0.08, 0.38, cheek.facing);
      if (cAlpha <= 0.01) continue;
      const occ = scene.sampleDepthAt(cheek.px, cheek.py, PART_HEAD | PART_EAR);
      if (occ > cheek.depth + 2.8) continue;
      ctx.save();
      ctx.globalAlpha = 0.42 * cAlpha;
      ctx.transform(cheek.ux, cheek.uy, cheek.vx, cheek.vy, cheek.px, cheek.py);
      ctx.fillStyle = pink;
      ctx.beginPath();
      ctx.ellipse(0, 0, 6.2, 4.2, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'duck') {
    const orange = coat.beakColor ?? '#F59B23';
    ctx.save();

    // Painter's-order depth sort:
    // - PART_BEAK -> orange, occluded cleanly by white PART_HEAD in Back 3/4 view!
    // - PART_LEG_BL | PART_LEG_BR -> orange (ONLY 2 biped webbed feet, ZERO front legs!), occluded cleanly by egg torso!
    paintDepthSortedEllipsoids(ctx, scene, (e) => {
      if (e.partMask === PART_BEAK) {
        return { color: orange, inflate: 1.08 };
      }
      if (e.partMask === PART_LEG_BL || e.partMask === PART_LEG_BR) {
        return { color: orange, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD | PART_WING | PART_TAIL)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Subtle fanned toe-webbing lines on visible webbed feet
    for (const [leg, mask] of [
      [skeleton.legBL, PART_LEG_BL] as const,
      [skeleton.legBR, PART_LEG_BR] as const,
    ]) {
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      const occ = scene.sampleDepthAt(pToe.x, pToe.y, mask);
      if (occ > pToe.depth + 2.5) continue;
      const dirX = pToe.x - pPaw.x;
      const dirY = pToe.y - pPaw.y;
      const dLen = Math.hypot(dirX, dirY);
      if (dLen < 0.8) continue;
      const fx = dirX / dLen;
      const fy = dirY / dLen;
      const rx = -fy;
      const ry = fx;

      ctx.strokeStyle = '#B8640C';
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const spread of [-0.45, 0, 0.45]) {
        ctx.moveTo(pPaw.x + fx * 1.5, pPaw.y + fy * 1.5);
        ctx.lineTo(
          pToe.x + fx * 1.8 + rx * spread * 6.0,
          pToe.y + fy * 1.8 + ry * spread * 6.0
        );
      }
      ctx.stroke();
    }

    // Crisp feathered wing contour lines on the protruding side wings
    const wings = getDuckWingTransforms(skeleton);
    for (let i = 0; i < wings.length; i++) {
      const w = wings[i];
      const wingNormal = {
        x: w.right.x * w.side,
        y: w.right.y * w.side,
        z: w.right.z * w.side,
      };
      const facing = dot3(wingNormal, VIEW_DIR);
      const wAlpha = smoothstep(-0.08, 0.34, facing);
      if (wAlpha <= 0.01) continue;

      const pWing = projectPoint(w.center);
      const occ = scene.sampleDepthAt(pWing.x, pWing.y, PART_WING);
      if (occ > pWing.depth + 3.2) continue;

      const fwd2d = projectDir2D(w.fwd);
      const ang = Math.atan2(fwd2d.y, fwd2d.x);
      ctx.save();
      ctx.globalAlpha = 0.72 * wAlpha;
      ctx.translate(pWing.x, pWing.y);
      ctx.rotate(ang);
      ctx.strokeStyle = coat.rim;
      ctx.lineWidth = 1.9;
      ctx.lineCap = 'round';
      // Outer feathered wing contour arc + two subtle feather notches
      ctx.beginPath();
      ctx.arc(0, 0.5, 11.0, 0.15, Math.PI - 0.12);
      ctx.stroke();
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.moveTo(-4.5, 4.5);
      ctx.quadraticCurveTo(-8.5, 3.0, -10.5, 0.5);
      ctx.moveTo(-1.0, 7.2);
      ctx.quadraticCurveTo(-5.5, 6.2, -8.2, 3.8);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'redPanda') {
    const dark = coat.pointColor ?? '#3A1E15';
    const white = coat.bibColor ?? '#FAF2E4';
    ctx.save();

    // Painter's-order depth-sorted chunky dark-brown legs (NEVER bleed through rufous back!)
    paintDepthSortedEllipsoids(ctx, scene, (e, legOrd) => {
      if (legOrd >= 0) {
        return { color: dark, inflate: 1.08 };
      }
      if (e.partMask & (PART_TORSO | PART_HEAD | PART_EAR | PART_TAIL)) {
        return { color: coat.fur, inflate: 1.02 };
      }
      return null;
    });

    // Dark-brown belly strip (depth-tested!)
    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 11.0,
      y: bellyPt.y - backNormal.y * 11.0,
      z: bellyPt.z - backNormal.z * 11.0,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      13.2,
      8.8,
      0,
      dark,
      -0.08,
      false,
      scene,
      PART_TORSO
    );

    // Depth-culled bold alternating dark-brown rings + dark tip along the huge low horizontal striped tail
    const rpTail = getSpeciesTailChain(skeleton, rig, false);
    ctx.strokeStyle = dark;
    ctx.lineCap = 'round';
    for (let i = 2; i < rpTail.points.length - 1; i += 2) {
      const pPrev = projectPoint(rpTail.points[i - 1]);
      const pCur = projectPoint(rpTail.points[i]);
      const pNext = projectPoint(rpTail.points[i + 1]);
      const occ = scene.sampleDepthAt(pCur.x, pCur.y, PART_TAIL);
      if (occ > pCur.depth + 2.6) continue;

      const tx = pNext.x - pPrev.x;
      const ty = pNext.y - pPrev.y;
      const tl = Math.hypot(tx, ty);
      if (tl < 0.4) continue;
      const nx = -ty / tl;
      const ny = tx / tl;
      const r = rpTail.radii[i] * 1.06;
      ctx.lineWidth = Math.max(4.6, r * 0.54);
      ctx.beginPath();
      ctx.moveTo(pCur.x - nx * r, pCur.y - ny * r);
      ctx.lineTo(pCur.x + nx * r, pCur.y + ny * r);
      ctx.stroke();
    }
    if (rpTail.points.length >= 2) {
      const pTip = projectPoint(rpTail.points[rpTail.points.length - 1]);
      const occ = scene.sampleDepthAt(pTip.x, pTip.y, PART_TAIL);
      if (occ <= pTip.depth + 2.6) {
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.arc(pTip.x, pTip.y, rpTail.radii[rpTail.radii.length - 1] * 1.08, 0, TAU);
        ctx.fill();
      }
    }

    // Clean curved white outer ear rim arch (NO center toothpick stick!)
    const { x: hx, z: hz } = skeleton.headAxes;
    const hs = rig.headScale;
    for (const [ear, side] of [
      [skeleton.earL, -1] as const,
      [skeleton.earR, 1] as const,
    ]) {
      const rawAxis = sub3(ear.tip, ear.base);
      const tip: Vec3 = {
        x: ear.base.x + rawAxis.x * rig.earLenScale + hx.x * (side * rig.earOutwardShift * hs),
        y: ear.base.y + rawAxis.y * rig.earLenScale + hx.y * (side * rig.earOutwardShift * hs),
        z: ear.base.z + rawAxis.z * rig.earLenScale + hx.z * (side * rig.earOutwardShift * hs),
      };
      const midCheck = projectPoint(lerp3(ear.base, tip, 0.58));
      const occ = scene.sampleDepthAt(midCheck.x, midCheck.y, PART_EAR);
      if (occ > midCheck.depth + 3.2) continue;

      const eUp = norm3(sub3(tip, ear.base));
      const dotF = dot3(hz, eUp);
      let eFront: Vec3 = {
        x: hz.x - eUp.x * dotF,
        y: hz.y - eUp.y * dotF,
        z: hz.z - eUp.z * dotF,
      };
      eFront = len3(eFront) > 1e-4 ? norm3(eFront) : hx;
      // Outward lateral vector pointing away from crown center
      const rawSide = norm3(cross3(eUp, eFront));
      const outSign = dot3(rawSide, hx) * side >= 0 ? 1 : -1;
      const eOut: Vec3 = {
        x: rawSide.x * outSign,
        y: rawSide.y * outSign,
        z: rawSide.z * outSign,
      };

      const pOuterBase = projectPoint({
        x: lerp3(ear.base, tip, 0.2).x + eOut.x * (8.4 * hs),
        y: lerp3(ear.base, tip, 0.2).y + eOut.y * (8.4 * hs),
        z: lerp3(ear.base, tip, 0.2).z + eOut.z * (8.4 * hs),
      });
      const pOuterMid = projectPoint({
        x: lerp3(ear.base, tip, 0.6).x + eOut.x * (6.2 * hs),
        y: lerp3(ear.base, tip, 0.6).y + eOut.y * (6.2 * hs),
        z: lerp3(ear.base, tip, 0.6).z + eOut.z * (6.2 * hs),
      });
      const pTip = projectPoint(tip);
      const pInnerUpper = projectPoint({
        x: lerp3(ear.base, tip, 0.68).x - eOut.x * (4.6 * hs),
        y: lerp3(ear.base, tip, 0.68).y - eOut.y * (4.6 * hs),
        z: lerp3(ear.base, tip, 0.68).z - eOut.z * (4.6 * hs),
      });

      ctx.strokeStyle = white;
      ctx.lineWidth = 3.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pOuterBase.x, pOuterBase.y);
      ctx.quadraticCurveTo(pOuterMid.x, pOuterMid.y, pTip.x, pTip.y);
      ctx.quadraticCurveTo(
        lerp(pTip.x, pInnerUpper.x, 0.5),
        lerp(pTip.y, pInnerUpper.y, 0.5) - 1.2,
        pInnerUpper.x,
        pInnerUpper.y
      );
      ctx.stroke();
    }

    // White muzzle, wide triangular white cheek fluff, bold white eyebrows & clean russet tear stripes
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.32);
    const mAlpha = smoothstep(0.08, 0.34, muzzle.facing);
    if (mAlpha > 0.01) {
      const occ = scene.sampleDepthAt(muzzle.px, muzzle.py, PART_HEAD | PART_EAR);
      if (occ <= muzzle.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = mAlpha;
        ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
        ctx.fillStyle = white;
        ctx.beginPath();
        ctx.ellipse(0, 1.2, 11.6, 7.4, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }

    for (const side of [-1, 1] as const) {
      // Wide triangular white cheek fluff (strict minFacing >= 0.08 + depth test)
      const cheek = computeSkullDecalFrame(skeleton, side * 0.84, -0.18);
      const cAlpha = smoothstep(0.08, 0.36, cheek.facing);
      if (cAlpha > 0.01) {
        const occ = scene.sampleDepthAt(cheek.px, cheek.py, PART_HEAD | PART_EAR);
        if (occ <= cheek.depth + 2.8) {
          ctx.save();
          ctx.globalAlpha = cAlpha;
          ctx.transform(cheek.ux, cheek.uy, cheek.vx, cheek.vy, cheek.px, cheek.py);
          ctx.fillStyle = white;
          ctx.beginPath();
          ctx.moveTo(-side * 7.8, -4.8);
          ctx.quadraticCurveTo(side * 3.5, -5.2, side * 9.8, 0.8);
          ctx.quadraticCurveTo(side * 2.5, 7.2, -side * 7.2, 5.0);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      // Bold white eyebrows
      const brow = computeSkullDecalFrame(skeleton, side * 0.44, 0.44);
      const bAlpha = smoothstep(0.08, 0.36, brow.facing);
      if (bAlpha > 0.01) {
        const occ = scene.sampleDepthAt(brow.px, brow.py, PART_HEAD | PART_EAR);
        if (occ <= brow.depth + 2.8) {
          ctx.save();
          ctx.globalAlpha = bAlpha;
          ctx.transform(brow.ux, brow.uy, brow.vx, brow.vy, brow.px, brow.py);
          ctx.fillStyle = white;
          ctx.beginPath();
          ctx.ellipse(0, 0, 3.8, 2.5, side * -0.15, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }

      // Clean russet-chocolate tear stripe beneath eye
      const tear = computeSkullDecalFrame(skeleton, side * 0.46, -0.22);
      const tAlpha = smoothstep(0.08, 0.36, tear.facing);
      if (tAlpha > 0.01) {
        const occ = scene.sampleDepthAt(tear.px, tear.py, PART_HEAD | PART_EAR);
        if (occ <= tear.depth + 2.8) {
          ctx.save();
          ctx.globalAlpha = 0.82 * tAlpha;
          ctx.transform(tear.ux, tear.uy, tear.vx, tear.vy, tear.px, tear.py);
          ctx.fillStyle = dark;
          ctx.beginPath();
          ctx.ellipse(0, 0.4, 2.5, 4.4, side * 0.12, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }
}

function drawSingleEye(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  coat: CoatStyle,
  rig: SpeciesRig,
  side: -1 | 1,
  eyeColor: string
): void {
  const derp = clamp(pose.eyes.derp, -1, 1);
  const crossDerp = Math.max(0, derp);
  const wallDerp = Math.max(0, -derp);

  const r =
    CAT_DIMENSIONS.eyeRadius *
    rig.eyeRadiusScale *
    (1 + crossDerp * 0.08 + side * wallDerp * 0.045);
  const strokeW = CAT_DIMENSIONS.eyeStroke * rig.eyeStrokeScale;
  const open = clamp(pose.eyes.open, 0, 1.25);
  const happy = clamp(pose.eyes.happy, 0, 1);
  const dizzy = clamp(pose.eyes.dizzy, 0, 1);
  const darkFur = coat.id === 'black' || coat.id === 'tuxedo';

  // 1. Bold counter-rotating cartoon dizzy spirals (@ @)
  if (dizzy > 0.05) {
    ctx.save();
    ctx.globalAlpha *= dizzy;

    ctx.fillStyle = darkFur ? 'rgba(10, 10, 14, 0.92)' : coat.eye;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.96, 0, TAU);
    ctx.fill();

    if (!darkFur) {
      ctx.strokeStyle = coat.lid;
      ctx.lineWidth = strokeW * 0.7;
      ctx.stroke();
    }

    const spinDir = side;
    const rot = pose.eyes.phase * 5.2 * spinDir;
    ctx.rotate(rot);
    ctx.strokeStyle = darkFur ? eyeColor : coat.lid;
    ctx.lineWidth = strokeW * 1.28;
    ctx.lineCap = 'round';
    ctx.beginPath();
    const turns = 2.3;
    const steps = 34;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const a = u * turns * TAU;
      const rad = u * r * 0.92;
      const x = Math.cos(a) * rad;
      const y = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
    if (dizzy >= 0.95) return;
  }

  // 2. Thick, bouncy, joyful happy (^ ^) arches
  if (happy > 0.05) {
    ctx.save();
    ctx.globalAlpha *= happy * (1 - dizzy);
    ctx.strokeStyle = darkFur ? eyeColor : coat.lid;
    ctx.lineWidth = strokeW * 1.65;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-r * 0.86, r * 0.28);
    ctx.quadraticCurveTo(0, -r * 0.96, r * 0.86, r * 0.28);
    ctx.stroke();
    ctx.restore();
    if (happy >= 0.95) return;
  }

  const baseAlpha = (1 - happy) * (1 - dizzy);
  if (baseAlpha <= 0.02) return;

  ctx.save();
  ctx.globalAlpha *= baseAlpha;

  // 3. Peaceful closed / sleeping curved arcs (u u) with tiny outer lash
  if (open <= 0.14) {
    ctx.strokeStyle = darkFur ? eyeColor : coat.lid;
    ctx.globalAlpha *= darkFur ? 0.84 : 0.9;
    ctx.lineWidth = strokeW * 1.28;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-r * 0.78, -r * 0.06);
    ctx.quadraticCurveTo(0, r * 0.56, r * 0.78, -r * 0.06);
    ctx.stroke();

    ctx.lineWidth = strokeW * 0.85;
    ctx.beginPath();
    ctx.moveTo(side * r * 0.72, -r * 0.02);
    ctx.lineTo(side * r * 0.96, -r * 0.24);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 4. Open / blinking matte flat blank derpy eyes (ZERO eye catchlights strictly!)
  const scaleY = clamp(open * (1 + crossDerp * 0.06), 0.15, 1.22);
  ctx.scale(1, scaleY);

  const rawGx =
    clamp(pose.eyes.lookX, -1, 1) * r * 0.24 -
    side * crossDerp * r * 0.34 +
    side * wallDerp * r * 0.32;
  const rawGy =
    clamp(-pose.eyes.lookY, -1, 1) * r * 0.18 - side * wallDerp * r * 0.16;
  const gLen = Math.hypot(rawGx, rawGy);
  const maxG = r * 0.38;
  const gx = gLen > maxG ? (rawGx / gLen) * maxG : rawGx;
  const gy = gLen > maxG ? (rawGy / gLen) * maxG : rawGy;

  // Capybara iconic crisp half-lidded deadpan zen eyes (zero catchlights)
  if (coat.relaxedEyes) {
    const capR = r * 0.86;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, capR, 0, TAU);
    ctx.fillStyle = eyeColor;
    ctx.fill();
    ctx.clip();

    ctx.fillStyle = coat.pupil ?? '#18110D';
    ctx.beginPath();
    ctx.arc(gx * 0.45, Math.max(0.4, gy * 0.35 + capR * 0.12), capR * 0.56, 0, TAU);
    ctx.fill();

    ctx.fillStyle = coat.fur;
    ctx.fillRect(-capR * 1.2, -capR * 1.2, capR * 2.4, capR * 1.22);
    ctx.restore();

    ctx.strokeStyle = coat.lid;
    ctx.lineWidth = strokeW * 1.38;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-capR * 1.08, 0.1);
    ctx.lineTo(capR * 1.08, 0.1);
    ctx.stroke();

    ctx.lineWidth = strokeW * 0.82;
    ctx.beginPath();
    ctx.arc(0, 0, capR, 0.08, Math.PI - 0.08);
    ctx.stroke();

    ctx.restore();
    return;
  }

  // Solid blank void/button eyes (Ghost Cat, Chonky Bunny, Derpy Duck — zero catchlights!)
  const isButtonEye =
    coat.id === 'ghost' || coat.id === 'bunny' || coat.id === 'duck';
  if (isButtonEye) {
    const br = r * lerp(0.76, 0.84, crossDerp);
    ctx.fillStyle = eyeColor;
    ctx.beginPath();
    ctx.ellipse(gx * 0.38, gy * 0.38, br, br * 1.03, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (coat.pupil === null) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.95, 0, TAU);
    ctx.fillStyle = eyeColor;
    ctx.fill();
    ctx.clip();

    const pMax = r * 0.26;
    const pLen = Math.hypot(gx, gy);
    const px = pLen > pMax ? (gx / pLen) * pMax : gx;
    const py = pLen > pMax ? (gy / pLen) * pMax : gy;
    const pr = r * lerp(0.56, 0.64, crossDerp);

    ctx.fillStyle = '#07070B';
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = eyeColor;
    ctx.lineWidth = strokeW * 0.72;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.92, 0, TAU);
    ctx.stroke();
  } else {
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.94, 0, TAU);
    ctx.fillStyle = eyeColor;
    ctx.fill();
    ctx.clip();

    const pupilRx = r * lerp(0.41, 0.54, crossDerp);
    const pupilRy = r * lerp(0.45, 0.56, crossDerp);
    ctx.fillStyle = coat.pupil;
    ctx.beginPath();
    ctx.ellipse(gx, gy, pupilRx, pupilRy, 0, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = coat.lid;
    ctx.lineWidth = strokeW * 0.88;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.94, 0, TAU);
    ctx.stroke();
  }

  ctx.restore();
}

function drawFaceDecals(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton,
  scene: CatSdfScene,
  coat: CoatStyle
): void {
  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const lookAz = clamp(pose.eyes.lookX, -1, 1) * 0.14;
  const lookEl = clamp(pose.eyes.lookY, -1, 1) * 0.11;
  const derp = clamp(pose.eyes.derp, -1, 1);
  const crossDerp = Math.max(0, derp);
  const wallDerp = Math.max(0, -derp);
  const darkFace = coat.id === 'black' || coat.id === 'siamese';

  // Clip blush & eyes strictly inside scene.silhouetteLoops so eye rims NEVER bulge outside
  // the skull contour in pure Side Profile / Side Run!
  if (scene.silhouetteLoops.length > 0) {
    ctx.save();
    ctx.beginPath();
    traceSmoothLoops(ctx, scene.silhouetteLoops);
    ctx.clip('nonzero');

    // 0. Anime Cheek Blush Pads (+ diagonal /// hash strokes when blush > 0.55)
    const blush = clamp(pose.fx.blush, 0, 1);
    if (blush > 0.02) {
      for (const side of [-1, 1] as const) {
        const bFrame = computeSkullDecalFrame(
          skeleton,
          side * 0.72 + lookAz * 0.2,
          -0.14
        );
        const bFaceAlpha = smoothstep(0.05, 0.36, bFrame.facing);
        if (bFaceAlpha <= 0.01) continue;

        const occluderDepth = scene.sampleDepthAt(
          bFrame.px,
          bFrame.py,
          PART_HEAD | PART_EAR
        );
        if (occluderDepth > bFrame.depth + 2.8) continue;

        ctx.save();
        ctx.globalAlpha = bFaceAlpha;
        ctx.transform(
          bFrame.ux,
          bFrame.uy,
          bFrame.vx,
          bFrame.vy,
          bFrame.px,
          bFrame.py
        );

        const padOpacity = (darkFace ? 0.58 : 0.48) * blush;
        const rx = 5.4;
        const ry = 3.2;

        ctx.save();
        ctx.scale(1, ry / rx);
        const grad = ctx.createRadialGradient(0, 0, rx * 0.15, 0, 0, rx);
        grad.addColorStop(0, `rgba(255, 118, 146, ${padOpacity.toFixed(3)})`);
        grad.addColorStop(0.6, `rgba(255, 118, 146, ${(padOpacity * 0.65).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 118, 146, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, TAU);
        ctx.fill();
        ctx.restore();

        if (blush > 0.55) {
          const hashAlpha = smoothstep(0.55, 0.85, blush) * 0.82;
          ctx.strokeStyle = `rgba(255, 92, 128, ${hashAlpha.toFixed(3)})`;
          ctx.lineWidth = 1.05;
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (const ox of [-2.1, 0, 2.1]) {
            ctx.moveTo(ox - 0.65, 1.35);
            ctx.lineTo(ox + 0.65, -1.35);
          }
          ctx.stroke();
        }

        ctx.restore();
      }
    }

    // 1. Eyes (species-aware placement from rig.eyeAz / rig.eyeEl)
    const baseEyeAz = rig.eyeAz;
    const baseEyeEl = rig.eyeEl;

    const eyeConfigs: Array<{
      side: -1 | 1;
      az: number;
      el: number;
      color: string;
    }> = [
      {
        side: -1,
        az: -baseEyeAz + lookAz + crossDerp * 0.048 - wallDerp * 0.062,
        el: baseEyeEl + lookEl - wallDerp * 0.045,
        color: coat.eye,
      },
      {
        side: 1,
        az: baseEyeAz + lookAz - crossDerp * 0.048 + wallDerp * 0.062,
        el: baseEyeEl + lookEl + wallDerp * 0.045,
        color: coat.eyeSecondary ?? coat.eye,
      },
    ];

    for (let i = 0; i < eyeConfigs.length; i++) {
      const cfg = eyeConfigs[i];
      const frame = computeSkullDecalFrame(skeleton, cfg.az, cfg.el);
      const faceAlpha = smoothstep(0.06, 0.36, frame.facing);
      if (faceAlpha <= 0.01) continue;

      const occluderDepth = scene.sampleDepthAt(
        frame.px,
        frame.py,
        PART_HEAD | PART_EAR
      );
      if (occluderDepth > frame.depth + 2.8) continue;

      ctx.save();
      ctx.globalAlpha = faceAlpha;
      ctx.transform(frame.ux, frame.uy, frame.vx, frame.vy, frame.px, frame.py);
      drawSingleEye(ctx, pose, coat, rig, cfg.side, cfg.color);
      ctx.restore();
    }

    ctx.restore();
  }

  // 2. Unclipped 3D Protruding Duck Beak / Capybara Snout / Muzzle / Mouth
  const mouthOpen = clamp(pose.mouth.open, 0, 1.25);
  const blep = rig.disableBlep ? 0 : clamp(pose.mouth.blep, 0, 1);

  if (rig.snoutStyle === 'duckBeak') {
    // Depth-checked against PART_HEAD (NOT excluded!) so duck beak NEVER draws onto back of skull in Back 3/4!
    const beakCenter3D = skeleton.internal.headPoint(0, -4.4, 25.4);
    const pBeak = projectPoint(beakCenter3D);
    const beakFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
    const beakAlpha = smoothstep(-0.22, 0.08, beakFacing);
    if (beakAlpha > 0.01) {
      const occluderDepth = scene.sampleDepthAt(
        pBeak.x,
        pBeak.y,
        PART_BEAK | PART_EAR
      );
      if (occluderDepth <= pBeak.depth + 2.2) {
        const up2d = projectDir2D(skeleton.headAxes.y);
        const beakTilt = Math.atan2(up2d.x, -up2d.y);
        const orange = coat.beakColor ?? '#F59B23';
        const openGap =
          mouthOpen > 0.06
            ? smoothstep(0.06, 0.25, mouthOpen) * mouthOpen * 4.8
            : 0;

        ctx.save();
        ctx.globalAlpha *= beakAlpha;
        ctx.translate(pBeak.x, pBeak.y);
        ctx.rotate(beakTilt);

        if (openGap > 0.35) {
          ctx.fillStyle = coat.mouth;
          ctx.beginPath();
          ctx.ellipse(0, 1.4 + openGap * 0.35, 8.8, 2.2 + openGap * 0.85, 0, 0, TAU);
          ctx.fill();

          ctx.fillStyle = coat.tongue;
          ctx.beginPath();
          ctx.ellipse(0, 2.2 + openGap * 0.55, 5.4, 1.8 + openGap * 0.42, 0, 0, TAU);
          ctx.fill();
        }

        // Lower rounded duck bill
        ctx.fillStyle = '#E08212';
        ctx.strokeStyle = '#9E5408';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.ellipse(0, 2.1 + openGap * 0.72, 9.8, 3.5, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();

        // Upper plump flat duck bill
        ctx.fillStyle = orange;
        ctx.strokeStyle = '#9E5408';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(0, -0.6 - openGap * 0.26, 11.8, 4.5, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();

        if (beakFacing > 0.15) {
          ctx.fillStyle = '#8F4C08';
          ctx.beginPath();
          ctx.ellipse(-2.8, -1.6 - openGap * 0.26, 1.0, 0.65, -0.2, 0, TAU);
          ctx.ellipse(2.8, -1.6 - openGap * 0.26, 1.0, 0.65, 0.2, 0, TAU);
          ctx.fill();
        }

        ctx.restore();
      }
    }
  } else {
    const muzzleFrame = computeSkullDecalFrame(skeleton, lookAz * 0.35, -0.17);
    if (rig.snoutStyle === 'capybara') {
      const capSnout = projectPoint(skeleton.internal.headPoint(0, -2.0, 36.2));
      muzzleFrame.px = capSnout.x;
      muzzleFrame.py = capSnout.y;
      muzzleFrame.depth = capSnout.depth;
    } else if (rig.snoutStyle === 'canine') {
      const dogSnout = projectPoint(skeleton.internal.headPoint(0, -4.6, 26.8));
      muzzleFrame.px = lerp(muzzleFrame.px, dogSnout.x, 0.55);
      muzzleFrame.py = lerp(muzzleFrame.py, dogSnout.y, 0.55);
      muzzleFrame.depth = Math.max(muzzleFrame.depth, dogSnout.depth);
    }

    const muzzleAlpha = smoothstep(0.14, 0.42, muzzleFrame.facing);
    if (muzzleAlpha > 0.01) {
      const occluderDepth = scene.sampleDepthAt(
        muzzleFrame.px,
        muzzleFrame.py,
        PART_HEAD | PART_EAR
      );
      if (occluderDepth <= muzzleFrame.depth + 2.8) {
        ctx.save();
        ctx.globalAlpha = muzzleAlpha;
        ctx.transform(
          muzzleFrame.ux,
          muzzleFrame.uy,
          muzzleFrame.vx,
          muzzleFrame.vy,
          muzzleFrame.px,
          muzzleFrame.py
        );

        // 2a. Goofy blep tongue (disabled for zen capybara!)
        if (blep > 0.04 && mouthOpen < 0.35) {
          const blepFade = blep * (1 - smoothstep(0.16, 0.35, mouthOpen));
          if (blepFade > 0.02) {
            const wobble = Math.sin(pose.fx.phase * 7.5) * 0.14 * blep;
            const tw = lerp(2.0, 3.35, blep);
            const th = lerp(1.6, 5.4, blep);

            ctx.save();
            ctx.globalAlpha *= smoothstep(0.04, 0.2, blepFade);
            ctx.translate(0, 1.65);
            ctx.rotate(wobble);

            ctx.beginPath();
            ctx.moveTo(-tw * 0.82, 0);
            ctx.bezierCurveTo(-tw * 1.08, th * 0.56, -tw * 0.84, th, 0, th);
            ctx.bezierCurveTo(tw * 0.84, th, tw * 1.08, th * 0.56, tw * 0.82, 0);
            ctx.closePath();

            ctx.fillStyle = '#F6879A';
            ctx.fill();
            ctx.strokeStyle = '#B8455C';
            ctx.lineWidth = 1.05;
            ctx.lineJoin = 'round';
            ctx.stroke();

            ctx.strokeStyle = '#C7516A';
            ctx.lineWidth = 0.82;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(0, 0.45);
            ctx.lineTo(0, th * 0.64);
            ctx.stroke();

            ctx.restore();
          }
        }

        // 2b. Crisp mini :3 (ω) smile curve when mouth is closed
        if (mouthOpen <= 0.06) {
          const smileStroke =
            coat.id === 'black'
              ? 'rgba(235, 196, 134, 0.82)'
              : coat.id === 'siamese'
                ? 'rgba(224, 195, 178, 0.78)'
                : coat.id === 'tuxedo'
                  ? '#23232C'
                  : coat.id === 'capybara'
                    ? '#24170F'
                    : coat.lid;
          ctx.strokeStyle = smileStroke;
          ctx.lineWidth = coat.species === 'capybara' ? 1.45 : 1.25;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          if (coat.species === 'capybara') {
            ctx.moveTo(0, 1.0);
            ctx.lineTo(0, 3.0);
            ctx.moveTo(-4.4, 3.8);
            ctx.quadraticCurveTo(0, 2.2, 4.4, 3.8);
          } else {
            ctx.moveTo(0, 0.65);
            ctx.lineTo(0, 1.95);
            ctx.moveTo(0, 1.9);
            ctx.quadraticCurveTo(-1.95, 3.75, -3.7, 1.65);
            ctx.moveTo(0, 1.9);
            ctx.quadraticCurveTo(1.95, 3.75, 3.7, 1.65);
          }
          ctx.stroke();
        }

        // 2c. Species-tuned button nose
        const isDarkNoseFriend =
          coat.species === 'shiba' ||
          coat.species === 'corgi' ||
          coat.species === 'panda' ||
          coat.species === 'redPanda';

        if (coat.species === 'capybara') {
          ctx.fillStyle = '#2B1C12';
          ctx.beginPath();
          ctx.ellipse(0, -0.35, 3.8, 2.0, 0, 0, TAU);
          ctx.fill();
        } else if (isDarkNoseFriend) {
          ctx.fillStyle = '#231A16';
          ctx.beginPath();
          ctx.moveTo(0, 1.35);
          ctx.quadraticCurveTo(-2.45, 0.2, -2.25, -1.05);
          ctx.quadraticCurveTo(0, -1.65, 2.25, -1.05);
          ctx.quadraticCurveTo(2.45, 0.2, 0, 1.35);
          ctx.closePath();
          ctx.fill();
        } else {
          const noseColor =
            coat.id === 'ghost'
              ? '#8FA8CE'
              : darkFace
                ? '#D98594'
                : '#F49AA8';
          ctx.fillStyle = noseColor;
          ctx.beginPath();
          ctx.moveTo(0, 1.05);
          ctx.quadraticCurveTo(-1.75, 0.1, -1.65, -0.82);
          ctx.quadraticCurveTo(0, -1.32, 1.65, -0.82);
          ctx.quadraticCurveTo(1.75, 0.1, 0, 1.05);
          ctx.closePath();
          ctx.fill();
        }

        ctx.restore();
      }
    }

    // 3. Big Cartoony Open Mouth with bright pink tongue & twin white fangs
    if (mouthOpen > 0.06) {
      const mFrame = computeSkullDecalFrame(skeleton, lookAz * 0.4, -0.33);
      if (rig.snoutStyle === 'capybara') {
        const capMouth = projectPoint(skeleton.internal.headPoint(0, -5.8, 35.0));
        mFrame.px = capMouth.x;
        mFrame.py = capMouth.y;
        mFrame.depth = capMouth.depth;
      }
      const mAlpha = smoothstep(0.08, 0.36, mFrame.facing);
      if (mAlpha > 0.01) {
        const occluderDepth = scene.sampleDepthAt(
          mFrame.px,
          mFrame.py,
          PART_HEAD | PART_EAR
        );
        if (occluderDepth <= mFrame.depth + 2.8) {
          ctx.save();
          ctx.globalAlpha = mAlpha;
          ctx.transform(
            mFrame.ux,
            mFrame.uy,
            mFrame.vx,
            mFrame.vy,
            mFrame.px,
            mFrame.py
          );

          const openAmt = smoothstep(0.06, 0.18, mouthOpen) * mouthOpen;
          const mw = 5.4 + openAmt * 3.0;
          const mh = 2.0 + openAmt * 6.0;

          ctx.beginPath();
          ctx.moveTo(-mw, -mh * 0.26);
          ctx.quadraticCurveTo(-mw * 0.45, -mh * 0.48, 0, -mh * 0.34);
          ctx.quadraticCurveTo(mw * 0.45, -mh * 0.48, mw, -mh * 0.26);
          ctx.bezierCurveTo(mw * 0.96, mh * 0.78, mw * 0.5, mh * 1.06, 0, mh * 1.06);
          ctx.bezierCurveTo(-mw * 0.5, mh * 1.06, -mw * 0.96, mh * 0.78, -mw, -mh * 0.26);
          ctx.closePath();

          ctx.fillStyle = coat.mouth;
          ctx.fill();

          ctx.save();
          ctx.clip();

          ctx.fillStyle = coat.tongue;
          ctx.beginPath();
          ctx.ellipse(0, mh * 0.72, mw * 0.62, mh * 0.54, 0, 0, TAU);
          ctx.fill();

          if (mouthOpen > 0.14 && coat.species !== 'capybara' && coat.species !== 'bunny') {
            const fangLen = clamp((mouthOpen - 0.12) * 3.1, 0.8, 2.8);
            ctx.fillStyle = '#FFFFFF';
            for (const s of [-1, 1] as const) {
              const fx = s * mw * 0.46;
              const fy = -mh * 0.34;
              ctx.beginPath();
              ctx.moveTo(fx - 1.35, fy);
              ctx.lineTo(fx + 1.35, fy);
              ctx.quadraticCurveTo(fx + 0.35, fy + fangLen * 0.95, fx, fy + fangLen);
              ctx.quadraticCurveTo(fx - 0.35, fy + fangLen * 0.95, fx - 1.35, fy);
              ctx.closePath();
              ctx.fill();
            }
          }
          ctx.restore();

          ctx.strokeStyle =
            coat.id === 'black' || coat.id === 'tuxedo'
              ? 'rgba(255, 210, 218, 0.32)'
              : coat.lid;
          ctx.lineWidth = 1.05;
          ctx.lineJoin = 'round';
          ctx.stroke();

          ctx.restore();
        }
      }
    }
  }

  // 4. 8-Spoke Forehead Loading Spinner
  const spinnerAlpha = clamp(pose.spinner.alpha, 0, 1);
  if (spinnerAlpha > 0.01) {
    const sFrame = computeSkullDecalFrame(skeleton, 0, CAT_DIMENSIONS.spinnerEl);
    const fAlpha = smoothstep(0.05, 0.32, sFrame.facing);
    if (fAlpha > 0.01) {
      const occluderDepth = scene.sampleDepthAt(
        sFrame.px,
        sFrame.py,
        PART_HEAD | PART_EAR
      );
      if (occluderDepth <= sFrame.depth + 3.0) {
        ctx.save();
        ctx.transform(
          sFrame.ux,
          sFrame.uy,
          sFrame.vx,
          sFrame.vy,
          sFrame.px,
          sFrame.py
        );

        const [cHead, cTail] = coat.spinnerColors;
        const innerR = Math.max(
          2.0,
          CAT_DIMENSIONS.spinnerRadius - CAT_DIMENSIONS.spokeLength * 0.55
        );
        const outerR = innerR + CAT_DIMENSIONS.spokeLength;
        const spokes = 8;
        ctx.lineCap = 'round';
        ctx.lineWidth = CAT_DIMENSIONS.spokeWidth;

        for (let k = 0; k < spokes; k++) {
          const angle = (k * TAU) / spokes;
          const phaseFrac = ((pose.spinner.phase / TAU) % 1 + 1) % 1;
          const trail = ((phaseFrac - k / spokes) % 1 + 1) % 1;
          const intensity = 1 - trail;
          const spokeAlpha =
            (0.2 + 0.8 * Math.pow(intensity, 1.55)) * spinnerAlpha * fAlpha;

          const r = Math.round(lerp(cTail[0], cHead[0], intensity));
          const g = Math.round(lerp(cTail[1], cHead[1], intensity));
          const b = Math.round(lerp(cTail[2], cHead[2], intensity));

          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${spokeAlpha.toFixed(3)})`;
          const ca = Math.cos(angle);
          const sa = Math.sin(angle);
          ctx.beginPath();
          ctx.moveTo(ca * innerR, sa * innerR);
          ctx.lineTo(ca * outerR, sa * outerR);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }
}

function drawEllipsoidDepthCrease(
  ctx: CanvasRenderingContext2D,
  e: ProjectedEllipsoid,
  scene: CatSdfScene,
  rimColor: string,
  samples: number,
  depthThreshold: number,
  lineWidth: number
): void {
  const tr = e.sxx + e.syy;
  const diff = e.sxx - e.syy;
  const disc = Math.sqrt(diff * diff + 4 * e.sxy * e.sxy);
  const r1 = Math.sqrt(Math.max(0.1, (tr + disc) * 0.5));
  const r2 = Math.sqrt(Math.max(0.1, (tr - disc) * 0.5));
  const theta = 0.5 * Math.atan2(2 * e.sxy, diff);
  const ct = Math.cos(theta);
  const st = Math.sin(theta);

  ctx.strokeStyle = rimColor;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  let drawing = false;
  let segLen = 0;

  for (let i = 0; i <= samples; i++) {
    const a = ((i % samples) * TAU) / samples;
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    const lx = r1 * ca;
    const ly = r2 * sa;
    const px = e.sx + (lx * ct - ly * st) * 0.97;
    const py = e.sy + (lx * st + ly * ct) * 0.97;

    const nlx = ca / r1;
    const nly = sa / r2;
    let nx = nlx * ct - nly * st;
    let ny = nlx * st + nly * ct;
    const nl = Math.hypot(nx, ny);
    if (nl > 1e-5) {
      nx /= nl;
      ny /= nl;
    }

    const dFront = e.sd + e.kx * (px - e.sx) + e.ky * (py - e.sy);
    const dBack = scene.sampleDepthAt(px + nx * 2.8, py + ny * 2.8, e.partMask);
    const dOcclude = scene.sampleDepthAt(px, py, e.partMask);

    const isCrease =
      dBack > -1e5 &&
      dFront > dBack + depthThreshold &&
      dOcclude <= dFront + 1.5;

    if (isCrease) {
      if (!drawing) {
        ctx.beginPath();
        ctx.moveTo(px, py);
        drawing = true;
        segLen = 1;
      } else {
        ctx.lineTo(px, py);
        segLen++;
      }
    } else if (drawing) {
      if (segLen >= 2) ctx.stroke();
      drawing = false;
      segLen = 0;
    }
  }
  if (drawing && segLen >= 2) ctx.stroke();
}

function drawRimHighlights(
  ctx: CanvasRenderingContext2D,
  skeleton: SolvedSkeleton,
  scene: CatSdfScene,
  coat: CoatStyle
): void {
  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const isBlackCat = coat.id === 'black';

  ctx.save();
  ctx.beginPath();
  traceSmoothLoops(ctx, scene.silhouetteLoops);
  ctx.clip('nonzero');

  // 1. Subtle top-keylight silhouette rim along upward-facing outer edges
  ctx.strokeStyle = coat.rim;
  ctx.lineWidth = isBlackCat ? 2.2 : 2.0;
  ctx.lineCap = 'round';
  ctx.globalAlpha = isBlackCat ? 0.65 : 0.55;

  const loops = scene.silhouetteLoops;
  for (let l = 0; l < loops.length; l++) {
    const pts = loops[l];
    const n = pts.length;
    if (n < 5) continue;

    let drawing = false;
    for (let i = 0; i <= n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i % n];
      const p2 = pts[(i + 1) % n];
      const tx = p2.x - p0.x;
      const ty = p2.y - p0.y;
      const tl = Math.hypot(tx, ty);
      if (tl < 1e-4) continue;

      const outX = ty / tl;
      const outY = -tx / tl;
      const lightDot = outX * -0.35 + outY * -0.94;

      if (lightDot > 0.42) {
        const ix = p1.x - outX * 0.9;
        const iy = p1.y - outY * 0.9;
        if (!drawing) {
          ctx.beginPath();
          ctx.moveTo(ix, iy);
          drawing = true;
        } else {
          ctx.lineTo(ix, iy);
        }
      } else if (drawing) {
        ctx.stroke();
        drawing = false;
      }
    }
    if (drawing) ctx.stroke();
  }

  // 2. Internal 3D depth-contrast crease highlights (boosted slightly for Black Cat!)
  ctx.globalAlpha = isBlackCat ? 0.58 : 0.42;
  drawEllipsoidDepthCrease(
    ctx,
    scene.skullEllipsoid,
    scene,
    coat.rim,
    34,
    4.4,
    isBlackCat ? 1.6 : 1.45
  );

  // Crisp depth crease on Duck wings and Bunny pom-pom tail!
  if (rig.id === 'duck' || rig.tailStyle === 'pom') {
    ctx.globalAlpha = 0.55;
    for (let i = 0; i < scene.ellipsoids.length; i++) {
      const e = scene.ellipsoids[i];
      if (rig.id === 'duck' && e.partMask === PART_WING) {
        drawEllipsoidDepthCrease(ctx, e, scene, coat.rim, 24, 2.8, 1.5);
      } else if (rig.tailStyle === 'pom' && e.partMask === PART_TAIL) {
        drawEllipsoidDepthCrease(ctx, e, scene, coat.rim, 26, 2.4, 1.5);
      }
    }
  }

  // Foreground leg & tail depth-overlap creases (respects rig.limbMode!)
  ctx.globalAlpha = isBlackCat ? 0.66 : 0.56;
  ctx.strokeStyle = coat.rim;
  ctx.lineWidth = isBlackCat ? 1.8 : 1.65;
  ctx.lineCap = 'round';

  const drawChainCrease = (
    points: Vec3[],
    radii: number[],
    partMask: number
  ): void => {
    for (const side of [-1, 1] as const) {
      let drawing = false;
      let count = 0;
      for (let i = 0; i < points.length; i++) {
        const pCur = projectPoint(points[i]);
        const pPrev = projectPoint(points[Math.max(0, i - 1)]);
        const pNext = projectPoint(points[Math.min(points.length - 1, i + 1)]);
        const tx = pNext.x - pPrev.x;
        const ty = pNext.y - pPrev.y;
        const tl = Math.hypot(tx, ty);
        if (tl < 0.2) continue;

        const nx = (-ty / tl) * side;
        const ny = (tx / tl) * side;
        const r = radii[i];
        const ex = pCur.x + nx * r * 0.92;
        const ey = pCur.y + ny * r * 0.92;

        const dBack = scene.sampleDepthAt(ex + nx * 2.5, ey + ny * 2.5, partMask);
        const dOcclude = scene.sampleDepthAt(ex, ey, partMask);
        const isOverlap =
          dBack > -1e5 && pCur.depth > dBack + 4.8 && dOcclude <= pCur.depth + 1.5;

        if (isOverlap) {
          if (!drawing) {
            ctx.beginPath();
            ctx.moveTo(ex, ey);
            drawing = true;
            count = 1;
          } else {
            ctx.lineTo(ex, ey);
            count++;
          }
        } else if (drawing) {
          if (count >= 2) ctx.stroke();
          drawing = false;
          count = 0;
        }
      }
      if (drawing && count >= 2) ctx.stroke();
    }
  };

  if (rig.limbMode !== 'ghost') {
    const legDefs: Array<{ leg: SolvedLeg; mask: number }> =
      rig.limbMode === 'biped'
        ? [
            { leg: skeleton.legBL, mask: PART_LEG_BL },
            { leg: skeleton.legBR, mask: PART_LEG_BR },
          ]
        : [
            { leg: skeleton.legFL, mask: PART_LEG_FL },
            { leg: skeleton.legFR, mask: PART_LEG_FR },
            { leg: skeleton.legBL, mask: PART_LEG_BL },
            { leg: skeleton.legBR, mask: PART_LEG_BR },
          ];
    for (let i = 0; i < legDefs.length; i++) {
      const { leg, mask } = legDefs[i];
      const thick = leg.front ? rig.frontLegThickness : rig.backLegThickness;
      drawChainCrease(
        [
          leg.hip,
          lerp3(leg.hip, leg.knee, 0.5),
          leg.knee,
          lerp3(leg.knee, leg.paw, 0.5),
          leg.paw,
          leg.foot,
        ],
        [
          (leg.front ? 5.7 : 6.5) * thick,
          5.0 * thick,
          4.4 * thick,
          4.0 * thick,
          3.8 * thick,
          3.5 * thick,
        ],
        mask
      );
    }
  } else {
    // Subtle spectral crease on ghost skirt lobes
    ctx.globalAlpha = 0.34;
    for (let i = 0; i < scene.ellipsoids.length; i++) {
      const e = scene.ellipsoids[i];
      if (e.partMask === PART_SKIRT) {
        drawEllipsoidDepthCrease(ctx, e, scene, coat.rim, 18, 3.2, 1.25);
      }
    }
    ctx.globalAlpha = 0.52;
  }

  if (rig.tailStyle !== 'none') {
    const tailChain = getSpeciesTailChain(skeleton, rig, false);
    if (tailChain.points.length >= 2) {
      drawChainCrease(tailChain.points, tailChain.radii, PART_TAIL);
    }
  }

  // Subtle inner-ear concavity highlight for forward-facing pointed/roundedCat ears
  if (rig.earStyle === 'pointed' || rig.earStyle === 'roundedCat') {
    const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
    const earFade = smoothstep(0.18, 0.55, headFacing);
    if (earFade > 0.02) {
      ctx.globalAlpha = (isBlackCat ? 0.48 : 0.35) * earFade;
      ctx.strokeStyle = coat.rim;
      ctx.lineWidth = 1.6;
      for (const ear of [skeleton.earL, skeleton.earR]) {
        const pBase = projectPoint(ear.base);
        const pTip = projectPoint(ear.tip);
        ctx.beginPath();
        ctx.moveTo(lerp(pBase.x, pTip.x, 0.22), lerp(pBase.y, pTip.y, 0.22));
        ctx.lineTo(lerp(pBase.x, pTip.x, 0.72), lerp(pBase.y, pTip.y, 0.72));
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function drawHeadAccessory(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton,
  _coat: CoatStyle,
  accessory: AccessoryId
): void {
  if (accessory === 'none') return;

  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const { headPoint } = skeleton.internal;
  const up2d = projectDir2D(skeleton.headAxes.y);
  const headTilt = Math.atan2(up2d.x, -up2d.y);
  const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
  const [crownX, crownY, crownZ] = rig.crownAnchor;

  if (accessory === 'bread') {
    const anchor = headPoint(0, 1.0, 4.5);
    const p = projectPoint(anchor);
    const horizForeshorten = clamp(0.45 + 0.55 * Math.abs(headFacing), 0.45, 1.0);
    const cs = rig.faceCollarScale;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt);
    ctx.scale(horizForeshorten * cs, cs);

    const traceToastOuter = (inset = 0): void => {
      const w = 39.5 - inset;
      const topY = -36.5 + inset;
      const shoulderY = -16.5;
      const botY = 30.5 - inset;
      ctx.beginPath();
      ctx.moveTo(-w * 0.84, botY);
      ctx.lineTo(-w * 0.86, shoulderY);
      ctx.bezierCurveTo(-w * 1.12, topY + 2, -w * 0.65, topY - 4, 0, topY - 3.5);
      ctx.bezierCurveTo(w * 0.65, topY - 4, w * 1.12, topY + 2, w * 0.86, shoulderY);
      ctx.lineTo(w * 0.84, botY);
      ctx.quadraticCurveTo(w * 0.84, botY + 3.5, w * 0.65, botY + 3.5);
      ctx.lineTo(-w * 0.65, botY + 3.5);
      ctx.quadraticCurveTo(-w * 0.84, botY + 3.5, -w * 0.84, botY);
      ctx.closePath();
    };

    const traceFaceHole = (): void => {
      ctx.ellipse(0, 1.5, 22.8, 19.6, 0, 0, TAU);
    };

    traceToastOuter(0);
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 5.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.beginPath();
    traceToastOuter(0);
    ctx.moveTo(22.8, 1.5);
    traceFaceHole();
    ctx.fillStyle = '#B86B27';
    ctx.fill('evenodd');

    ctx.beginPath();
    traceToastOuter(4.4);
    ctx.moveTo(22.8, 1.5);
    traceFaceHole();
    ctx.fillStyle = '#F7E7C6';
    ctx.fill('evenodd');

    traceToastOuter(0);
    ctx.strokeStyle = '#6E3B10';
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.beginPath();
    traceFaceHole();
    ctx.strokeStyle = '#C99B62';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.fillStyle = 'rgba(184, 130, 72, 0.38)';
    for (const [cx, cy, cr] of [
      [-26, -16, 1.5],
      [25, -18, 1.7],
      [-28, 10, 1.3],
      [27, 14, 1.5],
      [-14, -27, 1.4],
      [15, -26, 1.2],
      [0, 26, 1.4],
    ] as const) {
      ctx.beginPath();
      ctx.arc(cx, cy, cr, 0, TAU);
      ctx.fill();
    }

    ctx.restore();
    return;
  }

  if (accessory === 'tangerine') {
    const bounce = Math.abs(Math.sin(pose.fx.phase * 3.2)) * 1.1;
    const anchor = headPoint(crownX, crownY + 3.0 + bounce, crownZ - 0.5);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt * 0.85);

    const rx = 10.6;
    const ry = 8.9;

    ctx.save();
    ctx.translate(1.2, -ry + 1.4);
    ctx.rotate(0.28 + Math.sin(pose.fx.phase * 3.2) * 0.08);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(5.5, -5.8, 10.2, -2.4);
    ctx.quadraticCurveTo(6.2, 2.2, 0, 0);
    ctx.closePath();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = '#4EB848';
    ctx.fill();
    ctx.strokeStyle = '#2A6E27';
    ctx.lineWidth = 1.15;
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.6;
    ctx.stroke();

    ctx.fillStyle = '#FF8C1A';
    ctx.fill();

    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#E66E00';
    ctx.beginPath();
    ctx.ellipse(0, 4.6, rx * 1.05, ry * 0.72, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = '#FFA947';
    ctx.beginPath();
    ctx.ellipse(-3.2, -3.2, rx * 0.42, ry * 0.28, -0.35, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = '#AD4D00';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.stroke();

    ctx.fillStyle = '#5E3A1A';
    ctx.beginPath();
    ctx.ellipse(0.4, -ry + 2.2, 2.1, 1.0, 0, 0, TAU);
    ctx.fill();

    ctx.restore();
    return;
  }

  if (accessory === 'frogHat') {
    const anchor = headPoint(crownX, crownY - 5.0, crownZ);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt);
    const hsScale = clamp(rig.skullScale[0], 0.9, 1.1);
    ctx.scale(hsScale, 1);

    const traceFrogCap = (): void => {
      ctx.beginPath();
      ctx.arc(-11.5, -10.5, 7.2, 0, TAU);
      ctx.arc(11.5, -10.5, 7.2, 0, TAU);
      ctx.moveTo(-24.5, 5.5);
      ctx.bezierCurveTo(-24.5, -14.5, 24.5, -14.5, 24.5, 5.5);
      ctx.quadraticCurveTo(0, 1.5, -24.5, 5.5);
      ctx.closePath();
    };

    traceFrogCap();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 4.4;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-24.5, 5.5);
    ctx.bezierCurveTo(-24.5, -14.5, 24.5, -14.5, 24.5, 5.5);
    ctx.quadraticCurveTo(0, 1.5, -24.5, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#72C94E';
    ctx.fill();
    ctx.strokeStyle = '#3B7825';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    for (const side of [-1, 1] as const) {
      const ex = side * 11.5;
      const ey = -10.5;
      ctx.fillStyle = '#72C94E';
      ctx.strokeStyle = '#3B7825';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(ex, ey, 7.2, 0, TAU);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(ex, ey, 4.9, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#3B7825';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      ctx.fillStyle = '#141816';
      ctx.beginPath();
      ctx.arc(ex + side * 1.1, ey - 0.3, 2.2, 0, TAU);
      ctx.fill();
    }

    if (headFacing > 0.08) {
      ctx.strokeStyle = '#3B7825';
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-6.2, -1.0);
      ctx.quadraticCurveTo(0, 2.4, 6.2, -1.0);
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (accessory === 'ribbon') {
    const anchor = headPoint(crownX, crownY + 0.8, crownZ + 2.2);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt - 0.12);

    const traceBow = (): void => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-5, -9.5, -16.5, -9.2, -16.0, -0.5);
      ctx.bezierCurveTo(-15.5, 7.8, -5.5, 7.6, 0, 1.0);
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(5, -9.5, 16.5, -9.2, 16.0, -0.5);
      ctx.bezierCurveTo(15.5, 7.8, 5.5, 7.6, 0, 1.0);
      ctx.closePath();
    };

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-2.5, 2.5);
    ctx.lineTo(-9.0, 10.5);
    ctx.lineTo(-4.0, 9.8);
    ctx.lineTo(-1.0, 3.0);
    ctx.moveTo(2.5, 2.5);
    ctx.lineTo(9.0, 10.5);
    ctx.lineTo(4.0, 9.8);
    ctx.lineTo(1.0, 3.0);
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.fillStyle = '#FF6F9C';
    ctx.fill();
    ctx.strokeStyle = '#BD3563';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    traceBow();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.8;
    ctx.stroke();
    ctx.fillStyle = '#FF6F9C';
    ctx.fill();
    ctx.strokeStyle = '#BD3563';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    ctx.strokeStyle = '#C93B6B';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-3.5, 0);
    ctx.lineTo(-9.8, -1.6);
    ctx.moveTo(3.5, 0);
    ctx.lineTo(9.8, -1.6);
    ctx.stroke();

    ctx.fillStyle = '#FF8AB0';
    ctx.strokeStyle = '#BD3563';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(0, 0.2, 4.2, 4.4, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
    return;
  }

  if (accessory === 'crown') {
    const anchor = headPoint(crownX + 2.5, crownY + 1.8, crownZ + 1.0);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt + 0.14);

    const traceCrown = (): void => {
      ctx.beginPath();
      ctx.moveTo(-11.5, 5.5);
      ctx.lineTo(-13.8, -6.2);
      ctx.lineTo(-5.8, -0.5);
      ctx.lineTo(0, -10.5);
      ctx.lineTo(5.8, -0.5);
      ctx.lineTo(13.8, -6.2);
      ctx.lineTo(11.5, 5.5);
      ctx.quadraticCurveTo(0, 7.6, -11.5, 5.5);
      ctx.closePath();
    };

    traceCrown();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.8;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.fillStyle = '#FFD23F';
    ctx.fill();

    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#EBB01E';
    ctx.fillRect(-16, 1.8, 32, 8);
    ctx.restore();

    traceCrown();
    ctx.strokeStyle = '#B8790B';
    ctx.lineWidth = 1.35;
    ctx.lineJoin = 'round';
    ctx.stroke();

    for (const [bx, by] of [
      [-13.8, -6.8],
      [0, -11.2],
      [13.8, -6.8],
    ] as const) {
      ctx.fillStyle = '#FFE270';
      ctx.strokeStyle = '#B8790B';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(bx, by, 2.0, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }

    ctx.fillStyle = '#EE4B6A';
    ctx.beginPath();
    ctx.arc(0, 2.8, 2.0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = '#2EC4B6';
    ctx.beginPath();
    ctx.arc(-6.6, 2.4, 1.5, 0, TAU);
    ctx.arc(6.6, 2.4, 1.5, 0, TAU);
    ctx.fill();

    ctx.restore();
    return;
  }

  if (accessory === 'sprout') {
    const anchor = headPoint(crownX, crownY - 1.5, crownZ - 1.0);
    const p = projectPoint(anchor);
    const sway = Math.sin(pose.fx.phase * 3.8) * 0.16;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt + sway);

    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 1.5);
    ctx.quadraticCurveTo(-1.8, -7.0, 0.4, -15.0);
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 5.0;
    ctx.stroke();

    ctx.strokeStyle = '#2E7D2B';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.strokeStyle = '#56BD44';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    const drawLeaf = (dir: -1 | 1, fill: string): void => {
      ctx.save();
      ctx.translate(0.4, -14.6);
      ctx.rotate(dir * (0.55 + Math.cos(pose.fx.phase * 3.8) * 0.08));
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(dir * 6.5, -6.4, dir * 12.2, -1.8);
      ctx.quadraticCurveTo(dir * 6.8, 3.8, 0, 0);
      ctx.closePath();

      ctx.strokeStyle = STICKER_OUTLINE_COLOR;
      ctx.lineWidth = 3.4;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = '#2A6E27';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.strokeStyle = '#2E7D2B';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(dir * 1.4, -0.3);
      ctx.lineTo(dir * 7.8, -1.4);
      ctx.stroke();
      ctx.restore();
    };

    drawLeaf(-1, '#6CD458');
    drawLeaf(1, '#54BC44');

    ctx.restore();
  }
}

function drawGhostWisps(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton
): void {
  const { transform } = skeleton.internal;
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyUp = transform.dir({ x: 0, y: 1, z: 0 });
  const phase = pose.fx.phase !== 0 ? pose.fx.phase : pose.tail.phase;

  ctx.save();
  for (let i = 0; i < 3; i++) {
    const back = 24 + i * 10;
    const side = (i - 1) * 11 + Math.sin(phase * 2.6 + i * 2.1) * 4.0;
    const lift = 6 + i * 5 + Math.cos(phase * 2.2 + i * 1.7) * 3.5;
    const pos: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * back + bodyRight.x * side + bodyUp.x * lift,
      y: skeleton.pelvis.y - bodyFwd.y * back + bodyRight.y * side + bodyUp.y * lift,
      z: skeleton.pelvis.z - bodyFwd.z * back + bodyRight.z * side + bodyUp.z * lift,
    };
    const p = projectPoint(pos);
    const r = (4.2 - i * 0.9) * (0.85 + 0.15 * Math.sin(phase * 3.5 + i));
    const grad = ctx.createRadialGradient(p.x, p.y, r * 0.15, p.x, p.y, r * 1.6);
    grad.addColorStop(0, 'rgba(244, 250, 255, 0.85)');
    grad.addColorStop(0.5, 'rgba(182, 214, 248, 0.52)');
    grad.addColorStop(1, 'rgba(182, 214, 248, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 1.6, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  rot: number,
  alpha: number
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(rot);

  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    const r = i % 2 === 0 ? radius : radius * 0.36;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  ctx.strokeStyle = STICKER_OUTLINE_COLOR;
  ctx.lineWidth = 3.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = '#FFD43B';
  ctx.fill();
  ctx.strokeStyle = '#C87A0A';
  ctx.lineWidth = 0.95;
  ctx.stroke();

  ctx.fillStyle = '#FFFDF0';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.25, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawHeart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rot: number,
  alpha: number
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(size, size);

  ctx.beginPath();
  ctx.moveTo(0, 0.42);
  ctx.bezierCurveTo(-0.1, -0.08, -1.0, -0.06, -1.0, -0.58);
  ctx.bezierCurveTo(-1.0, -1.06, -0.34, -1.12, 0, -0.64);
  ctx.bezierCurveTo(0.34, -1.12, 1.0, -1.06, 1.0, -0.58);
  ctx.bezierCurveTo(1.0, -0.06, 0.1, -0.08, 0, 0.42);
  ctx.closePath();

  ctx.strokeStyle = STICKER_OUTLINE_COLOR;
  ctx.lineWidth = 0.46;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.fillStyle = '#FF6B8B';
  ctx.fill();
  ctx.strokeStyle = '#D63A60';
  ctx.lineWidth = 0.14;
  ctx.stroke();

  ctx.fillStyle = 'rgba(255, 224, 232, 0.85)';
  ctx.beginPath();
  ctx.ellipse(-0.46, -0.62, 0.22, 0.14, -0.45, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawSnotBubble(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton
): void {
  const snot = clamp(pose.fx.snot, 0, 1);
  if (snot <= 0.02) return;

  const rig = skeleton.internal.rig ?? DEFAULT_CAT_RIG;
  const noseFrame = computeSkullDecalFrame(skeleton, 0, -0.17);
  const faceFade = smoothstep(-0.25, 0.12, noseFrame.facing);
  if (faceFade <= 0.01) return;

  const nose3D = skeleton.internal.headPoint(
    0,
    -3.6,
    CAT_DIMENSIONS.skull[2] * rig.skullScale[2]
  );
  const pNose = projectPoint(nose3D);

  const breath = 0.5 + 0.5 * Math.sin(pose.fx.phase * 2.2);
  const bubbleR = (3.4 + breath * 5.8) * (0.45 + 0.55 * snot);

  const out2D = projectDir2D(skeleton.headAxes.z);
  const outLen = Math.hypot(out2D.x, out2D.y);
  let ox = outLen > 0.25 ? out2D.x / outLen : 0.72;
  let oy = outLen > 0.25 ? out2D.y / outLen : 0.42;
  if (outLen <= 0.4) {
    ox = lerp(0.72, ox, outLen / 0.4);
    oy = lerp(0.42, oy, outLen / 0.4);
    const nl = Math.hypot(ox, oy) || 1;
    ox /= nl;
    oy /= nl;
  }

  const cx = pNose.x + ox * (bubbleR * 0.88);
  const cy = pNose.y + oy * (bubbleR * 0.88) + bubbleR * 0.12;
  const wobble = Math.sin(pose.fx.phase * 4.4) * 0.055;
  const rx = bubbleR * (1 + wobble);
  const ry = bubbleR * (1 - wobble * 0.85);
  const angle = Math.atan2(oy, ox);

  ctx.save();
  ctx.globalAlpha = smoothstep(0.02, 0.22, snot) * faceFade;
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
  ctx.strokeStyle = 'rgba(246, 246, 243, 0.85)';
  ctx.lineWidth = 2.6;
  ctx.stroke();

  const grad = ctx.createRadialGradient(
    -rx * 0.28,
    -ry * 0.28,
    rx * 0.1,
    0,
    0,
    Math.max(rx, ry)
  );
  grad.addColorStop(0, 'rgba(244, 251, 255, 0.86)');
  grad.addColorStop(0.55, 'rgba(206, 236, 255, 0.72)');
  grad.addColorStop(1, 'rgba(154, 212, 248, 0.78)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.strokeStyle = '#5D9ED1';
  ctx.lineWidth = 1.45;
  ctx.stroke();

  ctx.rotate(-angle);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.lineWidth = Math.max(1.1, bubbleR * 0.22);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, bubbleR * 0.62, Math.PI * 1.12, Math.PI * 1.48);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(bubbleR * 0.34, bubbleR * 0.34, Math.max(0.65, bubbleR * 0.12), 0, TAU);
  ctx.fill();

  ctx.restore();
}

function drawSweatDrop(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton
): void {
  const sweat = clamp(pose.fx.sweat, 0, 1);
  if (sweat <= 0.02) return;

  const temple3D = skeleton.internal.headPoint(22, 16, 4);
  const pTemple = projectPoint(temple3D);
  const bob = Math.sin(pose.fx.phase * 3.8) * 2.5;
  const squash = 1 + Math.cos(pose.fx.phase * 3.8) * 0.055;
  const dropScale = 0.72 + 0.35 * smoothstep(0.02, 0.3, sweat);

  ctx.save();
  ctx.globalAlpha = smoothstep(0.02, 0.22, sweat);
  ctx.translate(pTemple.x + 5.5, pTemple.y - 4.0 + bob);
  ctx.scale(dropScale / squash, dropScale * squash);

  ctx.beginPath();
  ctx.moveTo(0, -7.6);
  ctx.bezierCurveTo(2.4, -3.2, 4.8, 0.4, 4.6, 3.0);
  ctx.bezierCurveTo(4.4, 5.8, 2.4, 7.2, 0, 7.2);
  ctx.bezierCurveTo(-2.4, 7.2, -4.4, 5.8, -4.6, 3.0);
  ctx.bezierCurveTo(-4.8, 0.4, -2.4, -3.2, 0, -7.6);
  ctx.closePath();

  ctx.strokeStyle = STICKER_OUTLINE_COLOR;
  ctx.lineWidth = 3.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  const grad = ctx.createLinearGradient(0, -7.5, 0, 7.2);
  grad.addColorStop(0, '#C7F5FF');
  grad.addColorStop(0.45, '#59CEF8');
  grad.addColorStop(1, '#269CE0');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.strokeStyle = '#186391';
  ctx.lineWidth = 1.35;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-1.7, -0.4);
  ctx.quadraticCurveTo(-2.5, 2.1, -1.5, 3.9);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(-0.9, -2.8, 0.75, 0, TAU);
  ctx.fill();

  ctx.restore();
}

function drawImpactBurst(
  ctx: CanvasRenderingContext2D,
  paw3D: Vec3,
  intensity: number,
  side: -1 | 1
): void {
  if (intensity <= 0.02) return;
  const p = projectPoint(paw3D);
  const progress = 1 - clamp(intensity, 0, 1);
  const innerR = 5.0 + progress * 9.5;
  const outerR = innerR + 7.5 + intensity * 7.5;

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.globalAlpha = clamp(intensity * 1.2, 0, 1);
  ctx.lineCap = 'round';

  if (intensity > 0.35) {
    const flashR = 5.5 + intensity * 4.5;
    ctx.save();
    ctx.rotate(side * 0.25);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i * TAU) / 10;
      const r = i % 2 === 0 ? flashR : flashR * 0.45;
      if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = '#FFE052';
    ctx.fill();
    ctx.restore();
  }

  const rays = 6;
  const startAngle = side < 0 ? Math.PI * 0.65 : -Math.PI * 0.35;
  for (let i = 0; i < rays; i++) {
    const a = startAngle + (i / (rays - 1) - 0.5) * Math.PI * 1.22;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const lenMul = i % 2 === 0 ? 1.08 : 0.72;
    const r0 = innerR;
    const r1 = innerR + (outerR - innerR) * lenMul;

    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(ca * r0, sa * r0);
    ctx.lineTo(ca * r1, sa * r1);
    ctx.stroke();

    ctx.strokeStyle = i % 3 === 0 ? '#FFD43B' : i % 3 === 1 ? '#FF6B8B' : '#18181E';
    ctx.lineWidth = 2.25;
    ctx.beginPath();
    ctx.moveTo(ca * r0, sa * r0);
    ctx.lineTo(ca * r1, sa * r1);
    ctx.stroke();
  }
  ctx.restore();
}

function hashBoil(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

function drawMeowBubble(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton,
  viewBounds?: [number, number, number, number],
  transform?: { x: number; y: number; scale: number },
  coat?: CoatStyle
): void {
  const meow = clamp(pose.fx.meow, 0, 1);
  if (meow <= 0.02) return;

  const activeCoat = coat ?? getCoatStyle();
  const loud = clamp(pose.fx.loud, 0, 1);
  const boilAmt = (0.72 + loud * 1.05) * (0.4 + 0.6 * clamp(pose.fx.boil, 0, 1.5));
  const boilStep = Math.floor(pose.fx.phase * 11 + pose.fx.boil * 6);

  const mouth3D = skeleton.internal.headPoint(0, -6, 20);
  const pMouth = projectPoint(mouth3D);
  const pHead = projectPoint(skeleton.head);

  const cryWord = activeCoat.cryWord || 'MEOW!';
  const softWord = `${cryWord.replace(/!+$/, '').toLowerCase()}~`;
  const label = loud > 0.45 ? cryWord : softWord;

  const popIn = smoothstep(0, 0.28, meow);
  const popOvershoot = 1 + Math.sin(popIn * Math.PI) * 0.1;
  const popScale = (0.7 + 0.34 * popIn + loud * 0.16) * popOvershoot;
  const baseHalfW = Math.max(26, 11 + label.length * 4.4);
  const halfW = (loud > 0.45 ? baseHalfW * 1.08 : baseHalfW * 0.94) * popScale;
  const halfH = (loud > 0.45 ? 15.5 : 13) * popScale;

  let bx = pHead.x + 38;
  let by = pHead.y - 38;

  if (viewBounds) {
    const tx = transform?.x ?? 0;
    const ty = transform?.y ?? 0;
    const sc = Math.max(0.01, transform?.scale ?? 1);

    let cx = tx + bx * sc;
    let cy = ty + by * sc;
    const padX = halfW * sc + 8;
    const padY = halfH * sc + 8;

    const loX = viewBounds[0] + padX;
    const hiX = viewBounds[2] - padX;
    const loY = viewBounds[1] + padY;
    const hiY = viewBounds[3] - padY;

    cx = loX <= hiX ? clamp(cx, loX, hiX) : (viewBounds[0] + viewBounds[2]) * 0.5;
    cy = loY <= hiY ? clamp(cy, loY, hiY) : (viewBounds[1] + viewBounds[3]) * 0.5;

    bx = (cx - tx) / sc;
    by = (cy - ty) / sc;
  }

  const segs = loud > 0.45 ? 18 : 14;
  const pts: Vec2[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i * TAU) / segs;
    const spike = loud > 0.45 && i % 2 === 0 ? 1.18 : 1.0;
    const jx = hashBoil(boilStep * 31 + i * 7) * boilAmt;
    const jy = hashBoil(boilStep * 47 + i * 13 + 3) * boilAmt;
    pts.push({
      x: bx + Math.cos(a) * halfW * spike + jx,
      y: by + Math.sin(a) * halfH * spike + jy,
    });
  }

  const toMouthX = pMouth.x - bx;
  const toMouthY = pMouth.y - by;
  const distMouth = Math.max(1, Math.hypot(toMouthX, toMouthY));
  const dirX = toMouthX / distMouth;
  const dirY = toMouthY / distMouth;
  const tailReach = Math.min(distMouth * 0.62, Math.max(halfW, halfH) + 12);
  const tipX = bx + dirX * tailReach + hashBoil(boilStep * 19 + 5) * boilAmt * 0.6;
  const tipY = by + dirY * tailReach + hashBoil(boilStep * 23 + 9) * boilAmt * 0.6;
  const perpX = -dirY;
  const perpY = dirX;
  const baseDist = Math.min(halfW, halfH) * 0.72;
  const base1X = bx + dirX * baseDist + perpX * 4.8;
  const base1Y = by + dirY * baseDist + perpY * 4.8;
  const base2X = bx + dirX * baseDist - perpX * 4.8;
  const base2Y = by + dirY * baseDist - perpY * 4.8;

  ctx.save();
  ctx.globalAlpha = smoothstep(0, 0.18, meow);

  const traceBubble = (): void => {
    ctx.beginPath();
    const first = pts[0];
    const last = pts[pts.length - 1];
    ctx.moveTo((last.x + first.x) * 0.5, (last.y + first.y) * 0.5);
    for (let i = 0; i < pts.length; i++) {
      const c = pts[i];
      const n = pts[(i + 1) % pts.length];
      ctx.quadraticCurveTo(c.x, c.y, (c.x + n.x) * 0.5, (c.y + n.y) * 0.5);
    }
    ctx.closePath();
  };

  ctx.save();
  ctx.translate(1.8, 2.2);
  traceBubble();
  ctx.fillStyle = loud > 0.45 ? 'rgba(255, 107, 139, 0.45)' : 'rgba(20, 20, 28, 0.22)';
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#FFFDF9';
  ctx.strokeStyle = '#141418';
  ctx.lineWidth = 2.4;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(base1X, base1Y);
  ctx.lineTo(tipX, tipY);
  ctx.lineTo(base2X, base2Y);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();

  traceBubble();
  ctx.fillStyle = '#FFFDF9';
  ctx.fill();
  ctx.strokeStyle = '#141418';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(base1X - dirX * 2, base1Y - dirY * 2);
  ctx.lineTo(tipX - dirX * 2.2, tipY - dirY * 2.2);
  ctx.lineTo(base2X - dirX * 2, base2Y - dirY * 2);
  ctx.closePath();
  ctx.fillStyle = '#FFFDF9';
  ctx.fill();

  const fontSize = Math.round((loud > 0.45 ? 13.5 : 11.5) * popScale);
  ctx.font = `900 ${fontSize}px ui-rounded, "SF Pro Rounded", system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textJx = hashBoil(boilStep * 11 + 1) * boilAmt * 0.45;
  const textJy = hashBoil(boilStep * 17 + 2) * boilAmt * 0.45;
  ctx.lineWidth = loud > 0.45 ? 2.4 : 1.6;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = loud > 0.45 ? '#FFFDF9' : 'rgba(255, 253, 249, 0.85)';
  ctx.strokeText(label, bx + textJx, by + 0.6 + textJy);
  ctx.fillStyle = loud > 0.45 ? '#D6284F' : '#141418';
  ctx.fillText(label, bx + textJx, by + 0.6 + textJy);

  ctx.restore();
}

export function drawCatFx(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  skeleton: SolvedSkeleton,
  layer: 'back' | 'front' | 'both' = 'both',
  viewBounds?: [number, number, number, number],
  transform?: { x: number; y: number; scale: number },
  coat?: CoatStyle
): void {
  const fx = pose.fx;
  const drawBack = layer === 'back' || layer === 'both';
  const drawFront = layer === 'front' || layer === 'both';

  // 0. Ghost Cat floating trailing ectoplasm wisp orbs (back layer)
  if (drawBack && (coat?.pattern === 'ghost' || skeleton.internal.rig?.limbMode === 'ghost')) {
    drawGhostWisps(ctx, pose, skeleton);
  }

  // 1. Subtle purr vibration rings (back layer)
  if (drawBack && fx.purr > 0.02) {
    const pBody = projectPoint(skeleton.spine);
    ctx.save();
    for (let i = 0; i < 2; i++) {
      const cycle = ((fx.phase * 0.9 + i * 0.5) % 1 + 1) % 1;
      const rad = 24 + cycle * 20;
      const alpha = (1 - cycle) * 0.34 * clamp(fx.purr, 0, 1);
      ctx.strokeStyle = `rgba(255, 130, 162, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(pBody.x, pBody.y, rad * 1.15, rad * 0.72, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. Orbiting 3D cartoon stars (depth-split between back and front layers!)
  if (fx.stars > 0.01) {
    const headProj = projectPoint(skeleton.head);
    const orbitCenter: Vec3 = {
      x: skeleton.head.x + skeleton.headAxes.y.x * 27.5,
      y: skeleton.head.y + skeleton.headAxes.y.y * 27.5,
      z: skeleton.head.z + skeleton.headAxes.y.z * 27.5,
    };
    const starCount = 4;
    const orbitR = 23;
    const starAlpha = clamp(fx.stars, 0, 1);

    for (let i = 0; i < starCount; i++) {
      const a = fx.phase * 3.3 + (i * TAU) / starCount;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const star3D: Vec3 = {
        x: orbitCenter.x + ca * orbitR,
        y: orbitCenter.y + Math.sin(a * 2) * 3.2,
        z: orbitCenter.z + sa * orbitR,
      };
      const sp = projectPoint(star3D);
      const isFront = sp.depth >= headProj.depth;
      if ((isFront && !drawFront) || (!isFront && !drawBack)) continue;

      const twinkle = 0.85 + 0.28 * Math.sin(fx.phase * 7.5 + i * 2.1);
      const depthScale = clamp(0.84 + (sp.depth - headProj.depth) * 0.01, 0.68, 1.24);
      drawFourPointStar(
        ctx,
        sp.x,
        sp.y,
        5.8 * twinkle * depthScale,
        a * 0.65,
        starAlpha
      );
    }
  }

  if (!drawFront) return;

  // 3. Classic anime sleep snot bubble anchored at the nose
  if (fx.snot > 0.02) {
    drawSnotBubble(ctx, pose, skeleton);
  }

  // 4. Classic anime sweat drop beside the temple
  if (fx.sweat > 0.02) {
    drawSweatDrop(ctx, pose, skeleton);
  }

  // 5. Rising Zzz (sleep FX)
  if (fx.zzz > 0.01) {
    const pHead = projectPoint(skeleton.head);
    const zAlpha = clamp(fx.zzz, 0, 1);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < 3; i++) {
      const u = ((fx.phase * 0.38 + i / 3) % 1 + 1) % 1;
      const fade = smoothstep(0, 0.16, u) * (1 - smoothstep(0.68, 1, u)) * zAlpha;
      if (fade <= 0.01) continue;

      const zx = pHead.x + 17 + u * 17 + Math.sin(u * TAU * 1.4 + i) * 4.5;
      const zy = pHead.y - 20 - u * 35;
      const size = Math.round(9.0 + u * 8.5);

      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(zx, zy);
      ctx.rotate(-0.14 + Math.sin(u * TAU + i) * 0.12);
      ctx.font = `900 ${size}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
      ctx.strokeStyle = STICKER_OUTLINE_COLOR;
      ctx.lineWidth = 3.4;
      ctx.lineJoin = 'round';
      ctx.strokeText('Z', 0, 0);
      ctx.fillStyle = '#2A2A32';
      ctx.fillText('Z', 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  // 6. Floating juicy pink hearts (purr / affection FX)
  if (fx.hearts > 0.01) {
    const pHead = projectPoint(skeleton.head);
    const hAlpha = clamp(fx.hearts, 0, 1);

    for (let i = 0; i < 3; i++) {
      const u = ((fx.phase * 0.54 + i / 3) % 1 + 1) % 1;
      const fade = smoothstep(0, 0.16, u) * (1 - smoothstep(0.66, 1, u)) * hAlpha;
      if (fade <= 0.01) continue;

      const spread = (i - 1) * 18;
      const hx = pHead.x + spread + Math.sin(u * TAU * 1.3 + i * 2) * 6.5;
      const hy = pHead.y - 22 - u * 34;
      const bounce = 1 + Math.sin(u * TAU * 2 + i) * 0.08;
      const size = (4.8 + smoothstep(0, 0.28, u) * 3.0) * (1 - u * 0.16) * bounce;
      drawHeart(ctx, hx, hy, size, Math.sin(u * TAU + i) * 0.24, fade);
    }
  }

  // 7. Paw impact bursts
  if (fx.impactL > 0.02) {
    drawImpactBurst(ctx, skeleton.legFL.paw, fx.impactL, -1);
  }
  if (fx.impactR > 0.02) {
    drawImpactBurst(ctx, skeleton.legFR.paw, fx.impactR, 1);
  }

  // 8. Hand-drawn boiling cry speech bubble clamped to viewBounds
  if (fx.meow > 0.02) {
    drawMeowBubble(ctx, pose, skeleton, viewBounds, transform, coat);
  }
}

export function drawCatBones(
  ctx: CanvasRenderingContext2D,
  skeleton: SolvedSkeleton
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawSegment = (a: Vec3, b: Vec3, color: string, width = 1.8): void => {
    const pa = projectPoint(a);
    const pb = projectPoint(b);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
  };

  const drawJoint = (p: Vec3, color: string, r = 2.6): void => {
    const pp = projectPoint(p);
    ctx.fillStyle = '#0F172A';
    ctx.beginPath();
    ctx.arc(pp.x, pp.y, r + 1, 0, TAU);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(pp.x, pp.y, r, 0, TAU);
    ctx.fill();
  };

  drawSegment(skeleton.pelvis, skeleton.spine, '#38BDF8', 2.4);
  drawSegment(skeleton.spine, skeleton.chest, '#38BDF8', 2.4);
  drawSegment(skeleton.chest, skeleton.neck, '#38BDF8', 2.0);
  drawSegment(skeleton.neck, skeleton.head, '#38BDF8', 2.0);

  for (let i = 1; i < skeleton.tail.length; i++) {
    drawSegment(skeleton.tail[i - 1], skeleton.tail[i], '#FBBF24', 1.8);
  }

  const drawLegBones = (leg: SolvedLeg, color: string): void => {
    drawSegment(leg.hip, leg.knee, color, 2.0);
    drawSegment(leg.knee, leg.paw, color, 2.0);
    drawSegment(leg.paw, leg.foot, color, 1.6);
    drawSegment(leg.foot, leg.toe, color, 1.6);
    drawJoint(leg.hip, color, 2.3);
    drawJoint(leg.knee, color, 2.1);
    drawJoint(leg.paw, color, 2.1);
    drawJoint(leg.toe, color, 1.8);
  };

  drawLegBones(skeleton.legFL, '#34D399');
  drawLegBones(skeleton.legFR, '#10B981');
  drawLegBones(skeleton.legBL, '#A78BFA');
  drawLegBones(skeleton.legBR, '#8B5CF6');

  drawSegment(skeleton.earL.base, skeleton.earL.tip, '#F472B6', 1.8);
  drawSegment(skeleton.earR.base, skeleton.earR.tip, '#F472B6', 1.8);
  drawJoint(skeleton.earL.tip, '#F472B6', 2.0);
  drawJoint(skeleton.earR.tip, '#F472B6', 2.0);

  const axisLen = 12;
  const h = skeleton.head;
  drawSegment(
    h,
    {
      x: h.x + skeleton.headAxes.x.x * axisLen,
      y: h.y + skeleton.headAxes.x.y * axisLen,
      z: h.z + skeleton.headAxes.x.z * axisLen,
    },
    '#EF4444',
    1.5
  );
  drawSegment(
    h,
    {
      x: h.x + skeleton.headAxes.y.x * axisLen,
      y: h.y + skeleton.headAxes.y.y * axisLen,
      z: h.z + skeleton.headAxes.y.z * axisLen,
    },
    '#22C55E',
    1.5
  );
  drawSegment(
    h,
    {
      x: h.x + skeleton.headAxes.z.x * axisLen,
      y: h.y + skeleton.headAxes.z.y * axisLen,
      z: h.z + skeleton.headAxes.z.z * axisLen,
    },
    '#3B82F6',
    1.5
  );

  drawJoint(skeleton.root, '#F8FAFC', 2.2);
  drawJoint(skeleton.pelvis, '#38BDF8', 2.8);
  drawJoint(skeleton.chest, '#38BDF8', 2.8);
  drawJoint(skeleton.head, '#38BDF8', 3.0);

  ctx.restore();
}

function modulatePoseForRig(pose: CatPoseData, rig: SpeciesRig): CatPoseData {
  const needsMod =
    rig.strideScale !== undefined ||
    rig.buttWiggle !== undefined ||
    rig.limbMode === 'hopper' ||
    rig.limbMode === 'biped' ||
    rig.limbMode === 'ghost' ||
    rig.zenDamp !== undefined ||
    rig.disableBlep === true;
  if (!needsMod) return pose;

  const out = clonePose(pose);
  const avgTorsoY = (pose.pelvis.y + pose.chest.y) * 0.5;
  const rollUpright = smoothstep(0.45, 0.95, Math.abs(Math.cos(pose.root.roll)));
  const standWeight = smoothstep(10, 22, avgTorsoY) * rollUpright;

  const strideDiffB = pose.legBL.z - pose.legBR.z;
  const strideEnergy = clamp(
    (Math.abs(pose.legBL.z + 17) +
      Math.abs(pose.legBR.z + 17) +
      pose.legBL.y +
      pose.legBR.y) /
      28,
    0,
    1
  );
  const moveW = strideEnergy * standWeight;

  // Corgi: shorter stubby stride + cute butt wiggle
  if (rig.strideScale !== undefined && rig.strideScale !== 1) {
    const s = lerp(1, rig.strideScale, standWeight);
    out.legFL.z = 17 + (out.legFL.z - 17) * s;
    out.legFR.z = 17 + (out.legFR.z - 17) * s;
    out.legBL.z = -17 + (out.legBL.z + 17) * s;
    out.legBR.z = -17 + (out.legBR.z + 17) * s;
  }
  if (rig.buttWiggle) {
    const wiggle = clamp(strideDiffB / 14, -1, 1) * standWeight;
    out.pelvis.roll += wiggle * rig.buttWiggle;
    out.pelvis.x += wiggle * 1.4;
  }

  // Bunny: synchronized two-hind-leg bouncy hop feel on walk/run
  if (rig.limbMode === 'hopper' && moveW > 0.01) {
    const avgBZ = (pose.legBL.z + pose.legBR.z) * 0.5;
    const avgBY = (pose.legBL.y + pose.legBR.y) * 0.5;
    const hopSync = 0.78 * moveW;
    out.legBL.z = lerp(out.legBL.z, avgBZ, hopSync);
    out.legBR.z = lerp(out.legBR.z, avgBZ, hopSync);
    out.legBL.y = lerp(out.legBL.y, avgBY, hopSync);
    out.legBR.y = lerp(out.legBR.y, avgBY, hopSync);
    out.root.y += Math.max(0, avgBY) * 0.36 * moveW;
    out.root.pitch -= clamp((avgBZ + 17) * 0.012, -0.14, 0.14) * moveW;
  }

  // Duck: comical alternating biped waddle on walk/run
  if (rig.limbMode === 'biped' && rig.waddleRoll && moveW > 0.01) {
    const waddle =
      clamp(strideDiffB / 14, -1, 1) +
      Math.sin(pose.tail.phase * 2.0) * 0.55 * moveW;
    out.root.roll += clamp(waddle, -1.1, 1.1) * rig.waddleRoll * moveW;
  }

  // Capybara: unbothered zen chill (damp bounce/head wobble, no blep)
  if (rig.zenDamp !== undefined) {
    const damp = lerp(1, rig.zenDamp, standWeight);
    out.root.y *= damp;
    out.root.squash *= damp;
    out.head.roll *= damp;
    out.head.pitch *= damp;
  }
  if (rig.disableBlep) {
    out.mouth.blep = 0;
  }

  // Ghost: smooth eerie glide tilt
  if (rig.limbMode === 'ghost') {
    out.root.pitch += 0.06 * moveW;
    out.root.squash *= 0.68;
  }

  return out;
}

export function drawCat(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  options?: RenderOptions
): SolvedSkeleton | null {
  const x = options?.x ?? 0;
  const y = options?.y ?? 0;
  const scale = options?.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0) return null;

  const coat = getCoatStyle(options?.coat);
  const rig = getCoatRig(coat);
  const effectiveAccessory: AccessoryId =
    options?.accessory ?? coat.defaultAccessory ?? 'none';
  const showShadow = options?.shadow ?? true;
  const showOutline = options?.outline ?? true;
  const showRim = options?.rim ?? true;
  const showFx = options?.fx ?? true;
  const debugBones = options?.debugBones ?? false;
  const viewBounds = options?.viewBounds;

  const modulatedPose = modulatePoseForRig(pose, rig);
  const skeleton = solveSkeleton(modulatedPose, rig);
  const scene = buildCatSdf(skeleton, {
    hiRes: scale >= 0.45,
    includeOutline: showOutline,
    rig,
  });

  const floatLift = skeleton.internal.hoverLift;
  const bodyOpacity =
    coat.opacity !== undefined && coat.opacity < 1
      ? clamp(coat.opacity, 0.1, 1)
      : 1;

  const transformInfo = { x, y: y - floatLift * scale, scale };

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // 1. Ground shadow (anchored on floor while Ghost Cat gently hovers!)
  if (showShadow && modulatedPose.shadow.alpha > 0.005) {
    drawGroundShadow(ctx, skeleton, modulatedPose);
  }

  // Apply gentle hover lift for floating companions (Ghost Cat)
  if (floatLift !== 0) {
    ctx.translate(0, -floatLift);
  }

  // 2. Back FX (orbiting stars behind head, purr aura, ghost ectoplasm wisps)
  if (showFx) {
    drawCatFx(ctx, modulatedPose, skeleton, 'back', viewBounds, transformInfo, coat);
  }

  // 3-5. Body silhouette, sticker outline, depth-sorted species patterns & light-coat hairline
  ctx.save();
  if (bodyOpacity < 1) {
    ctx.globalAlpha *= bodyOpacity;
  }

  // 3. SDF sticker outline (#F6F6F3)
  if (showOutline && scene.outlineLoops.length > 0) {
    ctx.beginPath();
    traceSmoothLoops(ctx, scene.outlineLoops);
    ctx.fillStyle = STICKER_OUTLINE_COLOR;
    ctx.fill('nonzero');
  }

  // 4. Silhouette fill
  if (scene.silhouetteLoops.length > 0) {
    ctx.beginPath();
    traceSmoothLoops(ctx, scene.silhouetteLoops);
    ctx.fillStyle = coat.fur;
    ctx.fill('nonzero');

    // 5. Clipped painter's-order 3D surface patterns
    ctx.save();
    ctx.beginPath();
    traceSmoothLoops(ctx, scene.silhouetteLoops);
    ctx.clip('nonzero');
    drawCoatPatterns(ctx, skeleton, scene, coat);
    ctx.restore();

    // Subtle crisp hairline contour for light-colored companions
    const isLightCoat =
      coat.id === 'white' ||
      coat.id === 'calico' ||
      coat.id === 'panda' ||
      coat.id === 'bunny' ||
      coat.id === 'duck' ||
      coat.id === 'ghost';
    if (isLightCoat) {
      ctx.save();
      ctx.beginPath();
      traceSmoothLoops(ctx, scene.silhouetteLoops);
      ctx.strokeStyle =
        coat.id === 'ghost'
          ? 'rgba(110, 148, 198, 0.42)'
          : coat.id === 'calico'
            ? 'rgba(28, 24, 20, 0.16)'
            : 'rgba(28, 30, 38, 0.24)';
      ctx.lineWidth = 1.25;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }
  }

  // 6. Depth-contrast rim highlights
  if (showRim && scene.silhouetteLoops.length > 0) {
    drawRimHighlights(ctx, skeleton, scene, coat);
  }
  ctx.restore();

  // 6.5. Toast collar ('bread') frames the face behind face decals
  if (effectiveAccessory === 'bread') {
    drawHeadAccessory(ctx, modulatedPose, skeleton, coat, 'bread');
  }

  // 7. 3D skull decal eyes (clipped), species muzzle / duck beak, open mouth, and forehead spinner
  drawFaceDecals(ctx, modulatedPose, skeleton, scene, coat);

  // 7.5. 3D crown head accessories
  if (effectiveAccessory !== 'none' && effectiveAccessory !== 'bread') {
    drawHeadAccessory(ctx, modulatedPose, skeleton, coat, effectiveAccessory);
  }

  // 8. Front FX
  if (showFx) {
    drawCatFx(ctx, modulatedPose, skeleton, 'front', viewBounds, transformInfo, coat);
  }

  // 9. Optional debug skeleton bone overlay
  if (debugBones) {
    drawCatBones(ctx, skeleton);
  }

  ctx.restore();

  return skeleton;
}
