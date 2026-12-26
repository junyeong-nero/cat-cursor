import { describe, expect, it } from 'vitest';
import {
  CLIPS,
  CLIP_NAMES,
  applyMeowOverlay,
  computeStretchPose,
  createRestPose,
  getClipPose,
  len3,
  meowEnvelope,
  solveSkeleton,
  sub3,
  wrapAngle,
} from '../src/index.js';
import type { CatPoseData, ClipName } from '../src/index.js';

const EXPECTED_CLIPS: readonly ClipName[] = [
  'idle',
  'walk',
  'run',
  'sit',
  'loading',
  'lieDown',
  'sleep',
  'wake',
  'pawLeft',
  'pawRight',
  'pawBoth',
  'spinFall',
  'purr360',
  'stretch',
  'meow',
  'roll',
];

const LOOP_CLIPS: readonly ClipName[] = [
  'idle',
  'walk',
  'run',
  'sit',
  'loading',
  'sleep',
  'stretch',
  'roll',
];

function assertPoseFinite(pose: CatPoseData, label: string): void {
  for (const [sectionName, section] of Object.entries(pose)) {
    for (const [field, value] of Object.entries(section as Record<string, number>)) {
      expect(
        Number.isFinite(value),
        `${label}.${sectionName}.${field} should be finite (got ${value})`
      ).toBe(true);
    }
  }
}

describe('animation clips registry & invariants', () => {
  it('registers all 16 clips with valid positive durations and frame counts', () => {
    expect(CLIP_NAMES).toHaveLength(16);
    expect(Object.keys(CLIPS)).toHaveLength(16);

    for (const name of EXPECTED_CLIPS) {
      expect(CLIP_NAMES).toContain(name);
      const def = CLIPS[name];
      expect(def).toBeDefined();
      expect(def.id).toBe(name);
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.duration).toBeGreaterThan(0);
      expect(Number.isFinite(def.duration)).toBe(true);
      expect(def.frames).toBeGreaterThan(0);
      expect(Number.isInteger(def.frames)).toBe(true);
      expect(typeof def.pose).toBe('function');
      if (def.next !== undefined) {
        expect(CLIPS[def.next]).toBeDefined();
      }
    }
  });

  it('produces 100% finite poses across 25 samples in t = 0..1 and multiple headings', () => {
    const headings = [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI * 0.75];
    const sampleCount = 25;

    for (const clipName of EXPECTED_CLIPS) {
      for (const heading of headings) {
        for (let i = 0; i < sampleCount; i++) {
          const t = i / (sampleCount - 1);
          const pose = getClipPose(clipName, t, heading);
          assertPoseFinite(pose, `${clipName}@t=${t.toFixed(3)},h=${heading.toFixed(2)}`);

          // Also verify solved 3D skeleton has finite coordinates
          const skel = solveSkeleton(pose);
          expect(Number.isFinite(skel.head.x)).toBe(true);
          expect(Number.isFinite(skel.head.y)).toBe(true);
          expect(Number.isFinite(skel.head.z)).toBe(true);
          expect(skel.tail).toHaveLength(13);
        }
      }
    }
  });

  describe('loop clip continuity from t = 0 to t = 1', () => {
    for (const clipName of LOOP_CLIPS) {
      it(`wraps "${clipName}" smoothly across the loop seam`, () => {
        const def = CLIPS[clipName];
        expect(def.loop).toBe(true);

        // Exact wrap via getClipPose(clip, 0) vs getClipPose(clip, 1)
        const atZero = getClipPose(clipName, 0);
        const atOne = getClipPose(clipName, 1);
        expect(atOne).toEqual(atZero);

        // Continuity immediately approaching the seam (t = 0.9999 -> t = 0)
        const nearEnd = def.pose(0.9999);
        const atStart = def.pose(0);

        // Check angular fields modulo 2π
        expect(Math.abs(wrapAngle(nearEnd.root.yaw - atStart.root.yaw))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.root.pitch - atStart.root.pitch))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.root.roll - atStart.root.roll))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.head.yaw - atStart.head.yaw))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.head.pitch - atStart.head.pitch))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.head.roll - atStart.head.roll))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.tail.phase - atStart.tail.phase))).toBeLessThan(0.02);
        expect(Math.abs(wrapAngle(nearEnd.spinner.phase - atStart.spinner.phase))).toBeLessThan(0.02);

        // Check positional & expression fields match smoothly
        expect(Math.abs(nearEnd.root.x - atStart.root.x)).toBeLessThan(0.05);
        expect(Math.abs(nearEnd.root.y - atStart.root.y)).toBeLessThan(0.05);
        expect(Math.abs(nearEnd.root.z - atStart.root.z)).toBeLessThan(0.05);
        expect(Math.abs(nearEnd.root.squash - atStart.root.squash)).toBeLessThan(0.02);
        expect(Math.abs(nearEnd.pelvis.y - atStart.pelvis.y)).toBeLessThan(0.05);
        expect(Math.abs(nearEnd.chest.y - atStart.chest.y)).toBeLessThan(0.05);
        expect(Math.abs(nearEnd.head.y - atStart.head.y)).toBeLessThan(0.05);
        expect(Math.abs(nearEnd.eyes.open - atStart.eyes.open)).toBeLessThan(0.02);
        expect(Math.abs(nearEnd.spinner.alpha - atStart.spinner.alpha)).toBeLessThan(0.02);
        expect(Math.abs(nearEnd.fx.zzz - atStart.fx.zzz)).toBeLessThan(0.02);

        // Verify 3D solved skeleton wraps seamlessly with no positional pop
        const skelStart = solveSkeleton(atStart);
        const skelEnd = solveSkeleton(nearEnd);
        expect(len3(sub3(skelEnd.pelvis, skelStart.pelvis))).toBeLessThan(0.15);
        expect(len3(sub3(skelEnd.chest, skelStart.chest))).toBeLessThan(0.15);
        expect(len3(sub3(skelEnd.head, skelStart.head))).toBeLessThan(0.2);
        expect(len3(sub3(skelEnd.legFL.paw, skelStart.legFL.paw))).toBeLessThan(0.2);
        expect(len3(sub3(skelEnd.legFR.paw, skelStart.legFR.paw))).toBeLessThan(0.2);
        expect(len3(sub3(skelEnd.legBL.paw, skelStart.legBL.paw))).toBeLessThan(0.2);
        expect(len3(sub3(skelEnd.legBR.paw, skelStart.legBR.paw))).toBeLessThan(0.2);
      });
    }
  });

  describe('key visual signals', () => {
    it('sleep has fx.zzz > 0.5 and eyes.open === 0 throughout the loop', () => {
      for (let i = 0; i < 16; i++) {
        const t = i / 16;
        const pose = getClipPose('sleep', t);
        expect(pose.fx.zzz).toBeGreaterThan(0.5);
        expect(pose.eyes.open).toBe(0);
      }
    });

    it('loading has spinner.alpha === 1 across the entire cycle', () => {
      for (let i = 0; i < 16; i++) {
        const t = i / 16;
        const pose = getClipPose('loading', t);
        expect(pose.spinner.alpha).toBe(1);
      }
    });

    it('purr360 emits hearts and happy arched eyes during the pirouette', () => {
      const mid = getClipPose('purr360', 0.5);
      expect(mid.fx.hearts).toBeGreaterThan(0);
      expect(mid.fx.purr).toBeGreaterThan(0);
      expect(mid.eyes.happy).toBeGreaterThan(0);
    });

    it('spinFall emits orbiting stars and dizzy spiral eyes during stagger/topple', () => {
      const toppled = getClipPose('spinFall', 0.65);
      expect(toppled.fx.stars).toBeGreaterThan(0);
      expect(toppled.eyes.dizzy).toBeGreaterThan(0);

      // Recovers cleanly by the end of the clip
      const end = getClipPose('spinFall', 1);
      expect(end.fx.stars).toBe(0);
      expect(end.eyes.dizzy).toBe(0);
    });

    it('meow opens mouth and drives meow FX across sustain window', () => {
      const mid = getClipPose('meow', 0.4);
      expect(mid.mouth.open).toBeGreaterThan(0);
      expect(mid.fx.meow).toBeGreaterThan(0);

      expect(meowEnvelope(0)).toBe(0);
      expect(meowEnvelope(0.4)).toBeGreaterThan(0.8);
      expect(meowEnvelope(1)).toBe(0);

      // Composable overlay does not mutate input pose
      const rest = createRestPose();
      const overlaid = applyMeowOverlay(rest, 0.4, 0.9);
      expect(rest.mouth.open).toBe(0);
      expect(rest.fx.meow).toBe(0);
      expect(overlaid.mouth.open).toBeGreaterThan(0);
      expect(overlaid.fx.meow).toBeGreaterThan(0);
    });

    it('pawLeft, pawRight, and pawBoth fire impact FX at/after hitAt and decay back to 0', () => {
      const pawCases: Array<{
        clip: 'pawLeft' | 'pawRight' | 'pawBoth';
        expectL: boolean;
        expectR: boolean;
      }> = [
        { clip: 'pawLeft', expectL: true, expectR: false },
        { clip: 'pawRight', expectL: false, expectR: true },
        { clip: 'pawBoth', expectL: true, expectR: true },
      ];

      for (const { clip, expectL, expectR } of pawCases) {
        const hitAt = CLIPS[clip].hitAt!;
        expect(hitAt).toBeGreaterThan(0);
        expect(hitAt).toBeLessThan(1);

        const before = getClipPose(clip, 0.1);
        expect(before.fx.impactL).toBe(0);
        expect(before.fx.impactR).toBe(0);

        const atHit = getClipPose(clip, hitAt);
        const afterHit = getClipPose(clip, hitAt + 0.08);
        const atEnd = getClipPose(clip, 1);

        if (expectL) {
          expect(atHit.fx.impactL).toBeGreaterThan(0.8);
          expect(afterHit.fx.impactL).toBeGreaterThan(0);
        } else {
          expect(atHit.fx.impactL).toBe(0);
          expect(afterHit.fx.impactL).toBe(0);
        }

        if (expectR) {
          expect(atHit.fx.impactR).toBeGreaterThan(0.8);
          expect(afterHit.fx.impactR).toBeGreaterThan(0);
        } else {
          expect(atHit.fx.impactR).toBe(0);
          expect(afterHit.fx.impactR).toBe(0);
        }

        expect(atEnd.fx.impactL).toBe(0);
        expect(atEnd.fx.impactR).toBe(0);
      }
    });

    it('assigns pawLeft reach to -X and pawRight reach to +X matching legFL/legFR', () => {
      const rest = createRestPose();
      expect(rest.legFL.x).toBeLessThan(0);
      expect(rest.legFR.x).toBeGreaterThan(0);
      expect(CLIPS.pawLeft.reach).toEqual({ x: -5, z: 40 });
      expect(CLIPS.pawRight.reach).toEqual({ x: 5, z: 40 });
      expect(CLIPS.pawBoth.reach).toEqual({ x: 0, z: 40 });
    });

    it('computeStretchPose elongates front paws higher as liftHeight increases', () => {
      const low = computeStretchPose(0.25, 0.4);
      const high = computeStretchPose(0.25, 1.4);
      expect(high.legFL.y).toBeGreaterThan(low.legFL.y);
      expect(high.legFR.y).toBeGreaterThan(low.legFR.y);
      expect(high.chest.y).toBeGreaterThan(low.chest.y);
    });
  });
});
