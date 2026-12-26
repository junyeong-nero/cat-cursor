import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const sourcePath = path.join(desktopRoot, 'native', 'macos-input-helper.swift');
const outDir = path.join(desktopRoot, 'native', 'bin');
const outPath = path.join(outDir, 'macos-input-helper');

if (process.platform !== 'darwin') {
  console.log(`[build-native] Skipping macOS input helper on ${process.platform}.`);
  process.exit(0);
}

if (!existsSync(sourcePath)) {
  console.warn(`[build-native] Source not found at ${sourcePath}; skipping.`);
  process.exit(0);
}

const swiftCheck = spawnSync('swiftc', ['--version'], { stdio: 'ignore' });
if (swiftCheck.error || swiftCheck.status !== 0) {
  console.warn('[build-native] swiftc not available; skipping native macOS helper build.');
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });

console.log('[build-native] Compiling native/macos-input-helper.swift...');
const compile = spawnSync(
  'swiftc',
  [
    '-O',
    '-framework',
    'Cocoa',
    '-framework',
    'CoreGraphics',
    '-framework',
    'ApplicationServices',
    sourcePath,
    '-o',
    outPath,
  ],
  { stdio: 'inherit' },
);

if (compile.error) {
  console.error('[build-native] Failed to invoke swiftc:', compile.error.message);
  process.exit(1);
}

if (compile.status !== 0) {
  process.exit(compile.status ?? 1);
}

chmodSync(outPath, 0o755);
console.log(`[build-native] Built ${path.relative(desktopRoot, outPath)}`);
