/**
 * WebGPU Composite Feedback Manager — implements WebGPU composite shader rendering, texture
 * ping-pong feedback passes, 3D noise textures, and TSL compute graph bindings.
 */

// biome-ignore-all lint/suspicious/noExplicitAny: TSL node graphs are not fully typed under the repo's current moduleResolution.

import { MILKDROP_SHADER_AUX_TEXTURE_SOURCE_IDS } from 'milkdrop-toolchain/src/shader-samplers.ts';
import type { Camera, Scene, Texture } from 'three';
import {
  ClampToEdgeWrapping,
  Color,
  Data3DTexture,
  DataTexture,
  HalfFloatType,
  LinearFilter,
  RedFormat,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  Vector4,
} from 'three';
import { type NodeBuilder, RenderTarget, TSL } from 'three/webgpu';
import { getSharedMilkdropCapturedVideoTexture } from '../core/services/captured-video-texture.ts';
import { WEBGPU_MILKDROP_BACKEND_BEHAVIOR } from './backend-behavior';
import { compositeSharedUniformDefaultsBag } from './feedback-composite-contract.ts';
import {
  AUX_TEXTURE_ATLAS_GRID_SIZE,
  AUX_TEXTURE_ATLAS_SLICE_COUNT,
} from './feedback-volume-sampling.ts';
import {
  buildMilkdropNoiseVolumeAtlasData,
  createMilkdropNoiseTexture,
  createMilkdropNoiseVolumeAtlasTexture,
  MILKDROP_NOISE_VOLUME_ATLAS_SLICE_SIZE,
} from './milkdrop-native-noise.ts';
import type { TslNode } from './renderer-helpers/tsl-node-types.ts';
import type { MilkdropFeedbackCompositeState } from './types';

const {
  Fn,
  atan,
  clamp,
  cos,
  floor,
  float,
  fract,
  length,
  mix,
  select,
  sin,
  step,
  texture,
  texture3D,
  uniform,
  vec2,
  vec3,
  vec4,
} = TSL;

export type CompositeUniformBag = Record<string, any>;

/**
 * TSL uniform nodes for the shared deterministic composite defaults, from the
 * contract table. The WebGL bag reads the same table through
 * compositeSharedUniformDefaultsBag(); keeping both bags on the one table is
 * what the differential test (milkdrop-feedback-uniform-contract.test.ts)
 * proves. WebGPU-only uniforms (mixAlpha, zoom, feedbackTexture,
 * warpCenterScale, warpZoomExponent, post/*, texsizeNoise*) and
 * profile/size-derived shared ones (currentFrameBoost,
 * texelSize, texsize, rand_preset) stay with this manager.
 */
function sharedCompositeUniformNodes(): Record<string, any> {
  const nodes: Record<string, any> = {};
  for (const [name, entry] of Object.entries(
    compositeSharedUniformDefaultsBag(),
  )) {
    const value = entry.value;
    nodes[name] =
      typeof value === 'number'
        ? uniform(value)
        : value instanceof Color
          ? uniform(value)
          : value instanceof Vector2
            ? uniform(value)
            : uniform(value as Vector4);
  }
  return nodes;
}

export type FeedbackRendererLike = {
  render: (scene: Scene, camera: Camera) => void;
  setRenderTarget: (target: RenderTarget | null) => void;
};

export {
  CUSTOM_TEXTURE_FILES,
  MILKDROP_TEXTURE_FILES,
} from 'milkdrop-toolchain/src/texture-files.ts';

import {
  CUSTOM_TEXTURE_FILES,
  MILKDROP_TEXTURE_FILES,
} from 'milkdrop-toolchain/src/texture-files.ts';
import { resolveEffectiveTexture } from './custom-texture-manager.ts';
import {
  AUX_TEXTURE_SPECS,
  type AuxTextureName,
  configureMilkdropTexture,
  DEFAULT_TEXTURE_SAMPLE_MODE,
  getSharedMilkdropTexture,
  loadMilkdropPictureImage,
  type MilkdropTextureSampleMode,
} from './feedback-texture-utils.ts';

export {
  configureMilkdropTexture,
  DEFAULT_TEXTURE_SAMPLE_MODE,
  getSharedMilkdropTexture,
  type MilkdropTextureSampleMode,
  resolveAuxTextureName,
  resolveTextureUrl,
} from './feedback-texture-utils.ts';

export type MilkdropCustomSamplerTextureBinding = {
  name: string;
  textureFile: string;
  texture: Texture;
};

const sharedMilkdropNativeNoiseTexture = configureMilkdropTexture(
  createMilkdropNoiseTexture(),
);
const sharedMilkdropNativeNoiseVolumeAtlasTexture = configureMilkdropTexture(
  createMilkdropNoiseVolumeAtlasTexture(),
);
const sharedMilkdropTexturePlaceholder = sharedMilkdropNativeNoiseTexture;

export function getSharedMilkdropTexturePlaceholder() {
  return sharedMilkdropTexturePlaceholder;
}

const shared3DPlaceholderRed = (() => {
  const atlasData = buildMilkdropNoiseVolumeAtlasData();
  const sliceSize = MILKDROP_NOISE_VOLUME_ATLAS_SLICE_SIZE;
  const sliceCount = AUX_TEXTURE_ATLAS_SLICE_COUNT;
  const gridSize = AUX_TEXTURE_ATLAS_GRID_SIZE;
  const atlasSize = gridSize * sliceSize;
  const volumeData = new Uint8Array(sliceSize * sliceSize * sliceCount);

  for (let z = 0; z < sliceCount; z++) {
    const tileX = z % gridSize;
    const tileY = Math.floor(z / gridSize);
    for (let y = 0; y < sliceSize; y++) {
      for (let x = 0; x < sliceSize; x++) {
        const srcIdx =
          ((tileY * sliceSize + y) * atlasSize + tileX * sliceSize + x) * 4;
        const dstIdx = z * sliceSize * sliceSize + y * sliceSize + x;
        volumeData[dstIdx] = atlasData[srcIdx];
      }
    }
  }

  const tex = new Data3DTexture(volumeData, sliceSize, sliceSize, sliceCount);
  tex.format = RedFormat;
  tex.type = UnsignedByteType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
})();

const shared3DPlaceholderRGBA = (() => {
  const atlasData = buildMilkdropNoiseVolumeAtlasData();
  const sliceSize = MILKDROP_NOISE_VOLUME_ATLAS_SLICE_SIZE;
  const sliceCount = AUX_TEXTURE_ATLAS_SLICE_COUNT;
  const gridSize = AUX_TEXTURE_ATLAS_GRID_SIZE;
  const atlasSize = gridSize * sliceSize;
  const volumeData = new Uint8Array(sliceSize * sliceSize * sliceCount * 4);

  for (let z = 0; z < sliceCount; z++) {
    const tileX = z % gridSize;
    const tileY = Math.floor(z / gridSize);
    for (let y = 0; y < sliceSize; y++) {
      for (let x = 0; x < sliceSize; x++) {
        const srcIdx =
          ((tileY * sliceSize + y) * atlasSize + tileX * sliceSize + x) * 4;
        const dstIdx = (z * sliceSize * sliceSize + y * sliceSize + x) * 4;
        volumeData[dstIdx] = atlasData[srcIdx];
        volumeData[dstIdx + 1] = atlasData[srcIdx + 1];
        volumeData[dstIdx + 2] = atlasData[srcIdx + 2];
        volumeData[dstIdx + 3] = atlasData[srcIdx + 3];
      }
    }
  }

  const tex = new Data3DTexture(volumeData, sliceSize, sliceSize, sliceCount);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  // Same round trip as the 2D noise texture: these are projectM's stored
  // bytes, and the renderer encodes its output back to sRGB, so leaving them
  // linear brightens a mid-grey 127 to ~187 (measured on
  // 261-compshader-noisevol_lq: mean 178.5 against a reference mean of 124.3).
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
})();

const shared2DPlaceholderRGBA = (() => {
  const data = new Uint8Array(4);
  const tex = new DataTexture(data, 1, 1, RGBAFormat, UnsignedByteType);
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
})();

export const MILKDROP_NOISE_VOLUME_SIZE = AUX_TEXTURE_ATLAS_SLICE_COUNT;
export function bindCustomMilkdropSamplerTexture(
  name: string,
  textureFile: string | null,
  sampleMode: MilkdropTextureSampleMode = DEFAULT_TEXTURE_SAMPLE_MODE,
): MilkdropCustomSamplerTextureBinding | null {
  const effective = resolveEffectiveTexture(
    name,
    textureFile,
    true,
    sampleMode,
  );
  if (!effective) return null;
  return {
    name,
    textureFile: textureFile ?? 'custom',
    texture: effective,
  };
}

function getSliceSize(img: { width: number; height: number }): number {
  return Math.floor(
    Math.min(img.width, img.height) / AUX_TEXTURE_ATLAS_GRID_SIZE,
  );
}

const shared3dTextureCache = new Map<string, Data3DTexture>();
const shared3dLoadingCache = new Map<string, Promise<Data3DTexture>>();

function buildAtlasVolumeData(
  source: HTMLImageElement | HTMLCanvasElement,
  width: number,
  height: number,
  useRedChannel: boolean,
): Uint8Array {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const grid = AUX_TEXTURE_ATLAS_GRID_SIZE;
  const sliceSize = Math.floor(width / grid);
  const voxelCount = sliceSize * sliceSize * AUX_TEXTURE_ATLAS_SLICE_COUNT;
  const channelCount = useRedChannel ? 1 : 4;
  const volume = new Uint8Array(voxelCount * channelCount);
  if (!ctx) return volume;
  ctx.drawImage(source, 0, 0);
  const imageData = ctx.getImageData(0, 0, width, height);
  for (let z = 0; z < AUX_TEXTURE_ATLAS_SLICE_COUNT; z++) {
    const gridY = Math.floor(z / grid);
    const gridX = z % grid;
    for (let y = 0; y < sliceSize; y++) {
      for (let x = 0; x < sliceSize; x++) {
        const srcIdx =
          ((gridY * sliceSize + y) * width + (gridX * sliceSize + x)) * 4;
        const dstIdx =
          (z * sliceSize * sliceSize + y * sliceSize + x) * channelCount;
        if (useRedChannel) {
          volume[dstIdx] = imageData.data[srcIdx];
        } else {
          volume[dstIdx] = imageData.data[srcIdx];
          volume[dstIdx + 1] = imageData.data[srcIdx + 1];
          volume[dstIdx + 2] = imageData.data[srcIdx + 2];
          volume[dstIdx + 3] = imageData.data[srcIdx + 3];
        }
      }
    }
  }
  return volume;
}

export async function getShared3dTexture(
  fileName: string,
  useRedChannel: boolean,
  colorTexture: boolean,
): Promise<Data3DTexture> {
  const cacheKey = `${fileName}:${useRedChannel ? 'r' : 'rgba'}`;
  const existing = shared3dTextureCache.get(cacheKey);
  if (existing) return existing;
  const loading = shared3dLoadingCache.get(cacheKey);
  if (loading) return loading;

  const promise = loadMilkdropPictureImage(fileName).then((img) => {
    if (!img) {
      shared3dLoadingCache.delete(cacheKey);
      return (
        useRedChannel ? shared3DPlaceholderRed : shared3DPlaceholderRGBA
      ) as Data3DTexture;
    }
    const sliceSize = getSliceSize(img);
    const volumeTex = new Data3DTexture(
      buildAtlasVolumeData(img, img.width, img.height, useRedChannel),
      sliceSize,
      sliceSize,
      AUX_TEXTURE_ATLAS_SLICE_COUNT,
    );
    volumeTex.format = useRedChannel ? RedFormat : RGBAFormat;
    volumeTex.type = UnsignedByteType;
    volumeTex.wrapS = RepeatWrapping;
    volumeTex.wrapT = RepeatWrapping;
    volumeTex.wrapR = RepeatWrapping;
    volumeTex.minFilter = LinearFilter;
    volumeTex.magFilter = LinearFilter;
    if (colorTexture) {
      volumeTex.colorSpace = SRGBColorSpace;
    }
    volumeTex.needsUpdate = true;
    shared3dTextureCache.set(cacheKey, volumeTex);
    return volumeTex;
  });
  shared3dLoadingCache.set(cacheKey, promise);
  return promise;
}

export async function getSharedSimplex3dTexture(): Promise<Data3DTexture> {
  return getShared3dTexture(MILKDROP_TEXTURE_FILES.simplex, false, false);
}

export function getShared3dAuxTexture(
  name: AuxTextureName,
): Promise<Data3DTexture> {
  if (name === 'simplex') {
    return getSharedSimplex3dTexture();
  }
  const spec = AUX_TEXTURE_SPECS[name];
  return getShared3dTexture(spec.fileName, false, spec.colorTexture);
}

export function getSharedMilkdropAuxTextures() {
  return {
    noise: sharedMilkdropNativeNoiseTexture,
    perlin: sharedMilkdropNativeNoiseTexture,
    simplex: sharedMilkdropNativeNoiseVolumeAtlasTexture,
    voronoi: getSharedMilkdropTexturePlaceholder(),
    aura: getSharedMilkdropTexturePlaceholder(),
    caustics: getSharedMilkdropTexturePlaceholder(),
    pattern: getSharedMilkdropTexturePlaceholder(),
    fractal: getSharedMilkdropTexturePlaceholder(),
    glyph: getSharedMilkdropTexturePlaceholder(),
    organic: getSharedMilkdropTexturePlaceholder(),
    video: getSharedMilkdropCapturedVideoTexture(),
  } satisfies Record<AuxTextureName | 'glyph' | 'organic' | 'video', Texture>;
}

/**
 * The bundled file behind each named 2D slot a shader body can sample. Color
 * handling follows WebGL, which binds every named sampler as sRGB
 * (`resolveEffectiveTexture`); glyph and organic keep the linear read this
 * backend has always given them. `noise` is absent because this backend draws
 * it from generated noise.
 */
const PRESET_PICTURES: Readonly<
  Record<string, { fileName: string; colorTexture: boolean }>
> = {
  perlin: { fileName: MILKDROP_TEXTURE_FILES.perlin, colorTexture: true },
  simplex: { fileName: MILKDROP_TEXTURE_FILES.simplex, colorTexture: true },
  voronoi: { fileName: MILKDROP_TEXTURE_FILES.voronoi, colorTexture: true },
  aura: { fileName: MILKDROP_TEXTURE_FILES.aura, colorTexture: true },
  caustics: { fileName: MILKDROP_TEXTURE_FILES.caustics, colorTexture: true },
  pattern: { fileName: MILKDROP_TEXTURE_FILES.pattern, colorTexture: true },
  fractal: { fileName: MILKDROP_TEXTURE_FILES.fractal, colorTexture: true },
  glyph: { fileName: CUSTOM_TEXTURE_FILES.glyph, colorTexture: false },
  organic: { fileName: CUSTOM_TEXTURE_FILES.organic, colorTexture: false },
};

/**
 * Slots start on placeholder noise and fetch their file when a preset's
 * shader first names them. A preset switch waits for the file beforehand
 * (preset-pictures.ts), so the picture is there on the first frame.
 */
export function bindPresetPicture(
  source: string,
  node: ReturnType<typeof texture>,
) {
  const picture = PRESET_PICTURES[source];
  if (picture) {
    node.value = getSharedMilkdropTexture(
      picture.fileName,
      picture.colorTexture,
    );
  }
  return node;
}

function bindPresetVolume(source: string, node: ReturnType<typeof texture3D>) {
  if (source in AUX_TEXTURE_SPECS) {
    void getShared3dAuxTexture(source as AuxTextureName).then((volume) => {
      node.value = volume;
    });
  }
  return node;
}

/**
 * @param depthBuffer Only the scene target, where the preset's geometry is
 *   drawn, tests depth. Every other feedback target takes single
 *   fullscreen-quad passes, so a depth attachment there is cleared and stored
 *   every pass for nothing: memory traffic that tile-based phone GPUs and
 *   integrated GPUs pay for, and that changes no pixel. Pipeline warm-up
 *   compiles the composite against the write target and submits it into a
 *   display target, so those two must agree on depth for the warm pipeline to
 *   be the one used.
 */
export function createFeedbackRenderTarget(
  width: number,
  height: number,
  resolutionScale: number,
  { depthBuffer }: { depthBuffer: boolean },
) {
  const profile = WEBGPU_MILKDROP_BACKEND_BEHAVIOR.feedbackProfile;
  const scaledWidth = Math.max(1, Math.round(width * resolutionScale));
  const scaledHeight = Math.max(1, Math.round(height * resolutionScale));
  const target = new RenderTarget(scaledWidth, scaledHeight, {
    depthBuffer,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    type: WEBGPU_MILKDROP_BACKEND_BEHAVIOR.useHalfFloatFeedback
      ? HalfFloatType
      : undefined,
  });
  target.samples = profile.samples;
  return target;
}

export function hasOverlayReplaceFeedback(
  state: MilkdropFeedbackCompositeState,
) {
  return (
    state.overlayTextureSource > 0.5 &&
    state.overlayTextureMode > 0.5 &&
    state.overlayTextureMode < 1.5
  );
}

export function hasOverlayBlendFeedback(state: MilkdropFeedbackCompositeState) {
  return (
    state.overlayTextureSource > 0.5 &&
    state.overlayTextureMode >= 1.5 &&
    Math.abs(state.overlayTextureAmount) > 0.0001
  );
}

export function hasWarpTextureFeedback(state: MilkdropFeedbackCompositeState) {
  return (
    state.warpTextureSource > 0.5 && Math.abs(state.warpTextureAmount) > 0.0001
  );
}

export function createCompositeUniforms(
  sceneTexture: Texture,
  previousTexture: Texture,
  auxTextures: Record<string, Texture>,
) {
  return {
    currentTex: texture(sceneTexture),
    previousTex: texture(previousTexture),
    // This frame's internal image written by the feedback-blend pass; the
    // display-only composite pass reads it (rebound per frame by the manager).
    internalTex: texture(previousTexture),
    // MilkDrop's sampler_fc_main reads the warp output. The WebGPU pipeline
    // produces that image inside the feedback-blend pass, so warpTex aliases
    // the internal/warped frame (rebound per frame in render()).
    warpTex: texture(shared2DPlaceholderRGBA),
    noiseTex: texture(auxTextures.noise),
    // projectM generates these two in code (PerlinNoise.cpp) instead of
    // shipping PNGs: noise_lq is 256x256 grayscale static and noisevol its
    // 32^3 companion volume, both GL_REPEAT + GL_LINEAR. WebGL has bound them
    // since the native-noise work landed; WebGPU had no binding at all.
    noiseLqTex: texture(sharedMilkdropNativeNoiseTexture),
    noisevolTex: texture(sharedMilkdropNativeNoiseVolumeAtlasTexture),
    noisevolTex3D: texture3D(shared3DPlaceholderRGBA),
    perlinTex: texture(auxTextures.perlin),
    simplexTex: texture(auxTextures.simplex),
    voronoiTex: texture(auxTextures.voronoi),
    auraTex: texture(auxTextures.aura),
    causticsTex: texture(auxTextures.caustics),
    patternTex: texture(auxTextures.pattern),
    fractalTex: texture(auxTextures.fractal),
    videoTex: texture(auxTextures.video),
    glyphTex: texture(auxTextures.glyph),
    organicTex: texture(auxTextures.organic),
    // The WebGPU feedback pipeline runs a single gaussian blur pass; the
    // three blur samplers all read its output (rebound by the manager).
    // MilkDrop's progressive blur1→blur2→blur3 chain is not reproduced on
    // this backend, but the samplers resolve to a real texture instead of
    // the neutral fallback.
    blur1Tex: texture(shared2DPlaceholderRGBA),
    blur2Tex: texture(shared2DPlaceholderRGBA),
    blur3Tex: texture(shared2DPlaceholderRGBA),
    audioTex: texture(shared2DPlaceholderRGBA),
    noiseTex3D: texture3D(shared3DPlaceholderRGBA),
    perlinTex3D: texture3D(shared3DPlaceholderRGBA),
    simplexTex3D: texture3D(shared3DPlaceholderRGBA),
    voronoiTex3D: texture3D(shared3DPlaceholderRGBA),
    auraTex3D: texture3D(shared3DPlaceholderRGBA),
    causticsTex3D: texture3D(shared3DPlaceholderRGBA),
    patternTex3D: texture3D(shared3DPlaceholderRGBA),
    fractalTex3D: texture3D(shared3DPlaceholderRGBA),
    mixAlpha: uniform(0.18),
    ...sharedCompositeUniformNodes(),
    zoom: uniform(1.02),
    feedbackTexture: uniform(0),
    // Per-frame BASE values of the warp variables the per-fragment per-pixel
    // program may overwrite, packed the way the q/t register banks are: one
    // vec4 (cx, cy, sx, sy) plus the scalar exponent, rather than five
    // separate uniform nodes. MilkDrop seeds every per-pixel vertex from these
    // before running the block (butterchurn runPixelEquations:2610-2621), so a
    // preset that writes only `cx` still needs correct sx/sy/zoomexp.
    // Defaults are MilkDrop's: centre of screen, no anisotropy, flat exponent.
    warpCenterScale: uniform(new Vector4(0.5, 0.5, 1, 1)),
    warpZoomExponent: uniform(1),
    // 0 while the blend pass draws the warped previous frame on its own.
    geometryAmount: uniform(1),
    // Seed the WebGPU path from its backend profile so current-frame
    // weighting stays in the same lane as the WebGPU renderer.
    currentFrameBoost: uniform(
      WEBGPU_MILKDROP_BACKEND_BEHAVIOR.feedbackProfile.currentFrameBoost,
    ),
    // MilkDrop per-frame registers (`tele`, `hordist`, …) that a directly
    // executed shader body reads without ever assigning. WebGL declares each
    // as `uniform float` and drives it from the VM's frame state; here the
    // executor binds one uniform node per name on first read (see
    // getShaderEnvValue in feedback-manager-webgpu-shader-env.ts) and the manager
    // writes the values every frame next to the q/t banks. Cleared when the
    // composite graph is rebuilt for a new preset.
    perFrameVariables: new Map<string, ReturnType<typeof uniform>>(),
    // q/t register banks packed four-per-vec4 (q1..q4 in [0], q5..q8 in [1],
    // …), matching the WebGL path's _qa.._qh packing: 16 uniform nodes and 16
    // per-frame writes instead of 64 scalars.
    perPixelQ: Array.from({ length: 8 }, () =>
      uniform(new Vector4(0, 0, 0, 0)),
    ),
    perPixelT: Array.from({ length: 8 }, () =>
      uniform(new Vector4(0, 0, 0, 0)),
    ),
    postBloomStrength: uniform(0),
    postBloomThreshold: uniform(0.85),
    postBloomRadius: uniform(0.5),
    postFilmGrainAmount: uniform(0),
    postChromaticAberration: uniform(0),
    postAfterimageDamp: uniform(0),
    // Last frame's COMPOSITED display frame (afterimage included) — the
    // manager rebinds this to the retired half of the display ping-pong every
    // frame. Never a feedback/internal texture: sampling those here is what
    // caused the noisevol green-screen corruption.
    displayHistoryTex: texture(shared2DPlaceholderRGBA),
    texelSize: uniform(new Vector2(1, 1)),
    texsize: uniform(new Vector4(1, 1, 1, 1)),
    // Butterchurn bodies reference per-preset random constants as
    // rand_preset; the WebGL path rolls fresh values once per preset load.
    rand_preset: uniform(new Vector4(0, 0, 0, 0)),
    texsizeNoiseLq: uniform(new Vector4(256, 256, 1 / 256, 1 / 256)),
    texsizeNoiseHq: uniform(new Vector4(256, 256, 1 / 256, 1 / 256)),
    texsizeNoisevolHq: uniform(
      new Vector4(
        MILKDROP_NOISE_VOLUME_SIZE,
        MILKDROP_NOISE_VOLUME_SIZE,
        1 / MILKDROP_NOISE_VOLUME_SIZE,
        1 / MILKDROP_NOISE_VOLUME_SIZE,
      ),
    ),
  } satisfies CompositeUniformBag;
}

/**
 * Turns a screen-space coordinate into the coordinate that reads the same
 * point out of one of our own render targets.
 *
 * Rendering into a render target lands the image with its rows in the
 * opposite order from the uv a later pass samples it with — measured on
 * native WebGPU by presenting `sceneTarget` straight to the canvas (a preset
 * with `fWaveY=0.85` drew its wave in the top third, where WebGL draws it in
 * the bottom third). Every pass writes with that inversion, so every read of
 * one of those targets has to undo it, or content that goes around the
 * feedback loop comes back mirrored and accumulates in both directions at
 * once instead of streaming.
 *
 * Textures that were uploaded rather than rendered — noise, aura, video —
 * are not affected and must not be flipped.
 */
function flipFeedbackSampleUv(coord: any) {
  return vec2(coord.x, float(1).sub(coord.y));
}

/**
 * Reads one of the feedback manager's own render targets at a screen-space
 * coordinate. This is the only sanctioned way to sample them:
 * `check:webgpu-target-sampling` fails the build on a bare `.sample()` against
 * a target-backed uniform, because a site that forgets the row-order flip
 * produces a plausible-looking frame rather than an error.
 */
/**
 * Folds a per-source-id node table into the nested `select()` chain TSL needs.
 *
 * The ids come from MILKDROP_SHADER_AUX_TEXTURE_SOURCE_IDS, and every id from
 * 0 to the table's maximum gets its own bucket — an id with no node maps to
 * `fallback` explicitly. That property is the point: the chains this replaces
 * were nested by hand, and when ids 10 (noise_lq) and 11 (noisevol) were added
 * to the id table without a branch of their own, they silently fell into
 * glyph's `lessThan(12.5)` range and every preset reading projectM's generated
 * noise sampled the glyph asset. Hand-editing the nesting also broke twice
 * during the fix — sixteen levels of matched parentheses is not an edit, it is
 * a transcription. Here, adding a texture slot is one entry in `nodes`.
 */
function selectBySourceId(
  source: any,
  nodes: Readonly<Record<string, any>>,
  fallback: any,
) {
  const byId = new Map<number, any>();
  for (const [name, id] of Object.entries(
    MILKDROP_SHADER_AUX_TEXTURE_SOURCE_IDS,
  )) {
    if (nodes[name] !== undefined) {
      byId.set(id, nodes[name]);
    }
  }
  const maxId = Math.max(
    ...Object.values(MILKDROP_SHADER_AUX_TEXTURE_SOURCE_IDS),
  );
  let chain = fallback;
  for (let id = maxId; id >= 0; id -= 1) {
    chain = select(source.lessThan(id + 0.5), byId.get(id) ?? fallback, chain);
  }
  return chain;
}

/**
 * Return type stated rather than inferred: `textureNode` is `any` (three has
 * no single type covering every texture node these managers hold), so
 * without this the sampled texel is `any` too, and every `.rgb`/`.a` derived
 * from it silently degrades to a scalar downstream. A sample is a vec4.
 */
export function sampleFeedbackTarget(
  textureNode: any,
  screenUv: any,
): TslNode<'vec4'> {
  return textureNode.sample(flipFeedbackSampleUv(screenUv));
}

/** Wrap/clamp a coordinate in screen space, for an uploaded texture. */
export function createScreenSampleUvNode() {
  return Fn(([rawUv, wrapMode]: [any, any]) => {
    const clampedUv = clamp(rawUv, vec2(0), vec2(1));
    const wrappedUv = fract(rawUv);
    return mix(clampedUv, wrappedUv, step(0.5, wrapMode));
  });
}

/** Wrap/clamp in screen space, then flip into render-target space. */
export function createSampleUvNode() {
  const screenUv = createScreenSampleUvNode();
  return Fn(([rawUv, wrapMode]: [any, any]) =>
    flipFeedbackSampleUv(screenUv(rawUv, wrapMode)),
  );
}

export function createApplyFeedbackWarpNode() {
  return Fn(
    ([sampleUv, amount, rotationAmount]: [
      TslNode<'vec2'>,
      TslNode<'float'>,
      TslNode<'float'>,
    ]) => {
      const centered = sampleUv.sub(0.5);
      const radius = length(centered);
      const angle = atan(centered.y, centered.x);
      const spiral = sin(radius.mul(18).sub(angle.mul(4)))
        .mul(amount)
        .mul(0.08);
      const warpedAngle = angle.add(spiral).add(rotationAmount.mul(0.22));
      const warpedRadius = radius.mul(
        float(1).add(
          cos(warpedAngle.mul(3).add(radius.mul(10)))
            .mul(amount)
            .mul(0.05),
        ),
      );
      return vec2(cos(warpedAngle), sin(warpedAngle))
        .mul(warpedRadius)
        .add(0.5);
    },
  );
}

export function createSampleAuxTextureNode(
  noiseTexNode: ReturnType<typeof texture>,
  perlinTexNode: ReturnType<typeof texture>,
  simplexTexNode: ReturnType<typeof texture>,
  voronoiTexNode: ReturnType<typeof texture>,
  auraTexNode: ReturnType<typeof texture>,
  causticsTexNode: ReturnType<typeof texture>,
  patternTexNode: ReturnType<typeof texture>,
  fractalTexNode: ReturnType<typeof texture>,
  videoTexNode: ReturnType<typeof texture>,
  glyphTexNode: ReturnType<typeof texture>,
  organicTexNode: ReturnType<typeof texture>,
  noiseLqTexNode: ReturnType<typeof texture>,
  noisevolTexNode: ReturnType<typeof texture>,
  blur1TexNode: ReturnType<typeof texture>,
  blur2TexNode: ReturnType<typeof texture>,
  blur3TexNode: ReturnType<typeof texture>,
  tex3DNodes: {
    noise: ReturnType<typeof texture3D>;
    simplex: ReturnType<typeof texture3D>;
    voronoi: ReturnType<typeof texture3D>;
    aura: ReturnType<typeof texture3D>;
    caustics: ReturnType<typeof texture3D>;
    pattern: ReturnType<typeof texture3D>;
    fractal: ReturnType<typeof texture3D>;
    perlin: ReturnType<typeof texture3D>;
    noisevol: ReturnType<typeof texture3D>;
  },
) {
  const sampleAuxTexture2dBody = ([source, sampleUv]: [any, any]) => {
    const flat = vec4(0.5, 0.5, 0.5, 1);
    // Source ids and names both come from MILKDROP_SHADER_AUX_TEXTURE_SOURCE_IDS;
    // an id with no entry here falls to the flat neutral, never into a
    // neighbouring texture's bucket (the id-10/11 glyph-bleed bug).
    return selectBySourceId(
      source,
      {
        noise: noiseTexNode.sample(sampleUv),
        simplex: simplexTexNode.sample(sampleUv),
        voronoi: voronoiTexNode.sample(sampleUv),
        aura: auraTexNode.sample(sampleUv),
        caustics: causticsTexNode.sample(sampleUv),
        pattern: patternTexNode.sample(sampleUv),
        fractal: fractalTexNode.sample(sampleUv),
        video: videoTexNode.sample(sampleUv),
        perlin: perlinTexNode.sample(sampleUv),
        noise_lq: noiseLqTexNode.sample(sampleUv),
        noisevol: noisevolTexNode.sample(sampleUv),
        glyph: glyphTexNode.sample(sampleUv),
        organic: organicTexNode.sample(sampleUv),
        blur1: sampleFeedbackTarget(blur1TexNode, sampleUv),
        blur2: sampleFeedbackTarget(blur2TexNode, sampleUv),
        blur3: sampleFeedbackTarget(blur3TexNode, sampleUv),
      },
      flat,
    );
  };
  // A layout makes TSL emit this once as a WGSL function instead of
  // inlining the 16-branch chain at every call. `dynamic` reaches it from
  // 25 sites in the generic composite pipeline, which inlined came to a
  // 333KB fragment shader with 407 textureSample calls — 3.8s of GPU-process
  // shader compile on an RK3576 (Mali-G52), during which the whole browser
  // froze on every preset switch. As a function the same shader is ~10x
  // smaller with identical semantics.
  const SAMPLE_AUX_TEXTURE_2D_LAYOUT = {
    name: 'milkdropSampleAuxTexture2d',
    type: 'vec4',
    inputs: [
      { name: 'source', type: 'float' },
      { name: 'sampleUv', type: 'vec2' },
    ],
  };
  // One layout Fn per NodeBuilder, not one for the module. Three caches a
  // layout function's generated WGSL per Fn instance for the life of the
  // backend (NodeBuilder.buildFunctionNode), which is sound only for a pure
  // function of its inputs. This one captures sixteen texture bindings and
  // their uv-matrix uniforms, and those are named per builder
  // (`nodeUniform0`, `object.nodeUniform1`) and registered by whichever
  // builder generates the code. The progressive-apply warm-up compiles
  // throwaway materials over the same output nodes first, so the live
  // material's builder inherited code naming the warm builder's uniforms
  // and never registered its own — "struct member nodeUniform1 not found",
  // "unresolved value 'nodeUniform0'", and a composite pipeline that failed
  // to build on every preset switch after the first (prod telemetry,
  // 2026-09-17). `builder.uniforms` is the per-builder naming scope itself,
  // assigned once in the NodeBuilder constructor, so keying on it gives each
  // builder a Fn whose code it generated. The code strings are identical
  // across builders, so the renderer's code-keyed program cache still hits.
  const createLayoutFn = () =>
    Fn(sampleAuxTexture2dBody).setLayout(SAMPLE_AUX_TEXTURE_2D_LAYOUT);
  const layoutFnByUniformScope = new WeakMap<
    object,
    ReturnType<typeof createLayoutFn>
  >();
  const sampleAuxTexture2dNode = Fn(
    ([source, sampleUv]: [any, any], builder: NodeBuilder) => {
      // `uniforms` is the builder's per-stage uniform table; the typings
      // leave it out, but it is public and lives for the builder's lifetime.
      const scope = (builder as NodeBuilder & { uniforms: object }).uniforms;
      let layoutFn = layoutFnByUniformScope.get(scope);
      if (!layoutFn) {
        layoutFn = createLayoutFn();
        layoutFnByUniformScope.set(scope, layoutFn);
      }
      return layoutFn(source, sampleUv);
    },
  );

  const atlasSliceUvNode = Fn(([sampleUv, sliceIndex]: [any, any]) => {
    const tileScale = float(1 / AUX_TEXTURE_ATLAS_GRID_SIZE);
    const localUv = mix(vec2(0.01), vec2(0.99), fract(sampleUv));
    const column = sliceIndex.sub(
      floor(sliceIndex.div(AUX_TEXTURE_ATLAS_GRID_SIZE)).mul(
        AUX_TEXTURE_ATLAS_GRID_SIZE,
      ),
    );
    const row = floor(sliceIndex.div(AUX_TEXTURE_ATLAS_GRID_SIZE));
    return vec2(column, row).add(localUv).mul(tileScale);
  });

  const atlasTrilinearSample = Fn(
    ([source, sampleUv, sliceZ]: [any, any, any]) => {
      const sliceCount = float(AUX_TEXTURE_ATLAS_SLICE_COUNT);
      const wrappedSlice = fract(sliceZ);
      const scaledSlice = wrappedSlice.mul(sliceCount);
      const lowerSlice = floor(scaledSlice);
      const upperSlice = lowerSlice
        .add(1)
        .sub(floor(lowerSlice.add(1).div(sliceCount)).mul(sliceCount));
      const blend = fract(scaledSlice);
      const lowerSample = sampleAuxTexture2dNode(
        source,
        atlasSliceUvNode(sampleUv, lowerSlice),
      );
      const upperSample = sampleAuxTexture2dNode(
        source,
        atlasSliceUvNode(sampleUv, upperSlice),
      );
      // Match the WebGL atlas path: snap to the pure slice inside the blend
      // margins so cross-slice color never bleeds near atlas seams.
      const edgeMargin = 0.02;
      const blended = mix(lowerSample, upperSample, blend);
      // `select()` takes a boolean condition. These two read the same as the
      // `step(edge, blend)` they replace — step is 1 exactly when
      // blend >= edge — but say the predicate directly instead of routing it
      // through a float that then has to be reinterpreted as a bool.
      const snapLow = select(
        blend.greaterThanEqual(edgeMargin),
        blended,
        lowerSample,
      );
      const snapHigh = select(
        blend.greaterThanEqual(float(1).sub(edgeMargin)),
        upperSample,
        snapLow,
      );
      return snapHigh;
    },
  );

  const dynamic = Fn(
    // Typed rather than `any`: `fract(sampleUv)` feeds `vec3(uv, z)` below,
    // which needs the uv to still be a vec2. Left as `any` the whole chain
    // degrades to float and every 3D sample loses its overload.
    ([source, sampleDimension, sampleUv, sliceZ]: [
      TslNode<'float'>,
      TslNode<'float'>,
      TslNode<'vec2'>,
      TslNode<'float'>,
    ]) => {
      const wrappedUv = fract(sampleUv);
      // The 3D branch reads the 2D atlas emulation (atlasTrilinearSample),
      // never the native volumes. `dynamic` is inlined into every blend and
      // composite pipeline for the runtime-selected warp/overlay texture
      // controls, and referencing the eight native volumes here bound eight
      // texture_3d + sampler pairs into every pipeline once the volumes had
      // loaded (they dedupe to two while they are still placeholders). With
      // the 2D set, blur and the three feedback targets that is 17 sampled
      // textures — over the 16 that WebGPU guarantees and that Metal caps
      // samplers at — so bind-group-layout creation failed and 14 bundled
      // presets composited nothing (2026-09-15). Exactly one preset in the
      // 2679-preset corpus selects a 3D overlay texture through these
      // controls and none a 3D warp texture; shader bodies, the real
      // consumers of the volumes, resolve their sampler at build time and
      // still take the native path through `sampleStatic`.
      return select(
        sampleDimension.lessThan(0.5),
        sampleAuxTexture2dNode(source, wrappedUv),
        atlasTrilinearSample(source, wrappedUv, sliceZ),
      );
    },
  );

  const tex2dBySource: Readonly<Record<string, ReturnType<typeof texture>>> = {
    noise: noiseTexNode,
    simplex: simplexTexNode,
    voronoi: voronoiTexNode,
    aura: auraTexNode,
    caustics: causticsTexNode,
    pattern: patternTexNode,
    fractal: fractalTexNode,
    video: videoTexNode,
    perlin: perlinTexNode,
    noise_lq: noiseLqTexNode,
    noisevol: noisevolTexNode,
    glyph: glyphTexNode,
    organic: organicTexNode,
  };
  const feedbackTargetBySource: Readonly<
    Record<string, ReturnType<typeof texture>>
  > = {
    blur1: blur1TexNode,
    blur2: blur2TexNode,
    blur3: blur3TexNode,
  };
  /**
   * Volume each source reads on the 3D path, mirroring `native3dSample`
   * above: `noise_lq` deliberately shares `noisevol`'s volume, and video,
   * glyph, organic and the blur targets have none and fall to flat.
   */
  const tex3dBySource: Readonly<Record<string, ReturnType<typeof texture3D>>> =
    {
      noise: tex3DNodes.noise,
      simplex: tex3DNodes.simplex,
      voronoi: tex3DNodes.voronoi,
      aura: tex3DNodes.aura,
      caustics: tex3DNodes.caustics,
      pattern: tex3DNodes.pattern,
      fractal: tex3DNodes.fractal,
      perlin: tex3DNodes.perlin,
      noise_lq: tex3DNodes.noisevol,
      noisevol: tex3DNodes.noisevol,
    };

  /**
   * The same fetch, for a source that is already known while the node graph
   * is being built.
   *
   * `dynamic` picks its texture at RUN time, so it carries every slot's fetch
   * — sixteen 2D samples, ten 3D ones, and video's two-slice atlas blend on
   * top — behind a `select` chain, and TSL inlines a `Fn` at every call site.
   * A directly-executed shader body therefore paid ~58 `textureSample` calls
   * for each ONE texture it read. Measured on the four-statement composite
   * prefix of flexi-lorenz-chaser-...-discombobule-lose (7 texture reads):
   * 451 `textureSample` calls in 367 KB of WGSL, which killed the GPU process
   * inside Dawn's shader compiler with no WebGPU error emitted — a silent
   * "Page crashed", reproducible 3/3.
   *
   * A shader body names its sampler in its own source text, so the slot is a
   * constant: `resolveDirectShaderSamplerBinding` has resolved it before the
   * node is built. Emitting that one fetch keeps the chain's semantics — the
   * same `fract` wrap, the same row flip on feedback targets, the same flat
   * grey for a slot with no texture — and drops the other 57. The genuinely
   * runtime-selected uses (the warp and overlay texture uniforms, whose
   * source changes per frame) still call `dynamic`.
   */
  const sampleStatic = (
    canonicalSource: string,
    sampleDimension: '2d' | '3d',
    sampleUv: TslNode<'vec2'>,
    sliceZ: TslNode<'float'>,
  ) => {
    const flat = vec4(0.5, 0.5, 0.5, 1);
    const wrappedUv = fract(sampleUv);
    if (sampleDimension === '3d') {
      if (canonicalSource === 'video') {
        // A video frame is not a volume, so this is the one static source
        // that still needs the atlas emulation.
        return atlasTrilinearSample(
          float(MILKDROP_SHADER_AUX_TEXTURE_SOURCE_IDS.video),
          wrappedUv,
          sliceZ,
        );
      }
      const volumeNode = tex3dBySource[canonicalSource];
      return volumeNode
        ? bindPresetVolume(canonicalSource, volumeNode).sample(
            vec3(wrappedUv, fract(sliceZ)),
          )
        : flat;
    }
    const targetNode = feedbackTargetBySource[canonicalSource];
    if (targetNode) {
      return sampleFeedbackTarget(targetNode, wrappedUv);
    }
    const textureNode = tex2dBySource[canonicalSource];
    return textureNode
      ? bindPresetPicture(canonicalSource, textureNode).sample(wrappedUv)
      : flat;
  };

  return { dynamic, sampleStatic };
}
