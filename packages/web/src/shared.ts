import {
  ACCESSORY_LIST,
  COAT_LIST,
  createCatController,
  DEFAULT_ACCESSORY,
  DEFAULT_COAT,
  getAccessoryStyle,
  getCoatStyle,
  type AccessoryId,
  type AccessoryStyle,
  type CatAudioEngine,
  type CatControllerInstance,
  type ClipName,
  type CoatId,
  type CoatStyle,
} from '@cat-cursor/engine';

export const ORDERED_COATS: readonly CoatId[] = COAT_LIST.map((c) => c.id);

export const ORDERED_ACCESSORIES: readonly AccessoryId[] = ACCESSORY_LIST.map((a) => a.id);

export const ALL_CLIPS: readonly ClipName[] = [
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
] as const;

const COAT_KEY = 'cat-cursor:coat';
const ACCESSORY_KEY = 'cat-cursor:accessory';
const SOUND_KEY = 'cat-cursor:sound';
const VOLUME_KEY = 'cat-cursor:volume';
const SIZE_KEY = 'cat-cursor:size';

export const SIZE_SCALE_MIN = 0.25;
export const SIZE_SCALE_MAX = 2.5;
export const DEFAULT_SIZE_SCALE = 1.0;

export function clampSizeScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SIZE_SCALE;
  return Math.min(SIZE_SCALE_MAX, Math.max(SIZE_SCALE_MIN, Math.round(value * 20) / 20));
}

export function loadSavedSizeScale(): number {
  try {
    const raw = window.localStorage.getItem(SIZE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampSizeScale(parsed);
    }
  } catch {
    // Ignore storage unavailability
  }
  return DEFAULT_SIZE_SCALE;
}

export function saveSizeScale(scale: number): void {
  try {
    window.localStorage.setItem(SIZE_KEY, String(clampSizeScale(scale)));
  } catch {
    // Ignore storage unavailability
  }
}

let cachedBaseScale: number | null = null;

/**
 * Probes the engine's native default cursor scale once so every showcase,
 * inspector, and thumbnail scales proportionally regardless of engine units.
 */
export function getEngineBaseScale(): number {
  if (cachedBaseScale !== null) return cachedBaseScale;
  const probe = createCatController({ x: 0, y: 0 });
  const snap = probe.update(0, 0);
  const resolved: number =
    typeof snap.scale === 'number' && Number.isFinite(snap.scale) && snap.scale > 0
      ? snap.scale
      : 1;
  cachedBaseScale = resolved;
  return resolved;
}

export function isValidCoat(value: string | null): value is CoatId {
  return value !== null && (ORDERED_COATS as readonly string[]).includes(value);
}

export function loadSavedCoat(): CoatId {
  try {
    const raw = window.localStorage.getItem(COAT_KEY);
    if (isValidCoat(raw)) return raw;
  } catch {
    // Ignore storage unavailability
  }
  return DEFAULT_COAT;
}

export function saveCoat(coat: CoatId): void {
  try {
    window.localStorage.setItem(COAT_KEY, coat);
  } catch {
    // Ignore storage unavailability
  }
}

export function isValidAccessory(value: string | null): value is AccessoryId {
  return value !== null && (ORDERED_ACCESSORIES as readonly string[]).includes(value);
}

export function loadSavedAccessory(): AccessoryId {
  try {
    const raw = window.localStorage.getItem(ACCESSORY_KEY);
    if (isValidAccessory(raw)) return raw;
  } catch {
    // Ignore storage unavailability
  }
  return DEFAULT_ACCESSORY;
}

export function saveAccessory(accessory: AccessoryId): void {
  try {
    window.localStorage.setItem(ACCESSORY_KEY, accessory);
  } catch {
    // Ignore storage unavailability
  }
}

/**
 * Resolves the active accessory when switching companions:
 * - If the newly selected companion has a signature defaultAccessory (e.g. Capybara -> tangerine),
 *   automatically equip it so the UI state stays honest and matches the preview.
 * - If switching away from a companion whose signature defaultAccessory was equipped,
 *   clear back to 'none' unless the user had chosen a different hat.
 */
export function resolveAccessoryForCoatChange(
  nextCoat: CoatId,
  currentAccessory: AccessoryId,
  prevCoat?: CoatId
): AccessoryId {
  const nextDefault = getCoatStyle(nextCoat).defaultAccessory;
  if (nextDefault && nextDefault !== 'none') {
    return nextDefault;
  }
  if (prevCoat && prevCoat !== nextCoat) {
    const prevDefault = getCoatStyle(prevCoat).defaultAccessory;
    if (prevDefault && currentAccessory === prevDefault) {
      return DEFAULT_ACCESSORY;
    }
  }
  return currentAccessory;
}

export function loadSoundEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(SOUND_KEY);
    if (raw !== null) return raw === '1';
  } catch {
    // Ignore
  }
  return true;
}

export function saveSoundEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SOUND_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore
  }
}

export function loadSavedVolume(): number {
  try {
    const raw = window.localStorage.getItem(VOLUME_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return Math.max(0, Math.min(1, parsed));
    }
  } catch {
    // Ignore
  }
  return 0.72;
}

export function saveVolume(volume: number): void {
  try {
    window.localStorage.setItem(VOLUME_KEY, String(Math.max(0, Math.min(1, volume))));
  } catch {
    // Ignore
  }
}

export function getCoatStyles(): CoatStyle[] {
  return ORDERED_COATS.map((id) => getCoatStyle(id));
}

export function getAccessoryStyles(): AccessoryStyle[] {
  return ORDERED_ACCESSORIES.map((id) => getAccessoryStyle(id));
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function isFinePointer(): boolean {
  return typeof window !== 'undefined' &&
    window.matchMedia('(pointer: fine)').matches;
}

export function sizeCanvasHiDPI(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number
): CanvasRenderingContext2D | null {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = Math.max(1, Math.round(cssWidth));
  const h = Math.max(1, Math.round(cssHeight));
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export function wireAudioToController(
  controller: CatControllerInstance,
  audio: CatAudioEngine,
  getCoat?: () => CoatId
): () => void {
  const unsubs: Array<() => void> = [];

  unsubs.push(
    controller.on('hit', ({ side }) => {
      audio.playSwat(side === 'both');
    })
  );

  unsubs.push(
    controller.on('meow', ({ loud }) => {
      const soundKind = getCoatStyle(getCoat?.()).soundKind;
      audio.playCry(soundKind, loud);
    })
  );

  unsubs.push(
    controller.on('step', ({ speed }) => {
      const intensity = Math.max(0.2, Math.min(1, speed / 340));
      audio.playStep(intensity);
    })
  );

  unsubs.push(
    controller.on('state', ({ state, prev }) => {
      if (prev === 'purr360' && state !== 'purr360') {
        audio.stopPurr();
      }
      if (state === 'purr360') {
        audio.playPurr(2.0);
      } else if (state === 'spinFall') {
        audio.playDizzy();
      } else if (state === 'roll') {
        audio.playRoll(1);
      } else if (state === 'wake') {
        audio.playWake();
      }
    })
  );

  return () => {
    for (const unsub of unsubs) unsub();
  };
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'a, button, input, textarea, select, summary, [role="button"], [role="tab"], [data-interactive]'
    )
  );
}
