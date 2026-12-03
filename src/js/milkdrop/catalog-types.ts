import type {
  MilkdropBackendSupport,
  MilkdropCompatibilityEvidence,
  MilkdropFeatureKey,
  MilkdropFidelityClass,
  MilkdropParityReport,
  MilkdropPresetLineageRef,
  MilkdropPresetOrigin,
  MilkdropPresetSource,
  MilkdropSemanticSupport,
  MilkdropVisualCertification,
  MilkdropVisualEvidenceTier,
} from 'milkdrop-toolchain/src/common-types.ts';
import type { PerceptualSummary } from '../core/perceptual-evidence.ts';
import type { PresetSensoryProfile } from '../core/sensory-profile.ts';
import type { VisualFidelityTier } from './catalog-store-analysis.ts';

/**
 * Offline measurements the catalog ships per preset: the quality scorer's
 * component breakdown (scripts/score-catalog) and the photosensitivity audit
 * (scripts/analyze-preset-flash + merge-flash-audit). Both are produced by
 * lab runs, not at runtime, so they ride the manifest and must be carried
 * across the catalog projections rather than recomputed.
 */
export type MilkdropPresetMeasurements = {
  quality?: {
    score?: number;
    components?: {
      fidelity?: number | null;
      evidence?: number | null;
      staticAudio?: number | null;
      measuredReactivity?: number | null;
      motion?: number | null;
      flashPenalty?: number | null;
      duplicatePenalty?: number | null;
    };
  };
  sensoryProfile?: PresetSensoryProfile;
  /**
   * Perceptual lab measurements (#1791). A dimension absent here was not
   * measured; it is unknown, never 0.
   */
  perceptual?: PerceptualSummary;
};

export type MilkdropBundledCatalogEntry = MilkdropPresetMeasurements & {
  id: string;
  title: string;
  author?: string;
  authorUrl?: string;
  file: string;
  tags?: string[];
  searchTerms?: string[];
  curatedRank?: number;
  /** The catalog's own number for the preset (catalog.json `order`), printed
   * on its swatch. Stable across catalog updates; absent for presets that did
   * not come from the bundled catalog. */
  catalogNumber?: number;
  /** Near-duplicate cluster annotation from scripts/dedup-catalog.ts. */
  similarity?: { clusterId: string; duplicateOf?: string };
  corpusTier?: 'bundled' | 'certified' | 'exploratory';
  certification?: 'bundled' | 'certified' | 'exploratory';
  expectedFidelityClass?: MilkdropFidelityClass;
  visualEvidenceTier?: MilkdropVisualEvidenceTier;
  semanticSupport?: MilkdropSemanticSupport;
  visualCertification?: MilkdropVisualCertification;
  supports?: {
    webgl?: boolean;
    webgpu?: boolean;
  };
  preview?: boolean;
};

export type MilkdropCatalogEntry = MilkdropPresetMeasurements & {
  id: string;
  title: string;
  author?: string;
  authorUrl?: string;
  derivedFrom?: MilkdropPresetLineageRef[];
  origin: MilkdropPresetOrigin;
  tags: string[];
  /** Extra words Browse search matches, e.g. visual terms written by
   * scripts/build-visual-embeddings.ts. */
  searchTerms?: string[];
  curatedRank?: number;
  /** The catalog's own number for the preset (catalog.json `order`), printed
   * on its swatch. Stable across catalog updates; absent for presets that did
   * not come from the bundled catalog. */
  catalogNumber?: number;
  similarity?: { clusterId: string; duplicateOf?: string };
  isFavorite: boolean;
  rating: number;
  lastOpenedAt?: number;
  updatedAt?: number;
  historyIndex?: number;
  featuresUsed: MilkdropFeatureKey[];
  warnings: string[];
  supports: {
    webgl: MilkdropBackendSupport;
    webgpu: MilkdropBackendSupport;
  };
  fidelityClass: MilkdropFidelityClass;
  visualEvidenceTier: MilkdropVisualEvidenceTier;
  fidelityTier: VisualFidelityTier;
  semanticSupport: MilkdropSemanticSupport;
  visualCertification: MilkdropVisualCertification;
  evidence: MilkdropCompatibilityEvidence;
  certification: 'bundled' | 'certified' | 'exploratory';
  corpusTier: 'bundled' | 'certified' | 'exploratory';
  parity: MilkdropParityReport;
  bundledFile?: string;
  preview?: boolean;
};

export interface MilkdropCatalogStore {
  listPresets(): Promise<MilkdropCatalogEntry[]>;
  getPresetSource(id: string): Promise<MilkdropPresetSource | null>;
  prefetchCompiledPresets(limit?: number): Promise<void>;
  savePreset(source: MilkdropPresetSource): Promise<MilkdropPresetSource>;
  deletePreset(id: string): Promise<void>;
  saveDraft(id: string, raw: string): Promise<void>;
  getDraft(id: string): Promise<string | null>;
  /** Drop the preset's draft so its original source loads again. */
  clearDraft(id: string): Promise<void>;
  setFavorite(id: string, favorite: boolean): Promise<void>;
  setRating(id: string, rating: number): Promise<void>;
  recordRecent(id: string): Promise<void>;
  pushHistory(id: string): Promise<void>;
  getHistory(): Promise<string[]>;
}
