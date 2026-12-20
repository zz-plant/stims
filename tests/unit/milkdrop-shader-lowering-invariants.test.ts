import { describe, expect, test } from 'bun:test';
import {
  extractNativeShaderBody,
  normalizeHlslToGlsl,
} from 'milkdrop-toolchain/src/compiler/shader-analysis.ts';
import {
  evaluateMilkdropShaderExpression,
  parseMilkdropShaderStatement,
} from 'milkdrop-toolchain/src/shader-ast.ts';
import { assembleMilkdropDirectFragmentShaders } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import {
  buildMilkdropNoise2dData,
  buildMilkdropNoiseVolumeAtlasData,
  MILKDROP_NOISE_2D_SIZE,
  MILKDROP_NOISE_VOLUME_ATLAS_SIZE,
} from '../../src/js/milkdrop/milkdrop-native-noise.ts';

/**
 * Declarations above `shader_body` are carried into the executable body.
 * They are HLSL like the body is, so they go through the same HLSL→GLSL
 * normaliser — a raw `float2 rs;` was a GLSL syntax error.
 */
describe('native shader body pre-body declarations', () => {
  test('are normalised to GLSL types', () => {
    const body = extractNativeShaderBody(
      'sampler sampler_pw_noise_lq; float2 rs; float pads; shader_body { rs = uv; ret = rs.xxy; }',
    );
    expect(body).toContain('vec2 rs;');
    expect(body).not.toContain('float2');
    expect(body).toContain('float pads;');
  });
});

/**
 * MilkDrop 2's preamble ships GetPixel/GetBlur0..3, so raw hlsl2glsl bodies
 * call them undeclared. The statement emitter already expanded them; the
 * raw normaliser now does the same, including nested arguments.
 */
describe('raw shader preamble samples', () => {
  test('GetPixel and GetBlurN expand to the emitter forms', () => {
    const glsl = normalizeHlslToGlsl('ret = GetPixel(uv) + GetBlur2(uv);');
    expect(glsl).not.toMatch(/GetPixel|GetBlur/u);
    expect(glsl).toContain(
      'texture2D(currentTex, sampleUv(uv, textureWrap)).xyz',
    );
    expect(glsl).toContain(
      '(texture2D(blur2Tex, sampleUv(uv, textureWrap)).xyz * scale2 + bias2)',
    );
  });

  test('a nested call argument survives intact', () => {
    const glsl = normalizeHlslToGlsl(
      'ret = GetBlur1(fract(uv * float2(2, 3)));',
    );
    // Integer literals become float literals on the raw path (GLSL ES has
    // no implicit int→float conversion).
    expect(glsl).toContain('sampleUv(fract(uv * vec2(2.0, 3.0)), textureWrap)');
  });
});

/**
 * MilkDrop 2's shader preamble (include.fx) defines M_PI, M_PI_2 and
 * M_INV_PI_2, and presets use them undeclared. M_PI_2 is 2*pi there, not
 * C's pi/2. Missing, the assembler hoisted each as a zero uniform.
 */
describe('MilkDrop shader math constants', () => {
  test('the assembled shader defines them instead of hoisting zero uniforms', () => {
    const { composite } = assembleMilkdropDirectFragmentShaders(
      null,
      'ret = vec3(cos(ang * M_INV_PI_2 * M_PI_2) + M_PI);',
    );
    expect(composite).not.toMatch(/uniform float M_/u);
    expect(composite).toMatch(/#define M_PI_2 6\.28318530718/u);
  });

  test('the scalar evaluator knows them, with M_PI_2 = 2*pi', () => {
    const value = (source: string) => {
      const statement = parseMilkdropShaderStatement(`x = ${source}`);
      if (!statement) throw new Error(source);
      const result = evaluateMilkdropShaderExpression(
        statement.expression,
        {},
        {},
      );
      return result?.kind === 'scalar' ? result.value : Number.NaN;
    };
    expect(value('M_PI')).toBeCloseTo(Math.PI, 9);
    expect(value('M_PI_2')).toBeCloseTo(Math.PI * 2, 9);
    expect(value('M_INV_PI_2 * M_PI_2')).toBeCloseTo(1, 9);
  });
});

describe('MilkDrop native noise textures', () => {
  test('builds the native 2D RGBA noise contract', () => {
    const data = buildMilkdropNoise2dData();

    expect(data.length).toBe(MILKDROP_NOISE_2D_SIZE ** 2 * 4);
    expect(data[0]).toBeGreaterThanOrEqual(0);
    expect(data[0]).toBeLessThanOrEqual(255);
    expect(data[3]).toBeGreaterThanOrEqual(0);
    expect(
      new Set(data.filter((_, index) => index % 4 === 0)).size,
    ).toBeGreaterThan(2);
    // Grayscale, not per-channel noise: projectM's PerlinNoise.cpp writes one
    // scalar per texel and replicates it into all three channels, and both
    // projectM references measure exactly grayscale.
    expect(new Set([data[0], data[1], data[2]]).size).toBe(1);
    expect(data[3]).toBe(255);
  });

  test('packs native volume slices into a repeatable RGBA atlas', () => {
    const data = buildMilkdropNoiseVolumeAtlasData();

    expect(data.length).toBe(MILKDROP_NOISE_VOLUME_ATLAS_SIZE ** 2 * 4);
    expect(data[0]).toBeGreaterThanOrEqual(0);
    expect(data[0]).toBeLessThanOrEqual(255);
    expect(data[3]).toBe(255);
    expect(data[0]).not.toBe(data[64 * 4]);
    // Grayscale for the same reason as the 2D texture above.
    expect(new Set([data[0], data[1], data[2]]).size).toBe(1);
  });
});
