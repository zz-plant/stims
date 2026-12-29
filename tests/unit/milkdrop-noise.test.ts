import { expect, test } from 'bun:test';
import { NoColorSpace } from 'three';
import {
  createMilkdropNoiseTexture,
  createMilkdropNoiseVolumeAtlasTexture,
} from '../../src/js/milkdrop/milkdrop-native-noise.ts';
import {
  buildMilkdropNoiseData,
  getMilkdropNoiseTexture,
} from '../../src/js/milkdrop/milkdrop-noise.ts';

const channel = (data: Uint8Array, index: number) =>
  Array.from(data).filter((_value, at) => at % 4 === index);

test('noise is colored: every channel is random on its own', () => {
  const data = buildMilkdropNoiseData(64, 2, 1, 1);
  const [red, green] = [channel(data, 0), channel(data, 1)];
  const mean = red.reduce((sum, value) => sum + value, 0) / red.length;
  expect(mean).toBeGreaterThan(115);
  expect(mean).toBeLessThan(140);
  const same = red.filter((value, at) => value === green[at]).length;
  expect(same / red.length).toBeLessThan(0.05);
});

test('the smoother textures change slowly from texel to texel', () => {
  const roughness = (zoom: number, dimensions: 2 | 3) => {
    const size = 32;
    const red = channel(buildMilkdropNoiseData(size, dimensions, zoom, 7), 0);
    let total = 0;
    for (let at = 1; at < red.length; at += 1) {
      if (at % size !== 0) total += Math.abs(red[at] - red[at - 1]);
    }
    return total / red.length;
  };
  expect(roughness(8, 2)).toBeLessThan(roughness(4, 2));
  expect(roughness(4, 2)).toBeLessThan(roughness(1, 2) / 2);
  expect(roughness(4, 3)).toBeLessThan(roughness(1, 3) / 2);
});

test('the same texture comes back each time, with the same picture', () => {
  expect(getMilkdropNoiseTexture('lq')).toBe(getMilkdropNoiseTexture('lq'));
  expect(buildMilkdropNoiseData(16, 2, 4, 3)).toEqual(
    buildMilkdropNoiseData(16, 2, 4, 3),
  );
});

test('projectM noise textures carry raw stored bytes, not sRGB', () => {
  // A preset's comp shader skips the built-in composite gamma (#1943), so a
  // sRGB-tagged noise texture would be decoded to linear and darken
  // 260-compshader-noise_lq (mean 79.1 vs the reference's 127.7).
  expect(createMilkdropNoiseTexture().colorSpace).toBe(NoColorSpace);
  expect(createMilkdropNoiseVolumeAtlasTexture().colorSpace).toBe(NoColorSpace);
});
