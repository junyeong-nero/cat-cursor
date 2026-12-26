import type { CatAudioEngine, CatControllerInstance } from '@cat-cursor/engine';
import { fileTextSvg, folderSvg, sparkleSvg } from './icons.js';
import { sizeCanvasHiDPI } from './shared.js';

export interface PlaygroundToysOptions {
  workspaceEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  iconsLayerEl: HTMLElement;
  contextMenuEl: HTMLElement;
  controller: CatControllerInstance;
  audio: CatAudioEngine;
  onStatusToast?: (message: string) => void;
}

export interface PlaygroundToysInstance {
  step: (dt: number) => void;
  resize: () => void;
  setActive: (active: boolean) => void;
  tossYarn: (fromX?: number, fromY?: number) => void;
  sprinkleCatnip: () => void;
  destroy: () => void;
}

interface SparkleParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  rotation: number;
  vRot: number;
  color: string;
  star: boolean;
}

interface DesktopIconState {
  id: 'notes' | 'catnip';
  name: string;
  x: number;
  y: number;
  tagColor: string | null;
  el: HTMLDivElement;
  labelWrapEl: HTMLDivElement;
  nameEl: HTMLSpanElement;
  tagEl: HTMLSpanElement;
}

const TAG_COLORS: ReadonlyArray<{ label: string; color: string | null }> = [
  { label: 'None', color: null },
  { label: 'Amber', color: '#e9b53a' },
  { label: 'Coral', color: '#e66353' },
  { label: 'Mint', color: '#46b884' },
  { label: 'Sky', color: '#4da6e8' },
  { label: 'Violet', color: '#8d6be8' },
];

export function createPlaygroundToys(options: PlaygroundToysOptions): PlaygroundToysInstance {
  const { workspaceEl, canvasEl, iconsLayerEl, contextMenuEl, controller, audio, onStatusToast } =
    options;

  let isActive = true;
  let workspaceW = Math.max(320, workspaceEl.clientWidth);
  let workspaceH = Math.max(320, workspaceEl.clientHeight);
  let zCounter = 130;
  let catnipCount = 0;

  // ===================== PHYSICS YARN BALL =====================
  const yarn = {
    x: workspaceW * 0.66,
    y: workspaceH * 0.48,
    vx: 0,
    vy: 0,
    radius: 22,
    angle: 0.4,
    omega: 0,
    squash: 0,
    squashAngle: 0,
    dragging: false,
    pointerId: -1,
    offsetX: 0,
    offsetY: 0,
    lastSampleX: 0,
    lastSampleY: 0,
    lastSampleTime: 0,
    tail: Array.from({ length: 7 }, (_, i) => ({
      x: workspaceW * 0.66 - i * 8,
      y: workspaceH * 0.48 + i * 3,
    })),
  };

  const particles: SparkleParticle[] = [];

  const emitSparkles = (
    x: number,
    y: number,
    count = 14,
    palette: readonly string[] = ['#e9b53a', '#050505', '#f6f6f3', '#d99a1e']
  ): void => {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const spd = 85 + Math.random() * 210;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 35,
        size: 3.5 + Math.random() * 5.5,
        life: 0,
        maxLife: 0.42 + Math.random() * 0.34,
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 9,
        color: palette[i % palette.length],
        star: i % 2 === 0,
      });
    }
  };

  const getWorkspacePoint = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = workspaceEl.getBoundingClientRect();
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  };

  const clampYarnInside = (): void => {
    const pad = yarn.radius + 14;
    const topBound = pad + 8;
    const bottomBound = Math.max(topBound + 40, workspaceH - 114 - yarn.radius);
    yarn.x = Math.max(pad, Math.min(workspaceW - pad, yarn.x));
    yarn.y = Math.max(topBound, Math.min(bottomBound, yarn.y));
  };

  const kickYarnFrom = (originX: number, originY: number, power = 520, both = false): void => {
    let dx = yarn.x - originX;
    let dy = yarn.y - originY;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) {
      const rand = Math.random() * Math.PI * 2;
      dx = Math.cos(rand);
      dy = Math.sin(rand);
    } else {
      dx /= dist;
      dy /= dist;
    }
    const boost = both ? 1.38 : 1;
    yarn.vx += dx * power * boost + (Math.random() - 0.5) * 90;
    yarn.vy += dy * power * boost + (Math.random() - 0.5) * 90;
    yarn.omega += (dx >= 0 ? 1 : -1) * (8 + Math.random() * 6);
    yarn.squash = 0.28;
    yarn.squashAngle = Math.atan2(dy, dx);
    emitSparkles(yarn.x - dx * yarn.radius * 0.6, yarn.y - dy * yarn.radius * 0.6, both ? 20 : 13);
  };

  const tossYarn = (fromX?: number, fromY?: number): void => {
    const ox = fromX ?? yarn.x + (Math.random() - 0.5) * 16;
    const oy = fromY ?? yarn.y + (Math.random() - 0.5) * 16;
    const angle = Math.random() * Math.PI * 2;
    yarn.vx = Math.cos(angle) * 620;
    yarn.vy = Math.sin(angle) * 560;
    yarn.omega = (Math.random() > 0.5 ? 1 : -1) * 12;
    yarn.squash = 0.22;
    yarn.squashAngle = angle;
    emitSparkles(ox, oy, 16);
    audio.unlock();
    audio.playSwat(false);
  };

  // Zoomies burst timer when catnip is sprinkled
  let zoomiesTimer = 0;
  let zoomiesAngle = 0;

  const sprinkleCatnip = (): void => {
    catnipCount += 1;
    audio.unlock();
    audio.playMeow(0.95);
    tossYarn(yarn.x, yarn.y);
    emitSparkles(yarn.x, yarn.y, 24, ['#46b884', '#e9b53a', '#050505', '#f6f6f3']);
    zoomiesTimer = 2.6;
    zoomiesAngle = Math.random() * Math.PI * 2;
    controller.meow(0.9);
    controller.trigger('run');
    onStatusToast?.('Catnip zoomies!');
    const counterEl = workspaceEl.querySelector<HTMLElement>('[data-catnip-count]');
    if (counterEl) {
      counterEl.textContent = `Sprinkled ${catnipCount} ${catnipCount === 1 ? 'time' : 'times'}`;
    }
  };

  // Subscribe to cat paw hits -> kick yarn ball with sparkles
  const unsubHit = controller.on('hit', ({ side, x, y }) => {
    if (!isActive) return;
    const pt = getWorkspacePoint(x, y);
    const dist = Math.hypot(pt.x - yarn.x, pt.y - yarn.y);
    if (dist <= yarn.radius + 115) {
      kickYarnFrom(pt.x, pt.y, 540, side === 'both');
    }
  });

  // Yarn ball pointer dragging on workspace
  const onWorkspacePointerDown = (e: PointerEvent): void => {
    if (!isActive || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      target.closest('.desktop-icon, .mini-window, .dock-wrap, .ctx-menu, button, input, textarea')
    ) {
      return;
    }

    const pt = getWorkspacePoint(e.clientX, e.clientY);
    const dist = Math.hypot(pt.x - yarn.x, pt.y - yarn.y);
    if (dist <= yarn.radius + 16) {
      yarn.dragging = true;
      yarn.pointerId = e.pointerId;
      yarn.offsetX = yarn.x - pt.x;
      yarn.offsetY = yarn.y - pt.y;
      yarn.vx = 0;
      yarn.vy = 0;
      yarn.lastSampleX = pt.x;
      yarn.lastSampleY = pt.y;
      yarn.lastSampleTime = performance.now();
      controller.grab({ height: 32, dy: -8 });
      audio.unlock();
      emitSparkles(yarn.x, yarn.y, 6);
    }
  };

  const onWindowPointerMove = (e: PointerEvent): void => {
    if (!yarn.dragging || e.pointerId !== yarn.pointerId) return;
    const pt = getWorkspacePoint(e.clientX, e.clientY);
    const now = performance.now();
    const dt = Math.max(0.008, (now - yarn.lastSampleTime) / 1000);
    const nextX = pt.x + yarn.offsetX;
    const nextY = pt.y + yarn.offsetY;
    const instVx = (nextX - yarn.x) / dt;
    const instVy = (nextY - yarn.y) / dt;
    yarn.vx = yarn.vx * 0.45 + instVx * 0.55;
    yarn.vy = yarn.vy * 0.45 + instVy * 0.55;
    yarn.x = nextX;
    yarn.y = nextY;
    yarn.angle += (instVx * dt) / Math.max(12, yarn.radius);
    yarn.lastSampleX = pt.x;
    yarn.lastSampleY = pt.y;
    yarn.lastSampleTime = now;
    clampYarnInside();
  };

  const endYarnDrag = (e: PointerEvent): void => {
    if (!yarn.dragging || e.pointerId !== yarn.pointerId) return;
    yarn.dragging = false;
    yarn.pointerId = -1;
    const speed = Math.hypot(yarn.vx, yarn.vy);
    const maxSpeed = 1400;
    if (speed > maxSpeed) {
      yarn.vx = (yarn.vx / speed) * maxSpeed;
      yarn.vy = (yarn.vy / speed) * maxSpeed;
    }
    yarn.omega = (yarn.vx / Math.max(18, yarn.radius)) * 0.7;
    controller.drop();
    if (speed > 280) {
      emitSparkles(yarn.x, yarn.y, 9);
      audio.playSwat(false);
    }
  };

  workspaceEl.addEventListener('pointerdown', onWorkspacePointerDown);
  window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
  window.addEventListener('pointerup', endYarnDrag);
  window.addEventListener('pointercancel', endYarnDrag);

  // ===================== DESKTOP ICONS & MINI WINDOWS =====================
  const icons: DesktopIconState[] = [];
  let selectedIconId: DesktopIconState['id'] | null = null;
  let contextTargetIcon: DesktopIconState | null = null;
  const openWindows = new Map<DesktopIconState['id'], HTMLDivElement>();

  const selectIcon = (id: DesktopIconState['id'] | null): void => {
    selectedIconId = id;
    for (const ic of icons) {
      ic.el.classList.toggle('is-selected', ic.id === id);
    }
  };

  const hideContextMenu = (): void => {
    contextMenuEl.hidden = true;
    contextTargetIcon = null;
  };

  const bringWindowToFront = (winEl: HTMLDivElement): void => {
    zCounter += 1;
    winEl.style.zIndex = String(zCounter);
  };

  const makeWindowDraggable = (winEl: HTMLDivElement, barEl: HTMLElement): void => {
    let dragging = false;
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    barEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      dragging = true;
      pointerId = e.pointerId;
      bringWindowToFront(winEl);
      startX = e.clientX;
      startY = e.clientY;
      origLeft = parseFloat(winEl.style.left) || 0;
      origTop = parseFloat(winEl.style.top) || 0;
      barEl.setPointerCapture(e.pointerId);
      controller.grab({ height: 42, dy: -6 });
    });

    barEl.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== pointerId) return;
      const nextLeft = Math.max(
        10,
        Math.min(workspaceW - winEl.offsetWidth - 10, origLeft + (e.clientX - startX))
      );
      const nextTop = Math.max(
        10,
        Math.min(workspaceH - winEl.offsetHeight - 10, origTop + (e.clientY - startY))
      );
      winEl.style.left = `${nextLeft}px`;
      winEl.style.top = `${nextTop}px`;
    });

    const stopDrag = (e: PointerEvent): void => {
      if (!dragging || e.pointerId !== pointerId) return;
      dragging = false;
      pointerId = -1;
      controller.drop();
    };

    barEl.addEventListener('pointerup', stopDrag);
    barEl.addEventListener('pointercancel', stopDrag);
  };

  const openMiniWindow = (id: DesktopIconState['id']): void => {
    const existing = openWindows.get(id);
    if (existing) {
      bringWindowToFront(existing);
      return;
    }

    const icon = icons.find((ic) => ic.id === id);
    const winEl = document.createElement('div');
    winEl.className = 'mini-window';
    winEl.style.left = `${Math.max(20, Math.min(workspaceW - 330, id === 'notes' ? 136 : 186))}px`;
    winEl.style.top = `${Math.max(58, id === 'notes' ? 74 : 118)}px`;
    bringWindowToFront(winEl);

    const barEl = document.createElement('div');
    barEl.className = 'mini-window-bar';
    barEl.innerHTML = `
      <div class="mini-window-dots">
        <button type="button" class="mini-win-close" aria-label="Close window"></button>
        <span class="mini-win-dot" aria-hidden="true"></span>
        <span class="mini-win-dot" aria-hidden="true"></span>
      </div>
      <span class="mini-window-title"></span>
      <span style="width: 36px"></span>
    `;
    const titleEl = barEl.querySelector('.mini-window-title');
    if (titleEl) titleEl.textContent = icon ? icon.name : id;

    const bodyEl = document.createElement('div');
    bodyEl.className = 'mini-window-body';

    if (id === 'notes') {
      bodyEl.innerHTML = `
        <ul class="notes-list">
          <li><span>Follow pointer</span><kbd>Move</kbd></li>
          <li><span>Left / right / both swat</span><kbd>Click</kbd></li>
          <li><span>Tumble roll</span><kbd>Scroll</kbd></li>
          <li><span>Happy purr spin</span><kbd>Pet</kbd></li>
          <li><span>Dizzy spin &amp; fall</span><kbd>Shake</kbd></li>
          <li><span>Meow / Coats / Bones</span><span><kbd>Space</kbd> <kbd>1–6</kbd> <kbd>B</kbd></span></li>
        </ul>
        <textarea class="notes-scratch" aria-label="Purr scratchpad">Dear human, please toss the yarn ball and don't forget the catnip folder.</textarea>
      `;
    } else {
      bodyEl.innerHTML = `
        <p style="margin:0">Freshly dried organic catnip. One pinch kicks the yarn ball and triggers instant zoomies.</p>
        <button type="button" class="catnip-btn" data-sprinkle-btn>
          ${sparkleSvg(16)}
          <span>Sprinkle Catnip</span>
        </button>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <button type="button" class="catnip-secondary-btn" data-toss-btn>Toss Yarn</button>
          <span data-catnip-count style="font-size:0.75rem;color:var(--ink-muted)">
            ${catnipCount > 0 ? `Sprinkled ${catnipCount} ${catnipCount === 1 ? 'time' : 'times'}` : 'Ready to sprinkle'}
          </span>
        </div>
      `;
      bodyEl.querySelector('[data-sprinkle-btn]')?.addEventListener('click', sprinkleCatnip);
      bodyEl.querySelector('[data-toss-btn]')?.addEventListener('click', () => tossYarn());
    }

    barEl.querySelector('.mini-win-close')?.addEventListener('click', () => {
      winEl.remove();
      openWindows.delete(id);
    });

    winEl.addEventListener('pointerdown', () => bringWindowToFront(winEl));
    makeWindowDraggable(winEl, barEl);

    winEl.appendChild(barEl);
    winEl.appendChild(bodyEl);
    iconsLayerEl.appendChild(winEl);
    openWindows.set(id, winEl);
  };

  const beginInlineRename = (icon: DesktopIconState): void => {
    const existingInput = icon.el.querySelector<HTMLInputElement>('.desktop-icon-rename');
    if (existingInput) {
      existingInput.focus();
      existingInput.select();
      return;
    }

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'desktop-icon-rename';
    input.value = icon.name;
    input.maxLength = 26;

    icon.labelWrapEl.style.display = 'none';
    icon.el.appendChild(input);
    input.focus();
    input.select();

    let committed = false;
    const finish = (save: boolean): void => {
      if (committed) return;
      committed = true;
      const trimmed = input.value.trim();
      if (save && trimmed) {
        icon.name = trimmed;
        icon.nameEl.textContent = trimmed;
        const win = openWindows.get(icon.id);
        const titleEl = win?.querySelector('.mini-window-title');
        if (titleEl) titleEl.textContent = trimmed;
      }
      input.remove();
      icon.labelWrapEl.style.display = '';
    };

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  };

  const createDesktopIcon = (
    id: DesktopIconState['id'],
    name: string,
    x: number,
    y: number,
    svgHtml: string
  ): DesktopIconState => {
    const el = document.createElement('div');
    el.className = 'desktop-icon';
    el.tabIndex = 0;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', `${name}. Double-click to open, right-click for menu.`);

    const glyph = document.createElement('div');
    glyph.className = 'desktop-icon-glyph';
    glyph.innerHTML = svgHtml;

    const labelWrapEl = document.createElement('div');
    labelWrapEl.className = 'desktop-icon-label-wrap';

    const tagEl = document.createElement('span');
    tagEl.className = 'desktop-icon-tag';

    const nameEl = document.createElement('span');
    nameEl.className = 'desktop-icon-name';
    nameEl.textContent = name;

    labelWrapEl.appendChild(tagEl);
    labelWrapEl.appendChild(nameEl);
    el.appendChild(glyph);
    el.appendChild(labelWrapEl);
    iconsLayerEl.appendChild(el);

    const state: DesktopIconState = {
      id,
      name,
      x,
      y,
      tagColor: null,
      el,
      labelWrapEl,
      nameEl,
      tagEl,
    };

    // Drag with cat stretch-grab
    let pointerId = -1;
    let startClientX = 0;
    let startClientY = 0;
    let origX = x;
    let origY = y;
    let didDrag = false;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).tagName === 'INPUT') return;
      e.stopPropagation();
      hideContextMenu();
      selectIcon(id);
      pointerId = e.pointerId;
      startClientX = e.clientX;
      startClientY = e.clientY;
      origX = state.x;
      origY = state.y;
      didDrag = false;
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - startClientX;
      const dy = e.clientY - startClientY;
      if (!didDrag && Math.hypot(dx, dy) > 4) {
        didDrag = true;
        el.classList.add('is-dragging');
        controller.grab({ height: 42, dy: -8 });
      }
      if (didDrag) {
        state.x = Math.max(10, Math.min(workspaceW - 102, origX + dx));
        state.y = Math.max(12, Math.min(workspaceH - 190, origY + dy));
        el.style.left = `${state.x}px`;
        el.style.top = `${state.y}px`;
      }
    });

    const finishDrag = (e: PointerEvent): void => {
      if (e.pointerId !== pointerId) return;
      pointerId = -1;
      if (didDrag) {
        el.classList.remove('is-dragging');
        controller.drop();
      }
    };

    el.addEventListener('pointerup', finishDrag);
    el.addEventListener('pointercancel', finishDrag);

    el.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      openMiniWindow(id);
    });

    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMiniWindow(id);
      }
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectIcon(id);
      contextTargetIcon = state;
      const menuW = 196;
      const menuH = 224;
      const left = Math.min(window.innerWidth - menuW - 10, Math.max(10, e.clientX));
      const top = Math.min(window.innerHeight - menuH - 10, Math.max(10, e.clientY));
      contextMenuEl.style.left = `${left}px`;
      contextMenuEl.style.top = `${top}px`;
      contextMenuEl.hidden = false;
    });

    icons.push(state);
    return state;
  };

  // Build frosted-glass context menu once
  const buildContextMenu = (): void => {
    contextMenuEl.innerHTML = '';

    const addItem = (label: string, onClick: () => void): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctx-item';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        onClick();
        hideContextMenu();
      });
      contextMenuEl.appendChild(btn);
    };

    addItem('Open', () => {
      if (contextTargetIcon) openMiniWindow(contextTargetIcon.id);
    });

    addItem('Rename', () => {
      if (contextTargetIcon) beginInlineRename(contextTargetIcon);
    });

    const sep1 = document.createElement('div');
    sep1.className = 'ctx-sep';
    contextMenuEl.appendChild(sep1);

    const tagsRow = document.createElement('div');
    tagsRow.className = 'ctx-tags-row';
    const tagsLabel = document.createElement('span');
    tagsLabel.className = 'ctx-tags-label';
    tagsLabel.textContent = 'Tag Color';
    const dotsWrap = document.createElement('div');
    dotsWrap.className = 'ctx-tag-dots';

    for (const tag of TAG_COLORS) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = tag.color === null ? 'ctx-tag-dot is-none' : 'ctx-tag-dot';
      if (tag.color) dot.style.background = tag.color;
      dot.title = tag.label;
      dot.setAttribute('aria-label', `Tag ${tag.label}`);
      dot.addEventListener('click', () => {
        if (!contextTargetIcon) return;
        contextTargetIcon.tagColor = tag.color;
        if (tag.color) {
          contextTargetIcon.tagEl.style.background = tag.color;
          contextTargetIcon.tagEl.classList.add('is-visible');
        } else {
          contextTargetIcon.tagEl.classList.remove('is-visible');
        }
        hideContextMenu();
      });
      dotsWrap.appendChild(dot);
    }

    tagsRow.appendChild(tagsLabel);
    tagsRow.appendChild(dotsWrap);
    contextMenuEl.appendChild(tagsRow);

    const sep2 = document.createElement('div');
    sep2.className = 'ctx-sep';
    contextMenuEl.appendChild(sep2);

    addItem('Toss Yarn', () => {
      tossYarn();
    });

    addItem('Purr!', () => {
      audio.unlock();
      controller.trigger('purr360');
      audio.playPurr(2.0);
    });
  };

  buildContextMenu();

  // Initialize the 2 desktop icons
  createDesktopIcon('notes', 'purr-notes.txt', 28, 30, fileTextSvg(44));
  createDesktopIcon('catnip', 'catnip/', 28, 134, folderSvg(44));

  const onGlobalClickCloseMenu = (e: MouseEvent): void => {
    const target = e.target as Node | null;
    if (!contextMenuEl.hidden && target && !contextMenuEl.contains(target)) {
      hideContextMenu();
    }
    if (selectedIconId && target instanceof Element && !target.closest('.desktop-icon')) {
      selectIcon(null);
    }
  };
  window.addEventListener('pointerdown', onGlobalClickCloseMenu);

  // ===================== SIMULATION & DRAWING =====================
  const drawSparkle = (ctx: CanvasRenderingContext2D, p: SparkleParticle): void => {
    const progress = p.life / p.maxLife;
    const alpha = Math.max(0, 1 - progress * progress);
    const sz = p.size * (1 - progress * 0.4);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rotation);
    ctx.fillStyle = p.color;
    if (p.star) {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? sz : sz * 0.34;
        const a = (i * Math.PI) / 4;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, sz * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const drawYarnBall = (ctx: CanvasRenderingContext2D): void => {
    // Update trailing yarn strand behind the ball
    yarn.tail[0].x = yarn.x;
    yarn.tail[0].y = yarn.y;
    const segLen = 9;
    for (let i = 1; i < yarn.tail.length; i++) {
      const prev = yarn.tail[i - 1];
      const cur = yarn.tail[i];
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d > segLen) {
        cur.x = prev.x + (dx / d) * segLen;
        cur.y = prev.y + (dy / d) * segLen;
      }
    }

    // Draw trailing wool strand
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(yarn.tail[0].x, yarn.tail[0].y);
    for (let i = 1; i < yarn.tail.length - 1; i++) {
      const xc = (yarn.tail[i].x + yarn.tail[i + 1].x) * 0.5;
      const yc = (yarn.tail[i].y + yarn.tail[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(yarn.tail[i].x, yarn.tail[i].y, xc, yc);
    }
    const lastNode = yarn.tail[yarn.tail.length - 1];
    ctx.lineTo(lastNode.x, lastNode.y);
    ctx.strokeStyle = '#050505';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#e9b53a';
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.restore();

    // Soft ground shadow
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(
      yarn.x,
      yarn.y + yarn.radius * 0.86,
      yarn.radius * (yarn.dragging ? 0.85 : 1.04),
      yarn.radius * 0.36,
      0,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = yarn.dragging ? 'rgba(5, 5, 5, 0.1)' : 'rgba(5, 5, 5, 0.16)';
    ctx.fill();
    ctx.restore();

    // Ball body with squash/stretch and spinning wool wrap arcs
    const sx = 1 + yarn.squash * 0.65;
    const sy = 1 - yarn.squash * 0.45;
    const liftY = yarn.dragging ? -6 : 0;

    ctx.save();
    ctx.translate(yarn.x, yarn.y + liftY);
    ctx.rotate(yarn.squashAngle);
    ctx.scale(sx, sy);
    ctx.rotate(-yarn.squashAngle);
    ctx.rotate(yarn.angle);

    // Base amber wool sphere
    ctx.beginPath();
    ctx.arc(0, 0, yarn.radius, 0, Math.PI * 2);
    ctx.fillStyle = '#e9b53a';
    ctx.fill();

    // Clip to sphere for wound strand texture
    ctx.save();
    ctx.clip();

    // Soft warm shading crescent
    ctx.beginPath();
    ctx.arc(5, 6, yarn.radius * 0.96, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(181, 126, 16, 0.36)';
    ctx.fill();

    // Wool strand arcs
    ctx.strokeStyle = 'rgba(5, 5, 5, 0.42)';
    ctx.lineWidth = 1.65;
    const drawStrandSet = (rot: number): void => {
      ctx.save();
      ctx.rotate(rot);
      for (const offset of [-11, -4, 4, 11]) {
        ctx.beginPath();
        ctx.arc(offset, 0, yarn.radius * 0.88, -Math.PI * 0.44, Math.PI * 0.44);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawStrandSet(0.35);
    drawStrandSet(1.55);
    drawStrandSet(2.65);

    // Soft specular wool highlight
    ctx.beginPath();
    ctx.arc(-7, -7, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(246, 246, 243, 0.42)';
    ctx.fill();
    ctx.restore();

    // Crisp tactile ink outline
    ctx.beginPath();
    ctx.arc(0, 0, yarn.radius, 0, Math.PI * 2);
    ctx.strokeStyle = '#050505';
    ctx.lineWidth = 2.1;
    ctx.stroke();

    ctx.restore();
  };

  const step = (dt: number): void => {
    if (!isActive) return;

    const rect = workspaceEl.getBoundingClientRect();
    workspaceW = Math.max(320, rect.width);
    workspaceH = Math.max(320, rect.height);

    // Catnip zoomies autopilot loop
    if (zoomiesTimer > 0) {
      zoomiesTimer = Math.max(0, zoomiesTimer - dt);
      zoomiesAngle += dt * 5.8;
      const cx = rect.left + workspaceW * 0.5;
      const cy = rect.top + workspaceH * 0.46;
      const rx = Math.min(workspaceW * 0.32, 260);
      const ry = Math.min(workspaceH * 0.24, 150);
      const zx = cx + Math.cos(zoomiesAngle) * rx;
      const zy = cy + Math.sin(zoomiesAngle * 1.5) * ry;
      controller.pointerMove(zx, zy, performance.now());
    }

    // Yarn physics integration
    if (!yarn.dragging) {
      const friction = Math.exp(-dt * 2.15);
      yarn.vx *= friction;
      yarn.vy *= friction;
      yarn.omega *= Math.exp(-dt * 2.4);

      if (Math.hypot(yarn.vx, yarn.vy) < 4) {
        yarn.vx = 0;
        yarn.vy = 0;
      }

      yarn.x += yarn.vx * dt;
      yarn.y += yarn.vy * dt;
      yarn.angle += yarn.omega * dt + (yarn.vx * dt) / Math.max(14, yarn.radius);

      const pad = yarn.radius + 14;
      const minX = pad;
      const maxX = Math.max(minX + 20, workspaceW - pad);
      const minY = pad + 8;
      const maxY = Math.max(minY + 40, workspaceH - 114 - yarn.radius);
      const bounce = 0.76;

      if (yarn.x < minX) {
        yarn.x = minX;
        yarn.vx = Math.abs(yarn.vx) * bounce;
        yarn.omega *= -0.7;
        yarn.squash = Math.min(0.32, Math.abs(yarn.vx) / 1400);
        yarn.squashAngle = 0;
      } else if (yarn.x > maxX) {
        yarn.x = maxX;
        yarn.vx = -Math.abs(yarn.vx) * bounce;
        yarn.omega *= -0.7;
        yarn.squash = Math.min(0.32, Math.abs(yarn.vx) / 1400);
        yarn.squashAngle = 0;
      }

      if (yarn.y < minY) {
        yarn.y = minY;
        yarn.vy = Math.abs(yarn.vy) * bounce;
        yarn.squash = Math.min(0.32, Math.abs(yarn.vy) / 1400);
        yarn.squashAngle = Math.PI * 0.5;
      } else if (yarn.y > maxY) {
        yarn.y = maxY;
        yarn.vy = -Math.abs(yarn.vy) * bounce;
        yarn.squash = Math.min(0.32, Math.abs(yarn.vy) / 1400);
        yarn.squashAngle = Math.PI * 0.5;
      }
    }

    yarn.squash *= Math.exp(-dt * 12);

    // Step sparkle particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      p.vx *= Math.exp(-dt * 3.2);
      p.vy = p.vy * Math.exp(-dt * 3.2) + 180 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rotation += p.vRot * dt;
    }

    // Draw overlay canvas
    const ctx = sizeCanvasHiDPI(canvasEl, workspaceW, workspaceH);
    if (!ctx) return;
    ctx.clearRect(0, 0, workspaceW, workspaceH);
    drawYarnBall(ctx);
    for (const p of particles) drawSparkle(ctx, p);
  };

  const resize = (): void => {
    const rect = workspaceEl.getBoundingClientRect();
    workspaceW = Math.max(320, rect.width);
    workspaceH = Math.max(320, rect.height);
    clampYarnInside();
    for (const ic of icons) {
      ic.x = Math.max(10, Math.min(workspaceW - 102, ic.x));
      ic.y = Math.max(12, Math.min(workspaceH - 190, ic.y));
      ic.el.style.left = `${ic.x}px`;
      ic.el.style.top = `${ic.y}px`;
    }
  };

  const setActive = (active: boolean): void => {
    isActive = active;
    if (!active) {
      hideContextMenu();
      if (yarn.dragging) {
        yarn.dragging = false;
        yarn.pointerId = -1;
        controller.drop();
      }
    } else {
      resize();
    }
  };

  const destroy = (): void => {
    unsubHit();
    workspaceEl.removeEventListener('pointerdown', onWorkspacePointerDown);
    window.removeEventListener('pointermove', onWindowPointerMove);
    window.removeEventListener('pointerup', endYarnDrag);
    window.removeEventListener('pointercancel', endYarnDrag);
    window.removeEventListener('pointerdown', onGlobalClickCloseMenu);
    for (const win of openWindows.values()) win.remove();
    openWindows.clear();
  };

  return {
    step,
    resize,
    setActive,
    tossYarn,
    sprinkleCatnip,
    destroy,
  };
}
