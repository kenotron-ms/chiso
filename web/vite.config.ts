import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'path';
import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { VitePWA } from 'vite-plugin-pwa';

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
    rebuildSignal(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'service-worker.js',
      // Waiting workers activate after all old pages close, preserving drafts.
      registerType: 'prompt',
      injectRegister: null,
      manifest: false,
      includeAssets: [],
      injectManifest: {
        buildPlugins: {vite:[{
          name:'shell-worker-revision',
          transform(code, id) {
            if (!id.endsWith('/service-worker.js')) return;
            const graph = JSON.parse(readFileSync('dist/.vite/manifest.json','utf8')) as Record<string,{file:string;imports?:string[];dynamicImports?:string[];css?:string[]}>;
            const core = new Set<string>(['index.html']);
            const visited = new Set<string>();
            const visit = (key:string) => {
              if (visited.has(key)) return;
              visited.add(key);
              const entry = graph[key];
              if (!entry) throw new Error(`Missing shell dependency ${key}`);
              core.add(entry.file);
              for (const css of entry.css || []) core.add(css);
              for (const dependency of entry.imports || []) visit(dependency);
            };
            visit('index.html');
            // Bootstrap loads app dynamically after identity is checked; that
            // application is required, editor/diagram grammars are optional.
            for (const entry of graph['index.html'].dynamicImports || []) visit(entry);
            const coreBytes = [...core].reduce((sum,file) => sum + readFileSync(`dist/${file}`).byteLength,0);
            if (coreBytes > 8 * 1024 * 1024 || core.size > 32) throw new Error('Critical offline shell exceeds 8 MiB / 32 files');
            console.info(`Critical offline shell: ${core.size} files, ${coreBytes} bytes`);
            return code.replace('__SHELL_WORKER_REVISION__', JSON.stringify(createHash('sha256').update(code).digest('hex').slice(0,16)))
              .replace('__SHELL_CORE_ASSETS__', JSON.stringify([...core]));
          },
        }]},
        globPatterns: ['index.html', 'assets/*.{js,css}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        manifestTransforms: [async entries => {
          const bytes = entries.reduce((sum, entry) => sum + (entry.size || 0), 0);
          if (entries.length > 512 || bytes > 32 * 1024 * 1024) {
            throw new Error('Offline shell exceeds 512 files / 32 MiB budget');
          }
          return {manifest:entries, warnings:[]};
        }],
      },
      // Keep the SW out of `vite dev` and the vitest build so local dev and
      // tests are unaffected; it is only emitted by `vite build`.
      devOptions: { enabled: false },
    }),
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
