/**
 * Workspace React Hooks — encapsulates core state orchestration for panels, dialogs, fullscreen
 * events, auto-play queues, and stage liveness tracking inside the workspace shell.
 */

import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getDevicePerformanceProfile } from '../core/device-profile.ts';
import { createLogger } from '../core/logger.ts';
import { noteSubstitution } from '../core/services/preset-telemetry.ts';
import {
  sampleStageLiveness,
  shouldRetireAttractRender,
} from '../core/services/stage-liveness.ts';
import {
  DEFAULT_QUALITY_PRESETS,
  QUALITY_STORAGE_KEY,
  setQualityPresetById,
} from '../core/settings-panel.ts';
import { applyRecipe } from '../milkdrop/cookbook.ts';
import { resolvePresetId } from '../milkdrop/preset-id-resolution.ts';
import { FIRST_RUN_PRESET_ID } from '../milkdrop/runtime/first-run-preset.ts';
import { scheduleOnFirstIntent } from '../utils/browser/idle-task.ts';
import { recordStatusMessage } from './agent-state.ts';
import type { LaunchIntent, SessionRouteState } from './contracts.ts';
import { createForwardedEngineActions } from './engine/engine-forwarding.ts';
import type {
  EngineSnapshot,
  MilkdropEngineAdapter,
} from './engine/milkdrop-engine-adapter.ts';
import {
  setAudioBandScalars,
  setAudioEnergy,
} from './engine-audio-energy-store.ts';
import { setActiveFileAudioPaused } from './file-audio.ts';
import { useAudioSourceSync } from './hooks/use-audio-source-sync.ts';
import { useCanvasGestures } from './hooks/use-canvas-gestures.ts';
import { useCatalogLoading } from './hooks/use-catalog-loading.ts';
import { useDocumentDatasetSync } from './hooks/use-document-dataset-sync.ts';
import {
  useFlashSafety,
  useStageBrightness,
  useStageSensoryBrightness,
} from './hooks/use-flash-safety.ts';
import { usePresetPreviews } from './hooks/use-preset-previews.ts';
import { usePresetRouteSync } from './hooks/use-preset-route-sync.ts';
import { useStageCanvasSync } from './hooks/use-stage-canvas-sync.ts';
import { useStoreSubscriptions } from './hooks/use-store-subscriptions.ts';
import { afterLoadPhasePainted, reportLoadStatus } from './load-status.ts';
import { warmFavoriteForOffline } from './offline-favorites.ts';
import { decidePresetRoutePush } from './preset-route-push.ts';
import { ensurePersistentStorage } from './storage-persistence.ts';
import {
  buildSessionRouteSearch,
  parsePlainSearch,
  readSessionRouteState,
  stringifyPlainSearch,
} from './url-state.ts';
import { createLazyFactory } from './use-lazy-factory.ts';
import {
  buildLaunchIntent,
  decideEngineBootstrap,
} from './workspace-helpers.ts';
import { useWorkspaceToast } from './workspace-toast.ts';
import { useWorkspaceYouTubePreview } from './workspace-youtube-preview.ts';

const log = createLogger('WorkspaceHooks');

/**
 * How long the attract render gets before it is judged. Covers the gap
 * between the runtime reporting ready and its first composited frame:
 * shader compile, first preset apply, first present.
 */
const ATTRACT_LIVENESS_SETTLE_MS = 2500;

/** Gap before the confirming sample, so one unlucky frame cannot condemn it. */
const ATTRACT_LIVENESS_CONFIRM_MS = 1200;

/**
 * Longest a deep link's engine mount waits for the launch page to paint. The
 * page is one small lazy chunk; this only bounds a chunk that never arrives.
 */
const LAUNCH_PAINT_WAIT_MS = 1500;

const loadMilkdropEngineAdapter = () =>
  import('./engine/milkdrop-engine-adapter.ts').then(
    ({ createMilkdropEngineAdapter }) => createMilkdropEngineAdapter(),
  );

function createEngineAccessor() {
  let current: MilkdropEngineAdapter | null = null;
  const set = (adapter: MilkdropEngineAdapter | null) => {
    current = adapter;
  };
  const get = () => current;
  return {
    set,
    actions: createForwardedEngineActions(get),
    preview: {
      pausePreview: () => current?.pausePreview(),
      resumePreview: () => current?.resumePreview(),
    },
  };
}

function createEngineAdapterFactory({
  engineRef,
  setEngineAccessor,
  engineAdapterPromiseRef,
  engineUnsubscribeRef,
  engineSnapshotRef,
  sessionDisposedRef,
  setEngineSnapshot,
}: {
  engineRef: { current: MilkdropEngineAdapter | null };
  setEngineAccessor: (adapter: MilkdropEngineAdapter | null) => void;
  engineAdapterPromiseRef: { current: Promise<MilkdropEngineAdapter> | null };
  engineUnsubscribeRef: { current: (() => void) | null };
  engineSnapshotRef: { current: EngineSnapshot | null };
  sessionDisposedRef: { current: boolean };
  setEngineSnapshot: Dispatch<SetStateAction<EngineSnapshot | null>>;
}) {
  return createLazyFactory({
    name: 'EngineAdapter',
    factory: loadMilkdropEngineAdapter,
    // Subscribing here rather than in `factory` keeps a superseded adapter
    // from overwriting the live session's unsubscribe: `install` runs only
    // after createLazyFactory has confirmed this call still owns the slot.
    install: (adapter) => {
      engineUnsubscribeRef.current = adapter.subscribe((snapshot) => {
        engineSnapshotRef.current = snapshot;
        setEngineSnapshot(snapshot);
      });
    },
    getRef: () => engineRef.current,
    setRef: (adapter) => {
      engineRef.current = adapter;
      setEngineAccessor(adapter);
    },
    getPromiseRef: () => engineAdapterPromiseRef.current,
    setPromiseRef: (p) => {
      engineAdapterPromiseRef.current = p;
    },
    cleanup: (adapter) => adapter.dispose(),
    isDisposed: () => sessionDisposedRef.current,
  });
}

async function mountEngineAdapter({
  stageRef,
  ensureEngineMountPromiseRef,
  ensureEngineAdapter,
  intent,
}: {
  stageRef: { current: HTMLDivElement | null };
  ensureEngineMountPromiseRef: {
    current: Promise<MilkdropEngineAdapter> | null;
  };
  ensureEngineAdapter: () => Promise<MilkdropEngineAdapter>;
  intent: LaunchIntent;
}): Promise<MilkdropEngineAdapter> {
  const stage = stageRef.current;
  if (!stage) {
    throw new Error('The visualizer stage is not ready yet.');
  }

  if (ensureEngineMountPromiseRef.current) {
    return ensureEngineMountPromiseRef.current;
  }

  const mountPromise = (async () => {
    reportLoadStatus('runtime');
    const adapter = await ensureEngineAdapter();
    if (adapter.isMounted()) {
      return adapter;
    }

    await adapter.mount(stage, intent);
    return adapter;
  })();

  ensureEngineMountPromiseRef.current = mountPromise;

  try {
    return await mountPromise;
  } finally {
    ensureEngineMountPromiseRef.current = null;
  }
}

export function useWorkspaceRouteState() {
  const [routeState, setRouteState] = useState<SessionRouteState>(() =>
    readSessionRouteState(),
  );
  const previousPanelRef = useRef<SessionRouteState['panel']>(routeState.panel);

  useEffect(() => {
    const previousPanel = previousPanelRef.current;
    previousPanelRef.current = routeState.panel;

    const currentSearch = parsePlainSearch(window.location.search);
    const nextSearch = buildSessionRouteSearch(routeState, currentSearch);
    const serialized = stringifyPlainSearch(nextSearch);
    const current = window.location.search;
    if (serialized === current) {
      return;
    }

    const hash = window.location.hash;
    const newUrl = hash ? `${serialized}${hash}` : serialized;
    // Opening a panel pushes a history entry so the browser Back button (and
    // the Android back gesture) closes the sheet instead of leaving the
    // site. Every other route change — preset switches, audio source,
    // filters, panel-to-panel moves — stays a replace so history isn't
    // flooded with entries.
    if (routeState.panel !== null && previousPanel === null) {
      window.history.pushState(null, '', newUrl);
    } else {
      window.history.replaceState(null, '', newUrl);
    }
  }, [routeState]);

  useEffect(() => {
    const onPopState = () => {
      const nextState = readSessionRouteState();
      setRouteState(nextState);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Takes an updater as well as a whole state. Handlers that spread the
  // `routeState` their render captured (`{ ...routeState, panel: null }`)
  // silently rewrite every other field to that render's values: a Backspace
  // that went to the previous preset and, in the same keystroke, closed the
  // Browse sheet committed the close with the *old* presetId and put the
  // preset straight back — a 2.5s blend of a preset into itself. Anything
  // that owns one field should change only that field.
  const commitRoute = (nextState: SetStateAction<SessionRouteState>) => {
    setRouteState(nextState);
  };

  return {
    commitRoute,
    routeState,
    setRouteState,
  };
}

export function useWorkspaceSessionState({
  routeState,
  setRouteState,
}: {
  routeState: SessionRouteState;
  setRouteState: Dispatch<SetStateAction<SessionRouteState>>;
}) {
  const [engineSnapshot, setEngineSnapshot] = useState<EngineSnapshot | null>(
    null,
  );
  const [searchQuery, setSearchQuery] = useState(
    routeState.discovery?.searchQuery ?? '',
  );
  useEffect(() => {
    setSearchQuery(routeState.discovery?.searchQuery ?? '');
  }, [routeState.discovery?.searchQuery]);
  const { motionPreference, qualityPreset, renderPreferences } =
    useStoreSubscriptions();
  const [showExtendedSources, setShowExtendedSources] = useState(false);
  const [statusMessage, setStatusMessageState] = useState<string | null>(null);
  // Status toasts are the app's confirmation channel but they evaporate;
  // mirror every message into the agent-state ring buffer so automation can
  // verify effects after the fact.
  const setStatusMessage = useCallback((message: string | null) => {
    recordStatusMessage(message);
    setStatusMessageState(message);
  }, []);
  const deferredSearch = useDeferredValue(searchQuery);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<MilkdropEngineAdapter | null>(null);
  const [engineAccessor] = useState(createEngineAccessor);
  const forwardedEngineActions = engineAccessor.actions;
  const engineSnapshotRef = useRef<EngineSnapshot | null>(null);
  const sessionDisposedRef = useRef(false);
  const engineAdapterPromiseRef = useRef<Promise<MilkdropEngineAdapter> | null>(
    null,
  );
  const engineUnsubscribeRef = useRef<(() => void) | null>(null);
  const ensureEngineMountPromiseRef =
    useRef<Promise<MilkdropEngineAdapter> | null>(null);
  const pendingPresetIdRef = useRef<string | null>(routeState.presetId);
  // Preset ids that already timed out or failed. Loading the fallback changes
  // `activePresetId`, which re-runs the load effect; without this the effect
  // would keep re-requesting the preset that just failed, forever.
  const failedPresetIdsRef = useRef<Set<string>>(new Set());
  // The resolved route preset id the route -> engine effect last acted on.
  // Distinguishes "the route changed, push it to the engine" from "the engine
  // moved on its own and this effect is only re-running because of it" — see
  // the guard in that effect.
  const handledRouteRequestRef = useRef<string | null>(null);
  const initialLaunchIntentRef = useRef(buildLaunchIntent(routeState));

  // Frame-fresh energy for UI that pulses with the music (stage --energy,
  // launch trace): the engine snapshot only refreshes on discrete
  // emitChange events, so while audio is live poll the signal tracker each
  // animation frame and feed the audio-energy store directly. The store's
  // dead-band keeps quiet frames free, and rAF stops on hidden tabs where
  // nothing pulses anyway.
  const audioActive = engineSnapshot?.audioActive ?? false;
  useEffect(() => {
    if (!audioActive) return;
    let frameId = 0;
    const publish = () => {
      const levels = engineRef.current?.getAudioLevels();
      if (levels) {
        setAudioEnergy(levels.energy);
        setAudioBandScalars(levels.bass, levels.mid, levels.treble);
      }
      frameId = requestAnimationFrame(publish);
    };
    frameId = requestAnimationFrame(publish);
    return () => cancelAnimationFrame(frameId);
  }, [audioActive]);

  // The landing page is the pitch for a visuals product and contained no
  // visuals: a full-viewport canvas sat behind the launch form with nothing
  // drawn on it, because the engine only mounted once a preset or an audio
  // source was in the route. Mount it for the bare landing view too, so an
  // arrival sees the thing they came for while reading the form.
  //
  // Audio is silent until they choose a source, so this leans on the first-run
  // preset's autonomous motion (see runtime/first-run-preset.ts) rather than on
  // audio reactivity.
  //
  // Gated on the device profile: `lowPower` covers limited memory or cores,
  // handhelds and smart TVs, and `reducedMotion` honors the OS-level
  // prefers-reduced-motion request — anyone who asked for less motion, or
  // whose device should not spend a GPU context on decoration, still gets the
  // static form.
  const [attractModeEnabled, setAttractModeEnabled] = useState(() => {
    if (routeState.previewMode) {
      return false;
    }
    const profile = getDevicePerformanceProfile();
    return !profile.lowPower && !profile.reducedMotion;
  });
  // Latches once the attract render has been judged, so a paused-then-blank
  // stage is not re-sampled every snapshot.
  const attractLivenessJudgedRef = useRef(false);

  const {
    activityCatalog,
    ensureCatalogStore,
    fallbackCatalog,
    fallbackCatalogError,
    fallbackCatalogReady,
    fullCatalogReady,
    hydrateFullCatalogNow,
    refreshCatalogActivity,
    retryCatalogLoad,
  } = useCatalogLoading();

  const { presetPreviews, requestPresetPreviews, refreshPresetPreviews } =
    usePresetPreviews({
      stageRef,
      engine: engineAccessor.preview,
      engineSnapshot,
      fallbackCatalogReady,
      isDisposed: () => sessionDisposedRef.current,
    });
  const {
    handleYoutubeUrlKeyDown,
    loadRecentYouTubeVideo,
    loadYouTubePreview,
    clearRecentYouTubeVideos,
    recentYouTubeVideos,
    youtubeCanLoad,
    youtubeFeedback,
    youtubeInputInvalid,
    youtubeLoading,
    youtubePreviewRef,
    youtubeReady,
    youtubeTransport,
    youtubeTransportControls,
    youtubeUrl,
    setYoutubeUrl,
  } = useWorkspaceYouTubePreview({
    setStatusMessage,
    initialVideoId: routeState.youtubeVideoId ?? null,
    initialStartSeconds: routeState.youtubeStartSeconds ?? null,
    onVideoLoaded: ({ id, startSeconds }) => {
      // Keep the address bar shareable: whatever is playing is what a copied
      // link will reopen.
      setRouteState((previous) =>
        previous.youtubeVideoId === id &&
        (previous.youtubeStartSeconds ?? 0) === startSeconds
          ? previous
          : {
              ...previous,
              youtubeVideoId: id,
              youtubeStartSeconds: startSeconds > 0 ? startSeconds : null,
            },
      );
    },
  });
  const { toast, dismissToast } = useWorkspaceToast({
    engineSnapshot,
    routeState,
    statusMessage,
  });

  const ensureEngineAdapter = useEffectEvent(() =>
    createEngineAdapterFactory({
      engineRef,
      setEngineAccessor: engineAccessor.set,
      engineAdapterPromiseRef,
      engineUnsubscribeRef,
      engineSnapshotRef,
      sessionDisposedRef,
      setEngineSnapshot,
    })(),
  );

  const ensureEngineMounted = useEffectEvent((launchIntent?: LaunchIntent) =>
    mountEngineAdapter({
      stageRef,
      ensureEngineMountPromiseRef,
      ensureEngineAdapter,
      intent: launchIntent ?? buildLaunchIntent(routeState),
    }),
  );

  useStageCanvasSync(stageRef);
  // The catalog's offline flash measurement for whatever is on screen, so
  // the governor can start clamped on a preset already known to strobe
  // rather than discovering it a flash at a time.
  const activeSensoryProfile = useMemo(
    () =>
      routeState.presetId
        ? fallbackCatalog.find((entry) => entry.id === routeState.presetId)
            ?.sensoryProfile
        : undefined,
    [fallbackCatalog, routeState.presetId],
  );
  useFlashSafety(stageRef, activeSensoryProfile);
  useStageBrightness(stageRef);
  useStageSensoryBrightness(stageRef);

  const setGestureField = useCallback((key: string, value: number) => {
    engineRef.current?.updateFieldLive(key, value);
  }, []);
  const getGestureFieldBase = useCallback(
    (key: string) => engineRef.current?.getBaseFieldLive(key),
    [],
  );
  const commitGesture = useCallback((delta: { zoom: number; rot: number }) => {
    const engine = engineRef.current;
    const source = engineSnapshotRef.current?.currentSource;
    if (!engine || !source) return;
    const lines: string[] = [];
    if (Math.abs(delta.zoom) > 1e-4) {
      lines.push(`zoom = zoom + ${delta.zoom.toFixed(4)};`);
    }
    if (Math.abs(delta.rot) > 1e-4) {
      lines.push(`rot = rot + ${delta.rot.toFixed(4)};`);
    }
    if (lines.length === 0) return;
    const next = applyRecipe(source, { code: { perFrame: lines } }).source;
    engine.updateEditorSource(next);
    // The equation now carries the gesture; drop the live preview so the
    // two do not apply twice.
    engine.updateFieldLive('zoom', engine.getBaseFieldLive('zoom') ?? 1);
    engine.updateFieldLive('rot', engine.getBaseFieldLive('rot') ?? 0);
  }, []);
  useCanvasGestures({
    enabled: true,
    stageRef,
    setField: setGestureField,
    getFieldBase: getGestureFieldBase,
    onCommit: commitGesture,
  });

  useEffect(() => {
    if (routeState.panel === 'browse') {
      void hydrateFullCatalogNow();
      return;
    }

    if (routeState.presetId) {
      if (fallbackCatalogReady) {
        const isPresetInFallback = fallbackCatalog.some(
          (entry) => entry.id === routeState.presetId,
        );
        if (
          !isPresetInFallback &&
          routeState.presetId !== FIRST_RUN_PRESET_ID
        ) {
          void hydrateFullCatalogNow();
        }
      } else {
        void hydrateFullCatalogNow();
      }
    }
  }, [
    routeState.panel,
    routeState.presetId,
    fallbackCatalogReady,
    fallbackCatalog,
    hydrateFullCatalogNow,
  ]);

  useEffect(() => {
    sessionDisposedRef.current = false;

    return () => {
      sessionDisposedRef.current = true;
      // React gives no signal distinguishing "unmounted for good" from
      // StrictMode's dev-only unmount-then-remount, which runs this cleanup and
      // the next mount body back to back in the same commit. Deferring by a
      // tick is what tells them apart: a same-tick remount flips
      // `sessionDisposedRef` back to `false` before the timer fires, so this
      // no-ops and the refs survive. The remount's ensureEngineMounted() then
      // joins the in-flight adapter promise still parked in
      // `engineAdapterPromiseRef` instead of building a second adapter — which
      // is what used to double every preset's compile/render work.
      //
      // The timer decides *whether to tear down*, not whether teardown is safe.
      // Safety comes from createLazyFactory comparing promise identity, so an
      // adapter that resolves after this ran disposes itself rather than
      // installing over a live session (see use-lazy-factory.ts).
      setTimeout(() => {
        if (!sessionDisposedRef.current) {
          return;
        }
        engineUnsubscribeRef.current?.();
        engineUnsubscribeRef.current = null;
        engineRef.current?.dispose();
        engineRef.current = null;
        engineAccessor.set(null);
        engineAdapterPromiseRef.current = null;
        ensureEngineMountPromiseRef.current = null;
      }, 0);
    };
  }, [engineAccessor]);

  useEffect(() => {
    if (!engineRef.current?.isMounted()) {
      initialLaunchIntentRef.current = buildLaunchIntent(routeState);
    }
  }, [routeState]);

  useEffect(() => {
    if (engineSnapshot?.runtimeReady) {
      return;
    }
    const bootstrap = decideEngineBootstrap(
      {
        presetId: routeState.presetId,
        audioSource: routeState.audioSource,
        previewMode: routeState.previewMode,
        visualDriver: routeState.visualDriver,
        sceneConfig: routeState.sceneConfig,
      },
      attractModeEnabled,
    );
    if (bootstrap === 'none') {
      return;
    }

    const mountEngine = () => {
      void ensureEngineMounted().catch((error) => {
        setStatusMessage(
          error instanceof Error
            ? error.message
            : 'Could not start the visuals.',
        );
      });
    };

    // Attract-mode boots are decorative: nothing the visitor asked for depends
    // on them. Paying for the renderer boot up front (WebGPU probe + device
    // request, shader compile, first-run preset compile, first frames) used to
    // sit on the initial-load critical path as a ~2.5s main-thread block on
    // mid-range hardware. Let the static field paint and the page respond
    // first; boot on the visitor's first intent gesture or after a short grace
    // period, whichever comes first. A deep-linked preset or audio source is
    // real intent and still mounts immediately.
    if (bootstrap === 'on-intent') {
      return scheduleOnFirstIntent(mountEngine, {
        fallbackDelay: 3000,
      });
    }

    // A deep link does not wait for idle, but it does wait for the launch
    // page that names its preset to paint. Started in the same tick, the
    // engine's chunks (~300 kB gz on WebGL, more on WebGPU) shared the
    // connection with that page's chunk and delayed it. An embed hides the
    // launch page, and a visual-session link without a preset has none, so
    // neither has anything to wait for.
    if (bootstrap === 'immediate') {
      mountEngine();
      return;
    }
    return afterLoadPhasePainted('launch-rendered', mountEngine, {
      timeoutMs: LAUNCH_PAINT_WAIT_MS,
    });
  }, [
    engineSnapshot?.runtimeReady,
    routeState.presetId,
    routeState.audioSource,
    routeState.previewMode,
    routeState.visualDriver,
    routeState.sceneConfig,
    attractModeEnabled,
    setStatusMessage,
  ]);

  // Make attract mode prove itself.
  //
  // Attract mode exists so the landing page for a visuals product has visuals
  // on it. When the boot preset renders blank, none of that is delivered and
  // the page still pays for it: a GPU device held open, a render loop at full
  // refresh rate, and a battery cost, all to composite nothing. That is
  // strictly worse than never booting — the visitor sees the same black
  // rectangle either way, and the launch card's CSS signal trace (which the
  // low-power path already relies on) is the honest fallback.
  //
  // Only the decorative case is judged: a route preset or an audio source is
  // something the visitor asked for and is never paused, however it looks.
  //
  // Two samples, spaced, after a settle: one sample can land between the
  // runtime reporting ready and its first composited frame, and reading an
  // uncomposited canvas is exactly what `sampleStageLiveness` refuses to call
  // blank. An unreadable verdict leaves attract mode alone.
  useEffect(() => {
    if (
      !attractModeEnabled ||
      attractLivenessJudgedRef.current ||
      !engineSnapshot?.runtimeReady ||
      routeState.presetId ||
      routeState.audioSource
    ) {
      return;
    }

    const timers: number[] = [];
    let cancelled = false;
    // Awaited, not called inline: the read has to happen inside a frame
    // callback or a WebGPU canvas composites transparent and every verdict
    // comes back unreadable, which is what kept this guard from ever firing
    // on the default backend.
    const readStage = async () => {
      const canvas = stageRef.current?.querySelector('canvas');
      return canvas ? await sampleStageLiveness(canvas) : null;
    };

    timers.push(
      window.setTimeout(() => {
        void (async () => {
          if (cancelled) return;
          const first = await readStage();
          if (cancelled) return;
          if (!shouldRetireAttractRender([first])) {
            // Rendering, or unjudgeable. Only a settled "rendering" is worth
            // latching: an unreadable canvas may become readable later.
            attractLivenessJudgedRef.current = first?.visible === true;
            return;
          }

          timers.push(
            window.setTimeout(() => {
              void (async () => {
                if (cancelled) return;
                const second = await readStage();
                if (cancelled) return;
                if (!shouldRetireAttractRender([first, second])) {
                  attractLivenessJudgedRef.current = second?.visible === true;
                  return;
                }

                attractLivenessJudgedRef.current = true;
                log.log('attract render is blank; pausing the decorative loop');
                // Paused, not disposed: the engine stays warm so pressing
                // Play demo is still instant, and `resumePreview()` on audio
                // start brings it back if the visitor's own session renders
                // fine.
                engineRef.current?.pausePreview();
                setAttractModeEnabled(false);
              })();
            }, ATTRACT_LIVENESS_CONFIRM_MS),
          );
        })();
      }, ATTRACT_LIVENESS_SETTLE_MS),
    );

    return () => {
      cancelled = true;
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [
    attractModeEnabled,
    engineSnapshot?.runtimeReady,
    routeState.presetId,
    routeState.audioSource,
  ]);

  usePresetRouteSync({
    engineSnapshot,
    pendingPresetIdRef,
    routeState,
    setRouteState,
  });

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.isMounted()) {
      return;
    }

    if (routeState.panel === 'editor') {
      engine.openTool('editor');
      return;
    }

    engine.setOverlayOpen(false);
  }, [routeState.panel]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine?.isMounted()) {
      return;
    }

    engine.setCollectionTag(routeState.collectionTag ?? null);
  }, [routeState.collectionTag]);

  useEffect(() => {
    const routePresetId = routeState.presetId;
    const requestedPresetId = routePresetId
      ? (resolvePresetId(engineSnapshot?.catalogEntries ?? [], routePresetId) ??
        routePresetId)
      : null;

    // Every branch below is decided by `decidePresetRoutePush` so the rules
    // (especially the engine-moved guard that stops the route and the engine
    // fighting over the address bar) are unit-testable in isolation.
    const decision = decidePresetRoutePush({
      engineMounted: Boolean(engineRef.current?.isMounted()),
      requestedPresetId,
      activePresetId: engineSnapshot?.activePresetId,
      handledRouteRequestId: handledRouteRequestRef.current,
      pendingPresetId: pendingPresetIdRef.current,
      hasFailed: requestedPresetId
        ? failedPresetIdsRef.current.has(requestedPresetId)
        : false,
    });

    if (decision !== 'load') {
      if (decision === 'engine-not-mounted') {
        if (requestedPresetId) {
          log.log(`engine not mounted, deferring preset ${requestedPresetId}`);
        }
        // Nothing was handled while unmounted; let the request through again
        // once the engine mounts.
        handledRouteRequestRef.current = null;
      } else if (decision === 'no-request') {
        handledRouteRequestRef.current = null;
      } else if (decision === 'already-active') {
        pendingPresetIdRef.current = null;
        handledRouteRequestRef.current = requestedPresetId;
      } else if (decision === 'engine-moved') {
        // Deliberately NOT clearing pendingPresetIdRef: it is already null on
        // an engine-initiated move, and usePresetRouteSync needs it null to
        // publish the engine's new id to the URL.
        log.log(
          `engine moved to ${engineSnapshot?.activePresetId ?? 'none'} on its own; not re-pushing route preset ${requestedPresetId}`,
        );
      }
      return;
    }
    // `decision === 'load'` already implies this, but the compiler cannot see
    // through the helper; this keeps the rest of the effect non-null.
    if (!requestedPresetId || !engineRef.current) {
      return;
    }

    pendingPresetIdRef.current = requestedPresetId;
    handledRouteRequestRef.current = requestedPresetId;
    log.log(
      `requesting ${requestedPresetId} (active: ${engineSnapshot?.activePresetId ?? 'none'})`,
    );
    // A slow or unavailable preset used to leave a black canvas and a "Try
    // again" toast with nothing to try again with. Fall back to the known-good
    // first-run preset so the visitor still ends up watching something.
    const fallBackToFirstRunPreset = (message: string) => {
      failedPresetIdsRef.current.add(requestedPresetId);
      pendingPresetIdRef.current = null;

      const engine = engineRef.current;
      if (!engine || requestedPresetId === FIRST_RUN_PRESET_ID) {
        noteSubstitution(
          'preset-load-failed',
          `${requestedPresetId}: ${message}`,
        );
        setStatusMessage(message);
        return;
      }

      noteSubstitution('fallback-preset', `${requestedPresetId}: ${message}`);
      setStatusMessage(`${message} Showing another preset instead.`);
      void engine.loadPreset(FIRST_RUN_PRESET_ID).catch(() => {
        log.log(`fallback preset ${FIRST_RUN_PRESET_ID} also failed`);
      });
    };

    let timedOut = false;
    let fellBack = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      if (pendingPresetIdRef.current === requestedPresetId) {
        fellBack = true;
        fallBackToFirstRunPreset(`Preset "${requestedPresetId}" timed out.`);
      }
    }, 10_000);

    void engineRef.current.loadPreset(requestedPresetId).then(
      () => {
        clearTimeout(timeoutId);
        if (timedOut) {
          // The fallback fired while this load was still finishing — a race
          // the wall-clock timer cannot avoid. The visitor asked for this
          // preset and it did load (the compile is cached now), so reclaim
          // the stage from the substitute instead of stranding them on it.
          //
          // Unless the visitor has since navigated: the fallback cleared
          // pendingPresetIdRef, so a non-null value here means a NEWER
          // request is in flight — reclaiming now would hijack it with a
          // later engine revision. Their pick wins; only the failed-preset
          // mark is lifted so the original id stays retryable.
          if (fellBack) {
            failedPresetIdsRef.current.delete(requestedPresetId);
            if (pendingPresetIdRef.current !== null) {
              log.log(
                `skipping reclaim of ${requestedPresetId}: ${pendingPresetIdRef.current} was requested meanwhile`,
              );
              return;
            }
            setStatusMessage(null);
            log.log(`reclaiming ${requestedPresetId} after timeout fallback`);
            void engineRef.current?.loadPreset(requestedPresetId).catch(() => {
              failedPresetIdsRef.current.add(requestedPresetId);
            });
          }
          return;
        }
        log.log(`loaded ${requestedPresetId}`);
        if (pendingPresetIdRef.current === requestedPresetId) {
          pendingPresetIdRef.current = null;
        }
      },
      () => {
        clearTimeout(timeoutId);
        if (timedOut) return;
        if (pendingPresetIdRef.current === requestedPresetId) {
          fallBackToFirstRunPreset(
            `"${requestedPresetId}" could not be loaded.`,
          );
        }
      },
    );

    return () => clearTimeout(timeoutId);
  }, [
    engineSnapshot?.activePresetId,
    engineSnapshot?.catalogEntries,
    routeState.presetId,
    setStatusMessage,
  ]);

  useAudioSourceSync({
    engineRef,
    engineSnapshot,
    routeState,
    setRouteState,
    setStatusMessage,
  });

  useDocumentDatasetSync({
    audioActive: engineSnapshot?.audioActive,
    agentMode: routeState.agentMode,
  });

  return {
    // Pure engine forwards (see engine-forwarding.ts): one stable object,
    // spread so each action is still reachable by name.
    ...forwardedEngineActions,
    forwardedEngineActions,
    attractPreviewLive: attractModeEnabled,
    deferredSearch,
    dismissToast,
    engineSnapshot,
    fallbackCatalog,
    fallbackCatalogError,
    fallbackCatalogReady,
    fullCatalogReady,
    retryCatalogLoad,
    handleYoutubeUrlKeyDown,
    activityCatalog,
    importPresetFiles: async (files: FileList | File[] | null) => {
      if (!files?.length) {
        return;
      }
      const adapter = await ensureEngineMounted();
      await adapter.importPreset(files);
      // An imported preset is a file the user brought from somewhere else,
      // and this app has no account to re-sync it from.
      void ensurePersistentStorage();
    },
    loadYouTubePreview,
    loadRecentYouTubeVideo,
    motionPreference,
    pendingPresetIdRef,
    qualityPreset,
    recentYouTubeVideos,
    refreshCatalogActivity,
    renderPreferences,
    searchQuery,
    presetPreviews,
    setQualityPreset: (presetId: string) => {
      if (engineRef.current?.isMounted()) {
        engineRef.current.setQualityPreset(presetId);
        return;
      }
      setQualityPresetById(presetId, {
        presets: DEFAULT_QUALITY_PRESETS,
        storageKey: QUALITY_STORAGE_KEY,
      });
    },
    updateInspectorField: (key: string, value: number) => {
      engineRef.current?.updateInspectorField?.(key, value);
    },
    setSearchQuery,
    setShowExtendedSources,
    setStatusMessage,
    setYoutubeUrl,
    showExtendedSources,
    stageRef,
    refreshPresetPreviews,
    startAudioSource: async (request: {
      cropTarget?: HTMLElement | null;
      launchState?: SessionRouteState;
      source: 'demo' | 'microphone' | 'tab' | 'youtube' | 'file';
      stream?: MediaStream;
    }) => {
      const launchIntent = buildLaunchIntent(request.launchState ?? routeState);
      initialLaunchIntentRef.current = launchIntent;
      const adapter = await ensureEngineMounted(launchIntent);

      if (request.source === 'demo' || request.source === 'microphone') {
        await adapter.setAudioSource({
          source: request.source,
          ...(request.stream ? { stream: request.stream } : {}),
        });
        return;
      }

      if (!request.stream) {
        throw new Error('A captured media stream is required for tab audio.');
      }

      await adapter.setAudioSource({
        source: request.source,
        stream: request.stream,
        cropTarget: request.cropTarget,
      });
    },
    statusMessage,
    toast,
    toggleFavoritePreset: async (presetId: string, favorite: boolean) => {
      const store = await ensureCatalogStore();
      await store.setFavorite(presetId, favorite);
      // Saving something is the moment that earns a persistence grant: there
      // is now something here worth not losing, and asking before that would
      // be a permission prompt (Firefox shows one) about nothing. It is also
      // what makes the shell's offline-mode promise about saved presets true
      // — until now only presets that happened to have been played were
      // actually cached.
      if (favorite) {
        void ensurePersistentStorage();
        warmFavoriteForOffline(presetId, (id) => store.getPresetSource(id));
      }
      await refreshCatalogActivity();
    },
    toggleExtendedSources: () => setShowExtendedSources((current) => !current),
    requestPresetPreviews,
    youtubeCanLoad,
    youtubeFeedback,
    youtubeInputInvalid,
    youtubeLoading,
    youtubePreviewRef,
    youtubeReady,
    youtubeTransport,
    youtubeTransportControls,
    youtubeUrl,
    clearRecentYouTubeVideos,
    /**
     * Hold or release the whole stage. The engine holds the picture; the two
     * sources whose sound this page itself produces — a file's <audio>
     * element and the embedded YouTube player — pause with it, since a frozen
     * frame over a track that plays on reads as the visuals having died.
     * Mic and tab audio belong to something else and keep playing; holding
     * the frame is all "pause" can mean for them.
     */
    setPlaybackPaused: (paused: boolean): boolean => {
      const applied = engineRef.current?.setPlaybackPaused(paused) ?? false;
      const source = engineRef.current?.getSnapshot().audioSource ?? null;
      if (source === 'file') {
        setActiveFileAudioPaused(applied);
      } else if (source === 'youtube') {
        if (applied) {
          youtubeTransportControls.pause();
        } else {
          youtubeTransportControls.play();
        }
      }
      return applied;
    },
    stopAudio: async () => {
      await engineRef.current?.stopAudio().catch((error) => {
        console.debug('Audio stop failed.', error);
      });
    },
  };
}
