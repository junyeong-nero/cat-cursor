# Cat Cursor

An open-source, clean-room procedural 3D-to-2D cat cursor engine, interactive web playground, and cross-platform transparent desktop overlay app.

A small procedural cat trots after your mouse pointer, swats when you click, tumbles into a roll when you scroll, purrs in a happy 360° spin when gently petted, spins into a dizzy flop if you shake the mouse, meows on demand, and curls up for a nap when left alone — rendered live at 60fps with zero sprite sheets and zero audio files.

![Cat Cursor Landing](docs/screenshots/landing.png)

---

## Highlights

- **Zero-asset procedural 3D→2D SDF renderer (`@cat-cursor/engine`)**
  - Analytical 2-bone IK legs, arched spine & neck, sculpted tapered ears, and a 12-segment 3D tail with ground-plane sliding collision.
  - 3D ellipsoids projected onto a 22° top-angled plane into a 2D smooth-minimum signed distance field (SDF), contoured via Marching Squares with crisp sticker outlines and depth-contrast rim lighting.
  - 3D skull surface-projected decals: gaze-tracking eyes (blink, happy `^ ^`, dizzy spirals `@ @`, odd-eye support), open mouth with tongue & twin fangs, and an 8-spoke forehead loading spinner.
  - 7 comic FX layers: orbiting 3D stars, floating hearts, rising `Zzz`, paw impact bursts, purr vibration arcs, and a hand-drawn boiling `MEOW!` speech bubble clamped to viewport bounds.
- **16 expressive procedural animations**
  - `idle`, `walk`, `run`, `sit`, `loading`, `lieDown`, `sleep`, `wake`, `pawLeft`, `pawRight`, `pawBoth`, `spinFall`, `purr360`, `stretch`, `meow`, `roll`
  - Hermite spline keyframing with impact tangents, follow-through lag on ears/tail/head, 4-foot IK foot-locking step planner, and C2 quintic pose crossfades.
- **6 procedural coats**
  - **Black**, **Orange Tabby**, **Tuxedo**, **Calico**, **Siamese**, and **Odd-Eye White**.
- **Zero-asset Web Audio synthesizer**
  - Synthesizes formant-filtered meows, soft paw swats, 26 Hz amplitude-modulated purring, dizzy sparkles, roll cues, wake trills, and subtle footsteps directly via Web Audio API.
- **Interactive Web Landing & Playground (`@cat-cursor/web`)**
  - **Landing Page**: Hero showcase with live trick cycling, gaze tracking, live full-page cat cursor, coat switcher, and OS setup guide modal.
  - **Play View**: Live cat cursor + physics yarn ball (kickable & draggable), draggable desktop icons (`purr-notes.txt`, `catnip/`), mini windows, frosted context menu, and a 12-action live thumbnail Dock.
  - **Sprite Sheet Inspector**: Frame-by-frame scrubber, 8-direction compass dial, speed controls (`0.25×`–`2×`), **Show bones** IK overlay, and interactive All-Clips Strip Grid.
  - **Square 1:1 Mode**: Self-contained 1:1 frame with `Playground`, `Sprite sheet` (live 4×4 grid), and `Mechanism` rig inspector tabs.
- **Cross-Platform Desktop Overlay App (`@cat-cursor/desktop`)**
  - Sandboxed transparent, frameless, click-through, always-on-top Electron overlay (`Windows`, `macOS`, `Linux X11`) with system tray controls and global shortcuts.
  - Native **macOS Swift 6 input helper** (`CGEventTap`) for system-wide click swats, right-click swats, scroll-wheel rolls, and volume-key meows, with automatic polling fallback when Accessibility permission is not granted.

---

## Previews

| Interactive Playground & Toys | Sprite Sheet Inspector | All 16 Clips (4×4 Live) |
| --- | --- | --- |
| ![Playground](docs/screenshots/playground.png) | ![Sprite Sheet](docs/screenshots/sprite-sheet.png) | ![All Clips](docs/screenshots/all-clips.png) |

---

## Monorepo Structure

```text
cat-cursor/
├── packages/
│   ├── cat-engine/   # Pure TypeScript procedural 3D→2D SDF engine, clips, controller & Web Audio synth
│   ├── web/          # Vite multi-page web app (Landing page + full Interactive Playground)
│   └── desktop/      # Electron transparent overlay + system tray + macOS Swift 6 global input helper
├── scripts/
│   └── visual-verify.py  # Playwright multi-view screenshot & console-error verification harness
├── docs/screenshots/
├── LICENSE           # MIT
└── package.json
```

---

## Getting Started

### Prerequisites

- **Node.js 20+** and **pnpm 10+**
- *(macOS desktop native helper)* Xcode Command Line Tools (`swiftc`) — compiled automatically during `pnpm build`

### Install & Run Web App (Landing + Playground)

```bash
pnpm install
pnpm build:engine
pnpm dev
```

Open:
- Landing page: `http://localhost:4173/`
- Playground: `http://localhost:4173/playground.html`

### Run Desktop Overlay App

```bash
pnpm install
pnpm build
pnpm dev:desktop
```

### Build, Typecheck & Test Everything

```bash
pnpm typecheck
pnpm test
pnpm build
```

Package desktop distributables (`.dmg`/`.zip` on macOS, `.exe` on Windows, `.AppImage`/`.deb` on Linux):

```bash
pnpm --filter @cat-cursor/desktop package
```

---

## Controls & Gestures

### Pointer & Gestures
- **Move**: Walks at normal pace, breaks into a gallop when moving fast
- **Left / Right / Middle Click**: Left paw swat, right paw swat, double-paw pounce (rapid clicks chain!)
- **Scroll Wheel**: Tucks into a ball and rolls continuously
- **Gentle back-and-forth petting**: Triggers a happy 360° purr spin with floating hearts
- **Vigorous shake**: Triggers a dizzy spin-and-fall tumble with orbiting stars
- **Stop moving**: Sits after a moment, lies down, and curls up for a nap with `Zzz`

### Keyboard Shortcuts
- **Landing**: `M` meow · `C` cycle coat · `P` pause cursor · `S` toggle sound
- **Playground**: `Space` meow · `1–6` switch coat · `B` toggle IK bones overlay · `← / →` step frames in Sprite Sheet
- **Desktop Global Shortcuts**: `Cmd/Ctrl+Shift+M` meow · `Cmd/Ctrl+Shift+P` pause/resume · `Cmd/Ctrl+Shift+C` cycle coat

---

## Platform Notes (Desktop App)

- **macOS**: Pointer tracking works immediately. To enable system-wide click swats, scroll rolls, and volume-key meows outside the app, grant **Accessibility** permission in *System Settings → Privacy & Security → Accessibility* (also accessible directly from the menu bar tray icon).
- **Windows**: Runs a transparent click-through overlay with a system tray icon for switching coats, sizing, audio, tricks, and pause/resume.
- **Linux**: Targets **X11 (Xorg)** with an active compositor (GNOME, KDE, Picom, etc.). On Wayland sessions, run under XWayland / an X11 session for global pointer coordinates.

---

## License

MIT License — see [LICENSE](LICENSE).
