import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Built into ../web/cms and served by the multi-base server under /multisite/cms/ (strict same-origin policy:
// no inline script or style, no external resource).
export default defineConfig({
  base: '/multisite/cms/',
  plugins: [react(), tailwindcss()],
  build: {outDir: '../web/cms', emptyOutDir: true, assetsInlineLimit: 0, modulePreload: {polyfill: false}},
  server: {proxy: {'/multisite': 'http://127.0.0.1:4580', '/multisite/cms': {target: 'http://127.0.0.1:5173', bypass: () => null}}}
});
