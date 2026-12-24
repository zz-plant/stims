import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { buildFeedbackCompositeState } from '../../src/js/milkdrop/renderer-helpers/feedback-composite.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

const POST_FIELDS = [
  'fGammaAdj=2',
  'fVideoEchoZoom=1.5',
  'fVideoEchoAlpha=0.5',
  'nVideoEchoOrientation=1',
  'bBrighten=1',
  'bDarken=1',
  'bSolarize=1',
  'bInvert=1',
];
const COMP_SHADER = [
  '[comp_shader]',
  'shader_body {',
  '  ret = texture2D(sampler_main, uv).xyz;',
  '}',
];

function compositeState(backend: 'webgl' | 'webgpu', shader: string[]) {
  const preset = compileMilkdropPresetSource(
    [...POST_FIELDS, ...shader].join('\n'),
    { id: 'comp-post-effects' },
  );
  const vm = createMilkdropVM(preset);
  vm.setRenderBackend(backend);
  return buildFeedbackCompositeState({
    frameState: vm.step(makeSignals()),
    backend,
    directFeedbackShaders: true,
    webgpuFeedbackPlanShaderExecution: 'direct',
    getShaderTextureSourceId: () => 0,
    getShaderTextureBlendModeId: () => 0,
    getShaderSampleDimensionId: () => 0,
  });
}

const picture = (state: ReturnType<typeof compositeState>) => ({
  gammaAdj: state.gammaAdj,
  videoEchoAlpha: state.videoEchoAlpha,
  brighten: state.brighten,
  darken: state.darken,
  solarize: state.solarize,
  invert: state.invert,
});

describe.each(['webgl', 'webgpu'] as const)(
  'display effects on %s',
  (backend) => {
    test('run when the preset has no comp shader', () => {
      expect(picture(compositeState(backend, []))).toEqual({
        gammaAdj: 2,
        videoEchoAlpha: 0.5,
        brighten: 1,
        darken: 1,
        solarize: 1,
        invert: 1,
      });
    });

    test("leave a preset's own comp shader alone", () => {
      const state = compositeState(backend, COMP_SHADER);
      expect(state.shaderPrograms.comp).not.toBeNull();
      expect(picture(state)).toEqual({
        gammaAdj: 1,
        videoEchoAlpha: 0,
        brighten: 0,
        darken: 0,
        solarize: 0,
        invert: 0,
      });
    });
  },
);
