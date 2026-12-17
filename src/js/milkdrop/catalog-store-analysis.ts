import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import measuredResultsJson from '../../data/milkdrop-parity/measured-results.json' with {
  type: 'json',
};
import visualBaselinesJson from '../../data/milkdrop-parity/visual-baselines.json' with {
  type: 'json',
};
import type {
  MilkdropBackendSupport,
  MilkdropBundledCatalogEntry,
  MilkdropCatalogEntry,
  MilkdropCompiledPreset,
  MilkdropPresetSource,
} from './types';

export type VisualFidelityTier =
  | 'measured-visual'
  | 'measured-checksum'
  | 'semantic-only'
  | 'unmeasured';

type VisualBaselinesManifest = {
  version: number;
  frames: number[];
  tolerance: number;
  generatedAt: string;
  presets: Array<{ id: string; title: string; file: string }>;
};

const VISUAL_BASELINES = visualBaselinesJson as VisualBaselinesManifest;

const MEASURED_VISUAL_IDS = new Set(
  (measuredResultsJson as MeasuredVisualResultsManifest).presets.map(
    (p) => p.id,
  ),
);

const MEASURED_CHECKSUM_IDS = new Set(
  VISUAL_BASELINES.presets.map((p) => p.id),
);

export function deriveFidelityTier(
  presetId: string,
  options?: { isCompiled?: boolean },
): VisualFidelityTier {
  if (MEASURED_VISUAL_IDS.has(presetId)) {
    return 'measured-visual';
  }
  if (MEASURED_CHECKSUM_IDS.has(presetId)) {
    return 'measured-checksum';
  }
  if (options?.isCompiled) {
    return 'semantic-only';
  }
  return 'unmeasured';
}

type MeasuredVisualPresetResult = {
  id: string;
  fidelityClass: MilkdropCatalogEntry['fidelityClass'];
  visualEvidenceTier: Extract<
    MilkdropCatalogEntry['visualEvidenceTier'],
    'visual'
  >;
  suiteStatus: 'pass' | 'fail' | 'backend-mismatch';
  certificationStatus: 'certified' | 'uncertified';
  certificationReason: string | null;
  requiredBackend: 'webgl' | 'webgpu';
  actualBackend: 'webgl' | 'webgpu' | null;
  mismatchRatio?: number | null;
  failThreshold?: number | null;
};

type MeasuredVisualResultsManifest = {
  version: number;
  updatedAt: string | null;
  presets: MeasuredVisualPresetResult[];
};

function inferredFidelityWithoutMeasuredVisualResult(
  compiled: MilkdropCompiledPreset,
): MilkdropCatalogEntry['fidelityClass'] {
  switch (compiled.ir.compatibility.parity.fidelityClass) {
    case 'fallback':
      return 'fallback';
    case 'partial':
      return 'partial';
    case 'near-exact':
    case 'exact':
      return 'partial';
  }
}

function buildInferredVisualCertificationWithoutMeasuredResult(
  compiled: MilkdropCompiledPreset,
): MilkdropCatalogEntry['visualCertification'] {
  const inferredFidelityClass =
    inferredFidelityWithoutMeasuredVisualResult(compiled);
  const inferredVisualEvidenceTier =
    compiled.ir.compatibility.parity.visualEvidenceTier === 'visual'
      ? 'runtime'
      : compiled.ir.compatibility.parity.visualEvidenceTier;

  return {
    status: 'uncertified',
    measured: false,
    source: 'inferred',
    fidelityClass: inferredFidelityClass,
    visualEvidenceTier: inferredVisualEvidenceTier,
    requiredBackend: 'webgpu',
    actualBackend: null,
    reasons: ['No measured WebGPU reference capture is recorded yet.'],
  };
}

function inferredVisualEvidenceWithoutMeasuredResult(
  compiled: MilkdropCompiledPreset,
): {
  visualEvidenceTier: MilkdropCatalogEntry['visualEvidenceTier'];
  evidence: MilkdropCatalogEntry['evidence'];
} {
  const parity = compiled.ir.compatibility.parity;
  return {
    visualEvidenceTier:
      parity.visualEvidenceTier === 'visual'
        ? 'runtime'
        : parity.visualEvidenceTier,
    evidence: {
      ...parity.evidence,
      visual: 'not-captured',
    },
  };
}

function inferredVisualCertificationWithoutMeasuredResult(
  compiled: MilkdropCompiledPreset,
): MilkdropCatalogEntry['visualCertification'] {
  return (
    compiled.ir.compatibility.parity.visualCertification ??
    buildInferredVisualCertificationWithoutMeasuredResult(compiled)
  );
}

export function supportsFromCompiled(compiled: MilkdropCompiledPreset): {
  webgl: MilkdropBackendSupport;
  webgpu: MilkdropBackendSupport;
} {
  return {
    webgl: compiled.ir.compatibility.backends.webgl,
    webgpu: compiled.ir.compatibility.backends.webgpu,
  };
}

function supportFlagMatchesCompiled(
  status: MilkdropBackendSupport['status'],
  flag: boolean | undefined,
) {
  if (typeof flag !== 'boolean') {
    return true;
  }

  return flag ? status === 'supported' : status !== 'supported';
}

function catalogSupportsMatchCompiled(
  entry: MilkdropBundledCatalogEntry,
  compiled: MilkdropCompiledPreset,
) {
  const catalogSupports = entry.supports;
  if (!catalogSupports) {
    return true;
  }

  const compiledSupports = supportsFromCompiled(compiled);
  return (
    supportFlagMatchesCompiled(
      compiledSupports.webgl.status,
      catalogSupports.webgl,
    ) &&
    supportFlagMatchesCompiled(
      compiledSupports.webgpu.status,
      catalogSupports.webgpu,
    )
  );
}

export function getValidatedCatalogOverrides(
  entry: MilkdropBundledCatalogEntry,
  compiled: MilkdropCompiledPreset,
  measuredResults: readonly MeasuredVisualPresetResult[] = (
    measuredResultsJson as MeasuredVisualResultsManifest
  ).presets,
): {
  expectedFidelityClass?: MilkdropCatalogEntry['fidelityClass'];
  visualEvidenceTier?: MilkdropCatalogEntry['visualEvidenceTier'];
  evidence?: MilkdropCatalogEntry['evidence'];
  semanticSupport?: MilkdropCatalogEntry['semanticSupport'];
  visualCertification?: MilkdropCatalogEntry['visualCertification'];
} {
  const measuredResult = measuredResults.find(
    (preset) => preset.id === entry.id,
  );
  if (measuredResult) {
    return {
      expectedFidelityClass: measuredResult.fidelityClass,
      visualEvidenceTier: measuredResult.visualEvidenceTier,
      evidence: {
        ...compiled.ir.compatibility.parity.evidence,
        runtime: 'smoke-tested',
        visual: 'reference-suite',
      },
      semanticSupport: compiled.ir.compatibility.parity.semanticSupport ?? {
        fidelityClass: compiled.ir.compatibility.parity.fidelityClass,
        evidence: compiled.ir.compatibility.parity.evidence,
        visualEvidenceTier: compiled.ir.compatibility.parity.visualEvidenceTier,
      },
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
        mismatchRatio:
          typeof measuredResult.mismatchRatio === 'number'
            ? measuredResult.mismatchRatio
            : null,
        failThreshold:
          typeof measuredResult.failThreshold === 'number'
            ? measuredResult.failThreshold
            : null,
      },
    };
  }

  const inferredVisual = inferredVisualEvidenceWithoutMeasuredResult(compiled);
  const overrides: {
    expectedFidelityClass?: MilkdropCatalogEntry['fidelityClass'];
    visualEvidenceTier?: MilkdropCatalogEntry['visualEvidenceTier'];
    evidence?: MilkdropCatalogEntry['evidence'];
    semanticSupport?: MilkdropCatalogEntry['semanticSupport'];
    visualCertification?: MilkdropCatalogEntry['visualCertification'];
  } = {
    expectedFidelityClass:
      inferredFidelityWithoutMeasuredVisualResult(compiled),
    visualEvidenceTier: inferredVisual.visualEvidenceTier,
    evidence: inferredVisual.evidence,
    semanticSupport: compiled.ir.compatibility.parity.semanticSupport ?? {
      fidelityClass: compiled.ir.compatibility.parity.fidelityClass,
      evidence: compiled.ir.compatibility.parity.evidence,
      visualEvidenceTier: compiled.ir.compatibility.parity.visualEvidenceTier,
    },
    visualCertification:
      inferredVisualCertificationWithoutMeasuredResult(compiled),
  };

  if (!catalogSupportsMatchCompiled(entry, compiled)) {
    return overrides;
  }

  if (
    entry.expectedFidelityClass ===
    compiled.ir.compatibility.parity.fidelityClass
  ) {
    overrides.expectedFidelityClass =
      inferredFidelityWithoutMeasuredVisualResult(compiled);
  }

  if (
    entry.visualEvidenceTier ===
    compiled.ir.compatibility.parity.visualEvidenceTier
  ) {
    overrides.visualEvidenceTier = inferredVisual.visualEvidenceTier;
  }

  return overrides;
}

export function getConservativeBundledCatalogProjectionDefaults(
  compiled: MilkdropCompiledPreset,
): Pick<
  MilkdropCatalogEntry,
  'fidelityClass' | 'visualEvidenceTier' | 'visualCertification' | 'evidence'
> {
  const visualEvidenceTier =
    inferredVisualEvidenceWithoutMeasuredResult(compiled);

  return {
    fidelityClass: inferredFidelityWithoutMeasuredVisualResult(compiled),
    visualEvidenceTier: visualEvidenceTier.visualEvidenceTier,
    visualCertification:
      buildInferredVisualCertificationWithoutMeasuredResult(compiled),
    evidence: visualEvidenceTier.evidence,
  };
}

/**
 * Compiled presets kept for reuse. Each holds its whole IR (equations,
 * shaders, compatibility analysis): about 200 KB of heap on average, so an
 * unbounded cache grew by about that much for every preset an autoplay
 * session visited, and by another copy for every saved edit. 48 covers the
 * curated prefetch (20) and recent history with room to spare; a preset
 * evicted here only costs a recompile (a few ms) if it comes back.
 */
export const MAX_COMPILED_PRESET_CACHE_SIZE = 48;

export function createCatalogAnalysis({
  compilePresetImpl = compileMilkdropPresetSource,
  maxCacheSize = MAX_COMPILED_PRESET_CACHE_SIZE,
}: {
  compilePresetImpl?: typeof compileMilkdropPresetSource;
  maxCacheSize?: number;
} = {}) {
  // Insertion order is recency order: a hit moves its key to the end, and
  // eviction takes from the front.
  const analysisCache = new Map<
    string,
    { id: string; compiled: MilkdropCompiledPreset }
  >();
  const analysisById = new Map<string, MilkdropCompiledPreset>();
  const analysisOptionsKey = 'compat';

  const evictOldest = () => {
    const oldest = analysisCache.keys().next();
    if (oldest.done) return;
    const evicted = analysisCache.get(oldest.value);
    analysisCache.delete(oldest.value);
    if (evicted && analysisById.get(evicted.id) === evicted.compiled) {
      analysisById.delete(evicted.id);
    }
  };

  const getCompiled = (source: MilkdropPresetSource) => {
    const cacheKey = `${analysisOptionsKey}:${source.id}:${source.updatedAt ?? 0}:${source.raw}`;
    const cached = analysisCache.get(cacheKey);
    if (cached) {
      analysisCache.delete(cacheKey);
      analysisCache.set(cacheKey, cached);
      return cached.compiled;
    }
    const compiled = compilePresetImpl(source.raw, source);
    analysisCache.set(cacheKey, { id: source.id, compiled });
    analysisById.set(source.id, compiled);
    while (analysisCache.size > Math.max(1, maxCacheSize)) {
      evictOldest();
    }
    return compiled;
  };

  return {
    getCompiled,
    getCachedCompiled(id: string) {
      return analysisById.get(id) ?? null;
    },
  };
}
