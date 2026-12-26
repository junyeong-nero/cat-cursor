#!/usr/bin/env python3
"""
Visual & functional verification harness for @cat-cursor/web using Playwright.
Captures high-res screenshots across Landing, Modal, Mobile, Playground Play
(Action Dock + Yarn Ball + Desktop Icons + Mini Window), Sprite Sheet (3/4 SE +
Bones + expressive clips + all 6 coats), and Square 1:1 (Playground / Sheet / Mechanism).
"""

import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4173"
OUT_DIR = Path(
    sys.argv[2]
    if len(sys.argv) > 2
    else "/Users/junyeong-nero/workspace/cat-cursor/.playwright-artifacts"
)
OUT_DIR.mkdir(parents=True, exist_ok=True)


def run() -> int:
    errors: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(
            viewport={"width": 1440, "height": 900}, device_scale_factor=2
        )
        page = context.new_page()

        page.on("pageerror", lambda err: errors.append(f"[pageerror] {err}"))
        page.on(
            "console",
            lambda msg: errors.append(f"[console.error] {msg.text}")
            if msg.type == "error"
            else None,
        )

        # 1. Landing Page (Desktop)
        page.goto(f"{BASE_URL}/", wait_until="networkidle")
        page.wait_for_timeout(500)
        page.mouse.move(740, 420)
        page.wait_for_timeout(250)
        page.mouse.move(860, 470, steps=12)
        page.wait_for_timeout(450)
        page.screenshot(path=str(OUT_DIR / "01-landing-desktop.png"))

        # 2. Landing Modal (macOS setup)
        mac_btn = page.locator('[data-open-os="macos"]').first
        mac_btn.click()
        page.wait_for_timeout(300)
        page.screenshot(path=str(OUT_DIR / "02-landing-modal.png"))
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)

        # 3. Landing Page (Mobile - coarse pointer, no stray cursor cat)
        mobile_ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            has_touch=True,
            is_mobile=True,
        )
        mobile_page = mobile_ctx.new_page()
        mobile_page.on(
            "pageerror", lambda err: errors.append(f"[mobile pageerror] {err}")
        )
        mobile_page.goto(f"{BASE_URL}/", wait_until="networkidle")
        mobile_page.wait_for_timeout(600)
        mobile_page.screenshot(
            path=str(OUT_DIR / "03-landing-mobile.png"), full_page=True
        )
        mobile_ctx.close()

        # 4. Playground - Play view (Yarn ball + Desktop Icons + 12-action Dock!)
        page.goto(f"{BASE_URL}/playground.html", wait_until="networkidle")
        page.wait_for_timeout(650)
        page.mouse.move(720, 400)
        page.wait_for_timeout(350)
        page.screenshot(path=str(OUT_DIR / "04-playground-play.png"))

        # 5. Playground - Switch to Orange Tabby, trigger Meow, double-click desktop icon
        coat_buttons = page.locator("#pg-coat-picker button")
        if coat_buttons.count() >= 2:
            coat_buttons.nth(1).click()
            page.wait_for_timeout(200)
        desktop_icon = page.locator(".desktop-icon").first
        if desktop_icon.count() > 0:
            desktop_icon.dblclick()
            page.wait_for_timeout(250)
        page.keyboard.press("Space")
        page.wait_for_timeout(320)
        page.screenshot(path=str(OUT_DIR / "05-playground-toys-meow.png"))

        # Switch back to Black cat
        if coat_buttons.count() >= 1:
            coat_buttons.nth(0).click()
            page.wait_for_timeout(150)

        # 6. Sprite Sheet view (3/4 SE + All-Clips Strip Grid)
        page.locator('[data-view="sheet"]').click()
        page.wait_for_timeout(700)
        page.screenshot(path=str(OUT_DIR / "06-playground-sheet.png"))

        # 7. Sprite Sheet with Bones ON
        bones_btn = page.locator("#sheet-bones-toggle")
        bones_btn.click()
        page.wait_for_timeout(350)
        page.screenshot(path=str(OUT_DIR / "07-playground-sheet-bones.png"))
        bones_btn.click()
        page.wait_for_timeout(200)

        # 8-11. Expressive clips in Sprite Sheet inspector
        for clip_label, frac, fname in [
            ("Purr 360", 0.45, "08-clip-purr.png"),
            ("Spin Fall", 0.68, "09-clip-spinfall.png"),
            ("Sleep", 0.35, "10-clip-sleep.png"),
            ("Meow", 0.42, "11-clip-meow.png"),
        ]:
            btn = page.locator("#sheet-clip-pills button").filter(has_text=clip_label).first
            if btn.count() > 0:
                btn.click()
                scrub = page.locator("#sheet-scrub")
                max_val = int(scrub.get_attribute("max") or "15")
                target = int(max_val * frac)
                scrub.evaluate(
                    "(el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }",
                    target,
                )
                page.wait_for_timeout(220)
                page.screenshot(path=str(OUT_DIR / fname))

        # 12. All 6 coats showcase on Sit pose
        sit_btn = page.locator("#sheet-clip-pills button").filter(has_text="Sit").first
        if sit_btn.count() > 0:
            sit_btn.click()
            page.wait_for_timeout(150)
        for i in range(min(6, coat_buttons.count())):
            coat_buttons.nth(i).click()
            page.wait_for_timeout(220)
            page.screenshot(path=str(OUT_DIR / f"12-coat-{i}.png"))
        coat_buttons.nth(0).click()

        # 13-15. Square 1:1 Showcase (Playground, Sheet 4x4, Mechanism)
        page.locator('[data-view="square"]').click()
        page.wait_for_timeout(450)
        page.screenshot(path=str(OUT_DIR / "13-square-playground.png"))

        page.locator('[data-sq-tab="sheet"]').click()
        page.wait_for_timeout(450)
        page.screenshot(path=str(OUT_DIR / "14-square-sheet4x4.png"))

        page.locator('[data-sq-tab="mechanism"]').click()
        page.wait_for_timeout(450)
        page.screenshot(path=str(OUT_DIR / "15-square-mechanism.png"))

        browser.close()

    print(f"Captured screenshots in: {OUT_DIR}")
    for f in sorted(OUT_DIR.glob("*.png")):
        print(f"  - {f.name} ({f.stat().st_size} bytes)")

    if errors:
        print("\nERRORS DETECTED:")
        for e in errors:
            print(" ", e)
        return 1

    print("\nZERO console/page errors!")
    return 0


if __name__ == "__main__":
    raise SystemExit(run())
