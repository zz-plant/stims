/**
 * The seam through which the React workspace owns a running engine session.
 *
 * `createMilkdropEngineAdapter` builds the object `frontend/` calls to mount,
 * drive and tear down a visualizer session. Only `frontend/engine/` may import
 * the runtime, renderers, feedback managers, VM or compiler entry. The rest of
 * `frontend/` may import only the modules listed in `MILKDROP_SHELL_SURFACE`
 * (`.dependency-cruiser.mjs`): catalog and preset helpers, the overlay editor,
 * the live tile pool. `bun run check:architecture` enforces both rules.
 *
 * The boundary is worth defending. On one side is declarative UI that
 * re-renders freely; on the other is a stateful engine holding GPU resources
 * and a frame loop. Keeping the crossing narrow is what stops React's render
 * cycle from driving GPU lifetime — the class of bug where a re-render silently
 * disposes a live context.
 *
 * Add capability by widening the adapter's vocabulary deliberately, not by
 * importing engine internals into a component.
 */
import { setAudioActive, setCurrentToy } from '../../core/agent-api.ts';
import { markPerformanceMutation } from '../../core/performance-revision.ts';
import {
  DEFAULT_QUALITY_PRESETS,
  QUALITY_STORAGE_KEY,
} from '../../core/settings-panel.ts';
import { createRendererQualityManager } from '../../core/toy-quality.ts';
import type { ToyRuntimeInstance } from '../../core/toy-runtime.ts';
import type { AutonomousDriver } from '../../core/visual-session.ts';
import { requestMilkdropCollectionSelection } from '../../milkdrop/collection-intent.ts';
import type { createMilkdropExperience } from '../../milkdrop/runtime.ts';
import { recordStatusMessage } from '../agent-state.ts';
import type {
  AudioSource,
  EngineAudioRequest,
  LaunchIntent,
} from '../contracts.ts';
import {
  buildEngineSnapshot,
  createEmptyEngineSnapshot,
  type EngineSnapshot,
} from './engine-snapshot.ts';
import { toFileList } from './file-list.ts';
import { waitForRuntime } from './runtime-wait.ts';
import { createVideoExportRuntime } from './video-export-runtime.ts';
import { createVisualSessionController } from './visual-session-controller.ts';

type RuntimeFactories = {
  createMilkdropExperience: typeof import('../../milkdrop/runtime.ts').createMilkdropExperience;
  createToyRuntimeStarter: typeof import('../../core/toy-runtime-starter.ts').createToyRuntimeStarter;
};
type ExperienceController = ReturnType<typeof createMilkdropExperience>;

let runtimeFactoriesPromise: Promise<RuntimeFactories> | null = null;
let capturedVideoModulePromise: Promise<
  typeof import('../../core/services/captured-video-texture.ts')
> | null = null;

const loadRuntimeFactories = () => {
  if (!runtimeFactoriesPromise) {
    runtimeFactoriesPromise = Promise.all([
      import('../../milkdrop/runtime.ts'),
      import('../../core/toy-runtime-starter.ts'),
    ])
      .then(([runtimeModule, starterModule]) => ({
        createMilkdropExperience: runtimeModule.createMilkdropExperience,
        createToyRuntimeStarter: starterModule.createToyRuntimeStarter,
      }))
      .catch((error) => {
        runtimeFactoriesPromise = null;
        throw error;
      });
  }

  return runtimeFactoriesPromise;
};

const loadCapturedVideoModule = () => {
  if (!capturedVideoModulePromise) {
    capturedVideoModulePromise = import(
      '../../core/services/captured-video-texture.ts'
    ).catch((error) => {
      capturedVideoModulePromise = null;
      throw error;
    });
  }

  return capturedVideoModulePromise;
};

export function createMilkdropEngineAdapter() {
  let container: HTMLElement | null = null;
  // Bumped on every mount() call (including the second call of React
  // StrictMode's dev-only double-invoke). A stale mount's async
  // continuation can resume *after* a newer mount() has already reset
  // `container` to a non-null value, so a bare `container` null-check isn't
  // enough to tell the two apart — both would see a truthy container and
  // both would proceed to build a competing experience/runtime. Comparing
  // against the token captured at the start of this specific call catches
  // that case; the `container` check below still catches "disposed and
  // nothing replaced it" (a real, final teardown, not a StrictMode remount).
  let mountToken = 0;
  let runtime: ToyRuntimeInstance | null = null;
  let experience: ExperienceController | null = null;
  let audioActive = false;
  let audioSource: AudioSource | null = null;
  let playbackPaused = false;
  let audioEndedAt: number | null = null;
  let unsubscribeExperience: (() => void) | null = null;
  let lastSnapshot: EngineSnapshot = createEmptyEngineSnapshot();
  const subscribers = new Set<(snapshot: EngineSnapshot) => void>();
  const videoExportRuntime = createVideoExportRuntime({
    getToy: () => runtime?.toy ?? null,
    resizeMilkdrop: (width, height) => {
      experience?.resizeForVideoExport(width, height);
    },
  });

  const quality = createRendererQualityManager({
    presets: DEFAULT_QUALITY_PRESETS,
    storageKey: QUALITY_STORAGE_KEY,
    getRuntime: () => runtime,
  });

  // Autonomous visual sessions (`?driver=`): a stage with no audio
  // transport, its own clock and an explicit start. See
  // core/visual-session.ts.
  const visualSession = createVisualSessionController({
    getRuntime: () => runtime,
    onChange: () => emit(),
  });

  const emit = () => {
    // The renderer attaches asynchronously; a held preview whose first
    // stationary frame went out before it was ready gets another now.
    visualSession.noteRendererReady(
      experience?.getStateSnapshot().rendererReady ?? false,
    );
    const next = buildEngineSnapshot({
      experience,
      runtime,
      audioActive,
      audioSource,
      playbackPaused: playbackPaused || isVisualSessionPaused(),
      audioEndedAt,
      visualSession: visualSession.getState(),
      previousSnapshot: lastSnapshot,
    });
    if (next === lastSnapshot) {
      return;
    }
    // A preset that finished loading during a held preview gets one fresh
    // stationary frame, or the still would show the one it replaced.
    if (next.activePresetId !== lastSnapshot.activePresetId) {
      visualSession.refreshStill();
    }
    lastSnapshot = next;
    subscribers.forEach((subscriber) => subscriber(lastSnapshot));
  };

  /**
   * Pause is a state of the live session, not of the engine: anything that
   * ends or replaces the session — stopping audio, switching source, the
   * runtime going away — releases it, and so does moving to another preset,
   * which the user would otherwise watch load into a frozen frame.
   */
  const releasePlaybackHold = () => {
    if (playbackPaused) {
      playbackPaused = false;
      runtime?.setFrameHold?.(false);
    }
    // A preset switch must not start motion the viewer has not started: an
    // autonomous session that is previewing or paused keeps its hold.
    if (visualSession.wantsHold()) visualSession.reapply();
  };

  /**
   * Ordinary audio playback takes over from an autonomous session. Called
   * only once the audio source has actually started, so a refused
   * microphone or a failed capture leaves the session as it was. Stopping
   * the session detaches its clock, its silent signal and its hold, so the
   * audio loop drives the picture instead of playing over a frozen frame.
   */
  const handOverToAudio = () => {
    if (visualSession.getState()) visualSession.stop();
  };

  const isVisualSessionPaused = () => {
    const state = visualSession.getState();
    return state?.phase === 'paused';
  };

  const performStopAudio = async () => {
    if (!audioActive) return;
    releasePlaybackHold();

    if (runtime) {
      runtime.stopAudio();
    }
    if (capturedVideoModulePromise) {
      const { clearMilkdropCapturedVideoStream } =
        await loadCapturedVideoModule();
      clearMilkdropCapturedVideoStream();
    }
    audioActive = false;
    audioSource = null;
    setAudioActive(false, null);
    emit();
  };

  /**
   * Wired into the toy runtime's audio options (see `mount()` below) so it
   * fires whenever `initAudio` detects the live stream's track ending
   * unexpectedly — mic permission revoked, device unplugged, or a tab /
   * display / YouTube capture stopped from the browser's native UI.
   * Recording `audioEndedAt` (rather than a boolean) lets the React layer
   * key an effect off "this happened again", since it never resets to null.
   */
  const handleAudioStreamEnded = () => {
    audioEndedAt = Date.now();
    // Emit immediately so the React layer observes the audioEndedAt bump
    // even if performStopAudio's early-return (audioActive already false)
    // would otherwise swallow it.
    emit();
    void performStopAudio();
  };

  const disposeRuntime = () => {
    visualSession.stop();
    if (typeof window !== 'undefined') {
      delete window.__STIMS_AGENT_RENDER_FRAMES__;
    }
    unsubscribeExperience?.();
    unsubscribeExperience = null;
    // The runtime may be torn down before the toy starter returns a fully
    // formed instance (e.g. an engine that fails mid-start), so guard the
    // method, not just the object.
    runtime?.dispose?.();
    runtime = null;
    experience?.dispose();
    experience = null;
    container = null;
    audioActive = false;
    audioSource = null;
    playbackPaused = false;
    if (capturedVideoModulePromise) {
      void capturedVideoModulePromise.then(
        ({ clearMilkdropCapturedVideoStream }) =>
          clearMilkdropCapturedVideoStream(),
      );
    }
    setCurrentToy(null);
    setAudioActive(false, null);
    emit();
  };

  return {
    isMounted() {
      return Boolean(runtime && experience && container);
    },

    getVideoExportRuntime() {
      return runtime?.toy.renderer ? videoExportRuntime : null;
    },

    async mount(nextContainer: HTMLElement, intent: LaunchIntent) {
      disposeRuntime();

      const myToken = ++mountToken;
      container = nextContainer;
      if (intent.collectionTag) {
        requestMilkdropCollectionSelection(intent.collectionTag);
      }

      const { createMilkdropExperience, createToyRuntimeStarter } =
        await loadRuntimeFactories();
      if (myToken !== mountToken || !container) {
        return;
      }
      experience = createMilkdropExperience({
        quality,
        qualityControl: {
          presets: DEFAULT_QUALITY_PRESETS,
          storageKey: QUALITY_STORAGE_KEY,
        },
        initialPresetId: intent.presetId ?? undefined,
        previewMode: Boolean(intent.previewMode),
        // Every runtime status, repeats included: the snapshot keeps only
        // the latest, and the toast skips some ("WebGPU rollout flags…").
        onStatus: (message) => recordStatusMessage(message, 'runtime'),
      });

      unsubscribeExperience = experience.subscribe(() => {
        emit();
      });

      const startRuntime = createToyRuntimeStarter({
        toyOptions: {
          cameraOptions: { position: { x: 0, y: 0, z: 5 } },
          rendererOptions: {
            antialias: false,
            preserveDrawingBuffer: intent.agentMode,
          },
        },
        audio: {
          fftSize: 1024,
          options: {
            onStreamEnded: handleAudioStreamEnded,
          },
        },
        plugins: [
          {
            name: 'milkdrop-experience',
            setup: (runtimeInstance) => {
              runtime = runtimeInstance;
              experience?.attachRuntime(runtimeInstance);
              setCurrentToy('milkdrop');
              emit();
            },
            update: (frame) => {
              experience?.update(frame);
            },
            dispose: () => {
              experience?.dispose();
            },
          },
        ],
      });

      runtime = startRuntime({ container: nextContainer });
      setCurrentToy('milkdrop');

      if (intent.agentMode && typeof window !== 'undefined') {
        window.__STIMS_AGENT_RENDER_FRAMES__ = (options) =>
          runtime?.renderFrames?.(options) ?? null;
        window.__STIMS_AGENT_FREEZE_RENDERING__ = () => {
          runtime?.freezeRendering?.();
        };
      }

      if (intent.collectionTag) {
        experience.setActiveCollectionTag(intent.collectionTag);
      }
      if (intent.visualDriver && !intent.audioSource) {
        // Opens on a stationary preview; motion waits for startVisualMotion.
        visualSession.begin({
          driver: intent.visualDriver,
          seed: intent.seed ?? null,
          reducedMotion: intent.reducedMotion ?? false,
        });
      }
      if (intent.panel) {
        // openTab is a no-op the runtime keeps only so the experience surface
        // stays uniform — the shell owns panel routing. Its hand-written tab
        // union has drifted from PanelState more than once, so narrow here
        // rather than keep widening it there.
        experience.openTab(
          intent.panel as Parameters<typeof experience.openTab>[0],
        );
      }

      emit();
    },

    dispose() {
      disposeRuntime();
      subscribers.clear();
    },

    pausePreview() {
      if (!audioActive && runtime?.pausePreview) {
        runtime.pausePreview();
      }
    },

    resumePreview() {
      if (runtime?.resumePreview) {
        runtime.resumePreview();
      }
    },

    async loadPreset(presetId: string) {
      markPerformanceMutation();
      if (!experience) {
        throw new Error('MilkDrop engine session is not mounted.');
      }
      if (runtime?.resumePreview) {
        runtime.resumePreview();
      }
      releasePlaybackHold();
      await experience.selectPreset(presetId);
      emit();
    },

    async goBackPreset() {
      markPerformanceMutation();
      if (!experience) {
        throw new Error('MilkDrop engine session is not mounted.');
      }
      if (runtime?.resumePreview) {
        runtime.resumePreview();
      }
      releasePlaybackHold();
      await experience.goBackPreset();
      emit();
    },

    /**
     * Hold or release the picture. Only meaningful while an audio session is
     * live — before that the stage is the idle preview, and after stopping
     * there is no stage. Returns the state actually applied.
     */
    setPlaybackPaused(paused: boolean): boolean {
      const visual = visualSession.getState();
      if (runtime && visual && visual.phase !== 'stopped' && !audioActive) {
        // A silent session pauses too: the clock, feedback and modulators
        // all hold, and resume carries on from the same frame.
        const next = paused ? visualSession.pause() : visualSession.resume();
        emit();
        return next?.phase === 'paused';
      }
      if (!runtime || !audioActive) {
        return false;
      }
      if (paused === playbackPaused) {
        return playbackPaused;
      }
      playbackPaused = paused;
      runtime.setFrameHold?.(paused);
      emit();
      return playbackPaused;
    },

    isPlaybackPaused() {
      return playbackPaused;
    },

    /** Render one frame while the picture is held (the editor's Step). */
    stepPlaybackFrame(): boolean {
      if (!runtime || !(playbackPaused || isVisualSessionPaused())) {
        return false;
      }
      return runtime.stepHeldFrame?.() ?? false;
    },

    /** Begin motion in an autonomous session that is showing its preview. */
    startVisualMotion(): boolean {
      const next = visualSession.start();
      emit();
      return next?.phase === 'running';
    },

    /**
     * Leave the autonomous session. The stage returns to the ordinary idle
     * preview; nothing sounds and no audio context was ever created.
     */
    stopVisualSession() {
      visualSession.stop();
      emit();
    },

    /**
     * Change who drives an autonomous session (autonomous, touch, still)
     * without resetting the visual field or the clock.
     */
    setVisualDriver(driver: AutonomousDriver): boolean {
      const next = visualSession.setDriver(driver);
      emit();
      return next?.driver === driver;
    },

    getVisualSessionClock() {
      return visualSession.getClock()?.snapshot() ?? null;
    },

    async setAudioSource(request: EngineAudioRequest) {
      if (audioActive && audioSource === request.source) {
        return;
      }
      releasePlaybackHold();

      const activeRuntime = runtime ?? (await waitForRuntime(() => runtime));
      if (!activeRuntime) {
        throw new Error('MilkDrop runtime is not mounted yet.');
      }

      if (request.source === 'demo') {
        if (capturedVideoModulePromise) {
          const { clearMilkdropCapturedVideoStream } =
            await loadCapturedVideoModule();
          clearMilkdropCapturedVideoStream();
        }
        await activeRuntime.startAudio('sample');
        handOverToAudio();
        audioActive = true;
        audioSource = 'demo';
        setAudioActive(true, 'demo');
        emit();
        return;
      }

      if (request.source === 'file') {
        if (capturedVideoModulePromise) {
          const { clearMilkdropCapturedVideoStream } =
            await loadCapturedVideoModule();
          clearMilkdropCapturedVideoStream();
        }
        await activeRuntime.startAudio({ stream: request.stream });
        handOverToAudio();
        audioActive = true;
        audioSource = 'file';
        setAudioActive(true, 'file');
        emit();
        return;
      }

      if (request.source === 'microphone') {
        if (capturedVideoModulePromise) {
          const { clearMilkdropCapturedVideoStream } =
            await loadCapturedVideoModule();
          clearMilkdropCapturedVideoStream();
        }
        await activeRuntime.startAudio(
          request.stream
            ? {
                stream: request.stream,
                stopStreamOnCleanup: true,
              }
            : 'microphone',
        );
        handOverToAudio();
        audioActive = true;
        audioSource = 'microphone';
        setAudioActive(true, 'microphone');
        emit();
        return;
      }

      const { setMilkdropCapturedVideoStream } =
        await loadCapturedVideoModule();
      await setMilkdropCapturedVideoStream(request.stream, {
        cropTarget: request.cropTarget ?? container,
      });
      // Tab and YouTube capture come from getDisplayMedia, so the tracks are
      // a live screen share the browser advertises with its own "sharing"
      // bar. `acquireAudioHandle` defaults `stopStreamOnCleanup` to
      // `!reuseMicrophone`, i.e. false, so without this the teardown only
      // unregistered the stream: "Stop audio" said audio had stopped, the
      // dock showed no source, and the tab went on being captured until the
      // page was closed. Nothing else stops these tracks —
      // `clearMilkdropCapturedVideoStream` (called by performStopAudio, and
      // when switching to any other source) drops the texture and its
      // listeners but never touches the tracks.
      await activeRuntime.startAudio({
        stream: request.stream,
        stopStreamOnCleanup: true,
      });
      handOverToAudio();
      audioActive = true;
      audioSource = request.source;
      setAudioActive(true, request.source);
      emit();
    },

    async stopAudio() {
      await performStopAudio();
    },

    openTool(tool: 'browse' | 'editor' | 'inspector') {
      experience?.openTab(tool);
      emit();
    },

    setOverlayOpen(open: boolean) {
      experience?.setOverlayOpen(open);
      emit();
    },

    setCollectionTag(collectionTag: string | null) {
      if (!collectionTag) {
        return;
      }
      experience?.setActiveCollectionTag(collectionTag);
      emit();
    },

    setQualityPreset(presetId: string) {
      return experience?.setQualityPreset(presetId) ?? null;
    },

    setAutoplay(enabled: boolean) {
      experience?.setAutoplay(enabled);
      emit();
    },

    setTransitionMode(mode: 'blend' | 'cut') {
      experience?.setTransitionMode(mode);
      emit();
    },

    /** Arms the next preset switch to be crossfaded by hand. Applies to that
     * one switch; see the runtime for the outgoing-side limitation. */
    startManualCrossfade() {
      experience?.startManualCrossfade();
    },

    setCrossfade(position: number) {
      markPerformanceMutation();
      experience?.setCrossfade(position);
    },

    getCrossfade(): number | null {
      return experience?.getCrossfade() ?? null;
    },

    setBlendDuration(value: number) {
      experience?.setBlendDuration(value);
      emit();
    },

    updateEditorSource(source: string) {
      markPerformanceMutation();
      experience?.updateEditorSource(source);
    },

    /** Applies source and resolves with the resulting compile, so callers can
     * report real diagnostics instead of assuming success. */
    async applyEditorSourceAwaited(source: string) {
      markPerformanceMutation();
      return (await experience?.applyEditorSourceAwaited(source)) ?? null;
    },

    /** Applies a group of fields in one commit and resolves with the result. */
    async applyEditorFieldsAwaited(updates: Record<string, string | number>) {
      markPerformanceMutation();
      return (await experience?.applyEditorFieldsAwaited(updates)) ?? null;
    },

    getEditorSessionState() {
      return experience?.getEditorSessionState() ?? null;
    },

    updateInspectorField(key: string, value: number) {
      markPerformanceMutation();
      experience?.updateInspectorField?.(key, value);
    },

    /** Applies a field to the running VM without a recompile, for instant
     * drag feedback. The editor commits the value to the source on release. */
    updateFieldLive(key: string, value: number) {
      markPerformanceMutation();
      experience?.setLiveField?.(key, value);
    },

    /** Read a live field's current value, for gestures that need a starting
     * point (e.g. the zoom a pinch began from). */
    getFieldLive(key: string): number | undefined {
      return experience?.getLiveField?.(key);
    },

    /** Read the per-frame base a gesture will write back to. */
    getBaseFieldLive(key: string): number | undefined {
      return experience?.getBaseLiveField?.(key);
    },

    /** Read-only debug accessor for the active preset's compiled IR. */
    getActiveCompiledPreset() {
      return experience?.getActiveCompiledPreset() ?? null;
    },

    /**
     * Rejects rather than resolving when the session has not mounted yet.
     *
     * Returning early looked harmless but dropped the file on the floor: the
     * user drags a `.milk` in during load, the promise resolves, and nothing
     * appears — no preset, no error, no reason to suspect the import ever
     * happened.
     *
     * The wording is deliberately unlike the terse `not mounted` errors above.
     * Those surface to callers; this one reaches a person. `handleImport` in
     * workspace-shell-hooks passes `error.message` straight to
     * `setStatusMessage`, so this string is the UI copy, and it has to say
     * what to do about it.
     */
    async importPreset(target: FileList | File[] | string) {
      markPerformanceMutation();
      if (!experience) {
        throw new Error(
          'Failed to import the preset because the visualizer is still loading. Wait a moment, then try importing the file again.',
        );
      }
      await experience.importPresetFiles(toFileList(target));
      emit();
    },

    async exportUserPresets(): Promise<number> {
      return (await experience?.exportUserPresets()) ?? 0;
    },
    exportPreset() {
      experience?.exportPreset();
    },

    async getOriginalPresetSource(): Promise<string | null> {
      return (await experience?.getOriginalPresetSource()) ?? null;
    },

    async duplicatePreset() {
      await experience?.duplicatePreset();
      emit();
    },

    async deleteActivePreset() {
      await experience?.deleteActivePreset();
      emit();
    },

    getSnapshot() {
      return lastSnapshot;
    },

    /** Frame-fresh audio levels; null before the engine mounts. */
    getAudioLevels() {
      return experience?.getAudioLevels() ?? null;
    },

    getDiagnostics() {
      return {
        snapshot: lastSnapshot,
        runtime:
          typeof window !== 'undefined'
            ? (window.stimState?.getDebugSnapshot('milkdrop') ?? null)
            : null,
      };
    },

    subscribe(listener: (snapshot: EngineSnapshot) => void) {
      subscribers.add(listener);
      listener(lastSnapshot);
      return () => {
        subscribers.delete(listener);
      };
    },
  };
}
