export * from './types.js';
export {
  DEG,
  TAU,
  ELEVATION_DEG,
  ELEVATION_RAD,
  SIN_ELEV,
  COS_ELEV,
  clamp,
  lerp,
  smoothstep,
  wrapAngle,
  vec3,
  add3,
  sub3,
  dot3,
  len3,
  norm3,
  lerp3,
  cross3,
  quadBezier3,
  rotateAroundAxis,
  projectPoint,
} from './math.js';
export {
  createRestPose,
  makePose,
  clonePose,
  mergePose,
  lerpPose,
} from './pose.js';
export {
  CAT_DIMENSIONS,
  solveSkeleton,
  createRootTransform,
  solveTwoBoneIK,
} from './skeleton.js';
export {
  DEFAULT_CAT_RIG,
  SPECIES_RIGS,
  getSpeciesRig,
  getCoatRig,
} from './rigs.js';
export {
  COAT_LIST,
  COATS,
  DEFAULT_COAT,
  getCoatStyle,
  ACCESSORY_LIST,
  ACCESSORIES,
  DEFAULT_ACCESSORY,
  getAccessoryStyle,
} from './coats.js';
export {
  drawCat,
  drawCatFx,
  drawCatBones,
} from './renderer.js';
export {
  CLIPS,
  CLIP_NAMES,
  STRIDE_LENGTHS,
  MEOW_TIMING,
  meowEnvelope,
  applyMeowOverlay,
  computeStretchPose,
  getClipPose,
} from './clips.js';
export {
  createCatController,
  ShakeDetector,
  CONTROLLER_TUNING,
} from './controller.js';
export {
  createCatAudio,
} from './audio.js';
