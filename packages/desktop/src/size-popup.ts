import type { DesktopSettings } from './ipc-types';

const MIN_SCALE = 0.5;
const MAX_SCALE = 2.5;
const DEFAULT_SCALE = 0.95;

const slider = document.getElementById('size-range') as HTMLInputElement | null;
const badge = document.getElementById('size-badge');
const resetBtn = document.getElementById('btn-reset');
const doneBtn = document.getElementById('btn-done');

function syncUi(scale: number): void {
  const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
  const pct = ((clamped - MIN_SCALE) / (MAX_SCALE - MIN_SCALE)) * 100;
  if (slider) {
    slider.value = String(clamped);
    slider.style.setProperty('--pct', `${pct.toFixed(1)}%`);
  }
  if (badge) {
    badge.textContent = `${clamped.toFixed(2)}×`;
  }
}

const bridge = window.catDesktop;

if (bridge) {
  void bridge.getSettings().then((settings: DesktopSettings) => {
    syncUi(settings.scale);
  });

  bridge.onSettings((settings: DesktopSettings) => {
    syncUi(settings.scale);
  });
}

slider?.addEventListener('input', () => {
  const next = Number(slider.value);
  if (!Number.isFinite(next)) return;
  syncUi(next);
  bridge?.setScale(next, false);
});

slider?.addEventListener('change', () => {
  const next = Number(slider.value);
  if (!Number.isFinite(next)) return;
  syncUi(next);
  bridge?.setScale(next, true);
});

resetBtn?.addEventListener('click', () => {
  syncUi(DEFAULT_SCALE);
  bridge?.setScale(DEFAULT_SCALE, true);
});

doneBtn?.addEventListener('click', () => {
  bridge?.closeSizePopup();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    bridge?.closeSizePopup();
  }
});
