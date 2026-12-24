/**
 * Rewrites the bundled preset catalog's fidelity and certification fields from
 * the measured visual results.
 *
 * Tail of the parity pipeline (capture -> diff -> promote -> sync). For every
 * preset in public/milkdrop-presets/catalog.json it copies the measured
 * fidelity class, visual evidence tier, certification status and backends out
 * of the measured-visual-results manifest; presets with no measured result are
 * pinned to partial/runtime/uncertified with an explanatory reason.
 *
 *   bun run parity:sync-catalog -- [--generated-at YYYY-MM-DD]
 *
 * `--generated-at` pins the catalog's generatedAt stamp so the rewrite is
 * reproducible in tests and CI.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { MilkdropFidelityClass } from 'milkdrop-toolchain/src/common-types.ts';
import type { MilkdropBundledCatalogEntry } from '../src/js/milkdrop/catalog-types.ts';
import {
  loadMeasuredVisualResultsManifest,
  type MeasuredVisualPresetResult,
} from './measured-visual-results.ts';

export const BUNDLED_CATALOG_PATH = 'public/milkdrop-presets/catalog.json';

export type BundledCatalogDocument = {
  version: number;
  generatedAt: string;
  certification?: 'bundled' | 'certified' | 'exploratory';
  corpusTier?: 'bundled' | 'certified' | 'exploratory';
  presets: MilkdropBundledCatalogEntry[];
};

export function inferredCatalogFidelityWithoutMeasuredResult(): MilkdropFidelityClass {
  return 'partial';
}

const SHADER_TEXT_CERTIFICATION_REASONS: Record<string, string> = {
  'martin-anandamide-mandelbox-explorer-quantum-timepiece-remix':
    'Native shader_body GLSL executes on WebGL via the raw-preserved path; retained at partial/runtime because q-register uniform binding and custom anandamide sampler parity are not yet measured against projectM.',
  'martin-castle-in-the-air':
    'Native shader_body GLSL executes on WebGL via the raw-preserved path; retained at partial/runtime because q-register uniform binding and projectM visual reference parity are not yet complete.',
  'martin-city-of-shadows':
    'Native shader_body GLSL executes on WebGL via the raw-preserved path; retained at partial/runtime because the shader-text output still lacks measured projectM reference parity.',
  'martin-elusive-impressions-mix2-flacc-mess-proph-nz-2':
    'Native shader_body GLSL executes on WebGL via the raw-preserved path; retained at partial/runtime because volume sampler parity remains approximate and unmeasured.',
  'martin-tunnel-race':
    'Native shader_body GLSL executes on WebGL via the raw-preserved path; retained at partial/runtime because q-register uniform binding and projectM visual reference parity are not yet complete.',
};

function buildInferredCertificationReasons(presetId: string) {
  const reasons = ['No measured WebGPU reference capture is recorded yet.'];
  const shaderTextReason = SHADER_TEXT_CERTIFICATION_REASONS[presetId];
  if (shaderTextReason) {
    reasons.push(shaderTextReason);
  }
  return reasons;
}

export function syncBundledCatalogPresetFidelity(
  preset: MilkdropBundledCatalogEntry,
  measuredResult: MeasuredVisualPresetResult | undefined,
): MilkdropBundledCatalogEntry {
  if (!measuredResult) {
    return {
      ...preset,
      expectedFidelityClass: inferredCatalogFidelityWithoutMeasuredResult(),
      visualEvidenceTier: 'runtime',
      visualCertification: {
        status: 'uncertified',
        measured: false,
        source: 'inferred',
        fidelityClass: inferredCatalogFidelityWithoutMeasuredResult(),
        visualEvidenceTier: 'runtime',
        requiredBackend: 'webgpu',
        actualBackend: null,
        reasons: buildInferredCertificationReasons(preset.id),
      },
    };
  }

  return {
    ...preset,
    // A failed measurement is no better a promise than none. `fallback` here
    // would tell visitors they get a simplified render, which nobody measured.
    expectedFidelityClass:
      measuredResult.fidelityClass === 'fallback'
        ? inferredCatalogFidelityWithoutMeasuredResult()
        : measuredResult.fidelityClass,
    visualEvidenceTier: measuredResult.visualEvidenceTier,
    visualCertification: {
      status: measuredResult.certificationStatus,
      measured: true,
      source: 'reference-suite',
      fidelityClass: measuredResult.fidelityClass,
      visualEvidenceTier: measuredResult.visualEvidenceTier,
      requiredBackend: measuredResult.requiredBackend,
      actualBackend: measuredResult.actualBackend,
      reasons: measuredResult.certificationReason
        ? [measuredResult.certificationReason]
        : [],
    },
  };
}

export function buildSyncedBundledCatalogDocument({
  document,
  measuredResults,
  generatedAt,
}: {
  document: BundledCatalogDocument;
  measuredResults: readonly MeasuredVisualPresetResult[];
  generatedAt: string;
}): BundledCatalogDocument {
  const measuredById = new Map(
    measuredResults.map((preset) => [preset.id, preset]),
  );
  return {
    ...document,
    generatedAt,
    presets: document.presets.map((preset) =>
      syncBundledCatalogPresetFidelity(preset, measuredById.get(preset.id)),
    ),
  };
}

export function syncBundledCatalogFidelity({
  repoRoot,
  generatedAt = new Date().toISOString().slice(0, 10),
}: {
  repoRoot: string;
  generatedAt?: string;
}) {
  const catalogPath = path.join(repoRoot, BUNDLED_CATALOG_PATH);
  const document = JSON.parse(
    fs.readFileSync(catalogPath, 'utf8'),
  ) as BundledCatalogDocument;
  const measuredResults = loadMeasuredVisualResultsManifest(repoRoot);
  const nextDocument = buildSyncedBundledCatalogDocument({
    document,
    measuredResults: measuredResults.presets,
    generatedAt,
  });

  fs.writeFileSync(catalogPath, `${JSON.stringify(nextDocument, null, 2)}\n`);
  return {
    catalogPath,
    document: nextDocument,
  };
}

function usage() {
  console.error(
    'Usage: bun scripts/sync-bundled-catalog-fidelity.ts [--generated-at YYYY-MM-DD]',
  );
}

function parseArgs(argv: string[]) {
  const generatedAtIndex = argv.indexOf('--generated-at');
  if (generatedAtIndex === -1) {
    return {
      repoRoot: process.cwd(),
      generatedAt: undefined,
    };
  }

  if (generatedAtIndex + 1 >= argv.length) {
    return null;
  }

  return {
    repoRoot: process.cwd(),
    generatedAt: argv[generatedAtIndex + 1],
  };
}

if (import.meta.main) {
  const options = parseArgs(process.argv.slice(2));
  if (!options) {
    usage();
    process.exit(1);
  }

  try {
    const result = syncBundledCatalogFidelity(options);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
