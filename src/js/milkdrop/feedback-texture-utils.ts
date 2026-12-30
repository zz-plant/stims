import { MILKDROP_TEXTURE_FILES } from 'milkdrop-toolchain/src/texture-files.ts';
import {
  ClampToEdgeWrapping,
  NearestFilter,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  TextureLoader,
} from 'three';

/**
 * Shared texture loading/configuration used by both the WebGL
 * (feedback-manager-shared.ts) and WebGPU (feedback-manager-webgpu-composite.ts)
 * feedback managers. The per-manager placeholder/noise textures stay local to
 * each manager; only the byte-identical spec table, sample-mode contract,
 * URL resolution and loader cache live here so the two paths cannot drift.
 */

export const AUX_TEXTURE_SPECS = {
  noise: { fileName: MILKDROP_TEXTURE_FILES.noise, colorTexture: false },
  perlin: { fileName: MILKDROP_TEXTURE_FILES.perlin, colorTexture: false },
  simplex: { fileName: MILKDROP_TEXTURE_FILES.simplex, colorTexture: false },
  voronoi: { fileName: MILKDROP_TEXTURE_FILES.voronoi, colorTexture: false },
  aura: { fileName: MILKDROP_TEXTURE_FILES.aura, colorTexture: true },
  caustics: { fileName: MILKDROP_TEXTURE_FILES.caustics, colorTexture: false },
  pattern: { fileName: MILKDROP_TEXTURE_FILES.pattern, colorTexture: false },
  fractal: { fileName: MILKDROP_TEXTURE_FILES.fractal, colorTexture: false },
} as const satisfies Record<
  keyof typeof MILKDROP_TEXTURE_FILES,
  { fileName: string; colorTexture: boolean }
>;

export type AuxTextureName = keyof typeof AUX_TEXTURE_SPECS;

export type MilkdropTextureSampleMode = {
  filter: 'linear' | 'nearest';
  wrap: 'repeat' | 'clamp';
};

// Must be initialized before any placeholder-texture IIFE reads it as a
// default parameter at module load.
export const DEFAULT_TEXTURE_SAMPLE_MODE: MilkdropTextureSampleMode = {
  filter: 'linear',
  wrap: 'repeat',
};

export function resolveTextureUrl(fileName: string) {
  const baseUrl =
    typeof import.meta.env.BASE_URL === 'string'
      ? import.meta.env.BASE_URL
      : '/';
  const normalizedBaseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalizedBaseUrl}textures/${fileName}`;
}

export function configureMilkdropTexture(
  textureValue: Texture,
  colorTexture = false,
  sampleMode: MilkdropTextureSampleMode = DEFAULT_TEXTURE_SAMPLE_MODE,
) {
  const wrapMode =
    sampleMode.wrap === 'clamp' ? ClampToEdgeWrapping : RepeatWrapping;
  textureValue.wrapS = wrapMode;
  textureValue.wrapT = wrapMode;
  if (sampleMode.filter === 'nearest') {
    textureValue.minFilter = NearestFilter;
    textureValue.magFilter = NearestFilter;
  }
  if (colorTexture) {
    textureValue.colorSpace = SRGBColorSpace;
  }
  return textureValue;
}

type MilkdropPicture = {
  /** Holds the image; every texture handed out shares its source. */
  base: Texture;
  /** Textures waiting to upload once the image arrives. */
  waiting: Texture[];
  loaded: boolean;
  /** Resolves when the file has loaded or failed; never rejects. */
  settled: Promise<void>;
};

const sharedMilkdropTextureCache = new Map<string, Texture>();
/**
 * One entry per texture file, fetched the first time something asks for it.
 * A preset can want the same file with several filter, wrap or color
 * settings; those are separate textures over the one image, so a file that is
 * already here binds complete on the frame that asks.
 */
const milkdropPictures = new Map<string, MilkdropPicture>();
const milkdropTextureLoader = new TextureLoader();

function requestMilkdropPicture(fileName: string): MilkdropPicture {
  const existing = milkdropPictures.get(fileName);
  if (existing) return existing;
  let settle = () => {};
  const picture: MilkdropPicture = {
    base: null as unknown as Texture,
    waiting: [],
    loaded: false,
    settled: new Promise((resolve) => {
      settle = resolve;
    }),
  };
  milkdropPictures.set(fileName, picture);
  picture.base = milkdropTextureLoader.load(
    resolveTextureUrl(fileName),
    () => {
      picture.loaded = true;
      for (const waiting of picture.waiting) waiting.needsUpdate = true;
      picture.waiting.length = 0;
      settle();
    },
    undefined,
    () => {
      // Forget the failure, so the next preset that names the file retries.
      milkdropPictures.delete(fileName);
      for (const [key, textureValue] of sharedMilkdropTextureCache) {
        if (textureValue.source === picture.base.source) {
          sharedMilkdropTextureCache.delete(key);
        }
      }
      settle();
    },
  );
  return picture;
}

/**
 * Fetches the files a preset is about to draw. Null when every one is already
 * here, so the caller can carry on in the same tick; otherwise a promise that
 * resolves once each has loaded or failed.
 */
export function loadMilkdropPictures(
  fileNames: readonly string[],
): Promise<void> | null {
  const missing = fileNames
    .map(requestMilkdropPicture)
    .filter((picture) => !picture.loaded);
  if (missing.length === 0) return null;
  return Promise.all(missing.map((picture) => picture.settled)).then(() => {});
}

/** The decoded image behind a texture file, or null when it failed to load. */
export async function loadMilkdropPictureImage(
  fileName: string,
): Promise<HTMLImageElement | HTMLCanvasElement | null> {
  const picture = requestMilkdropPicture(fileName);
  await picture.settled;
  return (picture.base.image ?? null) as
    | HTMLImageElement
    | HTMLCanvasElement
    | null;
}

export function getSharedMilkdropTexture(
  fileName: string,
  colorTexture = false,
  sampleMode: MilkdropTextureSampleMode = DEFAULT_TEXTURE_SAMPLE_MODE,
) {
  const cacheKey = `${fileName}:${colorTexture ? 'srgb' : 'linear'}:${sampleMode.filter}:${sampleMode.wrap}`;
  let textureValue = sharedMilkdropTextureCache.get(cacheKey);
  if (!textureValue) {
    const picture = requestMilkdropPicture(fileName);
    textureValue = configureMilkdropTexture(
      new Texture(),
      colorTexture,
      sampleMode,
    );
    textureValue.source = picture.base.source;
    if (picture.loaded) {
      textureValue.needsUpdate = true;
    } else {
      picture.waiting.push(textureValue);
    }
    sharedMilkdropTextureCache.set(cacheKey, textureValue);
  }
  return textureValue;
}

export function resolveAuxTextureName(source: number) {
  if (source < 0.5) {
    return null;
  }
  if (source < 1.5) {
    return 'noise';
  }
  if (source < 2.5) {
    return 'simplex';
  }
  if (source < 3.5) {
    return 'voronoi';
  }
  if (source < 4.5) {
    return 'aura';
  }
  if (source < 5.5) {
    return 'caustics';
  }
  if (source < 6.5) {
    return 'pattern';
  }
  if (source < 7.5) {
    return 'fractal';
  }
  if (source < 8.5) {
    return null;
  }
  if (source < 9.5) {
    return 'perlin';
  }
  return null;
}
