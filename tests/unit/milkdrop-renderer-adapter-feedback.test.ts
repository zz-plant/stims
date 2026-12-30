import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import type { Vector2 } from 'three';
import {
  HalfFloatType,
  LinearFilter,
  OrthographicCamera,
  Scene,
  type ShaderMaterial,
  Texture,
  WebGLRenderer,
} from 'three';
import { createMilkdropRendererAdapterCore } from '../../src/js/milkdrop/renderer-adapter.ts';
import { createMilkdropRendererAdapter } from '../../src/js/milkdrop/renderer-adapter-factory.ts';
import { buildFeedbackCompositeState } from '../../src/js/milkdrop/renderer-helpers/feedback-composite.ts';
import type {
  MilkdropFeedbackCompositeState,
  MilkdropFeedbackManager,
} from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { setWebGpuForceMode } from '../../src/js/milkdrop/webgpu-query-override.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

describe('milkdrop renderer adapter feedback pipeline', () => {
  test('forwards gamma-adjusted post state into feedback uniforms', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Gamma Feedback
fGammaAdj=1.85
video_echo=1
      `.trim(),
      { id: 'gamma-feedback' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = Object.create(
      WebGLRenderer.prototype,
    ) as WebGLRenderer;
    fakeRenderer.getSize = (target: Vector2) => target.set(640, 360);
    fakeRenderer.setRenderTarget = () => fakeRenderer;
    fakeRenderer.render = () => fakeRenderer;

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: {
          compositeMaterial: ShaderMaterial;
        } | null;
      }
    ).feedback;

    expect(feedback).not.toBeNull();
    expect(feedback?.compositeMaterial.uniforms.gammaAdj.value).toBeCloseTo(
      1.85,
      6,
    );
  });

  test('passes semantic feedback state to the feedback manager', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Feedback Contract
video_echo=1
      `.trim(),
      { id: 'feedback-contract' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    let renderCalls = 0;
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      render() {
        renderCalls += 1;
        return true;
      },
      swap() {},
      resize() {},
      dispose() {},
    } as MilkdropFeedbackManager;

    const renderer = {
      getSize: (target: Vector2) => target.set(320, 180),
      render() {},
      setRenderTarget() {},
    };
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      renderer,
      backend: 'webgl',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);
    expect(renderCalls).toBe(1);
    expect(compositeStates[0]?.mixAlpha).toBe(0);
    expect(compositeStates[0]?.videoEchoAlpha).toBe(0);
    expect(compositeStates[0]?.videoEchoOrientation).toBe(0);
    expect(compositeStates[0]?.signalTime).toBeCloseTo(
      frameState.signals.time,
      6,
    );
  });

  test.each(['webgl', 'webgpu'] as const)(
    'routes video echo orientation through the feedback composite state on %s',
    (backend) => {
      const preset = compileMilkdropPresetSource(
        `
title=Feedback Orientation Routing
video_echo=1
video_echo_alpha=0.42
video_echo_zoom=1.11
warp_shader=warp=0.6
comp_shader=mix=0.25
video_echo_orientation=3
        `.trim(),
        { id: `feedback-orientation-routing-${backend}` },
      );

      const frameState = createMilkdropVM(preset).step(makeSignals());
      const compositeStates: MilkdropFeedbackCompositeState[] = [];
      const feedback = {
        applyCompositeState(state: MilkdropFeedbackCompositeState) {
          compositeStates.push(state);
        },
        render() {
          return true;
        },
        swap() {},
        resize() {},
        dispose() {},
      } as MilkdropFeedbackManager;

      const adapter = createMilkdropRendererAdapterCore({
        scene: new Scene(),
        camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
        renderer: {
          getSize: (target: Vector2) => target.set(320, 180),
          render() {},
          setRenderTarget() {},
        },
        backend,
        createFeedbackManager: () => feedback,
      });

      adapter.attach();
      expect(
        adapter.render({
          frameState,
          blendState: null,
        }),
      ).toBe(true);

      expect(compositeStates[0]).toMatchObject({
        mixAlpha: 0.25,
        videoEchoAlpha: 0.42,
        videoEchoOrientation: 3,
        zoom: frameState.post.videoEchoZoom,
        warpScale: frameState.post.shaderControls.warpScale,
      });
    },
  );

  test.each(['webgl', 'webgpu'] as const)(
    'keeps the echo orientation for warp-shader presets on %s',
    (backend) => {
      // Echo reaches the display stage as a second, reoriented draw, so a
      // warp-shader preset keeps its orientation: the flip never touches the
      // accumulator the warp shader feeds.
      const preset = compileMilkdropPresetSource(
        `
title=Feedback Orientation Gating
video_echo=1
video_echo_alpha=0.42
video_echo_orientation=3
[warp_shader]
shader_body {
  ret = uv.xxx;
}
        `.trim(),
        { id: `feedback-orientation-gating-${backend}` },
      );
      expect(preset.ir.post.shaderPrograms.warp).not.toBeNull();

      const frameState = createMilkdropVM(preset).step(makeSignals());
      const compositeStates: MilkdropFeedbackCompositeState[] = [];
      const feedback = {
        applyCompositeState(state: MilkdropFeedbackCompositeState) {
          compositeStates.push(state);
        },
        render() {
          return true;
        },
        swap() {},
        resize() {},
        dispose() {},
      } as MilkdropFeedbackManager;

      const adapter = createMilkdropRendererAdapterCore({
        scene: new Scene(),
        camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
        renderer: {
          getSize: (target: Vector2) => target.set(320, 180),
          render() {},
          setRenderTarget() {},
        },
        backend,
        createFeedbackManager: () => feedback,
      });

      adapter.attach();
      expect(
        adapter.render({
          frameState,
          blendState: null,
        }),
      ).toBe(true);

      // Echo is a display-stage blend now, so the orientation flip only
      // reorients the echoed copy and is safe for warp-shader presets. It
      // was suppressed while the flip was applied to the accumulator, where
      // it rotated the carried history and flipped whole shader themes.
      expect(compositeStates[0]).toMatchObject({
        videoEchoAlpha: 0.42,
        videoEchoOrientation: 3,
      });
    },
  );

  test('routes red-blue stereo flag through the feedback composite state', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Feedback Stereo Routing
bRedBlueStereo=1
      `.trim(),
      { id: 'feedback-red-blue-stereo-routing' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      render() {
        return true;
      },
      swap() {},
      resize() {},
      dispose() {},
    } as MilkdropFeedbackManager;

    const adapter = createMilkdropRendererAdapterCore({
      scene: new Scene(),
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgl',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);

    expect(compositeStates[0]?.redBlueStereo).toBe(1);
  });

  test('keeps beat and beat pulse distinct in the feedback composite state', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Feedback Beat Routing
video_echo=1
comp_shader=mix=0.25 + beat_pulse * 0.2
      `.trim(),
      { id: 'feedback-beat-routing' },
    );

    const frameState = createMilkdropVM(preset).step(
      makeSignals({
        beat: 0,
        beatPulse: 0.37,
        beat_pulse: 0.37,
        transient: 0,
        spectralFlux: 0,
      }),
    );
    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      render() {
        return true;
      },
      swap() {},
      resize() {},
      dispose() {},
    } as MilkdropFeedbackManager;

    const adapter = createMilkdropRendererAdapterCore({
      scene: new Scene(),
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgpu',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);

    expect(compositeStates[0]).toMatchObject({
      signalBeat: 0,
      signalBeatPulse: 0.37,
    });
  });

  test('forwards overlay and warp volume sampling metadata into feedback state', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Feedback Volume Metadata
video_echo=1
      `.trim(),
      { id: 'feedback-volume-metadata' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    frameState.post.shaderControls.textureLayer.source = 'simplex';
    frameState.post.shaderControls.textureLayer.mode = 'mix';
    frameState.post.shaderControls.textureLayer.sampleDimension = '3d';
    frameState.post.shaderControls.textureLayer.inverted = true;
    frameState.post.shaderControls.textureLayer.volumeSliceZ = 0.25;
    frameState.post.shaderControls.warpTexture.source = 'aura';
    frameState.post.shaderControls.warpTexture.sampleDimension = '3d';
    frameState.post.shaderControls.warpTexture.amount = 0.4;
    frameState.post.shaderControls.warpTexture.volumeSliceZ = 0.75;

    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      render() {
        return true;
      },
      swap() {},
      resize() {},
      dispose() {},
    } as MilkdropFeedbackManager;

    const renderer = {
      getSize: (target: Vector2) => target.set(320, 180),
      render() {},
      setRenderTarget() {},
    };
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const adapter = createMilkdropRendererAdapterCore({
      scene,
      camera,
      renderer,
      backend: 'webgl',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);

    expect(compositeStates[0]).toMatchObject({
      overlayTextureSampleDimension: 1,
      overlayTextureInvert: 1,
      overlayTextureVolumeSliceZ: 0.25,
      warpTextureSampleDimension: 1,
      warpTextureVolumeSliceZ: 0.75,
    });
  });

  test('keeps translated shader-only feedback state on controls when no direct program payload exists', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Direct Shader Program Feedback
video_echo=1
warp_shader=shader_body=tex2d(sampler_main,uv).rgb;
comp_shader=ret = tex2d(sampler_main, uv).rgb * 1.2;
      `.trim(),
      { id: 'direct-shader-program-feedback' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      render() {
        return true;
      },
      swap() {},
      resize() {},
      dispose() {},
    } as MilkdropFeedbackManager;
    const adapter = createMilkdropRendererAdapterCore({
      scene: new Scene(),
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgpu',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);

    expect(compositeStates[0]?.shaderExecution).toBe('controls');
    expect(compositeStates[0]?.shaderPrograms.comp).toBeNull();
  });

  test('keeps direct shader programs off the webgpu feedback composite state without proven fallback parity', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Direct Shader Program Feedback
fShader=1
video_echo=1
comp_shader=mix = 0.35; ret = tex2d(sampler_main, uv).rgb + vec3(mix, 0.0, 0.0)
      `.trim(),
      { id: 'direct-shader-program-feedback' },
    );
    const frameState = createMilkdropVM(preset).step(makeSignals());
    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      swap() {},
      resize() {},
      render() {
        return true;
      },
      getTexture() {
        return new Texture();
      },
      dispose() {},
    } as MilkdropFeedbackManager;
    const adapter = createMilkdropRendererAdapterCore({
      scene: new Scene(),
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgpu',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);

    expect(compositeStates[0]?.shaderExecution).toBe('controls');
    expect(compositeStates[0]?.shaderPrograms.comp).toBeNull();
  });

  test('keeps direct warp shader_body programs off the webgpu feedback composite state without proven fallback parity', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Direct Warp Shader Body Feedback
fShader=1
video_echo=1
warp_shader=shader_body=uv + vec2(time * 0.02, 0.0)
      `.trim(),
      { id: 'direct-warp-shader-body-feedback' },
    );
    const frameState = createMilkdropVM(preset).step(makeSignals());
    const compositeStates: MilkdropFeedbackCompositeState[] = [];
    const feedback = {
      applyCompositeState(state: MilkdropFeedbackCompositeState) {
        compositeStates.push(state);
      },
      swap() {},
      resize() {},
      render() {
        return true;
      },
      getTexture() {
        return new Texture();
      },
      dispose() {},
    } as MilkdropFeedbackManager;
    const adapter = createMilkdropRendererAdapterCore({
      scene: new Scene(),
      camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
      renderer: {
        getSize: (target: Vector2) => target.set(320, 180),
        render() {},
        setRenderTarget() {},
      },
      backend: 'webgpu',
      createFeedbackManager: () => feedback,
    });

    adapter.attach();
    expect(
      adapter.render({
        frameState,
        blendState: null,
      }),
    ).toBe(true);

    expect(compositeStates[0]?.shaderExecution).toBe('controls');
    expect(compositeStates[0]?.shaderPrograms.warp).toBeNull();
  });

  test('marks feedback-heavy WebGPU descriptor plans for WebGL compatibility fallback', () => {
    const preset = compileMilkdropPresetSource(
      `
title=Feedback Heavy WebGPU Fallback
fShader=1
video_echo=1
feedback_texture=1
comp_shader=ret = tex2d(sampler_main, uv).rgb * 1.1
      `.trim(),
      { id: 'feedback-heavy-webgpu-fallback' },
    );

    expect(preset.ir.compatibility.gpuDescriptorPlans.webgpu).toEqual(
      expect.objectContaining({
        routing: 'fallback-webgl',
        feedback: expect.objectContaining({
          kind: 'feedback-post-effect',
          shaderExecution: 'direct',
          usesFeedbackTexture: true,
          usesVideoEcho: true,
          fallbackToLegacyFeedback: true,
        }),
      }),
    );
  });

  test('runs the feedback loop for a classic preset with no post fields — dark hall-of-fame regression', async () => {
    // Presets that set no post field (no fGammaAdj, echo or shader) were
    // drawn straight to the screen: no warp, no decay, and their textured
    // shapes sampled whatever the previous preset left behind.
    const preset = compileMilkdropPresetSource(
      readFileSync(
        'tests/fixtures/milkdrop/classic-no-post-fields.milk',
        'utf8',
      ),
      { id: 'classic-no-post-fields' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = Object.create(
      WebGLRenderer.prototype,
    ) as WebGLRenderer & {
      setRenderTargetCalls: number;
    };
    fakeRenderer.setRenderTargetCalls = 0;
    fakeRenderer.getSize = (target: Vector2) => target.set(640, 360);
    fakeRenderer.setRenderTarget = () => {
      fakeRenderer.setRenderTargetCalls += 1;
      return fakeRenderer;
    };
    fakeRenderer.render = () => fakeRenderer;

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    const result = adapter.render({
      frameState,
      blendState: null,
    });

    expect(result).toBe(true);
    expect(fakeRenderer.setRenderTargetCalls).toBeGreaterThan(0);
  });

  test('full webgpu path keeps feedback frames on compatibility fallback while native feedback is disabled', async () => {
    setWebGpuForceMode('full');
    const preset = compileMilkdropPresetSource(
      `
title=WebGPU Feedback
video_echo=1
warp_shader=warp=0.6; hue=0.2
comp_shader=mix=0.25; tint=1,0.5,0.5
texture_wrap=1
feedback_texture=1
ob_size=0.02
ob_border=1
      `.trim(),
      { id: 'webgpu-feedback' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = {
      setRenderTargetCalls: 0,
      renderCalls: 0,
      getSize: (target: Vector2) => target.set(640, 360),
      setRenderTarget: () => {
        fakeRenderer.setRenderTargetCalls += 1;
      },
      render: () => {
        fakeRenderer.renderCalls += 1;
      },
    };

    try {
      const adapter = await createMilkdropRendererAdapter({
        scene,
        camera,
        renderer: fakeRenderer,
        backend: 'webgpu',
      });

      adapter.attach();
      const result = adapter.render({
        frameState,
        blendState: null,
      });

      const feedback = (
        adapter as unknown as {
          feedback: {
            sceneTarget: {
              width: number;
              height: number;
              samples: number;
              texture: { type: number; minFilter: number; magFilter: number };
            };
            compositeMaterial: {
              uniforms: {
                currentFrameBoost: { value: number };
              };
            };
          } | null;
        }
      ).feedback;

      expect(result).toBe(false);
      expect(fakeRenderer.setRenderTargetCalls).toBe(0);
      expect(fakeRenderer.renderCalls).toBe(0);
      expect(feedback).toBeNull();
    } finally {
      setWebGpuForceMode('auto');
    }
  });

  test('safe webgpu path avoids allocating a feedback manager and leaves feedback frames for compatibility fallback', async () => {
    setWebGpuForceMode('safe');
    const preset = compileMilkdropPresetSource(
      `
title=Safe WebGPU Feedback
video_echo=1
warp_shader=warp=0.6; hue=0.2
comp_shader=mix=0.25; tint=1,0.5,0.5
texture_wrap=1
feedback_texture=1
ob_size=0.02
ob_border=1
      `.trim(),
      { id: 'safe-webgpu-feedback' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = {
      getSize: (target: Vector2) => target.set(640, 360),
      setRenderTarget: () => {},
      render: () => {},
    };

    try {
      const adapter = await createMilkdropRendererAdapter({
        scene,
        camera,
        renderer: fakeRenderer,
        backend: 'webgpu',
      });

      adapter.attach();
      const result = adapter.render({
        frameState,
        blendState: null,
      });

      const feedback = (
        adapter as unknown as {
          feedback: {
            sceneTarget: {
              width: number;
              height: number;
              samples: number;
              texture: { type: number; minFilter: number; magFilter: number };
            };
            compositeMaterial: {
              uniforms: {
                currentFrameBoost: { value: number };
              };
            };
          } | null;
        }
      ).feedback;

      expect(result).toBe(false);
      expect(feedback).toBeNull();
    } finally {
      setWebGpuForceMode('auto');
    }
  });

  test('routes webgpu audio-only feedback presets to compatibility fallback while native feedback is disabled', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Signal Field WebGPU
video_echo=1
      `.trim(),
      { id: 'signal-field-webgpu' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = {
      setRenderTargetCalls: 0,
      renderCalls: 0,
      getSize: (target: Vector2) => target.set(640, 360),
      setRenderTarget: () => {
        fakeRenderer.setRenderTargetCalls += 1;
      },
      render: () => {
        fakeRenderer.renderCalls += 1;
      },
    };

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgpu',
    });

    adapter.attach();
    const result = adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: {
          sceneTarget: {
            width: number;
            height: number;
            samples: number;
            texture: {
              type: number;
              minFilter: number;
              magFilter: number;
            };
          };
          targets: Array<{ width: number; height: number }>;
        } | null;
      }
    ).feedback;

    expect(result).toBe(false);
    expect(fakeRenderer.setRenderTargetCalls).toBe(0);
    expect(fakeRenderer.renderCalls).toBe(0);
    expect(feedback).toBeNull();
  });

  test('does not allocate mixed-resolution webgpu feedback targets while native feedback is disabled', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=WebGPU Feedback Quality
video_echo=1
      `.trim(),
      { id: 'webgpu-feedback-quality' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = {
      getSize: (target: Vector2) => target.set(640, 360),
      setRenderTarget: () => {},
      render: () => {},
    };

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgpu',
    });

    adapter.attach();
    const result = adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: {
          sceneTarget: {
            width: number;
            height: number;
            samples: number;
            texture: {
              type: number;
              minFilter: number;
              magFilter: number;
            };
          };
          targets: Array<{ width: number; height: number }>;
        } | null;
      }
    ).feedback;

    expect(result).toBe(false);
    expect(feedback).toBeNull();
  });

  test('uses tuned feedback targets on webgl backends', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=WebGL Feedback Quality
video_echo=1
      `.trim(),
      { id: 'webgl-feedback-quality' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = {
      getSize: (target: Vector2) => target.set(640, 360),
      setRenderTarget: () => {},
      render: () => {},
    };

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: {
          sceneTarget: {
            width: number;
            height: number;
            samples: number;
            texture: { type: number; minFilter: number; magFilter: number };
          };
        } | null;
      }
    ).feedback;

    expect(feedback).not.toBeNull();
    expect(feedback?.sceneTarget.width).toBe(640);
    expect(feedback?.sceneTarget.height).toBe(360);
    expect(feedback?.sceneTarget.samples).toBe(0);
    // WebGL feedback runs on half-float targets so decay/echo accumulation
    // does not band at 8 bits.
    expect(feedback?.sceneTarget.texture.type).toBe(HalfFloatType);
    expect(feedback?.sceneTarget.texture.minFilter).toBe(LinearFilter);
    expect(feedback?.sceneTarget.texture.magFilter).toBe(LinearFilter);
  });

  test('scales shared WebGL feedback targets under adaptive quality pressure', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=WebGL Adaptive Feedback
video_echo=1
      `.trim(),
      { id: 'webgl-adaptive-feedback' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = {
      getSize: (target: Vector2) => target.set(640, 360),
      setRenderTarget: () => {},
      render: () => {},
    };

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });
    adapter.setAdaptiveQuality?.({
      feedbackResolutionMultiplier: 0.5,
    });

    const feedback = (
      adapter as unknown as {
        feedback: {
          sceneTarget: { width: number; height: number };
          targets: Array<{ width: number; height: number }>;
        } | null;
      }
    ).feedback;

    expect(feedback).not.toBeNull();
    expect(feedback?.sceneTarget.width).toBe(640);
    expect(feedback?.sceneTarget.height).toBe(360);
    expect(feedback?.targets[0]?.width).toBe(400);
    expect(feedback?.targets[0]?.height).toBe(225);
  });

  test('forwards shader transform controls into composite uniforms', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Shader Transform Render
warp_shader=dx=0.05; dy=-0.02; rot=0.18; zoom=1.12
      `.trim(),
      { id: 'shader-transform-render' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = Object.create(
      WebGLRenderer.prototype,
    ) as WebGLRenderer;
    fakeRenderer.getSize = (target: Vector2) => target.set(640, 360);
    fakeRenderer.setRenderTarget = () => fakeRenderer;
    fakeRenderer.render = () => fakeRenderer;

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: { compositeMaterial: ShaderMaterial } | null;
      }
    ).feedback;

    expect(feedback?.compositeMaterial.uniforms.offsetX.value).toBeCloseTo(
      0.05,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.offsetY.value).toBeCloseTo(
      -0.02,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.rotation.value).toBeCloseTo(
      0.18,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.zoomMul.value).toBeCloseTo(
      1.12,
      6,
    );
  });

  test('forwards executable per-pixel warp AST and live registers to WebGPU feedback', () => {
    const preset = compileMilkdropPresetSource(
      readFileSync(
        './public/milkdrop-presets/rovastar-parallel-universe.milk',
        'utf8',
      ),
      { id: 'rovastar-parallel-universe-feedback' },
    );
    const frameState = createMilkdropVM(preset).step(
      makeSignals({ bass: 0.7, bassAtt: 0.6, bass_att: 0.6 }),
    );

    const state = buildFeedbackCompositeState({
      frameState,
      backend: 'webgpu',
      directFeedbackShaders: true,
      webgpuFeedbackPlanShaderExecution: 'controls',
      getShaderTextureSourceId: () => 0,
      getShaderTextureBlendModeId: () => 0,
      getShaderSampleDimensionId: () => 0,
    });

    expect(state.perPixelPrograms?.statements).toHaveLength(8);
    expect(state.perPixelPrograms?.statements[7]).toMatchObject({
      target: 'dx',
      source: 'dx=0.2*q1*q6',
      expression: { type: 'binary' },
    });
    expect(state.perPixelVariables?.q6).toBeCloseTo(0.5, 6);
    expect(state.signalBassAtt).toBeCloseTo(0.6, 6);
  });

  test('runs the blur only for a preset that samples it', () => {
    const nonBlurPreset = compileMilkdropPresetSource(
      `
title=No Blur
comp_shader=saturation=1.4; contrast=1.2
      `.trim(),
      { id: 'no-blur-feedback' },
    );
    const nonBlurState = buildFeedbackCompositeState({
      frameState: createMilkdropVM(nonBlurPreset).step(makeSignals()),
      backend: 'webgpu',
      directFeedbackShaders: true,
      webgpuFeedbackPlanShaderExecution: 'controls',
      getShaderTextureSourceId: () => 0,
      getShaderTextureBlendModeId: () => 0,
      getShaderSampleDimensionId: () => 0,
    });
    expect(nonBlurState.samplesBlur).toBe(false);

    // 496 library presets say GetBlur1(uv) or tex2D(sampler_blur1, uv); the
    // first form alone used to leave their blur undrawn, which reads black.
    for (const source of [
      'comp_shader=ret=texture2D(blur1Tex, uv)',
      'comp_1=`shader_body\ncomp_2=`{\ncomp_3=`ret = GetBlur1(uv);\ncomp_4=`}',
      'warp_1=`shader_body\nwarp_2=`{\nwarp_3=`ret = GetBlur3 (uv) * 0.9;\nwarp_4=`}',
      'comp_1=`shader_body\ncomp_2=`{\ncomp_3=`ret = tex2D(sampler_blur2, uv).xyz;\ncomp_4=`}',
    ]) {
      const blurPreset = compileMilkdropPresetSource(
        `title=Samples Blur\n${source}`,
        { id: 'blur-feedback' },
      );
      const blurState = buildFeedbackCompositeState({
        frameState: createMilkdropVM(blurPreset).step(makeSignals()),
        backend: 'webgpu',
        directFeedbackShaders: true,
        webgpuFeedbackPlanShaderExecution: 'direct',
        getShaderTextureSourceId: () => 0,
        getShaderTextureBlendModeId: () => 0,
        getShaderSampleDimensionId: () => 0,
      });
      expect(blurState.samplesBlur, source).toBe(true);
    }
  });

  test('forwards shader color controls into composite uniforms', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Shader Color Render
comp_shader=saturation=1.4; contrast=1.2; r=1.1; g=0.85; b=0.65
      `.trim(),
      { id: 'shader-color-render' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = Object.create(
      WebGLRenderer.prototype,
    ) as WebGLRenderer;
    fakeRenderer.getSize = (target: Vector2) => target.set(640, 360);
    fakeRenderer.setRenderTarget = () => fakeRenderer;
    fakeRenderer.render = () => fakeRenderer;

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: { compositeMaterial: ShaderMaterial } | null;
      }
    ).feedback;

    expect(feedback?.compositeMaterial.uniforms.saturation.value).toBeCloseTo(
      1.4,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.contrast.value).toBeCloseTo(
      1.2,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.colorScale.value.r).toBeCloseTo(
      1.1,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.colorScale.value.g).toBeCloseTo(
      0.85,
      6,
    );
    expect(feedback?.compositeMaterial.uniforms.colorScale.value.b).toBeCloseTo(
      0.65,
      6,
    );
  });

  test('forwards texture sampler controls into composite uniforms', async () => {
    const preset = compileMilkdropPresetSource(
      `
title=Shader Texture Uniforms
comp_shader=texture_source = sampler_pattern; texture_mode = replace; texture_amount = 1; texture_scale = 1.4; texture_offset = vec2(0.2, -0.15)
warp_shader=warp_texture_source = sampler_noise; warp_texture_amount = 0.08; warp_texture_scale = vec2(2.2, 1.7); warp_texture_offset = vec2(0.05, 0.1)
      `.trim(),
      { id: 'shader-texture-uniforms' },
    );

    const frameState = createMilkdropVM(preset).step(makeSignals());
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
    const fakeRenderer = Object.create(
      WebGLRenderer.prototype,
    ) as WebGLRenderer;
    fakeRenderer.getSize = (target: Vector2) => target.set(640, 360);
    fakeRenderer.setRenderTarget = () => fakeRenderer;
    fakeRenderer.render = () => fakeRenderer;

    const adapter = await createMilkdropRendererAdapter({
      scene,
      camera,
      renderer: fakeRenderer,
      backend: 'webgl',
    });

    adapter.attach();
    adapter.render({
      frameState,
      blendState: null,
    });

    const feedback = (
      adapter as unknown as {
        feedback: { compositeMaterial: ShaderMaterial } | null;
      }
    ).feedback;

    expect(
      feedback?.compositeMaterial.uniforms.overlayTextureSource.value,
    ).toBe(6);
    expect(feedback?.compositeMaterial.uniforms.overlayTextureMode.value).toBe(
      1,
    );
    expect(
      feedback?.compositeMaterial.uniforms.overlayTextureAmount.value,
    ).toBeCloseTo(1, 6);
    expect(
      feedback?.compositeMaterial.uniforms.overlayTextureScale.value.x,
    ).toBeCloseTo(1.4, 6);
    expect(
      feedback?.compositeMaterial.uniforms.overlayTextureScale.value.y,
    ).toBeCloseTo(1.4, 6);
    expect(
      feedback?.compositeMaterial.uniforms.overlayTextureOffset.value.x,
    ).toBeCloseTo(0.2, 6);
    expect(
      feedback?.compositeMaterial.uniforms.overlayTextureOffset.value.y,
    ).toBeCloseTo(-0.15, 6);
    expect(feedback?.compositeMaterial.uniforms.warpTextureSource.value).toBe(
      1,
    );
    expect(
      feedback?.compositeMaterial.uniforms.warpTextureAmount.value,
    ).toBeCloseTo(0.08, 6);
    expect(
      feedback?.compositeMaterial.uniforms.warpTextureScale.value.x,
    ).toBeCloseTo(2.2, 6);
    expect(
      feedback?.compositeMaterial.uniforms.warpTextureScale.value.y,
    ).toBeCloseTo(1.7, 6);
  });
});
