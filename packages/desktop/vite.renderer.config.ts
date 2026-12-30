import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'renderer-dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        renderer: 'renderer.html',
        sizePopup: 'size-popup.html',
      },
    },
  },
});
