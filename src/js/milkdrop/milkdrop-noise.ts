import {
  Data3DTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  NearestMipmapNearestFilter,
  RepeatWrapping,
  RGBAFormat,
  type Texture,
  UnsignedByteType,
} from 'three';

/**
 * The noise textures a preset's own shaders sample, made the way MilkDrop 2
 * makes them (`AddNoiseTex` and `AddNoiseVol`, as Butterchurn 2.6.7 carries
 * them): every channel random on its own, drawn sharp for the `_lq` pair and
 * smoothed over 4 or 8 texels for the others.
 *
 * `milkdrop-native-noise.ts` is a different thing: projectM's gray static,
 * which the texture layer in the shader controls reads.
 */
export type MilkdropNoiseName =
  | 'lq'
  | 'pointLq'
  | 'mq'
  | 'hq'
  | 'volumeLq'
  | 'volumeHq';

const NOISE_SIZE = 256;
const NOISE_VOLUME_SIZE = 32;

/** A fixed stream, so the same preset draws the same picture every time. */
function createByteStream(seed: number) {
  let state = seed >>> 0;
  return (range: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const unit = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    // MilkDrop adds half the range and lets the byte wrap round.
    return Math.floor(unit * range + range / 2) & 255;
  };
}

/**
 * MilkDrop's four-point curve, clamped. It is the "fast" cubic from its
 * source, not Catmull-Rom, and presets' thresholds were tuned on its shape.
 */
function interpolate(a: number, b: number, c: number, d: number, t: number) {
  const a0 = d - c - a + b;
  const a1 = a - b - a0;
  const value = a0 * t * t * t + a1 * t * t + (c - a) * t + b;
  return Math.min(255, Math.max(0, value));
}

/**
 * Noise with one random texel in every `zoom` along each axis and the curve
 * between them, one axis at a time.
 */
export function buildMilkdropNoiseData(
  size: number,
  dimensions: 2 | 3,
  zoom: number,
  seed: number,
): Uint8Array<ArrayBuffer> {
  const texels = size ** dimensions;
  const data = new Uint8Array(texels * 4);
  const nextByte = createByteStream(seed);
  const range = zoom > 1 ? 216 : 256;
  for (let index = 0; index < data.length; index += 1) {
    data[index] = nextByte(range);
  }
  if (zoom === 1) return data;

  for (let axis = 0; axis < dimensions; axis += 1) {
    const stride = size ** axis;
    for (let texel = 0; texel < texels; texel += 1) {
      const position = Math.floor(texel / stride) % size;
      const step = position % zoom;
      if (step === 0) continue;
      const line = texel - position * stride;
      const start = position - step;
      const at = (offset: number) =>
        (line + ((start + offset * zoom + size) % size) * stride) * 4;
      const [a, b, c, d] = [at(-1), at(0), at(1), at(2)];
      for (let channel = 0; channel < 4; channel += 1) {
        data[texel * 4 + channel] = interpolate(
          data[a + channel],
          data[b + channel],
          data[c + channel],
          data[d + channel],
          step / zoom,
        );
      }
    }
  }
  return data;
}

function finishTexture<T extends Texture>(texture: T, point = false): T {
  texture.format = RGBAFormat;
  texture.type = UnsignedByteType;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.minFilter = point
    ? NearestMipmapNearestFilter
    : LinearMipmapLinearFilter;
  texture.magFilter = point ? NearestFilter : LinearFilter;
  texture.generateMipmaps = true;
  // No color space: shaders do arithmetic on these bytes as numbers.
  texture.needsUpdate = true;
  return texture;
}

function create2d(zoom: number, seed: number, point = false) {
  return finishTexture(
    new DataTexture(
      buildMilkdropNoiseData(NOISE_SIZE, 2, zoom, seed),
      NOISE_SIZE,
      NOISE_SIZE,
    ),
    point,
  );
}

function createVolume(zoom: number, seed: number) {
  const texture = finishTexture(
    new Data3DTexture(
      buildMilkdropNoiseData(NOISE_VOLUME_SIZE, 3, zoom, seed),
      NOISE_VOLUME_SIZE,
      NOISE_VOLUME_SIZE,
      NOISE_VOLUME_SIZE,
    ),
  );
  texture.wrapR = RepeatWrapping;
  return texture;
}

const CREATE_NOISE = {
  lq: () => create2d(1, 1),
  // The same picture as `lq`, read without smoothing.
  pointLq: () => create2d(1, 1, true),
  mq: () => create2d(4, 2),
  hq: () => create2d(8, 3),
  volumeLq: () => createVolume(1, 4),
  volumeHq: () => createVolume(4, 5),
} satisfies Record<MilkdropNoiseName, () => Texture>;

const textures = new Map<MilkdropNoiseName, Texture>();

/** Built on first use: a preset without noise never pays for it. */
export function getMilkdropNoiseTexture(name: MilkdropNoiseName): Texture {
  let texture = textures.get(name);
  if (!texture) {
    texture = CREATE_NOISE[name]();
    textures.set(name, texture);
  }
  return texture;
}
