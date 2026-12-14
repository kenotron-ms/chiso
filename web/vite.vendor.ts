import { build, version as esbuildVersion } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { extname, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

/** The editors and their workers are independent, on-demand browser programs. Build
 * them once with esbuild instead of making Rollup reparse their entire source
 * graphs on every application rebuild. All assets still ship in the Go embed. */
export function monacoVendor(): Plugin {
  const virtualId = 'virtual:muxterm-monaco';
  const resolvedId = `\0${virtualId}`;
  let vendorDir = '';
  let publicDir = '';
  let root = process.cwd();
  let command: 'build' | 'serve' = 'build';

  return {
    name: 'muxterm-editor-vendors',
    configResolved(config) { root = config.root; command = config.command; },
    async buildStart() {
      const monacoRoot = resolve(root, 'node_modules/monaco-editor');
      const fingerprint = createHash('sha256')
        .update(readFileSync(resolve(root, 'package-lock.json')))
        .update(readFileSync(resolve(root, 'vite.vendor.ts')))
        .update(readFileSync(resolve(root, 'vendor/notes.ts')))
        .update(esbuildVersion).digest('hex').slice(0, 16);
      publicDir = `vendor/editors-${fingerprint}`;
      const cacheRoot = resolve(root, 'node_modules/.cache/muxterm-monaco');
      vendorDir = resolve(cacheRoot, fingerprint);
      if (existsSync(resolve(vendorDir, 'monaco.js')) && existsSync(resolve(vendorDir, 'notes.js'))) return;

      mkdirSync(cacheRoot, { recursive:true });
      const temporary = mkdtempSync(resolve(cacheRoot, 'build-'));
      try {
        await build({
          absWorkingDir:root,
          entryPoints: {
            notes:resolve(root, 'vendor/notes.ts'),
            monaco:resolve(monacoRoot, 'esm/vs/index.js'),
            editor:resolve(monacoRoot, 'esm/vs/editor/editor.worker.js'),
            json:resolve(monacoRoot, 'esm/vs/language/json/json.worker.js'),
            css:resolve(monacoRoot, 'esm/vs/language/css/css.worker.js'),
            html:resolve(monacoRoot, 'esm/vs/language/html/html.worker.js'),
            typescript:resolve(monacoRoot, 'esm/vs/language/typescript/ts.worker.js'),
          },
          outdir:temporary, bundle:true, splitting:true, format:'esm',
          platform:'browser', target:'es2021', minify:true,
          chunkNames:'chunks/[name]-[hash]', assetNames:'assets/[name]-[hash]',
          loader:{ '.ttf':'file', '.woff':'file', '.woff2':'file' }, logLevel:'warning',
          define:{ 'process.env.NODE_ENV':JSON.stringify('production') },
        });
        // Another build may have populated the same content-addressed cache.
        try { renameSync(temporary, vendorDir); }
        catch (error) {
          const code=(error as NodeJS.ErrnoException).code;
          const published=(code==='EEXIST'||code==='ENOTEMPTY')
            && existsSync(resolve(vendorDir,'monaco.js')) && existsSync(resolve(vendorDir,'notes.js'));
          if(!published)throw error;
          rmSync(temporary,{recursive:true,force:true});
        }
      } catch (error) {
        rmSync(temporary, { recursive:true, force:true });
        throw error;
      }
    },
    resolveId(id) {
      if (id === virtualId) return resolvedId;
      if (id === 'virtual:muxterm-notes') return { id:`${command === 'serve' ? '/' : '../'}${publicDir}/notes.js`, external:true };
    },
    load(id) { if (id === resolvedId) return `export default ${JSON.stringify(publicDir)};`; },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const prefix = `/${publicDir}/`;
        if (!publicDir || !request.url?.startsWith(prefix)) return next();
        try {
          const path = resolve(vendorDir, decodeURIComponent(request.url.split('?')[0].slice(prefix.length)));
          if (!path.startsWith(`${vendorDir}${sep}`)) return next();
          const content = readFileSync(path);
          const type = extname(path) === '.js' ? 'text/javascript' : extname(path) === '.css' ? 'text/css' : 'application/octet-stream';
          response.setHeader('Content-Type', type);
          response.end(content);
        } catch { next(); }
      });
    },
    generateBundle() {
      // Emit as assets so Rollup does not parse these independently built
      // modules. Preserve esbuild's relative chunk and worker references.
      const emitDirectory = (directory: string) => {
        for (const entry of readdirSync(directory, { withFileTypes:true })) {
          const path = resolve(directory, entry.name);
          if (entry.isDirectory()) emitDirectory(path);
          else this.emitFile({ type:'asset', fileName:`${publicDir}/${relative(vendorDir, path).split('\\').join('/')}`, source:readFileSync(path) });
        }
      };
      emitDirectory(vendorDir);
    },
  };
}
