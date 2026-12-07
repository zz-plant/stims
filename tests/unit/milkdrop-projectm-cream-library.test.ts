import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path, { basename, join } from 'node:path';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';

type LibraryManifest = {
  libraryId: string;
  presets: Array<{
    id: string;
    title: string;
    file: string;
  }>;
};

const LIBRARY_ID = 'projectm-cream-of-the-crop';
const PUBLIC_DIR = path.join(
  process.cwd(),
  'public',
  'milkdrop-presets',
  'libraries',
  LIBRARY_ID,
);
const MANIFEST_PATH = path.join(PUBLIC_DIR, 'catalog.json');
const RECENT_EXPANSION_IDS = new Set([
  'rovastar-harlequins-liquid-dragon',
  'rovastar-mosaics-of-ages',
  'rovastar-oozing-resistance',
  'orb-acid-in-my-eyes',
  'shifter-curlique',
  'shifter-snakeskin',
  'shifter-swarm',
  'evet-responsive-acid-iris',
  'dbleja-hovering-over-pluto',
  'dbleja-inside-the-tree-blue-mix',
  'orb-cloud-scope',
  'orbasonic',
]);

test('projectM Cream of the Crop library manifest stays aligned with the shipped preset files', () => {
  const manifest = JSON.parse(
    readFileSync(MANIFEST_PATH, 'utf8'),
  ) as LibraryManifest;
  const publicFiles = readdirSync(PUBLIC_DIR)
    .filter((file) => file.endsWith('.milk'))
    .sort();

  expect(existsSync(MANIFEST_PATH)).toBe(true);
  expect(manifest.libraryId).toBe(LIBRARY_ID);
  expect(manifest.presets).toHaveLength(publicFiles.length);
  expect(manifest.presets.map((entry) => `${entry.id}.milk`).sort()).toEqual(
    publicFiles,
  );

  manifest.presets.forEach((entry) => {
    expect(
      existsSync(
        path.join(process.cwd(), 'public', entry.file.replace(/^\/+/, '')),
      ),
    ).toBe(true);
  });
});

// Compiles every manifest entry end-to-end (parse -> IR -> both backend
// compatibility verdicts), so its cost scales with the library and lands well
// past bun's 5s default: ~6.5s on a idle Linux container, more under the
// parallel shards CI runs. The budget was never chosen for this test, it was
// simply inherited, and the test failed deterministically on slower hardware
// rather than flaking. 60s is headroom for a loaded runner, not a target.
const CORPUS_COMPILE_TIMEOUT_MS = 60_000;

test(
  'projectM Cream of the Crop picks stay supported on WebGL and report WebGPU approximations',
  () => {
    const manifest = JSON.parse(
      readFileSync(MANIFEST_PATH, 'utf8'),
    ) as LibraryManifest;

    // With `shaderBranchDesugar` shipped on, some curated picks execute
    // directly on WebGL but still fall back to extracted controls on WebGPU.
    // Before the rewrite those presets were classified as translated on both
    // backends, which hid the WebGPU gap behind a false equivalence; the
    // verdict now reports it. The count is a baseline: moving down means a gap
    // closed, moving up means a regression.
    const WEBGPU_APPROXIMATED_BASELINE = 18;
    const approximated: string[] = [];

    manifest.presets.forEach((entry) => {
      const raw = readFileSync(
        join(process.cwd(), 'public', entry.file.replace(/^\/+/, '')),
        'utf8',
      );
      const compiled = compileMilkdropPresetSource(raw, {
        id: entry.id,
        title: entry.title,
        fileName: basename(entry.file),
        origin: 'bundled',
      });
      const { webgl, webgpu } = compiled.ir.compatibility.backends;
      expect(webgl.status).toBe('supported');

      if (webgpu.status === 'supported') {
        expect(compiled.ir.compatibility.parity.fidelityClass).toBe('exact');
        return;
      }

      approximated.push(entry.id);
      expect(webgpu.status).toBe('partial');
      expect(
        webgpu.evidence.every((item) => item.code === 'shader-text-translated'),
      ).toBe(true);
      expect(compiled.ir.compatibility.parity.fidelityClass).toBe('near-exact');
    });

    expect(approximated).toHaveLength(WEBGPU_APPROXIMATED_BASELINE);
  },
  CORPUS_COMPILE_TIMEOUT_MS,
);

test('recent projectM cream expansion picks compile without parser errors', () => {
  const manifest = JSON.parse(
    readFileSync(MANIFEST_PATH, 'utf8'),
  ) as LibraryManifest;

  manifest.presets
    .filter((entry) => RECENT_EXPANSION_IDS.has(entry.id))
    .forEach((entry) => {
      const raw = readFileSync(
        join(process.cwd(), 'public', entry.file.replace(/^\/+/, '')),
        'utf8',
      );
      const compiled = compileMilkdropPresetSource(raw, {
        id: entry.id,
        title: entry.title,
        fileName: basename(entry.file),
        origin: 'bundled',
      });

      // Only the parser diagnostics are unique to this test. The three
      // compatibility assertions that used to sit here ran over a 12-id subset
      // of the manifest the preceding test already asserts identically over
      // every entry, so they could never fail on their own.
      expect(
        compiled.diagnostics.filter(
          (diagnostic) => diagnostic.severity === 'error',
        ),
      ).toEqual([]);
    });
});
