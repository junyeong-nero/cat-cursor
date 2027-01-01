import { ChildProcess, spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { app, screen, shell, systemPreferences } from 'electron';
import type {
  InputTrackingMode,
  MouseButton,
  NativeInputEvent,
  VolumeKeyDirection,
} from './ipc-types';

const POLL_INTERVAL_MS = Math.round(1000 / 60);
const MOVE_DEDUP_EPSILON = 0.25;

export interface InputTrackerStatus {
  trusted: boolean;
  mode: InputTrackingMode;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isMouseButton(value: unknown): value is MouseButton {
  return value === 'left' || value === 'right' || value === 'other';
}

function isVolumeDirection(value: unknown): value is VolumeKeyDirection {
  return value === 'up' || value === 'down' || value === 'mute';
}

export function parseHelperLine(line: string): NativeInputEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const now = Date.now();

  switch (obj.type) {
    case 'move':
      if (isFiniteNumber(obj.x) && isFiniteNumber(obj.y)) {
        return { type: 'move', x: obj.x, y: obj.y, timestamp: now };
      }
      return null;

    case 'down':
      if (isMouseButton(obj.button) && isFiniteNumber(obj.x) && isFiniteNumber(obj.y)) {
        return {
          type: 'down',
          button: obj.button,
          x: obj.x,
          y: obj.y,
          timestamp: now,
        };
      }
      return null;

    case 'scroll':
      if (isFiniteNumber(obj.dx) && isFiniteNumber(obj.dy)) {
        return {
          type: 'scroll',
          dx: obj.dx,
          dy: obj.dy,
          x: isFiniteNumber(obj.x) ? obj.x : undefined,
          y: isFiniteNumber(obj.y) ? obj.y : undefined,
          timestamp: now,
        };
      }
      return null;

    case 'volumeKey':
      if (isVolumeDirection(obj.direction)) {
        return { type: 'volumeKey', direction: obj.direction, timestamp: now };
      }
      return null;

    case 'status':
      if (typeof obj.trusted === 'boolean') {
        return {
          type: 'status',
          trusted: obj.trusted,
          mode: obj.trusted ? 'cg-tap' : 'polling',
        };
      }
      return null;

    case 'fullscreen':
      if (typeof obj.active === 'boolean') {
        return {
          type: 'fullscreen',
          active: obj.active,
          timestamp: now,
        };
      }
      return null;

    default:
      return null;
  }
}

export function resolveMacHelperBinary(): string | null {
  const candidates: string[] = [];

  if (app.isPackaged && typeof process.resourcesPath === 'string') {
    candidates.push(
      path.join(process.resourcesPath, 'app.asar.unpacked', 'native', 'bin', 'macos-input-helper'),
      path.join(process.resourcesPath, 'native', 'bin', 'macos-input-helper'),
    );
  }

  candidates.push(
    path.resolve(__dirname, '..', 'native', 'bin', 'macos-input-helper'),
    path.resolve(app.getAppPath(), 'native', 'bin', 'macos-input-helper'),
  );

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Try next candidate path.
    }
  }
  return null;
}

export function openMacAccessibilitySettings(): void {
  if (process.platform !== 'darwin') {
    return;
  }
  // Prompt macOS TCC so "Cat Cursor" is automatically added to Privacy & Security -> Accessibility.
  try {
    if (typeof systemPreferences.isTrustedAccessibilityClient === 'function') {
      systemPreferences.isTrustedAccessibilityClient(true);
    }
  } catch {
    // Ignore if unavailable.
  }
  void shell
    .openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    )
    .catch(() => {
      // Ignore failures if System Settings cannot be opened.
    });
}

export class GlobalInputTracker extends EventEmitter {
  private helperProcess: ChildProcess | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private stdoutBuffer = '';
  private running = false;
  private trusted: boolean;
  private mode: InputTrackingMode = 'polling';
  private lastMoveX = Number.NaN;
  private lastMoveY = Number.NaN;

  constructor() {
    super();
    if (process.platform === 'darwin') {
      this.trusted =
        typeof systemPreferences.isTrustedAccessibilityClient === 'function'
          ? systemPreferences.isTrustedAccessibilityClient(false)
          : false;
    } else {
      this.trusted = true;
    }
  }

  public isTrusted(): boolean {
    return this.trusted;
  }

  public getMode(): InputTrackingMode {
    return this.mode;
  }

  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;

    if (process.platform === 'darwin') {
      const binPath = resolveMacHelperBinary();
      if (binPath) {
        this.spawnMacHelper(binPath);
        return;
      }
      this.updateStatus(false, 'polling');
      this.startPolling();
      return;
    }

    // Windows & Linux X11: seamless 60Hz cursor polling via Electron screen API.
    this.updateStatus(true, 'polling');
    this.startPolling();
  }

  public stop(): void {
    if (!this.running) {
      return;
    }
    this.running = false;
    this.stopPolling();
    this.killHelper();
  }

  private emitMoveDedup(x: number, y: number, timestamp: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }
    const unchanged =
      !Number.isNaN(this.lastMoveX) &&
      Math.abs(x - this.lastMoveX) < MOVE_DEDUP_EPSILON &&
      Math.abs(y - this.lastMoveY) < MOVE_DEDUP_EPSILON;
    if (unchanged) {
      return;
    }
    this.lastMoveX = x;
    this.lastMoveY = y;
    this.emit('input', { type: 'move', x, y, timestamp } satisfies NativeInputEvent);
  }

  private updateStatus(trusted: boolean, mode: InputTrackingMode): void {
    this.trusted = trusted;
    this.mode = mode;
    const status: InputTrackerStatus = { trusted, mode };
    this.emit('status', status);
    this.emit('input', {
      type: 'status',
      trusted,
      mode,
    } satisfies NativeInputEvent);
  }

  private spawnMacHelper(binPath: string): void {
    this.stdoutBuffer = '';

    let child: ChildProcess;
    try {
      child = spawn(binPath, [], {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      this.updateStatus(false, 'polling');
      this.startPolling();
      return;
    }

    this.helperProcess = child;

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (!this.running) {
        return;
      }
      this.stdoutBuffer += chunk;
      let newlineIdx = this.stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          this.handleParsedEvent(parseHelperLine(line));
        }
        newlineIdx = this.stdoutBuffer.indexOf('\n');
      }
    });

    child.on('error', () => {
      if (this.helperProcess === child) {
        this.helperProcess = null;
      }
      if (!this.running) {
        return;
      }
      this.updateStatus(false, 'polling');
      this.startPolling();
    });

    child.on('exit', () => {
      if (this.helperProcess === child) {
        this.helperProcess = null;
      }
      if (!this.running) {
        return;
      }
      this.updateStatus(false, 'polling');
      this.startPolling();
    });
  }

  private handleParsedEvent(event: NativeInputEvent | null): void {
    if (!event) {
      return;
    }

    if (event.type === 'status') {
      const nextMode: InputTrackingMode = event.trusted ? 'cg-tap' : 'polling';
      // The running Swift helper already polls at 60Hz when untrusted; avoid duplicate polling.
      this.stopPolling();
      this.updateStatus(event.trusted, nextMode);
      return;
    }

    if (event.type === 'move') {
      this.emitMoveDedup(event.x, event.y, event.timestamp ?? Date.now());
      return;
    }

    this.emit('input', event);
  }

  private startPolling(): void {
    if (this.pollTimer || !this.running) {
      return;
    }

    const tick = () => {
      if (!this.running) {
        return;
      }
      try {
        const pt = screen.getCursorScreenPoint();
        this.emitMoveDedup(pt.x, pt.y, Date.now());
      } catch {
        // Screen API may briefly throw during display reconfiguration.
      }
    };

    tick();
    this.pollTimer = setInterval(tick, POLL_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private killHelper(): void {
    const child = this.helperProcess;
    this.helperProcess = null;
    if (!child) {
      return;
    }
    try {
      child.stdin?.end();
    } catch {
      // Ignore pipe errors during shutdown.
    }
    try {
      if (!child.killed) {
        child.kill('SIGTERM');
      }
    } catch {
      // Ignore if already exited.
    }
  }
}
