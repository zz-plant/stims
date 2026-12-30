/**
 * Owns a running visualizer session: the frame loop, preset lifecycle, and failover.
 *
 * `createMilkdropExperience` is the engine's entry point. Everything with a
 * lifetime longer than one frame is coordinated from here or from `runtime/*`:
 * loading and swapping presets, driving the renderer adapter each frame,
 * reacting to quality changes, and falling back to another backend when the
 * active one fails.
 *
 * Read this as an orchestrator, not an implementation — the individual concerns
 * live in `runtime/` (`lifecycle`, `experience-frame-loop`, `transition-
 * controller`, `backend-fallback`) and this module wires them together and owns
 * the shared state between them.
 *
 * The invariant worth protecting: a preset that fails to compile, a backend
 * that drops its context, or a device that loses WebGPU must all degrade to
 * something still on screen. Failing loudly here means a black canvas, which
 * users read as the app being broken.
 */

import type { AudioCut } from 'milkdrop-toolchain/src/audio-cuts.ts';
import { setShaderBranchDesugarEnabled } from 'milkdrop-toolchain/src/compiler/shader-branch-desugar.ts';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { prewarmMilkdropPrograms } from 'milkdrop-toolchain/src/expression-jit.ts';
import { resolveShaderExecutionMode } from 'milkdrop-toolchain/src/shader-execution-mode.ts';
import {
  getActiveAccessibilityPreference,
  isFreezeFrameActive,
} from '../core/accessibility-preferences.ts';
import { isAgentMode, setDebugSnapshot } from '../core/agent-api.ts';
import {
  isLivePerformanceModeActive,
  subscribeLivePerformanceMode,
} from '../core/live-performance-mode.ts';
import { createLogger } from '../core/logger.ts';
import { getManualTempo } from '../core/manual-tempo.ts';
import type { PostprocessingPipeline } from '../core/postprocessing.ts';
import { shouldSkipPresetForDeviceTier } from '../core/preset-cost-signal.ts';
import { isAutoAdvanceHeld, setPresetLocked } from '../core/preset-lock.ts';
import {
  hiddenByFlashPreference,
  isSafeForStream,
} from '../core/sensory-profile.ts';
import type {
  AdaptiveQualityController,
  AdaptiveQualityState,
} from '../core/services/adaptive-quality-controller.ts';
import {
  readRendererTextures,
  setFieldReportTexturesProbe,
} from '../core/services/field-reports.ts';
import { getGuidedBreathing } from '../core/services/guided-breathing.ts';
import {
  notePresetBackend,
  noteSubstitution,
} from '../core/services/preset-telemetry.ts';
import { subscribeToRendererLifecycle } from '../core/services/render-service.ts';
import { getEffectiveMotionScale } from '../core/services/sensory-translation.ts';
import {
  type QualityPreset,
  setQualityPresetById,
} from '../core/settings-panel.ts';
import { reloadForRendererFallback } from '../core/state/renderer-fallback-reload.ts';
import { isStreamModeRequested } from '../core/stream-mode.ts';
import type { QualityPresetManager } from '../core/toy-quality';
import { createRendererQualityManager } from '../core/toy-quality.ts';
import type { ToyRuntimeInstance } from '../core/toy-runtime';
import { createToyRuntimeStarter } from '../core/toy-runtime-starter.ts';
import { scheduleIdleTask } from '../utils/browser/idle-task.ts';
import { createMilkdropCatalogStore } from './catalog-store';
import {
  createDraftPersistence,
  createDraftSaveStatus,
  createOriginalSourceResolver,
  dropRedundantDraft,
} from './draft-persistence.ts';
import { createMilkdropEditorSession } from './editor-session';
import { loadPresetPictures } from './preset-pictures.ts';
import type { MilkdropPresetRenderPreview } from './preset-preview.ts';
import { encodePresetPreviewImage } from './preset-preview.ts';
import type { MilkdropRendererAdapter } from './renderer-types';
import {
  createMilkdropBackendFailover,
  describeWebglFallback,
} from './runtime/backend-fallback';
import {
  createMilkdropBeatClock,
  type MilkdropBeatClockSnapshot,
} from './runtime/beat-clock.ts';
import { createMilkdropCapturedVideoOverlay } from './runtime/captured-video-overlay.ts';
import { createMilkdropCapturedVideoReactivityTracker } from './runtime/captured-video-reactivity.ts';
import { createMilkdropCatalogCoordinator } from './runtime/catalog-coordinator';
import { registerAgentMilkdropRuntimeDebugHandle } from './runtime/debug-snapshot';
import { DEFAULT_MILKDROP_PRESET_SOURCE } from './runtime/default-preset';
import { createMilkdropEditorActions } from './runtime/editor-actions';
import { createMilkdropExperienceAttachmentController } from './runtime/experience-attachment.ts';
import { createMilkdropExperienceFrameLoop } from './runtime/experience-frame-loop.ts';
import {
  DEFAULT_BLEND_DURATION_SECONDS,
  FIRST_RUN_PRESET_AUTHOR,
  FIRST_RUN_PRESET_ID,
  FIRST_RUN_PRESET_TITLE,
} from './runtime/first-run-preset';
import {
  applyMilkdropInteractionResponse as applyMilkdropInteractionResponseImpl,
  buildMilkdropInputSignalOverrides as buildMilkdropInputSignalOverridesImpl,
  getMilkdropDetailScale as getMilkdropDetailScaleImpl,
} from './runtime/interaction-response';
import {
  AUTO_ADVANCE_TEMPO_CONFIDENCE,
  autoAdvanceDwellSeconds,
} from './runtime/lifecycle.ts';
import { createMilkdropRuntimeLifetime } from './runtime/lifetime';
import { createMilkdropRuntimePerformanceTracker } from './runtime/performance-tracker';
import { createMilkdropPresentationController } from './runtime/presentation-controller';
import { createMilkdropPresetFileActions } from './runtime/preset-file-actions';
import { createMilkdropPresetNavigationController } from './runtime/preset-navigation-controller';
import { resolvePresetPerformanceOverride } from './runtime/preset-performance-overrides';
import { createMilkdropPresetPreviewService } from './runtime/preset-preview-service.ts';
import {
  createMilkdropPresetPipelineWarmupGate,
  scheduleMilkdropPresetSwitchThroughWarmup,
} from './runtime/preset-switch-warmup';
import { createMilkdropRuntimePreferences } from './runtime/runtime-preferences';
import { createMilkdropRuntimeSignalHub } from './runtime/runtime-signal-hub';
import {
  isInBreathingCalmSet,
  isInSelectionScope,
} from './runtime/selection-scope.ts';
import { createBlendStateCloner, evaluateBlendGate } from './runtime/session';
import type { MilkdropPresetSelectionReason } from './runtime/startup.ts';
import {
  awaitStartupForEdit,
  shouldDeferStartupPresetFallback,
} from './runtime/startup.ts';
import { selectMilkdropStartupPreset } from './runtime/startup-selection';
import { createMilkdropTraceRecorder } from './runtime/trace-recorder';
import { createMilkdropTransitionController } from './runtime/transition-controller';
import { installRequestedPresetListener } from './runtime/ui-bridge';
import { createMilkdropSignalTracker } from './runtime-signals';
import type {
  ExperienceControllerDeps,
  MilkdropAppliedShaderExecution,
  MilkdropExperienceController,
  MilkdropExperienceSnapshot,
} from './runtime-types.ts';
import { layoutFromFrameState } from './stage-hit-test.ts';
import type {
  MilkdropCompiledPreset,
  MilkdropFrameState,
  MilkdropRuntimeSignals,
} from './types';
import { createMilkdropVM } from './vm';
import { getSharedVmInitHost, isWorkerInitEnabled } from './vm-init-host';
import { resolveMilkdropWebGpuOptimizationFlags } from './webgpu-optimization-flags';

const log = createLogger('MilkdropRuntime');

export const applyMilkdropInteractionResponse =
  applyMilkdropInteractionResponseImpl;
export const buildMilkdropInputSignalOverrides =
  buildMilkdropInputSignalOverridesImpl;
export const getMilkdropDetailScale = getMilkdropDetailScaleImpl;

/** An awaited edit that a newer edit or preset load replaced mid-compile. */
const EDIT_SUPERSEDED =
  'A newer edit or preset load replaced this one before it compiled, so it was not applied.';

/** Why a requested crossfade became a cut, in the performer's terms. */
/** Said once when a draft write fails, so the edit is not assumed safe. */
const DRAFT_SAVE_FAILED_STATUS =
  "Couldn't save your edit because this browser's storage is blocked or full. Export the .milk file to keep it.";

const BLEND_REFUSAL_STATUS = {
  workload:
    'Too much on screen to crossfade, so the preset switched instantly.',
  'frame-pressure':
    'Not enough frame headroom to crossfade, so the preset switched instantly.',
  thermal: 'This device is throttling, so the preset switched instantly.',
} as const;

export function createMilkdropExperience({
  quality,
  qualityControl,
  initialPresetId,
  previewMode = false,
  onStatus,
}: {
  quality: QualityPresetManager;
  qualityControl: {
    presets: QualityPreset[];
    storageKey: string;
  };
  initialPresetId?: string;
  previewMode?: boolean;
  /** Hears every runtime status as it is set. The snapshot's `status` holds
   * only the latest, so a status overwritten before anyone read it, or set
   * twice in a row, is otherwise lost. */
  onStatus?: (message: string) => void;
}) {
  // Before ANY preset compiles — the deep-link prefetch below and the default
  // preset both compile, and a preset compiled under the wrong setting would
  // carry the wrong backend classification for the rest of the session.
  const webgpuOptimizationFlags = resolveMilkdropWebGpuOptimizationFlags();
  setShaderBranchDesugarEnabled(webgpuOptimizationFlags.shaderBranchDesugar);

  const catalogStore = createMilkdropCatalogStore();
  // Deep-link boots used to fetch the requested preset's source only after
  // engine mount + catalog projection + the route effect round-tripped.
  // Kicking the fetch here overlaps it (and the parse+IR compile, via the
  // shared raw-string cache) with renderer boot and GPU init; the later real
  // load then hits warm caches. Fire-and-forget: a bad id resolves to null
  // and the normal load path still owns every user-visible outcome.
  if (initialPresetId && initialPresetId !== FIRST_RUN_PRESET_ID) {
    void catalogStore
      .getPresetSource(initialPresetId)
      .then((source) => {
        if (source) {
          compileMilkdropPresetSource(source.raw, source, {
            cacheCompile: true,
          });
        }
      })
      .catch(() => {});
  }
  const defaultPreset = compileMilkdropPresetSource(
    DEFAULT_MILKDROP_PRESET_SOURCE,
    {
      id: FIRST_RUN_PRESET_ID,
      title: FIRST_RUN_PRESET_TITLE,
      origin: 'bundled',
      author: FIRST_RUN_PRESET_AUTHOR,
    },
  );
  const preferences = createMilkdropRuntimePreferences();
  const vm = createMilkdropVM(defaultPreset, webgpuOptimizationFlags);
  const performanceTracker = createMilkdropRuntimePerformanceTracker();
  const signalTracker = createMilkdropSignalTracker();
  const capturedVideoReactivityTracker =
    createMilkdropCapturedVideoReactivityTracker();
  const session = createMilkdropEditorSession({
    initialPreset: defaultPreset.source,
    initialCompiled: defaultPreset,
  });

  let runtime: ToyRuntimeInstance | null = null;
  let adapter: MilkdropRendererAdapter | null = null;
  let activeCompiled: MilkdropCompiledPreset = defaultPreset;
  let activePresetId = defaultPreset.source.id;
  let pendingStartupPresetId = initialPresetId ?? null;
  let activeBackend: 'webgl' | 'webgpu' = 'webgl';
  let currentFrameState: MilkdropFrameState | null = null;
  const transitionController = createMilkdropTransitionController();
  let autoplay = preferences.getAutoplay();
  let blendDuration = preferences.getBlendDuration(
    DEFAULT_BLEND_DURATION_SECONDS,
  );
  vm.setPresetDuration(autoAdvanceDwellSeconds(blendDuration));
  let preferredTransitionMode = preferences.getTransitionMode();
  let transitionMode = preferredTransitionMode;
  let preferredQualityPresetId = quality.activeQuality.id;
  const agentModeEnabled = isAgentMode();
  // Live trace capture is an agent-mode diagnostic; keep the per-frame hook
  // out of normal sessions entirely.
  const traceRecorder = agentModeEnabled
    ? createMilkdropTraceRecorder({
        vm,
        getBackend: () => activeBackend,
        getWebGpuFlags: () => ({ ...webgpuOptimizationFlags }),
      })
    : null;
  let lastPresetSwitchAt = performance.now();
  let lastStatusMessage: string | null = null;
  // Seeded as the bundled boot preset: that is genuinely what is on screen
  // until startup selection resolves, and labelling it makes the "why is this
  // preset showing?" question answerable from runtime state alone.
  let presetSelectionReason: MilkdropPresetSelectionReason = 'boot-bundle';
  // The collection a route or `?collection=` link opened, which autoplay's
  // random pick keeps to (runtime/selection-scope.ts). Null is the catalog.
  let activeCollectionTag: string | null = null;
  let disposeRequestedPresetListener: (() => void) | null = null;
  let adaptiveQualityController: AdaptiveQualityController | null = null;
  // Toggling the mode mid-set has to bite immediately — the performer is
  // reacting to something they can already see on the projection.
  const unsubscribeLivePerformance = subscribeLivePerformanceMode((live) => {
    adaptiveQualityController?.setStepLocked(live);
  });
  let adaptiveQualityState: AdaptiveQualityState | null = null;
  let adaptiveQualityUnsubscribe: (() => void) | null = null;
  let _disposeSessionSubscription: (() => void) | null = null;
  let postprocessingPipeline: PostprocessingPipeline | null = null;
  const mergedSignals: Partial<MilkdropRuntimeSignals> = {};
  const lowQualityPostOverride = {
    shaderEnabled: false,
    videoEchoEnabled: false,
  };
  const lifetime = createMilkdropRuntimeLifetime();
  // Resolves once the async startup preset selection below (catalog sync +
  // selectMilkdropStartupPreset) has run to completion. A preset selected
  // before then wins over the startup pick (see `revisionBeforeStartup`), but
  // a caller reading the stage still needs to know when the boot preset has
  // settled. Exposed to agent callers via the debug handle.
  let resolveStartupSettled: () => void = () => {};
  const startupSettled = new Promise<void>((resolve) => {
    resolveStartupSettled = resolve;
  });
  const capturedVideoOverlay = createMilkdropCapturedVideoOverlay();
  const getQualityPresetById = (presetId: string) =>
    qualityControl.presets.find((preset) => preset.id === presetId) ?? null;

  const setEffectiveTransitionMode = (
    mode: 'blend' | 'cut',
    options: { rememberPreferred?: boolean } = {},
  ) => {
    const { rememberPreferred = true } = options;
    transitionMode = mode;
    if (rememberPreferred) {
      preferredTransitionMode = mode;
      preferences.setTransitionMode(mode);
    }
    emitChange();
  };

  const setAutoplayEnabled = (enabled: boolean) => {
    autoplay = enabled;
    preferences.setAutoplay(enabled);
    emitChange();
  };

  const setBlendDurationValue = (value: number) => {
    blendDuration = value;
    vm.setPresetDuration(autoAdvanceDwellSeconds(value));
    preferences.setBlendDuration(value);
    emitChange();
  };

  const applyQualityPreset = (
    preset: QualityPreset,
    options: { rememberPreferred?: boolean } = {},
  ) => {
    const { rememberPreferred = true } = options;
    quality.applyQualityPreset(preset);
    if (rememberPreferred) {
      preferredQualityPresetId = preset.id;
    }
  };

  const restorePreferredPerformanceState = () => {
    const preferredQualityPreset = getQualityPresetById(
      preferredQualityPresetId,
    );
    if (
      preferredQualityPreset &&
      quality.activeQuality.id !== preferredQualityPreset.id
    ) {
      applyQualityPreset(preferredQualityPreset, {
        rememberPreferred: false,
      });
    }
    setEffectiveTransitionMode(preferredTransitionMode, {
      rememberPreferred: false,
    });
  };

  const applyPresetPerformanceOverride = (presetId: string) => {
    const override = resolvePresetPerformanceOverride(presetId);
    if (!override) {
      restorePreferredPerformanceState();
      return null;
    }

    if (override.qualityPresetId) {
      const preset = getQualityPresetById(override.qualityPresetId);
      if (preset && quality.activeQuality.id !== preset.id) {
        applyQualityPreset(preset, { rememberPreferred: false });
      }
    }

    setEffectiveTransitionMode(
      override.disableBlendTransitions ? 'cut' : preferredTransitionMode,
      { rememberPreferred: false },
    );
    return override;
  };

  const disposePostprocessingPipeline = () => {
    postprocessingPipeline?.dispose();
    postprocessingPipeline = null;
  };

  registerAgentMilkdropRuntimeDebugHandle({
    isAgentMode: () => agentModeEnabled,
    getRuntime: () => runtime,
    getAdapter: () => adapter,
    getState: () => ({
      activePresetId,
      backend: activeBackend,
      status: lastStatusMessage,
      presetSelectionReason,
    }),
    getAdaptiveQuality: () => adaptiveQualityState,
    getPerformance: () => performanceTracker.getSnapshot(),
    // Closures over bindings assigned later in this function (`navigation`,
    // `setAutoplayEnabled`) — safe because agent callers can only invoke
    // these after createMilkdropExperience has finished running.
    selectPreset: (presetId) => navigation.selectPreset(presetId),
    setAutoplay: (enabled) => setAutoplayEnabled(enabled),
    startupSettled: () => startupSettled,
    getTransition: () => ({
      phase: transitionController.getPhase(),
      crossfade:
        transitionController.getPhase() === 'manual'
          ? transitionController.getManualPosition()
          : null,
      events: transitionController.getEvents(),
      live: liveBlendInfo ? { ...liveBlendInfo } : null,
    }),
    startTraceCapture: (options) => {
      if (!traceRecorder) {
        throw new Error('Trace capture requires agent mode (?agent=true).');
      }
      return traceRecorder.start(options);
    },
    stopTraceCapture: () => traceRecorder?.stop() ?? null,
    getTraceCaptureState: () =>
      traceRecorder?.getState() ?? {
        recording: false,
        presetId: null,
        frameCount: 0,
        autoStopped: false,
      },
  });

  const backendFailover = createMilkdropBackendFailover({
    preferences,
    reload: (presetId) => reloadForRendererFallback(presetId),
  });
  const presentationController = createMilkdropPresentationController({
    vm,
    getAdapter: () => adapter,
    getState: () => ({
      activePresetId,
      compiledPreset: activeCompiled,
      frameState: currentFrameState,
      backend: activeBackend,
      status: lastStatusMessage,
      adaptiveQuality: adaptiveQualityState,
    }),
    getPerformanceMetrics: () => performanceTracker.getSnapshot(),
    setCompiledState: (compiled) => {
      activeCompiled = compiled;
      activePresetId = compiled.source.id;
    },
    isAgentMode: () => agentModeEnabled,
    setDebugSnapshot,
  });

  const updateAgentDebugSnapshot = (force = false) =>
    presentationController.updateAgentDebugSnapshot(force);

  // Tempo/bar tracking lives at runtime scope, not inside the frame loop:
  // the snapshot below is built before the frame loop exists, and tempo is
  // read by the UI as well as by the quantized advance.
  const beatClock = createMilkdropBeatClock({ getManualTempo });
  /** The tempo the UI is shown: whole BPM, and only once it is trustworthy. */
  const publishedTempo = (beat: MilkdropBeatClockSnapshot): number | null =>
    beat.bpm !== null && beat.confidence >= AUTO_ADVANCE_TEMPO_CONFIDENCE
      ? Math.round(beat.bpm)
      : null;
  let lastPublishedTempoBpm: number | null = null;
  let lastPublishedAppliedShaderExecution: MilkdropAppliedShaderExecution | null =
    null;

  /** The editor's newest compiled edit has not reached storage yet (see
   * createDraftSaveStatus below). Declared here because snapshots can be
   * built before the session subscription that updates it is wired. */
  let draftUnsaved = false;

  const buildSnapshot = (): MilkdropExperienceSnapshot => {
    // One read per snapshot: `snapshot()` allocates.
    const beat = beatClock.snapshot(performance.now());
    lastPublishedTempoBpm = publishedTempo(beat);
    lastPublishedAppliedShaderExecution =
      adapter?.getAppliedShaderExecution?.() ?? null;
    return {
      activePresetId,
      backend: activeBackend,
      status: lastStatusMessage,
      adaptiveQuality: adaptiveQualityState,
      catalogEntries: catalogCoordinator.getCatalogEntries(),
      sessionState: session.getState(),
      audioEnergy: signalTracker.getLatestAudioEnergy(),
      // Three primitives rather than an object: the snapshot equality check is
      // per-field ===, and a fresh object every frame would defeat it.
      audioBass: signalTracker.getLatestAudioBands().bass,
      audioMid: signalTracker.getLatestAudioBands().mid,
      audioTreble: signalTracker.getLatestAudioBands().treble,
      tempoBpm: lastPublishedTempoBpm,
      shaderExecution: resolveShaderExecutionMode(
        activeCompiled,
        activeBackend,
      ),
      appliedShaderExecution: lastPublishedAppliedShaderExecution,
      draftUnsaved,
      autoplay,
      transitionMode,
      blendDuration,
      rendererReady: adapter !== null,
    };
  };

  const runtimeSignalHub = createMilkdropRuntimeSignalHub({
    getSnapshot: buildSnapshot,
    scheduleCatalogSync: () =>
      catalogCoordinator.scheduleCatalogSync({
        activePresetId,
        activeBackend,
      }),
  });
  const {
    emitChange,
    clearDeferredCatalogSync,
    scheduleDeferredCatalogSync,
    subscribe,
    dispose: disposeRuntimeSignalHub,
  } = runtimeSignalHub;
  let previewCaptureRevision = 0;
  let previewService: ReturnType<
    typeof createMilkdropPresetPreviewService
  > | null = null;

  const setOverlayStatus = (message: string) => {
    lastStatusMessage = message;
    onStatus?.(message);
    presentationController.setOverlayStatus();
    emitChange();
  };

  const setTransitionMode = (mode: 'blend' | 'cut') => {
    setEffectiveTransitionMode(mode, { rememberPreferred: true });
  };

  const workerInitHost = isWorkerInitEnabled() ? getSharedVmInitHost() : null;
  // One switch applies twice (navigation, then the session subscriber). The
  // worker path is async, so dedupe on the compiled preset to avoid two inits.
  let pendingWorkerCompiled: MilkdropCompiledPreset | null = null;

  const applyCompiledPreset = (compiled: MilkdropCompiledPreset) => {
    // One switch applies twice (navigation, then the session subscriber);
    // the first apply takes the armed live blend and the second is in place.
    // Only a real switch with its blend still running takes it: an armed
    // switch can be superseded before it applies, and the next apply may
    // be an editor re-apply of the same preset with nothing to blend.
    const live =
      pendingLiveBlend &&
      compiled.source.id !== activePresetId &&
      transitionController.getPhase() !== 'idle';
    pendingLiveBlend = false;
    if (live && !outgoingVm && adapter?.beginLiveBlend?.()) {
      outgoingVm = vm.handOffRunningPreset(compiled);
      liveBlendInfo = { presetId: activePresetId ?? '', frames: 0 };
      transitionController.annotate('live-blend-started', activePresetId ?? '');
      presentationController.applyCompiledPreset(compiled, {
        presetAlreadyStarted: true,
      });
      return;
    }
    if (workerInitHost) {
      // Phase 1b: run init in a worker. The frame loop skips while
      // `vm.isReady()` is false, so the stage holds its last frame until init
      // lands. A newer switch supersedes this one; only apply if still current.
      if (pendingWorkerCompiled === compiled) return;
      pendingWorkerCompiled = compiled;
      void vm.setPresetAsync(compiled, workerInitHost).then(() => {
        if (pendingWorkerCompiled === compiled) pendingWorkerCompiled = null;
        if (!lifetime.isActive()) return;
        if (session.getState().activeCompiled !== compiled) return;
        presentationController.applyCompiledPreset(compiled, {
          presetAlreadyStarted: true,
        });
      });
      return;
    }
    presentationController.applyCompiledPreset(compiled);
  };

  const catalogCoordinator = createMilkdropCatalogCoordinator({
    catalogStore,
    onCatalogChanged(_entries, _nextActivePresetId, _nextActiveBackend) {
      if (!lifetime.isActive()) {
        return;
      }
      emitChange();
    },
  });

  const shouldFallbackToWebgl = (
    compiled: MilkdropCompiledPreset,
    backend = activeBackend,
    optimizationFlags = webgpuOptimizationFlags,
  ) =>
    !shouldDeferStartupPresetFallback({
      pendingPresetId: pendingStartupPresetId,
      activePresetId: compiled.source.id,
    }) &&
    backendFailover.shouldFallback({
      compiled,
      activeBackend: backend,
      webgpuOptimizationFlags: optimizationFlags,
    });

  const triggerWebglFallback = ({
    presetId,
    reason,
    backend,
  }: {
    presetId: string;
    reason: string;
    /** The backend the caller is falling back FROM. Needed during attachment,
     * where the module-level activeBackend still holds its pre-mount default
     * and would make the failover guard silently drop the request. */
    backend?: 'webgl' | 'webgpu';
  }) => {
    noteSubstitution('backend-fallback', `${presetId}: ${reason}`);
    return backendFailover.trigger({
      presetId,
      reason,
      activeBackend: backend ?? activeBackend,
    });
  };

  const waitForPreviewFrameBudget = (durationMs: number) =>
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, durationMs);
    });

  const capturePresetPreview = async (
    presetId: string,
  ): Promise<Omit<MilkdropPresetRenderPreview, 'presetId' | 'status'>> => {
    if (typeof document === 'undefined') {
      throw new Error('Runtime preview capture requires a browser document.');
    }

    // Try static preview first — instant if available
    let useStatic = false;
    try {
      const staticUrl = `/milkdrop-presets/previews/${presetId}.png`;
      const response = await fetch(staticUrl, { method: 'HEAD' });
      useStatic = response.ok;
    } catch {
      // Static preview not available, fall through
    }
    if (useStatic) {
      return {
        imageUrl: `/milkdrop-presets/previews/${presetId}.png`,
        actualBackend: null,
        updatedAt: Date.now(),
        error: null,
        source: 'runtime-snapshot',
      };
    }

    previewCaptureRevision += 1;
    const revision = previewCaptureRevision;
    const previewHost = document.createElement('div');
    previewHost.className = 'milkdrop-overlay__preview-capture-host';
    previewHost.setAttribute('aria-hidden', 'true');
    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = 360;
    previewCanvas.height = 203;
    previewCanvas.className = 'milkdrop-overlay__preview-capture-canvas';
    previewHost.appendChild(previewCanvas);
    document.body.appendChild(previewHost);

    let previewRuntime: ToyRuntimeInstance | null = null;
    let previewDisposed = false;
    const previewQuality = createRendererQualityManager({
      presets: qualityControl.presets,
      defaultPresetId: quality.activeQuality.id,
      storageKey: qualityControl.storageKey,
      getRuntime: () => previewRuntime,
    });
    const previewExperience = createMilkdropExperience({
      quality: previewQuality,
      qualityControl,
      initialPresetId: presetId,
      previewMode: true,
    });
    const startPreviewRuntime = createToyRuntimeStarter({
      toyOptions: {
        cameraOptions: { position: { x: 0, y: 0, z: 5 } },
        rendererOptions: { antialias: false },
      },
      audio: {
        fftSize: 512,
      },
      plugins: [
        {
          name: 'milkdrop-preview-capture',
          setup: (runtimeInstance) => {
            previewRuntime = runtimeInstance;
            previewExperience.attachRuntime(runtimeInstance);
          },
          update: (frame) => {
            previewExperience.update(frame);
          },
          dispose: () => {
            previewExperience.dispose();
          },
        },
      ],
    });

    const disposePreview = () => {
      if (previewDisposed) {
        return;
      }
      previewDisposed = true;
      previewRuntime?.dispose();
      previewRuntime = null;
      previewHost.remove();
    };

    try {
      previewRuntime = startPreviewRuntime({ container: previewHost });
      await previewExperience.selectPreset(presetId, {
        recordHistory: false,
      });
      await waitForPreviewFrameBudget(750);

      if (revision !== previewCaptureRevision) {
        throw new Error('Preview capture was superseded by a newer request.');
      }

      const backend = previewExperience.getStateSnapshot().backend;
      const canvas =
        previewHost.querySelector('canvas') ??
        previewRuntime?.toy.canvas ??
        null;
      if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error('Preview canvas was not available.');
      }

      return {
        imageUrl: encodePresetPreviewImage(canvas),
        actualBackend: backend,
        updatedAt: Date.now(),
        error: null,
        source: 'runtime-snapshot',
      };
    } finally {
      disposePreview();
    }
  };

  /** Set by `startManualCrossfade()` and consumed by the next switch. */
  let pendingManualCrossfade = false;

  /**
   * A live crossfade keeps the outgoing preset running — its own VM here,
   * its own feedback deck in the adapter — instead of dissolving a frozen
   * snapshot of it. beginPresetTransition arms it when the gate allows;
   * applyCompiledPreset starts it, because only there do both presets exist;
   * the frame loop steps the outgoing VM and ends it when the transition
   * settles.
   */
  let pendingLiveBlend = false;
  let outgoingVm: ReturnType<typeof createMilkdropVM> | null = null;
  /** The outgoing preset of the running live crossfade and how many frames
   * it has stepped since — the debug handle's proof that it is live. */
  let liveBlendInfo: { presetId: string; frames: number } | null = null;
  const outgoingDeckVm = {
    step: (signals: MilkdropRuntimeSignals) => {
      if (!outgoingVm) {
        throw new Error('No outgoing preset is running.');
      }
      if (liveBlendInfo) liveBlendInfo.frames += 1;
      return outgoingVm.step(signals);
    },
    setDetailScale: (scale: number) => outgoingVm?.setDetailScale(scale),
  };

  /** Lets the outgoing preset go: its VM, the debug record, any armed
   * blend. The adapter's half — the outgoing deck — is endLiveBlend's. */
  const releaseOutgoingPreset = (reason: string) => {
    if (outgoingVm) {
      transitionController.annotate('live-blend-ended', reason);
    }
    outgoingVm?.dispose();
    outgoingVm = null;
    liveBlendInfo = null;
    pendingLiveBlend = false;
  };

  const endLiveBlend = (reason = 'settled') => {
    releaseOutgoingPreset(reason);
    adapter?.endLiveBlend?.();
  };

  /**
   * Starts the crossfade into a preset that is about to be applied.
   *
   * Preset switches arrive on two paths — the navigation controller and the
   * editor-session subscriber below — and both need the same blend-vs-cut
   * decision over the same frame state. Each used to derive it separately,
   * down to a second copy of the workload threshold in the controller.
   */
  /**
   * The frame state the last transition decision was made against, and the
   * decision itself.
   *
   * A single preset switch reaches this function TWICE — once from the
   * navigation controller, once from the editor-session subscriber, about
   * 2ms apart. Each call re-evaluated the gate independently against live
   * frame timings that move in between, so the two regularly disagreed and
   * the second silently overwrote the first: the same switch would cut or
   * blend depending on which won. Coalescing on frame-state identity makes
   * one switch produce one decision, because `currentFrameState` is
   * replaced per rendered frame and both calls land inside the same one.
   */
  let lastTransitionFrameState: MilkdropFrameState | null | undefined;
  let lastTransitionDecision: {
    mode: 'blend' | 'cut';
    durationSeconds: number;
  } | null = null;

  /**
   * What a preset switch waits for: the pictures the incoming preset samples
   * and, on WebGPU, its GPU pipelines. Those compile before the fade begins,
   * so the first blended frames submit cache hits instead of the 258–433ms
   * single frames a 120Hz hardware tab measured at blend start. Bounded and
   * fallback-safe by construction — see runtime/preset-switch-warmup.ts.
   */
  const cloneBlendStateForTransition = createBlendStateCloner();

  const warmIncomingPresetPipelines = createMilkdropPresetPipelineWarmupGate({
    getAdapter: () => adapter,
    getBackend: () => activeBackend,
    isAgentMode: () => agentModeEnabled,
    isPreviewMode: () => previewMode,
    wantsBlendTransition: () =>
      pendingManualCrossfade ||
      (transitionMode === 'blend' && blendDuration > 0),
    loadPictures: (compiled) => loadPresetPictures(compiled, activeBackend),
  });

  const beginPresetTransition = () => {
    // A hand-driven crossfade is a gesture, not a persisted mode: it applies
    // to the one switch that armed it and then clears. Making it a third
    // `transitionMode` would let it be saved to preferences, and a user who
    // ended a session mid-fader would come back to a visualizer that never
    // completes a preset change on its own.
    const manual = pendingManualCrossfade;
    pendingManualCrossfade = false;

    if (
      !manual &&
      lastTransitionDecision !== null &&
      lastTransitionFrameState === currentFrameState
    ) {
      return lastTransitionDecision;
    }

    // A switch made during a live crossfade collapses it to one deck first.
    // The snapshot is taken while both decks are still on screen, so this
    // switch dissolves out of the half-finished blend; it blends from that
    // snapshot rather than live, since there is no third deck to run.
    const collapsingLiveBlend = adapter?.isLiveBlendActive?.() ?? false;
    if (collapsingLiveBlend) {
      // At the blend's own cover, not whatever the last frame drew: a gated
      // frame draws none, and a snapshot taken at 0 would drop the
      // outgoing half of the screen.
      adapter?.setTransitionBlend?.(transitionController.getCoverAlpha());
      adapter?.saveFeedbackFrame?.();
      endLiveBlend('superseded');
    }
    pendingLiveBlend = false;

    const quality = adaptiveQualityController?.getState() ?? null;
    const gate = evaluateBlendGate(
      currentFrameState,
      quality && {
        rollingAverageFrameMs: quality.rollingAverageFrameMs,
        frameBudgetMs: quality.frameBudgetMs,
        thermalState: quality.thermalState,
      },
    );
    const wantsBlend =
      (manual || transitionMode === 'blend') && (manual || blendDuration > 0);
    const canBlend = wantsBlend && gate.canBlend;
    // A switch during a hand-driven fade is ignored by the transition
    // controller; skip the clone so it does not consume a buffer slot the
    // active manual fade is still using.
    const ignoredByManualFade =
      !manual && transitionController.getPhase() === 'manual';
    const nextBlendState =
      canBlend && !ignoredByManualFade
        ? cloneBlendStateForTransition(currentFrameState)
        : null;
    if (manual && nextBlendState) {
      transitionController.beginManual(nextBlendState);
    } else {
      if (wantsBlend && gate.refusal) {
        // A fade that silently became a cut leaves the performer holding a
        // fader that never appeared — and, in blend mode, wondering why the
        // duration dial does nothing. Say which gate refused: the three have
        // different remedies (simpler preset / close something / let it cool).
        setOverlayStatus(BLEND_REFUSAL_STATUS[gate.refusal]);
      }
      transitionController.begin(
        nextBlendState,
        blendDuration,
        wantsBlend ? (gate.refusal ?? undefined) : 'transition mode: cut',
      );
    }
    if (nextBlendState) {
      // Still taken for a live blend: it covers the frames until the
      // incoming preset is applied and the decks split, and it is what the
      // blend falls back to if they cannot.
      adapter?.saveFeedbackFrame?.();
      pendingLiveBlend = gate.canLiveBlend && !collapsingLiveBlend;
    }
    lastPresetSwitchAt = performance.now();
    // Warm-up hint: the incoming preset's first frames carry compile and
    // feedback warm-up cost that resolves on its own. The controller clears
    // stale pressure evidence and, on constrained devices, pre-pays the
    // warm-up with one quality step instead of dropped frames.
    adaptiveQualityController?.notePresetApplied();
    const decision = {
      mode: canBlend ? ('blend' as const) : ('cut' as const),
      durationSeconds: blendDuration,
    };
    lastTransitionFrameState = currentFrameState;
    lastTransitionDecision = decision;
    return decision;
  };

  const navigation = createMilkdropPresetNavigationController({
    catalogStore,
    catalogCoordinator,
    session,
    getActivePresetId: () => activePresetId,
    getActiveBackend: () => activeBackend,
    applyCompiledPreset: (compiled) => {
      // The editor shows the preset before the stage does, for up to the
      // warm-up's deadline, so it can hold an edit by now. Applying the
      // compile the load started with put the unedited picture back.
      const latest = session.getState().activeCompiled;
      applyCompiledPreset(
        latest?.source.id === compiled.source.id ? latest : compiled,
      );
    },
    applyPresetPerformanceOverride,
    beginPresetTransition,
    waitForPresetWarmup: warmIncomingPresetPipelines,
    setOverlayStatus,
    shouldFallbackToWebgl,
    triggerWebglFallback,
    rememberLastPreset: (id) => {
      if (!previewMode) {
        preferences.rememberLastPreset(id);
      }
    },
    noteSelectionReason: (reason) => {
      presetSelectionReason = reason;
    },
    excludeFromRandom: (entry) =>
      (getActiveAccessibilityPreference().reduceFlashing &&
        hiddenByFlashPreference(entry.sensoryProfile)) ||
      // Low-tier devices also skip presets timed as too heavy for them even
      // at the lowest quality (core/preset-cost-signal.ts).
      shouldSkipPresetForDeviceTier(entry.id) ||
      // A stream overlay (`?stream=1`) shows measured-safe presets only.
      (isStreamModeRequested() && !isSafeForStream(entry.sensoryProfile)),
    scopeRandom: (entry) =>
      isInSelectionScope(entry, {
        collectionTag: activeCollectionTag,
        breathing: getGuidedBreathing() !== null,
      }),
    refuseSelection: (entry) =>
      isStreamModeRequested() && !isSafeForStream(entry?.sensoryProfile),
  });

  const presetFileActions = createMilkdropPresetFileActions({
    catalogStore,
    getActiveCatalogEntry: () =>
      catalogCoordinator.getActiveCatalogEntry(activePresetId),
    getActiveCompiled: () =>
      session.getState().activeCompiled ?? activeCompiled,
    scheduleCatalogSync: () =>
      catalogCoordinator.scheduleCatalogSync({
        activePresetId,
        activeBackend,
      }),
    selectPreset: navigation.selectPreset,
    setStatus: setOverlayStatus,
  });

  if (!previewMode) {
    previewService = createMilkdropPresetPreviewService({
      capturePreview: capturePresetPreview,
      onPreviewChanged: () => {},
      onPreviewEvicted: () => {},
    });
  }

  const fallbackNotice = !previewMode
    ? preferences.consumeFallbackNotice()
    : null;
  if (fallbackNotice) {
    console.info('[Stims] Renderer fallback:', fallbackNotice);
  }

  const { applyFieldValues } = createMilkdropEditorActions({ session });
  const attachmentController = createMilkdropExperienceAttachmentController({
    lifetime,
    getRuntime: () => runtime,
    setRuntime: (nextRuntime) => {
      runtime = nextRuntime;
      setFieldReportTexturesProbe(() =>
        readRendererTextures(runtime?.toy.renderer),
      );
    },
    getAdapter: () => adapter,
    setAdapter: (nextAdapter) => {
      // The outgoing deck lives in the adapter being replaced, and goes
      // with it.
      if (nextAdapter !== adapter) {
        releaseOutgoingPreset('renderer replaced');
      }
      adapter = nextAdapter;
    },
    activeCompiled: () => activeCompiled,
    setActiveBackend: (backend) => {
      activeBackend = backend;
      notePresetBackend(backend);
    },
    setDocumentActiveBackend: (backend) => {
      if (typeof document !== 'undefined') {
        document.body.dataset.activeBackend = backend;
      }
    },
    vm,
    disposePostprocessingPipeline,
    capturedVideoOverlay,
    setAdaptiveQualityController: (controller) => {
      adaptiveQualityController = controller;
      // A controller can be replaced on a backend switch, so re-apply the
      // performer's hold rather than assuming the fresh one inherits it.
      controller?.setStepLocked(isLivePerformanceModeActive());
    },
    setAdaptiveQualityUnsubscribe: (unsubscribe) => {
      adaptiveQualityUnsubscribe?.();
      adaptiveQualityUnsubscribe = unsubscribe;
    },
    setAdaptiveQualityState: (state) => {
      adaptiveQualityState = state as AdaptiveQualityState;
    },
    updateAgentDebugSnapshot,
    shouldFallbackToWebgl,
    triggerWebglFallback,
    scheduleCatalogSync: () => {
      void catalogCoordinator.scheduleCatalogSync({
        activePresetId,
        activeBackend,
      });
    },
    emitChange,
    setOverlayStatus,
    webgpuOptimizationFlags,
  });
  const frameLoop = createMilkdropExperienceFrameLoop({
    beatClock,
    // Snapshots are published on events, not per frame, so a tempo that
    // settles, drifts a BPM, or is tapped would otherwise sit unseen until
    // the next preset change.
    noteTempo: (beat) => {
      if (publishedTempo(beat) !== lastPublishedTempoBpm) emitChange();
    },
    // Same reason: the applied mode is only known once a frame has gone
    // through the feedback pass, after the load's own emit.
    noteFramePresented: () => {
      if (
        (adapter?.getAppliedShaderExecution?.() ?? null) !==
        lastPublishedAppliedShaderExecution
      ) {
        emitChange();
      }
    },
    onPresetStalled: () =>
      setOverlayStatus(
        'This preset kept failing, so Stims moved on. The error was logged to the console.',
      ),
    // A breathing session keeps to the calm set (#1625): a preset outside
    // it gives way once, on the session's first frame. One the visitor picks
    // during the session stays.
    onGuidedBreathingStart: () => {
      if (previewMode) return;
      const entry = catalogCoordinator.getActiveCatalogEntry(activePresetId);
      if (entry && isInBreathingCalmSet(entry)) return;
      void navigation.selectRandomPreset().catch(() => {});
    },
    getRuntime: () => runtime,
    getAdapter: () => adapter,
    getActiveBackend: () => activeBackend,
    setCurrentFrameState: (frameState) => {
      currentFrameState = frameState;
    },
    transitionController,
    getBlendDuration: () => blendDuration,
    getTransitionMode: () => transitionMode,
    getAutoplay: () => autoplay && !isAutoAdvanceHeld(),
    getLastPresetSwitchAt: () => lastPresetSwitchAt,
    updateAgentDebugSnapshot,
    agentModeEnabled,
    quality,
    vm,
    signalTracker,
    capturedVideoReactivityTracker,
    navigation,
    catalogCoordinator,
    performanceTracker,
    getAdaptiveQualityController: () => adaptiveQualityController,
    lowQualityPostOverride,
    mergedSignals,
    getPostprocessingPipeline: () => postprocessingPipeline,
    setPostprocessingPipeline: (pipeline) => {
      postprocessingPipeline = pipeline;
    },
    capturedVideoOverlay,
    getFreezeFrame: () => isFreezeFrameActive(),
    getMotionScale: () => getEffectiveMotionScale(),
    traceRecorder,
    liveBlend: {
      getOutgoingVm: () => (outgoingVm ? outgoingDeckVm : null),
      end: () => endLiveBlend(),
    },
  });

  // The editor's starting text is the compiler's formatted source, so that
  // is what "the original" is for revert, A/B and drafts. A source that
  // fails to compile is shown as-is, so it is its own original.
  const resolveOriginalSource = createOriginalSourceResolver(
    catalogStore,
    (source) => {
      const compiled = compileMilkdropPresetSource(source.raw, source);
      return compiled.diagnostics.some((d) => d.severity === 'error')
        ? source.raw
        : compiled.formattedSource;
    },
  );
  const draftSaves = createDraftSaveStatus({
    persist: createDraftPersistence(catalogStore, resolveOriginalSource),
    onUnsavedChange: (unsaved) => {
      draftUnsaved = unsaved;
      emitChange();
    },
    onFailure: (error) => {
      log.warn('Draft could not be saved', error);
      setOverlayStatus(DRAFT_SAVE_FAILED_STATUS);
    },
  });
  _disposeSessionSubscription = session.subscribe((state) => {
    if (!lifetime.isActive()) {
      return;
    }
    const nextCompiled = state.activeCompiled;
    if (!nextCompiled) {
      return;
    }
    if (
      shouldFallbackToWebgl(nextCompiled) &&
      triggerWebglFallback({
        presetId: nextCompiled.source.id,
        reason: describeWebglFallback(nextCompiled),
      })
    ) {
      log.log(`${nextCompiled.source.id}: subscriber: reloading into WebGL`);
      return;
    }
    const didPresetIdChange =
      nextCompiled.source.id !== activeCompiled.source.id;
    const didSourceChange =
      nextCompiled.formattedSource !== activeCompiled.formattedSource;
    if (didPresetIdChange) {
      log.log(
        `${nextCompiled.source.id}: subscriber: preset ID change, applying`,
      );
      // The switch proceeds once the incoming preset's pipelines have warmed
      // (or the warm-up's deadline passed, or no warm-up applied at all):
      // the fade starts inside apply, so the first blended frame submits
      // pipeline cache hits instead of compiling mid-blend.
      scheduleMilkdropPresetSwitchThroughWarmup({
        compiled: nextCompiled,
        gate: warmIncomingPresetPipelines,
        // Re-checked when the warm-up resolves: a rapid second switch
        // supersedes this one by publishing a newer session state, and this
        // switch must not apply out of order after it.
        isSwitchStillCurrent: () =>
          lifetime.isActive() &&
          session.getState().activeCompiled === nextCompiled,
        apply: async () => {
          await prewarmMilkdropPrograms(
            nextCompiled.ir,
            () =>
              !lifetime.isActive() ||
              session.getState().activeCompiled !== nextCompiled,
          );
          if (
            !lifetime.isActive() ||
            session.getState().activeCompiled !== nextCompiled
          ) {
            return;
          }
          applyPresetPerformanceOverride(nextCompiled.source.id);
          beginPresetTransition();
          if (!previewMode) {
            void catalogCoordinator.rememberSelection(nextCompiled.source.id);
            preferences.rememberLastPreset(nextCompiled.source.id);
          }
          // A load is not an edit, so no draft. Saving the loaded source
          // here pinned every preset a visitor had opened to that copy for
          // good; the idle check below clears the ones already stored. Idle
          // because it compiles the original, and this is the start of a
          // transition.
          applyCompiledPreset(nextCompiled);
          draftSaves.reset();
          // Unless it was edited while its pipelines warmed: that edit
          // arrives here, as the switch, and nothing else would save it.
          if (state.dirty && state.latestCompiled === nextCompiled) {
            void draftSaves.save(nextCompiled.source.id, state.source);
          }
          if (!previewMode) {
            const loadedId = nextCompiled.source.id;
            scheduleIdleTask(
              () =>
                void dropRedundantDraft(
                  catalogStore,
                  resolveOriginalSource,
                  loadedId,
                )
                  .then(async () => {
                    // Saved edits load dirty; only the original says whether
                    // they still differ, and when an undo has removed them.
                    if (!session.getState().dirty) return;
                    const original = await resolveOriginalSource(loadedId);
                    if (original === null || !lifetime.isActive()) return;
                    session.setOriginalSource(loadedId, original);
                  })
                  .catch((error: unknown) =>
                    log.info('Draft check skipped', error),
                  ),
              { idleTimeout: 4000 },
            );
          }
          scheduleDeferredCatalogSync();
          emitChange();
        },
      });
      return;
    }
    if (didSourceChange) {
      log.log(
        `${nextCompiled.source.id}: subscriber: source change, re-applying`,
      );
      applyPresetPerformanceOverride(nextCompiled.source.id);
      applyCompiledPreset(nextCompiled);
      void draftSaves.save(nextCompiled.source.id, state.source);
    }
    emitChange();
  });

  if (!previewMode) {
    disposeRequestedPresetListener = installRequestedPresetListener(
      (presetId) => {
        void navigation.selectPreset(presetId);
      },
    );
  }
  // Startup picks its preset only after the catalog sync below. Whatever was
  // selected in the meantime (the shell routing a request that arrived while
  // the stage was mounting, an agent) is newer and keeps the stage; the pick
  // used to supersede it, and the shell then read the switch as the engine
  // moving on its own and dropped the request.
  const revisionBeforeStartup = navigation.getLoadRequestRevision();
  // Kept after the pick lands, unlike pendingStartupPresetId: an edit that
  // waited for startup checks the stage against it (awaitStartupForEdit).
  let startupTargetPresetId: string | null = null;
  void (async () => {
    try {
      await catalogCoordinator.scheduleCatalogSync({
        activePresetId,
        activeBackend,
      });
      if (!lifetime.isActive()) {
        return;
      }
      const { startupPresetId, startupPresetReason } =
        await selectMilkdropStartupPreset({
          catalogCoordinator,
          navigation,
          preferences,
          initialPresetId,
          activeBackend,
        });
      pendingStartupPresetId = startupPresetId;
      startupTargetPresetId = startupPresetId;
      if (!lifetime.isActive()) {
        return;
      }
      if (startupPresetId) {
        await navigation.selectPreset(startupPresetId, {
          recordHistory: false,
          skipIfAlreadyActive: true,
          reason: startupPresetReason,
          unlessRequestedSince: revisionBeforeStartup,
        });
        pendingStartupPresetId = null;
        if (!lifetime.isActive()) {
          return;
        }
        if (activePresetId === startupPresetId) {
          // The first-run preset is already on stage and was selected with
          // recordHistory: false, so nothing has remembered it. Seed the
          // in-memory history so "Previous" after the first switch can come
          // back here (catalog-coordinator.seedSelection).
          catalogCoordinator.seedSelection(startupPresetId);
          return;
        }
      }
      pendingStartupPresetId = null;
    } finally {
      resolveStartupSettled();
    }
  })();

  return buildExperienceController({
    subscribe,
    buildSnapshot,
    navigation,
    presetFileActions,
    session,
    awaitStartupForEdit: () =>
      awaitStartupForEdit({
        navigation,
        startupSettled,
        getStartupPresetId: () => startupTargetPresetId,
      }),
    applyFieldValues,
    // Read when asked: these are reassigned after this object is built, and
    // passing their values froze them at the boot preset and no renderer.
    getActiveCompiled: () => activeCompiled,
    getActivePresetId: () => activePresetId,
    getCurrentFrameState: () => currentFrameState,
    getAdapter: () => adapter,
    qualityControl,
    applyQualityPreset,
    setOverlayStatus,
    getAutoplay: () => autoplay,
    setAutoplay: setAutoplayEnabled,
    getTransitionMode: () => transitionMode,
    setTransitionMode,
    startManualCrossfade: () => {
      pendingManualCrossfade = true;
    },
    setCrossfade: (position: number) =>
      transitionController.setManualPosition(position),
    getCrossfade: () =>
      transitionController.getPhase() === 'manual'
        ? transitionController.getManualPosition()
        : null,
    getBlendDuration: () => blendDuration,
    setBlendDuration: setBlendDurationValue,
    setActiveCollectionTag: (collectionTag: string | null) => {
      activeCollectionTag = collectionTag;
    },
    attachmentController,
    frameLoop,
    lifetime,
    previewService,
    capturedVideoReactivityTracker,
    capturedVideoOverlay,
    performanceTracker,
    getAdaptiveQualityUnsubscribe: () => adaptiveQualityUnsubscribe,
    unsubscribeLivePerformance,
    getDisposeRequestedPresetListener: () => disposeRequestedPresetListener,
    catalogCoordinator,
    disposeRuntimeSignalHub,
    releaseOutgoingPreset: () => releaseOutgoingPreset('disposed'),
    setQualityPresetById,
    previewCaptureRevision,
    emitChange,
    getOriginalPresetSource: () => resolveOriginalSource(activePresetId),
    clearDeferredCatalogSync,
    disposePostprocessingPipeline,
    // setLiveField/applyFields drive the running VM directly (Tune drags,
    // MIDI, the agent API); omitting vm here made them throw.
    vm,
    signalTracker,
    // biome-ignore lint/suspicious/noExplicitAny: builder pattern bundles runtime delegates
  } as any);
}

/**
 * Annotated with the declared seam contract rather than letting the return
 * type be inferred. The deps bag is deliberately loose (the builder bundles
 * ~40 runtime delegates), so an inferred return type resolved to `any` and
 * carried that `any` all the way into the shell, where a field renamed here
 * still compiled. Naming the contract stops the erasure at this boundary:
 * the shell now reads a real type, and a method dropped from the object below
 * fails to compile here instead of at runtime.
 */
function buildExperienceController(
  deps: ExperienceControllerDeps,
): MilkdropExperienceController {
  let rendererLifecycleUnsubscribe: (() => void) | null = null;
  return {
    subscribe(listener: unknown) {
      return deps.subscribe(listener);
    },
    getStateSnapshot() {
      return deps.buildSnapshot();
    },
    /**
     * Live audio levels straight off the signal tracker, cheap enough to
     * poll per animation frame. The snapshot carries the same numbers but
     * only refreshes on discrete emitChange events, so UI that pulses with
     * the music (stage --energy) reads this instead.
     */
    getAudioLevels() {
      const bands = deps.signalTracker.getLatestAudioBands();
      return {
        energy: deps.signalTracker.getLatestAudioEnergy() as number,
        bass: bands.bass as number,
        mid: bands.mid as number,
        treble: bands.treble as number,
      };
    },
    applyFields(updates: unknown) {
      return deps.applyFieldValues(updates);
    },
    getActiveCompiledPreset() {
      return deps.getActiveCompiled();
    },
    getStageLayout() {
      return layoutFromFrameState(deps.getCurrentFrameState());
    },
    getActivePresetId() {
      return deps.getActivePresetId();
    },
    selectPreset: deps.navigation.selectPreset,
    goBackPreset: deps.navigation.goBackPreset,

    setActiveCollectionTag(collectionTag: string | null) {
      deps.setActiveCollectionTag(collectionTag);
      deps.emitChange();
    },

    openTab(
      _tab: 'browse' | 'editor' | 'inspector' | 'refine' | 'finder' | 'blend',
    ) {
      deps.emitChange();
    },

    setOverlayOpen(_open: boolean) {
      deps.emitChange();
    },

    getAutoplay() {
      return deps.getAutoplay();
    },
    setAutoplay(enabled: boolean) {
      deps.setAutoplay(enabled);
    },
    getTransitionMode() {
      return deps.getTransitionMode();
    },
    setTransitionMode(mode: 'blend' | 'cut') {
      deps.setTransitionMode(mode);
    },

    /**
     * Arms the next preset switch to be crossfaded by hand rather than on a
     * timer. Call immediately before selecting the preset; it applies to that
     * one switch only.
     *
     * When the blend gate allows a live blend, both sides stay live: the
     * outgoing preset keeps running on its own deck, so the fader can park at
     * halfway for as long as the set needs. Where the gate refuses — a frame
     * with no room to double — the outgoing side is a saved frame instead,
     * and a fader parked mid-way shows a still image of where it stopped.
     */
    startManualCrossfade() {
      deps.startManualCrossfade();
    },
    /** Moves a hand-driven crossfade. 0 holds the outgoing preset, 1 completes
     * the switch. Out-of-range values clamp. */
    setCrossfade(position: number) {
      deps.setCrossfade(position);
    },
    /** Current fader position, or null when no hand-driven fade is running. */
    getCrossfade(): number | null {
      return deps.getCrossfade();
    },
    getBlendDuration() {
      return deps.getBlendDuration();
    },
    setBlendDuration(value: number) {
      deps.setBlendDuration(value);
    },

    async importPresetFiles(files: FileList | File[]) {
      await deps.presetFileActions.importFiles(files);
      deps.emitChange();
    },

    exportUserPresets() {
      return deps.presetFileActions.exportUserPresets();
    },
    exportPreset() {
      deps.presetFileActions.exportPreset();
    },
    resizeForVideoExport(width: number, height: number) {
      deps.disposePostprocessingPipeline();
      deps.getAdapter()?.resize(width, height);
    },
    async duplicatePreset() {
      await deps.presetFileActions.duplicatePreset();
      deps.emitChange();
    },
    async deleteActivePreset() {
      await deps.presetFileActions.deleteActivePreset();
      deps.emitChange();
    },
    /**
     * Awaitable counterpart to `updateEditorSource`, for callers that need to
     * know whether the source actually compiled — an agent editing preset
     * code cannot tell "applied" from "failed and the stage kept rendering
     * the last good compile" without the resulting diagnostics.
     *
     * Rejects when a newer edit or preset load superseded this source while it
     * compiled: the session then resolves with whatever state is current, and
     * returning that read as a clean compile of a source that never landed.
     */
    async applyEditorSourceAwaited(source: string) {
      // A shared draft arrives while the startup preset may still be
      // loading. Compiling against the fallback here gives it the wrong
      // identity, and the pending load can then replace the edited visual.
      // A different preset selected during that wait supersedes the draft.
      if (!(await deps.awaitStartupForEdit())) {
        throw new Error(EDIT_SUPERSEDED);
      }
      const { state, applied } =
        await deps.session.applySourceWithOutcome(source);
      deps.emitChange();
      if (!applied) throw new Error(EDIT_SUPERSEDED);
      return state;
    },

    /** Atomic multi-field edit; see `MilkdropEditorSession.updateFields`.
     * Rejects when superseded, like `applyEditorSourceAwaited`. */
    async applyEditorFieldsAwaited(updates: Record<string, string | number>) {
      const { state, applied } =
        await deps.session.updateFieldsWithOutcome(updates);
      deps.emitChange();
      if (!applied) throw new Error(EDIT_SUPERSEDED);
      return state;
    },

    getEditorSessionState() {
      return deps.session.getState();
    },

    // These are fire-and-forget by design — the editor renders from the
    // session's subscription, not from the returned state. They are still
    // guarded so a compile that fails in an unforeseen way surfaces as a log
    // line rather than an unhandled rejection that takes the page down.
    updateEditorSource(source: string) {
      void deps.session.applySource(source).catch((error: unknown) => {
        log.warn('Editor source could not be applied', error);
      });
      deps.emitChange();
    },
    /** The active preset's source before any edit: the bundled file, or the
     * saved copy of a preset the visitor made. Revert and A/B read it. */
    getOriginalPresetSource(): Promise<string | null> {
      return deps.getOriginalPresetSource();
    },
    updateInspectorField(key: string, value: string | number) {
      // Live-first: MIDI faders and the inspector feed continuous values and
      // used to only become visible once a recompile landed. Write the running
      // VM immediately for instant feedback; the session commit below still
      // persists the value into the source.
      const numeric = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(numeric)) {
        deps.vm.setField(key, numeric);
      }
      void deps.session.updateField(key, value).catch((error: unknown) => {
        log.warn(`Inspector field "${key}" could not be applied`, error);
      });
      deps.emitChange();
    },
    /** Live-apply a numeric field to the running VM without recompiling. The
     * Tune pane uses this on `input` (during a drag); the value is committed
     * to the source separately on release. */
    setLiveField(key: string, value: number) {
      deps.vm.setField(key, value);
    },

    /** Switch audio links off in the running preset, without recompiling.
     * The editor's Links pane holds which ones; they stay with this preset
     * across its recompiles and clear when another preset loads. */
    setAudioCuts(cuts: readonly AudioCut[]) {
      return deps.vm.setAudioCuts(cuts);
    },

    /** Read a live field's current value (e.g. the zoom a gesture starts
     * from). Returns undefined when the preset does not hold the name. */
    getLiveField(key: string): number | undefined {
      return deps.vm.getField(key);
    },

    /** Read the per-frame base `setLiveField` writes. A gesture that writes
     * back must start here, so an equation does not apply twice. */
    getBaseLiveField(key: string): number | undefined {
      return deps.vm.getBaseField(key);
    },

    setQualityPreset(presetId: string) {
      const preset = deps.setQualityPresetById(presetId, {
        presets: deps.qualityControl.presets,
        storageKey: deps.qualityControl.storageKey,
      });
      if (!preset) return null;
      deps.applyQualityPreset(preset);
      deps.emitChange();
      return preset;
    },

    setStatus(message: string) {
      deps.setOverlayStatus(message);
    },
    attachRuntime(nextRuntime: unknown) {
      const result = deps.attachmentController.attachRuntime(nextRuntime);
      const rt = nextRuntime as { toy: { rendererReady: Promise<unknown> } };
      rt.toy.rendererReady.then((handle: unknown) => {
        // rendererReady resolves null when the runtime is disposed before the
        // renderer finishes booting (e.g. a superseded mount).
        const renderer = (handle as { renderer?: unknown } | null)?.renderer;
        if (!renderer || !deps.lifetime.isActive()) return;
        // The pooled renderer handle keeps its identity across a device-loss
        // recovery, but the underlying renderer (and possibly the backend —
        // WebGPU can come back as WebGL) does not. The adapter and material
        // graph are compiled per-renderer, so a recreation must re-run the
        // attachment or every subsequent frame renders against disposed GPU
        // state (a permanently black stage with per-frame adapter errors).
        rendererLifecycleUnsubscribe?.();
        rendererLifecycleUnsubscribe = subscribeToRendererLifecycle((event) => {
          if (event.type !== 'recreated' || event.handle !== handle) {
            return;
          }
          if (!deps.lifetime.isActive()) {
            return;
          }
          log.log(
            `Renderer recreated (backend: ${event.handle.backend}); rebuilding the milkdrop attachment.`,
          );
          deps.attachmentController.attachRuntime(nextRuntime);
        });
      });
      return result;
    },
    update(frame: unknown, options?: unknown) {
      const result = deps.frameLoop.update(frame, options);
      return result;
    },

    dispose() {
      rendererLifecycleUnsubscribe?.();
      rendererLifecycleUnsubscribe = null;
      deps.lifetime.dispose();
      deps.clearDebugSnapshot?.('milkdrop');
      deps.disposeSessionSubscription?.();
      deps.previewService?.dispose();
      deps.previewCaptureRevision += 1;
      deps.session.dispose();
      deps.clearDeferredCatalogSync();
      deps.capturedVideoReactivityTracker?.reset();
      deps.disposePostprocessingPipeline();
      deps.capturedVideoOverlay?.dispose();
      deps.releaseOutgoingPreset();
      deps.getAdapter()?.dispose();
      deps.performanceTracker?.reset();
      deps.getAdaptiveQualityUnsubscribe?.()?.();
      deps.unsubscribeLivePerformance?.();
      deps.getDisposeRequestedPresetListener?.()?.();
      deps.catalogCoordinator?.dispose();
      deps.disposeRuntimeSignalHub?.();
      // The lock outlives this experience otherwise. It used to be a closure
      // variable that died with the instance; as a module store it survives a
      // teardown, so a backend switch or remount would come back with
      // auto-advance still paused and no UI having asked for it.
      setPresetLocked(false);
    },
  };
}

export { __milkdropRuntimeTestUtils } from './runtime/test-utils.ts';
