/**
 * Builds the canvas player (src/js/milkdrop/canvas-player.ts) into one plain
 * JavaScript module another site can serve and import.
 *
 *   bun run build:canvas-player                      # dist/player/
 *   bun run build:canvas-player --out=/some/folder
 *
 * Writes `stims-canvas-player.js` and `manifest.json` (version, commit, size,
 * SHA-256), so a host can tell whether it has the newest one and that it got
 * the whole file. `site:build` runs it, so toil.fyi serves the current player at
 * /player/ after every release.
 *
 * The output has no `import.meta` and no newer syntax than Chrome 63 (2017),
 * which 2019 TVs run; the script fails if either slips in.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type BuildOptions, build, type Plugin } from 'esbuild';

export const PLAYER_FILE = 'stims-canvas-player.js';
/** Bumped when a host has to change how it calls the player. */
export const PLAYER_API_VERSION = 1;

const ROOT = path.resolve(import.meta.dir, '..');
const TARGET = 'chrome63';

/**
 * The player draws with WebGL2 only. The renderer reaches Three's WebGPU half
 * through dynamic imports a WebGL stage never takes; inlined, they would add
 * 740 KB.
 */
const withoutWebGpu: Plugin = {
  name: 'without-webgpu',
  setup({ onResolve, onLoad }) {
    onResolve({ filter: /^three\/(webgpu|tsl)$/ }, ({ path: id }) => ({
      path: id,
      namespace: 'without-webgpu',
    }));
    onLoad({ filter: /.*/, namespace: 'without-webgpu' }, () => ({
      contents:
        "throw new Error('The canvas player has no WebGPU renderer.'); export default null;",
    }));
  },
};

export async function buildCanvasPlayer(): Promise<string> {
  const shared = {
    absWorkingDir: ROOT,
    bundle: true,
    minify: true,
    target: TARGET,
    conditions: ['stims-source'],
    logLevel: 'warning',
  } satisfies BuildOptions;
  const worker = await build({
    ...shared,
    write: false,
    entryPoints: ['packages/flash-guard/src/readback.worker.ts'],
    format: 'iife',
  });
  const player = await build({
    ...shared,
    write: false,
    entryPoints: ['src/js/milkdrop/canvas-player.ts'],
    format: 'esm',
    legalComments: 'eof',
    banner: {
      js: '// Built from src/js/milkdrop/canvas-player.ts in github.com/zz-plant/stims (`bun run build:canvas-player`). Do not edit here.',
    },
    plugins: [withoutWebGpu],
    define: {
      // Set at run time from the host's `assetBase`.
      'import.meta.env.BASE_URL': 'globalThis.__STIMS_ASSET_BASE__',
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      // Only reached by workers the player replaces with its inlined one.
      'import.meta.url': '""',
      __STIMS_FLASH_WORKER__: JSON.stringify(worker.outputFiles[0]?.text ?? ''),
    },
  });
  const code = player.outputFiles[0]?.text ?? '';
  if (/\bimport\s*\.\s*meta\b/.test(code)) {
    throw new Error(
      'The built player still refers to import.meta, which is empty outside Vite. Add it to `define`.',
    );
  }
  return code;
}

async function main() {
  const out = path.resolve(
    process.argv.find((arg) => arg.startsWith('--out='))?.slice(6) ??
      path.join(ROOT, 'dist/player'),
  );
  const code = await buildCanvasPlayer();
  const commit =
    process.env.WORKERS_CI_COMMIT_SHA ??
    Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: ROOT })
      .stdout.toString()
      .trim();
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, PLAYER_FILE), code);
  writeFileSync(
    path.join(out, 'manifest.json'),
    `${JSON.stringify(
      {
        format: 'stims-canvas-player',
        api: PLAYER_API_VERSION,
        file: PLAYER_FILE,
        commit,
        bytes: Buffer.byteLength(code),
        sha256: createHash('sha256').update(code).digest('hex'),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `${PLAYER_FILE}: ${(Buffer.byteLength(code) / 1024).toFixed(0)} KB in ${out}`,
  );
}

if (import.meta.main) await main();
