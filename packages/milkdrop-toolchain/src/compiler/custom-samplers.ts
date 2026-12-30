import { normalizeMilkdropShaderSamplerName } from '../shader-samplers.ts';
import {
  CUSTOM_TEXTURE_FILES,
  MILKDROP_TEXTURE_FILES,
} from '../texture-files.ts';

export type MilkdropCustomSamplerFilter = 'linear' | 'nearest';
export type MilkdropCustomSamplerWrap = 'repeat' | 'clamp';

export type MilkdropCustomSamplerDeclaration = {
  name: string;
  textureFile: string | null;
  filter: MilkdropCustomSamplerFilter;
  wrap: MilkdropCustomSamplerWrap;
};

const BUNDLED_TEXTURE_FILES = new Set<string>([
  ...Object.values(MILKDROP_TEXTURE_FILES),
  ...Object.values(CUSTOM_TEXTURE_FILES),
  'radial_rainbow_gradient.png',
]);

// MilkDrop's rand00–rand15 samplers pick a random file from the textures
// directory on every preset load; the *_smalltiled variants restrict the pick
// to small tileable textures. We approximate with the bundled set: the 3D
// noise atlas is excluded (sampled as 2D it reads as a slice grid), and the
// smalltiled pool keeps only the seamlessly tiling detail textures.
const RAND_TEXTURE_POOL = [
  MILKDROP_TEXTURE_FILES.noise,
  MILKDROP_TEXTURE_FILES.voronoi,
  MILKDROP_TEXTURE_FILES.aura,
  MILKDROP_TEXTURE_FILES.caustics,
  MILKDROP_TEXTURE_FILES.pattern,
  MILKDROP_TEXTURE_FILES.fractal,
  CUSTOM_TEXTURE_FILES.glyph,
  CUSTOM_TEXTURE_FILES.organic,
  'radial_rainbow_gradient.png',
] as const;

const RAND_SMALLTILED_TEXTURE_POOL = [
  MILKDROP_TEXTURE_FILES.noise,
  MILKDROP_TEXTURE_FILES.voronoi,
  MILKDROP_TEXTURE_FILES.caustics,
  MILKDROP_TEXTURE_FILES.pattern,
  MILKDROP_TEXTURE_FILES.fractal,
  CUSTOM_TEXTURE_FILES.glyph,
  CUSTOM_TEXTURE_FILES.organic,
] as const;

/**
 * The file each randNN sampler drew for the preset now loading. The draw
 * happens once, ahead of the switch, so the file fetched beforehand is the
 * file the renderer binds.
 */
const randomSamplerDraws = new Map<string, string>();

const RAND_TEXTURE_PATTERN = /^rand\d{2}(?<smalltiled>_smalltiled)?$/u;

const DECLARATION_PATTERN =
  /\b(?:uniform\s+)?(?:sampler2D|sampler3D|Texture2D|Texture3D)\s+(sampler_[A-Za-z_][A-Za-z0-9_]*)\s*;/gu;

const REFERENCE_PATTERN = /\bsampler_[A-Za-z_][A-Za-z0-9_]*\b/gu;

/**
 * MilkDrop convention auto-binds any `sampler_xxx` reference to texture
 * `xxx` from the user's texture pack — presets rarely declare them. Names
 * the alias table can't resolve to a bundled texture still need to compile,
 * so they fall back to a bundled tileable substitute picked by a stable
 * name hash (same name always gets the same texture).
 */
export function resolveFallbackSamplerTextureFile(name: string): string {
  const resolved = resolveCustomSamplerTextureFile(name);
  if (resolved) return resolved;
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return (
    RAND_SMALLTILED_TEXTURE_POOL[hash % RAND_SMALLTILED_TEXTURE_POOL.length] ??
    MILKDROP_TEXTURE_FILES.noise
  );
}

/**
 * Collects every `sampler_*` identifier still referenced in a shader after
 * the built-in rewrites (`sampler_main` → `currentTex`, noise/blur variants,
 * …) have run. These are the texture-pack samplers that would otherwise
 * reach the GLSL compiler undeclared; each resolves to a bundled texture so
 * the caller can declare and bind them all.
 */
export function extractReferencedCustomSamplers(
  shaderText: string | null,
): MilkdropCustomSamplerDeclaration[] {
  if (!shaderText) return [];
  const declarations = new Map<string, MilkdropCustomSamplerDeclaration>();
  for (const match of shaderText.matchAll(REFERENCE_PATTERN)) {
    const name = match[0];
    if (declarations.has(name)) continue;
    declarations.set(name, {
      name,
      textureFile: resolveFallbackSamplerTextureFile(name),
      ...resolveCustomSamplerSampleMode(name),
    });
  }
  return [...declarations.values()];
}

// MilkDrop sampler names may carry a filter/address prefix: f/p (filtered vs
// point) x w/c (wrap vs clamp), e.g. `sampler_pw_mcode1`. Unprefixed names
// default to filtered + wrap.
const SAMPLE_MODE_PREFIX_PATTERN = /^(?<filter>[fp])(?<wrap>[wc])_/u;

function stripSamplerPrefix(name: string): string {
  return name.startsWith('sampler_') ? name.slice('sampler_'.length) : name;
}

export function resolveCustomSamplerSampleMode(name: string): {
  filter: MilkdropCustomSamplerFilter;
  wrap: MilkdropCustomSamplerWrap;
} {
  const match = stripSamplerPrefix(name)
    .toLowerCase()
    .match(SAMPLE_MODE_PREFIX_PATTERN);
  return {
    filter: match?.groups?.filter === 'p' ? 'nearest' : 'linear',
    wrap: match?.groups?.wrap === 'c' ? 'clamp' : 'repeat',
  };
}

function drawRandomSamplerTexture(smallTiled: boolean): string {
  const pool = smallTiled ? RAND_SMALLTILED_TEXTURE_POOL : RAND_TEXTURE_POOL;
  return pool[Math.floor(Math.random() * pool.length)] ?? pool[0];
}

/**
 * Draws a new file for a randNN sampler and keeps it until the next draw.
 * MilkDrop draws once per preset load, so callers do this once per load.
 * Any other sampler name is left alone.
 */
export function redrawRandomSampler(name: string): void {
  const key = stripSamplerPrefix(name).toLowerCase();
  const match = key.match(RAND_TEXTURE_PATTERN);
  if (match) {
    randomSamplerDraws.set(
      key,
      drawRandomSamplerTexture(Boolean(match.groups?.smalltiled)),
    );
  }
}

export function resolveCustomSamplerTextureFile(name: string): string | null {
  const rawTextureName = stripSamplerPrefix(name);
  const randMatch = rawTextureName.toLowerCase().match(RAND_TEXTURE_PATTERN);
  if (randMatch) {
    return (
      randomSamplerDraws.get(rawTextureName.toLowerCase()) ??
      drawRandomSamplerTexture(Boolean(randMatch.groups?.smalltiled))
    );
  }
  const normalized = normalizeMilkdropShaderSamplerName(name);
  if (normalized && normalized !== 'main' && normalized !== 'none') {
    const fileName =
      MILKDROP_TEXTURE_FILES[
        normalized as keyof typeof MILKDROP_TEXTURE_FILES
      ] ??
      CUSTOM_TEXTURE_FILES[normalized as keyof typeof CUSTOM_TEXTURE_FILES];
    if (fileName && BUNDLED_TEXTURE_FILES.has(fileName)) {
      return fileName;
    }
  }
  const unprefixedTextureName = rawTextureName.replace(
    SAMPLE_MODE_PREFIX_PATTERN,
    '',
  );
  const candidateNames =
    unprefixedTextureName === rawTextureName
      ? [rawTextureName]
      : [rawTextureName, unprefixedTextureName];
  const candidates = candidateNames.flatMap((candidateName) =>
    candidateName.includes('.')
      ? [candidateName]
      : [
          `${candidateName}.png`,
          `${candidateName}.jpg`,
          `${candidateName}.jpeg`,
          `${candidateName}.webp`,
        ],
  );
  return (
    candidates.find((candidate) => BUNDLED_TEXTURE_FILES.has(candidate)) ?? null
  );
}

export function extractCustomSamplerDeclarations(
  shaderText: string | null,
): MilkdropCustomSamplerDeclaration[] {
  if (!shaderText) return [];
  const declarations = new Map<string, MilkdropCustomSamplerDeclaration>();
  for (const match of shaderText.matchAll(DECLARATION_PATTERN)) {
    const name = match[1];
    if (!name) continue;
    declarations.set(name, {
      name,
      textureFile: resolveCustomSamplerTextureFile(name),
      ...resolveCustomSamplerSampleMode(name),
    });
  }
  return [...declarations.values()];
}
