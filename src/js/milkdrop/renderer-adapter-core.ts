/**
 * Backend-independent drawing logic shared by the WebGL and WebGPU adapters.
 *
 * Holds the parts of a frame that do not depend on which graphics API is
 * active: building geometry for warp mesh, waves, shapes and borders from VM
 * state, managing the Three.js object graph, and disposing GPU resources on
 * teardown. `renderer-adapter-webgl.ts` and `renderer-adapter-webgpu.ts` supply
 * the API-specific pieces around it.
 *
 * Anything added here runs on both backends, which is the reason to prefer it
 * over a per-backend file — the two paths are required to agree pixel-for-pixel
 * and every duplicated implementation is a chance for them to drift. Verify
 * changes with `bun run lab:gpu-differential` rather than by eye; divergence is
 * usually subtle enough to survive a visual check.
 */
import type { Camera, Scene, ShaderMaterial, Texture } from 'three';
import {
  BufferGeometry,
  Group,
  type Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  Vector2,
} from 'three';
import { SharedAudioGpuTextureManager } from '../core/audio-gpu-texture.ts';
import { getDeviceTier } from '../core/device-profile.ts';
import { disposeGeometry, disposeMaterial } from '../utils/three/three-dispose';
import {
  type MilkdropBackendBehavior,
  WEBGL_MILKDROP_BACKEND_BEHAVIOR,
  WEBGPU_MILKDROP_BACKEND_BEHAVIOR,
} from './backend-behavior';
import { createMilkdropRendererAdapterSceneOwner } from './renderer-adapter-scene.tsx';
import {
  applyBlendModeToGroup,
  BACKGROUND_GEOMETRY,
  clearGroup,
  disposeObject,
  ensureGeometryPositions,
  getBorderLinePositions,
  getMilkdropLayerRenderOrder,
  getMilkdropPassRenderOrder,
  getShaderSampleDimensionId,
  getShaderTextureBlendModeId,
  getShaderTextureSourceId,
  getShapeFillFallbackColor,
  getUnitPolygonClosedLineGeometry,
  getUnitPolygonFillGeometry,
  getUnitPolygonOutlineGeometry,
  getWaveLinePositions,
  isFeedbackCapableRenderer,
  isSharedGeometry,
  lerpNumber,
  type MilkdropFeedbackManagerFactory,
  type MilkdropRendererAdapterConfig,
  type MilkdropRendererBatcher,
  markAlwaysOnscreen,
  type RendererLike,
  setMaterialColor,
  trimGroupChildren,
  withRenderOrder,
} from './renderer-adapter-shared';
import { createMilkdropStaticBundleGroup } from './renderer-bundles.ts';
import { resolveMilkdropRendererExecutionPlan } from './renderer-execution-plan.ts';
import {
  createBorderObject as createBorderObjectHelper,
  renderBorderGroup as renderBorderGroupHelper,
  syncBorderObject as syncBorderObjectHelper,
  updateBorderFill as updateBorderFillHelper,
  updateBorderLine as updateBorderLineHelper,
} from './renderer-helpers/border-renderer';
import {
  buildFeedbackCompositeState as buildFeedbackCompositeStateHelper,
  resolveFeedbackShaderPlan,
} from './renderer-helpers/feedback-composite';
import { renderMesh as renderMeshHelper } from './renderer-helpers/mesh-renderer';
import { renderMotionVectors as renderMotionVectorsHelper } from './renderer-helpers/motion-vector-renderer';
import { renderParticleFieldGroup as renderParticleFieldGroupHelper } from './renderer-helpers/particle-field-renderer';
import {
  syncInterpolatedProceduralCustomWaveObject,
  syncInterpolatedProceduralWaveObject,
  syncProceduralCustomWaveObject,
  syncProceduralWaveObject,
} from './renderer-helpers/procedural-wave-renderer';
import {
  createShapeObject as createShapeObjectHelper,
  renderShapeGroup as renderShapeGroupHelper,
  syncShapeFillMaterial as syncShapeFillMaterialHelper,
  syncShapeObject as syncShapeObjectHelper,
  syncShapeOutline as syncShapeOutlineHelper,
} from './renderer-helpers/shape-renderer';
import {
  renderLineVisualGroup as renderLineVisualGroupHelper,
  renderWaveGroup as renderWaveGroupHelper,
  syncLineObject as syncLineObjectHelper,
  syncWaveObject as syncWaveObjectHelper,
} from './renderer-helpers/wave-renderer';
import {
  getMilkdropShaderCompileDiagnostics,
  type MilkdropShaderCompileDiagnostic,
} from './shader-compile-diagnostics.ts';
import type {
  MilkdropAppliedShaderExecution,
  MilkdropBorderVisual,
  MilkdropColor,
  MilkdropCompiledPreset,
  MilkdropFeedbackCompositeState,
  MilkdropFeedbackManager,
  MilkdropGpuFieldProgramDescriptor,
  MilkdropGpuGeometryHints,
  MilkdropGpuInteractionTransform,
  MilkdropParticleFieldVisual,
  MilkdropPresetPipelineWarmupRequest,
  MilkdropProceduralCustomWaveVisual,
  MilkdropProceduralWaveVisual,
  MilkdropRendererAdapter,
  MilkdropRenderPayload,
  MilkdropShapeVisual,
  MilkdropWaveVisual,
  MilkdropWebGpuDescriptorPlan,
} from './types';
import {
  DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
  type MilkdropWebGpuOptimizationFlags,
} from './webgpu-optimization-flags';

export type {
  FeedbackBackendProfile,
  MilkdropBackendBehavior,
} from './backend-behavior';
export {
  getFeedbackBackendProfile,
  WEBGL_MILKDROP_BACKEND_BEHAVIOR,
  WEBGPU_MILKDROP_BACKEND_BEHAVIOR,
} from './backend-behavior';
export type {
  MilkdropRendererAdapterConfig,
  MilkdropRendererBatcher,
} from './renderer-adapter-shared';

const reusableInterpolatedShapes: MilkdropShapeVisual[] = [];
const reusableInterpolatedCustomWaves: {
  previous: import('./types').MilkdropProceduralCustomWaveVisual;
  current: import('./types').MilkdropProceduralCustomWaveVisual;
}[] = [];

/** Frozen empty lists: a lane with nothing to draw still has to be rendered so
 * it trims last frame's geometry instead of leaving it on screen. */
const EMPTY_PROCEDURAL_CUSTOM_WAVES: MilkdropProceduralCustomWaveVisual[] = [];
const EMPTY_INTERPOLATED_CUSTOM_WAVES: {
  previous: MilkdropProceduralCustomWaveVisual;
  current: MilkdropProceduralCustomWaveVisual;
}[] = [];

function lerpColorInto(
  out: MilkdropColor,
  previousColor: MilkdropColor,
  currentColor: MilkdropColor,
  mix: number,
  preservePreviousAlpha: boolean,
): MilkdropColor {
  out.r = lerpNumber(previousColor.r, currentColor.r, mix);
  out.g = lerpNumber(previousColor.g, currentColor.g, mix);
  out.b = lerpNumber(previousColor.b, currentColor.b, mix);
  if (previousColor.a !== undefined || currentColor.a !== undefined) {
    out.a = preservePreviousAlpha
      ? (previousColor.a ?? currentColor.a ?? 0)
      : lerpNumber(previousColor.a ?? 0, currentColor.a ?? 0, mix);
  }
  return out;
}

const reusableColors = {
  primary: { r: 0, g: 0, b: 0, a: 0 } as MilkdropColor,
  secondary: { r: 0, g: 0, b: 0, a: 0 } as MilkdropColor,
  border: { r: 0, g: 0, b: 0, a: 0 } as MilkdropColor,
};

function interpolateShapeVisualInto(
  out: MilkdropShapeVisual,
  previousShape: MilkdropShapeVisual,
  currentShape: MilkdropShapeVisual,
  mix: number,
): MilkdropShapeVisual {
  // Copy non-interpolated properties from currentShape, then override interpolated fields.
  out.key = currentShape.key;
  out.sides = currentShape.sides;
  out.blendMode = currentShape.blendMode;
  out.x = lerpNumber(previousShape.x, currentShape.x, mix);
  out.y = lerpNumber(previousShape.y, currentShape.y, mix);
  out.radius = lerpNumber(previousShape.radius, currentShape.radius, mix);
  out.rotation = lerpNumber(previousShape.rotation, currentShape.rotation, mix);
  out.textured = previousShape.textured || currentShape.textured;
  out.textureZoom = lerpNumber(
    previousShape.textureZoom,
    currentShape.textureZoom,
    mix,
  );
  out.textureAngle = lerpNumber(
    previousShape.textureAngle,
    currentShape.textureAngle,
    mix,
  );
  out.color = lerpColorInto(
    out.color ?? reusableColors.primary,
    previousShape.color,
    currentShape.color,
    mix,
    true,
  );
  out.secondaryColor =
    previousShape.secondaryColor || currentShape.secondaryColor
      ? lerpColorInto(
          out.secondaryColor ?? reusableColors.secondary,
          previousShape.secondaryColor ?? previousShape.color,
          currentShape.secondaryColor ?? currentShape.color,
          mix,
          true,
        )
      : null;
  out.borderColor = lerpColorInto(
    out.borderColor ?? reusableColors.border,
    previousShape.borderColor,
    currentShape.borderColor,
    mix,
    true,
  );
  out.additive = previousShape.additive || currentShape.additive;
  out.thickOutline = previousShape.thickOutline || currentShape.thickOutline;
  return out;
}

/**
 * How long a retired live-crossfade deck is kept for the next switch to
 * reuse. Autoplay advances well inside this; a session left on one preset
 * gives the memory back.
 */
const SPARE_DECK_TTL_MS = 30_000;

/**
 * Autoplay's dwell floor (30s) sits at SPARE_DECK_TTL_MS, so in autoplay the
 * spare never expires and a second feedback chain stays allocated all
 * session. On low- and mid-tier devices that chain is worth more as free
 * memory than as a saved allocation at the next switch.
 */
function shouldKeepSpareDeckByDefault(): boolean {
  try {
    const tier = getDeviceTier();
    return tier !== 'low' && tier !== 'mid';
  } catch {
    return true;
  }
}

const now = () =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

class ThreeMilkdropAdapter implements MilkdropRendererAdapter {
  readonly backend: 'webgl' | 'webgpu';
  private readonly behavior: MilkdropBackendBehavior;
  private readonly createFeedbackManager: MilkdropFeedbackManagerFactory | null;
  private readonly batcher: MilkdropRendererBatcher | null;
  private readonly scene: Scene;
  private readonly camera: Camera;
  private readonly renderer: RendererLike | null;
  private readonly audioTexture = new SharedAudioGpuTextureManager();
  private readonly root = new Group();
  private readonly background = withRenderOrder(
    markAlwaysOnscreen(
      new Mesh(
        BACKGROUND_GEOMETRY,
        new MeshBasicMaterial({
          color: 0x000000,
          transparent: false,
          opacity: 1,
          depthWrite: true,
          depthTest: false,
        }),
      ),
    ),
    getMilkdropLayerRenderOrder('background'),
  );
  private readonly meshLines: LineSegments<
    BufferGeometry,
    LineBasicMaterial | ShaderMaterial
  > = withRenderOrder(
    markAlwaysOnscreen(
      new LineSegments(
        new BufferGeometry(),
        new LineBasicMaterial({
          color: 0x4d66f2,
          transparent: true,
          opacity: 0.24,
        }),
      ),
    ),
    getMilkdropLayerRenderOrder('mesh'),
  );
  private readonly mainWaveGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('main-wave'),
  );
  private readonly customWaveGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('custom-wave'),
  );
  /**
   * Per-custom-wave-group lanes: [procedural, cpu].
   *
   * Custom waves route per WAVE, not per preset. A wave whose per-point block
   * failed to lower stays on the CPU path, and so does any wave drawing dots
   * (the procedural path only draws lines, and `usedots` is a per-frame value,
   * so the split can change mid-preset). Both lists therefore have to draw in
   * the same frame. renderWaveGroup and renderProceduralCustomWaveGroup each
   * own their group's children by index and trim the tail, so they cannot
   * share one group — each gets a lane. Before this, the adapter picked one
   * path for the whole group and the other path's waves were silently never
   * drawn: 205 of the 2686 bundled presets mix the two.
   */
  private readonly customWaveLanes = new WeakMap<Group, [Group, Group]>();

  private readonly particleFieldGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('particle-field'),
  );
  private readonly shapesGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('shapes'),
  );
  private readonly borderGroup = withRenderOrder(
    markAlwaysOnscreen(new Group()),
    getMilkdropLayerRenderOrder('borders'),
  );
  private readonly motionVectorGroup = withRenderOrder(
    markAlwaysOnscreen(new Group()),
    getMilkdropLayerRenderOrder('motion-vectors'),
  );
  private readonly motionVectorCpuGroup = withRenderOrder(
    markAlwaysOnscreen(new Group()),
    getMilkdropLayerRenderOrder('motion-vectors'),
  );
  private readonly proceduralMotionVectors: LineSegments<
    BufferGeometry,
    LineBasicMaterial | ShaderMaterial
  > = withRenderOrder(
    markAlwaysOnscreen(
      new LineSegments(
        new BufferGeometry(),
        new LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.35,
        }),
      ),
    ),
    getMilkdropLayerRenderOrder('motion-vectors'),
  );
  /** True while the blend-layer groups are visible with the outgoing
   * preset's geometry, so blend end hides them exactly once. */
  private blendVisualsVisible = false;
  private readonly blendWaveGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('blend-main-wave'),
  );
  private readonly blendCustomWaveGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('blend-custom-wave'),
  );
  private readonly blendParticleFieldGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('blend-particle-field'),
  );
  private readonly blendShapeGroup = withRenderOrder(
    new Group(),
    getMilkdropLayerRenderOrder('blend-shapes'),
  );
  private readonly blendBorderGroup = withRenderOrder(
    markAlwaysOnscreen(new Group()),
    getMilkdropLayerRenderOrder('blend-borders'),
  );
  private readonly blendMotionVectorGroup = withRenderOrder(
    markAlwaysOnscreen(new Group()),
    getMilkdropLayerRenderOrder('blend-motion-vectors'),
  );
  private readonly blendMotionVectorCpuGroup = withRenderOrder(
    markAlwaysOnscreen(new Group()),
    getMilkdropLayerRenderOrder('blend-motion-vectors'),
  );
  private readonly blendProceduralMotionVectors: LineSegments<
    BufferGeometry,
    LineBasicMaterial | ShaderMaterial
  > = withRenderOrder(
    markAlwaysOnscreen(
      new LineSegments(
        new BufferGeometry(),
        new LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.35,
        }),
      ),
    ),
    getMilkdropLayerRenderOrder('blend-motion-vectors'),
  );
  private feedback: MilkdropFeedbackManager | null;
  /**
   * The outgoing preset's deck while a live crossfade runs: the feedback
   * manager it was rendering on, still running its own chain offscreen, and
   * the execution plan it was compiled under. See beginLiveBlend.
   */
  private outgoingDeck: {
    feedback: MilkdropFeedbackManager;
    descriptorPlan: MilkdropWebGpuDescriptorPlan | null;
  } | null = null;
  /**
   * The deck the last live crossfade retired, kept for the next one: each
   * deck is a whole feedback chain — a dozen render targets at up to 1.25x
   * the canvas — and allocating one per switch and freeing it 2.5s later
   * churned that much memory on every autoplay advance. Freed if no live
   * crossfade claims it within SPARE_DECK_TTL_MS, so a session that stops
   * switching does not hold two chains.
   */
  private spareDeck: {
    feedback: MilkdropFeedbackManager;
    retiredAt: number;
  } | null = null;
  private readonly keepSpareDeck: boolean;
  /** What the feedback managers were last sized and scaled to, so a deck
   * created mid-session matches the one it replaces. */
  private feedbackSize = { width: 1, height: 1 };
  private shapeTextureWrap = true;
  private readonly scratchCssSize = new Vector2();
  private readonly scratchBufferSize = new Vector2();
  private feedbackMultipliers: Partial<{
    feedbackResolutionMultiplier: number;
  }> | null = null;
  private readonly sceneOwner: ReturnType<
    typeof createMilkdropRendererAdapterSceneOwner
  >;
  private webgpuDescriptorPlan: MilkdropWebGpuDescriptorPlan | null = null;
  /** Recorded per presented frame; null until the first one after setPreset. */
  private appliedShaderExecution: MilkdropAppliedShaderExecution | null = null;
  private readonly webgpuOptimizationFlags: MilkdropWebGpuOptimizationFlags;
  private static lineThicknessLogged = new Set<'webgl' | 'webgpu'>();

  constructor({
    scene,
    camera,
    renderer,
    backend,
    behavior,
    createFeedbackManager,
    batcher,
    webgpuOptimizationFlags = DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
    keepSpareDeck = shouldKeepSpareDeckByDefault(),
  }: {
    scene: Scene;
    camera: Camera;
    renderer: RendererLike | null;
    backend: 'webgl' | 'webgpu';
    behavior: MilkdropBackendBehavior;
    createFeedbackManager: MilkdropFeedbackManagerFactory | null;
    batcher: MilkdropRendererBatcher | null;
    webgpuOptimizationFlags?: MilkdropWebGpuOptimizationFlags;
    keepSpareDeck?: boolean;
  }) {
    this.keepSpareDeck = keepSpareDeck;
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.backend = backend;
    this.behavior = behavior;
    this.createFeedbackManager = createFeedbackManager;
    this.batcher = batcher;
    this.webgpuOptimizationFlags = { ...webgpuOptimizationFlags };
    this.sceneOwner = createMilkdropRendererAdapterSceneOwner({
      scene: this.scene,
      root: this.root,
    });
    this.root.frustumCulled = false;
    this.meshLines.geometry.userData.skipDynamicBounds = true;
    this.proceduralMotionVectors.geometry.userData.skipDynamicBounds = true;
    this.blendProceduralMotionVectors.geometry.userData.skipDynamicBounds = true;

    this.background.position.z = -1.2;
    this.meshLines.position.z = -0.3;

    // When WebGPU render bundles are enabled, group static objects into a
    // BundleGroup so the renderer records their draw calls once per bundle
    // lifetime instead of every frame. Only the background quad has truly
    // static geometry; border/motion-vector groups update every frame and
    // must not be bundled.
    const useBundles =
      backend === 'webgpu' && this.webgpuOptimizationFlags.renderBundles;
    const staticBundle = createMilkdropStaticBundleGroup({
      enabled: useBundles,
      objects: [this.background],
    });
    if (staticBundle) {
      this.root.add(staticBundle);
    } else {
      this.root.add(this.background);
    }
    this.root.add(this.meshLines);
    this.motionVectorGroup.add(this.motionVectorCpuGroup);
    this.proceduralMotionVectors.visible = false;
    this.motionVectorGroup.add(this.proceduralMotionVectors);
    this.root.add(this.motionVectorGroup);
    this.root.add(this.shapesGroup);
    this.root.add(this.particleFieldGroup);
    this.root.add(this.customWaveGroup);
    this.root.add(this.mainWaveGroup);
    this.root.add(this.borderGroup);
    this.blendMotionVectorGroup.add(this.blendMotionVectorCpuGroup);
    this.blendProceduralMotionVectors.visible = false;
    this.blendMotionVectorGroup.add(this.blendProceduralMotionVectors);
    this.root.add(this.blendMotionVectorGroup);
    this.root.add(this.blendShapeGroup);
    this.root.add(this.blendParticleFieldGroup);
    this.root.add(this.blendCustomWaveGroup);
    this.root.add(this.blendWaveGroup);
    this.root.add(this.blendBorderGroup);
    this.batcher?.attach(this.root);

    if (!ThreeMilkdropAdapter.lineThicknessLogged.has(backend)) {
      ThreeMilkdropAdapter.lineThicknessLogged.add(backend);
      if (typeof console !== 'undefined' && 'debug' in console) {
        console.debug(
          backend === 'webgpu'
            ? 'line: WebGPU shader-quad variable-width'
            : 'line: WebGL 1px fixed-width (4 offset passes)',
        );
      }
    }

    if (
      this.behavior.supportsFeedbackPass &&
      isFeedbackCapableRenderer(renderer) &&
      this.createFeedbackManager
    ) {
      this.feedbackSize = this.readFeedbackViewport(renderer);
      this.feedback = this.createFeedbackManager(
        this.feedbackSize.width,
        this.feedbackSize.height,
      );
    } else {
      this.feedback = null;
    }
  }

  attach() {
    this.sceneOwner?.attach();
    if (!this.scene.children.includes(this.root)) {
      this.scene.add(this.root);
    }
  }

  /**
   * Structured shader compile failures recorded for this adapter's
   * backend, oldest first. Pull-only: recording happens in the feedback
   * managers where a failing program is actually observed.
   */
  getShaderCompileDiagnostics(): MilkdropShaderCompileDiagnostic[] {
    return getMilkdropShaderCompileDiagnostics(this.backend);
  }

  setPreset(preset: MilkdropCompiledPreset) {
    // The adapter factory already folded native-feedback availability into
    // directFeedbackShaders; mirror it here so the per-preset plan doesn't
    // re-strip the feedback descriptor by assuming native feedback is off.
    this.webgpuDescriptorPlan = resolveMilkdropRendererExecutionPlan({
      backend: this.backend,
      descriptorPlan: preset.ir.compatibility.gpuDescriptorPlans.webgpu,
      flags: this.webgpuOptimizationFlags,
      nativeWebGpuFeedbackEnabled:
        this.webgpuOptimizationFlags.directFeedbackShaders,
    }).effectiveWebGpuDescriptorPlan;
    // Whatever the last frame applied belongs to the outgoing preset.
    this.appliedShaderExecution = null;
  }

  getAppliedShaderExecution(): MilkdropAppliedShaderExecution | null {
    // A pending swap renders the pass-through pair, not the preset's own
    // programs, so 'direct' would be claimed before it is true.
    return this.isPresetPresentable() ? this.appliedShaderExecution : null;
  }

  /**
   * WebGPU-only pre-fade pipeline warm-up: resolves the incoming preset's
   * descriptor plan exactly like setPreset does, then hands the feedback
   * manager the shader-plan identity inputs and the plan's per-preset field
   * programs. Warming runs through both the live deck and the spare deck —
   * a live crossfade renders the incoming preset on the spare, while a
   * snapshot blend keeps the current manager — so whichever deck ends up
   * drawing the fade finds its node graphs pre-built; the renderer's
   * code-keyed pipeline cache is shared by both.
   *
   * Resolves rather than rejects (the manager is best-effort by contract);
   * the caller owns the deadline and proceeds either way.
   */
  async warmupPreset(preset: MilkdropCompiledPreset) {
    if (this.backend !== 'webgpu') {
      return;
    }
    const feedback = this.feedback;
    const spare = this.spareDeck?.feedback ?? null;
    const warmers = [feedback, spare].filter(
      (
        manager: MilkdropFeedbackManager | null,
      ): manager is MilkdropFeedbackManager & {
        warmupPresetPipelines: NonNullable<
          MilkdropFeedbackManager['warmupPresetPipelines']
        >;
      } => Boolean(manager?.warmupPresetPipelines),
    );
    if (warmers.length === 0) {
      return;
    }
    const descriptorPlan = resolveMilkdropRendererExecutionPlan({
      backend: this.backend,
      descriptorPlan: preset.ir.compatibility.gpuDescriptorPlans.webgpu,
      flags: this.webgpuOptimizationFlags,
      nativeWebGpuFeedbackEnabled:
        this.webgpuOptimizationFlags.directFeedbackShaders,
    }).effectiveWebGpuDescriptorPlan;
    const shaderPlan = resolveFeedbackShaderPlan({
      shaderPrograms: preset.ir.post.shaderPrograms,
      perPixelStatements: preset.ir.perPixelStatements ?? null,
      backend: this.backend,
      directFeedbackShaders: this.webgpuOptimizationFlags.directFeedbackShaders,
      webgpuFeedbackPlanShaderExecution:
        descriptorPlan?.feedback?.shaderExecution,
      webgpuFeedbackPlanFallback:
        descriptorPlan?.feedback?.fallbackToLegacyFeedback ?? false,
    });
    const request: MilkdropPresetPipelineWarmupRequest = {
      shaderPlan,
      fieldPrograms: {
        mesh: descriptorPlan?.proceduralMesh?.fieldProgram ?? null,
        motionVectors:
          descriptorPlan?.proceduralMotionVectors?.fieldProgram ?? null,
        customWaves: (descriptorPlan?.proceduralWaves ?? [])
          .filter(
            (entry) => entry.target === 'custom-wave' && entry.fieldProgram,
          )
          .map((entry) => entry.fieldProgram)
          .filter(
            (program): program is MilkdropGpuFieldProgramDescriptor =>
              program != null,
          ),
      },
    };
    await Promise.all(
      warmers.map((manager) => manager.warmupPresetPipelines(request)),
    );
  }

  saveFeedbackFrame(): void {
    this.feedback?.saveCurrentFrame?.();
  }

  /**
   * False while the incoming preset's warp/comp shaders are still warming
   * asynchronously (rendering on the pass-through pair). The transition
   * controller keeps the reveal covered until this flips true.
   */
  isPresetPresentable(): boolean {
    return !(this.feedback?.isDirectShaderSwapPending?.() ?? false);
  }

  setTransitionBlend(alpha: number): void {
    this.feedback?.setTransitionBlend?.(alpha);
  }

  assessSupport(preset: MilkdropCompiledPreset) {
    return preset.ir.compatibility.backends[this.backend];
  }

  /**
   * The size the feedback chain is built against: the canvas's CSS size,
   * capped per axis by its drawing buffer. The feedback manager scales this
   * up (1.25x on desktop) for its warp targets, so sizing it from the CSS
   * size alone kept the buffers at full size even when the quality preset
   * rendered the canvas at 0.6x — Battery saver then saved almost nothing.
   * Capping by the drawing buffer leaves high-DPR screens as they were.
   */
  private readFeedbackViewport(renderer: RendererLike) {
    const css = renderer.getSize?.(this.scratchCssSize) ?? this.scratchCssSize;
    let width = css.x;
    let height = css.y;
    const drawingBuffer = renderer.getDrawingBufferSize?.(
      this.scratchBufferSize,
    );
    if (drawingBuffer && drawingBuffer.x > 0 && drawingBuffer.y > 0) {
      width = Math.min(width, drawingBuffer.x);
      height = Math.min(height, drawingBuffer.y);
    }
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    };
  }

  /** Follows window resizes, rotation and quality-preset changes, none of
   * which reached the feedback chain before. Cheap when nothing changed. */
  private syncFeedbackViewport() {
    if (!this.feedback || !isFeedbackCapableRenderer(this.renderer)) {
      return;
    }
    const next = this.readFeedbackViewport(this.renderer);
    if (
      next.width !== this.feedbackSize.width ||
      next.height !== this.feedbackSize.height
    ) {
      this.resize(next.width, next.height);
    }
  }

  resize(width: number, height: number) {
    this.feedbackSize = { width, height };
    this.feedback?.resize(width, height);
    this.outgoingDeck?.feedback.resize(width, height);
  }

  setAdaptiveQuality(
    multipliers: Partial<{
      feedbackResolutionMultiplier: number;
    }>,
  ) {
    this.feedbackMultipliers = { ...multipliers };
    this.feedback?.setAdaptiveQuality?.(multipliers);
    this.outgoingDeck?.feedback.setAdaptiveQuality?.(multipliers);
  }

  /**
   * Starts a live crossfade: the preset about to be replaced keeps rendering
   * on its own feedback manager — its own warp, comp shader and history —
   * while the incoming preset gets a fresh one, seeded with the outgoing
   * history so it warps the old picture, as projectM's DrawInitialImage
   * does. Each frame the outgoing deck renders offscreen and the incoming
   * deck's present pass dissolves out of that live frame instead of a frozen
   * snapshot.
   *
   * Call before setPreset(), which replaces the execution plan the outgoing
   * deck still needs. Returns false — the crossfade then stays on the
   * snapshot — when there is no feedback chain to split, or one is already
   * split: a switch made during a live crossfade collapses it first
   * (endLiveBlend).
   */
  beginLiveBlend(): boolean {
    if (
      this.outgoingDeck ||
      !this.feedback ||
      !this.createFeedbackManager ||
      !isFeedbackCapableRenderer(this.renderer)
    ) {
      return false;
    }
    const spare = this.spareDeck?.feedback ?? null;
    this.spareDeck = null;
    const incoming =
      spare ??
      this.createFeedbackManager(
        this.feedbackSize.width,
        this.feedbackSize.height,
      );
    if (spare) {
      // Sized and scaled for whenever it last ran.
      spare.resize(this.feedbackSize.width, this.feedbackSize.height);
    }
    if (this.feedbackMultipliers) {
      incoming.setAdaptiveQuality?.(this.feedbackMultipliers);
    }
    incoming.seedHistoryFrom?.(this.renderer, this.feedback);
    this.outgoingDeck = {
      feedback: this.feedback,
      descriptorPlan: this.webgpuDescriptorPlan,
    };
    this.feedback = incoming;
    return true;
  }

  /**
   * Ends a live crossfade; the outgoing deck becomes the spare, or is freed
   * at once when this adapter keeps no spare.
   */
  endLiveBlend() {
    if (!this.outgoingDeck) return;
    this.feedback?.setTransitionSource?.(null);
    this.spareDeck?.feedback.dispose();
    if (this.keepSpareDeck) {
      this.spareDeck = {
        feedback: this.outgoingDeck.feedback,
        retiredAt: now(),
      };
    } else {
      this.outgoingDeck.feedback.dispose();
      this.spareDeck = null;
    }
    this.outgoingDeck = null;
  }

  private releaseIdleSpareDeck() {
    if (
      this.spareDeck &&
      now() - this.spareDeck.retiredAt > SPARE_DECK_TTL_MS
    ) {
      this.spareDeck.feedback.dispose();
      this.spareDeck = null;
    }
  }

  isLiveBlendActive(): boolean {
    return this.outgoingDeck !== null;
  }

  /**
   * Runs `work` as if `deck` were the current one — its feedback manager and
   * execution plan — and restores the incoming deck after. The outgoing
   * deck's geometry and composite state are built through the same paths as
   * the incoming deck's, and those read both: the plan decides which visuals
   * are procedural and how the feedback composites, and textured shapes
   * sample the feedback history of the deck they are drawn on.
   */
  private withDeck<T>(
    deck: {
      feedback: MilkdropFeedbackManager;
      descriptorPlan: MilkdropWebGpuDescriptorPlan | null;
    },
    work: () => T,
  ): T {
    const feedback = this.feedback;
    const plan = this.webgpuDescriptorPlan;
    this.feedback = deck.feedback;
    this.webgpuDescriptorPlan = deck.descriptorPlan;
    try {
      return work();
    } finally {
      this.feedback = feedback;
      this.webgpuDescriptorPlan = plan;
    }
  }

  /**
   * Hides one preset's geometry and returns what restores it: 'main' is the
   * current (incoming) preset, 'blend' the outgoing one. Each deck of a live
   * crossfade renders only its own preset's geometry into its feedback.
   */
  private hideLayer(layer: 'main' | 'blend'): () => void {
    const objects =
      layer === 'main'
        ? [
            this.meshLines,
            this.mainWaveGroup,
            this.customWaveGroup,
            this.particleFieldGroup,
            this.shapesGroup,
            this.borderGroup,
            this.motionVectorGroup,
          ]
        : [
            this.blendWaveGroup,
            this.blendCustomWaveGroup,
            this.blendParticleFieldGroup,
            this.blendShapeGroup,
            this.blendBorderGroup,
            this.blendMotionVectorGroup,
          ];
    const wasVisible = objects.map((object) => object.visible);
    for (const object of objects) object.visible = false;
    const restoreBatched = this.batcher?.hideLayer?.(layer);
    return () => {
      objects.forEach((object, index) => {
        object.visible = wasVisible[index] ?? true;
      });
      restoreBatched?.();
    };
  }

  private renderWaveGroup(
    target:
      | 'main-wave'
      | 'custom-wave'
      | 'blend-main-wave'
      | 'blend-custom-wave',
    group: Group,
    waves: MilkdropWaveVisual[],
    alphaMultiplier = 1,
  ) {
    return renderWaveGroupHelper({
      target,
      group,
      waves,
      alphaMultiplier,
      batcher: this.batcher,
      clearGroup,
      trimGroupChildren,
      syncWaveObject: (existing, wave, nextAlphaMultiplier) => {
        const synced = syncWaveObjectHelper(
          existing,
          wave,
          this.behavior,
          {
            disposeObject,
            ensureGeometryPositions,
            getWaveLinePositions,
            setMaterialColor,
          },
          nextAlphaMultiplier,
        );
        if (synced) {
          synced.renderOrder = getMilkdropPassRenderOrder(
            target,
            wave.additive,
          );
          if (wave.blendMode) {
            applyBlendModeToGroup(synced, wave.blendMode);
          }
        }
        return synced;
      },
    });
  }

  // A preset switch can flip whether a wave target uses the GPU-procedural
  // path (a bare Line) or the CPU path (a Group wrapping 1-4 Line/Points
  // layers) between one frame and the next, while the same `group.children`
  // slot is reused across the switch for performance. Blindly casting that
  // slot to `Line` and reusing it crashes on `.geometry.getAttribute(...)`
  // once it turns out to be a CPU-path Group, which has no `.geometry`.
  // Treat a shape mismatch as "nothing there yet" so it gets disposed and
  // rebuilt instead of reused.
  private readExistingProceduralLine(
    group: Group,
    index: number,
  ): Line | undefined {
    const existing = group.children[index];
    if (!existing) {
      return undefined;
    }
    if (
      !((existing as { geometry?: unknown }).geometry instanceof BufferGeometry)
    ) {
      disposeObject(existing as { children?: unknown[] });
      group.remove(existing);
      return undefined;
    }
    return existing as Line;
  }

  private renderProceduralWaveGroup(
    group: Group,
    waves: MilkdropProceduralWaveVisual[],
  ) {
    if (this.batcher?.renderProceduralWaveGroup?.(group, waves)) {
      clearGroup(group);
      return;
    }
    for (let index = 0; index < waves.length; index += 1) {
      const wave = waves[index] as MilkdropProceduralWaveVisual;
      const existing = this.readExistingProceduralLine(group, index);
      const synced = syncProceduralWaveObject(existing, wave);
      synced.renderOrder = getMilkdropPassRenderOrder(
        'main-wave',
        wave.additive,
      );
      if (!existing) {
        group.add(synced);
      } else if (synced !== existing) {
        group.remove(existing);
        group.add(synced);
      }
    }
    trimGroupChildren(group, waves.length);
  }

  /**
   * The subset of `waves` the CPU lane should draw: everything when the
   * procedural lane is inactive, and only the non-GPU-backed waves when it is.
   *
   * Filtered into a reusable scratch list (one per call site, keyed by slot)
   * because this runs every frame and a fresh array per frame per lane is
   * exactly the kind of allocation this renderer avoids.
   */
  private readonly cpuCustomWaveScratch: MilkdropWaveVisual[][] = [[], []];

  private cpuOnlyCustomWaves(
    waves: MilkdropWaveVisual[],
    proceduralLaneActive: boolean,
    slot: 0 | 1,
  ): MilkdropWaveVisual[] {
    if (!proceduralLaneActive) {
      return waves;
    }
    const out = this.cpuCustomWaveScratch[slot];
    let count = 0;
    for (let i = 0; i < waves.length; i += 1) {
      const wave = waves[i];
      if (wave && !wave.proceduralBacked) {
        out[count] = wave;
        count += 1;
      }
    }
    out.length = count;
    return out;
  }

  /** The [procedural, cpu] lanes of a custom-wave group, attached on first
   * use. Rebuilt when a clearGroup has detached them. */
  private getCustomWaveLanes(group: Group): [Group, Group] {
    const lanes = this.customWaveLanes.get(group);
    if (lanes && lanes[0].parent === group && lanes[1].parent === group) {
      return lanes;
    }
    const next: [Group, Group] = [new Group(), new Group()];
    group.add(next[0]);
    group.add(next[1]);
    this.customWaveLanes.set(group, next);
    return next;
  }

  private renderProceduralCustomWaveGroup(
    group: Group,
    waves: MilkdropProceduralCustomWaveVisual[],
    interaction?: MilkdropGpuInteractionTransform | null,
  ) {
    if (this.batcher?.renderProceduralCustomWaveGroup?.(group, waves)) {
      clearGroup(group);
      return;
    }
    for (let index = 0; index < waves.length; index += 1) {
      const wave = waves[index] as MilkdropProceduralCustomWaveVisual;
      const existing = this.readExistingProceduralLine(group, index);
      const synced = syncProceduralCustomWaveObject(
        existing,
        wave,
        interaction,
      );
      synced.renderOrder = getMilkdropPassRenderOrder(
        'custom-wave',
        wave.additive,
      );
      if (!existing) {
        group.add(synced);
      } else if (synced !== existing) {
        group.remove(existing);
        group.add(synced);
      }
    }
    trimGroupChildren(group, waves.length);
  }

  private renderInterpolatedProceduralWaveGroup(
    group: Group,
    waves: Array<{
      previous: MilkdropProceduralWaveVisual;
      current: MilkdropProceduralWaveVisual;
    }>,
    mix: number,
    alphaMultiplier: number,
    interaction?: MilkdropGpuInteractionTransform | null,
  ) {
    for (let index = 0; index < waves.length; index += 1) {
      const wave = waves[index] as {
        previous: MilkdropProceduralWaveVisual;
        current: MilkdropProceduralWaveVisual;
      };
      const existing = this.readExistingProceduralLine(group, index);
      const synced = syncInterpolatedProceduralWaveObject(
        existing,
        wave.previous,
        wave.current,
        mix,
        alphaMultiplier,
        interaction,
      );
      synced.renderOrder = getMilkdropPassRenderOrder(
        'blend-main-wave',
        wave.previous.additive || wave.current.additive,
      );
      if (!existing) {
        group.add(synced);
      } else if (synced !== existing) {
        group.remove(existing);
        group.add(synced);
      }
    }
    trimGroupChildren(group, waves.length);
  }

  private renderInterpolatedProceduralCustomWaveGroup(
    group: Group,
    waves: Array<{
      previous: MilkdropProceduralCustomWaveVisual;
      current: MilkdropProceduralCustomWaveVisual;
    }>,
    mix: number,
    alphaMultiplier: number,
    interaction?: MilkdropGpuInteractionTransform | null,
  ) {
    for (let index = 0; index < waves.length; index += 1) {
      const wave = waves[index] as {
        previous: MilkdropProceduralCustomWaveVisual;
        current: MilkdropProceduralCustomWaveVisual;
      };
      const existing = this.readExistingProceduralLine(group, index);
      const synced = syncInterpolatedProceduralCustomWaveObject(
        existing,
        wave.previous,
        wave.current,
        mix,
        alphaMultiplier,
        interaction,
      );
      synced.renderOrder = getMilkdropPassRenderOrder(
        'blend-custom-wave',
        wave.previous.additive || wave.current.additive,
      );
      if (!existing) {
        group.add(synced);
      } else if (synced !== existing) {
        group.remove(existing);
        group.add(synced);
      }
    }
    trimGroupChildren(group, waves.length);
  }

  private renderShapeGroup(
    target: 'shapes' | 'blend-shapes',
    group: Group,
    shapes: MilkdropShapeVisual[],
    alphaMultiplier = 1,
  ) {
    this.batcher?.setShapeTexture?.(
      (this.feedback?.getShapeTexture?.() as Texture | null) ?? null,
      this.shapeTextureWrap,
    );
    return renderShapeGroupHelper({
      target,
      group,
      shapes,
      alphaMultiplier,
      batcher: this.batcher,
      clearGroup,
      trimGroupChildren,
      syncShapeObject: (existing, shape, nextAlphaMultiplier) => {
        const synced = syncShapeObjectHelper(
          existing,
          shape,
          this.behavior,
          {
            disposeObject,
            createShapeObject: (nextShape, createAlphaMultiplier) =>
              createShapeObjectHelper(
                nextShape,
                this.behavior,
                {
                  backend: this.backend,
                  getShapeFillFallbackColor,
                  getShapeTexture: () =>
                    (this.feedback?.getShapeTexture?.() as Texture | null) ??
                    null,
                  getUnitPolygonFillGeometry,
                  getUnitPolygonOutlineGeometry,
                  getUnitPolygonClosedLineGeometry,
                },
                createAlphaMultiplier,
              ),
            syncShapeFillMaterial: (mesh, nextShape, syncAlphaMultiplier) =>
              syncShapeFillMaterialHelper(
                mesh,
                nextShape,
                this.behavior,
                {
                  backend: this.backend,
                  disposeMaterial,
                  getShapeFillFallbackColor,
                  getShapeTexture: () =>
                    (this.feedback?.getShapeTexture?.() as Texture | null) ??
                    null,
                  setMaterialColor,
                },
                syncAlphaMultiplier,
              ),
            syncShapeOutline: (
              object,
              nextShape,
              syncAlphaMultiplier,
              opacity,
            ) =>
              syncShapeOutlineHelper(
                object,
                nextShape,
                this.behavior,
                {
                  getUnitPolygonOutlineGeometry,
                  getUnitPolygonClosedLineGeometry,
                  setMaterialColor,
                },
                syncAlphaMultiplier,
                opacity,
              ),
            getUnitPolygonFillGeometry,
          },
          nextAlphaMultiplier,
        );
        synced.renderOrder = getMilkdropPassRenderOrder(target, shape.additive);
        if (shape.blendMode) {
          applyBlendModeToGroup(synced, shape.blendMode);
        }
        return synced;
      },
    });
  }

  private renderBorderGroup(
    target: 'borders' | 'blend-borders',
    group: Group,
    borders: MilkdropBorderVisual[],
    alphaMultiplier = 1,
  ) {
    const orthographicCamera = this.camera as Camera & {
      isOrthographicCamera?: boolean;
      left?: number;
      right?: number;
      top?: number;
      bottom?: number;
    };
    const screenAspect = orthographicCamera.isOrthographicCamera
      ? Math.abs(
          ((orthographicCamera.right ?? 1) - (orthographicCamera.left ?? -1)) /
            ((orthographicCamera.top ?? 1) - (orthographicCamera.bottom ?? -1)),
        )
      : 1;
    return renderBorderGroupHelper({
      target,
      group,
      borders,
      alphaMultiplier,
      screenAspect,
      batcher: this.batcher,
      clearGroup,
      trimGroupChildren,
      disposeObject,
      syncBorderObject: (existing, border, nextAlphaMultiplier) =>
        syncBorderObjectHelper(
          existing,
          border,
          this.behavior,
          {
            disposeObject,
            createBorderObject: (nextBorder, createAlphaMultiplier) =>
              createBorderObjectHelper(
                nextBorder,
                this.behavior,
                {
                  ensureGeometryPositions,
                  getBorderLinePositions,
                  markAlwaysOnscreen,
                  setMaterialColor,
                },
                createAlphaMultiplier,
              ),
            updateBorderFill: (object, nextBorder, syncAlphaMultiplier) =>
              updateBorderFillHelper(
                object,
                nextBorder,
                {
                  setMaterialColor,
                },
                syncAlphaMultiplier,
              ),
            updateBorderLine: (object, nextBorder, syncAlphaMultiplier) =>
              updateBorderLineHelper(
                object,
                nextBorder,
                this.behavior,
                {
                  ensureGeometryPositions,
                  getBorderLinePositions,
                  setMaterialColor,
                },
                syncAlphaMultiplier,
              ),
          },
          nextAlphaMultiplier,
        ),
    });
  }

  private renderInterpolatedShapeGroup(
    group: Group,
    previousShapes: MilkdropShapeVisual[],
    currentShapes: MilkdropShapeVisual[],
    mix: number,
    alphaMultiplier = 1,
  ) {
    const interpolatedShapes = reusableInterpolatedShapes;
    interpolatedShapes.length = previousShapes.length;
    for (let i = 0; i < previousShapes.length; i++) {
      const previousShape = previousShapes[i];
      const currentShape = currentShapes[i];
      if (currentShape) {
        // Lazily grow the pool with stub entries that interpolateShapeVisualInto fills.
        if (!interpolatedShapes[i]) {
          interpolatedShapes[i] = { ...currentShape };
        }
        interpolateShapeVisualInto(
          interpolatedShapes[i],
          previousShape,
          currentShape,
          mix,
        );
      } else {
        interpolatedShapes[i] = previousShape;
      }
    }
    this.renderShapeGroup(
      'blend-shapes',
      group,
      interpolatedShapes,
      alphaMultiplier,
    );
  }

  private renderLineVisualGroup(
    target: 'motion-vectors' | 'blend-motion-vectors',
    group: Group,
    lines: Array<{
      positions: ArrayLike<number>;
      color: MilkdropColor;
      alpha: number;
      additive?: boolean;
    }>,
    alphaMultiplier = 1,
  ) {
    return renderLineVisualGroupHelper({
      target,
      group,
      lines,
      alphaMultiplier,
      batcher: this.batcher,
      clearGroup,
      trimGroupChildren,
      syncLineObject: (existing, line, nextAlphaMultiplier) => {
        const synced = syncLineObjectHelper(
          existing,
          line,
          nextAlphaMultiplier,
          {
            disposeObject,
            ensureGeometryPositions,
            markAlwaysOnscreen,
            setMaterialColor,
          },
        );
        if (!synced) {
          return null;
        }
        synced.renderOrder = getMilkdropPassRenderOrder(target, line.additive);
        return synced;
      },
    });
  }

  private renderMesh(
    mesh: MilkdropRenderPayload['frameState']['mesh'],
    gpuGeometry: MilkdropGpuGeometryHints,
    signals: MilkdropRenderPayload['frameState']['signals'],
    interaction?: MilkdropGpuInteractionTransform | null,
  ) {
    return renderMeshHelper({
      backend: this.backend,
      meshLines: this.meshLines,
      mesh,
      gpuGeometry,
      signals,
      webgpuDescriptorPlan: this.webgpuDescriptorPlan,
      interaction,
      disposeMaterial,
      ensureGeometryPositions,
      setMaterialColor,
    });
  }

  private renderMotionVectors(
    payload: MilkdropRenderPayload['frameState'],
    alphaMultiplier = 1,
    previousFrame?: MilkdropRenderPayload['frameState'] | null,
    blendMix = 1,
    cpuGroup: Group = this.motionVectorCpuGroup,
    proceduralObject: LineSegments<
      BufferGeometry,
      LineBasicMaterial | ShaderMaterial
    > = this.proceduralMotionVectors,
    cpuLayer?: Parameters<typeof renderMotionVectorsHelper>[0]['cpuLayer'],
  ) {
    return renderMotionVectorsHelper({
      backend: this.backend,
      webgpuDescriptorPlanProceduralMotionVectors:
        this.webgpuDescriptorPlan?.proceduralMotionVectors ?? null,
      payload,
      alphaMultiplier,
      previousFrame,
      blendMix,
      cpuGroup,
      cpuLayer,
      proceduralObject,
      clearGroup,
      renderLineVisualGroup: (target, group, lines, nextAlphaMultiplier) =>
        this.renderLineVisualGroup(target, group, lines, nextAlphaMultiplier),
    });
  }

  /** True when this frame's picture comes from the feedback chain. */
  private isFeedbackPathActive(
    frameState: MilkdropRenderPayload['frameState'],
  ): boolean {
    return (
      isFeedbackCapableRenderer(this.renderer) &&
      Boolean(this.feedback) &&
      frameState.post.shaderEnabled
    );
  }

  /**
   * True when the feedback pass runs the preset's own warp shader. That
   * shader owns the fade — fDecay is not applied after it — so a layer the
   * preset never draws has nothing to fade it. The particle field, a Stims
   * addition MilkDrop never draws, piled up under it: martin-neon-space-ps3's
   * starfield became a grey wash (luma 56/255; Butterchurn 4–10).
   */
  private runsPresetWarpShader(
    frameState: MilkdropRenderPayload['frameState'],
  ): boolean {
    if (!this.isFeedbackPathActive(frameState)) {
      return false;
    }
    return (
      resolveFeedbackShaderPlan({
        shaderPrograms: frameState.post.shaderPrograms,
        perPixelStatements: frameState.post.perPixelStatements ?? null,
        backend: this.backend,
        directFeedbackShaders:
          this.webgpuOptimizationFlags.directFeedbackShaders,
        webgpuFeedbackPlanShaderExecution:
          this.webgpuDescriptorPlan?.feedback?.shaderExecution,
        webgpuFeedbackPlanFallback:
          this.webgpuDescriptorPlan?.feedback?.fallbackToLegacyFeedback ??
          false,
      }).shaderPrograms.warp !== null
    );
  }

  private buildFeedbackCompositeState(
    frameState: MilkdropRenderPayload['frameState'],
  ): MilkdropFeedbackCompositeState {
    return buildFeedbackCompositeStateHelper({
      frameState,
      backend: this.backend,
      directFeedbackShaders: this.webgpuOptimizationFlags.directFeedbackShaders,
      webgpuFeedbackPlanShaderExecution:
        this.webgpuDescriptorPlan?.feedback?.shaderExecution,
      webgpuFeedbackPlanFallback:
        this.webgpuDescriptorPlan?.feedback?.fallbackToLegacyFeedback ?? false,
      getShaderTextureSourceId,
      getShaderTextureBlendModeId,
      getShaderSampleDimensionId,
    });
  }

  private renderFrameVisuals(
    frameState: MilkdropRenderPayload['frameState'],
    mainWaveGroup: Group,
    customWaveGroup: Group,
    particleFieldGroup: Group,
    shapesGroup: Group,
    borderGroup: Group,
    motionVectorGroup: Group,
    proceduralMotionVectors: LineSegments<
      BufferGeometry,
      LineBasicMaterial | ShaderMaterial
    >,
    alphaMultiplier = 1,
    blend?: {
      previousFrame?: MilkdropRenderPayload['frameState'];
      blendMix?: number;
    } | null,
  ) {
    const {
      gpuGeometry: gpu,
      interaction,
      signals,
      mainWave,
      customWaves,
      mesh,
      shapes,
      borders,
    } = frameState;
    const plans = this.webgpuDescriptorPlan?.proceduralWaves ?? [];
    const canProcedural = (target: string) =>
      this.backend === 'webgpu' && plans.some((p) => p.target === target);
    const canProceduralMain =
      canProcedural('main-wave') && gpu?.mainWave != null;
    const canProceduralCustom =
      canProcedural('custom-wave') && (gpu?.customWaves?.length ?? 0) > 0;

    if (canProceduralMain && gpu.mainWave) {
      this.renderProceduralWaveGroup(mainWaveGroup, [gpu.mainWave]);
    } else {
      this.renderWaveGroup(
        'main-wave',
        mainWaveGroup,
        [mainWave],
        alphaMultiplier,
      );
    }
    const [proceduralCustomWaveLane, cpuCustomWaveLane] =
      this.getCustomWaveLanes(customWaveGroup);
    this.renderProceduralCustomWaveGroup(
      proceduralCustomWaveLane,
      canProceduralCustom ? gpu.customWaves : EMPTY_PROCEDURAL_CUSTOM_WAVES,
      interaction?.waves,
    );
    this.renderWaveGroup(
      'custom-wave',
      cpuCustomWaveLane,
      // Only the waves the procedural lane is NOT drawing. The VM publishes
      // every enabled wave here (so a backend without a procedural path sees
      // the full set), so handing this list over unfiltered while the
      // procedural lane also draws would render the GPU-backed waves twice.
      this.cpuOnlyCustomWaves(customWaves, canProceduralCustom, 0),
      alphaMultiplier,
    );
    renderParticleFieldGroupHelper({
      backend: this.backend,
      target: 'particle-field',
      group: particleFieldGroup,
      particleField: this.runsPresetWarpShader(frameState)
        ? null
        : ((gpu as { particleField?: MilkdropParticleFieldVisual | null })
            ?.particleField ?? null),
      mesh,
      meshPositions: mesh.positions,
      signals,
      trimGroupChildren,
      alphaMultiplier,
    });
    this.renderShapeGroup('shapes', shapesGroup, shapes, alphaMultiplier);
    this.renderBorderGroup('borders', borderGroup, borders, alphaMultiplier);
    this.renderMotionVectors(
      frameState,
      alphaMultiplier,
      blend?.previousFrame ?? null,
      blend?.blendMix ?? 1,
      motionVectorGroup,
      proceduralMotionVectors,
    );
  }

  private renderBlendVisuals(
    payload: MilkdropRenderPayload,
    blend: NonNullable<MilkdropRenderPayload['blendState']>,
  ) {
    if (blend.mode === 'gpu') {
      const prev = blend.previousFrame;
      const blendMix = 1 - blend.alpha;
      const plans = this.webgpuDescriptorPlan?.proceduralWaves ?? [];
      const canProcedural = (target: string) =>
        this.backend === 'webgpu' && plans.some((p) => p.target === target);

      if (
        canProcedural('main-wave') &&
        prev.gpuGeometry.mainWave &&
        payload.frameState.gpuGeometry.mainWave
      ) {
        const interaction = (
          t: 'offsetX' | 'offsetY' | 'rotation' | 'scale' | 'alphaMultiplier',
          def: number,
        ) =>
          lerpNumber(
            prev.interaction?.waves[t] ?? def,
            payload.frameState.interaction?.waves[t] ?? def,
            blendMix,
          );
        this.renderInterpolatedProceduralWaveGroup(
          this.blendWaveGroup,
          [
            {
              previous: prev.gpuGeometry.mainWave,
              current: payload.frameState.gpuGeometry.mainWave,
            },
          ],
          blendMix,
          blend.alpha,
          {
            offsetX: interaction('offsetX', 0),
            offsetY: interaction('offsetY', 0),
            rotation: interaction('rotation', 0),
            scale: interaction('scale', 1),
            alphaMultiplier: interaction('alphaMultiplier', 1),
          },
        );
      } else {
        this.renderWaveGroup(
          'blend-main-wave',
          this.blendWaveGroup,
          [prev.mainWave],
          blend.alpha,
        );
      }
      const [blendProceduralCustomWaveLane, blendCpuCustomWaveLane] =
        this.getCustomWaveLanes(this.blendCustomWaveGroup);
      const blendProceduralLaneActive =
        canProcedural('custom-wave') && prev.gpuGeometry.customWaves.length > 0;
      if (blendProceduralLaneActive) {
        const interpolated = reusableInterpolatedCustomWaves;
        interpolated.length = prev.gpuGeometry.customWaves.length;
        for (let i = 0; i < prev.gpuGeometry.customWaves.length; i++) {
          const wave = prev.gpuGeometry.customWaves[i];
          interpolated[i] = {
            previous: wave,
            current: payload.frameState.gpuGeometry.customWaves[i] ?? wave,
          };
        }
        const interp = (
          t: 'offsetX' | 'offsetY' | 'rotation' | 'scale' | 'alphaMultiplier',
          def: number,
        ) =>
          lerpNumber(
            prev.interaction?.waves[t] ?? def,
            payload.frameState.interaction?.waves[t] ?? def,
            blendMix,
          );
        this.renderInterpolatedProceduralCustomWaveGroup(
          blendProceduralCustomWaveLane,
          interpolated,
          blendMix,
          blend.alpha,
          {
            offsetX: interp('offsetX', 0),
            offsetY: interp('offsetY', 0),
            rotation: interp('rotation', 0),
            scale: interp('scale', 1),
            alphaMultiplier: interp('alphaMultiplier', 1),
          },
        );
      } else {
        this.renderInterpolatedProceduralCustomWaveGroup(
          blendProceduralCustomWaveLane,
          EMPTY_INTERPOLATED_CUSTOM_WAVES,
          blendMix,
          blend.alpha,
          null,
        );
      }
      // Outside the branch: the outgoing preset's CPU-path custom waves draw
      // whether or not its GPU-path siblings do — minus the ones the
      // procedural lane above is already drawing.
      this.renderWaveGroup(
        'blend-custom-wave',
        blendCpuCustomWaveLane,
        this.cpuOnlyCustomWaves(prev.customWaves, blendProceduralLaneActive, 1),
        blend.alpha,
      );
      renderParticleFieldGroupHelper({
        backend: this.backend,
        target: 'blend-particle-field',
        group: this.blendParticleFieldGroup,
        // Drawn into the incoming preset's scene, so its warp shader decides.
        particleField: this.runsPresetWarpShader(payload.frameState)
          ? null
          : ((
              prev.gpuGeometry as {
                particleField?: MilkdropParticleFieldVisual | null;
              }
            ).particleField ?? null),
        mesh: prev.mesh,
        meshPositions: prev.mesh.positions,
        signals: prev.signals,
        alphaMultiplier: blend.alpha,
        trimGroupChildren,
      });
      this.renderInterpolatedShapeGroup(
        this.blendShapeGroup,
        prev.shapes,
        payload.frameState.shapes,
        blendMix,
        blend.alpha,
      );
      this.renderBorderGroup(
        'blend-borders',
        this.blendBorderGroup,
        prev.borders,
        blend.alpha,
      );
      this.renderMotionVectors(
        payload.frameState,
        blend.alpha,
        prev,
        blendMix,
        this.blendMotionVectorCpuGroup,
        this.blendProceduralMotionVectors,
        { target: 'blend-motion-vectors', motionVectors: prev.motionVectors },
      );
      if (
        !this.blendProceduralMotionVectors.visible &&
        prev.motionVectors.length === 0
      ) {
        clearGroup(this.blendMotionVectorCpuGroup);
      }
    } else {
      const alpha = blend.alpha ?? 0;
      this.renderWaveGroup(
        'blend-main-wave',
        this.blendWaveGroup,
        blend.mode === 'cpu' ? [blend.mainWave] : [],
        alpha,
      );
      const [blendProceduralLane, blendCpuLane] = this.getCustomWaveLanes(
        this.blendCustomWaveGroup,
      );
      this.renderInterpolatedProceduralCustomWaveGroup(
        blendProceduralLane,
        EMPTY_INTERPOLATED_CUSTOM_WAVES,
        0,
        alpha,
        null,
      );
      this.renderWaveGroup(
        'blend-custom-wave',
        blendCpuLane,
        blend.mode === 'cpu' ? blend.customWaves : [],
        alpha,
      );
      renderParticleFieldGroupHelper({
        backend: this.backend,
        target: 'blend-particle-field',
        group: this.blendParticleFieldGroup,
        particleField: null,
        mesh: payload.frameState.mesh,
        meshPositions: payload.frameState.mesh.positions,
        signals: payload.frameState.signals,
        alphaMultiplier: alpha,
        trimGroupChildren,
      });
      this.renderShapeGroup(
        'blend-shapes',
        this.blendShapeGroup,
        blend.mode === 'cpu' ? blend.shapes : [],
        alpha,
      );
      this.renderBorderGroup(
        'blend-borders',
        this.blendBorderGroup,
        blend.mode === 'cpu' ? blend.borders : [],
        alpha,
      );
      this.blendProceduralMotionVectors.visible = false;
      this.renderLineVisualGroup(
        'blend-motion-vectors',
        this.blendMotionVectorCpuGroup,
        blend.mode === 'cpu' ? blend.motionVectors : [],
        alpha,
      );
    }
  }

  private setBlendVisualsVisible(visible: boolean) {
    this.blendWaveGroup.visible = visible;
    this.blendCustomWaveGroup.visible = visible;
    this.blendParticleFieldGroup.visible = visible;
    this.blendShapeGroup.visible = visible;
    this.blendBorderGroup.visible = visible;
    this.blendMotionVectorGroup.visible = visible;
    if (!visible) {
      // Batched blend targets render under the batcher's root, not these
      // groups; hide them too or they keep the ghost alive on their own.
      this.batcher?.hideBlendTargets?.();
    }
    this.blendVisualsVisible = visible;
  }

  render(payload: MilkdropRenderPayload) {
    this.releaseIdleSpareDeck();
    this.syncFeedbackViewport();
    if (this.feedback) {
      // The camera's short side is 2 units, whatever the aspect.
      this.batcher?.setUnitsPerPixel?.(
        2 / Math.min(this.feedbackSize.width, this.feedbackSize.height),
      );
    }
    this.shapeTextureWrap = payload.frameState.post.textureWrap;
    try {
      this.audioTexture.update(
        payload.frameState.signals.frequencyData,
        payload.frameState.signals.waveformData,
      );
      const backgroundMaterial = this.background.material as MeshBasicMaterial;
      setMaterialColor(backgroundMaterial, payload.frameState.background, 1);
      // The background quad is opaque and covers the screen, so drawing it
      // while the feedback loop runs repainted over the warped previous frame
      // every frame. MilkDrop has no per-frame background fill: the decayed
      // previous frame *is* the background, and geometry is drawn over it.
      this.background.visible = !this.isFeedbackPathActive(payload.frameState);

      this.renderMesh(
        payload.frameState.mesh,
        payload.frameState.gpuGeometry,
        payload.frameState.signals,
        payload.frameState.interaction?.mesh,
      );
      this.renderFrameVisuals(
        payload.frameState,
        this.mainWaveGroup,
        this.customWaveGroup,
        this.particleFieldGroup,
        this.shapesGroup,
        this.borderGroup,
        this.motionVectorCpuGroup,
        this.proceduralMotionVectors,
      );

      const blend = payload.blendState;
      const liveDeck = blend?.mode === 'gpu' ? this.outgoingDeck : null;
      if (blend) {
        if (!this.blendVisualsVisible) {
          this.setBlendVisualsVisible(true);
        }
        if (liveDeck && blend.mode === 'gpu') {
          // The outgoing preset draws its own frame at full strength on its
          // own deck, and the present pass's dissolve does the fading. Its
          // frame stands in for the payload's too: interpolating toward the
          // incoming frame dropped any procedural geometry the incoming
          // preset did not also have.
          const outgoingPayload = {
            ...payload,
            frameState: blend.previousFrame,
          };
          this.withDeck(liveDeck, () =>
            this.renderBlendVisuals(outgoingPayload, { ...blend, alpha: 1 }),
          );
        } else {
          this.renderBlendVisuals(payload, blend);
        }
      } else if (this.blendVisualsVisible) {
        // No blend this frame (settled, cut/cancelled, or gate-suspended):
        // the blend groups still hold the outgoing preset's last geometry
        // and would keep rendering it as a ghost — hide them. Contents are
        // kept (not disposed) so the next blend reuses the pooled objects
        // instead of recompiling their materials.
        this.setBlendVisualsVisible(false);
      }

      if (
        !isFeedbackCapableRenderer(this.renderer) ||
        !this.feedback ||
        !payload.frameState.post.shaderEnabled
      ) {
        this.appliedShaderExecution = 'off';
        return false;
      }
      if (liveDeck && blend?.mode === 'gpu') {
        const outgoingFrame = blend.previousFrame;
        const showMain = this.hideLayer('main');
        let outgoingRendered = false;
        try {
          outgoingRendered = this.withDeck(liveDeck, () =>
            this.renderFeedbackDeck(outgoingFrame, payload.resetHistory, false),
          );
        } finally {
          showMain();
        }
        const showBlend = this.hideLayer('blend');
        try {
          this.feedback.setTransitionSource?.(
            outgoingRendered
              ? (liveDeck.feedback.getDisplayTexture?.() ?? null)
              : null,
          );
          return this.renderFeedbackDeck(
            payload.frameState,
            payload.resetHistory,
            true,
          );
        } finally {
          showBlend();
        }
      }
      return this.renderFeedbackDeck(
        payload.frameState,
        payload.resetHistory,
        true,
      );
    } catch (error) {
      console.warn(
        'ThreeMilkdropAdapter: render failed (potentially during fallback/transition)',
        error,
      );
      return false;
    }
  }

  /**
   * Feeds the current deck (this.feedback — see withDeck) its frame's
   * composite state and renders it: presented for the incoming deck,
   * offscreen for the outgoing deck of a live crossfade.
   */
  private renderFeedbackDeck(
    frameState: MilkdropRenderPayload['frameState'],
    resetHistory: boolean | undefined,
    present: boolean,
  ): boolean {
    const feedback = this.feedback;
    const renderer = this.renderer;
    if (!feedback || !isFeedbackCapableRenderer(renderer)) {
      return false;
    }
    const compositeState = this.buildFeedbackCompositeState(frameState);
    feedback.applyCompositeState(compositeState);
    if (present) {
      this.appliedShaderExecution = compositeState.shaderExecution;
    }
    // Shader presets get NO heuristic postprocessing profile on any
    // backend. On WebGL the app-level composer is disposed for shader
    // presets and the WebGL feedback manager never implemented
    // applyPostprocessingProfile, so the profile suite (bloom, afterimage,
    // film grain, chroma offset) silently never applied there — WebGL's
    // clean output is the visual reference. Feeding the profile to the
    // WebGPU manager made bright comp presets measurably brighter than
    // WebGL (bloom + grain + afterimage stack). MilkDrop-native post
    // effects (echo, vignette, gamma, …) still flow through
    // applyCompositeState above. The WebGPU manager keeps a working
    // display-frame afterimage/bloom/grain implementation behind
    // applyPostprocessingProfile for when profiles are deliberately
    // (re)enabled on both backends.
    feedback.applyPostprocessingProfile?.(null);
    // The warp grid carries per-pixel transforms that no uniform can, so a
    // preset whose dx/dy vary across the screen finally warps on WebGL.
    feedback.setWarpField?.(frameState.warpField ?? null);
    if (resetHistory) {
      feedback.clearHistory?.();
    }
    const audioTex = this.audioTexture.getTexture();
    if (feedback.setAudioTexture) {
      feedback.setAudioTexture(audioTex);
    } else {
      const compositeMat = (
        feedback as {
          compositeMaterial?: {
            uniforms?: Record<string, { value: unknown }>;
          };
        }
      ).compositeMaterial;
      if (audioTex && compositeMat?.uniforms?.audioTex) {
        compositeMat.uniforms.audioTex.value = audioTex;
      }
    }
    return present
      ? feedback.render(renderer, this.scene, this.camera)
      : (feedback.renderOffscreen?.(renderer, this.scene, this.camera) ??
          false);
  }

  getAudioTexture(): Texture | null {
    return this.audioTexture.getTexture();
  }

  dispose() {
    clearGroup(this.mainWaveGroup);
    clearGroup(this.customWaveGroup);
    this.customWaveLanes.delete(this.customWaveGroup);
    clearGroup(this.particleFieldGroup);
    clearGroup(this.shapesGroup);
    clearGroup(this.borderGroup);
    clearGroup(this.motionVectorGroup);
    clearGroup(this.blendWaveGroup);
    clearGroup(this.blendCustomWaveGroup);
    this.customWaveLanes.delete(this.blendCustomWaveGroup);
    clearGroup(this.blendParticleFieldGroup);
    clearGroup(this.blendShapeGroup);
    clearGroup(this.blendBorderGroup);
    clearGroup(this.blendMotionVectorGroup);
    if (!isSharedGeometry(this.background.geometry)) {
      disposeGeometry(this.background.geometry);
    }
    disposeMaterial(this.background.material);
    if (!isSharedGeometry(this.meshLines.geometry)) {
      disposeGeometry(this.meshLines.geometry);
    }
    disposeMaterial(this.meshLines.material);
    // Deliberately NOT this.batcher?.disposeWithCaches() and NOT
    // clear*GeometryCache()/clearSharedMilkdropGeometries() here: those
    // caches (proceduralMeshGeometryCache, proceduralWaveGeometryCache,
    // proceduralMotionVectorGeometryCache, BACKGROUND_GEOMETRY, the polygon
    // caches, the batching layer's static geometry/buffer pool) are
    // module-level singletons shared by every ThreeMilkdropAdapter instance
    // on the page — including pooled live browse-tile renderers and preview
    // renderers that come and go independently of the main stage. Wiping
    // them here disposes GPU buffers a still-alive sibling instance is
    // actively drawing from (e.g. a browse tile scrolling out of view was
    // observed nuking the main stage's shared background/mesh geometry mid
    // render), producing "buffer too small" WebGPU validation errors and,
    // in the worst case, a stuck-black canvas. Only release what this
    // instance exclusively owns.
    this.batcher?.dispose();
    this.outgoingDeck?.feedback.dispose();
    this.outgoingDeck = null;
    this.spareDeck?.feedback.dispose();
    this.spareDeck = null;
    this.feedback?.dispose();
    this.audioTexture.dispose();
    this.scene.remove(this.root);
    this.sceneOwner?.dispose();
  }
}

export function createMilkdropRendererAdapterCore({
  scene,
  camera,
  renderer,
  backend,
  preset,
  behavior,
  createFeedbackManager,
  batcher,
  webgpuOptimizationFlags = DEFAULT_MILKDROP_WEBGPU_OPTIMIZATION_FLAGS,
  keepSpareDeck,
}: MilkdropRendererAdapterConfig) {
  const adapter = new ThreeMilkdropAdapter({
    scene,
    camera,
    renderer: renderer ?? null,
    backend,
    behavior:
      behavior ??
      (backend === 'webgpu'
        ? WEBGPU_MILKDROP_BACKEND_BEHAVIOR
        : WEBGL_MILKDROP_BACKEND_BEHAVIOR),
    createFeedbackManager: createFeedbackManager ?? null,
    batcher: batcher ?? null,
    webgpuOptimizationFlags,
    keepSpareDeck,
  });
  if (preset) {
    adapter.setPreset(preset);
  }
  return adapter;
}

export const __milkdropRendererAdapterTestUtils = {
  syncInterpolatedProceduralWaveObject,
  syncInterpolatedProceduralCustomWaveObject,
};
