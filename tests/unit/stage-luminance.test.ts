import { afterEach, describe, expect, test } from 'bun:test';
import {
  FLASH_CALM_BRIGHTNESS,
  FLASH_CALM_CONTRAST,
  isFlashCalmView,
  isFlashGovernorDimming,
  resetStageLuminance,
  setStageFlashCalm,
  setStageLuminanceChannel,
  stageLuminanceScale,
} from '../../src/js/core/services/stage-luminance.ts';

function stage(): HTMLElement {
  return document.createElement('div');
}

const created: HTMLElement[] = [];
function trackedStage(): HTMLElement {
  const element = stage();
  created.push(element);
  return element;
}

afterEach(() => {
  for (const element of created.splice(0)) resetStageLuminance(element);
});

test('an unengaged stage carries no filter at all', () => {
  const element = trackedStage();
  setStageLuminanceChannel(element, 'governor', 1);
  // Not `brightness(1)`: an identity filter still forces a compositing layer
  // the renderer does not otherwise need.
  expect(element.style.filter).toBe('');
});

test('the visitor ceiling survives a governor that writes every frame', () => {
  const element = trackedStage();
  setStageLuminanceChannel(element, 'ceiling', 0.5);
  expect(element.style.filter).toBe('brightness(0.500)');

  // This is the regression the module exists for: the governor ticks on rAF
  // and, writing style.filter directly, used to erase the ceiling within a
  // frame of it being set.
  for (let i = 0; i < 5; i += 1) {
    setStageLuminanceChannel(element, 'governor', 1);
  }
  expect(element.style.filter).toBe('brightness(0.500)');
});

test('the two channels multiply, so the darker intent wins', () => {
  const element = trackedStage();
  setStageLuminanceChannel(element, 'ceiling', 0.5);
  setStageLuminanceChannel(element, 'governor', 0.4);
  expect(stageLuminanceScale(element)).toBeCloseTo(0.2, 5);
  expect(element.style.filter).toBe('brightness(0.200)');
});

test('releasing the governor restores the ceiling, not full brightness', () => {
  const element = trackedStage();
  setStageLuminanceChannel(element, 'ceiling', 0.6);
  setStageLuminanceChannel(element, 'governor', 0.3);
  setStageLuminanceChannel(element, 'governor', 1);
  expect(element.style.filter).toBe('brightness(0.600)');
});

test('a nonsense scale falls back to unity rather than blacking the stage', () => {
  const element = trackedStage();
  setStageLuminanceChannel(element, 'ceiling', Number.NaN);
  expect(stageLuminanceScale(element)).toBe(1);
});

test('channels are per-stage, so a second canvas does not inherit a clamp', () => {
  const first = trackedStage();
  const second = trackedStage();
  setStageLuminanceChannel(first, 'governor', 0.2);
  expect(second.style.filter).toBe('');
  expect(stageLuminanceScale(second)).toBe(1);
});

describe('the flash-safe calm view', () => {
  test('replaces brightness dimming with a contrast-compressed filter', () => {
    const element = trackedStage();
    setStageFlashCalm(element, true);
    expect(element.style.filter).toBe(
      `contrast(${FLASH_CALM_CONTRAST}) brightness(${FLASH_CALM_BRIGHTNESS.toFixed(3)})`,
    );
    expect(isFlashCalmView()).toBe(true);
    expect(isFlashGovernorDimming()).toBe(true);

    setStageLuminanceChannel(element, 'ceiling', 0.5);
    expect(element.style.filter).toBe(
      `contrast(${FLASH_CALM_CONTRAST}) brightness(${(FLASH_CALM_BRIGHTNESS * 0.5).toFixed(3)})`,
    );

    setStageFlashCalm(element, false);
    expect(isFlashCalmView()).toBe(false);
    expect(element.style.filter).toBe('brightness(0.500)');
  });

  test('a blackout still cuts the calm view to black', () => {
    const element = trackedStage();
    setStageFlashCalm(element, true);
    setStageLuminanceChannel(element, 'presentation', 0);
    expect(element.style.filter).toBe(
      `contrast(${FLASH_CALM_CONTRAST}) brightness(0.000)`,
    );
  });

  test('every RGB corner stays inside a WCAG-safe luminance band', () => {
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

describe('the presentation channel (live stage blackout)', () => {
  test('zero cuts the stage to black regardless of the other channels', () => {
    const element = trackedStage();
    setStageLuminanceChannel(element, 'presentation', 0);
    expect(element.style.filter).toBe('brightness(0.000)');
    expect(stageLuminanceScale(element)).toBe(0);
  });

  test('releasing restores the ceiling, not full brightness', () => {
    const element = trackedStage();
    setStageLuminanceChannel(element, 'ceiling', 0.5);
    setStageLuminanceChannel(element, 'presentation', 0);
    setStageLuminanceChannel(element, 'presentation', 1);
    expect(element.style.filter).toBe('brightness(0.500)');
  });

  test('it composes with the governor instead of fighting it', () => {
    // The governor writes its channel on a rAF loop; a blackout that owned
    // style.filter outright would be erased within a frame. Sharing the
    // owner means a governor tick while the blackout is engaged re-writes
    // the same composed zero.
    const element = trackedStage();
    setStageLuminanceChannel(element, 'presentation', 0);
    for (let i = 0; i < 5; i += 1) {
      setStageLuminanceChannel(element, 'governor', 1);
    }
    expect(element.style.filter).toBe('brightness(0.000)');
  });

  test('a blackout is not a governor dimming event', () => {
    // The "Dimming flashes" notice describes the WCAG governor; a performer
    // deliberately cutting the stage must not trip that copy.
    const element = trackedStage();
    setStageLuminanceChannel(element, 'presentation', 0);
    expect(isFlashGovernorDimming()).toBe(false);
  });
});
