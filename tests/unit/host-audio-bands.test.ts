import { describe, expect, test } from 'bun:test';
import {
  feedHostAudioFrame,
  getHostMusicalIntent,
  resampleHostBands,
  setHostAudioSink,
} from '../../src/js/core/host-audio-feed.ts';

describe('resampleHostBands', () => {
  test('keeps a meter that already has the right number of bands', () => {
    expect(resampleHostBands([0, 0.25, 0.5, 1], 4)).toEqual([0, 0.25, 0.5, 1]);
  });

  test('spreads a short meter across every band, low to high', () => {
    expect(resampleHostBands([0, 1], 5)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  test('clamps to 0..1 so a hot meter cannot clip the stage', () => {
    expect(resampleHostBands([-1, 4], 2)).toEqual([0, 1]);
  });

  test('an empty meter is silence', () => {
    expect(resampleHostBands([], 3)).toEqual([0, 0, 0]);
  });
});

describe('feedHostAudioFrame', () => {
  test('is idle until demo audio registers a sink, and after it leaves', () => {
    expect(feedHostAudioFrame([0.5])).toBe('idle');
    const seen: number[][] = [];
    setHostAudioSink((bands) => {
      seen.push([...bands]);
      return 'fed';
    });
    expect(feedHostAudioFrame([0.5, 0.1])).toBe('fed');
    setHostAudioSink(null);
    expect(feedHostAudioFrame([0.5])).toBe('idle');
    expect(seen).toEqual([[0.5, 0.1]]);
  });

  test('stores clamped musical intention lookahead and expires after 600ms', () => {
    setHostAudioSink(() => 'fed');
    expect(
      feedHostAudioFrame(
        [0.4, 0.6],
        { tension: 1.5, breakdown: 0.75, flourish: -0.2, section: 0.5 },
        1000,
      ),
    ).toBe('fed');
    expect(getHostMusicalIntent(1200)).toEqual({
      tension: 1,
      breakdown: 0.75,
      flourish: 0,
      section: 0.5,
    });
    expect(getHostMusicalIntent(1700)).toBeNull();
    setHostAudioSink(null);
  });
});
