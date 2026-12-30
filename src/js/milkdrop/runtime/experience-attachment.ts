import { betweenFrames } from '../../core/frame-drawn.ts';
import { getCachedRendererCapabilities } from '../../core/renderer-capabilities.ts';
import { createAdaptiveQualityController } from '../../core/services/adaptive-quality-controller.ts';
import type { ToyRuntimeInstance } from '../../core/toy-runtime';
import { getPerformanceOverrideParams } from '../../core/url-params.ts';
import { createMilkdropRendererAdapter } from '../renderer-adapter-factory.ts';
import type { MilkdropRendererAdapter } from '../renderer-types';
import type { MilkdropCompiledPreset, MilkdropFrameState } from '../types';
import {
  getOverriddenMilkdropWebGpuOptimizationFlags,
  type MilkdropWebGpuOptimizationFlags,
  resolveMilkdropWebGpuOptimizationFlagsForBackend,
} from '../webgpu-optimization-flags.ts';
import { describeWebglFallback } from './backend-fallback.ts';

export function createMilkdropExperienceAttachmentController({
  lifetime,
  getRuntime,
  setRuntime,
  getAdapter,
  setAdapter,
  activeCompiled,
  setActiveBackend,
  setDocumentActiveBackend,
  vm,
  disposePostprocessingPipeline,
  capturedVideoOverlay,
  createAdaptiveController,
  setAdaptiveQualityController,
  setAdaptiveQualityUnsubscribe,
  setAdaptiveQualityState,
  updateAgentDebugSnapshot,
  shouldFallbackToWebgl,
  triggerWebglFallback,
  scheduleCatalogSync,
  emitChange,
  setOverlayStatus,
  webgpuOptimizationFlags,
}: {
  lifetime: {
    isActive: () => boolean;
    beginAttachment: () => number;
    isCurrentAttachment: (revision: number) => boolean;
  };
  getRuntime: () => ToyRuntimeInstance | null;
  setRuntime: (runtime: ToyRuntimeInstance | null) => void;
  getAdapter: () => MilkdropRendererAdapter | null;
  setAdapter: (adapter: MilkdropRendererAdapter | null) => void;
  activeCompiled: () => MilkdropCompiledPreset;
  setActiveBackend: (backend: 'webgl' | 'webgpu') => void;
  setDocumentActiveBackend: (backend: 'webgl' | 'webgpu') => void;
  vm: {
    setRenderBackend: (backend: 'webgl' | 'webgpu') => void;
    setWebGpuOptimizationFlags: (
      flags: MilkdropWebGpuOptimizationFlags,
    ) => void;
    setGpuDevice: (device: GPUDevice | null) => void;
  };
  disposePostprocessingPipeline: () => void;
  capturedVideoOverlay: {
    attach: (camera: ToyRuntimeInstance['toy']['camera']) => void;
  };
  createAdaptiveController?: typeof createAdaptiveQualityController;
  setAdaptiveQualityController: (
    controller: ReturnType<typeof createAdaptiveQualityController> | null,
  ) => void;
  setAdaptiveQualityUnsubscribe: (unsubscribe: (() => void) | null) => void;
  setAdaptiveQualityState: (state: unknown) => void;
  updateAgentDebugSnapshot: (
    force?: boolean,
    renderFrameStateOverride?: MilkdropFrameState | null,
  ) => void;
  shouldFallbackToWebgl: (
    compiled: MilkdropCompiledPreset,
    backend: 'webgl' | 'webgpu',
    flags: MilkdropWebGpuOptimizationFlags,
  ) => boolean;
  /** True when the page is reloading into WebGL; false leaves attachment to
   * build its adapter on the backend it already has. */
  triggerWebglFallback: (args: {
    presetId: string;
    reason: string;
    backend?: 'webgl' | 'webgpu';
  }) => boolean;
  scheduleCatalogSync: () => void;
  emitChange: () => void;
  setOverlayStatus: (message: string) => void;
  webgpuOptimizationFlags: MilkdropWebGpuOptimizationFlags;
}) {
  const resolveAdaptiveQualityController =
    createAdaptiveController ?? createAdaptiveQualityController;

  return {
    attachRuntime(nextRuntime: ToyRuntimeInstance) {
      if (!lifetime.isActive()) {
        return;
      }
      setRuntime(nextRuntime);
      const attachmentRevision = lifetime.beginAttachment();
      nextRuntime.toy.rendererReady.then(async (handle) => {
        if (
          !lifetime.isCurrentAttachment(attachmentRevision) ||
          getRuntime() !== nextRuntime
        ) {
          return;
        }
        const nextBackend = handle?.backend === 'webgpu' ? 'webgpu' : 'webgl';
        const effectiveOptimizationFlags =
          resolveMilkdropWebGpuOptimizationFlagsForBackend(
            webgpuOptimizationFlags,
            nextBackend,
          );
        const compiled = activeCompiled();
        if (
          nextBackend === 'webgpu' &&
          shouldFallbackToWebgl(
            compiled,
            nextBackend,
            effectiveOptimizationFlags,
          ) &&
          triggerWebglFallback({
            presetId: compiled.source.id,
            reason: describeWebglFallback(compiled),
            backend: nextBackend,
          })
        ) {
          return;
        }
        const nextAdapter =
          nextBackend === 'webgpu'
            ? await createMilkdropRendererAdapter({
                scene: nextRuntime.toy.scene,
                camera: nextRuntime.toy.camera,
                renderer: handle?.renderer,
                backend: 'webgpu',
                preset: compiled,
                webgpuOptimizationFlags: effectiveOptimizationFlags,
              })
            : createMilkdropRendererAdapter({
                scene: nextRuntime.toy.scene,
                camera: nextRuntime.toy.camera,
                renderer: handle?.renderer,
                backend: 'webgl',
                preset: compiled,
                fallbackCustomWaves: true,
                webgpuOptimizationFlags: effectiveOptimizationFlags,
              });
        if (
          !lifetime.isCurrentAttachment(attachmentRevision) ||
          getRuntime() !== nextRuntime
        ) {
          nextAdapter.dispose();
          return;
        }
        setActiveBackend(nextBackend);
        setDocumentActiveBackend(nextBackend);
        vm.setWebGpuOptimizationFlags(effectiveOptimizationFlags);
        vm.setRenderBackend(nextBackend);
        vm.setGpuDevice(
          nextBackend === 'webgpu' ? (handle?.info.device ?? null) : null,
        );
        disposePostprocessingPipeline();
        getAdapter()?.dispose();
        capturedVideoOverlay.attach(nextRuntime.toy.camera);
        setAdapter(nextAdapter);
        nextAdapter.attach();
        // The adapter was built with the activeCompiled snapshot taken when
        // rendererReady resolved. A preset requested at startup (e.g. the
        // ?preset= URL) can apply to the VM during the async WebGPU adapter
        // creation, before setAdapter above — that apply skips adapter.setPreset
        // (getAdapter() is still null), so the adapter would render the loaded
        // preset against the stale first-run descriptor plan. Re-sync the
        // adapter with the current active compiled preset now that it's wired.
        const attachedCompiled = activeCompiled();
        if (attachedCompiled !== compiled) {
          nextAdapter.setPreset(attachedCompiled);
        }
        setAdaptiveQualityUnsubscribe(null);
        const adaptiveQualityController = resolveAdaptiveQualityController({
          backend: nextBackend,
          capabilities:
            nextBackend === 'webgpu'
              ? (getCachedRendererCapabilities()?.webgpu ?? null)
              : null,
          lockedQualityStep:
            getPerformanceOverrideParams().lockedQualityStep ?? null,
          nativeResolution:
            getPerformanceOverrideParams().nativeResolution ?? false,
        });
        setAdaptiveQualityController(adaptiveQualityController);
        const overriddenWebGpuOptimizationFlags =
          nextBackend === 'webgpu'
            ? getOverriddenMilkdropWebGpuOptimizationFlags(
                effectiveOptimizationFlags,
                nextBackend,
              )
            : [];
        if (overriddenWebGpuOptimizationFlags.length) {
          setOverlayStatus(
            `WebGPU rollout flags active: ${overriddenWebGpuOptimizationFlags
              .map(({ flag, enabled }) => `${flag} ${enabled ? 'on' : 'off'}`)
              .join(', ')}.`,
          );
        }
        setAdaptiveQualityUnsubscribe(
          adaptiveQualityController.subscribe((state) => {
            setAdaptiveQualityState(state);
            betweenFrames(() => {
              if (getRuntime() !== nextRuntime) return;
              nextRuntime.toy.updateRendererSettings({
                adaptiveRenderScaleMultiplier: state.renderScaleMultiplier,
                adaptiveMaxPixelRatioMultiplier: state.maxPixelRatioMultiplier,
                adaptiveDensityMultiplier: state.densityMultiplier,
              });
              nextAdapter.setAdaptiveQuality?.({
                feedbackResolutionMultiplier:
                  state.feedbackResolutionMultiplier,
              });
            });
            updateAgentDebugSnapshot(true);
          }),
        );
        const attached = activeCompiled();
        if (
          shouldFallbackToWebgl(
            attached,
            nextBackend,
            effectiveOptimizationFlags,
          ) &&
          triggerWebglFallback({
            presetId: attached.source.id,
            reason: describeWebglFallback(attached),
            backend: nextBackend,
          })
        ) {
          return;
        }
        if (
          !lifetime.isCurrentAttachment(attachmentRevision) ||
          getRuntime() !== nextRuntime
        ) {
          return;
        }
        scheduleCatalogSync();
        emitChange();
      });
    },
  };
}
