import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PresetCatalogEntry } from '../src/js/frontend/contracts.ts';
import { createForwardedEngineActions } from '../src/js/frontend/engine/engine-forwarding.ts';
import type { EngineSnapshot } from '../src/js/frontend/engine/engine-snapshot.ts';
import type {
  EngineContextValue,
  EngineSnapshotValue,
} from '../src/js/frontend/engine-context.tsx';
import {
  buildPaletteActions,
  type PaletteActionContext,
} from '../src/js/frontend/palette-actions.ts';
import {
  type WorkspaceContextValue,
  WorkspaceValueProvider,
} from '../src/js/frontend/workspace-context.tsx';

/**
 * Renders workspace panels against fake context values so tests can assert on
 * the DOM the user actually gets. Prefer this over reading component source
 * text: source assertions freeze a refactor in place and go red when dead code
 * is deleted, while these assertions only fail when behavior changes.
 */

const noop = () => {};
const asyncNoop = async () => {};

export function makePresetEntry(
  overrides: Partial<PresetCatalogEntry> = {},
): PresetCatalogEntry {
  return {
    id: 'preset-alpha',
    title: 'Alpha',
    author: 'Test Author',
    tags: ['test'],
    ...overrides,
  };
}

export function makeUiValue(
  overrides: Partial<WorkspaceContextValue> = {},
): WorkspaceContextValue {
  return {
    routeState: {
      presetId: null,
      collectionTag: null,
      panel: null,
      audioSource: null,
      agentMode: false,
    },
    commitRoute: noop,
    setRouteState: noop,

    deferredSearch: '',
    motionPreference: { enabled: true },
    pendingPresetIdRef: { current: null },
    qualityPreset: {
      id: 'balanced',
      label: 'Balanced',
      description: 'Balanced quality.',
      maxPixelRatio: 1.5,
    },
    searchQuery: '',
    setSearchQuery: noop,
    setStatusMessage: noop,
    showExtendedSources: false,
    stageRef: { current: null },
    toast: null,
    dismissToast: noop,
    toggleExtendedSources: noop,
    setYoutubeUrl: noop,
    youtubeCanLoad: false,
    youtubeFeedback: '',
    youtubeInputInvalid: false,
    youtubeLoading: false,
    youtubePreviewRef: { current: null },
    youtubeReady: false,
    youtubeTransport: null,
    youtubeTransportControls: {
      play: noop,
      pause: noop,
      seekTo: noop,
      nudge: noop,
    },
    youtubeUrl: '',
    recentYouTubeVideos: [],
    renderPreferences: { compatibilityMode: false },
    fallbackCatalog: [],
    fallbackCatalogError: null,
    fallbackCatalogReady: true,
    activityCatalog: [],
    presetQueue: {
      presetIds: [],
      entries: [],
      add: noop,
      remove: noop,
      clear: noop,
      move: noop,
      popNext: () => null,
      replaceQueue: noop,
    },

    handleImport: asyncNoop,
    handleShowCurrentLink: asyncNoop,
    handleCopyEmbedCode: async () => false,
    updatePanel: noop,
    ...overrides,
  };
}

export function makeEngineValue(
  overrides: Partial<EngineContextValue> = {},
): EngineContextValue {
  return {
    // Every pure engine forward, answering as it does before the engine
    // mounts; the entries below override the ones a test cares about.
    ...createForwardedEngineActions(() => null),
    presetPreviews: {},
    catalog: [],
    catalogError: null,
    catalogReady: true,
    retryCatalogLoad: noop,
    collectionTags: [],
    engineReady: true,
    favoritePresets: [],
    featuredPreset: null,
    filteredCatalog: [],
    audioActive: false,
    attractPreviewLive: false,
    loadingRequestedPreset: false,
    missingRequestedPreset: false,
    recentPresets: [],
    selectedPreset: null,

    exportPreset: noop,
    exportUserPresets: async () => 0,
    getOriginalPresetSource: async () => null,
    duplicatePreset: asyncNoop,
    deleteActivePreset: asyncNoop,
    getVideoExportRuntime: () => null,
    importPresetFiles: asyncNoop,
    requestPresetPreviews: asyncNoop,
    pausePreview: noop,
    resumePreview: noop,
    refreshPresetPreviews: asyncNoop,
    startAudioSource: asyncNoop,
    toggleFavoritePreset: asyncNoop,
    handlePresetSelection: noop,
    handlePreviousPreset: noop,
    handlePlayPreset: asyncNoop,
    handleShufflePreset: noop,
    handleAudioStart: async () => ({
      ok: false,
      source: null,
      message: 'Audio is not wired in this test.',
    }),
    handleAudioStop: noop,
    handleTogglePlayback: noop,
    loadRecentYouTubeVideo: noop,
    loadYouTubePreview: noop,
    clearRecentYouTubeVideos: noop,
    handleYoutubeUrlKeyDown: noop,
    setQualityPreset: noop,
    setAutoplay: noop,
    setTransitionMode: noop,
    startManualCrossfade: noop,
    setCrossfade: noop,
    getCrossfade: () => null,
    setBlendDuration: noop,
    updateEditorSource: noop,
    updateFieldLive: noop,
    setPlaybackPaused: () => false,
    stepPlaybackFrame: () => false,
    applyEditorSourceAwaited: async () => null,
    applyEditorFieldsAwaited: async () => null,
    getEditorSessionState: () => null,
    handleVisualSearch: asyncNoop,
    updateInspectorField: noop,
    getActiveCompiledPreset: () => null,
    ...overrides,
  };
}

export type RenderedWorkspace = {
  container: HTMLElement;
  rerender: (next: ReactNode) => void;
  dispose: () => void;
  /** Finds an element by its `aria-label`. */
  byLabel: (label: string) => HTMLElement | null;
  /** Clicks an element and flushes the resulting React render. */
  click: (target: Element | null | undefined) => void;
  text: () => string;
};

/**
 * A click event carrying mouse fields, for links that tell a plain click from
 * a new-tab one. The test DOM has no MouseEvent constructor.
 */
export function mouseClick(
  modifiers: {
    button?: number;
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  } = {},
): Event {
  const event = new Event('click', { bubbles: true, cancelable: true });
  for (const [name, value] of Object.entries({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...modifiers,
  })) {
    Object.defineProperty(event, name, { value });
  }
  return event;
}

export function renderWorkspace(
  node: ReactNode,
  options: {
    ui?: Partial<WorkspaceContextValue>;
    engine?: Partial<EngineContextValue>;
    snapshot?: EngineSnapshot | null;
  } = {},
): RenderedWorkspace {
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.createElement('div');
  container.className = 'stims-shell';
  document.body.appendChild(container);

  const ui = makeUiValue(options.ui);
  const engine = makeEngineValue(options.engine);
  const snapshot: EngineSnapshotValue = {
    engineSnapshot: options.snapshot ?? null,
  };

  const root = createRoot(container);

  const paint = (child: ReactNode) => {
    act(() => {
      root.render(
        <WorkspaceValueProvider ui={ui} engine={engine} snapshot={snapshot}>
          {child}
        </WorkspaceValueProvider>,
      );
    });
  };

  paint(node);

  return {
    container,
    rerender: paint,
    dispose: () => {
      act(() => root.unmount());
      container.remove();
    },
    byLabel: (label: string) =>
      container.querySelector<HTMLElement>(`[aria-label="${label}"]`),
    click: (target: Element | null | undefined) => {
      if (!target) throw new Error('renderWorkspace.click: no such element');
      act(() => {
        (target as HTMLElement).click();
      });
    },
    text: () => container.textContent ?? '',
  };
}

/**
 * A palette-action context with an inert engine and every flag off, for
 * building the command palette's actions without mounting the shell.
 */
export function paletteActionContext(
  overrides: Partial<PaletteActionContext> = {},
): PaletteActionContext {
  const engine = makeEngineValue();
  return {
    engineRef: { current: engine },
    engineBridgeRef: { current: engine },
    engineSnapshotRef: { current: null },
    uiRef: { current: {} as unknown as WorkspaceContextValue },
    paletteSurface: { updatePanel: () => {}, routePanel: () => null },
    handleToggleFullscreen: () => {},
    setShowShortcuts: () => {},
    toggleFavoriteCurrentPreset: () => {},
    liveMode: false,
    isFullscreen: false,
    hostingWatchParty: false,
    themeChoice: 'dark',
    editorDirty: false,
    playbackPaused: false,
    ...overrides,
  };
}

/** The command palette's actions, built from `paletteActionContext`. */
export function buildTestPaletteActions(
  overrides: Partial<PaletteActionContext> = {},
) {
  return buildPaletteActions(paletteActionContext(overrides));
}
