import * as path from 'path';
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron';
import {
  IPC_CHANNELS,
  type AccessoryId,
  type ClipName,
  type CoatId,
  type DesktopSettings,
  type NativeInputEvent,
  type OverlayBounds,
} from './ipc-types';
import {
  GlobalInputTracker,
  openMacAccessibilitySettings,
  type InputTrackerStatus,
} from './native-hook';
import { COAT_IDS, loadSettings, sanitizeSettings, saveSettings, updateSettings } from './settings';

const STUDIO_POPUP_WIDTH = 424;
const STUDIO_POPUP_HEIGHT = 540;

const COAT_OPTIONS: ReadonlyArray<{ id: CoatId; label: string; category: 'cat' | 'friend' }> = [
  { id: 'black', label: 'Black Cat', category: 'cat' },
  { id: 'orange', label: 'Orange Tabby', category: 'cat' },
  { id: 'tuxedo', label: 'Tuxedo', category: 'cat' },
  { id: 'calico', label: 'Calico', category: 'cat' },
  { id: 'siamese', label: 'Siamese', category: 'cat' },
  { id: 'white', label: 'Odd-Eye White', category: 'cat' },
  { id: 'greyTabby', label: 'Grey Tabby', category: 'cat' },
  { id: 'british', label: 'British Shorthair', category: 'cat' },
  { id: 'ghost', label: 'Ghost Cat', category: 'cat' },
  { id: 'capybara', label: 'Capybara', category: 'friend' },
  { id: 'shiba', label: 'Shiba Inu', category: 'friend' },
  { id: 'corgi', label: 'Corgi', category: 'friend' },
  { id: 'panda', label: 'Giant Panda', category: 'friend' },
  { id: 'bunny', label: 'Lop Bunny', category: 'friend' },
  { id: 'duck', label: 'Yellow Duck', category: 'friend' },
  { id: 'redPanda', label: 'Red Panda', category: 'friend' },
];

const ACCESSORY_OPTIONS: ReadonlyArray<{ id: AccessoryId; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'tangerine', label: 'Tangerine' },
  { id: 'frogHat', label: 'Frog Hat' },
  { id: 'ribbon', label: 'Pink Ribbon' },
  { id: 'bread', label: 'Toast Collar' },
  { id: 'crown', label: 'Golden Crown' },
  { id: 'sprout', label: 'Leaf Sprout' },
];

const VALID_CLIPS: ReadonlySet<ClipName> = new Set<ClipName>([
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
]);

const SIZE_OPTIONS: ReadonlyArray<{ label: string; scale: number }> = [
  { label: 'Micro (0.25×)', scale: 0.25 },
  { label: 'Tiny (0.45×)', scale: 0.45 },
  { label: 'Small (0.7×)', scale: 0.7 },
  { label: 'Medium (0.95×)', scale: 0.95 },
  { label: 'Large (1.25×)', scale: 1.25 },
  { label: 'Jumbo (1.6×)', scale: 1.6 },
];

const VOLUME_OPTIONS: ReadonlyArray<{ label: string; volume: number }> = [
  { label: 'Quiet (20%)', volume: 0.2 },
  { label: 'Soft (45%)', volume: 0.45 },
  { label: 'Medium (70%)', volume: 0.7 },
  { label: 'Loud (100%)', volume: 1.0 },
];

const TRICK_OPTIONS: ReadonlyArray<{ label: string; clip: ClipName; accelerator?: string }> = [
  { label: 'Meow', clip: 'meow', accelerator: 'CommandOrControl+Shift+M' },
  { label: 'Purr 360°', clip: 'purr360' },
  { label: 'Spin & Fall', clip: 'spinFall' },
  { label: 'Roll', clip: 'roll' },
  { label: 'Stretch', clip: 'stretch' },
  { label: 'Nap', clip: 'lieDown' },
];

let overlayWindow: BrowserWindow | null = null;
let sizePopupWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let tracker: GlobalInputTracker | null = null;
let settings: DesktopSettings;
let currentBounds: OverlayBounds = { x: 0, y: 0, width: 1280, height: 800 };
let currentWindowBounds: { x: number; y: number; width: number; height: number } = {
  x: 0,
  y: 0,
  width: 340,
  height: 340,
};
let accessibilityTrusted = process.platform !== 'darwin';
let fullscreenActive = false;

function computeOverlayWindowSize(scale: number): number {
  const safeScale = Number.isFinite(scale) ? scale : 0.95;
  return Math.min(640, Math.max(260, Math.round(safeScale * 260 + 110)));
}

function sdEllipse(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  const dx = (px - cx) / rx;
  const dy = (py - cy) / ry;
  const len = Math.hypot(dx, dy);
  return (len - 1) * Math.min(rx, ry);
}

function sdTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  const e0x = bx - ax;
  const e0y = by - ay;
  const e1x = cx - bx;
  const e1y = cy - by;
  const e2x = ax - cx;
  const e2y = ay - cy;

  const v0x = px - ax;
  const v0y = py - ay;
  const v1x = px - bx;
  const v1y = py - by;
  const v2x = px - cx;
  const v2y = py - cy;

  const t0 = Math.max(0, Math.min(1, (v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y)));
  const t1 = Math.max(0, Math.min(1, (v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y)));
  const t2 = Math.max(0, Math.min(1, (v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y)));

  const pq0x = v0x - e0x * t0;
  const pq0y = v0y - e0y * t0;
  const pq1x = v1x - e1x * t1;
  const pq1y = v1y - e1y * t1;
  const pq2x = v2x - e2x * t2;
  const pq2y = v2y - e2y * t2;

  const s = Math.sign(e0x * e2y - e0y * e2x);
  const d0 = pq0x * pq0x + pq0y * pq0y;
  const d1 = pq1x * pq1x + pq1y * pq1y;
  const d2 = pq2x * pq2x + pq2y * pq2y;
  const minDistSq = Math.min(d0, d1, d2);

  const c0 = s * (v0x * e0y - v0y * e0x);
  const c1 = s * (v1x * e1y - v1y * e1x);
  const c2 = s * (v2x * e2y - v2y * e2x);
  const inside = Math.min(c0, c1, c2);

  return -Math.sqrt(minDistSq) * Math.sign(inside);
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function sampleCatSilhouetteSDF(u: number, v: number): { silhouette: number; cutout: number } {
  const head = sdEllipse(u, v, 0, 0.2, 0.72, 0.57);
  const cheekL = sdEllipse(u, v, -0.34, 0.34, 0.4, 0.34);
  const cheekR = sdEllipse(u, v, 0.34, 0.34, 0.4, 0.34);
  const face = smin(head, Math.min(cheekL, cheekR), 0.14);

  const earL = sdTriangle(u, v, -0.66, 0.12, -0.58, -0.78, -0.14, -0.22) - 0.055;
  const earR = sdTriangle(u, v, 0.66, 0.12, 0.14, -0.22, 0.58, -0.78) - 0.055;
  const silhouette = smin(face, Math.min(earL, earR), 0.07);

  // Almond-shaped eyes carved cleanly from the silhouette.
  const eyeL = sdEllipse(u, v, -0.27, 0.2, 0.115, 0.145);
  const eyeR = sdEllipse(u, v, 0.27, 0.2, 0.115, 0.145);
  const cutout = Math.min(eyeL, eyeR);

  return { silhouette, cutout };
}

function renderCatTrayBitmap(size: number, templateMode: boolean): Buffer {
  const buffer = Buffer.alloc(size * size * 4);
  const samples = 4;
  const invSamples = 1 / (samples * samples);
  const pixelRadius = 1.6 / size;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let fillAcc = 0;
      let rimAcc = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const fx = (px + (sx + 0.5) / samples) / size;
          const fy = (py + (sy + 0.5) / samples) / size;
          const u = fx * 2 - 1;
          const v = fy * 2 - 1;
          const { silhouette, cutout } = sampleCatSilhouetteSDF(u, v);

          const inBody = silhouette <= 0;
          const inEye = cutout <= 0;
          if (inBody && !inEye) {
            fillAcc += 1;
          } else if (!templateMode && silhouette > 0 && silhouette <= pixelRadius) {
            rimAcc += 1;
          }
        }
      }

      const fill = fillAcc * invSamples;
      const rim = rimAcc * invSamples;
      const idx = (py * size + px) * 4;

      if (templateMode) {
        // macOS template image uses alpha channel with black RGB (invariant to RGBA/BGRA).
        buffer[idx] = 0;
        buffer[idx + 1] = 0;
        buffer[idx + 2] = 0;
        buffer[idx + 3] = Math.round(fill * 255);
      } else {
        // Cross-platform high-contrast monochrome icon (R=G=B is invariant to RGBA/BGRA).
        // Electron createFromBitmap expects premultiplied alpha.
        const alpha = Math.min(1, fill + rim * 0.85);
        const lum = alpha > 0 ? Math.round((fill * 246 + rim * 24) / (fill + rim + 1e-6)) : 0;
        const premul = Math.round(lum * alpha);
        buffer[idx] = premul;
        buffer[idx + 1] = premul;
        buffer[idx + 2] = premul;
        buffer[idx + 3] = Math.round(alpha * 255);
      }
    }
  }

  return buffer;
}

function createCatTrayIcon(): NativeImage {
  const isMac = process.platform === 'darwin';
  const buf16 = renderCatTrayBitmap(16, isMac);
  const buf32 = renderCatTrayBitmap(32, isMac);

  const img16 = nativeImage.createFromBitmap(buf16, {
    width: 16,
    height: 16,
    scaleFactor: 1.0,
  });
  const img32 = nativeImage.createFromBitmap(buf32, {
    width: 32,
    height: 32,
    scaleFactor: 2.0,
  });

  img16.addRepresentation({
    scaleFactor: 2.0,
    width: 16,
    height: 16,
    buffer: img32.toPNG(),
  });

  if (isMac) {
    img16.setTemplateImage(true);
  }
  return img16;
}

function getVirtualDesktopBounds(): OverlayBounds {
  const displays = screen.getAllDisplays();
  if (displays.length === 0) {
    return { x: 0, y: 0, width: 1280, height: 800 };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const display of displays) {
    const { x, y, width, height } = display.bounds;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + width > maxX) maxX = x + width;
    if (y + height > maxY) maxY = y + height;
  }

  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

function sendToOverlay<T>(channel: string, payload: T): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }
  overlayWindow.webContents.send(channel, payload);
}

function sendToSizePopup<T>(channel: string, payload: T): void {
  if (!sizePopupWindow || sizePopupWindow.isDestroyed()) {
    return;
  }
  sizePopupWindow.webContents.send(channel, payload);
}

function readWindowContentBounds(win: BrowserWindow): OverlayBounds {
  const b = win.getContentBounds();
  return {
    x: Math.round(b.x),
    y: Math.round(b.y),
    width: Math.max(1, Math.round(b.width)),
    height: Math.max(1, Math.round(b.height)),
  };
}

function buildCombinedBounds(): OverlayBounds {
  return {
    ...currentBounds,
    window: { ...currentWindowBounds },
  };
}

function syncContentBoundsForWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) {
    return;
  }
  currentWindowBounds = readWindowContentBounds(win);
  win.webContents.send(IPC_CHANNELS.BOUNDS, buildCombinedBounds());
}

function syncOverlayBounds(): void {
  currentBounds = getVirtualDesktopBounds();
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    syncContentBoundsForWindow(overlayWindow);
  }
}

function applyLoginItemSetting(enabled: boolean): void {
  try {
    if (!app.isPackaged) {
      // Avoid registering bare dev Electron.app (without app path) as a broken macOS login item.
      if (!enabled) {
        app.setLoginItemSettings({ openAtLogin: false });
      }
      return;
    }
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: true,
    });
  } catch {
    // Some Linux desktop environments or unpackaged dev runs ignore login item settings.
  }
}

function applySettingsPatch(patch: Partial<DesktopSettings>): void {
  const prevLogin = settings.launchAtLogin;
  settings = updateSettings(settings, patch);

  if (settings.launchAtLogin !== prevLogin) {
    applyLoginItemSetting(settings.launchAtLogin);
  }

  sendToOverlay(IPC_CHANNELS.SETTINGS, settings);
  sendToSizePopup(IPC_CHANNELS.SETTINGS, settings);
  rebuildTrayMenu();
}

function triggerTrick(clip: ClipName): void {
  if (settings.paused) {
    applySettingsPatch({ paused: false });
  }
  if (clip === 'meow') {
    sendToOverlay(IPC_CHANNELS.MEOW, 0.95);
    return;
  }
  sendToOverlay(IPC_CHANNELS.TRICK, clip);
}

function cycleCoat(): void {
  const idx = COAT_IDS.indexOf(settings.coat);
  const nextCoat = COAT_IDS[(idx + 1) % COAT_IDS.length];
  applySettingsPatch({ coat: nextCoat });
}

function createOverlayWindow(): BrowserWindow {
  currentBounds = getVirtualDesktopBounds();
  const winSize = computeOverlayWindowSize(settings.scale);
  const cursor = screen.getCursorScreenPoint();
  const initX = Math.round(cursor.x - winSize / 2);
  const initY = Math.round(cursor.y - winSize / 2);

  const win = new BrowserWindow({
    x: initX,
    y: initY,
    width: winSize,
    height: winSize,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    focusable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  currentWindowBounds = readWindowContentBounds(win);

  win.webContents.on('did-finish-load', () => {
    currentBounds = getVirtualDesktopBounds();
    currentWindowBounds = readWindowContentBounds(win);
    win.webContents.send(IPC_CHANNELS.BOUNDS, buildCombinedBounds());
    win.webContents.send(IPC_CHANNELS.SETTINGS, settings);
    win.webContents.send(IPC_CHANNELS.INPUT, {
      type: 'fullscreen',
      active: fullscreenActive,
      timestamp: Date.now(),
    } satisfies NativeInputEvent);
  });

  const rendererHtmlPath = path.resolve(__dirname, '..', 'renderer-dist', 'renderer.html');
  void win.loadFile(rendererHtmlPath);

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.showInactive();
    }
  });

  return win;
}

function positionSizePopup(win: BrowserWindow): void {
  const popupW = STUDIO_POPUP_WIDTH;
  const popupH = STUDIO_POPUP_HEIGHT;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const work = display.workArea;

  let targetX = work.x + work.width - popupW - 18;
  let targetY = work.y + 12;

  if (tray) {
    const tb = tray.getBounds();
    if (tb.width > 0 && tb.height > 0) {
      targetX = Math.round(tb.x + tb.width / 2 - popupW / 2);
      targetY = tb.y < work.y + work.height / 2 ? tb.y + tb.height + 6 : tb.y - popupH - 6;
    }
  }

  const clampedX = Math.max(work.x + 8, Math.min(work.x + work.width - popupW - 8, targetX));
  const clampedY = Math.max(work.y + 8, Math.min(work.y + work.height - popupH - 8, targetY));
  win.setBounds({ x: clampedX, y: clampedY, width: popupW, height: popupH });
}

function closeSizePopupWindow(): void {
  if (!sizePopupWindow || sizePopupWindow.isDestroyed()) {
    sizePopupWindow = null;
    return;
  }
  const popup = sizePopupWindow;
  sizePopupWindow = null;
  settings = saveSettings(settings);
  rebuildTrayMenu();
  // Destroy instead of hiding so the studio renderer process (~40MB RAM) is immediately freed.
  popup.destroy();
}

function openSizePopup(): void {
  if (sizePopupWindow && !sizePopupWindow.isDestroyed()) {
    closeSizePopupWindow();
    return;
  }

  const popup = new BrowserWindow({
    title: 'Companion Studio',
    width: STUDIO_POPUP_WIDTH,
    height: STUDIO_POPUP_HEIGHT,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  popup.setAlwaysOnTop(true, 'pop-up-menu', 2);
  popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  popup.webContents.on('will-navigate', (e) => e.preventDefault());

  popup.on('blur', () => {
    closeSizePopupWindow();
  });

  popup.on('closed', () => {
    if (sizePopupWindow === popup) {
      sizePopupWindow = null;
    }
  });

  popup.webContents.on('did-finish-load', () => {
    sendToSizePopup(IPC_CHANNELS.SETTINGS, settings);
  });

  const popupHtmlPath = path.resolve(__dirname, '..', 'renderer-dist', 'size-popup.html');
  void popup.loadFile(popupHtmlPath);

  popup.once('ready-to-show', () => {
    if (!popup.isDestroyed()) {
      positionSizePopup(popup);
      popup.show();
      popup.focus();
    }
  });

  sizePopupWindow = popup;
}

function rebuildTrayMenu(): void {
  if (!tray) {
    return;
  }

  const catCoatMenu: MenuItemConstructorOptions[] = COAT_OPTIONS.filter(
    (option) => option.category === 'cat',
  ).map((option) => ({
    label: option.label,
    type: 'radio',
    checked: settings.coat === option.id,
    click: () => applySettingsPatch({ coat: option.id }),
  }));

  const friendCoatMenu: MenuItemConstructorOptions[] = COAT_OPTIONS.filter(
    (option) => option.category === 'friend',
  ).map((option) => ({
    label: option.label,
    type: 'radio',
    checked: settings.coat === option.id,
    click: () =>
      applySettingsPatch(
        option.id === 'capybara' && settings.accessory === 'none'
          ? { coat: option.id, accessory: 'tangerine' }
          : { coat: option.id },
      ),
  }));

  const accessoryMenu: MenuItemConstructorOptions[] = ACCESSORY_OPTIONS.map((option) => ({
    label: option.label,
    type: 'radio',
    checked: settings.accessory === option.id,
    click: () => applySettingsPatch({ accessory: option.id }),
  }));

  const sizeMenu: MenuItemConstructorOptions[] = [
    {
      label: `Open Companion Studio… (${settings.scale.toFixed(2)}×)`,
      accelerator: 'CommandOrControl+Shift+S',
      click: () => openSizePopup(),
    },
    { type: 'separator' },
    ...SIZE_OPTIONS.map<MenuItemConstructorOptions>((option) => ({
      label: option.label,
      type: 'radio',
      checked: Math.abs(settings.scale - option.scale) < 0.05,
      click: () => applySettingsPatch({ scale: option.scale }),
    })),
  ];

  const volumeMenu: MenuItemConstructorOptions[] = VOLUME_OPTIONS.map((option) => ({
    label: option.label,
    type: 'radio',
    checked: Math.abs(settings.volume - option.volume) < 0.08,
    click: () => applySettingsPatch({ volume: option.volume, soundEnabled: true }),
  }));

  const trickMenu: MenuItemConstructorOptions[] = TRICK_OPTIONS.map((option) => ({
    label: option.label,
    accelerator: option.accelerator,
    click: () => triggerTrick(option.clip),
  }));

  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Customize Companion & Size…',
      accelerator: 'CommandOrControl+Shift+K',
      click: () => openSizePopup(),
    },
    { type: 'separator' },
    {
      label: settings.paused ? 'Resume Companion' : 'Pause Companion',
      accelerator: 'CommandOrControl+Shift+P',
      click: () => applySettingsPatch({ paused: !settings.paused }),
    },
    {
      label: 'Auto-Hide in Fullscreen',
      type: 'checkbox',
      checked: settings.hideInFullscreen,
      click: (item) => applySettingsPatch({ hideInFullscreen: item.checked }),
    },
    { type: 'separator' },
    {
      label: 'Cats',
      submenu: catCoatMenu,
    },
    {
      label: 'Animal Friends',
      submenu: friendCoatMenu,
    },
    {
      label: 'Hat / Accessory',
      submenu: accessoryMenu,
    },
    {
      label: `Size (${settings.scale.toFixed(2)}×)`,
      submenu: sizeMenu,
    },
    { type: 'separator' },
    {
      label: 'Sound Effects',
      type: 'checkbox',
      checked: settings.soundEnabled,
      click: (item) => applySettingsPatch({ soundEnabled: item.checked }),
    },
    {
      label: 'Volume',
      submenu: volumeMenu,
    },
    { type: 'separator' },
    {
      label: 'Show Pointer Dot',
      type: 'checkbox',
      checked: settings.showHotspotDot,
      click: (item) => applySettingsPatch({ showHotspotDot: item.checked }),
    },
    {
      label: 'Show Skeleton Bones',
      type: 'checkbox',
      checked: settings.debugBones,
      click: (item) => applySettingsPatch({ debugBones: item.checked }),
    },
    {
      label: 'Trigger Trick',
      submenu: trickMenu,
    },
    { type: 'separator' },
  ];

  if (process.platform === 'darwin') {
    template.push({
      label: accessibilityTrusted
        ? 'Accessibility: Granted (Click & Scroll Active)'
        : 'Accessibility: Limited — Enable in System Settings…',
      click: () => openMacAccessibilitySettings(),
    });
    template.push({ type: 'separator' });
  }

  template.push(
    {
      label: 'Launch at Login',
      type: 'checkbox',
      checked: settings.launchAtLogin,
      click: (item) => applySettingsPatch({ launchAtLogin: item.checked }),
    },
    { type: 'separator' },
    {
      label: 'Quit Cat Cursor',
      role: 'quit',
    },
  );

  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip(settings.paused ? 'Cat Cursor (Paused)' : 'Cat Cursor');
}

function registerGlobalShortcuts(): void {
  globalShortcut.register('CommandOrControl+Shift+M', () => {
    triggerTrick('meow');
  });
  globalShortcut.register('CommandOrControl+Shift+P', () => {
    applySettingsPatch({ paused: !settings.paused });
  });
  globalShortcut.register('CommandOrControl+Shift+C', () => {
    cycleCoat();
  });
  globalShortcut.register('CommandOrControl+Shift+S', () => {
    openSizePopup();
  });
  globalShortcut.register('CommandOrControl+Shift+K', () => {
    openSizePopup();
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, () => settings);
  ipcMain.handle(IPC_CHANNELS.GET_BOUNDS, () => {
    currentBounds = getVirtualDesktopBounds();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      currentWindowBounds = readWindowContentBounds(overlayWindow);
    }
    return buildCombinedBounds();
  });
  ipcMain.on(
    IPC_CHANNELS.RECENTER_OVERLAY,
    (event, payload: { x?: number; y?: number; size?: number }) => {
      if (
        !overlayWindow ||
        overlayWindow.isDestroyed() ||
        !payload ||
        typeof payload.x !== 'number' ||
        typeof payload.y !== 'number' ||
        typeof payload.size !== 'number' ||
        !Number.isFinite(payload.x) ||
        !Number.isFinite(payload.y) ||
        !Number.isFinite(payload.size)
      ) {
        event.returnValue = currentWindowBounds;
        return;
      }

      const winSize = Math.min(680, Math.max(240, Math.round(payload.size)));
      const targetX = Math.round(payload.x);
      const targetY = Math.round(payload.y);
      const cur = overlayWindow.getBounds();

      // Prefer setPosition when dimensions match to avoid GPU IOSurface reallocation.
      if (cur.width !== winSize || cur.height !== winSize) {
        overlayWindow.setBounds({ x: targetX, y: targetY, width: winSize, height: winSize });
      } else if (cur.x !== targetX || cur.y !== targetY) {
        overlayWindow.setPosition(targetX, targetY);
      }

      currentWindowBounds = readWindowContentBounds(overlayWindow);
      event.returnValue = currentWindowBounds;
    },
  );
  ipcMain.on(IPC_CHANNELS.SET_SCALE, (_event, payload: { scale?: number; commit?: boolean }) => {
    if (!payload || typeof payload.scale !== 'number' || !Number.isFinite(payload.scale)) {
      return;
    }
    const next = sanitizeSettings({ ...settings, scale: payload.scale });
    settings = payload.commit ? saveSettings(next) : next;
    sendToOverlay(IPC_CHANNELS.SETTINGS, settings);
    if (payload.commit) {
      sendToSizePopup(IPC_CHANNELS.SETTINGS, settings);
      rebuildTrayMenu();
    }
  });
  ipcMain.on(
    IPC_CHANNELS.UPDATE_SETTINGS,
    (_event, payload: { patch?: Partial<DesktopSettings>; commit?: boolean }) => {
      if (!payload || !payload.patch || typeof payload.patch !== 'object') {
        return;
      }
      const prevLogin = settings.launchAtLogin;
      const shouldCommit = payload.commit !== false;
      const next = sanitizeSettings({ ...settings, ...payload.patch });
      settings = shouldCommit ? saveSettings(next) : next;

      if (settings.launchAtLogin !== prevLogin) {
        applyLoginItemSetting(settings.launchAtLogin);
      }

      sendToOverlay(IPC_CHANNELS.SETTINGS, settings);
      if (shouldCommit) {
        sendToSizePopup(IPC_CHANNELS.SETTINGS, settings);
        rebuildTrayMenu();
      }
    },
  );
  ipcMain.on(IPC_CHANNELS.TRIGGER_TRICK, (_event, clip: unknown) => {
    if (typeof clip === 'string' && VALID_CLIPS.has(clip as ClipName)) {
      triggerTrick(clip as ClipName);
    }
  });
  ipcMain.on(IPC_CHANNELS.CLOSE_SIZE_POPUP, () => {
    closeSizePopupWindow();
  });
}

function startInputTracking(): void {
  tracker = new GlobalInputTracker();
  accessibilityTrusted = tracker.isTrusted();

  tracker.on('input', (event: NativeInputEvent) => {
    if (event.type === 'fullscreen') {
      fullscreenActive = event.active;
    }
    sendToOverlay(IPC_CHANNELS.INPUT, event);
  });

  tracker.on('status', (status: InputTrackerStatus) => {
    accessibilityTrusted = status.trusted;
    rebuildTrayMenu();
  });

  tracker.start();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.showInactive();
    }
  });

  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=64');
  app.commandLine.appendSwitch('disable-http-cache');
  app.commandLine.appendSwitch('disable-background-networking');

  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      app.dock?.hide();
    }

    settings = loadSettings();
    applyLoginItemSetting(settings.launchAtLogin);

    registerIpcHandlers();
    overlayWindow = createOverlayWindow();

    tray = new Tray(createCatTrayIcon());
    rebuildTrayMenu();

    screen.on('display-added', syncOverlayBounds);
    screen.on('display-removed', syncOverlayBounds);
    screen.on('display-metrics-changed', syncOverlayBounds);

    registerGlobalShortcuts();
    startInputTracking();
  });

  app.on('window-all-closed', () => {
    // Keep tray app alive; quit explicitly via Tray menu.
  });

  app.on('before-quit', () => {
    if (sizePopupWindow && !sizePopupWindow.isDestroyed()) {
      sizePopupWindow.destroy();
    }
    sizePopupWindow = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.destroy();
    }
    overlayWindow = null;
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    tracker?.stop();
    tracker = null;
    tray?.destroy();
    tray = null;
  });
}
