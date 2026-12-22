import { createContext, type ReactNode, useContext } from 'react';
import type { MilkdropPresetRenderPreview } from '../milkdrop/preset-preview.ts';
import type {
  AudioStartOutcome,
  PresetCatalogEntry,
  SessionRouteState,
} from './contracts.ts';
import type { ForwardedEngineActions } from './engine/engine-forwarding.ts';
import type { EngineSnapshot } from './engine/engine-snapshot.ts';

/* ── Engine Snapshot (changes every frame) ──────────────────────── */

export interface EngineSnapshotValue {
  engineSnapshot: EngineSnapshot | null;
}

const EngineSnapshotCtx = createContext<EngineSnapshotValue | null>(null);

export function useEngineSnapshot(): EngineSnapshotValue {
  const ctx = useContext(EngineSnapshotCtx);
  if (!ctx) {
    throw new Error('useEngineSnapshot must be used within an EngineProvider');
  }
  return ctx;
}

/* ── Engine Data + Actions (stable between user actions / preset switches) ─── */

/**
 * Everything components can do or read through the engine. Actions the
 * workspace passes straight through (export, crossfade, live edits, …) come
 * from `ForwardedEngineActions`, typed from the engine adapter itself — add
 * one in engine-forwarding.ts and it is here. The members below carry state
 * or do workspace work of their own.
 */
export interface EngineContextValue extends ForwardedEngineActions {
  presetPreviews: Record<string, MilkdropPresetRenderPreview>;
  catalog: PresetCatalogEntry[];
  catalogError: string | null;
  catalogReady: boolean;
  /** Loads the preset list again after `catalogError`, without a reload. */
  retryCatalogLoad: () => void;
  collectionTags: string[];
  engineReady: boolean;
  favoritePresets: PresetCatalogEntry[];
  featuredPreset: PresetCatalogEntry | null;
  filteredCatalog: PresetCatalogEntry[];
  audioActive: boolean;
  /** The landing page's decorative preview is allowed to render: false on
   * low-power and reduced-motion devices, and once a blank preview has been
   * paused. */
  attractPreviewLive: boolean;
  loadingRequestedPreset: boolean;
  missingRequestedPreset: boolean;
  recentPresets: PresetCatalogEntry[];
  selectedPreset: PresetCatalogEntry | null;

  importPresetFiles: (files: FileList | File[] | null) => Promise<void>;
  requestPresetPreviews: (presetIds: string[]) => Promise<void>;
  refreshPresetPreviews: (presetIds: string[]) => Promise<void>;
  startAudioSource: (request: {
    cropTarget?: HTMLElement | null;
    launchState?: SessionRouteState;
    source: 'demo' | 'microphone' | 'tab' | 'youtube' | 'file';
    stream?: MediaStream;
  }) => Promise<void>;
  toggleFavoritePreset: (presetId: string, favorite: boolean) => Promise<void>;
  handlePresetSelection: (presetId: string) => void;
  handlePreviousPreset: () => void;
  handlePlayPreset: (presetId: string) => Promise<void>;
  handleShufflePreset: () => void;
  handleAudioStart: (
    source: 'demo' | 'microphone' | 'tab' | 'youtube' | 'file',
    deviceId?: string,
    presetOverride?: string | null,
  ) => Promise<AudioStartOutcome>;
  handleAudioStop: () => void;
  /** Holds or releases the stage without ending the session (Space). */
  handleTogglePlayback: () => void;
  loadRecentYouTubeVideo: (videoId: string, onLoaded?: () => void) => void;
  loadYouTubePreview: (requestedUrl?: string, onLoaded?: () => void) => void;
  clearRecentYouTubeVideos: () => void;
  handleYoutubeUrlKeyDown: (
    event: React.KeyboardEvent<HTMLInputElement>,
    onLoaded?: () => void,
  ) => void;
  setQualityPreset: (presetId: string) => void;
  /** Hold or release the stage; returns the state applied (needs audio). */
  setPlaybackPaused: (paused: boolean) => boolean;
  handleVisualSearch: () => Promise<void>;
  updateInspectorField: (key: string, value: number) => void;
}

export const EngineCtx = createContext<EngineContextValue | null>(null);

export function useEngine(): EngineContextValue {
  const ctx = useContext(EngineCtx);
  if (!ctx) {
    throw new Error('useEngine must be used within an EngineProvider');
  }
  return ctx;
}

export function EngineProvider({
  snapshot,
  data,
  children,
}: {
  snapshot: EngineSnapshotValue;
  data: EngineContextValue;
  children: ReactNode;
}) {
  return (
    <EngineSnapshotCtx value={snapshot}>
      <EngineCtx value={data}>{children}</EngineCtx>
    </EngineSnapshotCtx>
  );
}
