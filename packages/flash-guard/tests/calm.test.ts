import { describe, expect, test } from 'bun:test';
import {
  FLASH_CALM_BRIGHTNESS,
  FLASH_CALM_CONTRAST,
  flashCalmFilter,
} from '../src/calm.ts';

const linear = (value: number) => {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const transform = (value: number) => {
  const contrasted = Math.min(
    1,
    Math.max(0, (value - 0.5) * FLASH_CALM_CONTRAST + 0.5),
  );
  return Math.min(1, Math.max(0, contrasted * FLASH_CALM_BRIGHTNESS));
};
const luminance = (r: number, g: number, b: number) =>
  0.2126 * linear(r * 255) +
  0.7152 * linear(g * 255) +
  0.0722 * linear(b * 255);
const redFlash = (r: number, g: number, b: number) =>
  Math.max(0, r - g - b) * 320;

describe('flash-safe calm view', () => {
  test('formats the composed CSS filter', () => {
    expect(flashCalmFilter()).toBe('contrast(0.05) brightness(1.200)');
    expect(flashCalmFilter(0.5)).toBe('contrast(0.05) brightness(0.600)');
    expect(flashCalmFilter(0)).toBe('contrast(0.05) brightness(0.000)');
  });

  test('maps every RGB corner into a WCAG-safe readable band', () => {
    let minL = 1;
    let maxL = 0;
    let minRed = Number.POSITIVE_INFINITY;
    let maxRed = Number.NEGATIVE_INFINITY;
    for (const r of [0, 1]) {
      for (const g of [0, 1]) {
        for (const b of [0, 1]) {
          const tr = transform(r);
          const tg = transform(g);
          const tb = transform(b);
          const L = luminance(tr, tg, tb);
          const R = redFlash(tr, tg, tb);
          minL = Math.min(minL, L);
          maxL = Math.max(maxL, L);
          minRed = Math.min(minRed, R);
          maxRed = Math.max(maxRed, R);
        }
      }
    }
    expect(maxL - minL).toBeLessThan(0.1);
    expect(maxRed - minRed).toBeLessThan(20);
    expect((minL + maxL) / 2).toBeGreaterThan(0.25);
  });
});
