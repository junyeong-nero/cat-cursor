import type {
  AccessoryId,
  CatPoseData,
  CoatStyle,
  RenderOptions,
  SolvedLeg,
  SolvedSkeleton,
  Vec2,
  Vec3,
} from './types.js';
import {
  COS_ELEV,
  SIN_ELEV,
  TAU,
  clamp,
  dot3,
  len3,
  lerp,
  lerp3,
  norm3,
  projectPoint,
  quadBezier3,
  smoothstep,
} from './math.js';
import { CAT_DIMENSIONS, solveSkeleton } from './skeleton.js';
import { getCoatStyle } from './coats.js';
import {
  PART_EAR,
  PART_HEAD,
  PART_LEG_BL,
  PART_LEG_BR,
  PART_LEG_FL,
  PART_LEG_FR,
  PART_TAIL,
  PART_TORSO,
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
  const [rx, ry, rz] = CAT_DIMENSIONS.skull;
  const cosE = Math.cos(el);
  const sinE = Math.sin(el);
  const cosA = Math.cos(az);
  const sinA = Math.sin(az);

  // Point on unscaled skull ellipsoid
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

  // Outward unit normal on the ellipsoid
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
    // Canvas +Y points down, so invert projected +Up
    vx: -up2d.x,
    vy: -up2d.y,
    facing,
  };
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
  soft = false
): void {
  const facing = dot3(normal3D, VIEW_DIR);
  const alpha = smoothstep(minFacing, minFacing + 0.35, facing);
  if (alpha <= 0.01) return;

  const p = projectPoint(center3D);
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

function drawCoatPatterns(
  ctx: CanvasRenderingContext2D,
  skeleton: SolvedSkeleton,
  coat: CoatStyle
): void {
  if (coat.pattern === 'solid') return;

  const { transform, spineMid, backNormal, headPoint, tailRadius } = skeleton.internal;
  const bodyRight = transform.dir({ x: 1, y: 0, z: 0 });
  const bodyFwd = transform.dir({ x: 0, y: 0, z: 1 });
  const legs: SolvedLeg[] = [
    skeleton.legFL,
    skeleton.legFR,
    skeleton.legBL,
    skeleton.legBR,
  ];

  if (coat.pattern === 'tabby' && coat.stripeColor) {
    const stripe = coat.stripeColor;
    ctx.save();
    ctx.lineCap = 'round';

    // Dorsal tabby mackerel stripes wrapping across the spine
    const backDir2D = projectDir2D(backNormal);
    const rightDir2D = projectDir2D(bodyRight);
    const stripeU = [0.08, 0.28, 0.48, 0.68, 0.86];

    ctx.strokeStyle = stripe;
    for (let i = 0; i < stripeU.length; i++) {
      const u = stripeU[i];
      const spinePt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, u);
      const topPt: Vec3 = {
        x: spinePt.x + backNormal.x * 10.2,
        y: spinePt.y + backNormal.y * 10.2,
        z: spinePt.z + backNormal.z * 10.2,
      };
      const leftFlank: Vec3 = {
        x: spinePt.x - bodyRight.x * 10.5 + backNormal.x * 1.5,
        y: spinePt.y - bodyRight.y * 10.5 + backNormal.y * 1.5,
        z: spinePt.z - bodyRight.z * 10.5 + backNormal.z * 1.5,
      };
      const rightFlank: Vec3 = {
        x: spinePt.x + bodyRight.x * 10.5 + backNormal.x * 1.5,
        y: spinePt.y + bodyRight.y * 10.5 + backNormal.y * 1.5,
        z: spinePt.z + bodyRight.z * 10.5 + backNormal.z * 1.5,
      };

      const pTop = projectPoint(topPt);
      const pL = projectPoint(leftFlank);
      const pR = projectPoint(rightFlank);

      ctx.globalAlpha = 0.72;
      ctx.lineWidth = i === 2 ? 3.2 : 2.6;
      ctx.beginPath();
      ctx.moveTo(pL.x, pL.y);
      ctx.quadraticCurveTo(
        pTop.x + backDir2D.x * 1.5,
        pTop.y + backDir2D.y * 1.5,
        pR.x,
        pR.y
      );
      ctx.stroke();
    }

    // Subtle muzzle & chest highlight (adapts cleanly for orange vs silver grey tabby)
    const chestFront = {
      x: skeleton.chest.x + bodyFwd.x * 9.5 - backNormal.x * 2,
      y: skeleton.chest.y + bodyFwd.y * 9.5 - backNormal.y * 2,
      z: skeleton.chest.z + bodyFwd.z * 9.5 - backNormal.z * 2,
    };
    drawProjected3DPatch(
      ctx,
      chestFront,
      bodyFwd,
      8.5,
      7.5,
      0,
      coat.id === 'greyTabby'
        ? 'rgba(232, 236, 242, 0.36)'
        : 'rgba(255, 224, 178, 0.35)',
      0.05,
      true
    );

    // Forehead tabby "M" stripes on skull
    const forehead = computeSkullDecalFrame(skeleton, 0, 0.72);
    const fhAlpha = smoothstep(0.08, 0.38, forehead.facing);
    if (fhAlpha > 0.01) {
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
      // Center vertical bar
      ctx.moveTo(0, -4.5);
      ctx.lineTo(0, 3.8);
      // Left & right angled bars forming tabby "M"
      ctx.moveTo(-4.6, -3.5);
      ctx.quadraticCurveTo(-3.2, 0.5, -5.6, 4.2);
      ctx.moveTo(4.6, -3.5);
      ctx.quadraticCurveTo(3.2, 0.5, 5.6, 4.2);
      ctx.stroke();
      ctx.restore();
    }

    // Cheek tabby dashes
    for (const side of [-1, 1] as const) {
      const cheek = computeSkullDecalFrame(skeleton, side * 0.96, -0.14);
      const cAlpha = smoothstep(0.05, 0.35, cheek.facing);
      if (cAlpha <= 0.01) continue;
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

    // Tail tabby rings
    const tail = skeleton.tail;
    ctx.strokeStyle = stripe;
    ctx.globalAlpha = 0.8;
    for (let i = 2; i < tail.length - 1; i += 2) {
      const pPrev = projectPoint(tail[i - 1]);
      const pCur = projectPoint(tail[i]);
      const pNext = projectPoint(tail[i + 1]);
      const tx = pNext.x - pPrev.x;
      const ty = pNext.y - pPrev.y;
      const tl = Math.hypot(tx, ty);
      if (tl < 0.5) continue;
      const nx = -ty / tl;
      const ny = tx / tl;
      const r = tailRadius(i) * 0.95;
      ctx.lineWidth = Math.max(1.8, r * 0.62);
      ctx.beginPath();
      ctx.moveTo(pCur.x - nx * r, pCur.y - ny * r);
      ctx.lineTo(pCur.x + nx * r, pCur.y + ny * r);
      ctx.stroke();
    }

    // Suppress unused warning when backDir2D / rightDir2D are helpers
    void rightDir2D;
    ctx.restore();
    return;
  }

  if (coat.pattern === 'tuxedo' && coat.bibColor) {
    const bib = coat.bibColor;
    ctx.save();

    // White chest bib / shirt-front
    const bibCenter: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 8.2 - backNormal.x * 3.8,
      y: skeleton.chest.y + bodyFwd.y * 8.2 - backNormal.y * 3.8,
      z: skeleton.chest.z + bodyFwd.z * 8.2 - backNormal.z * 3.8,
    };
    const bibNormal = norm3({
      x: bodyFwd.x * 0.85 - backNormal.x * 0.52,
      y: bodyFwd.y * 0.85 - backNormal.y * 0.52,
      z: bodyFwd.z * 0.85 - backNormal.z * 0.52,
    });
    drawProjected3DPatch(ctx, bibCenter, bibNormal, 9.2, 10.5, 0, bib, -0.05, false);

    // Lower belly strip
    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.55);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 9.0,
      y: bellyPt.y - backNormal.y * 9.0,
      z: bellyPt.z - backNormal.z * 9.0,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      7.2,
      5.5,
      0,
      bib,
      -0.1,
      false
    );

    // White muzzle / chin blaze
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.34);
    const mAlpha = smoothstep(0.05, 0.32, muzzle.facing);
    if (mAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = mAlpha;
      ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
      ctx.fillStyle = bib;
      ctx.beginPath();
      ctx.ellipse(0, 1.4, 9.2, 6.2, 0, 0, TAU);
      ctx.fill();
      // Cute triangle nose bridge blaze
      ctx.beginPath();
      ctx.moveTo(0, -7.8);
      ctx.lineTo(-4.6, 0.5);
      ctx.lineTo(4.6, 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 4 Crisp white paws / socks
    ctx.fillStyle = bib;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      const pMid = { x: (pPaw.x + pToe.x) * 0.5, y: (pPaw.y + pToe.y) * 0.5 };
      const ang = Math.atan2(pToe.y - pPaw.y, pToe.x - pPaw.x);
      ctx.beginPath();
      ctx.ellipse(pMid.x, pMid.y + 0.4, 5.2, 3.8, ang, 0, TAU);
      ctx.fill();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'calico' && coat.patchColor && coat.secondaryPatchColor) {
    const orange = coat.patchColor;
    const dark = coat.secondaryPatchColor;
    ctx.save();

    // Torso organic patches anchored in 3D space
    const leftFlankPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.55);
    const orangeFlank: Vec3 = {
      x: leftFlankPt.x - bodyRight.x * 7.2 + backNormal.x * 5.2,
      y: leftFlankPt.y - bodyRight.y * 7.2 + backNormal.y * 5.2,
      z: leftFlankPt.z - bodyRight.z * 7.2 + backNormal.z * 5.2,
    };
    const orangeNormal = norm3({
      x: -bodyRight.x * 0.7 + backNormal.x * 0.7,
      y: -bodyRight.y * 0.7 + backNormal.y * 0.7,
      z: -bodyRight.z * 0.7 + backNormal.z * 0.7,
    });
    drawProjected3DPatch(ctx, orangeFlank, orangeNormal, 11.5, 9.2, -0.25, orange, -0.35);

    const rumpPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.12);
    const darkHaunch: Vec3 = {
      x: rumpPt.x + bodyRight.x * 6.5 + backNormal.x * 4.5,
      y: rumpPt.y + bodyRight.y * 6.5 + backNormal.y * 4.5,
      z: rumpPt.z + bodyRight.z * 6.5 + backNormal.z * 4.5,
    };
    const darkNormal = norm3({
      x: bodyRight.x * 0.7 + backNormal.x * 0.7,
      y: bodyRight.y * 0.7 + backNormal.y * 0.7,
      z: bodyRight.z * 0.7 + backNormal.z * 0.7,
    });
    drawProjected3DPatch(ctx, darkHaunch, darkNormal, 11.2, 9.6, 0.3, dark, -0.35);

    // Head crown asymmetric calico patches (espresso left ear/temple, orange right ear/temple)
    const pEarLBase = projectPoint(skeleton.earL.base);
    const pEarLTip = projectPoint(skeleton.earL.tip);
    const pEarRBase = projectPoint(skeleton.earR.base);
    const pEarRTip = projectPoint(skeleton.earR.tip);

    // Espresso patch on left ear & upper-left temple
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.ellipse(
      lerp(pEarLBase.x, pEarLTip.x, 0.42),
      lerp(pEarLBase.y, pEarLTip.y, 0.42),
      10.5,
      13.5,
      Math.atan2(pEarLTip.y - pEarLBase.y, pEarLTip.x - pEarLBase.x) + Math.PI * 0.5,
      0,
      TAU
    );
    ctx.fill();

    const leftTemple = headPoint(-13, 12, 8);
    drawProjected3DPatch(
      ctx,
      leftTemple,
      norm3({
        x: -skeleton.headAxes.x.x * 0.6 + skeleton.headAxes.y.x * 0.6 + skeleton.headAxes.z.x * 0.5,
        y: -skeleton.headAxes.x.y * 0.6 + skeleton.headAxes.y.y * 0.6 + skeleton.headAxes.z.y * 0.5,
        z: -skeleton.headAxes.x.z * 0.6 + skeleton.headAxes.y.z * 0.6 + skeleton.headAxes.z.z * 0.5,
      }),
      10.2,
      8.8,
      -0.3,
      dark,
      -0.35
    );

    // Orange patch on right ear & upper-right temple
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.ellipse(
      lerp(pEarRBase.x, pEarRTip.x, 0.45),
      lerp(pEarRBase.y, pEarRTip.y, 0.45),
      10.5,
      13.5,
      Math.atan2(pEarRTip.y - pEarRBase.y, pEarRTip.x - pEarRBase.x) + Math.PI * 0.5,
      0,
      TAU
    );
    ctx.fill();

    const rightTemple = headPoint(13, 11, 7);
    drawProjected3DPatch(
      ctx,
      rightTemple,
      norm3({
        x: skeleton.headAxes.x.x * 0.6 + skeleton.headAxes.y.x * 0.6 + skeleton.headAxes.z.x * 0.5,
        y: skeleton.headAxes.x.y * 0.6 + skeleton.headAxes.y.y * 0.6 + skeleton.headAxes.z.y * 0.5,
        z: skeleton.headAxes.x.z * 0.6 + skeleton.headAxes.y.z * 0.6 + skeleton.headAxes.z.z * 0.5,
      }),
      10.8,
      8.5,
      0.28,
      orange,
      -0.35
    );

    // Tail patches: mid orange band + espresso tip
    const tail = skeleton.tail;
    ctx.lineCap = 'round';
    if (tail.length >= 10) {
      ctx.strokeStyle = orange;
      ctx.lineWidth = 8.5;
      ctx.beginPath();
      const t4 = projectPoint(tail[4]);
      const t7 = projectPoint(tail[7]);
      ctx.moveTo(t4.x, t4.y);
      ctx.lineTo(t7.x, t7.y);
      ctx.stroke();

      ctx.strokeStyle = dark;
      ctx.lineWidth = 7.2;
      ctx.beginPath();
      const t8 = projectPoint(tail[8]);
      ctx.moveTo(t8.x, t8.y);
      for (let i = 9; i < tail.length; i++) {
        const pt = projectPoint(tail[i]);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'siamese' && coat.pointColor) {
    const point = coat.pointColor;
    ctx.save();

    // Soft-feathered chocolate face mask centered on nose/muzzle
    const faceMask = computeSkullDecalFrame(skeleton, 0, -0.06);
    const fAlpha = smoothstep(-0.08, 0.35, faceMask.facing);
    if (fAlpha > 0.01) {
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
      const grad = ctx.createRadialGradient(0, 0.5, 5.0, 0, 0.5, 18.5);
      grad.addColorStop(0, point);
      grad.addColorStop(0.62, point);
      grad.addColorStop(1, 'rgba(68, 50, 38, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0.5, 18.5, 15.2, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Dark chocolate ears
    for (const ear of [skeleton.earL, skeleton.earR]) {
      const pBase = projectPoint(ear.base);
      const pTip = projectPoint(ear.tip);
      const midX = lerp(pBase.x, pTip.x, 0.52);
      const midY = lerp(pBase.y, pTip.y, 0.52);
      const ang = Math.atan2(pTip.y - pBase.y, pTip.x - pBase.x);
      const len = Math.hypot(pTip.x - pBase.x, pTip.y - pBase.y);

      ctx.save();
      ctx.translate(midX, midY);
      ctx.rotate(ang);
      const grad = ctx.createLinearGradient(-len * 0.55, 0, len * 0.55, 0);
      grad.addColorStop(0, 'rgba(68, 50, 38, 0)');
      grad.addColorStop(0.35, point);
      grad.addColorStop(1, point);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(8, len * 0.68), 9.5, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // Dark chocolate paws / lower legs
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pKnee = projectPoint(leg.knee);
      const pToe = projectPoint(leg.toe);
      const pPaw = projectPoint(leg.paw);
      const grad = ctx.createLinearGradient(pKnee.x, pKnee.y, pToe.x, pToe.y);
      grad.addColorStop(0, 'rgba(68, 50, 38, 0)');
      grad.addColorStop(0.55, point);
      grad.addColorStop(1, point);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 9.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(lerp(pKnee.x, pPaw.x, 0.35), lerp(pKnee.y, pPaw.y, 0.35));
      ctx.lineTo(pPaw.x, pPaw.y);
      ctx.lineTo(pToe.x, pToe.y);
      ctx.stroke();
    }

    // Gradient chocolate tail (darkening smoothly toward tip)
    const tail = skeleton.tail;
    ctx.lineCap = 'round';
    for (let i = 3; i < tail.length; i++) {
      const p0 = projectPoint(tail[i - 1]);
      const p1 = projectPoint(tail[i]);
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
    // Soft spectral icy-blue lower sheen & wispy blush halo
    ctx.save();
    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.45);
    const pBelly = projectPoint(bellyPt);
    const grad = ctx.createRadialGradient(pBelly.x, pBelly.y + 18, 4, pBelly.x, pBelly.y + 12, 46);
    grad.addColorStop(0, 'rgba(176, 210, 245, 0.45)');
    grad.addColorStop(0.55, 'rgba(191, 216, 242, 0.22)');
    grad.addColorStop(1, 'rgba(191, 216, 242, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(pBelly.x, pBelly.y + 12, 46, 0, TAU);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (coat.pattern === 'capybara') {
    const dark = coat.pointColor ?? '#4B3524';
    ctx.save();

    // Cozy darker brown paws
    ctx.fillStyle = dark;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      const pMid = { x: (pPaw.x + pToe.x) * 0.5, y: (pPaw.y + pToe.y) * 0.5 };
      const ang = Math.atan2(pToe.y - pPaw.y, pToe.x - pPaw.x);
      ctx.beginPath();
      ctx.ellipse(pMid.x, pMid.y + 0.5, 6.0, 4.4, ang, 0, TAU);
      ctx.fill();
    }

    // Small round side-mounted dark brown ears
    for (const side of [-1, 1] as const) {
      const earPos = headPoint(side * 19.5, 14.2, -5.2);
      const pEar = projectPoint(earPos);
      ctx.fillStyle = dark;
      ctx.globalAlpha = 0.88;
      ctx.beginPath();
      ctx.arc(pEar.x, pEar.y, 6.2, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Darker brown snout muzzle wrapping the protruding boxy capybara snout
    const snoutFront = headPoint(0, -3.5, 22.5);
    drawProjected3DPatch(
      ctx,
      snoutFront,
      skeleton.headAxes.z,
      15.8,
      13.2,
      0,
      dark,
      -0.45,
      true
    );

    ctx.restore();
    return;
  }

  if (coat.pattern === 'shiba') {
    const cream = coat.bibColor ?? '#FAF4E6';
    ctx.save();

    // Cream chest bib & lower belly
    const bibCenter: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 8.6 - backNormal.x * 4.2,
      y: skeleton.chest.y + bodyFwd.y * 8.6 - backNormal.y * 4.2,
      z: skeleton.chest.z + bodyFwd.z * 8.6 - backNormal.z * 4.2,
    };
    const bibNormal = norm3({
      x: bodyFwd.x * 0.85 - backNormal.x * 0.52,
      y: bodyFwd.y * 0.85 - backNormal.y * 0.52,
      z: bodyFwd.z * 0.85 - backNormal.z * 0.52,
    });
    drawProjected3DPatch(ctx, bibCenter, bibNormal, 11.8, 12.2, 0, cream, -0.18, false);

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
      11.5,
      7.8,
      0,
      cream,
      -0.35,
      false
    );

    // Cream socks on all 4 paws
    ctx.fillStyle = cream;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      const pMid = { x: (pPaw.x + pToe.x) * 0.5, y: (pPaw.y + pToe.y) * 0.5 };
      const ang = Math.atan2(pToe.y - pPaw.y, pToe.x - pPaw.x);
      ctx.beginPath();
      ctx.ellipse(pMid.x, pMid.y + 0.4, 5.8, 4.2, ang, 0, TAU);
      ctx.fill();
    }

    // Cream underside of curled shiba donut tail
    const shibaTail = getSpeciesTailChain(skeleton, 'shiba', false);
    if (shibaTail.points.length >= 4) {
      ctx.strokeStyle = cream;
      ctx.lineCap = 'round';
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 4.6;
      ctx.beginPath();
      for (let i = 2; i < shibaTail.points.length - 1; i++) {
        const pt = projectPoint(shibaTail.points[i]);
        if (i === 2) ctx.moveTo(pt.x, pt.y + 1.8);
        else ctx.lineTo(pt.x, pt.y + 1.8);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Cream shiba cheeks, chin & muzzle (urajiro markings)
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.34);
    const mAlpha = smoothstep(-0.08, 0.28, muzzle.facing);
    if (mAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = mAlpha;
      ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
      ctx.fillStyle = cream;
      ctx.beginPath();
      ctx.ellipse(0, 1.8, 17.5, 9.6, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    for (const side of [-1, 1] as const) {
      const cheekPos = headPoint(side * 15.2, -7.2, 6.2);
      const cheekNormal = norm3({
        x: skeleton.headAxes.x.x * (side * 0.72) + skeleton.headAxes.z.x * 0.68,
        y: skeleton.headAxes.x.y * (side * 0.72) + skeleton.headAxes.z.y * 0.68,
        z: skeleton.headAxes.x.z * (side * 0.72) + skeleton.headAxes.z.z * 0.68,
      });
      drawProjected3DPatch(ctx, cheekPos, cheekNormal, 11.4, 8.2, side * 0.15, cream, -0.22);
    }

    // Iconic two cute cream eyebrow dots (maro) above eyes
    for (const side of [-1, 1] as const) {
      const brow = computeSkullDecalFrame(skeleton, side * 0.42, 0.46);
      const bAlpha = smoothstep(0.08, 0.36, brow.facing);
      if (bAlpha <= 0.01) continue;
      ctx.save();
      ctx.globalAlpha = bAlpha;
      ctx.transform(brow.ux, brow.uy, brow.vx, brow.vy, brow.px, brow.py);
      ctx.fillStyle = cream;
      ctx.beginPath();
      ctx.ellipse(0, 0, 3.1, 2.2, side * -0.18, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'corgi') {
    const white = coat.bibColor ?? '#FAF7F0';
    ctx.save();

    // Cute subtle warm-peach heart rump tint on plump loaf butt
    const rumpBack: Vec3 = {
      x: skeleton.pelvis.x - bodyFwd.x * 13.5 + backNormal.x * 2.5,
      y: skeleton.pelvis.y - bodyFwd.y * 13.5 + backNormal.y * 2.5,
      z: skeleton.pelvis.z - bodyFwd.z * 13.5 + backNormal.z * 2.5,
    };
    drawProjected3DPatch(
      ctx,
      rumpBack,
      { x: -bodyFwd.x, y: -bodyFwd.y, z: -bodyFwd.z },
      11.5,
      9.8,
      0,
      'rgba(255, 224, 198, 0.58)',
      -0.05,
      true
    );

    // Wide white corgi neck collar / chest ruff & belly strip
    const collarCenter: Vec3 = {
      x: skeleton.chest.x + bodyFwd.x * 7.8 - backNormal.x * 3.0,
      y: skeleton.chest.y + bodyFwd.y * 7.8 - backNormal.y * 3.0,
      z: skeleton.chest.z + bodyFwd.z * 7.8 - backNormal.z * 3.0,
    };
    drawProjected3DPatch(ctx, collarCenter, bodyFwd, 15.2, 12.6, 0, white, -0.35, false);

    const neckBack: Vec3 = {
      x: skeleton.neck.x + backNormal.x * 6.5,
      y: skeleton.neck.y + backNormal.y * 6.5,
      z: skeleton.neck.z + backNormal.z * 6.5,
    };
    drawProjected3DPatch(ctx, neckBack, backNormal, 13.0, 5.4, 0, white, -0.15, false);

    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 10.5,
      y: bellyPt.y - backNormal.y * 10.5,
      z: bellyPt.z - backNormal.z * 10.5,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      12.0,
      8.0,
      0,
      white,
      -0.35,
      false
    );

    // 4 Crisp white corgi socks
    ctx.fillStyle = white;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pKnee = projectPoint(leg.knee);
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      ctx.strokeStyle = white;
      ctx.lineWidth = 10.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(lerp(pKnee.x, pPaw.x, 0.4), lerp(pKnee.y, pPaw.y, 0.4));
      ctx.lineTo(pPaw.x, pPaw.y);
      ctx.lineTo(pToe.x, pToe.y);
      ctx.stroke();
    }

    // White lower muzzle + iconic vertical forehead blaze between eyes
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.32);
    const mAlpha = smoothstep(-0.05, 0.3, muzzle.facing);
    if (mAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = mAlpha;
      ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
      ctx.fillStyle = white;
      ctx.beginPath();
      ctx.ellipse(0, 1.5, 14.5, 8.2, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    const blaze = computeSkullDecalFrame(skeleton, 0, 0.14);
    const bAlpha = smoothstep(0.05, 0.34, blaze.facing);
    if (bAlpha > 0.01) {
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

    ctx.restore();
    return;
  }

  if (coat.pattern === 'panda') {
    const black = coat.patchColor ?? '#1A1A1E';
    ctx.save();

    // Iconic black shoulder/arm saddle band wrapping across chest & shoulders
    const shoulderPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.84);
    const pShoulder = projectPoint(shoulderPt);
    const pChest = projectPoint(skeleton.chest);
    const pMidSaddle = {
      x: (pShoulder.x + pChest.x) * 0.5,
      y: (pShoulder.y + pChest.y) * 0.5,
    };
    const bodyRight2D = projectDir2D(bodyRight);
    const saddleAng = Math.atan2(bodyRight2D.y, bodyRight2D.x);
    ctx.fillStyle = black;
    ctx.beginPath();
    ctx.ellipse(pMidSaddle.x, pMidSaddle.y + 2, 23.0, 10.5, saddleAng, 0, TAU);
    ctx.fill();

    // Black front & hind legs
    ctx.strokeStyle = black;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pHip = projectPoint(leg.hip);
      const pKnee = projectPoint(leg.knee);
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      ctx.lineWidth = leg.front ? 14.5 : 15.8;
      ctx.beginPath();
      ctx.moveTo(pHip.x, pHip.y);
      ctx.lineTo(pKnee.x, pKnee.y);
      ctx.lineTo(pPaw.x, pPaw.y);
      ctx.lineTo(pToe.x, pToe.y);
      ctx.stroke();
    }

    // Black stubby pom tail
    const pTail = projectPoint(skeleton.tail[0]);
    ctx.fillStyle = black;
    ctx.beginPath();
    ctx.arc(pTail.x, pTail.y, 7.6, 0, TAU);
    ctx.fill();

    // Black round bear ears
    for (const side of [-1, 1] as const) {
      const earPos = headPoint(side * 19.2, 22.0, -3.5);
      const pEar = projectPoint(earPos);
      ctx.fillStyle = black;
      ctx.beginPath();
      ctx.arc(pEar.x, pEar.y, 11.2, 0, TAU);
      ctx.fill();
    }

    // Classic tilted black panda eye patches behind the blank derpy eyes
    for (const side of [-1, 1] as const) {
      const eyePatch = computeSkullDecalFrame(skeleton, side * 0.5, 0.04);
      const epAlpha = smoothstep(0.02, 0.34, eyePatch.facing);
      if (epAlpha <= 0.01) continue;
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
      ctx.ellipse(side * 0.8, 0.8, 9.8, 8.2, side * 0.34, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
    return;
  }

  if (coat.pattern === 'bunny') {
    const pink = coat.innerEarColor ?? '#F7B4C4';
    ctx.save();

    // Soft pink inner-ear ovals projected cleanly onto the tall bunny ears
    const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
    const earAlpha = smoothstep(-0.08, 0.32, headFacing);
    if (earAlpha > 0.01) {
      ctx.fillStyle = pink;
      ctx.globalAlpha = 0.88 * earAlpha;
      for (const [ear, side] of [
        [skeleton.earL, -1] as const,
        [skeleton.earR, 1] as const,
      ]) {
        const spine = getBunnyEarSpine(ear, side, skeleton);
        const pStart = projectPoint(spine[1]);
        const pEnd = projectPoint(spine[4]);
        const cx = (pStart.x + pEnd.x) * 0.5;
        const cy = (pStart.y + pEnd.y) * 0.5;
        const ang = Math.atan2(pEnd.y - pStart.y, pEnd.x - pStart.x);
        const len = Math.max(8, Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) * 0.62);
        ctx.beginPath();
        ctx.ellipse(cx, cy, len, 3.6, ang, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Soft fluffy permanent bunny blush cheeks
    for (const side of [-1, 1] as const) {
      const cheek = computeSkullDecalFrame(skeleton, side * 0.78, -0.18);
      const cAlpha = smoothstep(0.05, 0.36, cheek.facing);
      if (cAlpha <= 0.01) continue;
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

    // Subtle soft warm wing contour shading on the two chubby tucked side wings
    const wings = getDuckWingTransforms(skeleton);
    for (let i = 0; i < wings.length; i++) {
      const w = wings[i];
      const wingNormal = {
        x: w.right.x * w.side,
        y: w.right.y * w.side,
        z: w.right.z * w.side,
      };
      const facing = dot3(wingNormal, VIEW_DIR);
      const wAlpha = smoothstep(-0.1, 0.32, facing);
      if (wAlpha <= 0.01) continue;

      const pWing = projectPoint(w.center);
      const fwd2d = projectDir2D(w.fwd);
      const ang = Math.atan2(fwd2d.y, fwd2d.x);
      ctx.save();
      ctx.globalAlpha = 0.55 * wAlpha;
      ctx.translate(pWing.x, pWing.y);
      ctx.rotate(ang);
      ctx.strokeStyle = coat.rim;
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, 10.5, 0.25, Math.PI - 0.15);
      ctx.stroke();
      ctx.restore();
    }

    // Plump orange 3D webbed feet tint
    ctx.fillStyle = orange;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      const pMid = { x: (pPaw.x + pToe.x) * 0.5, y: (pPaw.y + pToe.y) * 0.5 };
      const ang = Math.atan2(pToe.y - pPaw.y, pToe.x - pPaw.x);
      ctx.beginPath();
      ctx.ellipse(pMid.x, pMid.y + 0.5, 7.2, 4.6, ang, 0, TAU);
      ctx.fill();
    }

    // Orange base fill over the 3D protruding beak ellipsoid (so side profiles are bright orange too!)
    const beakBase = headPoint(0, -4.5, 24.5);
    const pBeak = projectPoint(beakBase);
    ctx.fillStyle = orange;
    ctx.beginPath();
    ctx.ellipse(pBeak.x, pBeak.y, 12.6, 6.2, 0, 0, TAU);
    ctx.fill();

    ctx.restore();
    return;
  }

  if (coat.pattern === 'redPanda') {
    const dark = coat.pointColor ?? '#3A1E15';
    const white = coat.bibColor ?? '#FAF2E4';
    ctx.save();

    // Dark chocolate belly & legs
    const bellyPt = quadBezier3(skeleton.pelvis, spineMid, skeleton.chest, 0.48);
    const bellyCenter: Vec3 = {
      x: bellyPt.x - backNormal.x * 10.2,
      y: bellyPt.y - backNormal.y * 10.2,
      z: bellyPt.z - backNormal.z * 10.2,
    };
    drawProjected3DPatch(
      ctx,
      bellyCenter,
      { x: -backNormal.x, y: -backNormal.y, z: -backNormal.z },
      13.5,
      9.2,
      0,
      dark,
      -0.45,
      false
    );

    ctx.strokeStyle = dark;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const pHip = projectPoint(leg.hip);
      const pKnee = projectPoint(leg.knee);
      const pPaw = projectPoint(leg.paw);
      const pToe = projectPoint(leg.toe);
      ctx.lineWidth = leg.front ? 12.6 : 13.8;
      ctx.beginPath();
      ctx.moveTo(pHip.x, pHip.y);
      ctx.lineTo(pKnee.x, pKnee.y);
      ctx.lineTo(pPaw.x, pPaw.y);
      ctx.lineTo(pToe.x, pToe.y);
      ctx.stroke();
    }

    // Bold alternating dark-brown rings along the huge fluffy striped tail
    const rpTail = getSpeciesTailChain(skeleton, 'redPanda', false);
    ctx.strokeStyle = dark;
    ctx.lineCap = 'round';
    for (let i = 2; i < rpTail.points.length - 1; i += 2) {
      const pPrev = projectPoint(rpTail.points[i - 1]);
      const pCur = projectPoint(rpTail.points[i]);
      const pNext = projectPoint(rpTail.points[i + 1]);
      const tx = pNext.x - pPrev.x;
      const ty = pNext.y - pPrev.y;
      const tl = Math.hypot(tx, ty);
      if (tl < 0.4) continue;
      const nx = -ty / tl;
      const ny = tx / tl;
      const r = rpTail.radii[i] * 1.08;
      ctx.lineWidth = Math.max(4.4, r * 0.52);
      ctx.beginPath();
      ctx.moveTo(pCur.x - nx * r, pCur.y - ny * r);
      ctx.lineTo(pCur.x + nx * r, pCur.y + ny * r);
      ctx.stroke();
    }
    if (rpTail.points.length >= 2) {
      const pTip = projectPoint(rpTail.points[rpTail.points.length - 1]);
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.arc(pTip.x, pTip.y, rpTail.radii[rpTail.radii.length - 1] * 1.08, 0, TAU);
      ctx.fill();
    }

    // White ear rims
    for (const ear of [skeleton.earL, skeleton.earR]) {
      const pBase = projectPoint(ear.base);
      const pTip = projectPoint(ear.tip);
      ctx.strokeStyle = white;
      ctx.lineWidth = 4.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(lerp(pBase.x, pTip.x, 0.25), lerp(pBase.y, pTip.y, 0.25));
      ctx.lineTo(pTip.x, pTip.y);
      ctx.stroke();
    }

    // White cheeks, white muzzle & cute white eyebrow spots
    const muzzle = computeSkullDecalFrame(skeleton, 0, -0.32);
    const mAlpha = smoothstep(-0.05, 0.3, muzzle.facing);
    if (mAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = mAlpha;
      ctx.transform(muzzle.ux, muzzle.uy, muzzle.vx, muzzle.vy, muzzle.px, muzzle.py);
      ctx.fillStyle = white;
      ctx.beginPath();
      ctx.ellipse(0, 1.2, 11.2, 7.2, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    for (const side of [-1, 1] as const) {
      const cheek = computeSkullDecalFrame(skeleton, side * 0.86, -0.18);
      const cAlpha = smoothstep(0.02, 0.32, cheek.facing);
      if (cAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = cAlpha;
        ctx.transform(cheek.ux, cheek.uy, cheek.vx, cheek.vy, cheek.px, cheek.py);
        ctx.fillStyle = white;
        ctx.beginPath();
        ctx.ellipse(0, 0, 7.4, 5.8, side * 0.12, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      // Cute white eyebrow spot
      const brow = computeSkullDecalFrame(skeleton, side * 0.44, 0.44);
      const bAlpha = smoothstep(0.06, 0.35, brow.facing);
      if (bAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = bAlpha;
        ctx.transform(brow.ux, brow.uy, brow.vx, brow.vy, brow.px, brow.py);
        ctx.fillStyle = white;
        ctx.beginPath();
        ctx.ellipse(0, 0, 3.4, 2.3, side * -0.15, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      // Subtle dark russet-chocolate tear stripe beneath eye
      const tear = computeSkullDecalFrame(skeleton, side * 0.46, -0.22);
      const tAlpha = smoothstep(0.08, 0.36, tear.facing);
      if (tAlpha > 0.01) {
        ctx.save();
        ctx.globalAlpha = 0.78 * tAlpha;
        ctx.transform(tear.ux, tear.uy, tear.vx, tear.vy, tear.px, tear.py);
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.ellipse(0, 0.4, 2.4, 4.2, side * 0.12, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();
  }
}

function drawSingleEye(
  ctx: CanvasRenderingContext2D,
  pose: CatPoseData,
  coat: CoatStyle,
  side: -1 | 1,
  eyeColor: string
): void {
  const derp = clamp(pose.eyes.derp, -1, 1);
  const crossDerp = Math.max(0, derp);
  const wallDerp = Math.max(0, -derp);

  // Boba widening when cross-eyed; subtle comedic size asymmetry when wall-eyed
  const r =
    CAT_DIMENSIONS.eyeRadius *
    (1 + crossDerp * 0.08 + side * wallDerp * 0.045);
  const strokeW = CAT_DIMENSIONS.eyeStroke;
  const open = clamp(pose.eyes.open, 0, 1.25);
  const happy = clamp(pose.eyes.happy, 0, 1);
  const dizzy = clamp(pose.eyes.dizzy, 0, 1);
  const darkFur = coat.id === 'black' || coat.id === 'tuxedo';

  // 1. Bold counter-rotating cartoon dizzy spirals (@ @)
  if (dizzy > 0.05) {
    ctx.save();
    ctx.globalAlpha *= dizzy;

    // Backing disc for crisp cartoon readability at both 0.9x and 4x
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

    // Cute tiny outer corner lash flick
    ctx.lineWidth = strokeW * 0.85;
    ctx.beginPath();
    ctx.moveTo(side * r * 0.72, -r * 0.02);
    ctx.lineTo(side * r * 0.96, -r * 0.24);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 4. Open / blinking blank, soulless derpy cartoon eyes (zero anime catchlights!)
  const scaleY = clamp(open * (1 + crossDerp * 0.06), 0.15, 1.22);
  ctx.scale(1, scaleY);

  // Combined gaze + derp pupil offset:
  //   derp > 0: cross-eyed inward convergence (-side * derp)
  //   derp < 0: outward wall-eyed drift + vertical asymmetry ("head empty")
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

  // Capybara iconic half-lidded deadpan chill eyes (unbothered zen energy, zero catchlights)
  if (coat.relaxedEyes) {
    const capR = r * 0.86;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, capR, 0, TAU);
    ctx.fillStyle = eyeColor;
    ctx.fill();
    ctx.clip();

    // Subtle dark blank pupil peeking under half-closed lid
    ctx.fillStyle = coat.pupil ?? '#18110D';
    ctx.beginPath();
    ctx.arc(gx * 0.45, Math.max(0.4, gy * 0.35 + capR * 0.12), capR * 0.56, 0, TAU);
    ctx.fill();

    // Flat horizontal drooping upper eyelid covering top ~50% of the eye
    ctx.fillStyle = coat.fur;
    ctx.fillRect(-capR * 1.2, -capR * 1.2, capR * 2.4, capR * 1.22);
    ctx.restore();

    // Crisp flat horizontal deadpan eyelid bar straight across
    ctx.strokeStyle = coat.lid;
    ctx.lineWidth = strokeW * 1.32;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-capR * 1.05, 0.1);
    ctx.lineTo(capR * 1.05, 0.1);
    ctx.stroke();

    // Subtle lower rim curve
    ctx.lineWidth = strokeW * 0.8;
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
    // Ink-black cat: bold flat amber ring + completely matte blank dark pupil (no catchlights = peak derp)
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
    // Flat cartoon iris + round blank button pupil (zero highlights or shine = pure head-empty derp)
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

    // Clean flat outline around the eye
    ctx.strokeStyle = coat.lid;
    ctx.lineWidth = strokeW * 0.9;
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
  const lookAz = clamp(pose.eyes.lookX, -1, 1) * 0.14;
  const lookEl = clamp(pose.eyes.lookY, -1, 1) * 0.11;
  const derp = clamp(pose.eyes.derp, -1, 1);
  const crossDerp = Math.max(0, derp);
  const wallDerp = Math.max(0, -derp);
  const darkFace =
    coat.id === 'black' || coat.id === 'siamese';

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

      // Cute anime diagonal blush hash strokes (///) on high blush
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

  // 1. Eyes (left & right on skull surface with derp shift & species eye placement)
  const baseEyeAz =
    coat.species === 'capybara'
      ? 0.56
      : coat.species === 'duck'
        ? 0.52
        : CAT_DIMENSIONS.eyeAz;
  const baseEyeEl =
    coat.species === 'capybara'
      ? 0.16
      : coat.species === 'duck'
        ? 0.14
        : CAT_DIMENSIONS.eyeEl;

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

    // Hide eye if another body part (e.g. raised paw or curled tail) passes cleanly in front
    const occluderDepth = scene.sampleDepthAt(
      frame.px,
      frame.py,
      PART_HEAD | PART_EAR
    );
    if (occluderDepth > frame.depth + 2.8) continue;

    ctx.save();
    ctx.globalAlpha = faceAlpha;
    ctx.transform(frame.ux, frame.uy, frame.vx, frame.vy, frame.px, frame.py);
    drawSingleEye(ctx, pose, coat, cfg.side, cfg.color);
    ctx.restore();
  }

  // 2. Species Muzzle / 3D Duck Beak / Button Nose / Goofy Blep Tongue
  const mouthOpen = clamp(pose.mouth.open, 0, 1.25);
  const blep = clamp(pose.mouth.blep, 0, 1);

  if (coat.species === 'duck') {
    // 3D projected chubby orange duck beak (upper + lower rounded bill that opens on mouth.open!)
    const beakCenter3D = skeleton.internal.headPoint(0, -4.5, 25.0);
    const pBeak = projectPoint(beakCenter3D);
    const beakFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
    const beakAlpha = smoothstep(-0.35, 0.08, beakFacing);
    if (beakAlpha > 0.01) {
      const occluderDepth = scene.sampleDepthAt(
        pBeak.x,
        pBeak.y,
        PART_HEAD | PART_EAR
      );
      if (occluderDepth <= pBeak.depth + 3.2) {
        const up2d = projectDir2D(skeleton.headAxes.y);
        const beakTilt = Math.atan2(up2d.x, -up2d.y);
        const orange = coat.beakColor ?? '#F59B23';
        const openGap = mouthOpen > 0.06 ? smoothstep(0.06, 0.25, mouthOpen) * mouthOpen * 4.8 : 0;

        ctx.save();
        ctx.globalAlpha *= beakAlpha;
        ctx.translate(pBeak.x, pBeak.y);
        ctx.rotate(beakTilt);

        // Open mouth interior when quacking!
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
        ctx.ellipse(0, 2.1 + openGap * 0.72, 9.6, 3.6, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();

        // Upper plump rounded duck bill
        ctx.fillStyle = orange;
        ctx.strokeStyle = '#9E5408';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(0, -0.6 - openGap * 0.26, 11.4, 4.6, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();

        // Cute tiny bill nostrils on upper beak (when facing camera)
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
    // For capybara, project muzzle forward onto the tip of its big boxy snout
    if (coat.species === 'capybara') {
      const capSnout = projectPoint(skeleton.internal.headPoint(0, -4.2, 31.8));
      muzzleFrame.px = capSnout.x;
      muzzleFrame.py = capSnout.y;
      muzzleFrame.depth = capSnout.depth;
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

        // 2a. Goofy blep tongue poking right out beneath the :3 mouth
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

            // Cute tiny center crease line on the blep tongue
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
            // Iconic chill capybara Y-snout mouth
            ctx.moveTo(0, 1.0);
            ctx.lineTo(0, 3.0);
            ctx.moveTo(-4.4, 3.8);
            ctx.quadraticCurveTo(0, 2.2, 4.4, 3.8);
          } else {
            // Tiny stem under nose + left/right :3 cheek arcs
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
          // Wide chill dark-brown capybara snout nose with twin nostril ticks
          ctx.fillStyle = '#2B1C12';
          ctx.beginPath();
          ctx.ellipse(0, -0.35, 3.6, 1.9, 0, 0, TAU);
          ctx.fill();
        } else if (isDarkNoseFriend) {
          // Cute rounded dark dog/bear button nose
          ctx.fillStyle = '#231A16';
          ctx.beginPath();
          ctx.moveTo(0, 1.35);
          ctx.quadraticCurveTo(-2.45, 0.2, -2.25, -1.05);
          ctx.quadraticCurveTo(0, -1.65, 2.25, -1.05);
          ctx.quadraticCurveTo(2.45, 0.2, 0, 1.35);
          ctx.closePath();
          ctx.fill();
        } else {
          // Tiny adorable rounded triangle button nose (cats, ghost, bunny)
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
      if (coat.species === 'capybara') {
        const capMouth = projectPoint(skeleton.internal.headPoint(0, -7.2, 30.8));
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

          // Rounder cartoon mouth silhouette
          ctx.beginPath();
          ctx.moveTo(-mw, -mh * 0.26);
          ctx.quadraticCurveTo(-mw * 0.45, -mh * 0.48, 0, -mh * 0.34);
          ctx.quadraticCurveTo(mw * 0.45, -mh * 0.48, mw, -mh * 0.26);
          ctx.bezierCurveTo(mw * 0.96, mh * 0.78, mw * 0.5, mh * 1.06, 0, mh * 1.06);
          ctx.bezierCurveTo(-mw * 0.5, mh * 1.06, -mw * 0.96, mh * 0.78, -mw, -mh * 0.26);
          ctx.closePath();

          ctx.fillStyle = coat.mouth;
          ctx.fill();

          // Clipped interior details: pink tongue + cute teeth/fangs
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

          // Crisp cartoon outline around open mouth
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
          // Distance behind the brightest rotating lead spoke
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
  // Diagonalize 2x2 covariance [[sxx, sxy], [sxy, syy]] for clean parametric ellipse boundary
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

  // Walk slightly beyond full circle to close seams cleanly
  for (let i = 0; i <= samples; i++) {
    const a = ((i % samples) * TAU) / samples;
    const ca = Math.cos(a);
    const sa = Math.sin(a);

    // Point just inside ellipse boundary
    const lx = r1 * ca;
    const ly = r2 * sa;
    const px = e.sx + (lx * ct - ly * st) * 0.97;
    const py = e.sy + (lx * st + ly * ct) * 0.97;

    // Outward 2D normal on the ellipse
    const nlx = ca / r1;
    const nly = sa / r2;
    let nx = nlx * ct - nly * st;
    let ny = nlx * st + nly * ct;
    const nl = Math.hypot(nx, ny);
    if (nl > 1e-5) {
      nx /= nl;
      ny /= nl;
    }

    // Compare foreground depth of this part with background depth just outside its boundary
    const dFront = e.sd + e.kx * (px - e.sx) + e.ky * (py - e.sy);
    const dBack = scene.sampleDepthAt(px + nx * 2.8, py + ny * 2.8, e.partMask);
    const dOcclude = scene.sampleDepthAt(px, py, e.partMask);

    // Highlight only where this part is genuinely in FRONT of another visible body part behind it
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
  ctx.save();
  // Clip rim strokes strictly inside the cat silhouette so they never bleed onto the sticker outline
  ctx.beginPath();
  traceSmoothLoops(ctx, scene.silhouetteLoops);
  ctx.clip('nonzero');

  // 1. Subtle top-keylight silhouette rim along upward-facing outer edges
  ctx.strokeStyle = coat.rim;
  ctx.lineWidth = 2.0;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.55;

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

      // With inside on the RIGHT of CW segment, outward normal is LEFT: (ty, -tx) / tl
      const outX = ty / tl;
      const outY = -tx / tl;
      // Top-left key light direction: (-0.35, -0.94)
      const lightDot = outX * -0.35 + outY * -0.94;

      if (lightDot > 0.42) {
        // Inset slightly inside silhouette so stroke sits cleanly inside clip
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

  // 2. Internal 3D depth-contrast crease highlights (chin over chest, paws over torso, tail over flank)
  ctx.globalAlpha = 0.42;
  drawEllipsoidDepthCrease(ctx, scene.skullEllipsoid, scene, coat.rim, 34, 4.4, 1.45);

  // Foreground leg & tail depth-overlap creases
  ctx.globalAlpha = 0.56;
  ctx.strokeStyle = coat.rim;
  ctx.lineWidth = 1.65;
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

  const legDefs: Array<{ leg: SolvedLeg; mask: number }> = [
    { leg: skeleton.legFL, mask: PART_LEG_FL },
    { leg: skeleton.legFR, mask: PART_LEG_FR },
    { leg: skeleton.legBL, mask: PART_LEG_BL },
    { leg: skeleton.legBR, mask: PART_LEG_BR },
  ];
  for (let i = 0; i < legDefs.length; i++) {
    const { leg, mask } = legDefs[i];
    drawChainCrease(
      [leg.hip, lerp3(leg.hip, leg.knee, 0.5), leg.knee, lerp3(leg.knee, leg.paw, 0.5), leg.paw, leg.foot],
      [leg.front ? 5.7 : 6.5, 5.0, 4.4, 4.0, 3.8, 3.5],
      mask
    );
  }

  if (coat.species === 'cat' || coat.species === 'redPanda') {
    const tailChain = getSpeciesTailChain(skeleton, coat.species, false);
    drawChainCrease(tailChain.points, tailChain.radii, PART_TAIL);
  }

  // Subtle inner-ear concavity highlight for forward-facing pointed ears
  if (
    coat.species === 'cat' ||
    coat.species === 'shiba' ||
    coat.species === 'corgi' ||
    coat.species === 'redPanda'
  ) {
    const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
    const earFade = smoothstep(0.18, 0.55, headFacing);
    if (earFade > 0.02) {
      ctx.globalAlpha = 0.35 * earFade;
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
  coat: CoatStyle,
  accessory: AccessoryId
): void {
  if (accessory === 'none') return;

  const { headPoint } = skeleton.internal;
  const up2d = projectDir2D(skeleton.headAxes.y);
  const headTilt = Math.atan2(up2d.x, -up2d.y);
  const headFacing = dot3(skeleton.headAxes.z, VIEW_DIR);
  const duckAdjust = coat.species === 'duck' ? -1.4 : 0;

  if (accessory === 'bread') {
    // Iconic "inbread" sliced toast collar framing the companion's face!
    const anchor = headPoint(0, 1.0, 4.5);
    const p = projectPoint(anchor);
    const horizForeshorten = clamp(0.45 + 0.55 * Math.abs(headFacing), 0.45, 1.0);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt);
    ctx.scale(horizForeshorten, 1);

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

    // Crisp sticker halo around outer toast crust
    traceToastOuter(0);
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 5.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Golden-brown toasted bread crust ring (evenodd punches clean hole for the face!)
    ctx.beginPath();
    traceToastOuter(0);
    ctx.moveTo(22.8, 1.5);
    traceFaceHole();
    ctx.fillStyle = '#B86B27';
    ctx.fill('evenodd');

    // Warm golden inner toast crumb slice
    ctx.beginPath();
    traceToastOuter(4.4);
    ctx.moveTo(22.8, 1.5);
    traceFaceHole();
    ctx.fillStyle = '#F7E7C6';
    ctx.fill('evenodd');

    // Crisp comic crust outline + soft toasted inner face-hole edge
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

    // Cute tiny bread crumb pores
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
    // Plump 3D-projected juicy orange orb sitting on the crown with tiny bounce & green leaf!
    const bounce = Math.abs(Math.sin(pose.fx.phase * 3.2)) * 1.1;
    const anchor = headPoint(0, 26.2 + duckAdjust + bounce, 1.5);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt * 0.85);

    const rx = 10.6;
    const ry = 8.9;

    // Cute green tangerine leaf + brown stem behind/top of orb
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

    // Sticker outline around tangerine body
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.6;
    ctx.stroke();

    // Juicy flat-cartoon orange fill + warm lower shading band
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

    // Crisp cartoon rim
    ctx.strokeStyle = '#AD4D00';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.stroke();

    // Tiny stem dimple at top
    ctx.fillStyle = '#5E3A1A';
    ctx.beginPath();
    ctx.ellipse(0.4, -ry + 2.2, 2.1, 1.0, 0, 0, TAU);
    ctx.fill();

    ctx.restore();
    return;
  }

  if (accessory === 'frogHat') {
    // Lime-green dome cap hugging top of skull + two derpy bulging frog eyes on top!
    const anchor = headPoint(0, 18.0 + duckAdjust, 2.0);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt);

    // Sticker halo behind frog hat silhouette (dome + twin eye bumps)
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

    // Main lime-green frog cap dome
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

    // Two bulging derpy frog eyes sitting on top of the hat!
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

      // White frog eyeball disc
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(ex, ey, 4.9, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#3B7825';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      // Tiny blank derpy wall-eyed black frog pupil (zero catchlights!)
      ctx.fillStyle = '#141816';
      ctx.beginPath();
      ctx.arc(ex + side * 1.1, ey - 0.3, 2.2, 0, TAU);
      ctx.fill();
    }

    // Subtle cute frog smile line on front brim when facing forward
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
    // Charming two-loop pink/coral bow + center knot perched jauntily on the crown!
    const anchor = headPoint(0, 23.8 + duckAdjust, 4.2);
    const p = projectPoint(anchor);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt - 0.12);

    const traceBow = (): void => {
      // Left loop
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-5, -9.5, -16.5, -9.2, -16.0, -0.5);
      ctx.bezierCurveTo(-15.5, 7.8, -5.5, 7.6, 0, 1.0);
      // Right loop
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(5, -9.5, 16.5, -9.2, 16.0, -0.5);
      ctx.bezierCurveTo(15.5, 7.8, 5.5, 7.6, 0, 1.0);
      ctx.closePath();
    };

    // Cute dangling ribbon tails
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

    // Main bow loops with sticker outline
    traceBow();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.8;
    ctx.stroke();
    ctx.fillStyle = '#FF6F9C';
    ctx.fill();
    ctx.strokeStyle = '#BD3563';
    ctx.lineWidth = 1.3;
    ctx.stroke();

    // Inner bow fold creases
    ctx.strokeStyle = '#C93B6B';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-3.5, 0);
    ctx.lineTo(-9.8, -1.6);
    ctx.moveTo(3.5, 0);
    ctx.lineTo(9.8, -1.6);
    ctx.stroke();

    // Plump center bow knot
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
    // Crisp 3-peak golden mini crown with coral-red & teal jewel dots tilted jauntily on crown!
    const anchor = headPoint(2.5, 24.8 + duckAdjust, 3.0);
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

    // Sticker halo
    traceCrown();
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 3.8;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Golden crown fill + darker gold lower band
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

    // Cute tiny golden spheres on the 3 crown peaks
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

    // Tiny royal jewel dots (coral-red center, teal sides)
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
    // Curved green stem + two tiny swaying leaves sprouting from top of skull!
    const anchor = headPoint(0, 21.5 + duckAdjust, 1.0);
    const p = projectPoint(anchor);
    const sway = Math.sin(pose.fx.phase * 3.8) * 0.16;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(headTilt + sway);

    // Stem sticker halo + crisp green stem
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

    // Two bouncy teardrop leaves at stem tip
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

      // Tiny leaf center vein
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

  // Crisp sticker halo
  ctx.strokeStyle = STICKER_OUTLINE_COLOR;
  ctx.lineWidth = 3.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Punchy cartoon gold-amber rim + bright sunny fill
  ctx.fillStyle = '#FFD43B';
  ctx.fill();
  ctx.strokeStyle = '#C87A0A';
  ctx.lineWidth = 0.95;
  ctx.stroke();

  // Gleaming white sparkle core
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

  // Crisp white sticker outline
  ctx.strokeStyle = STICKER_OUTLINE_COLOR;
  ctx.lineWidth = 0.46;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Juicy coral-pink anime heart + crisp rose border
  ctx.fillStyle = '#FF6B8B';
  ctx.fill();
  ctx.strokeStyle = '#D63A60';
  ctx.lineWidth = 0.14;
  ctx.stroke();

  // Cute glossy highlight dot on upper-left lobe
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

  const noseFrame = computeSkullDecalFrame(skeleton, 0, -0.17);
  const faceFade = smoothstep(-0.25, 0.12, noseFrame.facing);
  if (faceFade <= 0.01) return;

  const nose3D = skeleton.internal.headPoint(0, -3.6, CAT_DIMENSIONS.skull[2]);
  const pNose = projectPoint(nose3D);

  // Smooth breathing inflation/deflation synced with fx.phase
  const breath = 0.5 + 0.5 * Math.sin(pose.fx.phase * 2.2);
  const bubbleR = (3.4 + breath * 5.8) * (0.45 + 0.55 * snot);

  // Offset bubble outward along projected head forward direction so it stays attached to the nose
  const out2D = projectDir2D(skeleton.headAxes.z);
  const outLen = Math.hypot(out2D.x, out2D.y);
  let ox = outLen > 0.25 ? out2D.x / outLen : 0.72;
  let oy = outLen > 0.25 ? out2D.y / outLen : 0.42;
  // Bias gently downward/right when head points straight at camera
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

  // Subtle sticker halo around the bubble
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
  ctx.strokeStyle = 'rgba(246, 246, 243, 0.85)';
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Translucent glossy baby-blue/white fill
  const grad = ctx.createRadialGradient(-rx * 0.28, -ry * 0.28, rx * 0.1, 0, 0, Math.max(rx, ry));
  grad.addColorStop(0, 'rgba(244, 251, 255, 0.86)');
  grad.addColorStop(0.55, 'rgba(206, 236, 255, 0.72)');
  grad.addColorStop(1, 'rgba(154, 212, 248, 0.78)');
  ctx.fillStyle = grad;
  ctx.fill();

  // Crisp anime blue rim
  ctx.strokeStyle = '#5D9ED1';
  ctx.lineWidth = 1.45;
  ctx.stroke();

  // Curved white shine highlight arc + tiny glint dot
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
  const dropScale = (0.72 + 0.35 * smoothstep(0.02, 0.3, sweat));

  ctx.save();
  ctx.globalAlpha = smoothstep(0.02, 0.22, sweat);
  ctx.translate(pTemple.x + 5.5, pTemple.y - 4.0 + bob);
  ctx.scale(dropScale / squash, dropScale * squash);

  // Classic anime teardrop silhouette
  ctx.beginPath();
  ctx.moveTo(0, -7.6);
  ctx.bezierCurveTo(2.4, -3.2, 4.8, 0.4, 4.6, 3.0);
  ctx.bezierCurveTo(4.4, 5.8, 2.4, 7.2, 0, 7.2);
  ctx.bezierCurveTo(-2.4, 7.2, -4.4, 5.8, -4.6, 3.0);
  ctx.bezierCurveTo(-4.8, 0.4, -2.4, -3.2, 0, -7.6);
  ctx.closePath();

  // Crisp sticker white outline
  ctx.strokeStyle = STICKER_OUTLINE_COLOR;
  ctx.lineWidth = 3.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Glossy cyan-blue anime gradient fill
  const grad = ctx.createLinearGradient(0, -7.5, 0, 7.2);
  grad.addColorStop(0, '#C7F5FF');
  grad.addColorStop(0.45, '#59CEF8');
  grad.addColorStop(1, '#269CE0');
  ctx.fillStyle = grad;
  ctx.fill();

  // Crisp dark cyan-blue comic outline
  ctx.strokeStyle = '#186391';
  ctx.lineWidth = 1.35;
  ctx.stroke();

  // Glossy white gleam along upper-left curve + tiny dot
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

  // Punchy central comic flash burst on peak impact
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

    // Sticker backing
    ctx.strokeStyle = STICKER_OUTLINE_COLOR;
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(ca * r0, sa * r0);
    ctx.lineTo(ca * r1, sa * r1);
    ctx.stroke();

    // Crisp sunny-gold / coral / ink spark ray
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

  // Anchor near upper-right of chibi head; tail points toward mouth
  const mouth3D = skeleton.internal.headPoint(0, -6, 20);
  const pMouth = projectPoint(mouth3D);
  const pHead = projectPoint(skeleton.head);

  const cryWord = activeCoat.cryWord || 'MEOW!';
  const softWord = `${cryWord.replace(/!+$/, '').toLowerCase()}~`;
  const label = loud > 0.45 ? cryWord : softWord;

  // Bouncy cartoon pop-in scale & dynamic width for all cry words (BOO! .. SQUEAK!)
  const popIn = smoothstep(0, 0.28, meow);
  const popOvershoot = 1 + Math.sin(popIn * Math.PI) * 0.1;
  const popScale = (0.7 + 0.34 * popIn + loud * 0.16) * popOvershoot;
  const baseHalfW = Math.max(26, 11 + label.length * 4.4);
  const halfW = (loud > 0.45 ? baseHalfW * 1.08 : baseHalfW * 0.94) * popScale;
  const halfH = (loud > 0.45 ? 15.5 : 13) * popScale;

  let bx = pHead.x + 38;
  let by = pHead.y - 38;

  // Clamp strictly inside viewBounds if provided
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

  // Compute hand-drawn bubble perimeter points with lively cartoon spikes & boil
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

  // Speech tail pointing from bubble edge toward cat mouth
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

  // Subtle cartoon drop-offset shadow for punchy comic sticker pop
  ctx.save();
  ctx.translate(1.8, 2.2);
  traceBubble();
  ctx.fillStyle = loud > 0.45 ? 'rgba(255, 107, 139, 0.45)' : 'rgba(20, 20, 28, 0.22)';
  ctx.fill();
  ctx.restore();

  // Speech tail fill + stroke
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

  // Bubble body stroke + fill (covers tail seam cleanly)
  traceBubble();
  ctx.fillStyle = '#FFFDF9';
  ctx.fill();
  ctx.strokeStyle = '#141418';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Re-fill inner tail wedge without stroke to merge seamlessly with bubble interior
  ctx.beginPath();
  ctx.moveTo(base1X - dirX * 2, base1Y - dirY * 2);
  ctx.lineTo(tipX - dirX * 2.2, tipY - dirY * 2.2);
  ctx.lineTo(base2X - dirX * 2, base2Y - dirY * 2);
  ctx.closePath();
  ctx.fillStyle = '#FFFDF9';
  ctx.fill();

  // Bold hand-lettered comic text with crisp outline & subtle boil jitter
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

  // Spine & Neck
  drawSegment(skeleton.pelvis, skeleton.spine, '#38BDF8', 2.4);
  drawSegment(skeleton.spine, skeleton.chest, '#38BDF8', 2.4);
  drawSegment(skeleton.chest, skeleton.neck, '#38BDF8', 2.0);
  drawSegment(skeleton.neck, skeleton.head, '#38BDF8', 2.0);

  // Tail chain
  for (let i = 1; i < skeleton.tail.length; i++) {
    drawSegment(skeleton.tail[i - 1], skeleton.tail[i], '#FBBF24', 1.8);
  }

  // 4 Legs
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

  // Ears
  drawSegment(skeleton.earL.base, skeleton.earL.tip, '#F472B6', 1.8);
  drawSegment(skeleton.earR.base, skeleton.earR.tip, '#F472B6', 1.8);
  drawJoint(skeleton.earL.tip, '#F472B6', 2.0);
  drawJoint(skeleton.earR.tip, '#F472B6', 2.0);

  // Head axes gizmo (X red, Y green, Z blue)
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

  // Core joints
  drawJoint(skeleton.root, '#F8FAFC', 2.2);
  drawJoint(skeleton.pelvis, '#38BDF8', 2.8);
  drawJoint(skeleton.chest, '#38BDF8', 2.8);
  drawJoint(skeleton.head, '#38BDF8', 3.0);

  ctx.restore();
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
  const effectiveAccessory: AccessoryId =
    options?.accessory ?? coat.defaultAccessory ?? 'none';
  const showShadow = options?.shadow ?? true;
  const showOutline = options?.outline ?? true;
  const showRim = options?.rim ?? true;
  const showFx = options?.fx ?? true;
  const debugBones = options?.debugBones ?? false;
  const viewBounds = options?.viewBounds;

  const skeleton = solveSkeleton(pose);
  const scene = buildCatSdf(skeleton, {
    hiRes: scale >= 0.45,
    includeOutline: showOutline,
    species: coat.species,
    extraCheeks: coat.id === 'british',
  });

  const floatLift =
    coat.floatAmp && coat.floatAmp > 0
      ? Math.sin(pose.fx.phase * 2.5) * coat.floatAmp
      : 0;
  const bodyOpacity =
    coat.opacity !== undefined && coat.opacity < 1
      ? clamp(coat.opacity, 0.1, 1)
      : 1;

  const transformInfo = { x, y: y - floatLift * scale, scale };

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // 1. Ground shadow (stays anchored on floor while Ghost Cat gently hovers!)
  if (showShadow && pose.shadow.alpha > 0.005) {
    drawGroundShadow(ctx, skeleton, pose);
  }

  // Apply gentle eerie hover lift for Ghost Cat (or zero for grounded companions)
  if (floatLift !== 0) {
    ctx.translate(0, -floatLift);
  }

  // 2. Back FX (orbiting stars behind head + purr aura)
  if (showFx) {
    drawCatFx(ctx, pose, skeleton, 'back', viewBounds, transformInfo, coat);
  }

  // 3-5. Body silhouette, sticker outline, species patterns & light-coat hairline (respects Ghost translucency)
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

    // 5. Clipped 3D surface patterns (tabby, tuxedo, calico, siamese, species markings)
    if (coat.pattern !== 'solid') {
      ctx.save();
      ctx.beginPath();
      traceSmoothLoops(ctx, scene.silhouetteLoops);
      ctx.clip('nonzero');
      drawCoatPatterns(ctx, skeleton, coat);
      ctx.restore();
    }

    // Subtle crisp hairline contour for light-colored companions so they pop cleanly on light backgrounds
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

  // 6.5. Toast collar ('bread') frames the face behind face decals with an evenodd cutout!
  if (effectiveAccessory === 'bread') {
    drawHeadAccessory(ctx, pose, skeleton, coat, 'bread');
  }

  // 7. 3D skull decal eyes, species muzzle / duck beak, open mouth, and 8-spoke forehead spinner
  drawFaceDecals(ctx, pose, skeleton, scene, coat);

  // 7.5. 3D crown head accessories (tangerine, frogHat, ribbon, crown, sprout)
  if (effectiveAccessory !== 'none' && effectiveAccessory !== 'bread') {
    drawHeadAccessory(ctx, pose, skeleton, coat, effectiveAccessory);
  }

  // 8. Front FX (front orbiting stars, Zzz, hearts, paw impacts, boiling cry speech bubble)
  if (showFx) {
    drawCatFx(ctx, pose, skeleton, 'front', viewBounds, transformInfo, coat);
  }

  // 9. Optional debug skeleton bone overlay
  if (debugBones) {
    drawCatBones(ctx, skeleton);
  }

  ctx.restore();

  return skeleton;
}
