import './styles/shared.css';
import './styles/landing.css';

import {
  CLIPS,
  MEOW_TIMING,
  applyMeowOverlay,
  clamp,
  clonePose,
  createCatAudio,
  createCatController,
  drawCat,
  getAccessoryStyle,
  getCoatStyle,
  lerp,
  lerpPose,
  smoothstep,
  type AccessoryId,
  type CatPoseData,
  type ClipName,
  type CoatId,
} from '@pawkit/engine';
import {
  arrowRightSvg,
  bonesSvg,
  checkSvg,
  closeSvg,
  copySvg,
  githubSvg,
  linuxSvg,
  logoWordmarkSvg,
  macosSvg,
  soundOffSvg,
  soundOnSvg,
  windowsSvg,
} from './icons.js';
import { createCompanionPicker, type CompanionPickerInstance } from './picker.js';
import {
  ORDERED_ACCESSORIES,
  ORDERED_COATS,
  SIZE_SCALE_MAX,
  SIZE_SCALE_MIN,
  clampSizeScale,
  getEngineBaseScale,
  isEditableElement,
  isFinePointer,
  isInteractiveTarget,
  loadSavedAccessory,
  loadSavedCoat,
  loadSavedSizeScale,
  loadSavedVolume,
  loadSoundEnabled,
  prefersReducedMotion,
  resolveAccessoryForCoatChange,
  saveAccessory,
  saveCoat,
  saveSizeScale,
  saveSoundEnabled,
  sizeCanvasHiDPI,
  wireAudioToController,
} from './shared.js';

type DesktopOS = 'windows' | 'macos' | 'linux';

interface OsSetupSpec {
  shell: string;
  commands: string;
  noteHtml: string;
}

const OS_SETUP: Record<DesktopOS, OsSetupSpec> = {
  macos: {
    shell: 'zsh / Terminal',
    commands: [
      'git clone https://github.com/junyeong-nero/pawkit.git',
      'cd pawkit',
      'pnpm install && pnpm build:engine',
      'pnpm --filter @pawkit/desktop build:mac-app',
      'open "packages/desktop/release/PawKit.app"',
    ].join('\n'),
    noteHtml:
      '<strong>Native macOS Swift + WKWebView app (~908KB):</strong> Pointer tracking and 120Hz global click swats work immediately. For system-wide scroll rolls and volume-key cries, grant permission in <em>System Settings → Privacy &amp; Security → Accessibility</em>.',
  },
  windows: {
    shell: 'PowerShell',
    commands: [
      'git clone https://github.com/junyeong-nero/pawkit.git',
      'cd pawkit',
      'pnpm install && pnpm build:engine',
      'pnpm dev:desktop',
    ].join('\n'),
    noteHtml:
      '<strong>Windows note:</strong> Runs a transparent click-through overlay across monitors. Use the system tray icon to switch companions, hats, size, or pause anytime.',
  },
  linux: {
    shell: 'bash',
    commands: [
      'git clone https://github.com/junyeong-nero/pawkit.git',
      'cd pawkit',
      'pnpm install && pnpm build:engine',
      'pnpm dev:desktop',
    ].join('\n'),
    noteHtml:
      '<strong>Linux X11 / Wayland note:</strong> Transparent click-through overlay works out of the box on X11 with a compositor (GNOME, KDE, Picom). On Wayland sessions, run with <code>XDG_SESSION_TYPE=x11</code> or XWayland for global cursor coordinates.',
  },
};

interface HeroTrick {
  clip: ClipName;
  label: string;
  shortLabel: string;
  heading: number;
  holdSec: number;
}

const HERO_TRICKS: readonly HeroTrick[] = [
  { clip: 'idle', label: 'Curious Idle', shortLabel: 'Idle', heading: -0.72, holdSec: 3.1 },
  { clip: 'walk', label: 'Trotting Walk', shortLabel: 'Walk', heading: -0.78, holdSec: 3.0 },
  { clip: 'pawRight', label: 'Playful Swat', shortLabel: 'Swat', heading: -0.68, holdSec: 2.0 },
  { clip: 'purr360', label: 'Happy Purr 360°', shortLabel: 'Purr', heading: -0.64, holdSec: 3.1 },
  { clip: 'meow', label: 'Species Cry', shortLabel: 'Cry', heading: -0.58, holdSec: 2.2 },
  { clip: 'stretch', label: 'Big Stretch', shortLabel: 'Stretch', heading: 0.72, holdSec: 2.8 },
  { clip: 'roll', label: 'Scroll Roll', shortLabel: 'Roll', heading: -0.75, holdSec: 2.5 },
  { clip: 'pawBoth', label: 'Double Pounce', shortLabel: 'Pounce', heading: -0.52, holdSec: 2.1 },
  { clip: 'spinFall', label: 'Dizzy Tumble', shortLabel: 'Dizzy', heading: -0.62, holdSec: 3.6 },
  { clip: 'sit', label: 'Cozy Sit', shortLabel: 'Sit', heading: -0.66, holdSec: 2.8 },
];

const FEATURED_COATS: readonly CoatId[] = [
  'black',
  'orange',
  'ghost',
  'capybara',
  'shiba',
  'corgi',
  'duck',
  'redPanda',
];

const QUICK_TRICK_INDICES: readonly number[] = [1, 2, 3, 6, 5, 8, 4];

function hydrateStaticIcons(): void {
  const brand = document.getElementById('brand-logo');
  if (brand) brand.innerHTML = logoWordmarkSvg();

  const navGh = document.getElementById('nav-github');
  if (navGh) navGh.innerHTML = `${githubSvg(16)}<span>GitHub</span>`;

  const ctaBtn = document.getElementById('btn-playground-cta');
  if (ctaBtn) ctaBtn.innerHTML = `<span>Launch Interactive Playground</span>${arrowRightSvg(16)}`;

  const bonesIcon = document.getElementById('hero-bones-icon');
  if (bonesIcon) bonesIcon.innerHTML = bonesSvg(14);

  document.querySelectorAll<HTMLElement>('[data-os-icon="windows"]').forEach((el) => {
    el.innerHTML = windowsSvg(14);
  });
  document.querySelectorAll<HTMLElement>('[data-os-icon="macos"]').forEach((el) => {
    el.innerHTML = macosSvg(14);
  });
  document.querySelectorAll<HTMLElement>('[data-os-icon="linux"]').forEach((el) => {
    el.innerHTML = linuxSvg(14);
  });

  const modalClose = document.getElementById('modal-close');
  if (modalClose) modalClose.innerHTML = closeSvg(17);
}

function initLanding(): void {
  hydrateStaticIcons();

  const baseScale = getEngineBaseScale();
  const reducedMotion = prefersReducedMotion();
  let activeCoat: CoatId = loadSavedCoat();
  let activeAccessory: AccessoryId = loadSavedAccessory();
  let sizeScale = loadSavedSizeScale();
  let soundEnabled = loadSoundEnabled();
  let showBones = false;
  let cursorPaused = false;
  let pickerOpen = false;
  let fullscreenActive = Boolean(document.fullscreenElement);

  const audio = createCatAudio();
  audio.setVolume(loadSavedVolume());
  audio.setEnabled(soundEnabled);

  const playActiveCry = (loudness: number): void => {
    audio.playCry(getCoatStyle(activeCoat).soundKind, loudness);
  };

  const unlockAudioOnce = (): void => {
    audio.unlock();
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { once: true, passive: true });
  window.addEventListener('keydown', unlockAudioOnce, { once: true, passive: true });

  // Toast helper
  const toastEl = document.getElementById('toast-pill');
  let toastTimer: number | null = null;
  const showToast = (msg: string): void => {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-visible');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('is-visible');
    }, 1700);
  };

  // Visual Companion & Wardrobe Picker
  let picker: CompanionPickerInstance | null = null;

  const heroRigBadge = document.getElementById('hero-rig-badge');
  const quickCoatStrip = document.getElementById('quick-coat-strip');
  const quickHatStrip = document.getElementById('quick-hat-strip');
  const quickTrickStrip = document.getElementById('quick-trick-strip');
  const bonesToggleBtn = document.getElementById('hero-bones-toggle');

  const syncWorkbenchBadges = (): void => {
    const style = getCoatStyle(activeCoat);
    if (heroRigBadge) {
      const rigLabel = style.rigId ?? style.species;
      heroRigBadge.textContent = `${style.label} · ${rigLabel} rig`;
    }
    if (quickCoatStrip) {
      quickCoatStrip.querySelectorAll<HTMLButtonElement>('[data-quick-coat]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.quickCoat === activeCoat);
      });
    }
    if (quickHatStrip) {
      quickHatStrip.querySelectorAll<HTMLButtonElement>('[data-quick-hat]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.quickHat === activeAccessory);
      });
    }
  };

  const applyCoat = (coat: CoatId, announce = false): void => {
    const prevCoat = activeCoat;
    const nextAccessory = resolveAccessoryForCoatChange(coat, activeAccessory, prevCoat);
    activeCoat = coat;
    saveCoat(coat);
    if (nextAccessory !== activeAccessory) {
      activeAccessory = nextAccessory;
      saveAccessory(activeAccessory);
    }
    picker?.setState(activeCoat, activeAccessory);
    syncWorkbenchBadges();
    if (announce) {
      const style = getCoatStyle(coat);
      const hatSuffix =
        activeAccessory !== 'none' ? ` · ${getAccessoryStyle(activeAccessory).label}` : '';
      showToast(`${style.label}${hatSuffix}`);
    }
  };

  const applyAccessory = (accessory: AccessoryId, announce = false): void => {
    activeAccessory = accessory;
    saveAccessory(accessory);
    picker?.setState(activeCoat, activeAccessory);
    syncWorkbenchBadges();
    if (announce) {
      const acc = getAccessoryStyle(accessory);
      showToast(accessory === 'none' ? 'Hat removed' : `Hat: ${acc.label}`);
    }
  };

  const pickerMount = document.getElementById('companion-picker-mount');
  if (pickerMount) {
    picker = createCompanionPicker({
      mount: pickerMount,
      initialCoat: activeCoat,
      initialAccessory: activeAccessory,
      onSelectCoat: (coat) => {
        audio.unlock();
        applyCoat(coat, true);
      },
      onSelectAccessory: (acc) => {
        audio.unlock();
        applyAccessory(acc, true);
      },
      onOpenChange: (isOpen) => {
        pickerOpen = isOpen;
        syncCursorState();
      },
    });
  }

  // Hydrate quick workbench companion & hat chips
  if (quickCoatStrip) {
    for (const coatId of FEATURED_COATS) {
      const style = getCoatStyle(coatId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-chip';
      btn.dataset.quickCoat = coatId;
      btn.innerHTML = `<span class="wb-chip-dot" style="background:${style.swatch}"></span><span>${style.label}</span>`;
      btn.addEventListener('click', () => {
        audio.unlock();
        applyCoat(coatId, true);
        playActiveCry(0.45);
      });
      quickCoatStrip.appendChild(btn);
    }

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'wb-chip is-accent';
    allBtn.textContent = 'All 16…';
    allBtn.addEventListener('click', () => {
      picker?.open();
    });
    quickCoatStrip.appendChild(allBtn);
  }

  if (quickHatStrip) {
    for (const accId of ORDERED_ACCESSORIES) {
      const acc = getAccessoryStyle(accId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-chip';
      btn.dataset.quickHat = accId;
      btn.textContent = acc.label;
      btn.addEventListener('click', () => {
        audio.unlock();
        applyAccessory(accId, true);
      });
      quickHatStrip.appendChild(btn);
    }
  }

  // Live IK Bones toggle
  const syncBonesUi = (): void => {
    if (!bonesToggleBtn) return;
    bonesToggleBtn.classList.toggle('is-active', showBones);
    bonesToggleBtn.setAttribute('aria-pressed', String(showBones));
  };
  const toggleBones = (): void => {
    showBones = !showBones;
    syncBonesUi();
    showToast(showBones ? 'IK skeleton overlay on' : 'IK skeleton overlay off');
  };
  bonesToggleBtn?.addEventListener('click', toggleBones);
  syncBonesUi();

  // Sound toggle button
  const soundBtn = document.getElementById('sound-toggle');
  const syncSoundUi = (): void => {
    if (!soundBtn) return;
    soundBtn.innerHTML = soundEnabled ? soundOnSvg(17) : soundOffSvg(17);
    soundBtn.setAttribute('aria-pressed', String(soundEnabled));
    soundBtn.title = soundEnabled ? 'Mute sound (S)' : 'Unmute sound (S)';
  };
  const toggleSound = (): void => {
    audio.unlock();
    soundEnabled = !soundEnabled;
    audio.setEnabled(soundEnabled);
    saveSoundEnabled(soundEnabled);
    syncSoundUi();
    showToast(soundEnabled ? 'Sound on' : 'Sound muted');
    if (soundEnabled) playActiveCry(0.45);
  };
  soundBtn?.addEventListener('click', toggleSound);
  syncSoundUi();

  // ===================== DESKTOP SETUP MODAL =====================
  const modalEl = document.getElementById('desktop-modal');
  const modalCloseBtn = document.getElementById('modal-close');
  const modalShellEl = document.getElementById('modal-shell-label');
  const modalCodeEl = document.getElementById('modal-cmd-code');
  const modalNoteEl = document.getElementById('modal-os-note');
  const copyCmdBtn = document.getElementById('copy-cmd-btn');
  const modalTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-modal-os]'));

  let currentModalOs: DesktopOS = 'macos';
  let modalOpen = false;
  let copyResetTimer: number | null = null;
  let syncCursorState = (): void => {};

  const setCopyIdle = (): void => {
    if (!copyCmdBtn) return;
    copyCmdBtn.classList.remove('is-copied');
    copyCmdBtn.innerHTML = `${copySvg(14)}<span>Copy</span>`;
  };

  const renderModalOs = (os: DesktopOS): void => {
    currentModalOs = os;
    const spec = OS_SETUP[os];
    if (modalShellEl) modalShellEl.textContent = spec.shell;
    if (modalCodeEl) modalCodeEl.textContent = spec.commands;
    if (modalNoteEl) modalNoteEl.innerHTML = spec.noteHtml;
    for (const tab of modalTabs) {
      const active = tab.dataset.modalOs === os;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    setCopyIdle();
  };

  const openModal = (os: DesktopOS): void => {
    picker?.close();
    renderModalOs(os);
    modalOpen = true;
    modalEl?.classList.add('is-open');
    modalEl?.setAttribute('aria-hidden', 'false');
    syncCursorState();
    modalCloseBtn?.focus();
  };

  const closeModal = (): void => {
    modalOpen = false;
    modalEl?.classList.remove('is-open');
    modalEl?.setAttribute('aria-hidden', 'true');
    syncCursorState();
  };

  document.querySelectorAll<HTMLButtonElement>('[data-open-os]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const os = (btn.dataset.openOs as DesktopOS | undefined) ?? 'macos';
      openModal(os);
    });
  });

  modalTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const os = (tab.dataset.modalOs as DesktopOS | undefined) ?? 'macos';
      renderModalOs(os);
    });
  });

  modalCloseBtn?.addEventListener('click', closeModal);
  modalEl?.addEventListener('click', (e) => {
    if (e.target === modalEl) closeModal();
  });

  copyCmdBtn?.addEventListener('click', async () => {
    const cmdText = OS_SETUP[currentModalOs].commands;
    try {
      await navigator.clipboard.writeText(cmdText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = cmdText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    copyCmdBtn.classList.add('is-copied');
    copyCmdBtn.innerHTML = `${checkSvg(14)}<span>Copied</span>`;
    if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(setCopyIdle, 1800);
  });

  renderModalOs('macos');

  // ===================== HERO WORKBENCH CANVAS =====================
  const heroStage = document.getElementById('hero-stage');
  const heroCanvas = document.getElementById('hero-canvas') as HTMLCanvasElement | null;
  const heroTrickLabel = document.getElementById('hero-trick-label');

  let trickIndex = 0;
  let trickElapsed = 0;
  let crossfade = 1;
  let fromPose: CatPoseData | null = null;
  let heroMeowElapsed = -1;
  let heroLookTargetX = 0;
  let heroLookTargetY = 0;
  let heroLookX = 0;
  let heroLookY = 0;

  const sampleTrickPose = (trick: HeroTrick, elapsedSec: number): CatPoseData => {
    const def = CLIPS[trick.clip];
    const dur = Math.max(0.001, def.duration);
    const t = def.loop ? (elapsedSec % dur) / dur : Math.min(1, elapsedSec / dur);
    const sampled = clonePose(def.pose(t, trick.heading));
    sampled.root.yaw += trick.heading;
    return sampled;
  };

  const syncTrickChips = (): void => {
    if (!quickTrickStrip) return;
    quickTrickStrip.querySelectorAll<HTMLButtonElement>('[data-trick-idx]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.trickIdx) === trickIndex);
    });
  };

  const setHeroTrick = (nextIndex: number, triggerMeow = false): void => {
    const prevTrick = HERO_TRICKS[trickIndex];
    fromPose = clonePose(sampleTrickPose(prevTrick, trickElapsed));
    trickIndex = ((nextIndex % HERO_TRICKS.length) + HERO_TRICKS.length) % HERO_TRICKS.length;
    trickElapsed = 0;
    crossfade = 0;
    if (heroTrickLabel) heroTrickLabel.textContent = HERO_TRICKS[trickIndex].label;
    syncTrickChips();
    if (triggerMeow) {
      heroMeowElapsed = 0;
      audio.unlock();
      playActiveCry(0.75);
    }
  };

  const advanceHeroTrick = (triggerMeow = false): void => {
    setHeroTrick(trickIndex + 1, triggerMeow);
  };

  if (quickTrickStrip) {
    for (const idx of QUICK_TRICK_INDICES) {
      const trick = HERO_TRICKS[idx];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-chip';
      btn.dataset.trickIdx = String(idx);
      btn.textContent = trick.shortLabel;
      btn.addEventListener('click', () => {
        setHeroTrick(idx, trick.clip === 'meow');
      });
      quickTrickStrip.appendChild(btn);
    }
  }

  if (heroTrickLabel) heroTrickLabel.textContent = HERO_TRICKS[0].label;
  syncWorkbenchBadges();
  syncTrickChips();

  heroStage?.addEventListener('click', () => {
    advanceHeroTrick(true);
  });
  heroStage?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      advanceHeroTrick(true);
    }
  });

  // Track pointer globally for hero eye & head tracking
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!heroStage) return;
      const rect = heroStage.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.54;
      heroLookTargetX = clamp((e.clientX - cx) / Math.max(180, rect.width * 0.75), -1, 1);
      heroLookTargetY = clamp((e.clientY - cy) / Math.max(180, rect.height * 0.75), -1, 1);
    },
    { passive: true }
  );

  // ===================== LIVE FULL-PAGE COMPANION CURSOR =====================
  const cursorCanvas = document.getElementById('cursor-canvas') as HTMLCanvasElement | null;
  const cursorDot = document.getElementById('cursor-dot');

  const controller = createCatController({
    x: window.innerWidth * 0.32,
    y: window.innerHeight * 0.62,
    scale: baseScale * sizeScale,
    reducedMotion,
  });
  controller.setBounds(window.innerWidth, window.innerHeight);
  const unwireAudio = wireAudioToController(controller, audio, () => activeCoat);

  // Size seekbar wiring
  const sizeSliderEl = document.getElementById('size-slider') as HTMLInputElement | null;
  const sizeValueEl = document.getElementById('size-value');
  const syncSizeUi = (): void => {
    const pct = ((sizeScale - SIZE_SCALE_MIN) / (SIZE_SCALE_MAX - SIZE_SCALE_MIN)) * 100;
    if (sizeSliderEl) {
      sizeSliderEl.value = String(sizeScale);
      sizeSliderEl.style.setProperty('--size-pct', `${pct.toFixed(1)}%`);
    }
    if (sizeValueEl) {
      sizeValueEl.textContent = `${sizeScale.toFixed(2)}×`;
    }
  };
  sizeSliderEl?.addEventListener('input', () => {
    sizeScale = clampSizeScale(Number(sizeSliderEl.value));
    controller.setScale(baseScale * sizeScale);
    saveSizeScale(sizeScale);
    syncSizeUi();
  });
  syncSizeUi();

  const finePointer = isFinePointer();
  let pointerInside = false;
  let overInteractive = false;
  let detachController: (() => void) | null = null;

  const syncControllerAttachment = (): void => {
    const shouldAttach = finePointer && !cursorPaused && !modalOpen && !pickerOpen && !fullscreenActive;
    if (shouldAttach && !detachController) {
      detachController = controller.attach(window);
    } else if (!shouldAttach && detachController) {
      detachController();
      detachController = null;
      controller.drop();
      audio.stopPurr();
    }
  };

  const updateLiveClass = (): void => {
    const active = finePointer && !cursorPaused && pointerInside && !modalOpen && !pickerOpen && !fullscreenActive;
    document.documentElement.classList.toggle('live', active);
    cursorCanvas?.classList.toggle('is-hidden', !active);
    cursorDot?.classList.toggle('is-visible', active);
  };

  document.addEventListener('fullscreenchange', () => {
    fullscreenActive = Boolean(document.fullscreenElement);
    syncCursorState();
  });

  syncCursorState = (): void => {
    syncControllerAttachment();
    updateLiveClass();
  };
  syncCursorState();

  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse' && !finePointer) return;
      pointerInside = true;
      overInteractive = isInteractiveTarget(e.target);
      if (cursorDot) {
        cursorDot.style.setProperty('--cx', `${e.clientX}px`);
        cursorDot.style.setProperty('--cy', `${e.clientY}px`);
        cursorDot.classList.toggle('on-link', overInteractive);
      }
      cursorCanvas?.classList.toggle('on-link', overInteractive);
      updateLiveClass();
    },
    { passive: true }
  );

  document.addEventListener('pointerleave', () => {
    pointerInside = false;
    updateLiveClass();
  });

  window.addEventListener('resize', () => {
    controller.setBounds(window.innerWidth, window.innerHeight);
  });

  // Keyboard shortcuts: M cry, C cycle companion, H cycle hat, B toggle IK bones, P pause, S sound, Esc close modal
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalOpen) {
      closeModal();
      return;
    }
    if (isEditableElement(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();
    if (key === 'm') {
      audio.unlock();
      controller.meow(0.85);
      heroMeowElapsed = 0;
    } else if (key === 'c') {
      audio.unlock();
      const idx = ORDERED_COATS.indexOf(activeCoat);
      const next = ORDERED_COATS[(idx + 1) % ORDERED_COATS.length];
      applyCoat(next, true);
    } else if (key === 'h') {
      audio.unlock();
      const idx = ORDERED_ACCESSORIES.indexOf(activeAccessory);
      const next = ORDERED_ACCESSORIES[(idx + 1) % ORDERED_ACCESSORIES.length];
      applyAccessory(next, true);
    } else if (key === 'b') {
      toggleBones();
    } else if (key === 'p') {
      cursorPaused = !cursorPaused;
      syncCursorState();
      showToast(cursorPaused ? 'Companion cursor paused' : 'Companion cursor active');
    } else if (key === 's') {
      toggleSound();
    }
  });

  // ===================== MAIN RENDER LOOP =====================
  let lastTime = performance.now();
  let rafId = 0;

  const renderHero = (dt: number): void => {
    if (!heroCanvas || !heroStage) return;
    const rect = heroStage.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const ctx = sizeCanvasHiDPI(heroCanvas, rect.width, rect.height);
    if (!ctx) return;

    ctx.clearRect(0, 0, rect.width, rect.height);

    // Subtle technical studio reticle / ground ellipse under the procedural rig
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.69;
    const ringRx = Math.min(rect.width * 0.22, 144);
    const ringRy = ringRx * 0.34;

    ctx.save();
    // Soft ground tint ellipse
    ctx.beginPath();
    ctx.ellipse(cx, cy + 8, ringRx, ringRy, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(13, 148, 136, 0.08)';
    ctx.fill();

    // Dashed technical ground-plane ring
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.ellipse(cx, cy + 8, ringRx, ringRy, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Subtle center crosshair ticks
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - ringRx - 14, cy + 8);
    ctx.lineTo(cx - ringRx - 4, cy + 8);
    ctx.moveTo(cx + ringRx + 4, cy + 8);
    ctx.lineTo(cx + ringRx + 14, cy + 8);
    ctx.stroke();
    ctx.restore();

    // Advance showcase trick timer
    const currentTrick = HERO_TRICKS[trickIndex];
    trickElapsed += reducedMotion ? dt * 0.35 : dt;
    if (trickElapsed >= currentTrick.holdSec) {
      advanceHeroTrick(false);
    }

    let pose = clonePose(sampleTrickPose(HERO_TRICKS[trickIndex], trickElapsed));
    if (fromPose && crossfade < 1) {
      crossfade = Math.min(1, crossfade + dt / 0.38);
      pose = lerpPose(fromPose, pose, smoothstep(0, 1, crossfade));
      if (crossfade >= 1) fromPose = null;
    }

    // Smooth eye & head cursor tracking overlay
    const trackEase = 1 - Math.exp(-dt * 8);
    heroLookX = lerp(heroLookX, heroLookTargetX, trackEase);
    heroLookY = lerp(heroLookY, heroLookTargetY, trackEase);

    pose.head.yaw += heroLookX * 0.32;
    pose.head.pitch += heroLookY * 0.16;
    pose.eyes.lookX = clamp(pose.eyes.lookX + heroLookX * 0.72, -1, 1);
    pose.eyes.lookY = clamp(pose.eyes.lookY + heroLookY * 0.55, -1, 1);

    // Optional click-cry overlay on hero companion
    if (heroMeowElapsed >= 0) {
      heroMeowElapsed += dt;
      if (heroMeowElapsed <= MEOW_TIMING.duration) {
        pose = applyMeowOverlay(pose, heroMeowElapsed / MEOW_TIMING.duration, 0.85);
      } else {
        heroMeowElapsed = -1;
      }
    }

    const heroMultiplier = clamp(0.72 + (sizeScale - 0.25) * 0.22, 0.68, 1.25);
    const heroScale = baseScale * (Math.min(rect.width * 0.58, rect.height) / 132) * heroMultiplier;
    drawCat(ctx, pose, {
      x: cx,
      y: cy - rect.height * 0.02,
      scale: heroScale,
      coat: activeCoat,
      accessory: activeAccessory,
      shadow: true,
      outline: true,
      rim: true,
      fx: true,
      debugBones: showBones,
      viewBounds: [0, 0, rect.width, rect.height],
    });
  };

  const renderCursor = (dt: number, now: number): void => {
    if (!cursorCanvas) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ctx = sizeCanvasHiDPI(cursorCanvas, w, h);
    if (!ctx) return;

    if (cursorPaused || modalOpen || pickerOpen || !finePointer || !pointerInside) {
      ctx.clearRect(0, 0, w, h);
      return;
    }
    if (fullscreenActive) {
      return;
    }
    ctx.clearRect(0, 0, w, h);

    const snap = controller.update(dt, now);
    drawCat(ctx, snap.pose, {
      x: snap.x,
      y: snap.y,
      scale: snap.scale,
      coat: activeCoat,
      accessory: activeAccessory,
      shadow: true,
      outline: true,
      rim: true,
      fx: true,
      debugBones: showBones,
      viewBounds: [0, 0, w, h],
    });
  };

  const tick = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    renderHero(dt);
    renderCursor(dt, now);

    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);

  window.addEventListener('beforeunload', () => {
    window.cancelAnimationFrame(rafId);
    picker?.destroy();
    detachController?.();
    detachController = null;
    unwireAudio();
    audio.dispose();
  });
}

initLanding();
