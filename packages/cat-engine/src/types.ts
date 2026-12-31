export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ProjectedPoint {
  x: number;
  y: number;
  depth: number;
}

export type LegName = 'legFL' | 'legFR' | 'legBL' | 'legBR';

export interface PoseRoot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  pivotY: number;
  squash: number;
}

export interface PoseTorsoPart {
  x: number;
  y: number;
  z: number;
  roll: number;
}

export interface PoseHead {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export interface PoseEar {
  pitch: number;
  splay: number;
}

export interface PoseLeg {
  x: number;
  y: number;
  z: number;
  curl: number;
}

export interface PoseTail {
  lift: number;
  side: number;
  curlUp: number;
  curlSide: number;
  wave: number;
  phase: number;
  ground: number;
}

export interface PoseEyes {
  open: number;
  lookX: number;
  lookY: number;
  happy: number;
  dizzy: number;
  derp: number;
  phase: number;
}

export interface PoseMouth {
  open: number;
  blep: number;
}

export interface PoseSpinner {
  alpha: number;
  phase: number;
}

export interface PoseShadow {
  alpha: number;
  scale: number;
}

export interface PoseFx {
  zzz: number;
  hearts: number;
  stars: number;
  impactL: number;
  impactR: number;
  purr: number;
  meow: number;
  loud: number;
  boil: number;
  blush: number;
  sweat: number;
  snot: number;
  phase: number;
}

export interface CatPoseData {
  root: PoseRoot;
  pelvis: PoseTorsoPart;
  chest: PoseTorsoPart;
  head: PoseHead;
  earL: PoseEar;
  earR: PoseEar;
  legFL: PoseLeg;
  legFR: PoseLeg;
  legBL: PoseLeg;
  legBR: PoseLeg;
  tail: PoseTail;
  eyes: PoseEyes;
  mouth: PoseMouth;
  spinner: PoseSpinner;
  shadow: PoseShadow;
  fx: PoseFx;
}

export type DeepPartialPose = {
  [K in keyof CatPoseData]?: Partial<CatPoseData[K]>;
};

export interface RootTransform {
  lift: number;
  scaleXZ: number;
  squashY: number;
  dir: (v: Vec3) => Vec3;
  vec: (v: Vec3) => Vec3;
  point: (v: Vec3) => Vec3;
}

export interface SolvedLeg {
  hip: Vec3;
  knee: Vec3;
  paw: Vec3;
  foot: Vec3;
  toe: Vec3;
  dir: Vec3;
  side: 1 | -1;
  front: boolean;
  floor: Vec3;
}

export interface SolvedEar {
  base: Vec3;
  tip: Vec3;
}

export interface HeadAxes {
  x: Vec3;
  y: Vec3;
  z: Vec3;
}

export type RigId =
  | 'cat'
  | 'british'
  | 'ghost'
  | 'corgi'
  | 'bunny'
  | 'duck'
  | 'capybara'
  | 'shiba'
  | 'panda'
  | 'redPanda';

export type LimbMode = 'quadruped' | 'biped' | 'hopper' | 'ghost';

export type EarStyle =
  | 'pointed'
  | 'roundedCat'
  | 'bear'
  | 'sideRound'
  | 'bunny'
  | 'none';

export type TailStyle =
  | 'cat'
  | 'fluffy'
  | 'wisp'
  | 'curl'
  | 'pom'
  | 'stub'
  | 'none'
  | 'duck';

export type SnoutStyle = 'none' | 'canine' | 'capybara' | 'duckBeak';

export interface SpeciesRig {
  id: RigId;
  species: SpeciesId;
  limbMode: LimbMode;
  earStyle: EarStyle;
  tailStyle: TailStyle;
  snoutStyle: SnoutStyle;

  // Skeleton retargeting
  spineLengthScale: number;
  bodyHeightOffset: number;
  pelvisOffset: readonly [number, number, number];
  chestOffset: readonly [number, number, number];
  headOffset: readonly [number, number, number];
  headPull: number;
  headScale: number;
  hipWidthScale: number;
  frontHipOffset: readonly [number, number, number];
  backHipOffset: readonly [number, number, number];
  frontLegScale: number;
  backLegScale: number;
  frontFootOffset: readonly [number, number, number];
  backFootOffset: readonly [number, number, number];
  frontLegThickness: number;
  backLegThickness: number;
  frontFootDims: readonly [number, number, number, number];
  backFootDims: readonly [number, number, number, number];

  // Body volume (SDF)
  spineRadii: readonly [number, number, number, number, number, number];
  bellyOffsetY: number;
  bellyDims: readonly [number, number, number];
  neckRadii: readonly [number, number, number];
  rumpLobes?: {
    sideX: number;
    upY: number;
    backZ: number;
    dims: readonly [number, number, number];
  };

  // Skull & face decals
  skullScale: readonly [number, number, number];
  cheek: {
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
  };
  eyeAz: number;
  eyeEl: number;
  eyeRadiusScale: number;
  eyeStrokeScale: number;
  crownAnchor: readonly [number, number, number];
  faceCollarScale: number;

  // Ears
  earLenScale: number;
  earOutwardShift: number;
  earRSide?: readonly [number, number, number, number, number];
  earRUp?: readonly [number, number, number, number, number];
  earRFront?: readonly [number, number, number, number, number];

  // Tail
  tailLengthScale: number;
  tailThicknessScale: number;
  tailBaseOffset: readonly [number, number, number];
  tailLowHorizontal?: boolean;

  // Hover & gait modulation
  hoverBase?: number;
  hoverAmp?: number;
  waddleRoll?: number;
  buttWiggle?: number;
  strideScale?: number;
  zenDamp?: number;
  disableBlep?: boolean;
}

export interface SolvedSkeleton {
  root: Vec3;
  pelvis: Vec3;
  spine: Vec3;
  chest: Vec3;
  neck: Vec3;
  head: Vec3;
  earL: SolvedEar;
  earR: SolvedEar;
  legFL: SolvedLeg;
  legFR: SolvedLeg;
  legBL: SolvedLeg;
  legBR: SolvedLeg;
  tail: Vec3[];
  headAxes: HeadAxes;
  internal: {
    transform: RootTransform;
    spineMid: Vec3;
    neckControl: Vec3;
    backNormal: Vec3;
    upright: number;
    spineLength: number;
    tailRadius: (index: number) => number;
    headPoint: (x: number, y: number, z: number) => Vec3;
    chestSphereIndex: number;
    rig: SpeciesRig;
    hoverLift: number;
    wingFlapL: number;
    wingFlapR: number;
  };
}

export type SpeciesId =
  | 'cat'
  | 'capybara'
  | 'shiba'
  | 'corgi'
  | 'panda'
  | 'bunny'
  | 'duck'
  | 'redPanda';

export type SoundKind =
  | 'meow'
  | 'ghost'
  | 'bark'
  | 'quack'
  | 'squeak'
  | 'grunt'
  | 'boing';

export type CoatId =
  | 'black'
  | 'orange'
  | 'tuxedo'
  | 'calico'
  | 'siamese'
  | 'white'
  | 'greyTabby'
  | 'british'
  | 'ghost'
  | 'capybara'
  | 'shiba'
  | 'corgi'
  | 'panda'
  | 'bunny'
  | 'duck'
  | 'redPanda';

export type CoatPattern =
  | 'solid'
  | 'tabby'
  | 'tuxedo'
  | 'calico'
  | 'siamese'
  | 'ghost'
  | 'capybara'
  | 'shiba'
  | 'corgi'
  | 'panda'
  | 'bunny'
  | 'duck'
  | 'redPanda';

export type AccessoryId =
  | 'none'
  | 'tangerine'
  | 'frogHat'
  | 'ribbon'
  | 'bread'
  | 'crown'
  | 'sprout';

export interface AccessoryStyle {
  id: AccessoryId;
  label: string;
  description: string;
}

export interface CoatStyle {
  id: CoatId;
  label: string;
  species: SpeciesId;
  rigId?: RigId;
  category: 'cat' | 'friend';
  tagline: string;
  cryWord: string;
  soundKind: SoundKind;
  swatch: string;
  accent: string;
  fur: string;
  rim: string;
  eye: string;
  eyeSecondary?: string;
  lid: string;
  pupil: string | null;
  spinnerColors: [[number, number, number], [number, number, number]];
  pattern: CoatPattern;
  stripeColor?: string;
  patchColor?: string;
  secondaryPatchColor?: string;
  bibColor?: string;
  pointColor?: string;
  beakColor?: string;
  innerEarColor?: string;
  opacity?: number;
  floatAmp?: number;
  relaxedEyes?: boolean;
  defaultAccessory?: AccessoryId;
  mouth: string;
  tongue: string;
}

export interface RenderOptions {
  x?: number;
  y?: number;
  scale?: number;
  coat?: CoatId;
  accessory?: AccessoryId;
  shadow?: boolean;
  outline?: boolean;
  rim?: boolean;
  fx?: boolean;
  debugBones?: boolean;
  viewBounds?: [number, number, number, number];
}

export type ClipName =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sit'
  | 'loading'
  | 'lieDown'
  | 'sleep'
  | 'wake'
  | 'pawLeft'
  | 'pawRight'
  | 'pawBoth'
  | 'spinFall'
  | 'purr360'
  | 'stretch'
  | 'meow'
  | 'roll';

export interface ClipDefinition {
  id: ClipName;
  label: string;
  duration: number;
  loop: boolean;
  frames: number;
  pose: (t: number, heading?: number) => CatPoseData;
  next?: ClipName;
  strideLength?: number;
  hitAt?: number;
  reach?: { x: number; z: number };
}

export type PawSide = 'left' | 'right' | 'both';

export interface ControllerOptions {
  x?: number;
  y?: number;
  scale?: number;
  reducedMotion?: boolean;
  heading?: number;
}

export interface GrabOptions {
  height?: number;
  dy?: number;
  until?: number;
}

export interface ControllerSnapshot {
  pose: CatPoseData;
  x: number;
  y: number;
  scale: number;
  state: ClipName;
  heading: number;
  speed: number;
  hotspot: Vec2;
  grip: { x: number; y: number; gripAmount: number; active: boolean } | null;
  distanceFromTarget: number;
}

export interface ControllerEventMap {
  state: { state: ClipName; prev: ClipName };
  hit: { side: PawSide; x: number; y: number };
  meow: { loud: number };
  step: { leg: LegName; speed: number };
}

export interface CatControllerInstance {
  pointerMove: (x: number, y: number, timestampMs?: number) => void;
  pointerLeave: () => void;
  press: (side: PawSide, x?: number, y?: number, timestampMs?: number) => void;
  scroll: (deltaX: number, deltaY: number, timestampMs?: number) => void;
  meow: (loudness?: number) => void;
  grab: (options?: GrabOptions) => boolean;
  drop: () => void;
  trigger: (clip: ClipName) => void;
  update: (dtSeconds: number, timestampMs?: number) => ControllerSnapshot;
  setLoading: (loading: boolean) => void;
  setBounds: (width: number, height: number) => void;
  setScale: (scale: number) => void;
  setReducedMotion: (reduced: boolean) => void;
  on: <K extends keyof ControllerEventMap>(
    event: K,
    listener: (payload: ControllerEventMap[K]) => void
  ) => () => void;
  attach: (target?: Window, options?: { touchLift?: number }) => () => void;
  readonly state: ClipName;
  readonly heading: number;
}

export interface CatAudioEngine {
  unlock: () => void;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  playMeow: (loudness?: number, soundKind?: SoundKind) => void;
  playCry: (soundKind: SoundKind, loudness?: number) => void;
  playSwat: (both?: boolean) => void;
  playPurr: (durationSec?: number) => void;
  stopPurr: () => void;
  playDizzy: () => void;
  playStep: (intensity?: number) => void;
  playRoll: (speed?: number) => void;
  playWake: () => void;
  dispose: () => void;
}
