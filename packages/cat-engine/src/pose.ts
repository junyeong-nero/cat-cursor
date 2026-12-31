import type { CatPoseData, DeepPartialPose } from './types.js';
import { DEG, lerp, wrapAngle } from './math.js';

export function createRestPose(): CatPoseData {
  return {
    root: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, pivotY: 0, squash: 0 },
    pelvis: { x: 0, y: 25, z: -15, roll: 0 },
    chest: { x: 0, y: 27, z: 13, roll: 0 },
    head: { x: 0, y: 50, z: 22, yaw: 0, pitch: 0, roll: 0 },
    earL: { pitch: 0, splay: 0 },
    earR: { pitch: 0, splay: 0 },
    legFL: { x: -10, y: 0, z: 17, curl: 0 },
    legFR: { x: 10, y: 0, z: 17, curl: 0 },
    legBL: { x: -10, y: 0, z: -17, curl: 0 },
    legBR: { x: 10, y: 0, z: -17, curl: 0 },
    tail: {
      lift: 22 * DEG,
      side: 10 * DEG,
      curlUp: 28 * DEG,
      curlSide: 16 * DEG,
      wave: 0,
      phase: 0,
      ground: 1,
    },
    eyes: { open: 1, lookX: 0, lookY: 0, happy: 0, dizzy: 0, derp: 0, phase: 0 },
    mouth: { open: 0, blep: 0 },
    spinner: { alpha: 0, phase: 0 },
    shadow: { alpha: 1, scale: 1 },
    fx: {
      zzz: 0,
      hearts: 0,
      stars: 0,
      impactL: 0,
      impactR: 0,
      purr: 0,
      meow: 0,
      loud: 0,
      boil: 0,
      blush: 0,
      sweat: 0,
      snot: 0,
      phase: 0,
    },
  };
}

export function clonePose(pose: CatPoseData): CatPoseData {
  return {
    root: { ...pose.root },
    pelvis: { ...pose.pelvis },
    chest: { ...pose.chest },
    head: { ...pose.head },
    earL: { ...pose.earL },
    earR: { ...pose.earR },
    legFL: { ...pose.legFL },
    legFR: { ...pose.legFR },
    legBL: { ...pose.legBL },
    legBR: { ...pose.legBR },
    tail: { ...pose.tail },
    eyes: { ...pose.eyes },
    mouth: { ...pose.mouth },
    spinner: { ...pose.spinner },
    shadow: { ...pose.shadow },
    fx: { ...pose.fx },
  };
}

export function mergePose(base: CatPoseData, patch?: DeepPartialPose): CatPoseData {
  if (!patch) return clonePose(base);
  return {
    root: patch.root ? { ...base.root, ...patch.root } : { ...base.root },
    pelvis: patch.pelvis ? { ...base.pelvis, ...patch.pelvis } : { ...base.pelvis },
    chest: patch.chest ? { ...base.chest, ...patch.chest } : { ...base.chest },
    head: patch.head ? { ...base.head, ...patch.head } : { ...base.head },
    earL: patch.earL ? { ...base.earL, ...patch.earL } : { ...base.earL },
    earR: patch.earR ? { ...base.earR, ...patch.earR } : { ...base.earR },
    legFL: patch.legFL ? { ...base.legFL, ...patch.legFL } : { ...base.legFL },
    legFR: patch.legFR ? { ...base.legFR, ...patch.legFR } : { ...base.legFR },
    legBL: patch.legBL ? { ...base.legBL, ...patch.legBL } : { ...base.legBL },
    legBR: patch.legBR ? { ...base.legBR, ...patch.legBR } : { ...base.legBR },
    tail: patch.tail ? { ...base.tail, ...patch.tail } : { ...base.tail },
    eyes: patch.eyes ? { ...base.eyes, ...patch.eyes } : { ...base.eyes },
    mouth: patch.mouth ? { ...base.mouth, ...patch.mouth } : { ...base.mouth },
    spinner: patch.spinner ? { ...base.spinner, ...patch.spinner } : { ...base.spinner },
    shadow: patch.shadow ? { ...base.shadow, ...patch.shadow } : { ...base.shadow },
    fx: patch.fx ? { ...base.fx, ...patch.fx } : { ...base.fx },
  };
}

export function makePose(patch?: DeepPartialPose): CatPoseData {
  return mergePose(createRestPose(), patch);
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

export function lerpPose(a: CatPoseData, b: CatPoseData, t: number): CatPoseData {
  return {
    root: {
      x: lerp(a.root.x, b.root.x, t),
      y: lerp(a.root.y, b.root.y, t),
      z: lerp(a.root.z, b.root.z, t),
      yaw: lerpAngle(a.root.yaw, b.root.yaw, t),
      pitch: lerpAngle(a.root.pitch, b.root.pitch, t),
      roll: lerpAngle(a.root.roll, b.root.roll, t),
      pivotY: lerp(a.root.pivotY, b.root.pivotY, t),
      squash: lerp(a.root.squash, b.root.squash, t),
    },
    pelvis: {
      x: lerp(a.pelvis.x, b.pelvis.x, t),
      y: lerp(a.pelvis.y, b.pelvis.y, t),
      z: lerp(a.pelvis.z, b.pelvis.z, t),
      roll: lerp(a.pelvis.roll, b.pelvis.roll, t),
    },
    chest: {
      x: lerp(a.chest.x, b.chest.x, t),
      y: lerp(a.chest.y, b.chest.y, t),
      z: lerp(a.chest.z, b.chest.z, t),
      roll: lerp(a.chest.roll, b.chest.roll, t),
    },
    head: {
      x: lerp(a.head.x, b.head.x, t),
      y: lerp(a.head.y, b.head.y, t),
      z: lerp(a.head.z, b.head.z, t),
      yaw: lerpAngle(a.head.yaw, b.head.yaw, t),
      pitch: lerp(a.head.pitch, b.head.pitch, t),
      roll: lerp(a.head.roll, b.head.roll, t),
    },
    earL: {
      pitch: lerp(a.earL.pitch, b.earL.pitch, t),
      splay: lerp(a.earL.splay, b.earL.splay, t),
    },
    earR: {
      pitch: lerp(a.earR.pitch, b.earR.pitch, t),
      splay: lerp(a.earR.splay, b.earR.splay, t),
    },
    legFL: {
      x: lerp(a.legFL.x, b.legFL.x, t),
      y: lerp(a.legFL.y, b.legFL.y, t),
      z: lerp(a.legFL.z, b.legFL.z, t),
      curl: lerp(a.legFL.curl, b.legFL.curl, t),
    },
    legFR: {
      x: lerp(a.legFR.x, b.legFR.x, t),
      y: lerp(a.legFR.y, b.legFR.y, t),
      z: lerp(a.legFR.z, b.legFR.z, t),
      curl: lerp(a.legFR.curl, b.legFR.curl, t),
    },
    legBL: {
      x: lerp(a.legBL.x, b.legBL.x, t),
      y: lerp(a.legBL.y, b.legBL.y, t),
      z: lerp(a.legBL.z, b.legBL.z, t),
      curl: lerp(a.legBL.curl, b.legBL.curl, t),
    },
    legBR: {
      x: lerp(a.legBR.x, b.legBR.x, t),
      y: lerp(a.legBR.y, b.legBR.y, t),
      z: lerp(a.legBR.z, b.legBR.z, t),
      curl: lerp(a.legBR.curl, b.legBR.curl, t),
    },
    tail: {
      lift: lerp(a.tail.lift, b.tail.lift, t),
      side: lerp(a.tail.side, b.tail.side, t),
      curlUp: lerp(a.tail.curlUp, b.tail.curlUp, t),
      curlSide: lerp(a.tail.curlSide, b.tail.curlSide, t),
      wave: lerp(a.tail.wave, b.tail.wave, t),
      phase: lerpAngle(a.tail.phase, b.tail.phase, t),
      ground: lerp(a.tail.ground, b.tail.ground, t),
    },
    eyes: {
      open: lerp(a.eyes.open, b.eyes.open, t),
      lookX: lerp(a.eyes.lookX, b.eyes.lookX, t),
      lookY: lerp(a.eyes.lookY, b.eyes.lookY, t),
      happy: lerp(a.eyes.happy, b.eyes.happy, t),
      dizzy: lerp(a.eyes.dizzy, b.eyes.dizzy, t),
      derp: lerp(a.eyes.derp, b.eyes.derp, t),
      phase: lerp(a.eyes.phase, b.eyes.phase, t),
    },
    mouth: {
      open: lerp(a.mouth.open, b.mouth.open, t),
      blep: lerp(a.mouth.blep, b.mouth.blep, t),
    },
    spinner: {
      alpha: lerp(a.spinner.alpha, b.spinner.alpha, t),
      phase: lerp(a.spinner.phase, b.spinner.phase, t),
    },
    shadow: {
      alpha: lerp(a.shadow.alpha, b.shadow.alpha, t),
      scale: lerp(a.shadow.scale, b.shadow.scale, t),
    },
    fx: {
      zzz: lerp(a.fx.zzz, b.fx.zzz, t),
      hearts: lerp(a.fx.hearts, b.fx.hearts, t),
      stars: lerp(a.fx.stars, b.fx.stars, t),
      impactL: lerp(a.fx.impactL, b.fx.impactL, t),
      impactR: lerp(a.fx.impactR, b.fx.impactR, t),
      purr: lerp(a.fx.purr, b.fx.purr, t),
      meow: lerp(a.fx.meow, b.fx.meow, t),
      loud: lerp(a.fx.loud, b.fx.loud, t),
      boil: lerp(a.fx.boil, b.fx.boil, t),
      blush: lerp(a.fx.blush, b.fx.blush, t),
      sweat: lerp(a.fx.sweat, b.fx.sweat, t),
      snot: lerp(a.fx.snot, b.fx.snot, t),
      phase: lerp(a.fx.phase, b.fx.phase, t),
    },
  };
}
