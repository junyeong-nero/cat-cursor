import {
  ACCESSORY_LIST,
  COAT_LIST,
  MEOW_TIMING,
  applyMeowOverlay,
  drawCat,
  getAccessoryStyle,
  getClipPose,
  getCoatStyle,
  type AccessoryId,
  type AccessoryStyle,
  type ClipName,
  type CoatId,
  type CoatStyle,
} from '@cat-cursor/engine';
import type { DesktopSettings } from './ipc-types';

type StudioTab = 'cat' | 'friend' | 'hat';

const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;
const DEFAULT_SCALE = 0.95;
const PREVIEW_HEADING = -Math.PI / 4; // Crisp 3/4 SW view

const HERO_WIDTH = 72;
const HERO_HEIGHT = 72;
const TILE_WIDTH = 84;
const TILE_HEIGHT = 60;

const DEFAULT_STUDIO_SETTINGS: DesktopSettings = {
  coat: 'black',
  accessory: 'none',
  scale: DEFAULT_SCALE,
  soundEnabled: true,
  volume: 0.45,
  paused: false,
  hideInFullscreen: true,
  showHotspotDot: false,
  debugBones: false,
  launchAtLogin: false,
};

const heroBtn = document.getElementById('btn-hero-preview') as HTMLButtonElement | null;
const heroCanvas = document.getElementById('studio-hero-canvas') as HTMLCanvasElement | null;
const nameEl = document.getElementById('studio-name');
const hatPillEl = document.getElementById('studio-hat-pill');
const taglineEl = document.getElementById('studio-tagline');
const hintEl = document.getElementById('studio-hint');
const doneBtn = document.getElementById('btn-done') as HTMLButtonElement | null;

const tabCatBtn = document.getElementById('tab-cat') as HTMLButtonElement | null;
const tabFriendBtn = document.getElementById('tab-friend') as HTMLButtonElement | null;
const tabHatBtn = document.getElementById('tab-hat') as HTMLButtonElement | null;
const gridEl = document.getElementById('studio-grid');

const sizeSlider = document.getElementById('size-range') as HTMLInputElement | null;
const sizeBadge = document.getElementById('size-badge');
const resetSizeBtn = document.getElementById('btn-reset-size') as HTMLButtonElement | null;

const soundToggleBtn = document.getElementById('btn-sound-toggle') as HTMLButtonElement | null;
const volumeSlider = document.getElementById('volume-range') as HTMLInputElement | null;
const volumeBadge = document.getElementById('volume-badge');

const pauseBtn = document.getElementById('btn-pause') as HTMLButtonElement | null;
const cryBtn = document.getElementById('btn-cry') as HTMLButtonElement | null;
const purrBtn = document.getElementById('btn-purr') as HTMLButtonElement | null;
const rollBtn = document.getElementById('btn-roll') as HTMLButtonElement | null;

const bridge = window.catDesktop;

let currentSettings: DesktopSettings = { ...DEFAULT_STUDIO_SETTINGS };
let activeTab: StudioTab = 'cat';
let userPickedAccessory = false;
let isDraggingSize = false;
let isDraggingVolume = false;

interface HeroTrickState {
  clip: 'meow' | 'purr360' | 'roll';
  elapsed: number;
  duration: number;
}

let heroTrick: HeroTrickState | null = null;
let heroTimeSec = 0;
let rafId = 0;
let lastFrameMs = 0;

interface TileEntry {
  kind: 'coat' | 'hat';
  id: CoatId | AccessoryId;
  button: HTMLButtonElement;
  canvas: HTMLCanvasElement;
}

let renderedTiles: TileEntry[] = [];

function getCats(): CoatStyle[] {
  return COAT_LIST.filter((c) => c.category === 'cat');
}

function getFriends(): CoatStyle[] {
  return COAT_LIST.filter((c) => c.category === 'friend');
}

function sizeCanvasHiDPI(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
): CanvasRenderingContext2D | null {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(cssWidth * dpr);
  const targetH = Math.round(cssHeight * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function drawThumbnail(
  canvas: HTMLCanvasElement,
  coat: CoatId,
  accessory: AccessoryId,
): void {
  const ctx = sizeCanvasHiDPI(canvas, TILE_WIDTH, TILE_HEIGHT);
  if (!ctx) return;

  ctx.clearRect(0, 0, TILE_WIDTH, TILE_HEIGHT);
  const pose = getClipPose('idle', 0.18, PREVIEW_HEADING);
  pose.root.yaw += PREVIEW_HEADING;

  drawCat(ctx, pose, {
    x: TILE_WIDTH * 0.5,
    y: TILE_HEIGHT * 0.81,
    scale: 0.62,
    coat,
    accessory,
    shadow: true,
    outline: true,
    rim: true,
    fx: false,
  });
}

function renderHeroFrame(dt: number): void {
  if (!heroCanvas) return;
  const ctx = sizeCanvasHiDPI(heroCanvas, HERO_WIDTH, HERO_HEIGHT);
  if (!ctx) return;

  heroTimeSec += dt;
  ctx.clearRect(0, 0, HERO_WIDTH, HERO_HEIGHT);

  let pose = getClipPose('idle', (heroTimeSec * 0.42) % 1, PREVIEW_HEADING);

  if (heroTrick) {
    heroTrick.elapsed += dt;
    const progress = Math.min(1, heroTrick.elapsed / heroTrick.duration);
    if (heroTrick.clip === 'meow') {
      pose = applyMeowOverlay(pose, progress, 0.9);
    } else if (heroTrick.clip === 'purr360') {
      pose = getClipPose('purr360', progress, PREVIEW_HEADING);
    } else if (heroTrick.clip === 'roll') {
      pose = getClipPose('roll', progress, PREVIEW_HEADING);
    }
    if (heroTrick.elapsed >= heroTrick.duration) {
      heroTrick = null;
    }
  }

  pose.root.yaw += PREVIEW_HEADING;

  drawCat(ctx, pose, {
    x: HERO_WIDTH * 0.5,
    y: HERO_HEIGHT * 0.79,
    scale: 0.75,
    coat: currentSettings.coat,
    accessory: currentSettings.accessory,
    shadow: true,
    outline: true,
    rim: true,
    fx: true,
    viewBounds: [0, 0, HERO_WIDTH, HERO_HEIGHT],
  });
}

function startHeroLoop(): void {
  if (rafId !== 0 || document.hidden) {
    return;
  }
  lastFrameMs = performance.now();
  const tick = (now: number) => {
    if (document.hidden) {
      rafId = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
    lastFrameMs = now;
    renderHeroFrame(dt);
    rafId = window.requestAnimationFrame(tick);
  };
  rafId = window.requestAnimationFrame(tick);
}

function stopHeroLoop(): void {
  if (rafId !== 0) {
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function triggerHeroAnimation(clip: 'meow' | 'purr360' | 'roll'): void {
  const duration =
    clip === 'meow' ? MEOW_TIMING.duration : clip === 'purr360' ? 1.6 : 1.05;
  heroTrick = { clip, elapsed: 0, duration };
  if (document.hidden) {
    renderHeroFrame(0.016);
  }
}

function updateTabLabels(): void {
  if (tabCatBtn) {
    tabCatBtn.textContent = `Cats (${getCats().length})`;
  }
  if (tabFriendBtn) {
    tabFriendBtn.textContent = `Friends (${getFriends().length})`;
  }
  if (tabHatBtn) {
    tabHatBtn.textContent = `Hats (${ACCESSORY_LIST.length})`;
  }
}

function syncTabsUi(): void {
  const map: Array<[HTMLButtonElement | null, StudioTab]> = [
    [tabCatBtn, 'cat'],
    [tabFriendBtn, 'friend'],
    [tabHatBtn, 'hat'],
  ];
  for (const [btn, tab] of map) {
    if (!btn) continue;
    const isAct = tab === activeTab;
    btn.classList.toggle('is-active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  }
}

function syncHeaderUi(): void {
  const coatStyle = getCoatStyle(currentSettings.coat);
  const accStyle = getAccessoryStyle(currentSettings.accessory);

  if (nameEl) {
    nameEl.textContent = coatStyle.label;
  }
  if (taglineEl) {
    taglineEl.textContent = coatStyle.tagline;
  }
  if (hintEl) {
    hintEl.textContent = `Click preview for "${coatStyle.cryWord}"`;
  }
  if (hatPillEl) {
    if (accStyle.id !== 'none') {
      hatPillEl.textContent = accStyle.label;
      hatPillEl.hidden = false;
    } else {
      hatPillEl.hidden = true;
    }
  }
  if (cryBtn) {
    cryBtn.textContent = 'Say Hi!';
    cryBtn.title = `${coatStyle.label}: ${coatStyle.cryWord}`;
  }
}

function syncSizeUi(scale: number): void {
  const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
  const pct = ((clamped - MIN_SCALE) / (MAX_SCALE - MIN_SCALE)) * 100;
  if (sizeSlider) {
    sizeSlider.value = String(clamped);
    sizeSlider.style.setProperty('--pct', `${pct.toFixed(1)}%`);
  }
  if (sizeBadge) {
    sizeBadge.textContent = `${clamped.toFixed(2)}×`;
  }
}

function syncSoundUi(soundEnabled: boolean, volume: number): void {
  const clampedVol = Math.min(1, Math.max(0, volume));
  const pct = Math.round(clampedVol * 100);
  const muted = !soundEnabled || pct === 0;

  if (soundToggleBtn) {
    soundToggleBtn.classList.toggle('is-muted', muted);
    soundToggleBtn.setAttribute('aria-pressed', String(!muted));
    soundToggleBtn.title = muted ? 'Unmute sound effects' : 'Mute sound effects';
  }
  if (volumeSlider) {
    volumeSlider.value = String(pct);
    volumeSlider.style.setProperty('--pct', `${pct}%`);
    volumeSlider.classList.toggle('is-muted', muted);
  }
  if (volumeBadge) {
    volumeBadge.textContent = muted ? 'Muted' : `${pct}%`;
    volumeBadge.classList.toggle('is-muted', muted);
  }
}

function syncPauseUi(paused: boolean): void {
  if (!pauseBtn) return;
  pauseBtn.textContent = paused ? 'Resume' : 'Pause';
  pauseBtn.classList.toggle('is-paused', paused);
  pauseBtn.setAttribute('aria-pressed', String(paused));
}

function syncGridSelectionAndThumbs(): void {
  for (const entry of renderedTiles) {
    if (entry.kind === 'coat') {
      const coatId = entry.id as CoatId;
      const isSelected = currentSettings.coat === coatId;
      entry.button.classList.toggle('is-active', isSelected);
      entry.button.setAttribute('aria-pressed', String(isSelected));
      const coatStyle = getCoatStyle(coatId);
      const previewAccessory: AccessoryId = isSelected
        ? currentSettings.accessory
        : (coatStyle.defaultAccessory ?? 'none');
      drawThumbnail(entry.canvas, coatId, previewAccessory);
    } else {
      const accId = entry.id as AccessoryId;
      const isSelected = currentSettings.accessory === accId;
      entry.button.classList.toggle('is-active', isSelected);
      entry.button.setAttribute('aria-pressed', String(isSelected));
      drawThumbnail(entry.canvas, currentSettings.coat, accId);
    }
  }
}

function buildCoatTile(coatStyle: CoatStyle): TileEntry {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'studio-tile';
  button.title = `${coatStyle.label} — ${coatStyle.tagline}`;

  const canvas = document.createElement('canvas');
  canvas.className = 'tile-canvas';
  canvas.width = TILE_WIDTH;
  canvas.height = TILE_HEIGHT;

  const label = document.createElement('span');
  label.className = 'tile-label';
  label.textContent = coatStyle.label;

  button.append(canvas, label);

  button.addEventListener('click', () => {
    const patch: Partial<DesktopSettings> = { coat: coatStyle.id };
    if (
      coatStyle.id === 'capybara' &&
      !userPickedAccessory &&
      currentSettings.accessory === 'none'
    ) {
      patch.accessory = coatStyle.defaultAccessory ?? 'tangerine';
    }
    applyLocalPatch(patch, true);
  });

  return { kind: 'coat', id: coatStyle.id, button, canvas };
}

function buildHatTile(accStyle: AccessoryStyle): TileEntry {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'studio-tile';
  button.title = `${accStyle.label} — ${accStyle.description}`;

  const canvas = document.createElement('canvas');
  canvas.className = 'tile-canvas';
  canvas.width = TILE_WIDTH;
  canvas.height = TILE_HEIGHT;

  const label = document.createElement('span');
  label.className = 'tile-label';
  label.textContent = accStyle.label;

  button.append(canvas, label);

  button.addEventListener('click', () => {
    userPickedAccessory = true;
    applyLocalPatch({ accessory: accStyle.id }, true);
  });

  return { kind: 'hat', id: accStyle.id, button, canvas };
}

function rebuildGrid(): void {
  if (!gridEl) return;
  gridEl.innerHTML = '';
  renderedTiles = [];

  if (activeTab === 'cat') {
    for (const coat of getCats()) {
      const entry = buildCoatTile(coat);
      renderedTiles.push(entry);
      gridEl.appendChild(entry.button);
    }
  } else if (activeTab === 'friend') {
    for (const coat of getFriends()) {
      const entry = buildCoatTile(coat);
      renderedTiles.push(entry);
      gridEl.appendChild(entry.button);
    }
  } else {
    for (const acc of ACCESSORY_LIST) {
      const entry = buildHatTile(acc);
      renderedTiles.push(entry);
      gridEl.appendChild(entry.button);
    }
  }

  syncGridSelectionAndThumbs();
}

function applyLocalPatch(patch: Partial<DesktopSettings>, commit: boolean): void {
  currentSettings = { ...currentSettings, ...patch };
  syncHeaderUi();
  if (!isDraggingSize) {
    syncSizeUi(currentSettings.scale);
  }
  if (!isDraggingVolume) {
    syncSoundUi(currentSettings.soundEnabled, currentSettings.volume);
  }
  syncPauseUi(currentSettings.paused);
  syncGridSelectionAndThumbs();
  renderHeroFrame(0);
  bridge?.updateSettings(patch, commit);
}

function syncFromSettings(next: DesktopSettings, autoSwitchTab = false): void {
  currentSettings = { ...next };

  if (autoSwitchTab) {
    const coatStyle = getCoatStyle(currentSettings.coat);
    activeTab = coatStyle.category === 'friend' ? 'friend' : 'cat';
    syncTabsUi();
    rebuildGrid();
  } else {
    syncGridSelectionAndThumbs();
  }

  syncHeaderUi();
  if (!isDraggingSize) {
    syncSizeUi(currentSettings.scale);
  }
  if (!isDraggingVolume) {
    syncSoundUi(currentSettings.soundEnabled, currentSettings.volume);
  }
  syncPauseUi(currentSettings.paused);
  renderHeroFrame(0);
}

function triggerStudioTrick(clip: ClipName): void {
  if (clip === 'meow' || clip === 'purr360' || clip === 'roll') {
    triggerHeroAnimation(clip);
  }
  bridge?.triggerTrick(clip);
}

function setActiveTab(tab: StudioTab): void {
  if (tab === activeTab) return;
  activeTab = tab;
  syncTabsUi();
  rebuildGrid();
}

// ── Event Wiring ──

tabCatBtn?.addEventListener('click', () => setActiveTab('cat'));
tabFriendBtn?.addEventListener('click', () => setActiveTab('friend'));
tabHatBtn?.addEventListener('click', () => setActiveTab('hat'));

heroBtn?.addEventListener('click', () => {
  triggerStudioTrick('meow');
});

doneBtn?.addEventListener('click', () => {
  bridge?.closeSizePopup();
});

sizeSlider?.addEventListener('input', () => {
  const next = Number(sizeSlider.value);
  if (!Number.isFinite(next)) return;
  isDraggingSize = true;
  currentSettings = { ...currentSettings, scale: next };
  syncSizeUi(next);
  bridge?.setScale(next, false);
});

sizeSlider?.addEventListener('change', () => {
  const next = Number(sizeSlider.value);
  isDraggingSize = false;
  if (!Number.isFinite(next)) return;
  currentSettings = { ...currentSettings, scale: next };
  syncSizeUi(next);
  bridge?.setScale(next, true);
});

sizeSlider?.addEventListener('dblclick', () => {
  isDraggingSize = false;
  currentSettings = { ...currentSettings, scale: DEFAULT_SCALE };
  syncSizeUi(DEFAULT_SCALE);
  bridge?.setScale(DEFAULT_SCALE, true);
});

resetSizeBtn?.addEventListener('click', () => {
  isDraggingSize = false;
  currentSettings = { ...currentSettings, scale: DEFAULT_SCALE };
  syncSizeUi(DEFAULT_SCALE);
  bridge?.setScale(DEFAULT_SCALE, true);
});

soundToggleBtn?.addEventListener('click', () => {
  const nextEnabled = !currentSettings.soundEnabled;
  const patch: Partial<DesktopSettings> =
    nextEnabled && currentSettings.volume <= 0
      ? { soundEnabled: true, volume: 0.45 }
      : { soundEnabled: nextEnabled };
  applyLocalPatch(patch, true);
});

volumeSlider?.addEventListener('input', () => {
  const pct = Number(volumeSlider.value);
  if (!Number.isFinite(pct)) return;
  isDraggingVolume = true;
  const vol = Math.min(1, Math.max(0, pct / 100));
  const enabled = vol > 0;
  currentSettings = { ...currentSettings, volume: vol, soundEnabled: enabled };
  syncSoundUi(enabled, vol);
  bridge?.updateSettings({ volume: vol, soundEnabled: enabled }, false);
});

volumeSlider?.addEventListener('change', () => {
  const pct = Number(volumeSlider.value);
  isDraggingVolume = false;
  if (!Number.isFinite(pct)) return;
  const vol = Math.min(1, Math.max(0, pct / 100));
  const enabled = vol > 0;
  currentSettings = { ...currentSettings, volume: vol, soundEnabled: enabled };
  syncSoundUi(enabled, vol);
  bridge?.updateSettings({ volume: vol, soundEnabled: enabled }, true);
});

pauseBtn?.addEventListener('click', () => {
  applyLocalPatch({ paused: !currentSettings.paused }, true);
});

cryBtn?.addEventListener('click', () => {
  triggerStudioTrick('meow');
});

purrBtn?.addEventListener('click', () => {
  triggerStudioTrick('purr360');
});

rollBtn?.addEventListener('click', () => {
  triggerStudioTrick('roll');
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    bridge?.closeSizePopup();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopHeroLoop();
  } else {
    startHeroLoop();
  }
});

window.addEventListener('focus', () => {
  startHeroLoop();
});

window.addEventListener('beforeunload', () => {
  stopHeroLoop();
});

// ── Bootstrap ──

updateTabLabels();
syncTabsUi();
rebuildGrid();
syncHeaderUi();
syncSizeUi(currentSettings.scale);
syncSoundUi(currentSettings.soundEnabled, currentSettings.volume);
syncPauseUi(currentSettings.paused);
startHeroLoop();

if (bridge) {
  void bridge.getSettings().then((settings: DesktopSettings) => {
    userPickedAccessory = settings.accessory !== 'none';
    syncFromSettings(settings, true);
  });

  bridge.onSettings((settings: DesktopSettings) => {
    syncFromSettings(settings, false);
    if (!document.hidden) {
      startHeroLoop();
    }
  });
}
