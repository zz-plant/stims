import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'esbuild';
import { defaultClientConditions, defineConfig } from 'vite';
import { liveChannel } from './scripts/vite-live-channel.ts';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

// milkdrop/index.html is a pure redirect (no JS imports), so it is not a
// build input and dist/ has no milkdrop/: the file is outside public/, and
// nothing copies it. The dev server serves it at /milkdrop/. On the deployed
// site the Worker redirects /milkdrop and /milkdrop/ to / with a 301
// (functions/_middleware.ts).
const rollupInputs = {
  index: path.resolve(rootDir, 'index.html'),
  performance: path.resolve(rootDir, 'performance/index.html'),
  selfcheck: path.resolve(rootDir, 'selfcheck/index.html'),
};

function audioWorkletTransform() {
  return {
    name: 'audio-worklet-transform',
    enforce: 'pre',
    async load(id) {
      const match = id.match(/^(.+?\.ts)\?worklet/);
      if (!match) return null;
      const filePath = match[1];
      // Bundle (not just transform) so the worklet can import shared DSP
      // modules like harmonic-percussive.ts. Bundle output for a single
      // import-free file is identical to the old transform; for files with
      // imports it inlines them, which keeps the AudioWorkletGlobalScope
      // import-free.
      const result = await build({
        entryPoints: [filePath],
        bundle: true,
        write: false,
        format: 'esm',
        target: 'es2022',
        logLevel: 'silent',
      });
      return `export default ${JSON.stringify(result.outputFiles[0].text)}`;
    },
  };
}

// Preset previews are published to R2 (scripts/sync-previews-r2.ts) and
// served from there in production; the default public-dir copy only bloats
// local dist (~270MB of images) and slows local deploys. CI never has them
// (the directory is gitignored), so pruning makes local builds match CI.
// Local `vite preview` will 404 preview images — PresetArtwork falls back.
// App.tsx statically imports the full app-shell/chrome CSS (every panel's
// styles, ~130KB+51KB minified) so Vite bundles it into one graph-wide
// stylesheet and auto-injects it as a plain blocking `<link rel="stylesheet"
// crossorigin>` — render-blocking on every visit, including the bare launch
// screen, which only needs a sliver of it. The hand-authored stylesheets in
// index.html already avoid this via the media="print"/onload swap trick;
// this extends the same treatment to Vite's own output so both follow one
// convention instead of one being deferred and the other not. Scoped to the
// main app entry only (crossorigin is the marker Vite's own injected links
// carry that the hand-authored ones don't) — performance/selfcheck are plain
// content pages with no splash-covered boot sequence to protect.
function deferAppShellStylesheets() {
  return {
    name: 'defer-app-shell-stylesheets',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (ctx.path !== '/index.html') {
          return html;
        }
        return html.replace(
          /<link rel="stylesheet" crossorigin href="([^"]+)">/g,
          (_match, href) =>
            `<link rel="stylesheet" crossorigin href="${href}" media="print" onload="this.media='all'">` +
            `<noscript><link rel="stylesheet" crossorigin href="${href}" /></noscript>`,
        );
      },
    },
  };
}

// Most modules only need three's core classes (Scene, Vector2, materials),
// which live in build/three.core.js. The package's `three` entry re-exports
// that same file but also carries WebGLRenderer, so every importer of `three`
// kept the WebGL renderer in the shared vendor-three chunk even on WebGPU
// sessions. Point `three` at the core file and let only the WebGL renderer's
// importers resolve the full module. Both files import the same
// build/three.core.js, so rolldown dedupes the core instead of duplicating it.
function collectThreeCoreSources(threeDir) {
  const srcDir = path.join(threeDir, 'src');
  const entry = path.join(srcDir, 'Three.Core.js');
  const seen = new Set();
  const pending = [entry];
  while (pending.length > 0) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const dep = path.resolve(path.dirname(file), match[1]);
      if (dep.startsWith(`${srcDir}${path.sep}`) && fs.existsSync(dep)) {
        pending.push(dep);
      }
    }
  }
  return seen;
}

function threeCoreEntry() {
  const threeDir = fs.realpathSync(path.resolve(rootDir, 'node_modules/three'));
  const corePath = path.join(threeDir, 'build/three.core.js');
  const coreSources = collectThreeCoreSources(threeDir);
  return {
    name: 'three-core-entry',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'three') return corePath;
      if (!importer) return null;
      const cleanImporter = importer.split('?')[0];
      let resolved = null;
      if (source.startsWith('.')) {
        resolved = path.resolve(path.dirname(cleanImporter), source);
      } else if (source.startsWith('three/src/')) {
        resolved = path.resolve(threeDir, source.slice('three/'.length));
      }
      if (resolved && coreSources.has(resolved)) {
        return corePath;
      }
      return null;
    },
  };
}

function copyPublicExceptPreviews() {
  return {
    name: 'copy-public-except-previews',
    apply: 'build',
    closeBundle() {
      const publicDir = path.resolve(rootDir, 'public');
      const distDir = path.resolve(rootDir, 'dist');
      const previewsPrefix = path.join(
        publicDir,
        'milkdrop-presets',
        'previews',
      );
      if (!fs.existsSync(publicDir)) return;
      fs.cpSync(publicDir, distDir, {
        recursive: true,
        filter: (src) =>
          src !== previewsPrefix &&
          !src.startsWith(`${previewsPrefix}${path.sep}`),
      });
    },
  };
}

export default defineConfig({
  plugins: [
    // React Compiler (stable 1.0) auto-memoizes components and hook values
    // that follow the Rules of React; components it cannot prove safe are
    // left unchanged, so this is opt-in per component, not a rewrite.
    react({ compiler: true }),
    audioWorkletTransform(),
    threeCoreEntry(),
    deferAppShellStylesheets(),
    copyPublicExceptPreviews(),
    // Dev server only: relays an agent's commands to the visible tab and
    // writes that tab's events to scratch/live/ (scripts/vite-live-channel.ts).
    liveChannel(),
  ],
  resolve: {
    dedupe: ['react', 'react-dom', 'three'],
    // The workspace packages under packages/ export their TypeScript source
    // under 'stims-source' and their built dist/ otherwise, so the app runs
    // on the packages' source without building them first.
    conditions: ['stims-source', ...defaultClientConditions],
  },
  server: {
    // Bind to all interfaces so forwarded browsers (e.g., Playwright) can reach
    // the dev server instead of seeing connection refused.
    host: true,
  },
  build: {
    copyPublicDir: false,
    outDir: 'dist',
    target: 'es2022',
    minify: true,
    cssMinify: true,
    // The WebGPU renderer bundle is intentionally large and loaded on demand.
    // Chunks are split into vendor-react, vendor-three, and vendor-codemirror.
    chunkSizeWarningLimit: 400,
    // Emit the standard .vite/manifest.json so docs and tooling resolve assets
    // without custom paths.
    manifest: true,
    rolldownOptions: {
      // Keep the visualizer entry exports intact so dynamic imports from the homepage
      // can find the `start` functions even when they look unused at build time.
      preserveEntrySignatures: 'strict',
      input: rollupInputs,
      output: {
        // Content hashes alone provide cache busting. Do NOT add a build
        // timestamp here: it renames every chunk on every deploy, so returning
        // users re-download ~1.7 MB of byte-identical vendor code.
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
        // Vite 8 deprecates the function form of manualChunks in favour of
        // Rolldown's codeSplitting groups, but the two are not equivalent for
        // this graph and the difference is measurable (see
        // docs/archive/TECH_STACK_MODERNIZATION_2026-09.md): groups with recursive
        // dependency capture move ~250 kB of three's core into
        // vendor-three-webgpu, and turning capture off forces
        // preserveEntrySignatures off, which lets the entry absorb shared
        // modules and doubles the eager index chunk. The function form still
        // reproduces the intended split byte-for-byte, so it stays until
        // Rolldown offers a non-recursive group mode under 'strict'.
        manualChunks: (id) => {
          // Every chunk with a dynamic import imports Vite's preload helper.
          // Since Vite 8.4 an unplaced helper lands inside whichever vendor
          // chunk needs it first, which was vendor-strudel, so every visitor
          // downloaded the live-coding lab before the page could start.
          if (id.includes('vite/preload-helper')) return 'preload-helper';
          if (id.includes('/node_modules/')) {
            if (
              id.includes('/three/webgpu') ||
              id.includes('/three/tsl') ||
              id.includes('three.webgpu')
            )
              return 'vendor-three-webgpu';
            // WebGLRenderer and its webgl/ helpers are the WebGL half of
            // three. Let them follow their importer (the lazily loaded WebGL
            // renderer) instead of riding in the shared core chunk that
            // WebGPU sessions also load.
            if (
              id.endsWith('/three/build/three.module.js') ||
              id.includes('/three/src/')
            )
              return null;
            if (id.includes('/three/')) return 'vendor-three';
            // CodeMirror's own dependencies travel with it. Left in
            // vendor-other, they made that eagerly fetched chunk import
            // vendor-codemirror, so every visitor downloaded the editor
            // (~121 kB gz) before first paint.
            if (
              id.includes('/@codemirror/') ||
              id.includes('/@lezer/') ||
              id.includes('/@marijn/') ||
              id.includes('/style-mod/') ||
              id.includes('/w3c-keyname/') ||
              id.includes('/crelt/')
            )
              return 'vendor-codemirror';
            // Dynamically imported (preset archives) and Browse-only vendors
            // follow their importers instead of riding in vendor-other.
            if (id.includes('/fflate/') || id.includes('/@tanstack/'))
              return null;
            if (id.includes('/react-dom/') || id.includes('/react/'))
              return 'vendor-react';
            // Runtime-only vendors: reachable only from the dynamically
            // imported renderer/audio/editor chain, so keep them out of the
            // eagerly-fetched vendor-other chunk that the entry graph pulls.
            if (id.includes('/comlink/')) return 'vendor-comlink';
            // The Strudel live-coding stack is behind ?strudel=1 and its
            // bridge lazy-imports @strudel/web — but without this carve-out
            // its whole dependency tree (core/tonal/superdough/…) landed in
            // vendor-other, which the entry graph fetches eagerly, taxing
            // every visitor's boot for a lab almost none of them open.
            if (id.includes('/@strudel/') || id.includes('/superdough'))
              return 'vendor-strudel';
            return 'vendor-other';
          }
          return null;
        },
      },
    },
  },
});
