import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { AccessoryId, CoatId, DesktopSettings } from './ipc-types';

export const SETTINGS_FILENAME = 'cat-cursor-settings.json';

export const COAT_IDS: readonly CoatId[] = [
  'black',
  'orange',
  'tuxedo',
  'calico',
  'siamese',
  'white',
  'greyTabby',
  'british',
  'ghost',
  'capybara',
  'shiba',
  'corgi',
  'panda',
  'bunny',
  'duck',
  'redPanda',
] as const;

export const ACCESSORY_IDS: readonly AccessoryId[] = [
  'none',
  'tangerine',
  'frogHat',
  'ribbon',
  'bread',
  'crown',
  'sprout',
] as const;

export const DEFAULT_SETTINGS: DesktopSettings = {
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

function isValidCoat(value: unknown): value is CoatId {
  return typeof value === 'string' && (COAT_IDS as readonly string[]).includes(value);
}

function isValidAccessory(value: unknown): value is AccessoryId {
  return typeof value === 'string' && (ACCESSORY_IDS as readonly string[]).includes(value);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function sanitizeSettings(raw: unknown): DesktopSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    coat: isValidCoat(obj.coat) ? obj.coat : DEFAULT_SETTINGS.coat,
    accessory: isValidAccessory(obj.accessory) ? obj.accessory : DEFAULT_SETTINGS.accessory,
    scale: clampNumber(obj.scale, 0.25, 2.5, DEFAULT_SETTINGS.scale),
    soundEnabled: asBoolean(obj.soundEnabled, DEFAULT_SETTINGS.soundEnabled),
    volume: clampNumber(obj.volume, 0, 1, DEFAULT_SETTINGS.volume),
    paused: asBoolean(obj.paused, DEFAULT_SETTINGS.paused),
    hideInFullscreen: asBoolean(obj.hideInFullscreen, DEFAULT_SETTINGS.hideInFullscreen),
    showHotspotDot: asBoolean(obj.showHotspotDot, DEFAULT_SETTINGS.showHotspotDot),
    debugBones: asBoolean(obj.debugBones, DEFAULT_SETTINGS.debugBones),
    launchAtLogin: asBoolean(obj.launchAtLogin, DEFAULT_SETTINGS.launchAtLogin),
  };
}

export function getSettingsPath(): string {
  return path.join(app.getPath('userData'), SETTINGS_FILENAME);
}

export function loadSettings(): DesktopSettings {
  const filePath = getSettingsPath();
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_SETTINGS };
    }
    const rawText = fs.readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(rawText);
    return sanitizeSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: DesktopSettings): DesktopSettings {
  const safe = sanitizeSettings(settings);
  const filePath = getSettingsPath();
  const dir = path.dirname(filePath);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const serialized = `${JSON.stringify(safe, null, 2)}\n`;
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, `${JSON.stringify(safe, null, 2)}\n`, 'utf8');
    } catch {
      // Ignore disk write errors to keep desktop overlay resilient.
    }
  }
  return safe;
}

export function updateSettings(
  current: DesktopSettings,
  patch: Partial<DesktopSettings>,
): DesktopSettings {
  return saveSettings({ ...current, ...patch });
}
