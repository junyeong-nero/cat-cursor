import { contextBridge, ipcRenderer } from 'electron';
import type {
  CatDesktopBridge,
  ClipName,
  DesktopSettings,
  NativeInputEvent,
  OverlayBounds,
} from './ipc-types';

// Inlined so sandboxed preload requires zero relative CommonJS modules at runtime.
const IPC_CHANNELS = {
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

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const bridge: CatDesktopBridge = {
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.GET_SETTINGS) as Promise<DesktopSettings>,
  getBounds: () => ipcRenderer.invoke(IPC_CHANNELS.GET_BOUNDS) as Promise<OverlayBounds>,
  onInput: (listener) => subscribe<NativeInputEvent>(IPC_CHANNELS.INPUT, listener),
  onSettings: (listener) => subscribe<DesktopSettings>(IPC_CHANNELS.SETTINGS, listener),
  onBounds: (listener) => subscribe<OverlayBounds>(IPC_CHANNELS.BOUNDS, listener),
  onTrick: (listener) => subscribe<ClipName>(IPC_CHANNELS.TRICK, listener),
  onMeow: (listener) => subscribe<number | undefined>(IPC_CHANNELS.MEOW, listener),
  setScale: (scale, commit = false) => {
    ipcRenderer.send(IPC_CHANNELS.SET_SCALE, { scale, commit });
  },
  updateSettings: (patch, commit = true) => {
    ipcRenderer.send(IPC_CHANNELS.UPDATE_SETTINGS, { patch, commit });
  },
  triggerTrick: (clip) => {
    ipcRenderer.send(IPC_CHANNELS.TRIGGER_TRICK, clip);
  },
  closeSizePopup: () => {
    ipcRenderer.send(IPC_CHANNELS.CLOSE_SIZE_POPUP);
  },
  recenterOverlay: (x, y, size) =>
    ipcRenderer.sendSync(IPC_CHANNELS.RECENTER_OVERLAY, { x, y, size }) as {
      x: number;
      y: number;
      width: number;
      height: number;
    } | null,
};

contextBridge.exposeInMainWorld('catDesktop', bridge);
