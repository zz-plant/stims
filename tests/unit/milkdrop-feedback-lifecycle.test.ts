import { describe, expect, test } from 'bun:test';
import { Texture } from 'three';
import {
  type FeedbackLifecyclePresentMaterial,
  type FeedbackLifecycleRenderTarget,
  type FeedbackTargetResize,
  MilkdropFeedbackManagerLifecycleBase,
} from '../../src/js/milkdrop/feedback-manager-lifecycle.ts';

class FakeTarget implements FeedbackLifecycleRenderTarget {
  texture = new Texture();
  disposed = false;
  resizeCount = 0;

  constructor(
    public width: number,
    public height: number,
  ) {}

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.resizeCount += 1;
  }

  dispose(): void {
    this.disposed = true;
  }
}

class TestFeedbackLifecycle extends MilkdropFeedbackManagerLifecycleBase<FakeTarget> {
  protected targets: readonly FakeTarget[];
  protected presentMaterial: FeedbackLifecyclePresentMaterial;
  copies: Array<{ source: Texture; destination: FakeTarget }> = [];
  scratches: FakeTarget[] = [];
  resizes: Array<{ width: number; height: number }> = [];
  rememberedRenderers: unknown[] = [];
  copySucceeds = true;

  constructor(width: number, height: number) {
    super(width, height, {
      sceneResolutionScale: 1,
      feedbackResolutionScale: 1,
      supportsHalfFloat: true,
      supportsMipmaps: true,
      maxBlurPasses: 3,
      useDirectPresent: false,
    } as never);
    this.targets = [
      new FakeTarget(width, height),
      new FakeTarget(width, height),
    ];
    this.presentMaterial = {
      uniforms: {
        transitionAlpha: { value: 0 },
        patternAspect: { value: 1 },
        savedTex: { value: null },
        savedDrift: { value: 1 },
      },
    };
  }

  resize(width: number, height: number): void {
    this.resizes.push({ width, height });
  }

  protected copyTargetImage(source: Texture, destination: FakeTarget): boolean {
    if (!this.copySucceeds) return false;
    this.copies.push({ source, destination });
    return true;
  }

  protected createScratchTarget(like: FakeTarget): FakeTarget {
    const scratch = new FakeTarget(like.width, like.height);
    this.scratches.push(scratch);
    return scratch;
  }

  protected rememberRenderer(renderer: unknown): void {
    this.rememberedRenderers.push(renderer);
  }

  exposeRecordSnapshot(tex: Texture) {
    this.recordSnapshot(tex);
  }

  exposeResizeTargets(
    resizes: ReadonlyArray<FeedbackTargetResize<FakeTarget>>,
  ) {
    this.resizeTargets(resizes);
  }

  getUniforms() {
    return this.presentMaterial.uniforms;
  }
}

describe('MilkdropFeedbackManagerLifecycleBase', () => {
  test('setTransitionBlend syncs transitionAlpha and patternAspect', () => {
    const lifecycle = new TestFeedbackLifecycle(1280, 720);
    lifecycle.setTransitionBlend(0.65);

    expect(lifecycle.getUniforms().transitionAlpha.value).toBe(0.65);
    expect(lifecycle.getUniforms().patternAspect.value).toBeCloseTo(
      1280 / 720,
      5,
    );
  });

  test('setTransitionSource toggles savedDrift and preserves snapshot fallback', () => {
    const lifecycle = new TestFeedbackLifecycle(800, 600);
    const snap = new Texture();
    const live = new Texture();

    lifecycle.exposeRecordSnapshot(snap);
    expect(lifecycle.getUniforms().savedTex.value).toBe(snap);

    lifecycle.setTransitionSource(live);
    expect(lifecycle.getUniforms().savedTex.value).toBe(live);
    expect(lifecycle.getUniforms().savedDrift.value).toBe(0);

    // Recording a new snapshot while live crossfade is active does not overwrite live source
    const snap2 = new Texture();
    lifecycle.exposeRecordSnapshot(snap2);
    expect(lifecycle.getUniforms().savedTex.value).toBe(live);

    // Clearing live source restores latest snapshot and re-enables drift
    lifecycle.setTransitionSource(null);
    expect(lifecycle.getUniforms().savedTex.value).toBe(snap2);
    expect(lifecycle.getUniforms().savedDrift.value).toBe(1);
  });

  test('seedHistoryFrom copies incoming deck history into readTarget and handles missing history', () => {
    const lifecycle = new TestFeedbackLifecycle(640, 480);
    const historyTex = new Texture();
    const fakeRenderer = { id: 'r1' };

    expect(lifecycle.seedHistoryFrom(fakeRenderer, {})).toBe(false);
    expect(lifecycle.rememberedRenderers).toHaveLength(0);

    expect(
      lifecycle.seedHistoryFrom(fakeRenderer, {
        getHistoryTexture: () => historyTex,
      }),
    ).toBe(true);
    expect(lifecycle.rememberedRenderers).toEqual([fakeRenderer]);
    expect(lifecycle.copies).toHaveLength(1);
    expect(lifecycle.copies[0]?.source).toBe(historyTex);
    expect(lifecycle.copies[0]?.destination).toBe(lifecycle.readTarget);
  });

  test('resizeTargets preserves target pixels via scratch copy when keepImage is true', () => {
    const lifecycle = new TestFeedbackLifecycle(640, 480);
    const keepTarget = new FakeTarget(640, 480);
    const dropTarget = new FakeTarget(640, 480);

    lifecycle.exposeResizeTargets([
      { target: keepTarget, width: 320, height: 240, keepImage: true },
      { target: dropTarget, width: 320, height: 240, keepImage: false },
      { target: keepTarget, width: 320, height: 240, keepImage: true }, // no-op same size
    ]);

    expect(keepTarget.width).toBe(320);
    expect(keepTarget.height).toBe(240);
    expect(keepTarget.resizeCount).toBe(1);
    expect(dropTarget.resizeCount).toBe(1);
    expect(lifecycle.scratches).toHaveLength(1);
    expect(lifecycle.scratches[0]?.disposed).toBe(true);
    // Two copies for keepTarget: original -> scratch, then scratch -> resized target
    expect(lifecycle.copies).toHaveLength(2);
    expect(lifecycle.copies[0]?.source).toBe(keepTarget.texture);
    expect(lifecycle.copies[1]?.destination).toBe(keepTarget);
  });

  test('setAdaptiveQuality clamps multiplier, resizes immediately on downgrade, and ignores no-ops', () => {
    const lifecycle = new TestFeedbackLifecycle(1000, 500);
    lifecycle.setAdaptiveQuality({ feedbackResolutionMultiplier: 1.0 });
    expect(lifecycle.resizes).toHaveLength(0);

    // Downgrade resizes synchronously
    lifecycle.setAdaptiveQuality({ feedbackResolutionMultiplier: 0.2 });
    expect(lifecycle.resizes).toHaveLength(1);

    // Repeating same clamped floor (0.45) is a no-op
    lifecycle.setAdaptiveQuality({ feedbackResolutionMultiplier: 0.45 });
    expect(lifecycle.resizes).toHaveLength(1);
  });
});
