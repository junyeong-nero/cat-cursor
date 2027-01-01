export type CoatId =
  | 'black'
  | 'orange'
  | 'tuxedo'
  | 'calico'
  | 'siamese'
  | 'white'
  | 'greyTabby'
  | 'british'
  | 'ghost'
  | 'capybara'
  | 'shiba'
  | 'corgi'
  | 'panda'
  | 'bunny'
  | 'duck'
  | 'redPanda';

export type AccessoryId =
  | 'none'
  | 'tangerine'
  | 'frogHat'
  | 'ribbon'
  | 'bread'
  | 'crown'
  | 'sprout';

export type ClipName =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sit'
  | 'loading'
  | 'lieDown'
  | 'sleep'
  | 'wake'
  | 'pawLeft'
  | 'pawRight'
  | 'pawBoth'
  | 'spinFall'
  | 'purr360'
  | 'stretch'
  | 'meow'
  | 'roll';

export interface DesktopSettings {
  coat: CoatId;
  accessory: AccessoryId;
  scale: number;
  soundEnabled: boolean;
  volume: number;
  paused: boolean;
  hideInFullscreen: boolean;
  showHotspotDot: boolean;
  debugBones: boolean;
  launchAtLogin: boolean;
}

export interface OverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Actual floating sprite overlay window bounds in global screen coordinates (optional). */
  window?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export type MouseButton = 'left' | 'right' | 'other';

export type VolumeKeyDirection = 'up' | 'down' | 'mute';

export type InputTrackingMode = 'cg-tap' | 'polling';

export type NativeInputEvent =
  | {
      type: 'move';
      x: number;
      y: number;
      timestamp?: number;
    }
  | {
      type: 'down';
      button: MouseButton;
      x: number;
      y: number;
      timestamp?: number;
    }
  | {
      type: 'scroll';
      dx: number;
      dy: number;
      x?: number;
      y?: number;
      timestamp?: number;
    }
  | {
      type: 'volumeKey';
      direction: VolumeKeyDirection;
      timestamp?: number;
    }
  | {
      type: 'status';
      trusted: boolean;
      mode?: InputTrackingMode;
    }
  | {
      type: 'fullscreen';
      active: boolean;
      timestamp?: number;
    };

export const IPC_CHANNELS = {
  GET_SETTINGS: 'cat-desktop:get-settings',
  GET_BOUNDS: 'cat-desktop:get-bounds',
  INPUT: 'cat-desktop:input',
  SETTINGS: 'cat-desktop:settings',
  BOUNDS: 'cat-desktop:bounds',
  TRICK: 'cat-desktop:trick',
  MEOW: 'cat-desktop:meow',
  SET_SCALE: 'cat-desktop:set-scale',
  UPDATE_SETTINGS: 'cat-desktop:update-settings',
  TRIGGER_TRICK: 'cat-desktop:trigger-trick',
  CLOSE_SIZE_POPUP: 'cat-desktop:close-size-popup',
  RECENTER_OVERLAY: 'cat-desktop:recenter-overlay',
} as const;

export interface CatDesktopBridge {
  readonly platform: string;
  getSettings: () => Promise<DesktopSettings>;
  getBounds: () => Promise<OverlayBounds>;
  onInput: (listener: (event: NativeInputEvent) => void) => () => void;
  onSettings: (listener: (settings: DesktopSettings) => void) => () => void;
  onBounds: (listener: (bounds: OverlayBounds) => void) => () => void;
  onTrick: (listener: (clip: ClipName) => void) => () => void;
  onMeow: (listener: (loudness?: number) => void) => () => void;
  setScale: (scale: number, commit?: boolean) => void;
  updateSettings: (patch: Partial<DesktopSettings>, commit?: boolean) => void;
  triggerTrick: (clip: ClipName) => void;
  closeSizePopup: () => void;
  recenterOverlay?: (x: number, y: number, size: number) => {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
}

declare global {
  interface Window {
    catDesktop?: CatDesktopBridge;
  }
}
