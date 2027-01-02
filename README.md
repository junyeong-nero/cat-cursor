# PawKit

An open-source procedural **3D-to-2D SDF companion engine**, interactive web workbench, and lightweight cross-platform desktop overlay — inspired by classic `oneko` (1989).

Every companion trots after your pointer, leaps into a parabolic swat when you click, curls into a roll when you scroll, purrs in a happy 360° spin when gently petted, tumbles dizzy if you shake the mouse, cries on demand, and curls up for a nap when idle — rendered live at 60fps with **zero sprite sheets** and **zero audio files**.

**[Try the Live Web Workbench & Playground →](https://junyeong-nero.github.io/pawkit/)**

![PawKit Interactive Workbench](docs/screenshots/landing.png)

---

## Highlights

- **Zero-asset procedural 3D→2D SDF renderer (`@pawkit/engine`)**
  - Analytical 2-bone IK limbs with 4-foot ground locking, arched spine & neck, sculpted ears, and a 12-segment 3D spline tail with ground-plane sliding collision.
  - Articulated 3D ellipsoids projected onto a 22° top-angled plane into a 2D smooth-minimum signed distance field (SDF), contoured live via Marching Squares for crisp sticker outlines and depth-contrast rim lighting.
  - 3D skull surface-projected decals (gaze-tracking eyes, blinks, happy `^ ^`, dizzy spirals `@ @`, odd-eye support, mouths & fangs, forehead spinner) and 7 comic FX layers (click shockwaves, orbiting stars, floating hearts, `Zzz`, purr vibration arcs, boiling speech bubbles).
- **16 procedural companions & 6 3D hats across 10 species rigs**
  - **9 Cats**: Black Cat, Orange Tabby, Tuxedo, Calico, Siamese, Odd-Eye White, Grey Tabby, British Shorthair, and floating Ghost Cat.
  - **7 Animal Friends**: Capybara, Shiba Inu, Corgi, Chonky Panda, Chonky Bunny (hopper rig), Derpy Duck (biped rig), and Red Panda.
  - **6 Hats**: Tangerine, Frog Hat, Ribbon, Bread Toast, Crown, and Sprout — aligned automatically to each species' 3D skull rig.
- **16 expressive procedural animations**
  - `idle`, `walk`, `run`, `sit`, `loading`, `lieDown`, `sleep`, `wake`, `pawLeft`, `pawRight`, `pawBoth`, `spinFall`, `purr360`, `stretch`, `meow`, `roll`
  - Hermite spline keyframing with impact tangents, follow-through lag, parabolic pounce-to-swat leaps, and C2 quintic pose crossfades.
- **Zero-asset Web Audio synthesizer**
  - Synthesizes species-specific cries (`MEOW!`, `BOO!`, `CHILL`, `BORK!`, `WOOF!`, `NOM!`, `BOING!`, `QUACK!`, `SQUEAK!`), soft paw swats, 26 Hz amplitude-modulated purring, dizzy sparkles, roll cues, and subtle footsteps via Web Audio API.
- **Interactive Web Studio & Playground (`@pawkit/web`)**
  - **Workbench Landing**: Live procedural stage with instant animal/hat/action switches and a real-time **IK Bones (`B`)** skeleton overlay.
  - **Play View**: Live companion cursor + kickable/draggable physics yarn ball, draggable desktop icons, mini windows, context menu, and a 12-action live thumbnail dock.
  - **Sprite Sheet Inspector**: Frame-by-frame scrubber, 8-direction compass dial, speed controls (`0.25×`–`2×`), **Show bones** IK overlay, and All-Clips Strip Grid.
  - **Square 1:1 Mode**: Self-contained 1:1 frame with `Playground`, `Sprite sheet` (4×4 live grid), and `Mechanism` rig inspector tabs.
- **Ultra-lightweight Native macOS App + Cross-Platform Desktop Overlay (`@pawkit/desktop`)**
  - **macOS Native Shell**: Pure **Swift + AppKit + WKWebView** (`PawKit.app`) — **~908KB bundle**, ~85% less RAM than Electron, 120Hz global click detection even without Accessibility permission, fullscreen auto-fade, and menu bar Companion Studio.
  - **Windows & Linux X11**: Sandboxed transparent, frameless, click-through Electron overlay with system tray controls and global shortcuts.

---

## Previews

| 16 Companions & Species Rigs | 3D Hat Alignment | Interactive Playground & Inspector |
| --- | --- | --- |
| ![Companions](docs/screenshots/companions.png) | ![Hats](docs/screenshots/hats.png) | ![Playground](docs/screenshots/playground.png) |

---

## Monorepo Structure

```text
pawkit/
├── packages/
│   ├── cat-engine/   # @pawkit/engine — Pure TypeScript 3D→2D SDF renderer, 10 species rigs, clips, controller & Web Audio synth
│   ├── web/          # @pawkit/web — Vite multi-page interactive workbench & playground
│   └── desktop/      # @pawkit/desktop — 908KB native Swift macOS app + cross-platform Electron overlay
├── scripts/
│   └── visual-verify.py
├── docs/screenshots/
├── LICENSE           # MIT
└── package.json
```

---

## Getting Started

### Prerequisites

- **Node.js 20+** and **pnpm 10+**
- *(macOS native app)* Xcode Command Line Tools (`swiftc`)

### Run Web Workbench & Playground

```bash
pnpm install
pnpm build:engine
pnpm dev
```

Open:
- Workbench: `http://localhost:4173/`
- Playground: `http://localhost:4173/playground.html`

### Build & Run Native macOS App (`~908KB PawKit.app`)

```bash
pnpm install
pnpm build:engine
pnpm --filter @pawkit/desktop build:mac-app
open "packages/desktop/release/PawKit.app"
```

To install directly into `/Applications/PawKit.app`:

```bash
pnpm --filter @pawkit/desktop install:mac
```

### Run Cross-Platform Electron Overlay (Windows / Linux / macOS)

```bash
pnpm install
pnpm build
pnpm dev:desktop
```

### Typecheck, Test & Build Everything

```bash
pnpm typecheck
pnpm test
pnpm build
```

Package Electron distributables (`.exe` on Windows, `.AppImage`/`.deb` on Linux, `.dmg`/`.zip` on macOS):

```bash
pnpm --filter @pawkit/desktop package
```

---

## Controls & Gestures

### Pointer & Gestures
- **Move**: Walks at normal pace, breaks into a gallop when moving fast
- **Left / Right / Middle Click**: Parabolic leap & paw swat (rapid clicks chain!)
- **Scroll Wheel**: Tucks into a ball and rolls continuously
- **Gentle back-and-forth petting**: Triggers a happy 360° purr spin with floating hearts
- **Vigorous shake**: Triggers a dizzy spin-and-fall tumble with orbiting stars
- **Stop moving**: Sits, lies down, and curls up for a nap with `Zzz`

### Keyboard Shortcuts
- **Workbench**: `M` cry · `C` cycle companion · `H` cycle hat · `B` toggle IK bones · `P` pause cursor · `S` toggle sound
- **Playground**: `Space` cry · `1–9` / `C` switch companion · `H` hats · `B` toggle IK bones · `← / →` step frames in Sprite Sheet
- **Desktop Global Shortcuts**: `Cmd/Ctrl+Shift+M` cry · `Cmd/Ctrl+Shift+P` pause/resume · `Cmd/Ctrl+Shift+C` cycle companion · `Cmd/Ctrl+Shift+S` open Companion Studio

---

## Platform Notes (Desktop App)

- **macOS**: Pointer tracking and 120Hz global click swats work immediately. For system-wide scroll rolls and volume-key cries outside the app, grant **Accessibility** permission in *System Settings → Privacy & Security → Accessibility*.
- **Windows**: Runs a transparent click-through overlay with a system tray icon for switching companions, hats, sizing (`0.25×`–`2.5×`), audio, tricks, and pause/resume.
- **Linux**: Targets **X11 (Xorg)** with an active compositor (GNOME, KDE, Picom, etc.). On Wayland sessions, run under XWayland / an X11 session for global pointer coordinates.

---

## License

MIT License — see [LICENSE](LICENSE).
