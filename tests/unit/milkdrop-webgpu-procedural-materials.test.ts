import { describe, expect, test } from 'bun:test';
import {
  buildCustomWaveProgramWgslCode,
  buildMilkdropTransformWgslCode,
  createProceduralCustomWaveMaterial,
  createProceduralMeshMaterial,
  createProceduralMotionVectorMaterial,
  createProceduralWaveMaterial,
  MILKDROP_FIELD_WGSL_HELPERS_SOURCE,
  SIGNAL_UNIFORM_VECTOR_LAYOUT,
} from '../../src/js/milkdrop/renderer-backends/webgpu-procedural-materials.ts';
import { createProceduralFieldUniformState } from '../../src/js/milkdrop/renderer-helpers/procedural-field-uniforms.ts';
import type { MilkdropGpuFieldProgramDescriptor } from '../../src/js/milkdrop/types.ts';

function makeFieldProgram(
  overrides: Partial<MilkdropGpuFieldProgramDescriptor> = {},
): MilkdropGpuFieldProgramDescriptor {
  return {
    kind: 'gpu-field-program',
    signature: 'test-field-program-v1',
    registerInputs: ['q1', 'q2', 'q3', 'q4', 'custom_var'],
    temporaries: ['pi', 'e', 'tmp'],
    statements: [
      {
        target: 'tmp',
        expression: {
          type: 'binary',
          operator: '+',
          left: { type: 'identifier', name: 'pi' },
          right: { type: 'identifier', name: 'custom_var' },
        },
      },
      {
        target: 'zoom',
        expression: {
          type: 'binary',
          operator: '+',
          left: { type: 'identifier', name: 'tmp' },
          right: { type: 'literal', value: 1e39 },
        },
      },
      {
        target: 'rot',
        expression: {
          type: 'literal',
          value: Number.NaN,
        },
      },
    ],
    ...overrides,
  };
}

describe('webgpu-procedural-materials', () => {
  test('SIGNAL_UNIFORM_VECTOR_LAYOUT matches every uniform declared by field, motion-vector, and custom-wave materials', () => {
    const fieldState = createProceduralFieldUniformState();
    const motionMat = createProceduralMotionVectorMaterial(null);
    const customWaveMat = createProceduralCustomWaveMaterial(null);
    const suffixes = Object.values(SIGNAL_UNIFORM_VECTOR_LAYOUT).flat();

    expect(suffixes).toHaveLength(20);
    for (const suffix of suffixes) {
      expect(fieldState).toHaveProperty(`signal${suffix}`);
      expect(motionMat.uniforms).toHaveProperty(`signal${suffix}`);
      expect(motionMat.uniforms).toHaveProperty(`previousSignal${suffix}`);
      expect(customWaveMat.uniforms).toHaveProperty(`signal${suffix}`);
      expect(customWaveMat.uniforms).toHaveProperty(`previousSignal${suffix}`);
    }
  });

  test('MILKDROP_FIELD_WGSL_HELPERS_SOURCE defines signed zoom and transform center helpers', () => {
    expect(MILKDROP_FIELD_WGSL_HELPERS_SOURCE).toContain(
      'fn milkdropSignedZoomScale(zoom: f32, exponent: f32) -> f32',
    );
    expect(MILKDROP_FIELD_WGSL_HELPERS_SOURCE).toContain(
      'fn milkdropNormalizeTransformCenterX',
    );
    expect(MILKDROP_FIELD_WGSL_HELPERS_SOURCE).toContain(
      'fn milkdropDenormalizeTransformCenterY',
    );
  });

  test('buildMilkdropTransformWgslCode default path omits register params and uses signed zoom scaling', () => {
    const code = buildMilkdropTransformWgslCode(null);

    expect(code).toContain('fn milkdropTransformPointWithParams(');
    expect(code).not.toContain('registersA:');
    expect(code).toContain('milkdropSignedZoomScale(');
    expect(code).not.toContain('var field_x =');
  });

  test('buildMilkdropTransformWgslCode packs positional register vectors, initializes pi/e temporaries, and guards non-f32 literals', () => {
    const program = makeFieldProgram();
    const code = buildMilkdropTransformWgslCode(program);

    // 5 registerInputs => 2 vec4 banks (A and B), not C.
    expect(code).toContain('registersA: vec4<f32>');
    expect(code).toContain('registersB: vec4<f32>');
    expect(code).not.toContain('registersC: vec4<f32>');

    expect(code).toContain('let fieldRegisterIn_q1 = registersA.x;');
    expect(code).toContain('let fieldRegisterIn_q4 = registersA.w;');
    expect(code).toContain('let fieldRegisterIn_custom_var = registersB.x;');

    // pi/e turned into temporaries start at their constants and are referenced as field_pi.
    expect(code).toContain('var field_pi: f32 = 3.141592653589793;');
    expect(code).toContain('var field_e: f32 = 2.718281828459045;');
    expect(code).toContain('var field_tmp: f32 = 0.0;');
    expect(code).toContain(
      'field_tmp = milkdropFinite((field_pi + fieldRegisterIn_custom_var));',
    );

    // Out-of-f32-range (1e39) and NaN literals lower to 0.0 so WGSL compilation never aborts.
    expect(code).not.toContain('1e+39');
    expect(code).not.toContain('NaN');
    expect(code).toContain('fieldZoom = milkdropFinite((field_tmp + 0.0));');
    expect(code).toContain('fieldRotation = milkdropFinite(0.0);');
  });

  test('buildCustomWaveProgramWgslCode emits seeded point and clamped color WGSL functions', () => {
    const program = makeFieldProgram({
      signature: 'custom-wave-prog-v1',
      registerInputs: ['q1'],
      temporaries: [],
      statements: [
        {
          target: 'x',
          expression: { type: 'identifier', name: 'q1' },
        },
        {
          target: 'r',
          expression: { type: 'literal', value: 2.5 },
        },
      ],
    });

    const pointCode = buildCustomWaveProgramWgslCode(program, 'point');
    expect(pointCode).toContain('fn milkdropCustomWavePointWithProgram(');
    expect(pointCode).toContain(') -> vec2<f32> {');
    expect(pointCode).toContain('let fieldRegisterIn_q1 = registersA.x;');
    expect(pointCode).toContain('var field_r = baseColor.x;');
    expect(pointCode).toContain('var field_a = baseAlpha;');
    expect(pointCode).toContain(
      'return vec2<f32>((field_x - 0.5) * 2.0, (field_y - 0.5) * 2.0);',
    );

    const colorCode = buildCustomWaveProgramWgslCode(program, 'color');
    expect(colorCode).toContain('fn milkdropCustomWaveColorWithProgram(');
    expect(colorCode).toContain(') -> vec4<f32> {');
    expect(colorCode).toContain(
      'return clamp(vec4<f32>(field_r, field_g, field_b, field_a), vec4<f32>(0.0), vec4<f32>(1.0));',
    );
  });

  test('procedural material factories stamp signatures and expose uniform nodes', () => {
    const program = makeFieldProgram({ signature: 'sig-mesh-1' });
    const meshMat = createProceduralMeshMaterial(program);
    const motionMat = createProceduralMotionVectorMaterial(program);
    const customWaveMat = createProceduralCustomWaveMaterial(program);
    const waveMat = createProceduralWaveMaterial();

    expect(meshMat.transparent).toBe(true);
    expect(meshMat.userData.fieldProgramSignature).toBe('sig-mesh-1');
    expect(
      (meshMat.uniforms as unknown as Record<string, unknown>).registerSlot0,
    ).toBeDefined();
    expect(meshMat.uniforms.interactionScale).toBeDefined();

    expect(motionMat.transparent).toBe(true);
    expect(motionMat.userData.fieldProgramSignature).toBe('sig-mesh-1');
    expect(motionMat.uniforms.blendMix.value).toBe(1);

    expect(customWaveMat.transparent).toBe(true);
    expect(customWaveMat.userData.fieldProgramSignature).toBe('sig-mesh-1');
    expect(customWaveMat.uniforms.waveAlphaMultiplier.value).toBe(1);

    expect(waveMat.transparent).toBe(true);
    expect(waveMat.uniforms.mode.value).toBe(0);
    expect(waveMat.uniforms.blendMix.value).toBe(1);
  });
});
