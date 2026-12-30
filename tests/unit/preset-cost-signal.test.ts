import { afterEach, describe, expect, test } from 'bun:test';
import committedSkips from '../../src/data/weak-device-skips.json';
import {
  installWeakDeviceSkipsForTests,
  resetWeakDeviceSkips,
  shouldSkipPresetForDeviceTier,
} from '../../src/js/core/preset-cost-signal.ts';

afterEach(() => {
  resetWeakDeviceSkips();
});

describe('shouldSkipPresetForDeviceTier', () => {
  test('skips a listed preset on the low tier only', () => {
    installWeakDeviceSkipsForTests(['heavy']);

    expect(shouldSkipPresetForDeviceTier('heavy', 'low')).toBe(true);
    for (const tier of ['mid', 'high', 'ultra'] as const) {
      expect(shouldSkipPresetForDeviceTier('heavy', tier)).toBe(false);
    }
  });

  test('keeps a preset that is not listed, timed or not', () => {
    installWeakDeviceSkipsForTests(['heavy']);

    expect(shouldSkipPresetForDeviceTier('light', 'low')).toBe(false);
  });

  test('reads the committed list', () => {
    expect(committedSkips.length).toBeGreaterThan(0);
    for (const id of committedSkips) {
      expect(shouldSkipPresetForDeviceTier(id, 'low')).toBe(true);
    }
  });
});
