/**
 * Preset pictures: which bundled texture files a preset reads, that they are
 * fetched only when one does, and that the renderer binds the file that was
 * fetched. A page that loads all of them up front costs every visitor 800 KB.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { resolveCustomSamplerTextureFile } from 'milkdrop-toolchain/src/compiler/custom-samplers.ts';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { Texture, TextureLoader } from 'three';
import { createSharedMilkdropFeedbackManager } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import { createMilkdropWebGPUFeedbackManager } from '../../src/js/milkdrop/feedback-manager-webgpu.ts';
import {
  bindPresetPicture,
  createCompositeUniforms,
  getSharedMilkdropAuxTextures,
} from '../../src/js/milkdrop/feedback-manager-webgpu-composite.ts';
import { getSharedMilkdropTexture } from '../../src/js/milkdrop/feedback-texture-utils.ts';
import {
  listPresetPictures,
  loadPresetPictures,
} from '../../src/js/milkdrop/preset-pictures.ts';
import { WEBGL_MILKDROP_BACKEND_BEHAVIOR } from '../../src/js/milkdrop/renderer-adapter.ts';

type Pending = { file: string; land: () => void; fail: () => void };

let pending: Pending[] = [];
let loadSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  pending = [];
  loadSpy = spyOn(TextureLoader.prototype, 'load').mockImplementation(((
    url: string,
    onLoad?: (texture: Texture) => void,
    _onProgress?: unknown,
    onError?: (error: unknown) => void,
  ) => {
    const texture = new Texture();
    pending.push({
      file: url.split('/').pop() as string,
      land: () => {
        texture.image = { width: 512, height: 512 };
        texture.needsUpdate = true;
        onLoad?.(texture);
      },
      fail: () => onError?.(new Error('404')),
    });
    return texture;
  }) as never);
});

afterEach(() => {
  // Land anything left so no test inherits another's half-loaded file.
  for (const request of pending) request.fail();
  loadSpy.mockRestore();
});

function compile(comp: string, warp = '') {
  return compileMilkdropPresetSource(
    [
      'title=T',
      'zoom=1.01',
      ...(warp ? ['[warp_shader]', 'shader_body {', warp, '}'] : []),
      '[comp_shader]',
      'shader_body {',
      comp,
      '}',
    ].join('\n'),
    { id: 'pictures' },
  );
}

const requested = () => pending.map((request) => request.file);

describe('which pictures a preset reads', () => {
  test('a preset that names none needs none', () => {
    const compiled = compile('  ret = texture(sampler_main, uv).xyz;');
    expect(listPresetPictures(compiled, 'webgl')).toEqual([]);
    expect(listPresetPictures(compiled, 'webgpu')).toEqual([]);
    expect(loadPresetPictures(compiled, 'webgl')).toBeNull();
    expect(requested()).toEqual([]);
  });

  test('names resolve to files in either shader', () => {
    const compiled = compile(
      '  ret = texture(sampler_cells, uv).xyz;',
      '  ret = texture(sampler_fw_clouds, uv).xyz;',
    );
    for (const backend of ['webgl', 'webgpu'] as const) {
      expect(listPresetPictures(compiled, backend).sort()).toEqual([
        'seamless_perlin_noise.png',
        'voronoi_cellular.png',
      ]);
    }
  });

  test('WebGPU draws a random name from generated noise and fetches nothing', () => {
    const compiled = compile(
      '  ret = tex2D(sampler_main, uv).xyz * tex2D(sampler_rand00, uv * 2).x;',
    );
    expect(listPresetPictures(compiled, 'webgpu')).toEqual([]);
    expect(listPresetPictures(compiled, 'webgl')).toHaveLength(1);
  });
});

describe('fetching them', () => {
  test('neither backend fetches a picture to start up', () => {
    const webgl = createSharedMilkdropFeedbackManager(
      320,
      180,
      WEBGL_MILKDROP_BACKEND_BEHAVIOR,
    );
    const webgpu = createMilkdropWebGPUFeedbackManager(320, 180);
    try {
      expect(requested()).toEqual([]);
    } finally {
      webgl.dispose();
      webgpu.dispose();
    }
  });

  test('waits for the file, then has nothing left to wait for', async () => {
    const compiled = compile('  ret = texture(sampler_seaweed, uv).xyz;');
    const loading = loadPresetPictures(compiled, 'webgl');
    expect(requested()).toEqual(['organic_mottle.png']);
    let ready = false;
    void loading?.then(() => {
      ready = true;
    });
    await Bun.sleep(5);
    expect(ready).toBe(false);
    pending[0]?.land();
    await loading;
    expect(ready).toBe(true);
    expect(loadPresetPictures(compiled, 'webgl')).toBeNull();

    // Every texture over the loaded file is complete the moment it is made.
    const nearest = getSharedMilkdropTexture('organic_mottle.png', true, {
      filter: 'nearest',
      wrap: 'clamp',
    });
    expect(nearest.image).toEqual({ width: 512, height: 512 });
    expect(nearest.version).toBeGreaterThan(0);
    expect(requested()).toHaveLength(1);
  });

  test('a texture made while the file is on its way fills in when it lands', () => {
    const texture = getSharedMilkdropTexture('radial_rainbow_gradient.png');
    expect(texture.version).toBe(0);
    pending[0]?.land();
    expect(texture.image).toEqual({ width: 512, height: 512 });
    expect(texture.version).toBeGreaterThan(0);
  });

  test('a slow file holds the switch only until the deadline', async () => {
    const compiled = compile('  ret = texture(sampler_prayerwheel, uv).xyz;');
    await loadPresetPictures(compiled, 'webgl', { deadlineMs: 5 });
    expect(requested()).toEqual(['circuit_board_pattern.png']);
  });

  test('a failed file lets the switch go on, and the next preset retries', async () => {
    const compiled = compile('  ret = texture(sampler_pw_mcode1, uv).xyz;');
    const loading = loadPresetPictures(compiled, 'webgl');
    pending[0]?.fail();
    await loading;
    expect(loadPresetPictures(compiled, 'webgl')).not.toBeNull();
    expect(requested()).toEqual([
      'glyph_matrix_tile.png',
      'glyph_matrix_tile.png',
    ]);
  });

  test('the random file fetched is the one the renderer binds', () => {
    const compiled = compile('  ret = texture(sampler_rand03, uv).xyz;');
    const seen = new Set<string>();
    for (let load = 0; load < 40; load += 1) {
      void loadPresetPictures(compiled, 'webgl');
      const [file] = listPresetPictures(compiled, 'webgl');
      expect(resolveCustomSamplerTextureFile('sampler_rand03')).toBe(
        file as string,
      );
      seen.add(file as string);
    }
    // Still a fresh draw per load.
    expect(seen.size).toBeGreaterThan(1);

    const [before] = listPresetPictures(compiled, 'webgl');
    void loadPresetPictures(compiled, 'webgl', { redrawRandom: false });
    expect(listPresetPictures(compiled, 'webgl')).toEqual([before as string]);
  });
});

describe('binding them', () => {
  type SharedManager = {
    setDirectShaderPrograms: (warp: unknown, comp: unknown) => void;
    compositeMaterial: { uniforms: Record<string, { value: unknown }> };
    warpMaterial: { uniforms: Record<string, { value: unknown }> };
    dispose: () => void;
  };

  test('WebGL binds a picture that only the display shader names', () => {
    const manager = createSharedMilkdropFeedbackManager(
      320,
      180,
      WEBGL_MILKDROP_BACKEND_BEHAVIOR,
    ) as unknown as SharedManager;
    try {
      const { shaderPrograms } = compile(
        '  ret = texture(sampler_cells, uv).xyz;',
      ).ir.post;
      manager.setDirectShaderPrograms(null, shaderPrograms.comp);
      expect(manager.compositeMaterial.uniforms.sampler_cells?.value).toBe(
        getSharedMilkdropTexture('voronoi_cellular.png', true),
      );
    } finally {
      manager.dispose();
    }
  });

  test('WebGPU swaps the placeholder for the named picture', () => {
    const uniforms = createCompositeUniforms(
      new Texture(),
      new Texture(),
      getSharedMilkdropAuxTextures(),
    );
    const placeholder = uniforms.voronoiTex.value;
    expect(requested()).toEqual([]);
    bindPresetPicture('voronoi', uniforms.voronoiTex);
    expect(uniforms.voronoiTex.value).not.toBe(placeholder);
    expect(uniforms.voronoiTex.value).toBe(
      getSharedMilkdropTexture('voronoi_cellular.png', true),
    );
    // Generated noise has no file; its slot stays as it is.
    const noise = uniforms.noiseTex.value;
    bindPresetPicture('noise', uniforms.noiseTex);
    expect(uniforms.noiseTex.value).toBe(noise);
  });
});
