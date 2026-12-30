/**
 * Runs the WebGPU feedback pipeline, whose shaders are Three.js TSL node
 * graphs. This file owns the render targets, materials and passes; the graphs
 * are built in the files beside it (-blur, -present, -composite-nodes), and
 * preset shaders are compiled in the -shader-*.ts ones.
 *
 * The WebGPU backend does not consume the GLSL strings the WebGL path uses. It
 * builds equivalent shaders as TSL node graphs instead, which means every
 * preset shader construct needs a second lowering — from the parsed shader AST
 * to nodes.
 *
 * That duplication is the main hazard of these files: this is the second
 * of two implementations that must agree pixel-for-pixel with the first, on
 * hardware many contributors do not have. Nothing fails loudly when they
 * diverge — the preset just looks slightly wrong somewhere else. Treat
 * `bun run lab:gpu-differential` as part of editing them, not as an
 * optional follow-up.
 *
 * The file-level `noExplicitAny` suppression is deliberate: TSL's node graphs
 * are not fully typed under the repo's current module resolution.
 */
// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import {
  type Camera,
  Color,
  HalfFloatType,
  Mesh,
  NoBlending,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  type Texture,
  type Vector4,
} from 'three';
import { NodeMaterial, type RenderTarget, TSL } from 'three/webgpu';
import { isAgentMode } from '../core/agent-api.ts';
import { isLowOrMidDeviceTier } from '../core/device-profile.ts';
import { isMobileDevice } from '../utils/browser/device-detect';
import { disposeMaterial } from '../utils/three/three-dispose';
import {
  type FeedbackBackendProfile,
  getFeedbackBackendProfile,
  WEBGPU_MILKDROP_BACKEND_BEHAVIOR,
} from './backend-behavior';
import {
  BLUR_EDGE_DARKEN_DEFAULT,
  BLUR_LEVEL_SIZES,
  blurTargetSize,
  type MilkdropBlurRange,
  resolveBlurEdgeDarken,
  resolveBlurStoreRange,
} from './feedback-blur.ts';
import { MilkdropFeedbackManagerLifecycleBase } from './feedback-manager-lifecycle.ts';
import {
  applyCompositeUniformState,
  type FeedbackSceneRenderer,
  renderSceneIntoFeedbackTarget,
  resolveMilkdropBlurShaderRanges,
} from './feedback-manager-shared.ts';
import {
  type BlurMaterial,
  createGeometryOverWarpMaterial,
  createHorizontalBlurMaterial,
  createVerticalBlurMaterial,
} from './feedback-manager-webgpu-blur.ts';
import {
  bindPresetPicture,
  type CompositeUniformBag,
  createCompositeUniforms,
  createFeedbackRenderTarget,
  type FeedbackRendererLike,
  getSharedMilkdropAuxTextures,
  getSharedMilkdropTexture,
  hasOverlayBlendFeedback,
  hasOverlayReplaceFeedback,
  hasWarpTextureFeedback,
  MILKDROP_TEXTURE_FILES,
  resolveAuxTextureName,
  sampleFeedbackTarget,
} from './feedback-manager-webgpu-composite.ts';
import {
  createCompositeOutputNode,
  createFeedbackBlendOutputNode,
} from './feedback-manager-webgpu-composite-nodes.ts';
import {
  createPresentOutputNode,
  createPresentUniforms,
  PRESENT_SAVED_PLACEHOLDER,
} from './feedback-manager-webgpu-present.ts';
import {
  type MilkdropPrewarmRenderer,
  type MilkdropWebgpuCompositeIdentity,
  MilkdropWebgpuPrewarmController,
} from './feedback-manager-webgpu-prewarm';
import {
  type OutputConversionRenderer,
  renderWithoutOutputConversion,
} from './output-conversion-passthrough.ts';
import { recordMilkdropWebgpuPipelineError } from './shader-compile-diagnostics.ts';
import type {
  MilkdropFeedbackCompositeState,
  MilkdropFeedbackManager,
  MilkdropPostprocessingProfile,
  MilkdropPresetPipelineWarmupRequest,
} from './types';

const { texture, uv } = TSL;

const FULLSCREEN_QUAD_GEOMETRY = new PlaneGeometry(2, 2);

/** Reused so clearing the feedback chain allocates nothing. */
const CLEAR_HISTORY_COLOR_SCRATCH = /* @__PURE__ */ new Color();

/**
 * Identity snapshot of the inputs that force a node-graph rebuild. The state
 * wrapper is rebuilt every frame, but the program payloads and statement
 * arrays inside it are stable per compiled preset, so reference equality is
 * an exact change signal — the previous multi-KB string key concatenated the
 * full shader sources every frame just to compare them.
 */
type CompositeStateIdentity = MilkdropWebgpuCompositeIdentity;

// ~2s at 60fps: long enough to ride out beat-driven oscillation of the
// scene-resolution predicates, short enough to reclaim the cheaper feedback
// resolution soon after a preset stops needing the scene path.
const WEBGPU_SCENE_RESOLUTION_RELEASE_FRAMES = 120;

function compositeStateIdentityChanged(
  previous: CompositeStateIdentity | null,
  state: MilkdropFeedbackCompositeState,
) {
  return (
    !previous ||
    previous.shaderExecution !== state.shaderExecution ||
    previous.warp !== state.shaderPrograms.warp ||
    previous.comp !== state.shaderPrograms.comp ||
    previous.perPixelStatements !== (state.perPixelPrograms?.statements ?? null)
  );
}

class WebGPUMilkdropFeedbackManager
  extends MilkdropFeedbackManagerLifecycleBase<RenderTarget>
  implements MilkdropFeedbackManager
{
  readonly compositeScene = new Scene();
  readonly feedbackBlendScene = new Scene();
  readonly presentScene = new Scene();
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
  readonly compositeMaterial: NodeMaterial & { uniforms: CompositeUniformBag };
  readonly feedbackBlendMaterial: NodeMaterial & {
    uniforms: CompositeUniformBag;
  };
  readonly presentMaterial: NodeMaterial & {
    uniforms: ReturnType<typeof createPresentUniforms>;
  };
  readonly blurHMaterial: BlurMaterial;
  readonly blurVMaterial: BlurMaterial;
  readonly geometryOverWarpMaterial: ReturnType<
    typeof createGeometryOverWarpMaterial
  >;
  readonly sceneTarget: RenderTarget;
  readonly targets: [RenderTarget, RenderTarget];
  // Display frames ping-pong so the composite pass can sample last frame's
  // composited output (afterimage history) while writing this frame's.
  readonly displayTargets: [RenderTarget, RenderTarget];
  private displayIndex = 0;
  /** The warped previous frame on its own, for presets that read the blur. */
  readonly warpTarget: RenderTarget;
  readonly blurTargets: RenderTarget[];
  readonly blurHTargets: RenderTarget[];
  readonly blurScene = new Scene();
  readonly blurQuad: Mesh;
  private samplesBlur = false;
  private readonly blurRanges: MilkdropBlurRange[] = BLUR_LEVEL_SIZES.map(
    () => ({ scale: 1, bias: 0 }),
  );
  private blurEdgeDarken = BLUR_EDGE_DARKEN_DEFAULT;
  readonly profile: FeedbackBackendProfile;
  readonly auxTextures: Record<string, Texture>;
  compositeIdentity: CompositeStateIdentity | null = null;
  sceneResolutionReleaseCountdown = 0;
  currentOverlayTextureName: keyof typeof MILKDROP_TEXTURE_FILES | null = null;
  currentWarpTextureName: keyof typeof MILKDROP_TEXTURE_FILES | null = null;
  // Saved frames ping-pong too: the present material keeps savedTex bound
  // even when transitionAlpha=0 skips the dissolve branch, so rendering the
  // present scene INTO the texture savedTex points at trips Dawn's
  // TextureBinding|RenderAttachment same-scope validation on every save
  // after the first.
  private savedFrameTargets: [RenderTarget | null, RenderTarget | null] = [
    null,
    null,
  ];
  private savedFrameIndex = 0;
  /** Resamples one target into another; see copyTargetImage. */
  private copyPass: {
    scene: Scene;
    material: NodeMaterial;
    source: ReturnType<typeof texture>;
  } | null = null;
  private lastRenderer:
    | (FeedbackRendererLike & {
        getRenderTarget?: () => RenderTarget | null;
      })
    | null = null;
  private compositeSwapRevision = 0;
  // Warm-up materials from the previous preset swap. They are kept alive
  // until the next swap (or dispose): releasing them immediately would
  // decrement the renderer's code-keyed program refcounts and evict the very
  // pipelines the warm-up just compiled before the live materials rebuild.
  private retiredWarmMaterials: NodeMaterial[] = [];
  /**
   * Pre-fade pipeline warm-up state (see feedback-manager-webgpu-prewarm.ts):
   * the incoming preset's node graphs and their throwaway materials,
   * compiled before the fade begins and consumed by the first
   * applyCompositeState whose identity matches.
   */
  private readonly prewarm = new MilkdropWebgpuPrewarmController({
    getRenderer: () => this.lastRenderer as MilkdropPrewarmRenderer | null,
    getCamera: () => this.camera,
    getSourceCamera: () => this.lastSourceCamera,
    getWriteTarget: () => this.writeTarget,
    getSceneTarget: () => this.sceneTarget,
    // The factories are closures over THIS manager's uniforms: nodes built
    // against another manager's would bind its textures, which is
    // corruption, not warm-up.
    buildFeedbackBlendNode: (shaderPlan) =>
      createFeedbackBlendOutputNode(
        this.feedbackBlendMaterial.uniforms,
        shaderPlan.shaderPrograms,
        shaderPlan.perPixelPrograms,
      ),
    buildCompositeNode: (shaderPlan) =>
      createCompositeOutputNode(
        this.compositeMaterial.uniforms,
        shaderPlan.shaderPrograms,
      ),
  });
  /** The camera the source scene last rendered with; field-material warm
   * objects compile against it so the generated code matches the live draw. */
  private lastSourceCamera: Camera | null = null;

  constructor(
    width: number,
    height: number,
    profile: FeedbackBackendProfile = WEBGPU_MILKDROP_BACKEND_BEHAVIOR.feedbackProfile,
  ) {
    super(width, height, profile);
    this.profile = profile;
    this.camera.position.z = 1;
    this.camera.matrixAutoUpdate = false;
    this.camera.updateMatrixWorld(true);
    this.feedbackBlendScene.matrixAutoUpdate = false;
    this.compositeScene.matrixAutoUpdate = false;
    this.presentScene.matrixAutoUpdate = false;
    this.blurScene.matrixAutoUpdate = false;
    this.auxTextures = getSharedMilkdropAuxTextures();
    // The scene's geometry is the one draw that tests depth; every other
    // target takes fullscreen-quad passes only.
    this.sceneTarget = createFeedbackRenderTarget(
      width,
      height,
      this.sceneResolutionScale,
      { depthBuffer: true },
    );
    const fullscreenPassOnly = { depthBuffer: false };
    this.targets = [
      createFeedbackRenderTarget(
        width,
        height,
        this.feedbackResolutionScale,
        fullscreenPassOnly,
      ),
      createFeedbackRenderTarget(
        width,
        height,
        this.feedbackResolutionScale,
        fullscreenPassOnly,
      ),
    ];
    this.displayTargets = [
      createFeedbackRenderTarget(
        width,
        height,
        this.feedbackResolutionScale,
        fullscreenPassOnly,
      ),
      createFeedbackRenderTarget(
        width,
        height,
        this.feedbackResolutionScale,
        fullscreenPassOnly,
      ),
    ];
    this.warpTarget = createFeedbackRenderTarget(
      width,
      height,
      this.feedbackResolutionScale,
      fullscreenPassOnly,
    );
    const createBlurTarget = (share: number) =>
      createFeedbackRenderTarget(
        blurTargetSize(width, share),
        blurTargetSize(height, share),
        1,
        fullscreenPassOnly,
      );
    this.blurTargets = BLUR_LEVEL_SIZES.map(({ vertical }) =>
      createBlurTarget(vertical),
    );
    this.blurHTargets = BLUR_LEVEL_SIZES.map(({ horizontal }) =>
      createBlurTarget(horizontal),
    );

    const uniforms = createCompositeUniforms(
      this.sceneTarget.texture,
      this.targets[0].texture,
      this.auxTextures,
    );
    uniforms.internalTex.value = this.targets[1].texture;
    uniforms.blur1Tex.value = this.blurTargets[0].texture;
    uniforms.blur2Tex.value = this.blurTargets[1].texture;
    uniforms.blur3Tex.value = this.blurTargets[2].texture;
    uniforms.texelSize.value.set(
      1 / Math.max(1, this.targets[0].width),
      1 / Math.max(1, this.targets[0].height),
    );
    // MilkDrop's texsize is the size of the MAIN (feedback) texture the
    // shaders sample, not the viewport. The feedback targets run at a
    // resolution scale, and neighbor-tap shaders (game-of-life style CA
    // warp bodies do `uv + texsize.zw`) need EXACT one-texel offsets — a
    // viewport-derived texsize made every tap land ~0.95 texels off and the
    // linear filter averaged the cells dead.
    uniforms.texsize.value.set(
      this.targets[0].width,
      this.targets[0].height,
      1 / Math.max(1, this.targets[0].width),
      1 / Math.max(1, this.targets[0].height),
    );

    // The feedback-blend and composite materials share one uniform bag, so
    // applyCompositeState feeds both passes.
    const feedbackBlendMaterial = new NodeMaterial();
    feedbackBlendMaterial.outputNode = createFeedbackBlendOutputNode(uniforms);
    feedbackBlendMaterial.needsUpdate = true;
    this.feedbackBlendMaterial = Object.assign(feedbackBlendMaterial, {
      uniforms,
    });

    const compositeMaterial = new NodeMaterial();
    compositeMaterial.outputNode = createCompositeOutputNode(uniforms);
    compositeMaterial.needsUpdate = true;
    this.compositeMaterial = Object.assign(compositeMaterial, {
      uniforms,
    });

    this.blurHMaterial = createHorizontalBlurMaterial(this.warpTarget.texture);
    this.blurVMaterial = createVerticalBlurMaterial(
      this.blurHTargets[0].texture,
    );
    this.geometryOverWarpMaterial = createGeometryOverWarpMaterial(
      this.warpTarget.texture,
      this.sceneTarget.texture,
    );

    const presentUniforms = createPresentUniforms(
      this.displayTargets[0].texture,
    );
    this.snapshotTexture = PRESENT_SAVED_PLACEHOLDER;
    const presentMaterial = new NodeMaterial();
    presentMaterial.outputNode = createPresentOutputNode(presentUniforms);
    presentMaterial.needsUpdate = true;
    this.presentMaterial = Object.assign(presentMaterial, {
      uniforms: presentUniforms,
    });

    const feedbackBlendQuad = new Mesh(
      FULLSCREEN_QUAD_GEOMETRY,
      this.feedbackBlendMaterial,
    );
    const compositeQuad = new Mesh(
      FULLSCREEN_QUAD_GEOMETRY,
      this.compositeMaterial,
    );
    const presentQuad = new Mesh(
      FULLSCREEN_QUAD_GEOMETRY,
      this.presentMaterial,
    );
    this.blurQuad = new Mesh(FULLSCREEN_QUAD_GEOMETRY, this.blurHMaterial);
    this.feedbackBlendScene.add(feedbackBlendQuad);
    this.compositeScene.add(compositeQuad);
    this.presentScene.add(presentQuad);
    this.blurScene.add(this.blurQuad);
  }

  setAudioTexture(audioTexture: Texture | null): void {
    if (this.compositeMaterial?.uniforms?.audioTex) {
      this.compositeMaterial.uniforms.audioTex.value = audioTexture;
    }
  }

  /**
   * Empties the feedback chain so the next frame starts from nothing.
   *
   * Only the WebGL manager implemented this, so a `resetHistory` frame — what
   * the deterministic frame pump uses to make a capture reproducible — left
   * native WebGPU rendering on top of whatever the previous warmup had
   * accumulated. Measured with `lab:backend-diff`, that put the same-backend
   * run-to-run mismatch at a 48.9% median on WebGPU against 6.0% on WebGL,
   * which buries any real disagreement between the two.
   */
  clearHistory(): void {
    const renderer = this.lastRenderer as
      | (FeedbackRendererLike & {
          clear?: () => void;
          getClearAlpha?: () => number;
          setClearAlpha?: (alpha: number) => void;
          getClearColor?: (target: Color) => Color;
          setClearColor?: (color: Color | number, alpha?: number) => void;
        })
      | null;
    if (!renderer?.setRenderTarget) {
      return;
    }
    const previousClearAlpha = renderer.getClearAlpha?.() ?? 1;
    const previousClearColor = renderer.getClearColor?.(
      CLEAR_HISTORY_COLOR_SCRATCH,
    );
    renderer.setClearColor?.(0x000000, 0);
    for (const target of [
      this.targets[0],
      this.targets[1],
      this.displayTargets[0],
      this.displayTargets[1],
      ...this.blurTargets,
      this.sceneTarget,
      this.savedFrameTargets[0],
      this.savedFrameTargets[1],
    ]) {
      if (!target) continue;
      renderer.setRenderTarget(target);
      renderer.clear?.();
    }
    renderer.setRenderTarget(null);
    if (previousClearColor) {
      renderer.setClearColor?.(previousClearColor, previousClearAlpha);
    } else {
      renderer.setClearAlpha?.(previousClearAlpha);
    }
  }

  swap() {
    this.index = (this.index + 1) % 2;
    this.compositeMaterial.uniforms.previousTex.value = this.readTarget.texture;
  }

  /**
   * Snapshots the picture on screen for a crossfade to dissolve out of: the
   * present pass at its current alpha, so a switch made mid-blend dissolves
   * out of the half-finished blend instead of popping back to the incoming
   * preset alone. Render-target draws skip tone mapping and the output
   * encode, which the canvas present suppresses too, so the snapshot matches
   * the screen.
   */
  saveCurrentFrame(): void {
    const renderer = this.lastRenderer;
    if (!renderer?.setRenderTarget) return;
    const { width, height } = this.readTarget;
    let target = this.savedFrameTargets[this.savedFrameIndex];
    if (!target) {
      target = createFeedbackRenderTarget(width, height, 1, {
        depthBuffer: false,
      });
      this.savedFrameTargets[this.savedFrameIndex] = target;
    } else if (target.width !== width || target.height !== height) {
      target.setSize(width, height);
    }
    const previousTarget = renderer.getRenderTarget?.() ?? null;
    renderer.setRenderTarget(target);
    renderer.render(this.presentScene, this.camera);
    renderer.setRenderTarget(previousTarget);
    this.recordSnapshot(target.texture);
    this.savedFrameIndex = 1 - this.savedFrameIndex;
  }

  protected rememberRenderer(renderer: unknown) {
    this.lastRenderer = renderer as typeof this.lastRenderer;
  }

  getDisplayTexture(): Texture | null {
    return (this.presentMaterial.uniforms.currentTex.value as Texture) ?? null;
  }

  /** Also carries the display history: an afterimage-damped composite reads
   * the previous display frame, so a deck seeded without it starts that
   * term on black. */
  override seedHistoryFrom(
    renderer: unknown,
    source: { getHistoryTexture?(): Texture | null },
  ): boolean {
    if (!super.seedHistoryFrom(renderer, source)) return false;
    if (source instanceof WebGPUMilkdropFeedbackManager) {
      source.displayTargets.forEach((target, index) => {
        this.copyTargetImage(target.texture, this.displayTargets[index]);
      });
      this.displayIndex = source.displayIndex;
    }
    return true;
  }

  protected copyTargetImage(
    source: Texture,
    destination: RenderTarget,
  ): boolean {
    const renderer = this.lastRenderer;
    if (!renderer?.setRenderTarget) return false;
    if (!this.copyPass) {
      const sourceNode = texture(source);
      const material = new NodeMaterial();
      // Same render-target addressing as every other feedback pass, so the
      // copy lands upright.
      material.outputNode = sampleFeedbackTarget(sourceNode, uv());
      // A copy, not a draw: alpha must not blend against what was there.
      material.blending = NoBlending;
      material.depthTest = false;
      material.depthWrite = false;
      const scene = new Scene();
      scene.matrixAutoUpdate = false;
      scene.add(new Mesh(FULLSCREEN_QUAD_GEOMETRY, material));
      this.copyPass = { scene, material, source: sourceNode };
    }
    this.copyPass.source.value = source;
    const previousTarget = renderer.getRenderTarget?.() ?? null;
    renderer.setRenderTarget(destination);
    renderer.render(this.copyPass.scene, this.camera);
    renderer.setRenderTarget(previousTarget);
    return true;
  }

  protected createScratchTarget(like: RenderTarget): RenderTarget {
    const scratch = createFeedbackRenderTarget(like.width, like.height, 1, {
      depthBuffer: false,
    });
    if (like.texture.type !== HalfFloatType) {
      scratch.texture.type = like.texture.type;
    }
    return scratch;
  }

  applyPostprocessingProfile(
    profile: MilkdropPostprocessingProfile | null | undefined,
  ) {
    const uniforms = this.compositeMaterial.uniforms;
    const presentUniforms = this.presentMaterial.uniforms;
    const enabled = Boolean(profile?.enabled);
    // Bloom and chromatic aberration run in the PRESENT pass over the
    // composited frame; their old composite-pass versions sampled the
    // pre-comp internal image and corrupted comp-program output (the
    // noisevol green-screen bug).
    presentUniforms.postBloomStrength.value = enabled
      ? (profile?.bloomStrength ?? 0)
      : 0;
    presentUniforms.postBloomThreshold.value = profile?.bloomThreshold ?? 0.85;
    presentUniforms.postBloomRadius.value = profile?.bloomRadius ?? 0.5;
    presentUniforms.postTexelSize.value.set(
      1 / Math.max(1, this.displayTargets[0].width),
      1 / Math.max(1, this.displayTargets[0].height),
    );
    uniforms.postFilmGrainAmount.value = enabled
      ? (profile?.filmNoise ?? 0)
      : 0;
    presentUniforms.postChromaticAberration.value = enabled
      ? (profile?.chromaOffset ?? 0)
      : 0;
    // Afterimage accumulates over the display ping-pong inside the composite
    // pass (see createCompositeOutputNode) — never over the feedback chain.
    uniforms.postAfterimageDamp.value = enabled
      ? Math.max(profile?.afterimageDamp ?? 0, 0)
      : 0;
  }

  private async warmAndSwapCompositeNodes(
    renderer: FeedbackRendererLike & {
      compileAsync: (
        scene: Scene,
        camera: OrthographicCamera,
      ) => Promise<unknown>;
      getRenderTarget?: () => RenderTarget | null;
    },
    revision: number,
    feedbackBlendNode: unknown,
    compositeNode: unknown,
  ) {
    for (const material of this.retiredWarmMaterials) {
      disposeMaterial(material);
    }
    this.retiredWarmMaterials = [];

    const warmBlend = new NodeMaterial();
    warmBlend.outputNode = feedbackBlendNode as typeof warmBlend.outputNode;
    warmBlend.needsUpdate = true;
    const warmComposite = new NodeMaterial();
    warmComposite.outputNode = compositeNode as typeof warmComposite.outputNode;
    warmComposite.needsUpdate = true;

    const warmSceneFor = (material: NodeMaterial) => {
      const scene = new Scene();
      scene.matrixAutoUpdate = false;
      scene.add(new Mesh(FULLSCREEN_QUAD_GEOMETRY, material));
      return scene;
    };

    // Compile against the real feedback target so the pipeline cache key
    // (color format, sample count) matches the live passes.
    const previousTarget = renderer.getRenderTarget?.() ?? null;
    try {
      renderer.setRenderTarget(this.writeTarget);
      // Each material warms on its own scene so a rejection names its
      // program: the blend node runs the warp shader, the composite node
      // the comp one.
      for (const [material, program] of [
        [warmBlend, 'warp'],
        [warmComposite, 'comp'],
      ] as const) {
        try {
          await renderer.compileAsync(warmSceneFor(material), this.camera);
        } catch (error) {
          // Warm-up is best-effort: on failure the swap below still happens
          // and the first frame compiles synchronously, which is the old
          // behavior. The structured record is the only trace a failing
          // pipeline otherwise leaves — WebGPU has no per-program error
          // hook, and reading a WGSL compile log needs a live GPUDevice.
          recordMilkdropWebgpuPipelineError(program, error);
        }
      }
    } finally {
      try {
        renderer.setRenderTarget(previousTarget);
      } catch {
        // The renderer may have been disposed mid-warm-up.
      }
    }

    if (revision !== this.compositeSwapRevision) {
      // A newer preset superseded this swap while its pipelines compiled.
      disposeMaterial(warmBlend);
      disposeMaterial(warmComposite);
      return;
    }

    this.retiredWarmMaterials = [warmBlend, warmComposite];
    this.feedbackBlendMaterial.outputNode =
      feedbackBlendNode as typeof this.feedbackBlendMaterial.outputNode;
    this.feedbackBlendMaterial.needsUpdate = true;
    this.compositeMaterial.outputNode =
      compositeNode as typeof this.compositeMaterial.outputNode;
    this.compositeMaterial.needsUpdate = true;
  }

  /**
   * Pre-warms an incoming preset's pipelines before the fade begins — see
   * feedback-manager-webgpu-prewarm.ts for the machinery and the contract.
   * The runtime's switch gate calls this while the outgoing preset still
   * renders undisturbed; the first blended frame then installs the
   * pre-built node graphs as a pipeline cache hit instead of compiling
   * synchronously mid-blend.
   */
  async warmupPresetPipelines(
    request: MilkdropPresetPipelineWarmupRequest,
  ): Promise<boolean> {
    return this.prewarm.warmup(request);
  }

  applyCompositeState(state: MilkdropFeedbackCompositeState) {
    const blurShaderRanges = resolveMilkdropBlurShaderRanges(
      state.perPixelVariables,
    );
    if (compositeStateIdentityChanged(this.compositeIdentity, state)) {
      // The bound per-frame registers belong to the outgoing preset's
      // bodies; the rebuild below re-binds whatever the new ones read.
      (
        this.compositeMaterial.uniforms.perFrameVariables as
          | Map<string, unknown>
          | undefined
      )?.clear();
      this.compositeIdentity = {
        shaderExecution: state.shaderExecution,
        warp: state.shaderPrograms.warp,
        comp: state.shaderPrograms.comp,
        perPixelStatements: state.perPixelPrograms?.statements ?? null,
      };
      // MilkDrop rolls rand_preset once per preset load; shader-program
      // changes are a close-enough signal for a fresh draw.
      const randUniform = this.compositeMaterial.uniforms.rand_preset;
      if (
        randUniform &&
        typeof (randUniform.value as Vector4)?.set === 'function'
      ) {
        (randUniform.value as Vector4).set(
          Math.random(),
          Math.random(),
          Math.random(),
          Math.random(),
        );
      }
      const stashed = this.prewarm.consumeFor(state);
      if (stashed) {
        // The pipelines for exactly these programs were compiled before the
        // fade began (warmupPresetPipelines); installing the pre-built graphs
        // is a cache hit on the first blended frame, not a compile — the
        // node-graph build and pipeline creation that a 120Hz tab measured
        // as 258–433ms single frames at fade start have already been paid.
        // The warm materials retire through retiredWarmMaterials so their
        // program refcounts outlive the live materials' first render.
        //
        // The revision bump invalidates any still-warming swap from a
        // previous preset's apply: without it, that older async swap would
        // pass its own revision check here and overwrite the stash's graphs
        // with the OUTGOING preset's styling mid-blend.
        this.compositeSwapRevision += 1;
        this.retiredWarmMaterials.push(...stashed.warmMaterials);
        this.feedbackBlendMaterial.outputNode =
          stashed.feedbackBlendNode as typeof this.feedbackBlendMaterial.outputNode;
        this.feedbackBlendMaterial.needsUpdate = true;
        this.compositeMaterial.outputNode =
          stashed.compositeNode as typeof this.compositeMaterial.outputNode;
        this.compositeMaterial.needsUpdate = true;
      } else {
        // No stash for this state — the pending one (if any) is stale, and
        // any still-compiling warm-up for it must not stash a graph nobody
        // will consume.
        this.prewarm.discardPending();
        const nextFeedbackBlendNode = createFeedbackBlendOutputNode(
          this.feedbackBlendMaterial.uniforms,
          state.shaderPrograms,
          state.perPixelPrograms,
        );
        const nextCompositeNode = createCompositeOutputNode(
          this.compositeMaterial.uniforms,
          state.shaderPrograms,
        );
        const revision = ++this.compositeSwapRevision;
        const renderer = this.lastRenderer as
          | (FeedbackRendererLike & {
              compileAsync?: (
                scene: Scene,
                camera: OrthographicCamera,
              ) => Promise<unknown>;
              getRenderTarget?: () => RenderTarget | null;
            })
          | null;
        // Agent mode (headless captures, labs, e2e) pumps simulation frames
        // synchronously and reads the canvas immediately after a preset apply;
        // a deferred swap would capture the previous preset's styling and trip
        // duplicate-frame guards. Those environments run desktop GPUs where the
        // synchronous pipeline compile is cheap, so they keep the direct path.
        if (renderer?.compileAsync && !isAgentMode()) {
          // Progressive apply, mirroring the WebGL manager: assigning the new
          // output nodes directly makes the next render create their pipelines
          // through the synchronous createRenderPipeline — on mobile drivers
          // (Adreno) that is a multi-second GPU-task stall for shader-heavy
          // presets. Warm the pipelines through compileAsync on throwaway
          // materials first; the live swap then hits the renderer's
          // code-keyed program cache and the driver's pipeline cache.
          void this.warmAndSwapCompositeNodes(
            renderer as FeedbackRendererLike & {
              compileAsync: (
                scene: Scene,
                camera: OrthographicCamera,
              ) => Promise<unknown>;
              getRenderTarget?: () => RenderTarget | null;
            },
            revision,
            nextFeedbackBlendNode,
            nextCompositeNode,
          );
        } else {
          this.feedbackBlendMaterial.outputNode = nextFeedbackBlendNode;
          this.feedbackBlendMaterial.needsUpdate = true;
          this.compositeMaterial.outputNode = nextCompositeNode;
          this.compositeMaterial.needsUpdate = true;
        }
      }
    }

    const needsSceneResolution =
      state.shaderExecution === 'direct' ||
      Math.abs(state.zoom - 1) > 0.0001 ||
      state.videoEchoOrientation !== 0 ||
      state.feedbackTexture > 0.5 ||
      hasOverlayReplaceFeedback(state) ||
      hasOverlayBlendFeedback(state) ||
      hasWarpTextureFeedback(state) ||
      state.brighten > 0.5 ||
      state.darken > 0.5 ||
      state.darkenCenter > 0.5 ||
      state.solarize > 0.5 ||
      state.invert > 0.5 ||
      (state.redBlueStereo ?? 0) > 0.5 ||
      Math.abs(state.gammaAdj - 1) > 0.0001;
    // Several of the inputs above (zoom, brighten, solarize, gammaAdj, …) are
    // per-frame MilkDrop variables that presets animate across the
    // thresholds, and a scale change triggers resize() — a destroy/recreate
    // of every render target. Latch upward immediately (correctness needs
    // the scene-resolution path the frame it's requested) but only release
    // after the condition has been continuously false for a cooldown, so a
    // beat-driven preset can't thrash target reallocation at beat rate.
    if (needsSceneResolution) {
      this.sceneResolutionReleaseCountdown =
        WEBGPU_SCENE_RESOLUTION_RELEASE_FRAMES;
    } else if (this.sceneResolutionReleaseCountdown > 0) {
      this.sceneResolutionReleaseCountdown -= 1;
    }
    const holdSceneResolution =
      needsSceneResolution || this.sceneResolutionReleaseCountdown > 0;
    const nextResolutionScale = holdSceneResolution
      ? this.sceneResolutionScale
      : this.feedbackResolutionScale *
        this.adaptiveFeedbackResolutionMultiplier;
    if (
      Math.abs(nextResolutionScale - this.currentFeedbackResolutionScale) >
      0.0001
    ) {
      this.currentFeedbackResolutionScale = nextResolutionScale;
      this.resize(this.viewportWidth, this.viewportHeight);
    }

    const overlayTextureName = resolveAuxTextureName(
      state.overlayTextureSource,
    );
    const warpTextureName = resolveAuxTextureName(state.warpTextureSource);
    if (overlayTextureName !== this.currentOverlayTextureName) {
      this.currentOverlayTextureName = overlayTextureName;
      if (
        overlayTextureName &&
        !['noise', 'perlin', 'simplex'].includes(overlayTextureName)
      ) {
        this.compositeMaterial.uniforms[`${overlayTextureName}Tex`].value =
          getSharedMilkdropTexture(
            MILKDROP_TEXTURE_FILES[overlayTextureName],
            overlayTextureName === 'aura',
          );
      }
    }
    if (warpTextureName !== this.currentWarpTextureName) {
      this.currentWarpTextureName = warpTextureName;
      if (
        warpTextureName &&
        !['noise', 'perlin', 'simplex'].includes(warpTextureName)
      ) {
        this.compositeMaterial.uniforms[`${warpTextureName}Tex`].value =
          getSharedMilkdropTexture(
            MILKDROP_TEXTURE_FILES[warpTextureName],
            warpTextureName === 'aura',
          );
      }
    }

    // glyph and organic have no slot in the overlay/warp table above, but the
    // same controls can select them by id.
    for (const id of [state.overlayTextureSource, state.warpTextureSource]) {
      if (id > 11.5 && id < 13.5) {
        const source = id < 12.5 ? 'glyph' : 'organic';
        bindPresetPicture(
          source,
          this.compositeMaterial.uniforms[`${source}Tex`],
        );
      }
    }

    this.compositeMaterial.uniforms.mixAlpha.value = state.mixAlpha;
    this.compositeMaterial.uniforms.zoom.value = state.zoom;
    this.compositeMaterial.uniforms.videoEchoOrientation.value =
      state.videoEchoOrientation;
    this.compositeMaterial.uniforms.feedbackTexture.value =
      state.feedbackTexture;
    applyCompositeUniformState(
      this.compositeMaterial.uniforms,
      state,
      blurShaderRanges,
    );
    this.samplesBlur = state.samplesBlur;
    blurShaderRanges.forEach((range, level) => {
      Object.assign(this.blurRanges[level], range);
    });
    this.blurEdgeDarken = resolveBlurEdgeDarken(state.perPixelVariables);
    const perPixelVariables = state.perPixelVariables;
    for (let vector = 0; vector < 8; vector += 1) {
      const base = vector * 4;
      (this.compositeMaterial.uniforms.perPixelQ[vector].value as Vector4).set(
        perPixelVariables?.[`q${base + 1}`] ?? 0,
        perPixelVariables?.[`q${base + 2}`] ?? 0,
        perPixelVariables?.[`q${base + 3}`] ?? 0,
        perPixelVariables?.[`q${base + 4}`] ?? 0,
      );
      (this.compositeMaterial.uniforms.perPixelT[vector].value as Vector4).set(
        perPixelVariables?.[`t${base + 1}`] ?? 0,
        perPixelVariables?.[`t${base + 2}`] ?? 0,
        perPixelVariables?.[`t${base + 3}`] ?? 0,
        perPixelVariables?.[`t${base + 4}`] ?? 0,
      );
    }
    // Per-frame registers the directly executed bodies read (`tele`,
    // `hordist`, …), bound by the executor on first read. Same source and
    // same zero default as the WebGL path's per-frame uniforms; non-finite
    // values are clamped to 0 for the same reason the warp bases below are.
    const perFrameVariableUniforms = this.compositeMaterial.uniforms
      .perFrameVariables as Map<string, { value: number }> | undefined;
    if (perFrameVariableUniforms) {
      for (const [name, node] of perFrameVariableUniforms) {
        const value = perPixelVariables?.[name];
        node.value =
          typeof value === 'number' && Number.isFinite(value) ? value : 0;
      }
    }
    // Per-frame bases for the warp variables the per-pixel program may
    // overwrite. Read off the same variable bag q/t come from rather than
    // plumbed through MilkdropFeedbackCompositeState, and guarded the way
    // renderer-helpers/feedback-composite.ts guards zoom/rot/dx/dy: the bag is
    // preset-controlled and the warp divides by zoom, so one NaN would take the
    // whole feedback chain to a black frame.
    const readWarpBase = (key: string, fallback: number) => {
      const value = perPixelVariables?.[key];
      return typeof value === 'number' && Number.isFinite(value)
        ? value
        : fallback;
    };
    const warpCentreScaleUniform =
      this.compositeMaterial.uniforms.warpCenterScale;
    if (
      warpCentreScaleUniform &&
      typeof (warpCentreScaleUniform.value as Vector4)?.set === 'function'
    ) {
      (warpCentreScaleUniform.value as Vector4).set(
        readWarpBase('cx', 0.5),
        readWarpBase('cy', 0.5),
        readWarpBase('sx', 1),
        readWarpBase('sy', 1),
      );
    }
    if (this.compositeMaterial.uniforms.warpZoomExponent) {
      this.compositeMaterial.uniforms.warpZoomExponent.value = readWarpBase(
        'zoomexp',
        1,
      );
    }
    const aspect =
      Number.isFinite(state.aspect) && state.aspect > 0 ? state.aspect : 1;
    const aspectX = aspect < 1 ? aspect : 1;
    const aspectY = aspect > 1 ? 1 / aspect : 1;
    const aspectUniform = this.compositeMaterial.uniforms.aspect;
    if (
      aspectUniform &&
      typeof (aspectUniform.value as Vector4)?.set === 'function'
    ) {
      (aspectUniform.value as Vector4).set(
        aspectX,
        aspectY,
        1 / aspectX,
        1 / aspectY,
      );
    }
  }

  render(renderer: FeedbackRendererLike, scene: Scene, camera: Camera) {
    return this.renderFrame(renderer, scene, camera, true);
  }

  /** The outgoing deck of a live crossfade: composites into the display
   * target, which the incoming deck's present pass samples. */
  renderOffscreen(
    renderer: FeedbackRendererLike,
    scene: Scene,
    camera: Camera,
  ) {
    return this.renderFrame(renderer, scene, camera, false);
  }

  private renderFrame(
    renderer: FeedbackRendererLike,
    scene: Scene,
    camera: Camera,
    present: boolean,
  ) {
    this.lastRenderer = renderer;
    this.lastSourceCamera = camera;
    this.compositeMaterial.uniforms.currentTex.value = this.sceneTarget.texture;

    renderSceneIntoFeedbackTarget(
      renderer as FeedbackSceneRenderer,
      scene,
      camera,
      this.sceneTarget,
    );

    this.compositeMaterial.uniforms.texelSize.value.set(
      1 / Math.max(1, this.readTarget.width),
      1 / Math.max(1, this.readTarget.height),
    );
    this.compositeMaterial.uniforms.previousTex.value = this.readTarget.texture;

    // Internal frame (feedback loop): warped previous + fresh geometry.
    const { geometryAmount } = this.compositeMaterial.uniforms;
    if (this.samplesBlur) {
      // MilkDrop blurs between the two, so they take a pass each here.
      geometryAmount.value = 0;
      renderer.setRenderTarget(this.warpTarget);
      renderer.render(this.feedbackBlendScene, this.camera);
      this.renderBlurPasses(renderer);
      this.blurQuad.material = this.geometryOverWarpMaterial;
      renderer.setRenderTarget(this.writeTarget);
      renderer.render(this.blurScene, this.camera);
    } else {
      geometryAmount.value = 1;
      renderer.setRenderTarget(this.writeTarget);
      renderer.render(this.feedbackBlendScene, this.camera);
    }

    // Display frame: comp program + post effects over the internal frame.
    // Never fed back — MilkDrop's comp output is display-only. The display
    // targets ping-pong: the composite samples the retired half as the
    // afterimage history while writing the other.
    this.compositeMaterial.uniforms.internalTex.value =
      this.writeTarget.texture;
    this.compositeMaterial.uniforms.warpTex.value = this.writeTarget.texture;
    // Ping-pong only while the afterimage accumulator is active: alternating
    // the render target and the present's currentTex binding every frame
    // churns bind groups for nothing when the history is never read.
    const afterimageActive =
      (this.compositeMaterial.uniforms.postAfterimageDamp.value as number) >
      0.0001;
    const writeIndex = afterimageActive ? this.displayIndex : 0;
    const displayWrite = this.displayTargets[writeIndex];
    const displayHistory = this.displayTargets[1 - writeIndex];
    this.compositeMaterial.uniforms.displayHistoryTex.value =
      displayHistory.texture;
    renderer.setRenderTarget(displayWrite);
    renderer.render(this.compositeScene, this.camera);
    this.presentMaterial.uniforms.currentTex.value = displayWrite.texture;
    if (afterimageActive) {
      this.displayIndex = 1 - this.displayIndex;
    }

    // The WebGL feedback path presents through toneMapped=false
    // ShaderMaterials, so its output is never ACES-tone-mapped and never gets
    // an output color-space encode (raw ShaderMaterials skip the
    // colorspace_fragment chunk). The WebGPU common renderer applies BOTH to
    // every output-target render regardless of material flags — the
    // linear→sRGB encode alone lifted geiss-game-of-life from ~14 to ~49
    // mean luminance vs WebGL. Suspend tone mapping AND the output
    // color-space transform around the present to match WebGL's luminance.
    if (present) {
      renderWithoutOutputConversion(
        renderer as FeedbackRendererLike & OutputConversionRenderer,
        () => {
          renderer.setRenderTarget(null);
          renderer.render(this.presentScene, this.camera);
        },
      );
    }
    this.swap();
    return true;
  }

  /** The WebGL twin is in feedback-manager-shared.ts. */
  private renderBlurPasses(renderer: FeedbackRendererLike) {
    let source: Texture = this.warpTarget.texture;
    let sourceWidth = this.viewportWidth;
    for (let level = 0; level < BLUR_LEVEL_SIZES.length; level += 1) {
      const hTarget = this.blurHTargets[level];
      const vTarget = this.blurTargets[level];
      const store = resolveBlurStoreRange(this.blurRanges, level);

      const horizontal = this.blurHMaterial.uniforms;
      horizontal.sourceTex.value = source;
      horizontal.texelStep.value = 1 / sourceWidth;
      horizontal.storeScale.value = store.scale;
      horizontal.storeBias.value = store.bias;
      this.blurQuad.material = this.blurHMaterial;
      renderer.setRenderTarget(hTarget);
      renderer.render(this.blurScene, this.camera);

      const vertical = this.blurVMaterial.uniforms;
      vertical.sourceTex.value = hTarget.texture;
      vertical.texelStep.value = 1 / hTarget.height;
      vertical.edgeDarken.value = level === 0 ? this.blurEdgeDarken : 0;
      this.blurQuad.material = this.blurVMaterial;
      renderer.setRenderTarget(vTarget);
      renderer.render(this.blurScene, this.camera);

      source = vTarget.texture;
      sourceWidth = vTarget.width;
    }
  }

  resize(width: number, height: number) {
    this.viewportWidth = width;
    this.viewportHeight = height;
    const sceneWidth = Math.max(
      1,
      Math.round(width * this.sceneResolutionScale),
    );
    const sceneHeight = Math.max(
      1,
      Math.round(height * this.sceneResolutionScale),
    );
    const feedbackWidth = Math.max(
      1,
      Math.round(width * this.currentFeedbackResolutionScale),
    );
    const feedbackHeight = Math.max(
      1,
      Math.round(height * this.currentFeedbackResolutionScale),
    );
    const feedback = (target: RenderTarget | null, keepImage: boolean) => ({
      target,
      width: feedbackWidth,
      height: feedbackHeight,
      keepImage,
    });
    this.resizeTargets([
      // Redrawn from scratch every frame before anything reads them.
      {
        target: this.sceneTarget,
        width: sceneWidth,
        height: sceneHeight,
        keepImage: false,
      },
      feedback(this.writeTarget, false),
      feedback(this.warpTarget, false),
      // The warp shader reads the blur that the frame before left behind.
      ...BLUR_LEVEL_SIZES.flatMap(({ horizontal, vertical }, level) => [
        {
          target: this.blurTargets[level],
          width: blurTargetSize(width, vertical),
          height: blurTargetSize(height, vertical),
          keepImage: true,
        },
        {
          target: this.blurHTargets[level],
          width: blurTargetSize(width, horizontal),
          height: blurTargetSize(height, horizontal),
          keepImage: false,
        },
      ]),
      // The feedback history the next frame warps.
      feedback(this.readTarget, true),
      // The afterimage history and the frame a snapshot is drawn from.
      feedback(this.displayTargets[0], true),
      feedback(this.displayTargets[1], true),
      // The snapshots a crossfade dissolves out of.
      feedback(this.savedFrameTargets[0], true),
      feedback(this.savedFrameTargets[1], true),
    ]);
    this.compositeMaterial.uniforms.texelSize.value.set(
      1 / Math.max(1, feedbackWidth),
      1 / Math.max(1, feedbackHeight),
    );
    // Feedback-target size, not viewport — see the constructor note on
    // one-texel neighbor taps.
    this.compositeMaterial.uniforms.texsize.value.set(
      feedbackWidth,
      feedbackHeight,
      1 / Math.max(1, feedbackWidth),
      1 / Math.max(1, feedbackHeight),
    );
  }

  dispose() {
    // Invalidate any in-flight pipeline warm-up so it cannot swap nodes onto
    // disposed materials.
    this.compositeSwapRevision += 1;
    // Same for the pre-fade pre-warm: its warm materials and field objects
    // reference this manager's uniforms and targets.
    this.prewarm.discardPending();
    for (const material of this.retiredWarmMaterials) {
      disposeMaterial(material);
    }
    this.retiredWarmMaterials = [];
    if (
      this.adaptiveResizeFrameId !== null &&
      typeof cancelAnimationFrame === 'function'
    ) {
      cancelAnimationFrame(this.adaptiveResizeFrameId);
      this.adaptiveResizeFrameId = null;
    }
    this.sceneTarget.dispose();
    this.targets.forEach((target) => target.dispose());
    this.displayTargets.forEach((target) => target.dispose());
    this.warpTarget.dispose();
    for (const target of [...this.blurTargets, ...this.blurHTargets]) {
      target.dispose();
    }
    for (const target of this.savedFrameTargets) {
      target?.dispose();
    }
    this.savedFrameTargets = [null, null];
    if (this.copyPass) {
      disposeMaterial(this.copyPass.material);
      this.copyPass = null;
    }
    disposeMaterial(this.compositeMaterial);
    disposeMaterial(this.feedbackBlendMaterial);
    disposeMaterial(this.presentMaterial);
    disposeMaterial(this.blurHMaterial);
    disposeMaterial(this.blurVMaterial);
    disposeMaterial(this.geometryOverWarpMaterial);
    this.compositeScene.clear();
    this.feedbackBlendScene.clear();
    this.presentScene.clear();
    this.blurScene.clear();
  }
}

export function createMilkdropWebGPUFeedbackManager(
  width: number,
  height: number,
) {
  return new WebGPUMilkdropFeedbackManager(
    width,
    height,
    getFeedbackBackendProfile('webgpu', {
      mobile: isMobileDevice(),
      lowTier: isLowOrMidDeviceTier(),
    }),
  );
}
