import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

if (process.platform !== 'darwin') {
  console.error('[build-mac-app] This script only supports macOS.');
  process.exit(1);
}

const APP_NAME = 'Cat Cursor';
const BUNDLE_ID = 'com.junyeongnero.catcursor';
const APP_VERSION = JSON.parse(
  fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'),
).version;

const shouldInstall = process.argv.includes('--install');
const releaseDir = path.join(desktopRoot, 'release');
const appBundlePath = path.join(releaseDir, `${APP_NAME}.app`);

function findElectronApp(): string {
  const electronBinary = require('electron');
  // .../Electron.app/Contents/MacOS/Electron -> .../Electron.app
  const appPath = path.resolve(electronBinary, '..', '..', '..');
  if (!fs.existsSync(appPath) || !appPath.endsWith('.app')) {
    throw new Error(`Could not locate Electron.app from binary: ${electronBinary}`);
  }
  return appPath;
}

function generateCatIconIcns(outIcnsPath: string): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-cursor-icon-'));
  const iconsetDir = path.join(tmpDir, 'AppIcon.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });

  // Render a crisp 1024x1024 chonky black-cat icon PNG via Swift CoreGraphics (zero external deps).
  const basePng = path.join(tmpDir, 'icon_1024.png');
  const swiftCode = `
import Cocoa
import CoreGraphics

let size = 1024
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else { exit(1) }

ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)

// Flip to top-down coordinates
ctx.translateBy(x: 0, y: CGFloat(size))
ctx.scaleBy(x: 1, y: -1)

// Warm cream rounded squircle tile background
let pad: CGFloat = 68
let rect = CGRect(x: pad, y: pad, width: CGFloat(size) - pad * 2, height: CGFloat(size) - pad * 2)
let tilePath = CGPath(roundedRect: rect, cornerWidth: 210, cornerHeight: 210, transform: nil)
ctx.saveGState()
ctx.addPath(tilePath)
ctx.clip()
let gradColors = [
    CGColor(red: 0.985, green: 0.975, blue: 0.945, alpha: 1.0),
    CGColor(red: 0.945, green: 0.922, blue: 0.865, alpha: 1.0),
] as CFArray
if let grad = CGGradient(colorsSpace: colorSpace, colors: gradColors, locations: [0.0, 1.0]) {
    ctx.drawLinearGradient(grad, start: CGPoint(x: 512, y: pad), end: CGPoint(x: 512, y: 1024 - pad), options: [])
}
ctx.restoreGState()

// Subtle warm border
ctx.addPath(tilePath)
ctx.setStrokeColor(CGColor(red: 0.12, green: 0.11, blue: 0.10, alpha: 0.12))
ctx.setLineWidth(12)
ctx.strokePath()

// Subtle soft shadow under head
ctx.setFillColor(CGColor(red: 0.08, green: 0.07, blue: 0.06, alpha: 0.14))
ctx.fillEllipse(in: CGRect(x: 218, y: 742, width: 588, height: 112))

// Ears (black triangles with rounded joins)
ctx.setFillColor(CGColor(red: 0.06, green: 0.06, blue: 0.07, alpha: 1.0))
ctx.setStrokeColor(CGColor(red: 0.06, green: 0.06, blue: 0.07, alpha: 1.0))
ctx.setLineJoin(.round)
ctx.setLineWidth(44)

let leftEar = CGMutablePath()
leftEar.move(to: CGPoint(x: 256, y: 470))
leftEar.addLine(to: CGPoint(x: 292, y: 196))
leftEar.addLine(to: CGPoint(x: 472, y: 348))
leftEar.closeSubpath()
ctx.addPath(leftEar)
ctx.drawPath(using: .fillStroke)

let rightEar = CGMutablePath()
rightEar.move(to: CGPoint(x: 768, y: 470))
rightEar.addLine(to: CGPoint(x: 732, y: 196))
rightEar.addLine(to: CGPoint(x: 552, y: 348))
rightEar.closeSubpath()
ctx.addPath(rightEar)
ctx.drawPath(using: .fillStroke)

// Chonky round head loaf
ctx.fillEllipse(in: CGRect(x: 196, y: 292, width: 632, height: 520))

// Matte amber derpy eyes (zero catchlights!)
ctx.setFillColor(CGColor(red: 0.96, green: 0.68, blue: 0.17, alpha: 1.0))
ctx.fillEllipse(in: CGRect(x: 314, y: 476, width: 144, height: 144))
ctx.fillEllipse(in: CGRect(x: 566, y: 476, width: 144, height: 144))

// Flat dark pupils
ctx.setFillColor(CGColor(red: 0.06, green: 0.06, blue: 0.07, alpha: 1.0))
ctx.fillEllipse(in: CGRect(x: 349, y: 511, width: 74, height: 74))
ctx.fillEllipse(in: CGRect(x: 601, y: 511, width: 74, height: 74))

// Rosy blush
ctx.setFillColor(CGColor(red: 0.96, green: 0.56, blue: 0.64, alpha: 0.42))
ctx.fillEllipse(in: CGRect(x: 248, y: 598, width: 92, height: 52))
ctx.fillEllipse(in: CGRect(x: 684, y: 598, width: 92, height: 52))

// Tiny pink nose + :3 mouth + blep tongue
ctx.setFillColor(CGColor(red: 0.95, green: 0.56, blue: 0.66, alpha: 1.0))
ctx.fillEllipse(in: CGRect(x: 492, y: 618, width: 40, height: 28))

// Cute blep tongue
ctx.setFillColor(CGColor(red: 0.96, green: 0.46, blue: 0.58, alpha: 1.0))
ctx.fillEllipse(in: CGRect(x: 486, y: 656, width: 52, height: 56))

// :3 mouth stroke
ctx.setStrokeColor(CGColor(red: 0.96, green: 0.95, blue: 0.92, alpha: 0.85))
ctx.setLineWidth(14)
ctx.setLineCap(.round)
ctx.beginPath()
ctx.move(to: CGPoint(x: 454, y: 652))
ctx.addQuadCurve(to: CGPoint(x: 512, y: 654), control: CGPoint(x: 483, y: 686))
ctx.addQuadCurve(to: CGPoint(x: 570, y: 652), control: CGPoint(x: 541, y: 686))
ctx.strokePath()

guard let cgImage = ctx.makeImage() else { exit(1) }
let rep = NSBitmapImageRep(cgImage: cgImage)
guard let data = rep.representation(using: .png, properties: [:]) else { exit(1) }
try data.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
`;

  const swiftPath = path.join(tmpDir, 'make_icon.swift');
  fs.writeFileSync(swiftPath, swiftCode, 'utf8');
  execFileSync('swift', [swiftPath, basePng], { stdio: 'inherit' });

  const entries = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png'],
  ];

  for (const [px, filename] of entries) {
    execFileSync(
      'sips',
      ['-z', String(px), String(px), basePng, '--out', path.join(iconsetDir, filename)],
      { stdio: 'ignore' },
    );
  }

  execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outIcnsPath], { stdio: 'inherit' });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function setPlistKey(plistPath: string, key: string, type: string, value: string): void {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath], {
      stdio: 'ignore',
    });
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} ${type} ${value}`, plistPath], {
      stdio: 'ignore',
    });
  }
}

function buildMacApp(): void {
  const electronApp = findElectronApp();
  console.log(`[build-mac-app] Base Electron.app: ${electronApp}`);

  fs.mkdirSync(releaseDir, { recursive: true });
  if (fs.existsSync(appBundlePath)) {
    fs.rmSync(appBundlePath, { recursive: true, force: true });
  }

  // Copy with ditto to preserve macOS framework symlinks and permissions cleanly.
  execFileSync('ditto', [electronApp, appBundlePath], { stdio: 'inherit' });

  const contentsDir = path.join(appBundlePath, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const resourcesDir = path.join(contentsDir, 'Resources');
  const plistPath = path.join(contentsDir, 'Info.plist');

  // Rename executable from Electron -> Cat Cursor
  const oldBin = path.join(macosDir, 'Electron');
  const newBin = path.join(macosDir, APP_NAME);
  if (fs.existsSync(oldBin)) {
    fs.renameSync(oldBin, newBin);
  }

  // Remove default Electron demo app archive
  const defaultAsar = path.join(resourcesDir, 'default_app.asar');
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  // Assemble packaged Resources/app directory
  const appDir = path.join(resourcesDir, 'app');
  fs.mkdirSync(appDir, { recursive: true });

  const copyDir = (srcRel: string, dstRel: string) => {
    const src = path.join(desktopRoot, srcRel);
    const dst = path.join(appDir, dstRel);
    if (!fs.existsSync(src)) {
      throw new Error(`[build-mac-app] Missing required build artifact: ${src}`);
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    execFileSync('ditto', [src, dst], { stdio: 'inherit' });
  };

  copyDir('dist', 'dist');
  copyDir('renderer-dist', 'renderer-dist');
  copyDir(path.join('native', 'bin'), path.join('native', 'bin'));

  const packagedPkg = {
    name: APP_NAME,
    productName: APP_NAME,
    version: APP_VERSION,
    main: 'dist/main.js',
  };
  fs.writeFileSync(
    path.join(appDir, 'package.json'),
    `${JSON.stringify(packagedPkg, null, 2)}\n`,
    'utf8',
  );

  // Generate custom Cat Cursor .icns icon
  const iconFile = 'CatCursor.icns';
  generateCatIconIcns(path.join(resourcesDir, iconFile));

  // Update Info.plist metadata
  setPlistKey(plistPath, 'CFBundleName', 'string', APP_NAME);
  setPlistKey(plistPath, 'CFBundleDisplayName', 'string', APP_NAME);
  setPlistKey(plistPath, 'CFBundleIdentifier', 'string', BUNDLE_ID);
  setPlistKey(plistPath, 'CFBundleExecutable', 'string', APP_NAME);
  setPlistKey(plistPath, 'CFBundleIconFile', 'string', iconFile);
  setPlistKey(plistPath, 'CFBundleShortVersionString', 'string', APP_VERSION);
  setPlistKey(plistPath, 'CFBundleVersion', 'string', APP_VERSION);
  // Menu-bar agent app: stays cleanly out of Dock and Cmd+Tab while keeping tray & global shortcuts active
  setPlistKey(plistPath, 'LSUIElement', 'bool', 'true');

  // Re-sign ad-hoc so macOS accepts the renamed executable & preserves permissions cleanly
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appBundlePath], {
    stdio: 'inherit',
  });

  console.log(`[build-mac-app] Built ${appBundlePath}`);

  if (shouldInstall) {
    const targetApp = path.join('/Applications', `${APP_NAME}.app`);
    console.log(`[build-mac-app] Installing to ${targetApp}...`);
    if (fs.existsSync(targetApp)) {
      fs.rmSync(targetApp, { recursive: true, force: true });
    }
    execFileSync('ditto', [appBundlePath, targetApp], { stdio: 'inherit' });
    console.log(`[build-mac-app] Installed ${targetApp}`);
  }
}

buildMacApp();
