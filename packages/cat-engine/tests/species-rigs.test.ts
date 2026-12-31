import { describe, expect, it } from 'vitest';
import {
  ACCESSORY_LIST,
  CLIP_NAMES,
  COATS,
  COAT_LIST,
  DEFAULT_CAT_RIG,
  SPECIES_RIGS,
  createRestPose,
  drawCat,
  getClipPose,
  getCoatRig,
  getSpeciesRig,
  len3,
  solveSkeleton,
  sub3,
} from '../src/index.js';
import type { RigId, SolvedSkeleton, Vec3 } from '../src/index.js';
import {
  PART_BEAK,
  PART_LEG_BL,
  PART_LEG_BR,
  PART_LEG_FL,
  PART_LEG_FR,
  PART_SKIRT,
  PART_TAIL,
  PART_WING,
  buildCatSdf,
  getSpeciesTailChain,
} from '../src/sdf.js';

function assertFiniteVec3(v: Vec3, label: string): void {
  expect(Number.isFinite(v.x), `${label}.x should be finite`).toBe(true);
  expect(Number.isFinite(v.y), `${label}.y should be finite`).toBe(true);
  expect(Number.isFinite(v.z), `${label}.z should be finite`).toBe(true);
}

function assertSkeletonFinite(skel: SolvedSkeleton, label: string): void {
  assertFiniteVec3(skel.root, `${label}.root`);
  assertFiniteVec3(skel.pelvis, `${label}.pelvis`);
  assertFiniteVec3(skel.spine, `${label}.spine`);
  assertFiniteVec3(skel.chest, `${label}.chest`);
  assertFiniteVec3(skel.neck, `${label}.neck`);
  assertFiniteVec3(skel.head, `${label}.head`);
  assertFiniteVec3(skel.earL.base, `${label}.earL.base`);
  assertFiniteVec3(skel.earL.tip, `${label}.earL.tip`);
  assertFiniteVec3(skel.earR.base, `${label}.earR.base`);
  assertFiniteVec3(skel.earR.tip, `${label}.earR.tip`);
  assertFiniteVec3(skel.headAxes.x, `${label}.headAxes.x`);
  assertFiniteVec3(skel.headAxes.y, `${label}.headAxes.y`);
  assertFiniteVec3(skel.headAxes.z, `${label}.headAxes.z`);

  for (const legName of ['legFL', 'legFR', 'legBL', 'legBR'] as const) {
    const leg = skel[legName];
    assertFiniteVec3(leg.hip, `${label}.${legName}.hip`);
    assertFiniteVec3(leg.knee, `${label}.${legName}.knee`);
    assertFiniteVec3(leg.paw, `${label}.${legName}.paw`);
    assertFiniteVec3(leg.foot, `${label}.${legName}.foot`);
    assertFiniteVec3(leg.toe, `${label}.${legName}.toe`);
    assertFiniteVec3(leg.dir, `${label}.${legName}.dir`);
    assertFiniteVec3(leg.floor, `${label}.${legName}.floor`);
  }

  for (let i = 0; i < skel.tail.length; i++) {
    assertFiniteVec3(skel.tail[i], `${label}.tail[${i}]`);
  }

  expect(Number.isFinite(skel.internal.hoverLift)).toBe(true);
  expect(Number.isFinite(skel.internal.wingFlapL)).toBe(true);
  expect(Number.isFinite(skel.internal.wingFlapR)).toBe(true);
}

function createCanvasStub(): CanvasRenderingContext2D {
  const gradientStub = { addColorStop() {} };
  return {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    transform() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    fillRect() {},
    fill() {},
    stroke() {},
    clip() {},
    fillText() {},
    strokeText() {},
    createRadialGradient() {
      return gradientStub;
    },
    createLinearGradient() {
      return gradientStub;
    },
  } as unknown as CanvasRenderingContext2D;
}

describe('SpeciesRig architecture & 16-companion overhaul', () => {
  it('resolves all 10 rig presets and maps all 16 coats cleanly while preserving species contracts', () => {
    const expectedRigs: RigId[] = [
      'cat',
      'british',
      'ghost',
      'corgi',
      'bunny',
      'duck',
      'capybara',
      'shiba',
      'panda',
      'redPanda',
    ];
    expect(Object.keys(SPECIES_RIGS).sort()).toEqual([...expectedRigs].sort());
    expect(getSpeciesRig()).toBe(DEFAULT_CAT_RIG);
    expect(getSpeciesRig('cat', true)).toBe(SPECIES_RIGS.british);

    // Preserve backwards-compatible species field on british & ghost while assigning dedicated rigs
    expect(COATS.british.species).toBe('cat');
    expect(COATS.ghost.species).toBe('cat');
    expect(getCoatRig(COATS.british)).toBe(SPECIES_RIGS.british);
    expect(getCoatRig(COATS.ghost)).toBe(SPECIES_RIGS.ghost);

    for (const coat of COAT_LIST) {
      const rig = getCoatRig(coat);
      expect(rig).toBeDefined();
      expect(SPECIES_RIGS[rig.id]).toBe(rig);
      expect(rig.species).toBe(coat.species);
    }
  });

  it('produces 100% finite skeletons and non-empty SDF contours across all 10 rigs x all 16 clips x multiple headings', () => {
    const headings = [0, Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75, -Math.PI * 0.6];
    const sampleTs = [0.0, 0.35, 0.7];

    for (const rig of Object.values(SPECIES_RIGS)) {
      for (const clip of CLIP_NAMES) {
        for (const heading of headings) {
          for (const t of sampleTs) {
            const pose = getClipPose(clip, t, heading);
            const skel = solveSkeleton(pose, rig);
            assertSkeletonFinite(skel, `${rig.id}/${clip}@${t}/${heading.toFixed(2)}`);
            expect(skel.internal.rig).toBe(rig);
          }
        }
      }

      // Verify SDF generation at Front, Side, and Back 3/4 angles
      for (const heading of [0, Math.PI * 0.5, Math.PI * 0.78]) {
        const pose = getClipPose('idle', 0.25, heading);
        const skel = solveSkeleton(pose, rig);
        const scene = buildCatSdf(skel, { hiRes: false, includeOutline: true, rig });
        expect(scene.silhouetteLoops.length).toBeGreaterThan(0);
        expect(scene.outlineLoops.length).toBeGreaterThan(0);
        expect(Number.isFinite(scene.bounds.minX)).toBe(true);
        expect(Number.isFinite(scene.bounds.maxX)).toBe(true);
        expect(Number.isFinite(scene.bounds.minY)).toBe(true);
        expect(Number.isFinite(scene.bounds.maxY)).toBe(true);
      }
    }
  });

  it('duck SDF is a true 2-legged biped with zero front walking legs and distinct PART_BEAK and PART_WING', () => {
    const pose = getClipPose('run', 0.25, Math.PI * 0.45);
    const duckRig = getCoatRig('duck');
    const skel = solveSkeleton(pose, duckRig);
    const scene = buildCatSdf(skel, { hiRes: true, includeOutline: true, rig: duckRig });

    const masks = scene.ellipsoids.map((e) => e.partMask);
    expect(masks.some((m) => (m & PART_LEG_FL) !== 0)).toBe(false);
    expect(masks.some((m) => (m & PART_LEG_FR) !== 0)).toBe(false);
    expect(masks.some((m) => (m & PART_LEG_BL) !== 0)).toBe(true);
    expect(masks.some((m) => (m & PART_LEG_BR) !== 0)).toBe(true);
    expect(masks.some((m) => (m & PART_BEAK) !== 0)).toBe(true);
    expect(masks.some((m) => (m & PART_WING) !== 0)).toBe(true);
  });

  it('ghost floats with positive oscillating hoverLift in idle/walk/run/sit and has zero hind walking legs', () => {
    const ghostRig = getCoatRig('ghost');

    for (const clip of ['idle', 'walk', 'run', 'sit'] as const) {
      const lifts: number[] = [];
      for (let i = 0; i < 8; i++) {
        const pose = getClipPose(clip, i / 8, 0.4);
        const skel = solveSkeleton(pose, ghostRig);
        expect(skel.internal.hoverLift).toBeGreaterThan(0);
        lifts.push(skel.internal.hoverLift);
      }
      // Verify genuine bobbing animation across the clip cycle
      const spread = Math.max(...lifts) - Math.min(...lifts);
      expect(spread).toBeGreaterThan(1.0);
    }

    const restSkel = solveSkeleton(createRestPose(), ghostRig);
    const scene = buildCatSdf(restSkel, { hiRes: true, rig: ghostRig });
    const masks = scene.ellipsoids.map((e) => e.partMask);
    expect(masks.some((m) => (m & PART_LEG_BL) !== 0)).toBe(false);
    expect(masks.some((m) => (m & PART_LEG_BR) !== 0)).toBe(false);
    expect(masks.some((m) => (m & PART_SKIRT) !== 0)).toBe(true);
  });

  it('corgi has significantly longer spine & shorter stubby legs than cat and zero tail chain points', () => {
    const pose = createRestPose();
    const catSkel = solveSkeleton(pose, DEFAULT_CAT_RIG);
    const corgiRig = getCoatRig('corgi');
    const corgiSkel = solveSkeleton(pose, corgiRig);

    const catSpine = len3(sub3(catSkel.chest, catSkel.pelvis));
    const corgiSpine = len3(sub3(corgiSkel.chest, corgiSkel.pelvis));
    expect(corgiSpine).toBeGreaterThan(catSpine * 1.2);

    const catFrontLeg =
      len3(sub3(catSkel.legFL.knee, catSkel.legFL.hip)) +
      len3(sub3(catSkel.legFL.paw, catSkel.legFL.knee));
    const corgiFrontLeg =
      len3(sub3(corgiSkel.legFL.knee, corgiSkel.legFL.hip)) +
      len3(sub3(corgiSkel.legFL.paw, corgiSkel.legFL.knee));
    expect(corgiFrontLeg).toBeLessThan(catFrontLeg * 0.72);

    const corgiTail = getSpeciesTailChain(corgiSkel, corgiRig, true);
    expect(corgiTail.points).toHaveLength(0);
  });

  it('bunny has significantly shorter front legs than hind legs and a prominent external pom-pom tail', () => {
    const pose = createRestPose();
    const bunnyRig = getCoatRig('bunny');
    const bunnySkel = solveSkeleton(pose, bunnyRig);

    const frontLen =
      len3(sub3(bunnySkel.legFL.knee, bunnySkel.legFL.hip)) +
      len3(sub3(bunnySkel.legFL.paw, bunnySkel.legFL.knee));
    const backLen =
      len3(sub3(bunnySkel.legBL.knee, bunnySkel.legBL.hip)) +
      len3(sub3(bunnySkel.legBL.paw, bunnySkel.legBL.knee));
    expect(frontLen).toBeLessThan(backLen * 0.65);

    const tailChain = getSpeciesTailChain(bunnySkel, bunnyRig, true);
    expect(tailChain.points.length).toBeGreaterThanOrEqual(2);
    const pomTip = tailChain.points[tailChain.points.length - 1];
    const pomDistFromPelvis = len3(sub3(pomTip, bunnySkel.pelvis));
    expect(pomDistFromPelvis).toBeGreaterThan(17);

    const scene = buildCatSdf(bunnySkel, { hiRes: true, rig: bunnyRig });
    expect(scene.ellipsoids.some((e) => e.partMask === PART_TAIL)).toBe(true);
  });

  it('capybara has zero tail chain points and shorter sturdy legs than cat', () => {
    const pose = createRestPose();
    const catSkel = solveSkeleton(pose, DEFAULT_CAT_RIG);
    const capyRig = getCoatRig('capybara');
    const capySkel = solveSkeleton(pose, capyRig);

    const capyTail = getSpeciesTailChain(capySkel, capyRig, true);
    expect(capyTail.points).toHaveLength(0);

    const catLegLen =
      len3(sub3(catSkel.legFL.knee, catSkel.legFL.hip)) +
      len3(sub3(catSkel.legFL.paw, catSkel.legFL.knee));
    const capyLegLen =
      len3(sub3(capySkel.legFL.knee, capySkel.legFL.hip)) +
      len3(sub3(capySkel.legFL.paw, capySkel.legFL.knee));
    expect(capyLegLen).toBeLessThan(catLegLen * 0.8);
  });

  it('sweeps front-facing cat tails laterally (anti-trident) and keeps redPanda tail low & horizontal', () => {
    const frontPose = getClipPose('idle', 0.0, 0);

    // Cat facing camera straight-on: tail sweeps off to the side (|x| clearly nonzero)
    const catSkel = solveSkeleton(frontPose, DEFAULT_CAT_RIG);
    const maxCatTailX = Math.max(...catSkel.tail.map((p) => Math.abs(p.x)));
    expect(maxCatTailX).toBeGreaterThan(14);

    // Red Panda: massive tail sweeps low and horizontally, NEVER towering above skull crown!
    const rpRig = getCoatRig('redPanda');
    const rpSkel = solveSkeleton(frontPose, rpRig);
    const maxRpTailY = Math.max(...rpSkel.tail.map((p) => p.y));
    expect(maxRpTailY).toBeLessThan(rpSkel.head.y + 4);
  });

  it('preserves full backwards compatibility of solveSkeleton(pose) and buildCatSdf(skel)', () => {
    const pose = createRestPose();
    const defaultSkel = solveSkeleton(pose);
    expect(defaultSkel.internal.rig).toBe(DEFAULT_CAT_RIG);

    const speciesSkel = solveSkeleton(pose, 'corgi');
    expect(speciesSkel.internal.rig).toBe(SPECIES_RIGS.corgi);

    const defaultSdf = buildCatSdf(defaultSkel);
    expect(defaultSdf.silhouetteLoops.length).toBeGreaterThan(0);

    // Legacy species option on buildCatSdf still resolves the matching rig
    const duckLegacySdf = buildCatSdf(defaultSkel, { species: 'duck' });
    expect(duckLegacySdf.ellipsoids.some((e) => e.partMask === PART_BEAK)).toBe(true);
    expect(duckLegacySdf.ellipsoids.some((e) => e.partMask === PART_LEG_FL)).toBe(false);

    // Legacy extraCheeks option still works cleanly
    const britishLegacySdf = buildCatSdf(defaultSkel, { species: 'cat', extraCheeks: true });
    expect(britishLegacySdf.silhouetteLoops.length).toBeGreaterThan(0);
  });

  it('renders all 16 companions across Front, 3/4, Side, and Back headings with all 7 accessories cleanly', () => {
    const ctx = createCanvasStub();
    const headings = [0, Math.PI * 0.28, Math.PI * 0.5, Math.PI * 0.8];

    for (const coat of COAT_LIST) {
      for (const heading of headings) {
        const pose = getClipPose('run', 0.3, heading);
        const skel = drawCat(ctx, pose, {
          x: 120,
          y: 120,
          scale: 1,
          coat: coat.id,
          viewBounds: [0, 0, 240, 240],
        });
        expect(skel).not.toBeNull();
        assertSkeletonFinite(skel!, `${coat.id}@${heading.toFixed(2)}`);
      }
    }

    for (const acc of ACCESSORY_LIST) {
      for (const coatId of ['black', 'british', 'ghost', 'corgi', 'bunny', 'duck', 'capybara', 'panda', 'redPanda'] as const) {
        const pose = getClipPose('idle', 0.25, 0.3);
        const skel = drawCat(ctx, pose, {
          x: 120,
          y: 120,
          scale: 1,
          coat: coatId,
          accessory: acc.id,
        });
        expect(skel).not.toBeNull();
      }
    }
  });
});
