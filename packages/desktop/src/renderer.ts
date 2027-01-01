import {
  createCatAudio,
  createCatController,
  drawCat,
  getCoatStyle,
  type CatAudioEngine,
  type CatControllerInstance,
  type ControllerSnapshot,
  type PawSide,
} from '@cat-cursor/engine';
import type {
  ClipName,
  DesktopSettings,
  MouseButton,
  NativeInputEvent,
  OverlayBounds,
} from './ipc-types';

const DEFAULT_RENDERER_SETTINGS: DesktopSettings = {
  coat: 'black',
  accessory: 'none',
  scale: 0.95,
  soundEnabled: true,
  volume: 0.45,
  paused: false,
  hideInFullscreen: true,
  showHotspotDot: false,
  debugBones: false,
  launchAtLogin: false,
};

function mapButtonToPawSide(button: MouseButton): PawSide {
  switch (button) {
    case 'right':
      return 'right';
    case 'other':
      return 'both';
    default:
      return 'left';
  }
}

function drawHotspotDot(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 5.2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, 3.1, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fill();
  ctx.restore();
}

function computeSpriteWindowSize(scale: number): number {
  const safeScale = Number.isFinite(scale) ? scale : 0.95;
  return Math.min(560, Math.max(200, Math.round(safeScale * 220 + 90)));
}

function initRenderer(): void {
  const canvas = document.getElementById('cat-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    return;
  }
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) {
    return;
  }

  let settings: DesktopSettings = { ...DEFAULT_RENDERER_SETTINGS };
  let desktopBounds: OverlayBounds = {
    x: 0,
    y: 0,
    width: window.innerWidth || 1280,
    height: window.innerHeight || 800,
  };
  let winBounds: { x: number; y: number; width: number; height: number } = {
    x: 0,
    y: 0,
    width: window.innerWidth || 340,
    height: window.innerHeight || 340,
  };
  let canvasWidth = winBounds.width;
  let canvasHeight = winBounds.height;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  let pointerLocalX: number | null = null;
  let pointerLocalY: number | null = null;
  let fullscreenActive = false;
  let fadeOpacity = 1;
  let lastSnapshot: ControllerSnapshot | null = null;
  let audioUnlocked = false;
  let rafId = 0;
  let calmTimerId = 0;
  let lastFrameTime = performance.now();
  let initializedAtCursor = false;

  const isCompanionHidden = (): boolean =>
    settings.paused || (settings.hideInFullscreen && fullscreenActive);

  const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let controller: CatControllerInstance = createCatController({
    x: desktopBounds.width * 0.5,
    y: desktopBounds.height * 0.5,
    scale: settings.scale,
    reducedMotion: reducedMotionQuery?.matches ?? false,
  });
  controller.setBounds(desktopBounds.width, desktopBounds.height);

  const audio: CatAudioEngine = createCatAudio();
  audio.setEnabled(settings.soundEnabled);
  audio.setVolume(settings.volume);

  const ensureAudioUnlocked = () => {
    if (!audioUnlocked && settings.soundEnabled) {
      audio.unlock();
      audioUnlocked = true;
    }
  };

  let ensureLoopRunning = () => {};
  let unsubController: Array<() => void> = [];

  const wireControllerEvents = (ctrl: CatControllerInstance) => {
    for (const unsub of unsubController) unsub();
    unsubController = [
      ctrl.on('hit', ({ side }) => {
        if (isCompanionHidden()) return;
        ensureAudioUnlocked();
        audio.playSwat(side === 'both');
      }),
      ctrl.on('meow', ({ loud }) => {
        if (isCompanionHidden()) return;
        ensureAudioUnlocked();
        const { soundKind } = getCoatStyle(settings.coat);
        audio.playCry(soundKind, loud);
      }),
      ctrl.on('step', ({ speed }) => {
        if (isCompanionHidden()) return;
        if (audioUnlocked) {
          audio.playStep(Math.min(1, Math.max(0.15, speed / 420)));
        }
      }),
      ctrl.on('state', ({ state, prev }) => {
        if (prev === 'purr360' && state !== 'purr360') {
          audio.stopPurr();
        }
        if (!audioUnlocked || isCompanionHidden()) {
          return;
        }
        switch (state) {
          case 'purr360':
            audio.playPurr(2.4);
            break;
          case 'spinFall':
            audio.playDizzy();
            break;
          case 'roll':
            audio.playRoll();
            break;
          case 'wake':
            audio.playWake();
            break;
          default:
            break;
        }
      }),
    ];
  };
  wireControllerEvents(controller);

  const resizeCanvas = () => {
    const nextW = Math.max(1, winBounds.width || window.innerWidth || 340);
    const nextH = Math.max(1, winBounds.height || window.innerHeight || 340);
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetPixW = Math.round(nextW * nextDpr);
    const targetPixH = Math.round(nextH * nextDpr);

    canvasWidth = nextW;
    canvasHeight = nextH;
    dpr = nextDpr;

    if (canvas.width !== targetPixW || canvas.height !== targetPixH) {
      canvas.width = targetPixW;
      canvas.height = targetPixH;
      canvas.style.width = `${canvasWidth}px`;
      canvas.style.height = `${canvasHeight}px`;
    }
  };

  const applySettings = (next: DesktopSettings) => {
    settings = { ...next };
    controller.setScale(settings.scale);
    audio.setEnabled(settings.soundEnabled);
    audio.setVolume(settings.volume);
    if (!settings.soundEnabled || isCompanionHidden()) {
      audio.stopPurr();
    }
    ensureLoopRunning();
  };

  const applyBounds = (next: OverlayBounds) => {
    desktopBounds = {
      x: next.x,
      y: next.y,
      width: Math.max(1, next.width),
      height: Math.max(1, next.height),
    };
    if (next.window) {
      winBounds = {
        x: next.window.x,
        y: next.window.y,
        width: Math.max(1, next.window.width),
        height: Math.max(1, next.window.height),
      };
    } else {
      winBounds = {
        x: desktopBounds.x,
        y: desktopBounds.y,
        width: window.innerWidth || desktopBounds.width,
        height: window.innerHeight || desktopBounds.height,
      };
    }
    controller.setBounds(desktopBounds.width, desktopBounds.height);
    if (!initializedAtCursor && next.window) {
      initializedAtCursor = true;
      const startX = winBounds.x + winBounds.width * 0.5 - desktopBounds.x;
      const startY = winBounds.y + winBounds.height * 0.5 - desktopBounds.y;
      controller = createCatController({
        x: startX,
        y: startY,
        scale: settings.scale,
        reducedMotion: reducedMotionQuery?.matches ?? false,
      });
      controller.setBounds(desktopBounds.width, desktopBounds.height);
      wireControllerEvents(controller);
    }
    resizeCanvas();
    ensureLoopRunning();
  };

  const toLocalCoords = (globalX: number, globalY: number): { x: number; y: number } => ({
    x: globalX - desktopBounds.x,
    y: globalY - desktopBounds.y,
  });

  const handleNativeInput = (event: NativeInputEvent) => {
    if (event.type === 'fullscreen') {
      fullscreenActive = event.active;
      if (isCompanionHidden()) {
        audio.stopPurr();
      }
      ensureLoopRunning();
      return;
    }

    if (isCompanionHidden()) {
      return;
    }

    ensureLoopRunning();
    const now = performance.now();

    switch (event.type) {
      case 'move': {
        const local = toLocalCoords(event.x, event.y);
        pointerLocalX = local.x;
        pointerLocalY = local.y;
        controller.pointerMove(local.x, local.y, now);
        break;
      }

      case 'down': {
        ensureAudioUnlocked();
        const local = toLocalCoords(event.x, event.y);
        pointerLocalX = local.x;
        pointerLocalY = local.y;
        controller.press(mapButtonToPawSide(event.button), local.x, local.y, now);
        break;
      }

      case 'scroll': {
        ensureAudioUnlocked();
        if (typeof event.x === 'number' && typeof event.y === 'number') {
          const local = toLocalCoords(event.x, event.y);
          pointerLocalX = local.x;
          pointerLocalY = local.y;
        }
        controller.scroll(event.dx, event.dy, now);
        break;
      }

      case 'volumeKey': {
        ensureAudioUnlocked();
        controller.meow(event.direction === 'mute' ? 0.35 : 0.75);
        break;
      }

      case 'status':
        break;
    }
  };

  const onReducedMotionChange = (event: MediaQueryListEvent) => {
    controller.setReducedMotion(event.matches);
  };
  reducedMotionQuery?.addEventListener?.('change', onReducedMotionChange);
  window.addEventListener('resize', resizeCanvas);

  const unsubBridge: Array<() => void> = [];
  const bridge = window.catDesktop;

  if (bridge) {
    unsubBridge.push(
      bridge.onInput(handleNativeInput),
      bridge.onSettings(applySettings),
      bridge.onBounds(applyBounds),
      bridge.onTrick((clip: ClipName) => {
        ensureAudioUnlocked();
        ensureLoopRunning();
        if (clip === 'meow') {
          controller.meow(0.95);
        } else {
          controller.trigger(clip);
        }
      }),
      bridge.onMeow((loudness?: number) => {
        ensureAudioUnlocked();
        ensureLoopRunning();
        controller.meow(loudness ?? 0.9);
      }),
    );

    void Promise.all([bridge.getSettings(), bridge.getBounds()])
      .then(([initialSettings, initialBounds]) => {
        applyBounds(initialBounds);
        applySettings(initialSettings);
        fadeOpacity = isCompanionHidden() ? 0 : 1;
        ensureLoopRunning();
      })
      .catch(() => {
        // Fallback to defaults if IPC is unavailable.
      });
  } else {
    // Browser preview fallback when opened outside Electron.
    unsubBridge.push(controller.attach(window));
  }

  resizeCanvas();

  const renderFrame = (now: number) => {
    rafId = 0;
    calmTimerId = 0;
    const hidden = isCompanionHidden();

    // Stop the animation loop completely when fully hidden (0% CPU in fullscreen or pause!)
    if (hidden && fadeOpacity <= 0.004) {
      fadeOpacity = 0;
      canvas.style.opacity = '0';
      return;
    }

    const dt = Math.min(0.06, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    const targetOpacity = hidden ? 0 : 1;
    // Gentle ~0.35s ease-out fade when hiding for fullscreen/pause, crisp ~0.28s fade back in.
    const fadeSpeed = hidden ? 6.5 : 8.5;
    const blend = Math.min(1, dt * fadeSpeed);
    fadeOpacity += (targetOpacity - fadeOpacity) * blend;
    if (Math.abs(targetOpacity - fadeOpacity) < 0.004) {
      fadeOpacity = targetOpacity;
    }

    if (!hidden || lastSnapshot === null) {
      lastSnapshot = controller.update(dt, now);
    }

    if (fadeOpacity > 0.004 && lastSnapshot) {
      const eased = fadeOpacity * fadeOpacity * (3 - 2 * fadeOpacity);
      const vanishScale = 0.92 + 0.08 * eased;
      const vanishDropY = (1 - eased) * 7;

      const catGlobalX = desktopBounds.x + lastSnapshot.x;
      const catGlobalY = desktopBounds.y + lastSnapshot.y;

      // Dynamically recenter the compact floating sprite window only when the companion
      // nears the window edge or scale changes significantly (zero jitter via sync IPC).
      if (bridge?.recenterOverlay) {
        const desiredSize = computeSpriteWindowSize(settings.scale);
        const pad = Math.round(winBounds.width * 0.28);
        const relX = catGlobalX - winBounds.x;
        const relY = catGlobalY - winBounds.y;
        const needsResize = Math.abs(desiredSize - winBounds.width) >= 32;
        const needsMove =
          relX < pad ||
          relX > winBounds.width - pad ||
          relY < pad ||
          relY > winBounds.height - pad;

        if (needsMove || needsResize) {
          const updated = bridge.recenterOverlay(
            catGlobalX - desiredSize * 0.5,
            catGlobalY - desiredSize * 0.5,
            desiredSize,
          );
          if (updated) {
            winBounds = updated;
            resizeCanvas();
          }
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);

      // Composite fade on the canvas element itself so drawCat's internal globalAlpha layers
      // (eyes, rim light, muzzle, Ghost transparency) fade uniformly without popping.
      canvas.style.opacity = eased.toFixed(4);

      const drawX = catGlobalX - winBounds.x;
      const drawY = catGlobalY - winBounds.y + vanishDropY;

      drawCat(ctx, lastSnapshot.pose, {
        x: drawX,
        y: drawY,
        scale: lastSnapshot.scale * vanishScale,
        coat: settings.coat,
        accessory: settings.accessory,
        shadow: true,
        outline: true,
        rim: true,
        fx: true,
        debugBones: settings.debugBones,
        viewBounds: [0, 0, canvasWidth, canvasHeight],
      });

      if (settings.showHotspotDot) {
        const dotGlobalX = desktopBounds.x + (pointerLocalX ?? lastSnapshot.hotspot.x);
        const dotGlobalY = desktopBounds.y + (pointerLocalY ?? lastSnapshot.hotspot.y);
        drawHotspotDot(ctx, dotGlobalX - winBounds.x, dotGlobalY - winBounds.y);
      }
    } else {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);
      canvas.style.opacity = '0';
    }

    if (!(hidden && fadeOpacity <= 0.004)) {
      // Adaptive scheduler: sleep uses 10fps, calm idle/sit/loading uses 16fps (releasing 60Hz DisplayLink),
      // while movement, clicks, pounces, tricks, and fades run at crisp 60fps via rAF.
      const isResting =
        !hidden &&
        fadeOpacity >= 0.996 &&
        lastSnapshot !== null &&
        lastSnapshot.speed < 4 &&
        lastSnapshot.pose.fx.meow <= 0.01;

      if (isResting && lastSnapshot!.state === 'sleep') {
        calmTimerId = window.setTimeout(() => {
          calmTimerId = 0;
          if (rafId === 0) {
            rafId = window.requestAnimationFrame(renderFrame);
          }
        }, 100);
      } else if (
        isResting &&
        (lastSnapshot!.state === 'idle' ||
          lastSnapshot!.state === 'sit' ||
          lastSnapshot!.state === 'loading')
      ) {
        calmTimerId = window.setTimeout(() => {
          calmTimerId = 0;
          if (rafId === 0) {
            rafId = window.requestAnimationFrame(renderFrame);
          }
        }, 62);
      } else {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    }
  };

  ensureLoopRunning = () => {
    if (calmTimerId !== 0) {
      window.clearTimeout(calmTimerId);
      calmTimerId = 0;
    }
    if (rafId === 0) {
      lastFrameTime = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    }
  };

  ensureLoopRunning();

  window.addEventListener('beforeunload', () => {
    if (calmTimerId !== 0) window.clearTimeout(calmTimerId);
    if (rafId !== 0) window.cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resizeCanvas);
    reducedMotionQuery?.removeEventListener?.('change', onReducedMotionChange);
    for (const unsub of unsubBridge) unsub();
    for (const unsub of unsubController) unsub();
    audio.dispose();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initRenderer, { once: true });
} else {
  initRenderer();
}
