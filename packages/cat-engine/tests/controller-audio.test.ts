import { describe, expect, it } from 'vitest';
import {
  CLIPS,
  CONTROLLER_TUNING,
  MEOW_TIMING,
  ShakeDetector,
  createCatAudio,
  createCatController,
  projectPoint,
  solveSkeleton,
} from '../src/index.js';
import type {
  CatPoseData,
  ClipName,
  ControllerSnapshot,
  PawSide,
} from '../src/index.js';

function assertSnapshotFinite(snap: ControllerSnapshot): void {
  expect(Number.isFinite(snap.x)).toBe(true);
  expect(Number.isFinite(snap.y)).toBe(true);
  expect(Number.isFinite(snap.scale)).toBe(true);
  expect(Number.isFinite(snap.heading)).toBe(true);
  expect(Number.isFinite(snap.speed)).toBe(true);
  expect(Number.isFinite(snap.distanceFromTarget)).toBe(true);
  expect(Number.isFinite(snap.hotspot.x)).toBe(true);
  expect(Number.isFinite(snap.hotspot.y)).toBe(true);

  const pose: CatPoseData = snap.pose;
  for (const section of Object.values(pose)) {
    for (const val of Object.values(section as Record<string, number>)) {
      expect(Number.isFinite(val)).toBe(true);
    }
  }
}

function stepFrames(
  ctrl: ReturnType<typeof createCatController>,
  totalSeconds: number,
  dt = 1 / 60,
  startMs = 1000
): { snapshot: ControllerSnapshot; endMs: number } {
  const steps = Math.max(1, Math.ceil(totalSeconds / dt));
  let now = startMs;
  let snapshot = ctrl.update(0, now);
  for (let i = 0; i < steps; i++) {
    now += dt * 1000;
    snapshot = ctrl.update(dt, now);
  }
  return { snapshot, endMs: now };
}

describe('createCatController', () => {
  it('transitions to walk on steady pointer movement and to run on fast pointer movement', () => {
    const ctrl = createCatController({ x: 0, y: 0, scale: 1 });
    const states: ClipName[] = [];
    const steps: Array<{ leg: string; speed: number }> = [];

    ctrl.on('state', ({ state }) => states.push(state));
    ctrl.on('step', (payload) => steps.push(payload));

    // Start pointer at standoff distance, then move steadily (~65 px/s) -> enters 'walk' without jumping to 'run'
    let ts = 1000;
    let px: number = CONTROLLER_TUNING.standoffDistance;
    ctrl.pointerMove(px, 0, ts);
    const dt = 1 / 60;
    for (let i = 0; i < 90; i++) {
      ts += dt * 1000;
      px += 65 * dt;
      ctrl.pointerMove(px, 0, ts);
      const snap = ctrl.update(dt, ts);
      assertSnapshotFinite(snap);
    }

    expect(states).toContain('walk');
    expect(ctrl.state).toBe('walk');
    expect(states).not.toContain('run');
    expect(steps.length).toBeGreaterThan(0);

    // Fast movement / distant target -> should accelerate past runEnterSpeed into 'run'
    px += 600;
    ctrl.pointerMove(px, 0, ts + 16);
    let sawRun = false;
    for (let i = 0; i < 45; i++) {
      ts += dt * 1000;
      px += 360 * dt;
      ctrl.pointerMove(px, 0, ts);
      const snap = ctrl.update(dt, ts);
      assertSnapshotFinite(snap);
      if (snap.state === 'run') sawRun = true;
    }

    expect(sawRun).toBe(true);
    expect(states).toContain('run');

    // Stopping pointer lets the cat arrive and settle back to 'idle'
    const { snapshot: settled } = stepFrames(ctrl, 3.0, dt, ts);
    expect(settled.state).toBe('idle');
    assertSnapshotFinite(settled);
  });

  it('progresses through idle -> sit -> lieDown -> sleep and wakes on movement', () => {
    const ctrl = createCatController({ x: 200, y: 200, scale: 1 });
    // Place pointer at standoff distance so the cat rests without backing away first
    ctrl.pointerMove(200 + CONTROLLER_TUNING.standoffDistance, 200, 1000);
    const transitions: ClipName[] = [];
    ctrl.on('state', ({ state }) => transitions.push(state));

    let ts = 1000;
    expect(ctrl.state).toBe('idle');

    // Past sitDelay (5.5s) -> sit
    let res = stepFrames(ctrl, CONTROLLER_TUNING.sitDelay + 0.5, 0.05, ts);
    ts = res.endMs;
    expect(ctrl.state).toBe('sit');

    // Past lieDownDelay (14.0s more) -> lieDown
    res = stepFrames(ctrl, CONTROLLER_TUNING.lieDownDelay + 0.2, 0.05, ts);
    ts = res.endMs;
    expect(ctrl.state).toBe('lieDown');

    // After lieDown clip finishes -> sleep
    res = stepFrames(ctrl, CLIPS.lieDown.duration + 0.3, 0.05, ts);
    ts = res.endMs;
    expect(ctrl.state).toBe('sleep');
    expect(res.snapshot.pose.fx.zzz).toBeGreaterThan(0.5);
    expect(res.snapshot.pose.eyes.open).toBe(0);

    // Pointer movement wakes the cat (move slightly within standoff so wake settles directly to idle)
    ctrl.pointerMove(200 + CONTROLLER_TUNING.standoffDistance - 12, 200, ts + 50);
    expect(ctrl.state).toBe('wake');

    // Wake clip completes back into 'idle'
    res = stepFrames(ctrl, CLIPS.wake.duration + 0.5, 0.05, ts + 50);
    expect(res.snapshot.state).toBe('idle');

    expect(transitions).toEqual([
      'sit',
      'lieDown',
      'sleep',
      'wake',
      'idle',
    ]);
  });

  it('triggers pawLeft, pawRight, and pawBoth on clicks and emits hit at impact', () => {
    const ctrl = createCatController({ x: 100, y: 100, scale: 1 });
    const hits: Array<{ side: PawSide; x: number; y: number }> = [];
    ctrl.on('hit', (payload) => hits.push(payload));

    const cases: Array<{
      side: PawSide;
      clip: ClipName;
      x: number;
      y: number;
    }> = [
      { side: 'left', clip: 'pawLeft', x: 120, y: 110 },
      { side: 'right', clip: 'pawRight', x: 140, y: 115 },
      { side: 'both', clip: 'pawBoth', x: 130, y: 120 },
    ];

    let ts = 1000;
    for (const c of cases) {
      const hitsBefore = hits.length;
      ctrl.press(c.side, c.x, c.y, ts);
      expect(ctrl.state).toBe(c.clip);

      const def = CLIPS[c.clip];
      const hitTime = def.duration * (def.hitAt ?? 0.4);

      // Before hitAt: no hit event yet
      let res = stepFrames(ctrl, hitTime * 0.5, 1 / 120, ts);
      ts = res.endMs;
      expect(hits).toHaveLength(hitsBefore);

      // Past hitAt: hit event emitted once with target coordinates
      res = stepFrames(ctrl, hitTime * 0.75, 1 / 120, ts);
      ts = res.endMs;
      expect(hits).toHaveLength(hitsBefore + 1);
      expect(hits[hitsBefore]).toEqual({ side: c.side, x: c.x, y: c.y });

      // Finishes cleanly back to idle
      res = stepFrames(ctrl, def.duration, 1 / 60, ts);
      ts = res.endMs;
      expect(ctrl.state).toBe('idle');
    }
  });

  it('uses parabolic pounce leap & run-up without teleporting and lands the paw accurately across near, mid, far, and 0.25x scales', () => {
    const scenarios: Array<{
      scale: number;
      startX: number;
      startY: number;
      clickX: number;
      clickY: number;
      side: PawSide;
      expectLeap: boolean;
      expectRunUp: boolean;
    }> = [
      { scale: 1.0, startX: 200, startY: 200, clickX: 245, clickY: 220, side: 'left', expectLeap: false, expectRunUp: false },
      { scale: 1.0, startX: 200, startY: 200, clickX: 430, clickY: 280, side: 'right', expectLeap: true, expectRunUp: false },
      { scale: 1.0, startX: 650, startY: 420, clickX: 160, clickY: 160, side: 'left', expectLeap: true, expectRunUp: true },
      { scale: 0.25, startX: 100, startY: 100, clickX: 520, clickY: 360, side: 'right', expectLeap: true, expectRunUp: true },
      { scale: 1.5, startX: 300, startY: 300, clickX: 540, clickY: 260, side: 'both', expectLeap: true, expectRunUp: false },
    ];

    for (const sc of scenarios) {
      const ctrl = createCatController({ x: sc.startX, y: sc.startY, scale: sc.scale });
      let hitSnap: ControllerSnapshot | null = null;
      let hitFired = false;
      let peakRootY = 0;
      let sawRun = false;
      let maxFrameStepPx = 0;
      let prevX = sc.startX;
      let prevY = sc.startY;

      ctrl.on('hit', () => {
        hitFired = true;
      });

      let ts = 1000;
      const dt = 1 / 60;
      ctrl.press(sc.side, sc.clickX, sc.clickY, ts);
      for (let i = 0; i < 90; i++) {
        ts += dt * 1000;
        const snap = ctrl.update(dt, ts);
        const stepPx = Math.hypot(snap.x - prevX, snap.y - prevY);
        if (stepPx > maxFrameStepPx) maxFrameStepPx = stepPx;
        prevX = snap.x;
        prevY = snap.y;
        if (snap.pose.root.y > peakRootY) peakRootY = snap.pose.root.y;
        if (snap.state === 'run' || snap.state === 'walk') sawRun = true;
        if (hitFired && !hitSnap) {
          hitSnap = snap;
          break;
        }
      }

      expect(hitSnap).not.toBeNull();
      // Anti-teleport invariant: no single 60Hz frame jumps across the screen
      expect(maxFrameStepPx).toBeLessThan(55);
      if (sc.expectLeap) {
        expect(peakRootY).toBeGreaterThan(14);
      }
      if (sc.expectRunUp) {
        expect(sawRun).toBe(true);
      }

      const skel = solveSkeleton(hitSnap!.pose);
      const pL = projectPoint(skel.legFL.toe);
      const pR = projectPoint(skel.legFR.toe);
      const pawScreenX =
        hitSnap!.x +
        (sc.side === 'left' ? pL.x : sc.side === 'right' ? pR.x : (pL.x + pR.x) * 0.5) *
          hitSnap!.scale;
      const pawScreenY =
        hitSnap!.y +
        (sc.side === 'left' ? pL.y : sc.side === 'right' ? pR.y : (pL.y + pR.y) * 0.5) *
          hitSnap!.scale;

      const errPx = Math.hypot(pawScreenX - sc.clickX, pawScreenY - sc.clickY);
      expect(errPx).toBeLessThan(8);
    }
  });

  it('triggers roll on scroll impulse and recovers cleanly back to idle', () => {
    const ctrl = createCatController({ x: 300, y: 300, scale: 1 });
    const states: ClipName[] = [];
    ctrl.on('state', ({ state }) => states.push(state));

    // Large scroll impulse exceeds rollTriggerVelocity (0.55)
    ctrl.scroll(0, 150, 1000);
    expect(ctrl.state).toBe('roll');

    const rollSnap = ctrl.update(1 / 60, 1016);
    assertSnapshotFinite(rollSnap);
    expect(rollSnap.state).toBe('roll');

    // Friction decays rollVelocity and finishes upright into 'idle'
    const { snapshot: recovered } = stepFrames(ctrl, 3.0, 1 / 60, 1016);
    assertSnapshotFinite(recovered);
    expect(recovered.state).toBe('idle');
    expect(states).toContain('roll');
    expect(states[states.length - 1]).toBe('idle');
  });

  describe('ShakeDetector gesture classification', () => {
    it('classifies gentle rhythmic petting as purr360', () => {
      const detector = new ShakeDetector();
      const petCoords = [0, 60, 0, 60, 0, 60];
      let detected: ReturnType<ShakeDetector['sample']> = null;

      for (let i = 0; i < petCoords.length; i++) {
        // 60px per 100ms -> 600 px/s (inside pet speed band, well below shake threshold)
        const res = detector.sample(petCoords[i], 0, 1000 + i * 100);
        if (res) detected = res;
      }

      expect(detected).toBe('purr360');

      // Cooldown prevents immediate re-trigger
      let retriggered: ReturnType<ShakeDetector['sample']> = null;
      for (let i = 0; i < petCoords.length; i++) {
        const res = detector.sample(petCoords[i], 0, 1700 + i * 100);
        if (res) retriggered = res;
      }
      expect(retriggered).toBeNull();
    });

    it('classifies rapid vigorous shaking as spinFall', () => {
      const detector = new ShakeDetector();
      const shakeCoords = [0, 120, 0, 120, 0, 120, 0];
      let detected: ReturnType<ShakeDetector['sample']> = null;

      for (let i = 0; i < shakeCoords.length; i++) {
        // 120px per 35ms -> ~3428 px/s (well above shakePeakSpeed 1350)
        const res = detector.sample(shakeCoords[i], 0, 1000 + i * 35);
        if (res) detected = res;
      }

      expect(detected).toBe('spinFall');
    });

    it('triggers purr360 and spinFall through controller pointerMove', () => {
      const petCtrl = createCatController({ x: 200, y: 200, scale: 1 });
      const petCoords = [200, 260, 200, 260, 200, 260];
      for (let i = 0; i < petCoords.length; i++) {
        petCtrl.pointerMove(petCoords[i], 200, 1000 + i * 100);
      }
      expect(petCtrl.state).toBe('purr360');

      const shakeCtrl = createCatController({ x: 200, y: 200, scale: 1 });
      const shakeCoords = [200, 340, 200, 340, 200, 340, 200];
      for (let i = 0; i < shakeCoords.length; i++) {
        shakeCtrl.pointerMove(shakeCoords[i], 200, 1000 + i * 35);
      }
      expect(shakeCtrl.state).toBe('spinFall');
    });
  });

  it('overlays meow FX and emits meow event without interrupting base state', () => {
    const ctrl = createCatController({ x: 150, y: 150, scale: 1 });
    ctrl.pointerMove(150 + CONTROLLER_TUNING.standoffDistance, 150, 1000);
    const meows: Array<{ loud: number }> = [];
    ctrl.on('meow', (payload) => meows.push(payload));

    ctrl.meow(0.85);
    expect(meows).toEqual([{ loud: 0.85 }]);
    expect(ctrl.state).toBe('idle');

    // During meow sustain window, meow FX & mouth opening are overlaid
    const { snapshot: midSnap, endMs } = stepFrames(ctrl, 0.35, 1 / 60, 1000);
    assertSnapshotFinite(midSnap);
    expect(midSnap.state).toBe('idle');
    expect(midSnap.pose.fx.meow).toBeGreaterThan(0.5);
    expect(midSnap.pose.mouth.open).toBeGreaterThan(0.4);
    expect(midSnap.pose.fx.loud).toBeCloseTo(0.85, 5);

    // After MEOW_TIMING.duration elapses, overlay cleanly finishes
    const { snapshot: endSnap } = stepFrames(ctrl, MEOW_TIMING.duration, 1 / 60, endMs);
    expect(endSnap.pose.fx.meow).toBe(0);
    expect(endSnap.pose.mouth.open).toBe(0);
  });

  it('activates stretch state on grab() and releases cleanly on drop() or expiry', () => {
    const ctrl = createCatController({ x: 200, y: 200, scale: 1 });

    expect(ctrl.grab({ height: 1.25 })).toBe(true);
    expect(ctrl.state).toBe('stretch');

    const held = ctrl.update(1 / 60, 1016);
    assertSnapshotFinite(held);
    expect(held.state).toBe('stretch');
    expect(held.grip).not.toBeNull();
    expect(held.grip?.active).toBe(true);

    ctrl.drop();
    expect(ctrl.state).toBe('idle');

    const { snapshot: afterDrop } = stepFrames(ctrl, 1.0, 1 / 60, 1032);
    assertSnapshotFinite(afterDrop);
    expect(afterDrop.state).toBe('idle');
    expect(afterDrop.grip).toBeNull();

    // Timed grab auto-releases once timestamp >= until
    expect(ctrl.grab({ height: 1, until: 5000 })).toBe(true);
    expect(ctrl.state).toBe('stretch');
    ctrl.update(1 / 60, 4900);
    expect(ctrl.state).toBe('stretch');
    ctrl.update(1 / 60, 5050);
    expect(ctrl.state).toBe('idle');

    // Swat or trigger() clears stale gripUntilMs so a later stretch is not prematurely expired
    expect(ctrl.grab({ height: 1, until: 6000 })).toBe(true);
    ctrl.press('left', 220, 210, 5500);
    expect(ctrl.state).toBe('pawLeft');
    ctrl.trigger('stretch');
    expect(ctrl.state).toBe('stretch');
    ctrl.update(1 / 60, 7000);
    expect(ctrl.state).toBe('stretch');
    ctrl.drop();
    expect(ctrl.state).toBe('idle');
  });

  it('ignores non-finite scale in createCatController() and setScale()', () => {
    const nanInit = createCatController({ x: 100, y: 100, scale: Number.NaN });
    const initSnap = nanInit.update(1 / 60, 1000);
    expect(initSnap.scale).toBe(1);
    assertSnapshotFinite(initSnap);

    nanInit.setScale(1.5);
    expect(nanInit.update(1 / 60, 1016).scale).toBe(1.5);

    nanInit.setScale(Number.NaN);
    nanInit.setScale(Number.POSITIVE_INFINITY);
    nanInit.setScale(Number.NEGATIVE_INFINITY);
    const afterInvalid = nanInit.update(1 / 60, 1032);
    expect(afterInvalid.scale).toBe(1.5);
    assertSnapshotFinite(afterInvalid);
  });

  it('maintains finite coordinates across setScale() and setBounds() changes', () => {
    const ctrl = createCatController({ x: 400, y: 300, scale: 1 });
    ctrl.setBounds(800, 600);

    const scales = [0.25, 1, 2.5, 0.05, -2];
    let ts = 1000;

    for (const s of scales) {
      ctrl.setScale(s);
      ctrl.pointerMove(1500, -400, ts);
      const res = stepFrames(ctrl, 0.4, 1 / 60, ts);
      ts = res.endMs;
      assertSnapshotFinite(res.snapshot);

      // Clamped inside [boundsMargin, width - boundsMargin] x [boundsMargin, height - boundsMargin]
      const m = CONTROLLER_TUNING.boundsMargin;
      expect(res.snapshot.x).toBeGreaterThanOrEqual(m - 1e-4);
      expect(res.snapshot.x).toBeLessThanOrEqual(800 - m + 1e-4);
      expect(res.snapshot.y).toBeGreaterThanOrEqual(m - 1e-4);
      expect(res.snapshot.y).toBeLessThanOrEqual(600 - m + 1e-4);
      expect(res.snapshot.scale).toBeGreaterThanOrEqual(0.1);
    }

    // Clearing bounds with non-positive values remains finite
    ctrl.setBounds(0, 0);
    ctrl.pointerMove(1200, 900, ts + 16);
    const { snapshot: unbounded } = stepFrames(ctrl, 0.4, 1 / 60, ts + 16);
    assertSnapshotFinite(unbounded);
  });

  it('blends walk <-> run continuously without pose pops across the transition frame', () => {
    const ctrl = createCatController({ x: 0, y: 0, scale: 1 });
    let ts = 1000;
    let px: number = CONTROLLER_TUNING.standoffDistance;
    ctrl.pointerMove(px, 0, ts);

    const dt = 1 / 60;
    let prevSnap = ctrl.update(dt, ts);
    let transitionDelta = -1;

    // Gradually ramp pointer speed from 50 px/s up to 280 px/s so walk blends smoothly into run
    for (let i = 0; i < 120; i++) {
      ts += dt * 1000;
      const targetSpeed = 50 + (230 * i) / 119;
      px += targetSpeed * dt;
      ctrl.pointerMove(px, 0, ts);
      const snap = ctrl.update(dt, ts);
      assertSnapshotFinite(snap);

      if (prevSnap.state === 'walk' && snap.state === 'run') {
        const legJump = Math.max(
          Math.abs(snap.pose.legFL.z - prevSnap.pose.legFL.z),
          Math.abs(snap.pose.legFR.z - prevSnap.pose.legFR.z),
          Math.abs(snap.pose.legBL.z - prevSnap.pose.legBL.z),
          Math.abs(snap.pose.legBR.z - prevSnap.pose.legBR.z)
        );
        transitionDelta = legJump;
      }
      prevSnap = snap;
    }

    expect(transitionDelta).toBeGreaterThanOrEqual(0);
    // Unified gaitPhase + runBlend ensures zero abrupt paw snap on walk -> run switch
    expect(transitionDelta).toBeLessThan(4.5);
  });

  it('adds adorable close-up cross-eyed derp & blush when pointer hovers near face while idle', () => {
    const farCtrl = createCatController({ x: 200, y: 200, scale: 1 });
    farCtrl.pointerMove(200 + CONTROLLER_TUNING.standoffDistance, 200, 1000);
    // Keep pointer at standoff distance, then test close hover vs far pointer
    const nearCtrl = createCatController({ x: 200, y: 200, scale: 1 });
    nearCtrl.pointerMove(200 + 20, 200, 1000);

    // Move farCtrl pointer away (leave) so closeUpDerp = 0 while staying idle
    farCtrl.pointerLeave();

    const { snapshot: farSnap } = stepFrames(farCtrl, 0.4, 1 / 60, 1000);
    const { snapshot: nearSnap } = stepFrames(nearCtrl, 0.4, 1 / 60, 1000);

    expect(farSnap.state).toBe('idle');
    expect(nearSnap.state).toBe('idle');
    expect(nearSnap.pose.eyes.derp).toBeGreaterThan(farSnap.pose.eyes.derp + 0.15);
    expect(nearSnap.pose.fx.blush).toBeGreaterThan(farSnap.pose.fx.blush + 0.05);
  });
});

describe('createCatAudio in Node environment (no AudioContext)', () => {
  it('tracks enabled state and clamped volume and never throws on any method', () => {
    expect(typeof (globalThis as Record<string, unknown>).AudioContext).toBe('undefined');

    const audio = createCatAudio();

    expect(audio.isEnabled()).toBe(true);
    expect(audio.getVolume()).toBeCloseTo(0.65, 6);

    audio.setVolume(-0.5);
    expect(audio.getVolume()).toBe(0);

    audio.setVolume(3.2);
    expect(audio.getVolume()).toBe(1);

    audio.setVolume(0.42);
    expect(audio.getVolume()).toBeCloseTo(0.42, 6);

    // Non-finite inputs preserve previous valid volume
    audio.setVolume(Number.NaN);
    expect(audio.getVolume()).toBeCloseTo(0.42, 6);
    audio.setVolume(Number.POSITIVE_INFINITY);
    expect(audio.getVolume()).toBeCloseTo(0.42, 6);

    const invokeAll = () => {
      audio.unlock();
      audio.playMeow();
      audio.playMeow(1.0);
      audio.playSwat(false);
      audio.playSwat(true);
      audio.playPurr(1.5);
      audio.stopPurr();
      audio.playDizzy();
      audio.playStep(0.8);
      audio.playRoll(1.4);
      audio.playWake();
    };

    expect(invokeAll).not.toThrow();

    audio.setEnabled(false);
    expect(audio.isEnabled()).toBe(false);
    expect(invokeAll).not.toThrow();

    audio.setEnabled(true);
    expect(audio.isEnabled()).toBe(true);
    expect(invokeAll).not.toThrow();

    expect(() => audio.dispose()).not.toThrow();
    expect(invokeAll).not.toThrow();
    expect(() => audio.dispose()).not.toThrow();
  });
});
