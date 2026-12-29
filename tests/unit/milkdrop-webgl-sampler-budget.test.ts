import { describe, expect, test } from 'bun:test';
import { assembleMilkdropDirectFragmentShaders } from '../../src/js/milkdrop/feedback-manager-shared.ts';

/**
 * WebGL2 guarantees only 16 fragment texture units. The old shared
 * `sampleAuxTexture2d` switch kept all eleven aux samplers live in every
 * direct warp/composite shader, so presets that referenced two more samplers
 * (for example `milkNoiseLqTex` + `milkNoiseHqTex` + `blur1Tex`) failed to
 * compile on ANGLE's Metal backend with "FRAGMENT shader texture image units
 * count exceeds MAX_TEXTURE_IMAGE_UNITS(16)". These assertions keep the
 * assembled shaders to the samplers each stage actually uses.
 */
function samplerDeclarations(glsl: string): string[] {
  return [
    ...glsl.matchAll(
      /^\s*uniform\s+sampler(?:2D|3D|Cube)\s+([A-Za-z_]\w*)\s*;\s*$/gmu,
    ),
  ].map((match) => match[1] as string);
}

describe('WebGL direct shader sampler budget', () => {
  test('prunes aux sampler declarations a stage does not use', () => {
    const { warp, composite } = assembleMilkdropDirectFragmentShaders(
      'ret = vec3(texture2D(noiseLqTex, sampleUv(uv, textureWrap)).x);',
      'ret = vec3(presetAuxSample(perlinTex, sampleUv(uv, textureWrap)).x);',
    );
    const warpSamplers = samplerDeclarations(warp);
    const compositeSamplers = samplerDeclarations(composite);

    expect(warpSamplers).toContain('noiseLqTex');
    expect(warpSamplers).toContain('warpSampleTex');
    expect(compositeSamplers).toContain('perlinTex');
    expect(compositeSamplers).toContain('overlayTex');

    // None of the eleven aux samplers the preset did not name may survive
    // just because the template declared them.
    for (const unused of [
      'simplexTex',
      'voronoiTex',
      'auraTex',
      'causticsTex',
      'patternTex',
      'fractalTex',
      'videoTex',
      'noisevolTex',
    ]) {
      expect(warpSamplers, `warp: ${unused}`).not.toContain(unused);
      expect(compositeSamplers, `composite: ${unused}`).not.toContain(unused);
    }
    expect(warpSamplers.length).toBeLessThanOrEqual(16);
    expect(compositeSamplers.length).toBeLessThanOrEqual(16);
  });

  test('a preset referencing a few samplers stays under the WebGL2 minimum', () => {
    // The shape that failed in the loop-preset sweep: two native noise
    // samplers, a blur tap, the warp source and the main sample.
    const { warp, composite } = assembleMilkdropDirectFragmentShaders(
      `ret = vec3(
        texture2D(noiseLqTex, sampleUv(uv, textureWrap)).x +
        texture2D(milkNoiseHqTex, sampleUv(uv, textureWrap)).x +
        texture2D(blur1Tex, sampleUv(uv, textureWrap)).x +
        texture2D(warpTex, sampleUv(uv, textureWrap)).x
      );`,
      'ret = vec3(texture2D(milkNoiseLqTex, sampleUv(uv, textureWrap)).x);',
    );

    expect(samplerDeclarations(warp).length).toBeLessThanOrEqual(16);
    expect(samplerDeclarations(composite).length).toBeLessThanOrEqual(16);
    expect(warp).toContain('uniform sampler2D noiseLqTex;');
    expect(warp).toContain('uniform sampler2D milkNoiseHqTex;');
    expect(composite).toContain('uniform sampler2D milkNoiseLqTex;');
  });
});
