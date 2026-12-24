/**
 * Experience Frame Loop Driver — drives the continuous animation render loop for MilkDrop playback,
 * orchestrating VM simulation steps, GPU phase timings, postprocessing passes, and video capture.
 */

import { isHiddenTabSuspendingFrames } from '../../core/hidden-tab-policy.ts';
import {
  createMilkdropPostprocessingComposer,
  type PostprocessingPipeline,
  resolveWebGLRenderer,
  shouldRenderMilkdropPostprocessing,
} from '../../core/postprocessing.ts';
import {
  getAdaptiveFrameCapHz,
  getPowerSavingFrameCapHz,
  setAdaptiveFrameCapHz,
} from '../../core/power-state.ts';
import type { AdaptiveQualityState } from '../../core/services/adaptive-quality-controller.ts';
import { isMilkdropCapturedVideoReady } from '../../core/services/captured-video-texture.ts';
import { createGpuRenderTimingSampler } from '../../core/services/gpu-render-timing.ts';
import {
  GUIDED_BREATHING_MIN_PRESET_DWELL_MS,
  getGuidedBreathing,
  guidedBreathingExpansion,
} from '../../core/services/guided-breathing.ts';
import { notePresetFrame } from '../../core/services/preset-telemetry.ts';
import {
  calculateBreathingLFO,
  getSensoryTranslationService,
} from '../../core/services/sensory-translation.ts';
import type {
  ToyRuntimeFrame,
  ToyRuntimeInstance,
} from '../../core/toy-runtime';
import {
  type OutputConversionRenderer,
  renderWithoutOutputConversion,
} from '../output-conversion-passthrough.ts';
import type {
  MilkdropBlendState,
  MilkdropCapturedVideoReactiveState,
  MilkdropFrameState,
  MilkdropRuntimeSignals,
} from '../types';
import { hasVariableListeners, publishVariables } from '../variable-probe.ts';
import type {
  MilkdropBeatClock,
  MilkdropBeatClockSnapshot,
} from './beat-clock.ts';
import { applyMilkdropCapturedVideoFrameState } from './captured-video-frame.ts';
import {
  type CapturedVideoSignals,
  updateCapturedVideoReactivityIfReady,
} from './captured-video-reactivity.ts';
import { createMilkdropEnhancedEffectsPolicy } from './enhanced-effects-policy.ts';
import { createFrameFailureWatchdog } from './frame-failure-watchdog';
import {
  applyMilkdropInteractionResponse,
  buildMilkdropInputSignalOverrides,
  getMilkdropDetailScale,
} from './interaction-response.ts';
import {
  AUTO_ADVANCE_TEMPO_CONFIDENCE,
  createAutoAdvanceGate,
  createRenderFrameStateBuilder,
  shouldAutoAdvancePreset,
  shouldPrepareNextPreset,
} from './lifecycle.ts';
import {
  applyBreathingExpansion,
  applyMotionDampening,
  applyPredictabilitySmoothing,
} from './motion-dampener.ts';
import { estimateFrameBlendWorkload, MAX_BLEND_WORKLOAD } from './session.ts';
import type { MilkdropTraceRecorder } from './trace-recorder.ts';
import type { MilkdropTransitionController } from './transition-controller.ts';

/**
 * Paints the MilkDrop scene straight to the canvas for presets that need no
 * feedback chain. MilkDrop colours are display-referred, so the renderer's
 * output tone mapping and colour encode have to stay off here exactly as they
 * do in the feedback manager's present pass — three's WebGPU renderer applies
 * both to every canvas-target render regardless of material flags.
 */
function renderMilkdropSceneDirect(runtime: {
  toy: { renderer: unknown; render: () => void };
}) {
  renderWithoutOutputConversion(
    runtime.toy.renderer as OutputConversionRenderer | null,
    () => {
      runtime.toy.render();
    },
  );
}

export function createMilkdropExperienceFrameLoop({
  getRuntime,
  getAdapter,
  getActiveBackend,
  setCurrentFrameState,
  transitionController,
  getBlendDuration,
  getTransitionMode,
  getAutoplay,
  getLastPresetSwitchAt,
  updateAgentDebugSnapshot,
  agentModeEnabled,
  quality,
  vm,
  signalTracker,
  capturedVideoReactivityTracker,
  navigation,
  catalogCoordinator,
  performanceTracker,
  getAdaptiveQualityController,
  lowQualityPostOverride,
  mergedSignals,
  getPostprocessingPipeline,
  setPostprocessingPipeline,
  capturedVideoOverlay,
  getFreezeFrame,
  getMotionScale,
  traceRecorder,
  beatClock,
  noteTempo,
  noteFramePresented,
  liveBlend,
  onPresetStalled,
  onGuidedBreathingStart,
}: {
  getRuntime: () => ToyRuntimeInstance | null;
  getAdapter: () => {
    render: (args: {
      frameState: MilkdropFrameState;
      blendState: MilkdropBlendState | null;
      resetHistory?: boolean;
    }) => boolean;
    setTransitionBlend?: (alpha: number) => void;
    isPresetPresentable?: () => boolean;
  } | null;
  getActiveBackend: () => 'webgl' | 'webgpu';
  setCurrentFrameState: (frameState: MilkdropFrameState | null) => void;
  transitionController: MilkdropTransitionController;
  getBlendDuration: () => number;
  getTransitionMode: () => 'blend' | 'cut';
  getAutoplay: () => boolean;
  getLastPresetSwitchAt: () => number;
  updateAgentDebugSnapshot: (
    force?: boolean,
    renderFrameStateOverride?: MilkdropFrameState | null,
  ) => void;
  agentModeEnabled: boolean;
  quality: {
    activeQuality: {
      id: string;
      particleScale?: number;
    };
  };
  /**
   * The outgoing side of a live crossfade, while one runs: its VM, and how
   * to end it once the transition settles. See runtime.ts.
   */
  liveBlend?: {
    getOutgoingVm: () => {
      step: (signals: MilkdropRuntimeSignals) => MilkdropFrameState;
      setDetailScale: (value: number) => void;
    } | null;
    end: () => void;
  };
  /** Called when a preset's failure streak triggers recovery. */
  onPresetStalled?: () => void;
  /**
   * Called on the first frame of each paced-breathing session (#1625), so
   * the runtime can move a preset outside the calm set onto one inside it.
   */
  onGuidedBreathingStart?: () => void;
  vm: {
    setDetailScale: (value: number) => void;
    step: (signals: MilkdropRuntimeSignals) => MilkdropFrameState;
    /** Re-runs per-frame init and restores base state — see the resetHistory
     * branch in the frame loop. */
    reset: () => void;
    /** False while a worker init is in flight; the loop skips the frame. */
    isReady?: () => boolean;
    /** The variables the preset's equations own, for the Inspect tab. */
    getInspectableVariables: () => Record<string, number>;
  };
  signalTracker: {
    update: (args: {
      time: number;
      deltaMs: number;
      analyser: ToyRuntimeFrame['analyser'];
      frequencyData: Uint8Array;
      waveformData: Uint8Array;
      target?: Partial<MilkdropRuntimeSignals>;
      relationshipLock?: boolean;
      bandOverride?: { bass: number; mid: number; treble: number };
    }) => Partial<MilkdropRuntimeSignals>;
    /** Clears smoothing and beat history; see the resetHistory branch. */
    reset: () => void;
  };
  capturedVideoReactivityTracker: {
    update: (args: {
      signals: CapturedVideoSignals;
    }) => MilkdropCapturedVideoReactiveState;
  };
  navigation: {
    selectRandomPreset: () => Promise<void>;
    prepareNextRandomPreset: () => void;
  };
  catalogCoordinator: {
    getCatalogEntries: () => unknown[];
  };
  performanceTracker: {
    recordFrame: (args: {
      frameMs: number;
      simulationMs: number;
      renderMs: number;
    }) => void;
  };
  getAdaptiveQualityController: () => {
    recordFrame: (args: {
      frameMs: number;
      cadenceMs?: number;
      gpuMs?: number;
      phases: {
        simulationMs: number;
        renderMs: number;
      };
    }) => Pick<
      AdaptiveQualityState,
      'qualityStepId' | 'renderScaleMultiplier' | 'frameCapHz'
    >;
  } | null;
  lowQualityPostOverride: {
    shaderEnabled: boolean;
    videoEchoEnabled: boolean;
  };
  mergedSignals: Partial<MilkdropRuntimeSignals>;
  getPostprocessingPipeline: () => PostprocessingPipeline | null;
  setPostprocessingPipeline: (pipeline: PostprocessingPipeline | null) => void;
  capturedVideoOverlay: {
    update: (args: {
      camera: ToyRuntimeInstance['toy']['camera'];
      reactivity: MilkdropCapturedVideoReactiveState;
    }) => void;
  };
  getFreezeFrame: () => boolean;
  /** Comfort preference, 0–1; below 1 the frame's motion is scaled toward rest. */
  getMotionScale: () => number;
  /** Agent-mode live trace capture; absent outside agent mode. */
  traceRecorder?: MilkdropTraceRecorder | null;
  /** Tempo/bar tracking. Owned by the runtime so its snapshot can publish
   * tempo without reaching into the frame loop. */
  beatClock: MilkdropBeatClock;
  /** Hears the beat clock's state every frame, so the runtime can publish a
   * tempo change without rebuilding its snapshot each frame. */
  noteTempo?: (beat: MilkdropBeatClockSnapshot) => void;
  /** Called after each frame the adapter rendered, for state the adapter
   * only knows once a frame has gone through it. */
  noteFramePresented?: () => void;
}) {
  let blendWorkloadFrameState: MilkdropFrameState | null = null;
  /** True while an autoplay advance is between trigger and transition. */
  let autoAdvanceInFlight = false;
  const frameFailureWatchdog = createFrameFailureWatchdog();
  const autoAdvanceGate = createAutoAdvanceGate();
  const buildRenderFrameState = createRenderFrameStateBuilder();
  const applyMilkdropEnhancedEffectsPolicy =
    createMilkdropEnhancedEffectsPolicy();
  let lastAdaptiveQualityStepId: AdaptiveQualityState['qualityStepId'] | null =
    null;
  const gpuRenderTimingSampler = createGpuRenderTimingSampler();
  // `signals.beat` is a level, not an edge: it holds at 1 for as long as the
  // tracker considers the frame a beat, so feeding it straight to the clock
  // would count one kick several times and halve the estimated interval.
  let beatWasHigh = false;
  // The breathing session seen on the last frame, so its first frame can be
  // told apart from the rest.
  let lastGuidedBreathing: ReturnType<typeof getGuidedBreathing> = null;
  const getCurrentFrameWorkload = () =>
    estimateFrameBlendWorkload(blendWorkloadFrameState);

  const disposePostprocessingPipeline = () => {
    getPostprocessingPipeline()?.dispose();
    setPostprocessingPipeline(null);
  };

  return {
    /** True while an autoplay advance is waiting for a musical landing. */
    isAutoAdvanceArmed: () => autoAdvanceGate.isArmed(),
    update(
      frame: ToyRuntimeFrame,
      options?: {
        signalOverrides?: Partial<MilkdropRuntimeSignals>;
      },
    ) {
      const runtime = getRuntime();
      const adapter = getAdapter();
      if (!runtime || !adapter) {
        return;
      }

      // Hidden tabs skip frames to spare the GPU unless agent mode, PiP, or live
      // performance mode says otherwise; see core/hidden-tab-policy.ts, which
      // also feeds __stims_agent.getState().renderingSuspended.
      if (isHiddenTabSuspendingFrames()) {
        setCurrentFrameState(null);
        return;
      }

      if (getFreezeFrame()) {
        return;
      }

      // One crashing preset must not leave a frozen canvas: a throw anywhere
      // in the VM step or render path skips the frame, and a sustained
      // failure streak advances to another preset.
      try {
        const now = frame.realTimeMs;
        const frameStartAt = now;
        const activeBackend = getActiveBackend();
        const detailScale = getMilkdropDetailScale({
          backend: activeBackend,
          particleScale: quality.activeQuality.particleScale,
          particleBudget: frame.performance.particleBudget,
          shaderQuality: frame.performance.shaderQuality,
        });
        // Adaptive quality scales the CPU-side detail (mesh/wave/particle) on
        // every backend: the VM transform loop is the same single-threaded
        // cost whether WebGL or WebGPU rasterizes it.
        const adaptiveDensityMultiplier =
          runtime.toy.rendererInfo?.adaptiveDensityMultiplier ?? 1;
        vm.setDetailScale(detailScale * adaptiveDensityMultiplier);
        // Fading-out preset detail is scaled down (75%) so stepping two VMs
        // concurrently during a live crossfade does not double geometry load.
        liveBlend
          ?.getOutgoingVm()
          ?.setDetailScale(detailScale * adaptiveDensityMultiplier * 0.75);
        if (frame.resetHistory) {
          // A clean start has no outgoing preset to carry: a live blend's
          // second VM would bring its evolved state into the capture.
          liveBlend?.end();
          // A deterministic capture asked for a clean start. Clearing the GPU
          // feedback chain alone is not one: the VM's per-frame state — q/t
          // registers, per-frame accumulators, megabuf — carries the previous
          // pump's evolution, so two pumps with identical inputs rendered
          // different pictures. Measured on krash (whose feedback loop
          // amplifies any difference): three consecutive
          // `renderFrames({ startTime: 0 })` pumps came back at mean
          // luminance 2.4, 90.2, 167.9. With the VM re-initialised they
          // repeat exactly. This is also what made capture results bimodal —
          // the transition-settle loop racily pre-pumps frames, so whether
          // the main pump started from a virgin VM was a coin flip.
          vm.reset();
          // The audio side carries history too: attenuated bands, running
          // averages and the beat tracker are smoothed over seconds, so the
          // same synthetic audio produced different bass/treb and beats on
          // every pump that followed another one.
          signalTracker.reset();
          beatWasHigh = false;
        }
        signalTracker.update({
          time: frame.time,
          deltaMs: frame.deltaMs,
          analyser: frame.analyser,
          frequencyData: frame.frequencyData,
          waveformData: frame.waveformData,
          target: mergedSignals,
          relationshipLock: frame.relationshipLock,
          bandOverride: frame.bandOverride,
        });
        mergedSignals.aspect =
          frame.toy.viewportWidth / Math.max(1, frame.toy.viewportHeight);
        mergedSignals.pixelsx = frame.toy.viewportWidth;
        mergedSignals.pixelsy = frame.toy.viewportHeight;
        buildMilkdropInputSignalOverrides(frame.input, mergedSignals);
        if (options?.signalOverrides) {
          Object.assign(mergedSignals, options.signalOverrides);
        }
        const signals = mergedSignals as MilkdropRuntimeSignals;
        const capturedVideoReady = isMilkdropCapturedVideoReady();
        const capturedVideoReactivity = updateCapturedVideoReactivityIfReady(
          capturedVideoReady,
          capturedVideoReactivityTracker,
          signals,
        );

        const beatIsHigh = (signals.beat ?? 0) >= 1;
        const detectedBeat = beatIsHigh && !beatWasHigh;
        beatWasHigh = beatIsHigh;
        if (detectedBeat) {
          beatClock.noteBeat(frameStartAt);
        }
        // A tapped or clocked tempo puts the beats on its own grid; the
        // detected onset only counts when nobody has set one.
        const beatEdge = beatClock.frameBeat(frameStartAt, detectedBeat);
        const beatSnapshot = beatClock.snapshot(frameStartAt);
        noteTempo?.(beatSnapshot);

        const guidedBreathing = getGuidedBreathing();
        if (guidedBreathing && guidedBreathing !== lastGuidedBreathing) {
          onGuidedBreathingStart?.();
        }
        lastGuidedBreathing = guidedBreathing;
        const autoAdvanceArgs = {
          autoplay: getAutoplay(),
          catalogSize: catalogCoordinator.getCatalogEntries().length,
          now: frameStartAt,
          lastPresetSwitchAt: getLastPresetSwitchAt(),
          blendDuration: getBlendDuration(),
          minDwellMs: guidedBreathing
            ? GUIDED_BREATHING_MIN_PRESET_DWELL_MS
            : 0,
        };
        // The dwell predicate only arms the advance now; the gate decides
        // which frame it actually lands on, so cuts fall on the music.
        const autoAdvanceDue = autoAdvanceGate.update({
          due: shouldAutoAdvancePreset(autoAdvanceArgs),
          now: frameStartAt,
          beat: beatEdge,
          downbeat: beatClock.isDownbeat(frameStartAt),
          tempoConfident:
            beatSnapshot.confidence >= AUTO_ADVANCE_TEMPO_CONFIDENCE,
        });
        if (!autoAdvanceInFlight && autoAdvanceDue) {
          // In-flight latch: lastPresetSwitchAt only moves once the switch
          // reaches beginPresetTransition (after fetch + compile), so without
          // it this branch fired selectRandomPreset on EVERY frame of that
          // window — a stampede of superseded fetch+compiles in which the
          // last random roll won, throwing away the planned, prefetched pick.
          autoAdvanceInFlight = true;
          void navigation
            .selectRandomPreset()
            .catch(() => {})
            .finally(() => {
              autoAdvanceInFlight = false;
            });
        } else if (shouldPrepareNextPreset(autoAdvanceArgs)) {
          // Idempotent: the controller keeps its planned pick until the
          // advance consumes it, so hitting this every frame in the lead
          // window costs two comparisons.
          navigation.prepareNextRandomPreset();
        }

        // A worker init is in flight (Phase 1b): keep the last presented
        // frame rather than stepping a VM whose init has not landed yet.
        if (vm.isReady?.() === false) {
          return;
        }
        const rawFrameState = vm.step(signals);
        // Capture before the interaction response: replay re-runs vm.step
        // only, and the response mutates the frame state in place. Gated on
        // isRecording() so agent-mode sessions build this args object only
        // while a capture is actually running, not on every frame it exists.
        if (traceRecorder?.isRecording()) {
          traceRecorder.recordFrame({
            time: frame.time,
            deltaMs: frame.deltaMs,
            frequencyData: frame.frequencyData,
            waveformData: frame.waveformData,
            signals,
            frameState: rawFrameState,
            detailScale: detailScale * adaptiveDensityMultiplier,
          });
        }
        // A guided breathing session (#1625) sets the swell on its own clock,
        // so the guide's bar and the picture turn together; otherwise the
        // Breathing pulse dial does.
        const breathingExpansion =
          guidedBreathingExpansion(now) ??
          calculateBreathingLFO(
            frame.time ?? 0,
            getSensoryTranslationService().getKnobs().breathingCadenceSeconds,
          );
        // After the interaction response, so a viewer's own drag or pinch
        // is dampened by the same amount as the preset's motion.
        const currentFrameState = applyMotionDampening(
          applyBreathingExpansion(
            applyPredictabilitySmoothing(
              applyMilkdropInteractionResponse(
                rawFrameState,
                frame.input,
                activeBackend,
              ),
              getSensoryTranslationService().getKnobs().predictability,
              frame.deltaMs,
            ),
            breathingExpansion,
          ),
          getMotionScale(),
        );
        setCurrentFrameState(currentFrameState);
        blendWorkloadFrameState = currentFrameState;
        // Per-frame gates stay with the caller (they read live quality and
        // workload); the controller owns the clock, so a gated frame
        // suspends the blend instead of letting wall time race past it.
        // A hand-driven crossfade is a gesture the user is actively making,
        // so the transition-mode preference does not gate it — they asked for
        // this fade explicitly. The quality and workload gates still apply:
        // those are about whether the machine can draw two layers right now.
        const canBlendThisFrame =
          (getTransitionMode() === 'blend' ||
            transitionController.getPhase() === 'manual') &&
          frame.performance.shaderQuality !== 'low' &&
          getCurrentFrameWorkload() < MAX_BLEND_WORKLOAD;
        let activeBlendState = transitionController.tick({
          now: frameStartAt,
          canBlendThisFrame,
          presentable: adapter.isPresetPresentable?.() ?? true,
        });

        // A live crossfade keeps stepping the outgoing preset on its own VM,
        // with the same signals, through the same render-state policy, and
        // hands that frame to the blend in place of the frozen one. It ends
        // with the transition; a gated frame skips it, holding the outgoing
        // preset where it was until the blend resumes.
        // The step from the previous frame's report: a frame late is fine
        // for an effect that switches once when the step changes.
        const adaptiveQualityStepId = lastAdaptiveQualityStepId;
        const outgoingVm = liveBlend?.getOutgoingVm() ?? null;
        if (outgoingVm) {
          if (transitionController.getPhase() === 'idle') {
            liveBlend?.end();
          } else if (activeBlendState?.mode === 'gpu') {
            const outgoingFrame = applyMilkdropEnhancedEffectsPolicy({
              frameState: buildRenderFrameState({
                frameState: applyMotionDampening(
                  applyBreathingExpansion(
                    applyPredictabilitySmoothing(
                      applyMilkdropInteractionResponse(
                        outgoingVm.step(signals),
                        frame.input,
                        activeBackend,
                      ),
                      getSensoryTranslationService().getKnobs().predictability,
                      frame.deltaMs,
                    ),
                    breathingExpansion,
                  ),
                  getMotionScale(),
                ),
                shaderQuality: frame.performance.shaderQuality,
                lowQualityPostOverride,
              }),
              shaderQuality: frame.performance.shaderQuality,
              qualityPresetId: quality.activeQuality.id,
              qualityStepId: adaptiveQualityStepId,
            });
            activeBlendState = {
              ...activeBlendState,
              previousFrame: outgoingFrame,
            };
          }
        }

        const renderFrameState = applyMilkdropEnhancedEffectsPolicy({
          frameState: buildRenderFrameState({
            frameState: applyMilkdropCapturedVideoFrameState({
              frameState: currentFrameState,
              capturedVideoReady,
              reactivity: capturedVideoReactivity,
            }),
            shaderQuality: frame.performance.shaderQuality,
            lowQualityPostOverride,
          }),
          shaderQuality: frame.performance.shaderQuality,
          qualityPresetId: quality.activeQuality.id,
          qualityStepId: adaptiveQualityStepId,
        });
        if (agentModeEnabled) {
          updateAgentDebugSnapshot(false, renderFrameState);
        }
        // Editor Inspect tab: every mode, free when nobody is listening.
        if (hasVariableListeners()) {
          publishVariables(
            vm.getInspectableVariables(),
            renderFrameState.signals,
          );
        }
        if (capturedVideoReady) {
          capturedVideoOverlay.update({
            camera: runtime.toy.camera,
            reactivity: capturedVideoReactivity,
          });
        }

        const renderStartAt = performance.now();
        if (activeBlendState) {
          adapter.setTransitionBlend?.(activeBlendState.alpha);
        } else {
          adapter.setTransitionBlend?.(0);
        }
        const adapterPresentedFrame = adapter.render({
          frameState: renderFrameState,
          blendState: activeBlendState,
          resetHistory: frame.resetHistory,
        });
        noteFramePresented?.();
        if (!adapterPresentedFrame) {
          if (
            activeBackend === 'webgpu' &&
            renderFrameState.post.shaderEnabled
          ) {
            disposePostprocessingPipeline();
          } else {
            const profile = renderFrameState.post.postprocessingProfile ?? null;
            const webglRenderer = resolveWebGLRenderer(
              activeBackend,
              runtime.toy.renderer,
            );

            if (
              profile &&
              shouldRenderMilkdropPostprocessing({
                backend: activeBackend,
                renderer: runtime.toy.renderer,
                profile,
              }) &&
              webglRenderer
            ) {
              let postprocessingPipeline = getPostprocessingPipeline();
              if (!postprocessingPipeline) {
                postprocessingPipeline = createMilkdropPostprocessingComposer({
                  renderer: webglRenderer,
                  scene: runtime.toy.scene,
                  camera: runtime.toy.camera,
                  profile,
                });
                setPostprocessingPipeline(postprocessingPipeline);
              } else {
                postprocessingPipeline.applyProfile(profile);
              }

              if (postprocessingPipeline) {
                postprocessingPipeline.updateSize();
                postprocessingPipeline.render();
              } else {
                renderMilkdropSceneDirect(runtime);
              }
            } else {
              disposePostprocessingPipeline();
              renderMilkdropSceneDirect(runtime);
            }
          }
        } else {
          disposePostprocessingPipeline();
        }
        const frameEndAt = performance.now();
        const simulationMs = renderStartAt - frameStartAt;
        const renderMs = frameEndAt - renderStartAt;
        performanceTracker.recordFrame({
          frameMs: frameEndAt - frameStartAt,
          simulationMs,
          renderMs,
        });
        const gpuMs = gpuRenderTimingSampler.sample(runtime.toy.renderer);
        // Cadence is evidence the GPU is falling behind only when nothing is
        // deliberately slowing it down. Under a power-saver cap the wider
        // gap between frames is the whole point, and reporting it would read
        // as pressure and walk quality down for a problem that isn't there.
        // `frameMs` and the phase timings still measure real work, so genuine
        // overload is still caught.
        const cadenceMs =
          getPowerSavingFrameCapHz() === null &&
          getAdaptiveFrameCapHz() === null
            ? frame.deltaMs
            : undefined;
        const qualityState = getAdaptiveQualityController()?.recordFrame({
          frameMs: frameEndAt - frameStartAt,
          cadenceMs,
          gpuMs,
          phases: { simulationMs, renderMs },
        });
        setAdaptiveFrameCapHz(qualityState?.frameCapHz ?? null);
        lastAdaptiveQualityStepId = qualityState?.qualityStepId ?? null;
        notePresetFrame(frame.deltaMs, {
          simulationMs,
          renderMs,
          gpuMs,
          cadenceMs,
          qualityStep: qualityState?.qualityStepId,
          renderScale: qualityState?.renderScaleMultiplier,
        });
        frameFailureWatchdog.recordSuccess();
      } catch (error) {
        const { verdict, log } = frameFailureWatchdog.recordFailure();
        if (log) {
          console.warn(
            verdict === 'recover'
              ? '[milkdrop] Preset kept failing; selecting another preset.'
              : '[milkdrop] Frame update failed; skipping frame.',
            error,
          );
        }
        if (verdict === 'recover') {
          onPresetStalled?.();
          void navigation.selectRandomPreset();
        }
      }
    },
  };
}
