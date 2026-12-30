import './styles/picker.css';

import {
  ACCESSORY_LIST,
  COAT_LIST,
  drawCat,
  getAccessoryStyle,
  getClipPose,
  getCoatStyle,
  type AccessoryId,
  type AccessoryStyle,
  type CoatId,
  type CoatStyle,
} from '@cat-cursor/engine';
import { checkSvg, chevronDownSvg, closeSvg } from './icons.js';
import { getEngineBaseScale, prefersReducedMotion, sizeCanvasHiDPI } from './shared.js';

export type PickerTab = 'all' | 'cat' | 'friend' | 'hats';

export interface CompanionPickerOptions {
  mount: HTMLElement;
  initialCoat: CoatId;
  initialAccessory: AccessoryId;
  onSelectCoat: (coat: CoatId) => void;
  onSelectAccessory: (accessory: AccessoryId) => void;
  onOpenChange?: (isOpen: boolean) => void;
  align?: 'left' | 'right';
}

export interface CompanionPickerInstance {
  setState: (coat: CoatId, accessory: AccessoryId) => void;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  destroy: () => void;
}

const PREVIEW_HEADING = -Math.PI / 4; // Charming 3/4 SW angle
const CARD_W = 88;
const CARD_H = 78;
const STRIP_W = 48;
const STRIP_H = 44;
const TRIGGER_SIZE = 34;

let popoverIdCounter = 0;

function shortHatLabel(acc: AccessoryStyle): string {
  switch (acc.id) {
    case 'frogHat':
      return 'Frog';
    case 'ribbon':
      return 'Ribbon';
    case 'bread':
      return 'Toast';
    case 'crown':
      return 'Crown';
    default:
      return acc.label;
  }
}

export function createCompanionPicker(options: CompanionPickerOptions): CompanionPickerInstance {
  const { mount, onSelectCoat, onSelectAccessory, onOpenChange, align = 'right' } = options;

  const baseScale = getEngineBaseScale();
  const reducedMotion = prefersReducedMotion();
  const popoverId = `companion-picker-popover-${++popoverIdCounter}`;

  let activeCoat: CoatId = options.initialCoat;
  let activeAccessory: AccessoryId = options.initialAccessory;
  let activeTab: PickerTab = 'all';
  let openState = false;
  let destroyed = false;

  const catsList: readonly CoatStyle[] = COAT_LIST.filter((c) => c.category === 'cat');
  const friendsList: readonly CoatStyle[] = COAT_LIST.filter((c) => c.category === 'friend');

  // ===================== TRIGGER PILL =====================
  const rootEl = document.createElement('div');
  rootEl.className = 'cp-root';
  rootEl.setAttribute('data-interactive', 'true');

  const triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'cp-trigger';
  triggerBtn.setAttribute('aria-haspopup', 'dialog');
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerBtn.setAttribute('aria-controls', popoverId);
  triggerBtn.setAttribute('data-interactive', 'true');
  triggerBtn.title = 'Choose companion & hat (C / H)';

  const triggerAvatarWrap = document.createElement('span');
  triggerAvatarWrap.className = 'cp-trigger-avatar';
  const triggerCanvas = document.createElement('canvas');
  triggerAvatarWrap.appendChild(triggerCanvas);

  const triggerMeta = document.createElement('span');
  triggerMeta.className = 'cp-trigger-meta';

  const triggerNameEl = document.createElement('span');
  triggerNameEl.className = 'cp-trigger-name';

  const triggerHatEl = document.createElement('span');
  triggerHatEl.className = 'cp-trigger-hat';
  triggerHatEl.hidden = true;

  triggerMeta.appendChild(triggerNameEl);
  triggerMeta.appendChild(triggerHatEl);

  const triggerChevron = document.createElement('span');
  triggerChevron.className = 'cp-trigger-chevron';
  triggerChevron.innerHTML = chevronDownSvg(14);

  triggerBtn.appendChild(triggerAvatarWrap);
  triggerBtn.appendChild(triggerMeta);
  triggerBtn.appendChild(triggerChevron);
  rootEl.appendChild(triggerBtn);

  mount.innerHTML = '';
  mount.appendChild(rootEl);

  // ===================== FLOATING POPOVER (PORTALED) =====================
  const popoverEl = document.createElement('div');
  popoverEl.id = popoverId;
  popoverEl.className = 'cp-popover';
  popoverEl.setAttribute('role', 'dialog');
  popoverEl.setAttribute('aria-label', 'Companion and wardrobe picker');
  popoverEl.setAttribute('data-interactive', 'true');
  popoverEl.hidden = true;

  // Header + Segmented Tabs
  const headEl = document.createElement('div');
  headEl.className = 'cp-popover-head';

  const tabsEl = document.createElement('div');
  tabsEl.className = 'cp-tabs';
  tabsEl.setAttribute('role', 'tablist');
  tabsEl.setAttribute('aria-label', 'Companion categories');

  const tabDefs: ReadonlyArray<{ id: PickerTab; label: string; count: number }> = [
    { id: 'all', label: 'All', count: COAT_LIST.length },
    { id: 'cat', label: 'Cats', count: catsList.length },
    { id: 'friend', label: 'Friends', count: friendsList.length },
    { id: 'hats', label: 'Hats', count: ACCESSORY_LIST.length },
  ];

  const tabBtns = new Map<PickerTab, HTMLButtonElement>();
  for (const def of tabDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cp-tab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(def.id === activeTab));
    btn.innerHTML = `<span>${def.label}</span><span class="cp-tab-count">${def.count}</span>`;
    btn.addEventListener('click', () => {
      setTab(def.id);
    });
    tabsEl.appendChild(btn);
    tabBtns.set(def.id, btn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'cp-close-btn';
  closeBtn.setAttribute('aria-label', 'Close companion picker');
  closeBtn.innerHTML = closeSvg(15);
  closeBtn.addEventListener('click', () => close());

  headEl.appendChild(tabsEl);
  headEl.appendChild(closeBtn);
  popoverEl.appendChild(headEl);

  // Scrollable Body
  const bodyEl = document.createElement('div');
  bodyEl.className = 'cp-popover-body';

  const coatsGridEl = document.createElement('div');
  coatsGridEl.className = 'cp-grid';
  coatsGridEl.setAttribute('role', 'listbox');
  coatsGridEl.setAttribute('aria-label', 'Companions');

  const hatsGridEl = document.createElement('div');
  hatsGridEl.className = 'cp-grid';
  hatsGridEl.setAttribute('role', 'listbox');
  hatsGridEl.setAttribute('aria-label', 'Hats and accessories');
  hatsGridEl.hidden = true;

  bodyEl.appendChild(coatsGridEl);
  bodyEl.appendChild(hatsGridEl);
  popoverEl.appendChild(bodyEl);

  // Bottom Compact Horizontal Quick-Hat Strip
  const quickHatsEl = document.createElement('div');
  quickHatsEl.className = 'cp-quick-hats';

  const quickHatsHead = document.createElement('div');
  quickHatsHead.className = 'cp-quick-hats-head';
  const quickHatsLabel = document.createElement('span');
  quickHatsLabel.className = 'cp-quick-hats-label';
  quickHatsLabel.textContent = 'Wardrobe · Hats';
  const quickHatsCurrent = document.createElement('span');
  quickHatsCurrent.className = 'cp-quick-hats-current';
  quickHatsHead.appendChild(quickHatsLabel);
  quickHatsHead.appendChild(quickHatsCurrent);

  const hatStripEl = document.createElement('div');
  hatStripEl.className = 'cp-hat-strip';
  hatStripEl.setAttribute('role', 'radiogroup');
  hatStripEl.setAttribute('aria-label', 'Quick hat switcher');

  quickHatsEl.appendChild(quickHatsHead);
  quickHatsEl.appendChild(hatStripEl);
  popoverEl.appendChild(quickHatsEl);

  document.body.appendChild(popoverEl);

  // ===================== CARD REFERENCES =====================
  interface CoatCardEntry {
    style: CoatStyle;
    btn: HTMLButtonElement;
    canvas: HTMLCanvasElement;
  }

  interface HatCardEntry {
    style: AccessoryStyle;
    btn: HTMLButtonElement;
    canvas: HTMLCanvasElement;
  }

  const coatCards = new Map<CoatId, CoatCardEntry>();
  const hatCards = new Map<AccessoryId, HatCardEntry>();
  const stripChips = new Map<AccessoryId, HatCardEntry>();

  // ===================== RENDER HELPERS =====================
  const renderTriggerCanvas = (phase = 0): void => {
    const ctx = sizeCanvasHiDPI(triggerCanvas, TRIGGER_SIZE, TRIGGER_SIZE);
    if (!ctx) return;
    ctx.clearRect(0, 0, TRIGGER_SIZE, TRIGGER_SIZE);

    const t = phase > 0 ? (phase % 1) : 0.12;
    const pose = getClipPose('idle', t, PREVIEW_HEADING);
    pose.root.yaw += PREVIEW_HEADING + Math.sin(phase * Math.PI * 2) * 0.1;
    pose.head.yaw += 0.18 + Math.sin(phase * Math.PI * 2) * 0.08;
    pose.head.pitch -= 0.05;
    pose.eyes.open = 1;

    drawCat(ctx, pose, {
      x: TRIGGER_SIZE * 0.5,
      y: TRIGGER_SIZE * 0.88,
      scale: baseScale * 0.4,
      coat: activeCoat,
      accessory: activeAccessory,
      shadow: false,
      outline: true,
      rim: true,
      fx: false,
    });
  };

  const renderCardCanvas = (
    canvas: HTMLCanvasElement,
    coat: CoatId,
    accessory: AccessoryId,
    opts: { animated?: boolean; clockSec?: number; highlighted?: boolean } = {}
  ): void => {
    const ctx = sizeCanvasHiDPI(canvas, CARD_W, CARD_H);
    if (!ctx) return;
    ctx.clearRect(0, 0, CARD_W, CARD_H);

    const cx = CARD_W * 0.5;
    const cy = CARD_H * 0.77;

    // Subtle amber floor pad
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy + 2, 24, 9, 0, 0, Math.PI * 2);
    ctx.fillStyle = opts.highlighted
      ? 'rgba(233, 181, 58, 0.42)'
      : 'rgba(233, 181, 58, 0.25)';
    ctx.fill();
    ctx.restore();

    const clock = opts.clockSec ?? 0;
    const t = opts.animated ? (clock * 0.55) % 1 : 0.12;
    const pose = getClipPose('idle', t, PREVIEW_HEADING);
    pose.root.yaw += PREVIEW_HEADING;

    if (opts.animated) {
      const wave = Math.sin(clock * 4.4);
      const bob = Math.sin(clock * 8.8);
      pose.root.yaw += wave * 0.18;
      pose.root.y += Math.max(0, bob) * 0.04;
      pose.head.yaw += 0.16 + wave * 0.14;
      pose.head.roll += wave * 0.08;
      pose.tail.wave = Math.max(pose.tail.wave, 0.45);
      pose.tail.phase += clock * 5.2;
      pose.eyes.open = 1;
    } else {
      pose.head.yaw += 0.16;
      pose.eyes.open = 1;
    }

    drawCat(ctx, pose, {
      x: cx,
      y: cy,
      scale: baseScale * 0.64,
      coat,
      accessory,
      shadow: true,
      outline: true,
      rim: true,
      fx: false,
    });
  };

  const renderStripCanvas = (
    canvas: HTMLCanvasElement,
    coat: CoatId,
    accessory: AccessoryId,
    selected: boolean
  ): void => {
    const ctx = sizeCanvasHiDPI(canvas, STRIP_W, STRIP_H);
    if (!ctx) return;
    ctx.clearRect(0, 0, STRIP_W, STRIP_H);

    const cx = STRIP_W * 0.5;
    const cy = STRIP_H * 0.84;

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, cy + 1, 14, 5.2, 0, 0, Math.PI * 2);
    ctx.fillStyle = selected ? 'rgba(233, 181, 58, 0.46)' : 'rgba(233, 181, 58, 0.22)';
    ctx.fill();
    ctx.restore();

    const pose = getClipPose('idle', 0.12, PREVIEW_HEADING);
    pose.root.yaw += PREVIEW_HEADING;
    pose.head.yaw += 0.16;
    pose.eyes.open = 1;

    drawCat(ctx, pose, {
      x: cx,
      y: cy,
      scale: baseScale * 0.43,
      coat,
      accessory,
      shadow: false,
      outline: true,
      rim: true,
      fx: false,
    });
  };

  // ===================== HOVER LIVE ANIMATION =====================
  type HoveredTarget =
    | { kind: 'coat'; id: CoatId }
    | { kind: 'hat'; id: AccessoryId }
    | { kind: 'trigger' }
    | null;

  let hoveredTarget: HoveredTarget = null;
  let hoverRafId = 0;
  let hoverStartMs = 0;

  const stopHoverLoop = (redrawStatic = true): void => {
    if (hoverRafId) {
      window.cancelAnimationFrame(hoverRafId);
      hoverRafId = 0;
    }
    if (redrawStatic && hoveredTarget) {
      const prev = hoveredTarget;
      hoveredTarget = null;
      if (prev.kind === 'coat') {
        const entry = coatCards.get(prev.id);
        if (entry) {
          renderCardCanvas(entry.canvas, entry.style.id, entry.style.defaultAccessory ?? 'none', {
            highlighted: entry.style.id === activeCoat,
          });
        }
      } else if (prev.kind === 'hat') {
        const entry = hatCards.get(prev.id);
        if (entry) {
          renderCardCanvas(entry.canvas, activeCoat, entry.style.id, {
            highlighted: entry.style.id === activeAccessory,
          });
        }
      } else if (prev.kind === 'trigger') {
        renderTriggerCanvas(0);
      }
    } else {
      hoveredTarget = null;
    }
  };

  const startHoverLoop = (target: NonNullable<HoveredTarget>): void => {
    if (reducedMotion || destroyed) return;
    stopHoverLoop(true);
    hoveredTarget = target;
    hoverStartMs = performance.now();

    const stepHover = (now: number): void => {
      if (!hoveredTarget || destroyed) {
        hoverRafId = 0;
        return;
      }
      if (hoveredTarget.kind !== 'trigger' && !openState) {
        stopHoverLoop(false);
        return;
      }

      const elapsedSec = (now - hoverStartMs) / 1000;
      if (hoveredTarget.kind === 'coat') {
        const entry = coatCards.get(hoveredTarget.id);
        if (entry) {
          renderCardCanvas(entry.canvas, entry.style.id, entry.style.defaultAccessory ?? 'none', {
            animated: true,
            clockSec: elapsedSec,
            highlighted: true,
          });
        }
      } else if (hoveredTarget.kind === 'hat') {
        const entry = hatCards.get(hoveredTarget.id);
        if (entry) {
          renderCardCanvas(entry.canvas, activeCoat, entry.style.id, {
            animated: true,
            clockSec: elapsedSec,
            highlighted: true,
          });
        }
      } else if (hoveredTarget.kind === 'trigger') {
        renderTriggerCanvas(elapsedSec * 0.6);
      }

      hoverRafId = window.requestAnimationFrame(stepHover);
    };

    hoverRafId = window.requestAnimationFrame(stepHover);
  };

  triggerBtn.addEventListener('pointerenter', () => startHoverLoop({ kind: 'trigger' }));
  triggerBtn.addEventListener('pointerleave', () => {
    if (hoveredTarget?.kind === 'trigger') stopHoverLoop(true);
  });

  // ===================== BUILD COMPANION CARDS =====================
  for (const style of COAT_LIST) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cp-card';
    btn.dataset.coat = style.id;
    btn.dataset.category = style.category;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(style.id === activeCoat));
    btn.title = style.tagline ? `${style.label} — ${style.tagline}` : style.label;

    const cryBadge = document.createElement('span');
    cryBadge.className = 'cp-card-cry';
    cryBadge.textContent = style.cryWord || style.soundKind;

    const checkBadge = document.createElement('span');
    checkBadge.className = 'cp-card-check';
    checkBadge.setAttribute('aria-hidden', 'true');
    checkBadge.innerHTML = checkSvg(11);

    const stage = document.createElement('span');
    stage.className = 'cp-card-stage';
    const canvas = document.createElement('canvas');
    stage.appendChild(canvas);

    const nameEl = document.createElement('span');
    nameEl.className = 'cp-card-name';
    nameEl.textContent = style.label;

    const tagEl = document.createElement('span');
    tagEl.className = 'cp-card-tagline';
    tagEl.textContent = style.tagline;

    btn.appendChild(cryBadge);
    btn.appendChild(checkBadge);
    btn.appendChild(stage);
    btn.appendChild(nameEl);
    btn.appendChild(tagEl);

    btn.addEventListener('click', () => {
      onSelectCoat(style.id);
    });
    btn.addEventListener('pointerenter', () => startHoverLoop({ kind: 'coat', id: style.id }));
    btn.addEventListener('pointerleave', () => {
      if (hoveredTarget?.kind === 'coat' && hoveredTarget.id === style.id) stopHoverLoop(true);
    });
    btn.addEventListener('focus', () => startHoverLoop({ kind: 'coat', id: style.id }));
    btn.addEventListener('blur', () => {
      if (hoveredTarget?.kind === 'coat' && hoveredTarget.id === style.id) stopHoverLoop(true);
    });

    coatsGridEl.appendChild(btn);
    coatCards.set(style.id, { style, btn, canvas });
  }

  // ===================== BUILD HATS TAB CARDS & QUICK STRIP =====================
  for (const acc of ACCESSORY_LIST) {
    // Full Hats-tab card
    const cardBtn = document.createElement('button');
    cardBtn.type = 'button';
    cardBtn.className = 'cp-card';
    cardBtn.dataset.accessory = acc.id;
    cardBtn.setAttribute('role', 'option');
    cardBtn.setAttribute('aria-selected', String(acc.id === activeAccessory));
    cardBtn.title = acc.description ? `${acc.label} — ${acc.description}` : acc.label;

    const checkBadge = document.createElement('span');
    checkBadge.className = 'cp-card-check';
    checkBadge.setAttribute('aria-hidden', 'true');
    checkBadge.innerHTML = checkSvg(11);

    const stage = document.createElement('span');
    stage.className = 'cp-card-stage';
    const canvas = document.createElement('canvas');
    stage.appendChild(canvas);

    const nameEl = document.createElement('span');
    nameEl.className = 'cp-card-name';
    nameEl.textContent = acc.label;

    const descEl = document.createElement('span');
    descEl.className = 'cp-card-tagline';
    descEl.textContent = acc.description;

    cardBtn.appendChild(checkBadge);
    cardBtn.appendChild(stage);
    cardBtn.appendChild(nameEl);
    cardBtn.appendChild(descEl);

    cardBtn.addEventListener('click', () => {
      onSelectAccessory(acc.id);
    });
    cardBtn.addEventListener('pointerenter', () => startHoverLoop({ kind: 'hat', id: acc.id }));
    cardBtn.addEventListener('pointerleave', () => {
      if (hoveredTarget?.kind === 'hat' && hoveredTarget.id === acc.id) stopHoverLoop(true);
    });
    cardBtn.addEventListener('focus', () => startHoverLoop({ kind: 'hat', id: acc.id }));
    cardBtn.addEventListener('blur', () => {
      if (hoveredTarget?.kind === 'hat' && hoveredTarget.id === acc.id) stopHoverLoop(true);
    });

    hatsGridEl.appendChild(cardBtn);
    hatCards.set(acc.id, { style: acc, btn: cardBtn, canvas });

    // Compact bottom quick-hat chip
    const chipBtn = document.createElement('button');
    chipBtn.type = 'button';
    chipBtn.className = 'cp-hat-chip';
    chipBtn.setAttribute('role', 'radio');
    chipBtn.setAttribute('aria-checked', String(acc.id === activeAccessory));
    chipBtn.setAttribute('aria-label', `${acc.label} hat`);
    chipBtn.title = acc.description ? `${acc.label} — ${acc.description}` : acc.label;

    const chipCanvas = document.createElement('canvas');
    const chipLabel = document.createElement('span');
    chipLabel.className = 'cp-hat-chip-name';
    chipLabel.textContent = shortHatLabel(acc);

    chipBtn.appendChild(chipCanvas);
    chipBtn.appendChild(chipLabel);
    chipBtn.addEventListener('click', () => {
      onSelectAccessory(acc.id);
    });

    hatStripEl.appendChild(chipBtn);
    stripChips.set(acc.id, { style: acc, btn: chipBtn, canvas: chipCanvas });
  }

  // ===================== LAZY / BATCHED RENDERING =====================
  const renderedCoats = new Set<CoatId>();
  let renderedHatsForCoat: CoatId | null = null;
  let renderedStripForCoat: CoatId | null = null;
  let batchTasks: Array<() => void> = [];
  let batchRafId = 0;

  const cancelBatchRender = (): void => {
    batchTasks = [];
    if (batchRafId) {
      window.cancelAnimationFrame(batchRafId);
      batchRafId = 0;
    }
  };

  const enqueueBatchRender = (tasks: Array<() => void>): void => {
    cancelBatchRender();
    if (tasks.length === 0 || destroyed) return;
    batchTasks = tasks;

    const drain = (): void => {
      if (destroyed || !openState || batchTasks.length === 0) {
        batchRafId = 0;
        return;
      }
      // Render up to 4 cards per animation frame for snappy, jank-free opening
      const budget = 4;
      for (let i = 0; i < budget && batchTasks.length > 0; i++) {
        const fn = batchTasks.shift();
        fn?.();
      }
      if (batchTasks.length > 0) {
        batchRafId = window.requestAnimationFrame(drain);
      } else {
        batchRafId = 0;
      }
    };

    batchRafId = window.requestAnimationFrame(drain);
  };

  const scheduleVisibleRenders = (forceHats = false): void => {
    if (!openState || destroyed) return;
    const tasks: Array<() => void> = [];

    if (activeTab === 'hats') {
      if (forceHats || renderedHatsForCoat !== activeCoat) {
        const coatSnapshot = activeCoat;
        for (const acc of ACCESSORY_LIST) {
          const entry = hatCards.get(acc.id);
          if (!entry) continue;
          tasks.push(() => {
            renderCardCanvas(entry.canvas, coatSnapshot, acc.id, {
              highlighted: acc.id === activeAccessory,
            });
          });
        }
        renderedHatsForCoat = coatSnapshot;
      }
    } else {
      const visibleList =
        activeTab === 'all' ? COAT_LIST : activeTab === 'cat' ? catsList : friendsList;
      for (const style of visibleList) {
        if (!renderedCoats.has(style.id)) {
          const entry = coatCards.get(style.id);
          if (!entry) continue;
          tasks.push(() => {
            renderCardCanvas(entry.canvas, style.id, style.defaultAccessory ?? 'none', {
              highlighted: style.id === activeCoat,
            });
            renderedCoats.add(style.id);
          });
        }
      }

      if (forceHats || renderedStripForCoat !== activeCoat) {
        const coatSnapshot = activeCoat;
        for (const acc of ACCESSORY_LIST) {
          const entry = stripChips.get(acc.id);
          if (!entry) continue;
          tasks.push(() => {
            renderStripCanvas(entry.canvas, coatSnapshot, acc.id, acc.id === activeAccessory);
          });
        }
        renderedStripForCoat = coatSnapshot;
      }
    }

    enqueueBatchRender(tasks);
  };

  // ===================== UI SYNC =====================
  const syncSelectionUi = (prevCoat?: CoatId, prevAccessory?: AccessoryId): void => {
    const coatStyle = getCoatStyle(activeCoat);
    const accStyle = getAccessoryStyle(activeAccessory);

    triggerNameEl.textContent = coatStyle.label;
    if (activeAccessory !== 'none') {
      triggerHatEl.textContent = accStyle.label;
      triggerHatEl.hidden = false;
    } else {
      triggerHatEl.hidden = true;
    }

    quickHatsCurrent.textContent = accStyle.label;

    for (const [id, entry] of coatCards) {
      const selected = id === activeCoat;
      entry.btn.classList.toggle('is-selected', selected);
      entry.btn.setAttribute('aria-selected', String(selected));
    }

    for (const [id, entry] of hatCards) {
      const selected = id === activeAccessory;
      entry.btn.classList.toggle('is-selected', selected);
      entry.btn.setAttribute('aria-selected', String(selected));
    }

    for (const [id, entry] of stripChips) {
      const selected = id === activeAccessory;
      entry.btn.classList.toggle('is-selected', selected);
      entry.btn.setAttribute('aria-checked', String(selected));
    }

    renderTriggerCanvas(0);

    if (openState) {
      const coatChanged = prevCoat !== undefined && prevCoat !== activeCoat;
      const accChanged = prevAccessory !== undefined && prevAccessory !== activeAccessory;

      // Refresh previously & newly selected companion cards' amber pad tint
      if (coatChanged) {
        for (const id of [prevCoat, activeCoat]) {
          if (id && renderedCoats.has(id)) {
            const entry = coatCards.get(id);
            if (entry) {
              renderCardCanvas(entry.canvas, id, entry.style.defaultAccessory ?? 'none', {
                highlighted: id === activeCoat,
              });
            }
          }
        }
        // Invalidate hat previews so they show the new companion live!
        renderedHatsForCoat = null;
        renderedStripForCoat = null;
        scheduleVisibleRenders(true);
      } else if (accChanged) {
        for (const id of [prevAccessory, activeAccessory]) {
          if (!id) continue;
          const stripEntry = stripChips.get(id);
          if (stripEntry && renderedStripForCoat === activeCoat) {
            renderStripCanvas(stripEntry.canvas, activeCoat, id, id === activeAccessory);
          }
          const hatEntry = hatCards.get(id);
          if (hatEntry && renderedHatsForCoat === activeCoat) {
            renderCardCanvas(hatEntry.canvas, activeCoat, id, {
              highlighted: id === activeAccessory,
            });
          }
        }
      }
    } else if (prevCoat !== undefined && prevCoat !== activeCoat) {
      renderedHatsForCoat = null;
      renderedStripForCoat = null;
    }
  };

  const setTab = (tab: PickerTab): void => {
    activeTab = tab;
    stopHoverLoop(true);

    for (const [id, btn] of tabBtns) {
      const active = id === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }

    const isHats = tab === 'hats';
    coatsGridEl.hidden = isHats;
    hatsGridEl.hidden = !isHats;
    quickHatsEl.hidden = isHats;

    if (!isHats) {
      for (const [, entry] of coatCards) {
        const visible = tab === 'all' || entry.style.category === tab;
        entry.btn.hidden = !visible;
      }
    }

    bodyEl.scrollTop = 0;
    scheduleVisibleRenders();
  };

  // ===================== POSITIONING & OPEN/CLOSE =====================
  const positionPopover = (): void => {
    if (!openState || destroyed) return;
    const rect = triggerBtn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 8;

    const desiredTop = Math.max(10, Math.min(vh - 180, rect.bottom + gap));
    popoverEl.style.top = `${Math.round(desiredTop)}px`;

    if (vw <= 640) {
      popoverEl.style.left = '10px';
      return;
    }

    const popW = Math.min(528, vw - 24);
    let left = align === 'left' ? rect.left : rect.right - popW;
    left = Math.max(12, Math.min(vw - popW - 12, left));
    popoverEl.style.left = `${Math.round(left)}px`;
  };

  const open = (): void => {
    if (openState || destroyed) return;
    openState = true;
    popoverEl.hidden = false;
    positionPopover();
    triggerBtn.classList.add('is-open');
    triggerBtn.setAttribute('aria-expanded', 'true');
    // Trigger CSS entry transition on next frame
    window.requestAnimationFrame(() => {
      if (openState && !destroyed) {
        popoverEl.classList.add('is-open');
      }
    });
    scheduleVisibleRenders();
    onOpenChange?.(true);
  };

  const close = (): void => {
    if (!openState) return;
    openState = false;
    cancelBatchRender();
    stopHoverLoop(true);
    popoverEl.classList.remove('is-open');
    popoverEl.hidden = true;
    triggerBtn.classList.remove('is-open');
    triggerBtn.setAttribute('aria-expanded', 'false');
    onOpenChange?.(false);
  };

  triggerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (openState) close();
    else open();
  });

  const onWindowPointerDown = (e: PointerEvent): void => {
    if (!openState) return;
    const target = e.target as Node | null;
    if (target && (rootEl.contains(target) || popoverEl.contains(target))) {
      return;
    }
    close();
  };

  const onWindowKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && openState) {
      e.preventDefault();
      e.stopPropagation();
      close();
      triggerBtn.focus();
    }
  };

  const onViewportChange = (): void => {
    if (openState) positionPopover();
  };

  window.addEventListener('pointerdown', onWindowPointerDown);
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, { passive: true });

  // Initial state (only renders the single 34x34 trigger canvas!)
  setTab('all');
  syncSelectionUi();

  return {
    setState(coat: CoatId, accessory: AccessoryId): void {
      const prevCoat = activeCoat;
      const prevAcc = activeAccessory;
      activeCoat = coat;
      activeAccessory = accessory;
      syncSelectionUi(prevCoat, prevAcc);
    },
    open,
    close,
    isOpen: () => openState,
    destroy(): void {
      destroyed = true;
      cancelBatchRender();
      stopHoverLoop(false);
      window.removeEventListener('pointerdown', onWindowPointerDown);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange);
      popoverEl.remove();
      rootEl.remove();
    },
  };
}
