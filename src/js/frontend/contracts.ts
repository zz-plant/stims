/**
 * Panel and audio-source unions are owned by core/url-params.ts — the router
 * has to agree with the router. Re-exported here so frontend code keeps its
 * single import site.
 */

import type { SemanticDiscoveryRoute } from '../../../functions/discover-slugs.ts';
import {
  ALL_PANEL_IDS,
  type AudioSource,
  type PanelState,
  type RoutedPanelId,
  type VisualDriverParam,
} from '../core/url-params.ts';
import type { VisualFidelityTier } from '../milkdrop/catalog-store-analysis.ts';
import type {
  MilkdropPresetLineageRef,
  MilkdropVisualCertification,
} from '../milkdrop/types.ts';

export { ALL_PANEL_IDS, type AudioSource, type PanelState, type RoutedPanelId };

/**
 * What starting an audio source did. `ok` is true only when the requested
 * source is the one now playing. A fallback (an in-app browser gets demo audio
 * instead of the microphone) is `ok: false`, naming the source that did start
 * and the message the visitor saw.
 */
export type AudioStartOutcome =
  | { ok: true; source: AudioSource }
  | { ok: false; source: AudioSource | null; message: string };

export type LaunchIntent = {
  presetId: string | null;
  collectionTag: string | null;
  panel: PanelState;
  audioSource: AudioSource | null;
  agentMode: boolean;
  previewMode?: boolean;
  /** Open an autonomous visual session (`?driver=`); ignored with audio. */
  visualDriver?: VisualDriverParam | null;
  /** `?seed=` for the session's simulation clock. */
  seed?: number | null;
  /** Open still regardless of the requested driver. */
  reducedMotion?: boolean;
  /**
   * An experience configuration link token (`?config=`), opaque here: the
   * engine decodes it, checks it and restores the session it describes.
   */
  configurationToken?: string | null;
};

export type SessionRouteState = {
  presetId: string | null;
  collectionTag: string | null;
  panel: PanelState;
  audioSource: AudioSource | null;
  agentMode: boolean;
  previewMode?: boolean;
  hideOverlays?: boolean;
  invalidExperienceSlug?: string | null;
  invalidPanel?: string | null;
  /** Video carried by a shared link, so the recipient lands on the same track. */
  youtubeVideoId?: string | null;
  youtubeStartSeconds?: number | null;
  /** Encoded shared preset set from ?set= */
  sharedSet?: string | null;
  /** Autonomous visual session driver from ?driver= */
  visualDriver?: VisualDriverParam | null;
  /** Experience configuration link token from ?config= (#1790). */
  sceneConfig?: string | null;
  /** Semantic landing context retained while Browse shows its real filter. */
  discovery?: SemanticDiscoveryRoute;
};

export type EngineAudioRequest =
  | { source: 'demo' }
  | { source: 'microphone'; stream?: MediaStream }
  | { source: 'file'; stream: MediaStream }
  | {
      source: 'tab' | 'youtube';
      stream: MediaStream;
      cropTarget?: Element | null;
    };

import type { PerceptualSummary } from '../core/perceptual-evidence.ts';
/**
 * Computed (not authored) flash/luminance-volatility summary for one preset,
 * produced by `bun run lab:flash-risk -- --preset <id>` — see
 * scripts/preset-lab-flash-risk.ts. Same category of field as fidelityTier /
 * visualCertification below: a classifier run offline and cached here, not
 * something hand-tagged per preset.
 *
 * SCAFFOLD: nothing in the catalog build currently populates this field, and
 * the underlying detector's threshold is explicitly a placeholder (see the
 * flash-risk script's file header) — do not surface `flashRiskLevel` in UI
 * or treat it as a safety guarantee until it's backed by real corpus-wide
 * data and a threshold sourced from actual photosensitivity guidance.
 */
/**
 * Owned by core/sensory-profile.ts, which also holds the classifier that
 * decides the risk bands — the merge script and the UI have to agree on what
 * "high" means. Re-exported here so frontend code keeps one import site.
 */
import type {
  FlashRiskLevel,
  PresetSensoryProfile,
} from '../core/sensory-profile.ts';

export type { FlashRiskLevel, PresetSensoryProfile };

export type PresetCatalogEntry = {
  id: string;
  title: string;
  author?: string;
  authorUrl?: string;
  derivedFrom?: MilkdropPresetLineageRef[];
  file?: string;
  bundledFile?: string;
  tags?: string[];
  searchTerms?: string[];
  preview?: boolean;
  /** Curation rank: curated tier first, mass import stamped >= 10_000 by
   * catalog-bundled-pipeline. Drives the "curated" browse sort. */
  curatedRank?: number;
  /** The catalog's number for this preset, printed on its swatch strip. */
  catalogNumber?: number;
  isFavorite?: boolean;
  rating?: number;
  historyIndex?: number;
  lastOpenedAt?: number;
  expectedFidelityClass?: string;
  fidelityClass?: string;
  /** Near-duplicate cluster annotation (dedup-catalog.ts); duplicateOf names
   * the cluster representative when this entry is a non-representative. */
  similarity?: { clusterId: string; duplicateOf?: string };
  fidelityTier?: VisualFidelityTier;
  visualCertification?: MilkdropVisualCertification;
  sensoryProfile?: PresetSensoryProfile;
  /** Perceptual lab measurements; an absent dimension is unknown, not 0. */
  perceptual?: PerceptualSummary;
  /** Offline quality scoring; the browse row reads measuredReactivity. */
  quality?: {
    score?: number;
    components?: { measuredReactivity?: number | null };
  };
  supports?: {
    webgl?: boolean;
    webgpu?: boolean;
  };
};

// Edge API request/response contracts live in `src/js/core/edge-contracts.ts`
// so that `core/` consumers can import them too — see the note in that file.
