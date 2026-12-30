/**
 * Which bundled texture files a preset draws, and fetching them before it
 * goes on stage.
 *
 * About a hundred of the 2,655 catalog presets sample one of the bundled
 * PNGs. The feedback managers bind a file when a shader first reads it, which
 * on its own would show a black or noisy frame while it arrives. The preset
 * switch gate (runtime/preset-switch-warmup.ts) calls `loadPresetPictures`
 * first and holds the switch until the files are here.
 */
import {
  extractReferencedCustomSamplers,
  redrawRandomSampler,
} from 'milkdrop-toolchain/src/compiler/custom-samplers.ts';
import { isMilkdropShaderProgramBackendExecutable } from 'milkdrop-toolchain/src/compiler/shader-execution-classification.ts';
import {
  CUSTOM_TEXTURE_FILES,
  MILKDROP_TEXTURE_FILES,
} from 'milkdrop-toolchain/src/texture-files.ts';
import { loadMilkdropPictures } from './feedback-texture-utils.ts';
import { getCachedGlslForShaderProgram } from './shader-program-glsl.ts';
import { collectMilkdropTextureBindings } from './texture-bindings.ts';
import type { MilkdropCompiledPreset } from './types.ts';

/**
 * How long a switch may wait for a picture. The outgoing preset keeps playing
 * meanwhile. The largest file is 207 KB, about a second at 1.6 Mbps; past
 * this the switch goes ahead and the picture appears when it lands.
 */
export const PRESET_PICTURE_DEADLINE_MS = 4000;

const FILE_BY_SLOT: Readonly<Record<string, string>> = {
  ...MILKDROP_TEXTURE_FILES,
  ...CUSTOM_TEXTURE_FILES,
};

const AUX_UNIFORM_PATTERN =
  /\b(noise|perlin|simplex|voronoi|aura|caustics|pattern|fractal)Tex\b/gu;

/** What the WebGL manager binds: it reads the same two GLSL strings. */
function listWebglShaderPictures(ir: MilkdropCompiledPreset['ir']) {
  const files: string[] = [];
  for (const stage of ['warp', 'comp'] as const) {
    const program = ir.post.shaderPrograms[stage];
    if (!program || !isMilkdropShaderProgramBackendExecutable(program)) {
      continue;
    }
    const glsl =
      program.rawGlsl ?? getCachedGlslForShaderProgram(program, stage) ?? '';
    for (const sampler of extractReferencedCustomSamplers(glsl)) {
      if (sampler.textureFile) files.push(sampler.textureFile);
    }
    // A translated shader can reach a slot its source never names: noise()
    // and the point-sampled noise names read the bundled noise picture.
    for (const [, slot] of glsl.matchAll(AUX_UNIFORM_PATTERN)) {
      const file = slot ? FILE_BY_SLOT[slot] : undefined;
      if (file) files.push(file);
    }
  }
  return files;
}

/** What the WebGPU node builder binds, by the names in the shader text. */
function listWebgpuShaderPictures(ir: MilkdropCompiledPreset['ir']) {
  const files: string[] = [];
  for (const sampler of collectMilkdropTextureBindings(ir).external) {
    // The noise slot, where the randNN names land, is generated noise on this
    // backend unless it is read as a volume, and a name it doesn't know has
    // no stand-in.
    const generated = sampler.canonical === 'noise' && !sampler.volume;
    if (sampler.textureFile && !sampler.substitute && !generated) {
      files.push(sampler.textureFile);
    }
  }
  return files;
}

export function listPresetPictures(
  { ir }: Pick<MilkdropCompiledPreset, 'ir'>,
  backend: 'webgl' | 'webgpu',
): string[] {
  const files =
    backend === 'webgl'
      ? listWebglShaderPictures(ir)
      : listWebgpuShaderPictures(ir);
  const { textureLayer, warpTexture } = ir.post.shaderControls;
  for (const { source } of [textureLayer, warpTexture]) {
    const file = FILE_BY_SLOT[source];
    if (file && !(backend === 'webgpu' && source === 'noise')) files.push(file);
  }
  return files.filter((file, index) => files.indexOf(file) === index);
}

/**
 * Starts one load of a preset: draws its random textures, then fetches every
 * file it reads. Null when there is nothing to wait for; otherwise resolves
 * when the files have loaded or failed, or at the deadline.
 */
export function loadPresetPictures(
  compiled: Pick<MilkdropCompiledPreset, 'ir'>,
  backend: 'webgl' | 'webgpu',
  {
    deadlineMs = PRESET_PICTURE_DEADLINE_MS,
    redrawRandom = true,
  }: {
    deadlineMs?: number;
    /** False when the same preset starts over and should look the same. */
    redrawRandom?: boolean;
  } = {},
): Promise<void> | null {
  if (redrawRandom) {
    const { external } = collectMilkdropTextureBindings(compiled.ir);
    for (const sampler of external) {
      if (sampler.random) redrawRandomSampler(sampler.name);
    }
  }
  const loading = loadMilkdropPictures(listPresetPictures(compiled, backend));
  if (!loading) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, deadlineMs);
    void loading.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
