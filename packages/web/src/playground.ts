import './styles/shared.css';
import './styles/playground.css';

import {
  CLIPS,
  createCatAudio,
  createCatController,
  drawCat,
  getAccessoryStyle,
  getClipPose,
  getCoatStyle,
  type AccessoryId,
  type ClipName,
  type CoatId,
} from '@cat-cursor/engine';
import {
  bonesSvg,
  dirArrowSvg,
  logoWordmarkSvg,
  nextSvg,
  pauseSvg,
  playSvg,
  prevSvg,
  soundOffSvg,
  soundOnSvg,
} from './icons.js';
import { createCompanionPicker, type CompanionPickerInstance } from './picker.js';
import {
  ALL_CLIPS,
  ORDERED_ACCESSORIES,
  ORDERED_COATS,
  SIZE_SCALE_MAX,
  SIZE_SCALE_MIN,
  clampSizeScale,
  getEngineBaseScale,
  isEditableElement,
  isFinePointer,
  isInteractiveTarget,
  loadSavedAccessory,
  loadSavedCoat,
  loadSavedSizeScale,
  loadSavedVolume,
  loadSoundEnabled,
  prefersReducedMotion,
  resolveAccessoryForCoatChange,
  saveAccessory,
  saveCoat,
  saveSizeScale,
  saveSoundEnabled,
  saveVolume,
  sizeCanvasHiDPI,
  wireAudioToController,
} from './shared.js';
import { createPlaygroundToys } from './toys.js';

type PlaygroundView = 'play' | 'sheet' | 'square';
type SquareMode = 'playground' | 'sheet' | 'mechanism';

interface DockAction {
  clip: ClipName;
  label: string;
  sampleT: number;
  heading: number;
}

const DOCK_ACTIONS: readonly DockAction[] = [
  { clip: 'idle', label: 'Idle', sampleT: 0.2, heading: 0.35 },
  { clip: 'walk', label: 'Walk', sampleT: 0.25, heading: 0.65 },
  { clip: 'run', label: 'Run', sampleT: 0.3, heading: 0.78 },
  { clip: 'pawLeft', label: 'Left paw', sampleT: 0.45, heading: 0.25 },
  { clip: 'pawRight', label: 'Right paw', sampleT: 0.45, heading: -0.25 },
  { clip: 'pawBoth', label: 'Both paws', sampleT: 0.48, heading: 0.1 },
  { clip: 'purr360', label: 'Purr', sampleT: 0.35, heading: 0.2 },
  { clip: 'spinFall', label: 'Spin & fall', sampleT: 0.55, heading: 0.15 },
  { clip: 'stretch', label: 'Stretch', sampleT: 0.55, heading: 0.85 },
  { clip: 'meow', label: 'Meow', sampleT: 0.45, heading: 0.18 },
  { clip: 'roll', label: 'Roll', sampleT: 0.35, heading: 0.7 },
  { clip: 'sleep', label: 'Sleep', sampleT: 0.3, heading: 0.45 },
];

interface CompassDirection {
  id: string;
  arrowDeg: number; // 0 = Up (North), clockwise
  heading: number; // radians matching skeleton yaw: 0 = South (+z), +PI/2 = East (+x)
  cxPct: number;
  cyPct: number;
}

const COMPASS_DIRS: readonly CompassDirection[] = [
  { id: 'N', arrowDeg: 0, heading: Math.PI, cxPct: 50, cyPct: 16 },
  { id: 'NE', arrowDeg: 45, heading: (3 * Math.PI) / 4, cxPct: 74, cyPct: 26 },
  { id: 'E', arrowDeg: 90, heading: Math.PI / 2, cxPct: 84, cyPct: 50 },
  { id: 'SE', arrowDeg: 135, heading: Math.PI / 4, cxPct: 74, cyPct: 74 },
  { id: 'S', arrowDeg: 180, heading: 0, cxPct: 50, cyPct: 84 },
  { id: 'SW', arrowDeg: 225, heading: -Math.PI / 4, cxPct: 26, cyPct: 74 },
  { id: 'W', arrowDeg: 270, heading: -Math.PI / 2, cxPct: 16, cyPct: 50 },
  { id: 'NW', arrowDeg: 315, heading: (-3 * Math.PI) / 4, cxPct: 26, cyPct: 26 },
];

const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;

function initPlayground(): void {
  const baseScale = getEngineBaseScale();
  const reducedMotion = prefersReducedMotion();
  const finePointer = isFinePointer();

  let activeView: PlaygroundView = 'play';
  let activeCoat: CoatId = loadSavedCoat();
  let activeAccessory: AccessoryId = loadSavedAccessory();
  let sizeScale = loadSavedSizeScale();
  let soundEnabled = loadSoundEnabled();
  let soundVolume = loadSavedVolume();
  let playShowBones = false;
  let pickerOpen = false;
  let fullscreenActive = Boolean(document.fullscreenElement);
  let syncPlayCursorUi = (): void => {};

  // Hydrate header brand logo
  const brandEl = document.getElementById('pg-brand-logo');
  if (brandEl) brandEl.innerHTML = logoWordmarkSvg();

  // Toast helper
  const toastEl = document.getElementById('toast-pill');
  let toastTimer: number | null = null;
  const showToast = (msg: string): void => {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('is-visible');
    }, 1600);
  };

  // ===================== AUDIO & VOLUME POPOVER =====================
  const audio = createCatAudio();
  audio.setVolume(soundVolume);
  audio.setEnabled(soundEnabled);

  const playActiveCry = (loudness: number): void => {
    audio.playCry(getCoatStyle(activeCoat).soundKind, loudness);
  };

  const unlockOnce = (): void => audio.unlock();
  window.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
  window.addEventListener('keydown', unlockOnce, { once: true, passive: true });

  const soundControlEl = document.getElementById('sound-control');
  const soundBtn = document.getElementById('pg-sound-btn');
  const volInput = document.getElementById('vol') as HTMLInputElement | null;
  const volPctEl = document.getElementById('vol-pct');

  const syncSoundUi = (): void => {
    const effective = soundEnabled && soundVolume > 0.005;
    if (soundBtn) {
      soundBtn.innerHTML = effective ? soundOnSvg(17) : soundOffSvg(17);
      soundBtn.setAttribute('aria-pressed', String(effective));
      soundBtn.title = effective ? 'Mute sound' : 'Unmute sound';
    }
    const pct = Math.round(soundVolume * 100);
    if (volInput) {
      volInput.value = String(soundVolume);
      volInput.style.setProperty('--vol-pct', `${pct}%`);
    }
    if (volPctEl) volPctEl.textContent = `${pct}%`;
  };

  soundBtn?.addEventListener('click', () => {
    audio.unlock();
    soundEnabled = !soundEnabled;
    if (soundEnabled && soundVolume <= 0.01) {
      soundVolume = 0.65;
      audio.setVolume(soundVolume);
      saveVolume(soundVolume);
    }
    audio.setEnabled(soundEnabled);
    saveSoundEnabled(soundEnabled);
    syncSoundUi();
    soundControlEl?.classList.toggle('is-vol-open');
    if (soundEnabled) playActiveCry(0.42);
  });

  volInput?.addEventListener('input', () => {
    audio.unlock();
    soundVolume = Math.max(0, Math.min(1, Number(volInput.value)));
    soundEnabled = soundVolume > 0.005;
    audio.setVolume(soundVolume);
    audio.setEnabled(soundEnabled);
    saveVolume(soundVolume);
    saveSoundEnabled(soundEnabled);
    syncSoundUi();
  });

  window.addEventListener('pointerdown', (e) => {
    if (soundControlEl && e.target instanceof Node && !soundControlEl.contains(e.target)) {
      soundControlEl.classList.remove('is-vol-open');
    }
  });

  syncSoundUi();

  // ===================== VISUAL COMPANION & WARDROBE PICKER =====================
  let picker: CompanionPickerInstance | null = null;

  const applyCoat = (coat: CoatId, announce = false): void => {
    const prevCoat = activeCoat;
    const nextAccessory = resolveAccessoryForCoatChange(coat, activeAccessory, prevCoat);
    activeCoat = coat;
    saveCoat(coat);
    if (nextAccessory !== activeAccessory) {
      activeAccessory = nextAccessory;
      saveAccessory(activeAccessory);
    }
    picker?.setState(activeCoat, activeAccessory);
    redrawDockThumbnails();
    if (activeView === 'sheet') {
      scheduleStripRender();
    }
    if (announce) {
      const style = getCoatStyle(coat);
      const hatSuffix =
        activeAccessory !== 'none' ? ` · ${getAccessoryStyle(activeAccessory).label}` : '';
      showToast(`${style.label}${hatSuffix}`);
    }
  };

  const applyAccessory = (accessory: AccessoryId, announce = false): void => {
    activeAccessory = accessory;
    saveAccessory(accessory);
    picker?.setState(activeCoat, activeAccessory);
    redrawDockThumbnails();
    if (activeView === 'sheet') {
      scheduleStripRender();
    }
    if (announce) {
      const acc = getAccessoryStyle(accessory);
      showToast(accessory === 'none' ? 'Hat removed' : `Hat: ${acc.label}`);
    }
  };

  const pickerMount = document.getElementById('pg-companion-picker-mount');
  if (pickerMount) {
    picker = createCompanionPicker({
      mount: pickerMount,
      initialCoat: activeCoat,
      initialAccessory: activeAccessory,
      onSelectCoat: (coat) => {
        audio.unlock();
        applyCoat(coat, true);
      },
      onSelectAccessory: (acc) => {
        audio.unlock();
        applyAccessory(acc, true);
      },
      onOpenChange: (isOpen) => {
        pickerOpen = isOpen;
        syncPlayCursorUi();
      },
    });
  }

  // ===================== PLAY VIEW: LIVE CURSOR + TOYS + 12-ACTION DOCK =====================
  const playViewEl = document.getElementById('view-play') as HTMLElement;
  const cursorCanvas = document.getElementById('cursor-canvas') as HTMLCanvasElement;
  const cursorDot = document.getElementById('cursor-dot') as HTMLElement;
  const toysCanvas = document.getElementById('toys-canvas') as HTMLCanvasElement;
  const desktopIconsLayer = document.getElementById('desktop-icons-layer') as HTMLElement;
  const desktopCtxMenu = document.getElementById('desktop-ctx-menu') as HTMLElement;
  const dockEl = document.getElementById('action-dock') as HTMLElement;

  const playController = createCatController({
    x: window.innerWidth * 0.45,
    y: window.innerHeight * 0.52,
    scale: baseScale * sizeScale,
    reducedMotion,
  });
  playController.setBounds(window.innerWidth, window.innerHeight);

  // Size seekbar wiring (updates Play cursor cat & Square Playground live)
  const pgSizeSlider = document.getElementById('pg-size-slider') as HTMLInputElement | null;
  const pgSizeValue = document.getElementById('pg-size-value');
  const syncPgSizeUi = (): void => {
    const pct = ((sizeScale - SIZE_SCALE_MIN) / (SIZE_SCALE_MAX - SIZE_SCALE_MIN)) * 100;
    if (pgSizeSlider) {
      pgSizeSlider.value = String(sizeScale);
      pgSizeSlider.style.setProperty('--size-pct', `${pct.toFixed(1)}%`);
    }
    if (pgSizeValue) {
      pgSizeValue.textContent = `${sizeScale.toFixed(2)}×`;
    }
  };
  pgSizeSlider?.addEventListener('input', () => {
    sizeScale = clampSizeScale(Number(pgSizeSlider.value));
    playController.setScale(baseScale * sizeScale);
    saveSizeScale(sizeScale);
    syncPgSizeUi();
  });
  syncPgSizeUi();
  let detachPlayController: (() => void) | null = null;
  const syncPlayControllerAttachment = (): void => {
    const shouldAttach = activeView === 'play' && !pickerOpen && !fullscreenActive;
    if (shouldAttach && !detachPlayController) {
      detachPlayController = playController.attach(window);
    } else if (!shouldAttach && detachPlayController) {
      detachPlayController();
      detachPlayController = null;
      playController.drop();
      audio.stopPurr();
    }
  };
  const unwirePlayAudio = wireAudioToController(playController, audio, () => activeCoat);

  const toys = createPlaygroundToys({
    workspaceEl: playViewEl,
    canvasEl: toysCanvas,
    iconsLayerEl: desktopIconsLayer,
    contextMenuEl: desktopCtxMenu,
    controller: playController,
    audio,
    onStatusToast: showToast,
  });

  // Build 12-action Dock with live mini cat canvas thumbnails
  const dockEntries: Array<{
    action: DockAction;
    btn: HTMLButtonElement;
    canvas: HTMLCanvasElement;
  }> = [];

  const drawDockThumb = (
    canvas: HTMLCanvasElement,
    action: DockAction,
    tOverride?: number
  ): void => {
    const ctx = sizeCanvasHiDPI(canvas, 48, 44);
    if (!ctx) return;
    ctx.clearRect(0, 0, 48, 44);
    const pose = getClipPose(action.clip, tOverride ?? action.sampleT, action.heading);
    pose.root.yaw += action.heading;
    drawCat(ctx, pose, {
      x: 24,
      y: 35,
      scale: baseScale * 0.46,
      coat: activeCoat,
      accessory: activeAccessory,
      shadow: false,
      outline: true,
      rim: true,
      fx: false,
    });
  };

  function redrawDockThumbnails(): void {
    for (const entry of dockEntries) {
      drawDockThumb(entry.canvas, entry.action);
    }
  }

  let activeDockClip: ClipName = 'idle';
  const syncDockActive = (clip: ClipName): void => {
    activeDockClip = clip;
    for (const entry of dockEntries) {
      const isAct = entry.action.clip === clip;
      entry.btn.classList.toggle('is-active', isAct);
      entry.btn.setAttribute('aria-pressed', String(isAct));
    }
  };

  for (const action of DOCK_ACTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dock-item';
    btn.setAttribute('aria-label', action.label);

    const wrap = document.createElement('span');
    wrap.className = 'dock-thumb-wrap';

    const oval = document.createElement('span');
    oval.className = 'dock-oval';
    oval.setAttribute('aria-hidden', 'true');

    const canvas = document.createElement('canvas');
    wrap.appendChild(oval);
    wrap.appendChild(canvas);

    const label = document.createElement('span');
    label.className = 'dock-label';
    label.textContent = action.label;

    btn.appendChild(wrap);
    btn.appendChild(label);

    btn.addEventListener('click', () => {
      audio.unlock();
      if (action.clip === 'meow') {
        playController.meow(0.88);
      } else {
        playController.trigger(action.clip);
      }
      syncDockActive(action.clip);
    });

    dockEl.appendChild(btn);
    dockEntries.push({ action, btn, canvas });
  }

  playController.on('state', ({ state }) => {
    if (DOCK_ACTIONS.some((a) => a.clip === state)) {
      syncDockActive(state);
    }
  });
  syncDockActive('idle');

  // Cursor visibility management for Play view
  let pointerInside = false;
  let overInteractive = false;

  const syncPlayCursorClass = (): void => {
    const liveActive = activeView === 'play' && finePointer && pointerInside && !pickerOpen && !fullscreenActive;
    document.documentElement.classList.toggle('live', liveActive);
    cursorCanvas.classList.toggle('is-hidden', activeView !== 'play' || pickerOpen || fullscreenActive);
    cursorDot.classList.toggle('is-visible', activeView === 'play' && pointerInside && !pickerOpen && !fullscreenActive);
  };
  syncPlayCursorUi = (): void => {
    syncPlayControllerAttachment();
    syncPlayCursorClass();
  };
  document.addEventListener('fullscreenchange', () => {
    fullscreenActive = Boolean(document.fullscreenElement);
    syncPlayCursorUi();
  });

  window.addEventListener(
    'pointermove',
    (e) => {
      pointerInside = true;
      overInteractive = isInteractiveTarget(e.target);
      cursorDot.style.setProperty('--cx', `${e.clientX}px`);
      cursorDot.style.setProperty('--cy', `${e.clientY}px`);
      cursorDot.classList.toggle('on-link', overInteractive);
      cursorCanvas.classList.toggle('on-link', overInteractive);
      syncPlayCursorClass();
    },
    { passive: true }
  );

  document.addEventListener('pointerleave', () => {
    pointerInside = false;
    syncPlayCursorClass();
  });

  // ===================== SPRITE SHEET VIEW =====================
  const sheetPlayerCanvas = document.getElementById('sheet-player-canvas') as HTMLCanvasElement;
  const sheetStageBadge = document.getElementById('sheet-stage-badge') as HTMLElement;
  const sheetClipPillsEl = document.getElementById('sheet-clip-pills') as HTMLElement;
  const sheetPrevBtn = document.getElementById('sheet-prev') as HTMLButtonElement;
  const sheetPlayPauseBtn = document.getElementById('sheet-play-pause') as HTMLButtonElement;
  const sheetNextBtn = document.getElementById('sheet-next') as HTMLButtonElement;
  const sheetFrameCounterEl = document.getElementById('sheet-frame-counter') as HTMLElement;
  const sheetScrubInput = document.getElementById('sheet-scrub') as HTMLInputElement;
  const sheetCompassEl = document.getElementById('sheet-compass') as HTMLElement;
  const sheetSpeedPillsEl = document.getElementById('sheet-speed-pills') as HTMLElement;
  const sheetBonesBtn = document.getElementById('sheet-bones-toggle') as HTMLButtonElement;
  const sheetStripsListEl = document.getElementById('sheet-strips-list') as HTMLElement;

  let sheetClip: ClipName = 'walk';
  let sheetPlaying = true;
  let sheetSpeed = 1;
  let sheetDirIdx = 5; // SW default three-quarter angle (-45°)
  let sheetShowBones = false;
  let sheetProgress = 0; // 0..1 normalized within clip

  const clipPillBtns = new Map<ClipName, HTMLButtonElement>();
  const compassBtns: HTMLButtonElement[] = [];
  const speedBtns: HTMLButtonElement[] = [];
  const stripRows = new Map<
    ClipName,
    {
      rowEl: HTMLDivElement;
      frameBtns: HTMLButtonElement[];
      frameCanvases: HTMLCanvasElement[];
      frameCount: number;
    }
  >();

  sheetPrevBtn.innerHTML = prevSvg(15);
  sheetNextBtn.innerHTML = nextSvg(15);
  sheetBonesBtn.innerHTML = `${bonesSvg(15)}<span>Show bones</span>`;

  const getCurrentFrameCount = (): number => Math.max(1, CLIPS[sheetClip].frames);
  const getCurrentFrameIndex = (): number => {
    const count = getCurrentFrameCount();
    const def = CLIPS[sheetClip];
    if (def.loop) {
      return Math.floor(((sheetProgress % 1) + 1) % 1 * count) % count;
    }
    return Math.min(count - 1, Math.round(sheetProgress * (count - 1)));
  };

  let lastSyncedFrameIdx = -1;
  let lastSyncedClip: ClipName | null = null;
  let lastHighlightedStripBtn: HTMLButtonElement | null = null;

  const syncSheetControlsUi = (): void => {
    const def = CLIPS[sheetClip];
    const dir = COMPASS_DIRS[sheetDirIdx];
    const total = getCurrentFrameCount();

    sheetStageBadge.textContent = `${def.label} · ${dir.id}`;
    sheetPlayPauseBtn.innerHTML = sheetPlaying ? pauseSvg(15) : playSvg(15);
    sheetPlayPauseBtn.classList.toggle('is-active', sheetPlaying);
    sheetScrubInput.max = String(Math.max(0, total - 1));

    for (const [id, btn] of clipPillBtns) {
      btn.classList.toggle('is-active', id === sheetClip);
    }

    for (const [id, row] of stripRows) {
      row.rowEl.classList.toggle('is-active', id === sheetClip);
    }
  };

  const syncSheetPlaybackProgress = (force = false): void => {
    const total = getCurrentFrameCount();
    const frameIdx = getCurrentFrameIndex();
    if (!force && frameIdx === lastSyncedFrameIdx && sheetClip === lastSyncedClip) {
      return;
    }

    lastSyncedFrameIdx = frameIdx;
    lastSyncedClip = sheetClip;

    sheetFrameCounterEl.textContent = `${String(frameIdx + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
    sheetScrubInput.value = String(frameIdx);

    const activeRow = stripRows.get(sheetClip);
    const mappedFrame = activeRow
      ? Math.min(
          activeRow.frameCount - 1,
          Math.floor((frameIdx / Math.max(1, total)) * activeRow.frameCount)
        )
      : -1;
    const nextBtn =
      activeRow && mappedFrame >= 0 ? (activeRow.frameBtns[mappedFrame] ?? null) : null;

    if (lastHighlightedStripBtn !== nextBtn) {
      lastHighlightedStripBtn?.classList.remove('is-active');
      nextBtn?.classList.add('is-active');
      lastHighlightedStripBtn = nextBtn;
    }
  };

  const syncSheetTransportUi = (): void => {
    syncSheetControlsUi();
    syncSheetPlaybackProgress(true);
  };

  const selectSheetClip = (clip: ClipName, frameIndex?: number): void => {
    sheetClip = clip;
    const total = getCurrentFrameCount();
    if (frameIndex !== undefined) {
      const clamped = Math.max(0, Math.min(total - 1, frameIndex));
      sheetProgress = CLIPS[clip].loop ? clamped / total : total > 1 ? clamped / (total - 1) : 0;
    } else {
      sheetProgress = 0;
    }
    syncSheetTransportUi();
  };

  // Build 16 clip pills
  for (const clipId of ALL_CLIPS) {
    const def = CLIPS[clipId];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'clip-pill';
    btn.textContent = def.label;
    btn.addEventListener('click', () => {
      selectSheetClip(clipId);
    });
    sheetClipPillsEl.appendChild(btn);
    clipPillBtns.set(clipId, btn);
  }

  // Transport controls
  sheetPlayPauseBtn.addEventListener('click', () => {
    sheetPlaying = !sheetPlaying;
    syncSheetControlsUi();
  });

  const stepSheetFrame = (delta: number): void => {
    sheetPlaying = false;
    const total = getCurrentFrameCount();
    const cur = getCurrentFrameIndex();
    const next = (cur + delta + total) % total;
    selectSheetClip(sheetClip, next);
  };

  sheetPrevBtn.addEventListener('click', () => stepSheetFrame(-1));
  sheetNextBtn.addEventListener('click', () => stepSheetFrame(1));

  sheetScrubInput.addEventListener('input', () => {
    sheetPlaying = false;
    selectSheetClip(sheetClip, Number(sheetScrubInput.value));
  });

  // 8-direction compass dial
  COMPASS_DIRS.forEach((dir, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'compass-btn';
    btn.style.left = `${dir.cxPct}%`;
    btn.style.top = `${dir.cyPct}%`;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-label', `Face ${dir.id}`);
    btn.title = dir.id;
    btn.innerHTML = dirArrowSvg(dir.arrowDeg, 13);
    btn.addEventListener('click', () => {
      sheetDirIdx = idx;
      compassBtns.forEach((b, j) => {
        b.classList.toggle('is-active', j === idx);
        b.setAttribute('aria-checked', String(j === idx));
      });
      syncSheetControlsUi();
      scheduleStripRender();
    });
    sheetCompassEl.appendChild(btn);
    compassBtns.push(btn);
  });
  compassBtns[sheetDirIdx]?.classList.add('is-active');
  compassBtns[sheetDirIdx]?.setAttribute('aria-checked', 'true');

  // Speed selector pills
  SPEEDS.forEach((spd, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'speed-pill';
    btn.textContent = `${spd}×`;
    if (spd === sheetSpeed) btn.classList.add('is-active');
    btn.addEventListener('click', () => {
      sheetSpeed = spd;
      speedBtns.forEach((b, j) => b.classList.toggle('is-active', j === idx));
    });
    sheetSpeedPillsEl.appendChild(btn);
    speedBtns.push(btn);
  });

  // Show bones toggle
  sheetBonesBtn.addEventListener('click', () => {
    sheetShowBones = !sheetShowBones;
    sheetBonesBtn.classList.toggle('is-active', sheetShowBones);
    sheetBonesBtn.setAttribute('aria-pressed', String(sheetShowBones));
    scheduleStripRender();
  });

  // Build All-Clips Strip Grid (all 16 animations)
  for (const clipId of ALL_CLIPS) {
    const def = CLIPS[clipId];
    const rowEl = document.createElement('div');
    rowEl.className = 'strip-row';

    const metaBtn = document.createElement('button');
    metaBtn.type = 'button';
    metaBtn.className = 'strip-row-meta';
    metaBtn.innerHTML = `
      <span class="strip-row-name">${def.label}</span>
      <span class="strip-row-info">${def.frames}f · ${def.duration.toFixed(2)}s</span>
    `;
    metaBtn.addEventListener('click', () => {
      sheetPlaying = true;
      selectSheetClip(clipId, 0);
    });

    const framesWrap = document.createElement('div');
    framesWrap.className = 'strip-frames';

    const displayCount = Math.min(16, Math.max(4, def.frames));
    const frameBtns: HTMLButtonElement[] = [];
    const frameCanvases: HTMLCanvasElement[] = [];

    for (let f = 0; f < displayCount; f++) {
      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className = 'strip-frame-btn';
      const mappedFrameIdx = Math.round((f / Math.max(1, displayCount - 1)) * (def.frames - 1));
      fBtn.title = `${def.label} — Frame ${mappedFrameIdx + 1}`;
      fBtn.setAttribute('aria-label', `${def.label} frame ${mappedFrameIdx + 1}`);

      const fCanvas = document.createElement('canvas');
      const fNum = document.createElement('span');
      fNum.className = 'strip-frame-num';
      fNum.textContent = String(mappedFrameIdx + 1);

      fBtn.appendChild(fCanvas);
      fBtn.appendChild(fNum);
      fBtn.addEventListener('click', () => {
        sheetPlaying = false;
        selectSheetClip(clipId, mappedFrameIdx);
      });

      framesWrap.appendChild(fBtn);
      frameBtns.push(fBtn);
      frameCanvases.push(fCanvas);
    }

    rowEl.appendChild(metaBtn);
    rowEl.appendChild(framesWrap);
    sheetStripsListEl.appendChild(rowEl);
    stripRows.set(clipId, {
      rowEl,
      frameBtns,
      frameCanvases,
      frameCount: displayCount,
    });
  }

  // Incremental batched strip renderer so switching coats/direction never drops frames
  let stripRenderQueue: ClipName[] = [];
  let stripRenderScheduled = false;

  const renderStripRow = (clipId: ClipName): void => {
    const row = stripRows.get(clipId);
    if (!row) return;
    const def = CLIPS[clipId];
    const heading = COMPASS_DIRS[sheetDirIdx].heading;

    for (let i = 0; i < row.frameCount; i++) {
      const t = def.loop
        ? i / row.frameCount
        : row.frameCount > 1
          ? i / (row.frameCount - 1)
          : 0;
      const ctx = sizeCanvasHiDPI(row.frameCanvases[i], 64, 64);
      if (!ctx) continue;
      ctx.clearRect(0, 0, 64, 64);
      const pose = getClipPose(clipId, t, heading);
      pose.root.yaw += heading;
      drawCat(ctx, pose, {
        x: 32,
        y: 48,
        scale: baseScale * 0.58,
        coat: activeCoat,
        accessory: activeAccessory,
        shadow: true,
        outline: true,
        rim: true,
        fx: true,
        debugBones: sheetShowBones,
      });
    }
  };

  function scheduleStripRender(): void {
    stripRenderQueue = [...ALL_CLIPS];
    if (stripRenderScheduled) return;
    stripRenderScheduled = true;

    const drain = (): void => {
      if (stripRenderQueue.length === 0) {
        stripRenderScheduled = false;
        return;
      }
      // Render 2 rows per animation frame for instant responsiveness
      for (let k = 0; k < 2 && stripRenderQueue.length > 0; k++) {
        const nextClip = stripRenderQueue.shift()!;
        renderStripRow(nextClip);
      }
      window.requestAnimationFrame(drain);
    };
    window.requestAnimationFrame(drain);
  }

  syncSheetTransportUi();

  // ===================== SQUARE (1:1) VIEW =====================
  const squareCanvas = document.getElementById('square-canvas') as HTMLCanvasElement;
  const squareBadge = document.getElementById('square-badge') as HTMLElement;
  const squareBottomBar = document.getElementById('square-bottom-bar') as HTMLElement;
  const squareTabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-sq-tab]'));

  let squareMode: SquareMode = 'playground';
  let sqSheetElapsed = 0;
  let sqMechClip: ClipName = 'walk';
  let sqMechElapsed = 0;
  let sqMechHeading = -Math.PI / 4;
  let sqMechBones = true;
  let sqMechOutline = true;
  let sqMechRim = true;
  let sqMechShadow = true;

  const sqController = createCatController({
    x: 260,
    y: 280,
    scale: baseScale * 1.45,
    heading: -Math.PI / 4,
    reducedMotion,
  });
  let sqCentered = false;

  const renderSquareBottomControls = (): void => {
    squareBottomBar.innerHTML = '';

    if (squareMode === 'playground') {
      squareBadge.textContent = '1:1 · PLAYGROUND';
      const group = document.createElement('div');
      group.className = 'square-controls-group';
      const quickClips: ReadonlyArray<{ clip: ClipName; label: string }> = [
        { clip: 'meow', label: 'Meow' },
        { clip: 'purr360', label: 'Purr' },
        { clip: 'pawBoth', label: 'Pounce' },
        { clip: 'roll', label: 'Roll' },
        { clip: 'spinFall', label: 'Spin' },
      ];
      for (const item of quickClips) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'sq-chip';
        chip.textContent = item.label;
        chip.addEventListener('click', () => {
          audio.unlock();
          if (item.clip === 'meow') {
            sqController.meow(0.85);
            playActiveCry(0.85);
          } else {
            sqController.trigger(item.clip);
            if (item.clip === 'purr360') audio.playPurr(1.8);
            if (item.clip === 'pawBoth') audio.playSwat(true);
            if (item.clip === 'spinFall') audio.playDizzy();
          }
        });
        group.appendChild(chip);
      }
      squareBottomBar.appendChild(group);

      const hint = document.createElement('span');
      hint.className = 'square-badge';
      hint.textContent = 'Move · Click · Scroll';
      squareBottomBar.appendChild(hint);
    } else if (squareMode === 'sheet') {
      squareBadge.textContent = '1:1 · 16 CLIPS';
      const hint = document.createElement('span');
      hint.className = 'square-badge';
      hint.textContent = 'All 16 procedural clips animated live in 4×4 grid';
      squareBottomBar.appendChild(hint);
    } else {
      squareBadge.textContent = '1:1 · 3D→2D SDF RIG';
      const leftGroup = document.createElement('div');
      leftGroup.className = 'square-controls-group';

      const mechClips: readonly ClipName[] = ['walk', 'run', 'pawRight', 'stretch', 'purr360'];
      for (const c of mechClips) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `sq-chip${sqMechClip === c ? ' is-active' : ''}`;
        chip.textContent = CLIPS[c].label;
        chip.addEventListener('click', () => {
          sqMechClip = c;
          renderSquareBottomControls();
        });
        leftGroup.appendChild(chip);
      }

      const rightGroup = document.createElement('div');
      rightGroup.className = 'square-controls-group';
      const addToggle = (label: string, active: boolean, toggle: () => void): void => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `sq-chip${active ? ' is-active' : ''}`;
        chip.textContent = label;
        chip.addEventListener('click', () => {
          toggle();
          renderSquareBottomControls();
        });
        rightGroup.appendChild(chip);
      };

      addToggle('Bones', sqMechBones, () => {
        sqMechBones = !sqMechBones;
      });
      addToggle('Outline', sqMechOutline, () => {
        sqMechOutline = !sqMechOutline;
      });
      addToggle('Rim', sqMechRim, () => {
        sqMechRim = !sqMechRim;
      });
      addToggle('Shadow', sqMechShadow, () => {
        sqMechShadow = !sqMechShadow;
      });

      squareBottomBar.appendChild(leftGroup);
      squareBottomBar.appendChild(rightGroup);
    }
  };

  squareTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = (btn.dataset.sqTab as SquareMode | undefined) ?? 'playground';
      squareMode = mode;
      squareTabBtns.forEach((b) => {
        const act = b === btn;
        b.classList.toggle('is-active', act);
        b.setAttribute('aria-selected', String(act));
      });
      renderSquareBottomControls();
    });
  });

  // Pointer interaction inside Square canvas
  squareCanvas.addEventListener('pointermove', (e) => {
    if (activeView !== 'square') return;
    const rect = squareCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (squareMode === 'playground') {
      sqController.pointerMove(x, y, performance.now());
    } else if (squareMode === 'mechanism') {
      const nx = (x / Math.max(1, rect.width)) * 2 - 1;
      sqMechHeading = nx * Math.PI;
    }
  });

  squareCanvas.addEventListener('pointerdown', (e) => {
    if (activeView !== 'square' || squareMode !== 'playground') return;
    audio.unlock();
    const rect = squareCanvas.getBoundingClientRect();
    const side = e.button === 2 ? 'right' : 'left';
    sqController.press(side, e.clientX - rect.left, e.clientY - rect.top, performance.now());
    audio.playSwat(false);
  });

  squareCanvas.addEventListener(
    'wheel',
    (e) => {
      if (activeView !== 'square' || squareMode !== 'playground') return;
      e.preventDefault();
      sqController.scroll(e.deltaX, e.deltaY, performance.now());
    },
    { passive: false }
  );

  renderSquareBottomControls();

  // ===================== VIEW SWITCHING =====================
  const viewTabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view]'));
  const viewSections: Record<PlaygroundView, HTMLElement> = {
    play: playViewEl,
    sheet: document.getElementById('view-sheet') as HTMLElement,
    square: document.getElementById('view-square') as HTMLElement,
  };

  const setActiveView = (view: PlaygroundView): void => {
    activeView = view;
    viewTabBtns.forEach((btn) => {
      const act = btn.dataset.view === view;
      btn.classList.toggle('is-active', act);
      btn.setAttribute('aria-selected', String(act));
    });
    for (const [key, section] of Object.entries(viewSections)) {
      section.classList.toggle('is-active', key === view);
    }

    toys.setActive(view === 'play');
    syncPlayControllerAttachment();
    syncPlayCursorClass();

    if (view === 'sheet') {
      scheduleStripRender();
    }

    if (window.location.hash !== `#${view}`) {
      window.history.replaceState(null, '', `#${view}`);
    }
  };

  viewTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = (btn.dataset.view as PlaygroundView | undefined) ?? 'play';
      setActiveView(next);
    });
  });

  const initialHash = window.location.hash.replace('#', '');
  if (initialHash === 'sheet' || initialHash === 'square' || initialHash === 'play') {
    setActiveView(initialHash);
  } else {
    setActiveView('play');
  }

  // Apply initial coat now that dock & strip grid exist
  applyCoat(activeCoat, false);

  // ===================== KEYBOARD SHORTCUTS =====================
  window.addEventListener('keydown', (e) => {
    if (isEditableElement(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;

    // 1-9 quick switch companions everywhere
    if (e.key >= '1' && e.key <= '9') {
      const idx = Number(e.key) - 1;
      const coat = ORDERED_COATS[idx];
      if (coat) {
        audio.unlock();
        applyCoat(coat, true);
      }
      return;
    }

    if (e.code === 'Space') {
      if (activeView === 'play') {
        e.preventDefault();
        audio.unlock();
        playController.meow(0.9);
      } else if (activeView === 'sheet') {
        e.preventDefault();
        sheetPlaying = !sheetPlaying;
        syncSheetControlsUi();
      } else if (activeView === 'square' && squareMode === 'playground') {
        e.preventDefault();
        audio.unlock();
        sqController.meow(0.9);
        playActiveCry(0.9);
      }
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'c') {
      audio.unlock();
      const idx = ORDERED_COATS.indexOf(activeCoat);
      const next = ORDERED_COATS[(idx + 1) % ORDERED_COATS.length];
      applyCoat(next, true);
    } else if (key === 'h') {
      audio.unlock();
      const idx = ORDERED_ACCESSORIES.indexOf(activeAccessory);
      const next = ORDERED_ACCESSORIES[(idx + 1) % ORDERED_ACCESSORIES.length];
      applyAccessory(next, true);
    } else if (key === 'b') {
      if (activeView === 'play') {
        playShowBones = !playShowBones;
        showToast(playShowBones ? 'Bones overlay on' : 'Bones overlay off');
      } else if (activeView === 'sheet') {
        sheetShowBones = !sheetShowBones;
        sheetBonesBtn.classList.toggle('is-active', sheetShowBones);
        sheetBonesBtn.setAttribute('aria-pressed', String(sheetShowBones));
        scheduleStripRender();
      } else if (activeView === 'square' && squareMode === 'mechanism') {
        sqMechBones = !sqMechBones;
        renderSquareBottomControls();
      }
    } else if (activeView === 'sheet' && e.key === 'ArrowLeft') {
      e.preventDefault();
      stepSheetFrame(-1);
    } else if (activeView === 'sheet' && e.key === 'ArrowRight') {
      e.preventDefault();
      stepSheetFrame(1);
    }
  });

  window.addEventListener('resize', () => {
    playController.setBounds(window.innerWidth, window.innerHeight);
    toys.resize();
  });

  // ===================== MAIN RENDER LOOP =====================
  let lastTime = performance.now();
  let dockAnimClock = 0;
  let rafId = 0;

  const renderPlayView = (dt: number, now: number): void => {
    toys.step(dt);

    const w = window.innerWidth;
    const h = window.innerHeight;
    const ctx = sizeCanvasHiDPI(cursorCanvas, w, h);
    if (ctx) {
      ctx.clearRect(0, 0, w, h);
      const snap = playController.update(dt, now);
      drawCat(ctx, snap.pose, {
        x: snap.x,
        y: snap.y,
        scale: snap.scale,
        coat: activeCoat,
        accessory: activeAccessory,
        shadow: true,
        outline: true,
        rim: true,
        fx: true,
        debugBones: playShowBones,
        viewBounds: [0, 0, w, h],
      });
    }

    // Subtly animate the active dock button thumbnail
    dockAnimClock += dt;
    const activeEntry = dockEntries.find((e) => e.action.clip === activeDockClip);
    if (activeEntry) {
      const def = CLIPS[activeEntry.action.clip];
      const t = (dockAnimClock / Math.max(0.2, def.duration)) % 1;
      drawDockThumb(activeEntry.canvas, activeEntry.action, t);
    }
  };

  const renderSheetView = (dt: number): void => {
    const def = CLIPS[sheetClip];
    if (sheetPlaying) {
      const step = (dt * sheetSpeed) / Math.max(0.05, def.duration);
      sheetProgress = def.loop ? (sheetProgress + step) % 1 : (sheetProgress + step) % 1;
      syncSheetPlaybackProgress();
    }

    const rect = sheetPlayerCanvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const ctx = sizeCanvasHiDPI(sheetPlayerCanvas, rect.width, rect.height);
    if (!ctx) return;

    ctx.clearRect(0, 0, rect.width, rect.height);

    // Subtle crisp drafting crosshair & amber floor pad
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.65;

    ctx.save();
    ctx.strokeStyle = 'rgba(5, 5, 5, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, 16);
    ctx.lineTo(cx, rect.height - 16);
    ctx.moveTo(16, cy);
    ctx.lineTo(rect.width - 16, cy);
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(cx, cy + 4, Math.min(rect.width * 0.28, 92), Math.min(rect.width * 0.11, 36), 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(233, 181, 58, 0.28)';
    ctx.fill();
    ctx.restore();

    const heading = COMPASS_DIRS[sheetDirIdx].heading;
    const pose = getClipPose(sheetClip, sheetProgress, heading);
    pose.root.yaw += heading;
    const scale = baseScale * (Math.min(rect.width, rect.height) / 148);

    drawCat(ctx, pose, {
      x: cx,
      y: cy,
      scale,
      coat: activeCoat,
      accessory: activeAccessory,
      shadow: true,
      outline: true,
      rim: true,
      fx: true,
      debugBones: sheetShowBones,
      viewBounds: [0, 0, rect.width, rect.height],
    });
  };

  const renderSquareView = (dt: number, now: number): void => {
    const rect = squareCanvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const ctx = sizeCanvasHiDPI(squareCanvas, rect.width, rect.height);
    if (!ctx) return;

    ctx.clearRect(0, 0, rect.width, rect.height);

    if (squareMode === 'playground') {
      sqController.setBounds(rect.width, rect.height);
      sqController.setScale(baseScale * (rect.width / 380) * sizeScale);
      if (!sqCentered) {
        sqCentered = true;
        sqController.pointerMove(rect.width * 0.44, rect.height * 0.62, now);
      }

      // Center amber oval mat
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(
        rect.width * 0.5,
        rect.height * 0.58,
        rect.width * 0.28,
        rect.height * 0.11,
        0,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = 'rgba(233, 181, 58, 0.34)';
      ctx.fill();
      ctx.restore();

      const snap = sqController.update(dt, now);
      drawCat(ctx, snap.pose, {
        x: snap.x,
        y: snap.y,
        scale: snap.scale,
        coat: activeCoat,
        accessory: activeAccessory,
        shadow: true,
        outline: true,
        rim: true,
        fx: true,
        viewBounds: [0, 0, rect.width, rect.height],
      });
    } else if (squareMode === 'sheet') {
      sqSheetElapsed += dt;
      const cols = 4;
      const rows = 4;
      const cellW = rect.width / cols;
      const cellH = rect.height / rows;
      const tileScale = baseScale * (Math.min(cellW, cellH) / 132);

      for (let i = 0; i < ALL_CLIPS.length; i++) {
        const clipId = ALL_CLIPS[i];
        const def = CLIPS[clipId];
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x0 = col * cellW;
        const y0 = row * cellH;

        ctx.save();
        ctx.strokeStyle = 'rgba(5, 5, 5, 0.08)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 4, y0 + 4, cellW - 8, cellH - 8);

        ctx.fillStyle = '#4c4c4a';
        ctx.font = '700 10px Figtree, sans-serif';
        ctx.fillText(def.label, x0 + 10, y0 + 18);
        ctx.restore();

        const t = (sqSheetElapsed / Math.max(0.25, def.duration)) % 1;
        const pose = getClipPose(clipId, t, -Math.PI / 4);
        pose.root.yaw += -Math.PI / 4;
        drawCat(ctx, pose, {
          x: x0 + cellW * 0.5,
          y: y0 + cellH * 0.76,
          scale: tileScale,
          coat: activeCoat,
          accessory: activeAccessory,
          shadow: true,
          outline: true,
          rim: true,
          fx: true,
        });
      }
    } else {
      // Mechanism mode: live interactive 3D->2D SDF & IK rig inspection
      const def = CLIPS[sqMechClip];
      sqMechElapsed = (sqMechElapsed + dt * 0.85) % Math.max(0.2, def.duration);
      const t = sqMechElapsed / Math.max(0.2, def.duration);
      const cx = rect.width * 0.5;
      const cy = rect.height * 0.65;

      // Subtle blueprint coordinate grid
      ctx.save();
      ctx.strokeStyle = 'rgba(5, 5, 5, 0.055)';
      ctx.lineWidth = 1;
      const step = 28;
      for (let gx = step; gx < rect.width; gx += step) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, rect.height);
        ctx.stroke();
      }
      for (let gy = step; gy < rect.height; gy += step) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(rect.width, gy);
        ctx.stroke();
      }

      // Ground projection ellipse
      ctx.beginPath();
      ctx.ellipse(cx, cy + 4, rect.width * 0.25, rect.height * 0.1, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(233, 181, 58, 0.7)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.restore();

      const pose = getClipPose(sqMechClip, t, sqMechHeading);
      pose.root.yaw += sqMechHeading;
      drawCat(ctx, pose, {
        x: cx,
        y: cy,
        scale: baseScale * (rect.width / 190),
        coat: activeCoat,
        accessory: activeAccessory,
        shadow: sqMechShadow,
        outline: sqMechOutline,
        rim: sqMechRim,
        fx: true,
        debugBones: sqMechBones,
        viewBounds: [0, 0, rect.width, rect.height],
      });

      // Technical callout tag
      ctx.save();
      ctx.fillStyle = 'rgba(5, 5, 5, 0.58)';
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(
        `2-bone IK · 12-seg spline tail · yaw ${Math.round((sqMechHeading * 180) / Math.PI)}°`,
        14,
        rect.height - 14
      );
      ctx.restore();
    }
  };

  const tick = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    if (activeView === 'play') {
      renderPlayView(dt, now);
    } else {
      const cctx = cursorCanvas.getContext('2d');
      if (cctx) cctx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
      if (activeView === 'sheet') {
        renderSheetView(dt);
      } else {
        renderSquareView(dt, now);
      }
    }

    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(rafId);
    picker?.destroy();
    toys.destroy();
    detachPlayController?.();
    detachPlayController = null;
    unwirePlayAudio();
    audio.dispose();
  });
}

initPlayground();
