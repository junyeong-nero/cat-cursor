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
  let bounds: OverlayBounds = {
    x: 0,
    y: 0,
    width: window.innerWidth || 1280,
    height: window.innerHeight || 800,
  };
  let canvasWidth = bounds.width;
  let canvasHeight = bounds.height;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  let pointerLocalX: number | null = null;
  let pointerLocalY: number | null = null;
  let fadeOpacity = 1;
  let lastSnapshot: ControllerSnapshot | null = null;
  let audioUnlocked = false;

  const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const controller: CatControllerInstance = createCatController({
    x: canvasWidth * 0.5,
    y: canvasHeight * 0.5,
    scale: settings.scale,
    reducedMotion: reducedMotionQuery?.matches ?? false,
  });
  controller.setBounds(canvasWidth, canvasHeight);

  const audio: CatAudioEngine = createCatAudio();
  audio.setEnabled(settings.soundEnabled);
  audio.setVolume(settings.volume);

  const ensureAudioUnlocked = () => {
    if (!audioUnlocked && settings.soundEnabled) {
      audio.unlock();
      audioUnlocked = true;
    }
  };

  const resizeCanvas = () => {
    canvasWidth = Math.max(1, window.innerWidth || bounds.width);
    canvasHeight = Math.max(1, window.innerHeight || bounds.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(canvasWidth * dpr);
    canvas.height = Math.round(canvasHeight * dpr);
    canvas.style.width = `${canvasWidth}px`;
    canvas.style.height = `${canvasHeight}px`;

    controller.setBounds(canvasWidth, canvasHeight);
  };

  const applySettings = (next: DesktopSettings) => {
    settings = { ...next };
    controller.setScale(settings.scale);
    audio.setEnabled(settings.soundEnabled);
    audio.setVolume(settings.volume);
    if (!settings.soundEnabled || settings.paused) {
      audio.stopPurr();
    }
  };

  const applyBounds = (next: OverlayBounds) => {
    bounds = { ...next };
    resizeCanvas();
  };

  const toLocalCoords = (globalX: number, globalY: number): { x: number; y: number } => ({
    x: globalX - bounds.x,
    y: globalY - bounds.y,
  });

  const handleNativeInput = (event: NativeInputEvent) => {
    if (settings.paused) {
      return;
    }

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

  const unsubController: Array<() => void> = [
    controller.on('hit', ({ side }) => {
      ensureAudioUnlocked();
      audio.playSwat(side === 'both');
    }),
    controller.on('meow', ({ loud }) => {
      ensureAudioUnlocked();
      const { soundKind } = getCoatStyle(settings.coat);
      audio.playCry(soundKind, loud);
    }),
    controller.on('step', ({ speed }) => {
      if (audioUnlocked) {
        audio.playStep(Math.min(1, Math.max(0.15, speed / 420)));
      }
    }),
    controller.on('state', ({ state, prev }) => {
      if (prev === 'purr360' && state !== 'purr360') {
        audio.stopPurr();
      }
      if (!audioUnlocked) {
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
        if (clip === 'meow') {
          controller.meow(0.95);
        } else {
          controller.trigger(clip);
        }
      }),
      bridge.onMeow((loudness?: number) => {
        ensureAudioUnlocked();
        controller.meow(loudness ?? 0.9);
      }),
    );

    void Promise.all([bridge.getSettings(), bridge.getBounds()])
      .then(([initialSettings, initialBounds]) => {
        applyBounds(initialBounds);
        applySettings(initialSettings);
        fadeOpacity = initialSettings.paused ? 0 : 1;
      })
      .catch(() => {
        // Fallback to defaults if IPC is unavailable.
      });
  } else {
    // Browser preview fallback when opened outside Electron.
    unsubBridge.push(controller.attach(window));
  }

  resizeCanvas();

  let rafId = 0;
  let lastFrameTime = performance.now();

  const renderFrame = (now: number) => {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    const targetOpacity = settings.paused ? 0 : 1;
    const blend = Math.min(1, dt * 10);
    fadeOpacity += (targetOpacity - fadeOpacity) * blend;
    if (Math.abs(targetOpacity - fadeOpacity) < 0.004) {
      fadeOpacity = targetOpacity;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    if (!settings.paused || lastSnapshot === null) {
      lastSnapshot = controller.update(dt, now);
    }

    if (fadeOpacity > 0.004 && lastSnapshot) {
      ctx.save();
      ctx.globalAlpha = fadeOpacity;

      drawCat(ctx, lastSnapshot.pose, {
        x: lastSnapshot.x,
        y: lastSnapshot.y,
        scale: lastSnapshot.scale,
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
        const dotX = pointerLocalX ?? lastSnapshot.hotspot.x;
        const dotY = pointerLocalY ?? lastSnapshot.hotspot.y;
        drawHotspotDot(ctx, dotX, dotY);
      }

      ctx.restore();
    }

    rafId = window.requestAnimationFrame(renderFrame);
  };

  rafId = window.requestAnimationFrame(renderFrame);

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(rafId);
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
