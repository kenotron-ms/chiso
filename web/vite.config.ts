import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'path';
import { execSync } from 'child_process';
import { writeFileSync } from 'node:fs';
import { monacoVendor } from './vite.vendor';

/**
 * Writes a single sentinel file (dist/build.stamp) after ALL Vite outputs —
 * including vite-plugin-pwa's service worker — are flushed to disk.
 *
 * air watches web/dist for files with extension "stamp" only, so a Vite
 * rebuild triggers exactly one Go rebuild instead of cascading per-file
 * rebuilds (main bundle → sw.js → workbox-*.js).
 */
const rebuildSignal = (): Plugin => ({
  name: 'rebuild-signal',
  apply: 'build',
  enforce: 'post',
  closeBundle: {
    order: 'post',
    sequential: true,
    handler() {
      writeFileSync('dist/build.stamp', String(Date.now()));
    },
  },
});

const gitSha = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();

export default defineConfig({
  // Relative base: every build-time URL Vite emits (the module bundle, the
  // manifest link, public assets referenced from index.html) is written
  // document-relative instead of origin-absolute, so the app also loads when
  // it is served under a path prefix — chiso's own /t/<id>/ tunnel route, or
  // any reverse proxy that strips a prefix before forwarding. At the origin
  // root './assets/x.js' resolves to exactly the same '/assets/x.js' request
  // the absolute form produced.
  base: './',
  // Keep vendor mappings without embedding all vendor source text in dev responses.
  optimizeDeps: {
    rolldownOptions: { output: { sourcemapExcludeSources: true } },
  },
  plugins: [
    monacoVendor(),
    rebuildSignal(),

  ],
  define: {
    // Baked in at build time; also available in vitest since it reads this config.
    __GIT_SHA__: JSON.stringify(gitSha),
  },
  build: {
    manifest: true,
    outDir: 'dist',
    target: 'es2021',
  },
  server: {
    port: 5173,
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:8312', ws: true, changeOrigin: true },
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/__tests__/setup.ts'],
    passWithNoTests: true,
    alias: [
      // 'ghostty-web' → setup.ts (original)
      { find: 'ghostty-web', replacement: resolve(__dirname, 'src/__tests__/setup.ts') },
      // '@xterm/xterm' (exact package, NOT subpath like .../css/xterm.css) →
      // setup.ts mock. Using RegExp ^...$ so that the raw CSS import
      // '@xterm/xterm/css/xterm.css?raw' is NOT matched and still resolves
      // from the real installed package.
      {
        find: /^@xterm\/xterm$/,
        replacement: resolve(__dirname, 'src/__tests__/setup.ts'),
      },
      {
        find: /^@xterm\/addon-fit$/,
        replacement: resolve(__dirname, 'src/__tests__/setup.ts'),
      },
      // CSS ?inline imports from node_modules fail in the worktree environment
      // because node_modules is a symlink to the parent workspace; Vite's
      // filesystem security rejects the resolved real path outside the project
      // root.  Return an empty string — the CSS is not needed in unit tests.
      {
        find: /^@xterm\/xterm\/css\/xterm\.css/,
        replacement: resolve(__dirname, 'src/__tests__/css-inline-mock.ts'),
      },
      {
        find: /^dockview-core\/dist\/styles\/dockview\.css/,
        replacement: resolve(__dirname, 'src/__tests__/css-inline-mock.ts'),
      },
    ],
  },
});
