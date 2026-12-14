import { defineConfig } from 'vite';
import { monacoVendor } from './vite.vendor';

// Storybook is a catalog. Keep the app's PWA and build.stamp hooks out of it:
// those hooks are for the dev-local server and would trigger an air rebuild.
export default defineConfig({
  base: './',
  plugins: [monacoVendor()],
  // Keep vendor mappings without embedding all vendor source text in dev responses.
  optimizeDeps: {
    rolldownOptions: { output: { sourcemapExcludeSources: true } },
  },
  // Storybook copies public assets through staticDirs.
  publicDir: false,
  // Only explicitly public Storybook variables may enter a Pages bundle.
  envPrefix: 'STORYBOOK_PUBLIC_',
  define: { __GIT_SHA__: JSON.stringify('storybook') },
  build: { target: 'es2021' },
});
