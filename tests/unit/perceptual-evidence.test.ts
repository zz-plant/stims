/**
 * Perceptual evidence records (#1791): a versioned record of what a capture
 * measured and couldn't, flash kept as flash-guard's audit, nothing about
 * the viewer, and a catalog copy whose unknowns are never read as 0.
 */
import { describe, expect, test } from 'bun:test';
import {
  type CharacterizeOptions,
  characterizeCapture,
  describePerceptualEvidence,
  filterByPerceptualRanges,
  matchDimension,
  matchRanges,
  PERCEPTUAL_EVIDENCE_VERSION,
  type PerceptualSummary,
  parsePerceptualEvidence,
  repeatSpread,
  sortByDimension,
  toPerceptualSummary,
} from '../../src/js/core/perceptual-evidence.ts';
import type { PerceptualCapture } from '../../src/js/core/perceptual-metrics.ts';

const SIZE = 96;

function capture(
  frames: number,
  fps: number,
  value: (x: number, y: number, t: number) => number,
): PerceptualCapture {
  const deltaMs = 1000 / fps;
  const out: Uint8ClampedArray[] = [];
  for (let f = 0; f < frames; f += 1) {
    const t = (f * deltaMs) / 1000;
    const frame = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let i = 0; i < SIZE * SIZE; i += 1) {
      const v = Math.round(
        Math.min(1, Math.max(0, value(i % SIZE, Math.floor(i / SIZE), t))) *
          255,
      );
      frame.set([v, v, v, 255], i * 4);
    }
    out.push(frame);
  }
  return { width: SIZE, height: SIZE, deltaMs, frames: out };
}

const drifting = (seed = 0) =>
  capture(
    60,
    30,
    (x, y, t) =>
      0.5 +
      0.2 * Math.sin((2 * Math.PI * (x - 10 * t)) / 31) +
      0.2 * Math.sin((2 * Math.PI * y) / 23 + seed),
  );
const flicker = capture(90, 30, (_x, _y, t) =>
  Math.floor(t * 20) % 2 ? 1 : 0,
);
const flat = capture(30, 30, () => 0.4);

function options(
  overrides: Partial<CharacterizeOptions> = {},
): CharacterizeOptions {
  return {
    capture: drifting(),
    subject: {
      presetId: 'stims-living-geometry',
      sourceRevision: 'fnv1a64-0123456789abcdef',
    },
    scenario: { driver: 'autonomous', seed: 7, audio: 'none' },
    renderer: 'fixture',
    warmupSeconds: 0,
    governor: 'off',
    measuredAt: '2026-12-03T12:00:00.000Z',
    ...overrides,
  };
}

const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value));

describe('evidence records', () => {
  test('a record names its conditions and versions, and round-trips through JSON', () => {
    const record = characterizeCapture(options());
    expect(record.evidenceVersion).toBe(PERCEPTUAL_EVIDENCE_VERSION);
    expect(record.capture).toMatchObject({
      renderer: 'fixture',
      viewport: { width: SIZE, height: SIZE },
      frameCount: 60,
    });
    expect(record.capture.fps).toBeCloseTo(30, 6);
    expect(record.capture.durationSeconds).toBeCloseTo(2, 6);
    const parsed = parsePerceptualEvidence(roundTrip(record));
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    expect(parsed.record).toEqual(record);
  });

  test('an empty capture makes no record, so it cannot claim a clean flash audit', () => {
    expect(() =>
      characterizeCapture(options({ capture: { ...flat, frames: [] } })),
    ).toThrow('at least one frame');
  });

  test('measured dimensions carry a split-half uncertainty', () => {
    const record = characterizeCapture(options());
    const motion = record.metrics.flowMagnitude;
    expect(motion.status).toBe('measured');
    expect(motion.status === 'measured' && motion.uncertainty).toBeNumber();
  });

  test('what a capture cannot show is unknown with a reason, and listed as a limitation', () => {
    const record = characterizeCapture(options({ capture: flat }));
    expect(record.metrics.symmetry).toMatchObject({ status: 'unknown' });
    expect(record.metrics.audioDependence).toMatchObject({ status: 'unknown' });
    expect(record.limitations.join(' ')).toContain('paired silent capture');
    const report = describePerceptualEvidence(record);
    expect(report).toContainEqual(
      expect.stringMatching(/^symmetry: unknown\. /),
    );
    expect(report).toContainEqual(
      expect.stringMatching(/^Measured \d+ of 16 /),
    );
    expect(report).toContainEqual(
      expect.stringContaining('no claim about comfort'),
    );
  });

  test('a paired silent capture measures audio dependence', () => {
    const record = characterizeCapture(
      options({
        silentCapture: drifting(),
        scenario: { driver: 'audio', seed: 7, audio: 'synthetic' },
      }),
    );
    expect(record.metrics.audioDependence).toMatchObject({
      status: 'measured',
      value: 0,
    });
  });

  test('flash comes from flash-guard, with the range it was tested over', () => {
    const record = characterizeCapture(options({ capture: flicker }));
    expect(record.flash.riskLevel).toBe('high');
    expect(record.flash.peakFlashesPerSecond).toBeGreaterThan(3);
    expect(record.flash.testedRange).toMatchObject({
      viewport: { width: SIZE, height: SIZE },
      audio: 'none',
    });
    expect(record.flash.testedRange.durationSeconds).toBeCloseTo(3, 6);
    expect(
      describePerceptualEvidence(record).find((line) =>
        line.startsWith('Flash'),
      ),
    ).toContain('audit, governor off');
  });

  test('a capture with the governor running is mitigation, never an audit', () => {
    const record = characterizeCapture(
      options({ capture: flicker, governor: 'on' }),
    );
    expect(record.limitations.join(' ')).toContain('not an audit');
    expect(toPerceptualSummary(record).flashAudit).toBeUndefined();
    expect(
      toPerceptualSummary(characterizeCapture(options({ capture: flicker })))
        .flashAudit,
    ).toMatchObject({ riskLevel: 'high' });
  });

  test('the same frames always produce the same record', () => {
    expect(characterizeCapture(options())).toEqual(
      characterizeCapture(options()),
    );
  });

  test('repeat runs report their spread, and none for a dimension unknown in any run', () => {
    const a = characterizeCapture(options());
    const b = characterizeCapture(options({ capture: drifting(0.3) }));
    const spread = repeatSpread([a, b]);
    expect(spread.meanLuminance).toBeLessThan(0.01);
    expect(spread.audioDependence).toBeUndefined();
    expect(repeatSpread([a])).toEqual({});
  });
});

describe('nothing about the viewer travels in a record', () => {
  test('unknown fields are refused, not dropped', () => {
    const record = roundTrip(characterizeCapture(options()));
    for (const tamper of [
      (r: Record<string, unknown>) => {
        r.stageBrightness = 0.4;
      },
      (r: Record<string, unknown>) => {
        (r.scenario as Record<string, unknown>).reduceFlashing = true;
      },
      (r: Record<string, unknown>) => {
        (r.subject as Record<string, unknown>).viewer = 'someone';
      },
      (r: Record<string, unknown>) => {
        (r.capture as Record<string, unknown>).watchedSeconds = 600;
      },
    ]) {
      const copy = roundTrip(record);
      tamper(copy);
      const parsed = parsePerceptualEvidence(copy);
      expect(parsed.ok).toBe(false);
      expect(!parsed.ok && parsed.errors.join(' ')).toContain('unknown field');
    }
  });

  test('a record holds no comfort settings, saved names or history', () => {
    const text = JSON.stringify(
      characterizeCapture(
        options({
          subject: {
            presetId: 'stims-living-geometry',
            sourceRevision: 'fnv1a64-0123456789abcdef',
            configuration: { id: 'slow-coral', token: 'x1~abc' },
          },
        }),
      ),
    );
    for (const word of [
      'stageBrightness',
      'motionScale',
      'reduceFlashing',
      'savedAt',
      'history',
    ]) {
      expect(text).not.toContain(word);
    }
  });

  test('a missing dimension, other version or bad revision is refused with a reason', () => {
    const record = roundTrip(characterizeCapture(options()));
    const missing = roundTrip(record);
    delete missing.metrics.symmetry;
    expect(parsePerceptualEvidence(missing)).toMatchObject({ ok: false });
    expect(parsePerceptualEvidence({ ...record, evidenceVersion: 2 })).toEqual({
      ok: false,
      errors: [expect.stringContaining('Evidence version 2')],
    });
    const badRevision = roundTrip(record);
    badRevision.subject.sourceRevision = 'latest';
    expect(parsePerceptualEvidence(badRevision)).toMatchObject({ ok: false });
  });
});

describe('the catalog copy: unknown is never 0', () => {
  const summary = (
    dimensions: PerceptualSummary['dimensions'],
  ): PerceptualSummary => ({
    evidenceVersion: 1,
    algorithmVersion: 'perceptual-metrics/1',
    measuredAt: '2026-12-03T12:00:00.000Z',
    sourceRevision: 'fnv1a64-0123456789abcdef',
    dimensions,
  });

  test('the summary keeps only measured dimensions', () => {
    const copy = toPerceptualSummary(
      characterizeCapture(options({ capture: flat })),
    );
    expect(copy.dimensions.meanLuminance).toBeDefined();
    expect(copy.dimensions.edgeDensity?.value).toBe(0);
    expect('symmetry' in copy.dimensions).toBe(false);
  });

  test('a missing dimension is unknown against any range, including "at most"', () => {
    const blank = summary({});
    expect(
      matchDimension(blank, { dimension: 'flowMagnitude', max: 0.1 }),
    ).toBe('unknown');
    expect(
      matchDimension(undefined, { dimension: 'flowMagnitude', max: 0.1 }),
    ).toBe('unknown');
    expect(
      matchDimension(summary({ flowMagnitude: { value: 0, uncertainty: 0 } }), {
        dimension: 'flowMagnitude',
        max: 0.1,
      }),
    ).toBe('inside');
  });

  test('a lower bound is placed only where it can be', () => {
    const lasting = summary({
      persistence: { value: 4, uncertainty: null, bound: 'atLeast' },
    });
    expect(matchDimension(lasting, { dimension: 'persistence', min: 2 })).toBe(
      'inside',
    );
    expect(matchDimension(lasting, { dimension: 'persistence', min: 6 })).toBe(
      'unknown',
    );
    expect(matchDimension(lasting, { dimension: 'persistence', max: 3 })).toBe(
      'outside',
    );
    expect(matchDimension(lasting, { dimension: 'persistence', max: 10 })).toBe(
      'unknown',
    );
  });

  test('ranges combine, each dimension on its own axis', () => {
    const entry = summary({
      flowMagnitude: { value: 0.05, uncertainty: 0.01 },
      edgeDensity: { value: 0.4, uncertainty: 0.02 },
    });
    expect(
      matchRanges(entry, [
        { dimension: 'flowMagnitude', max: 0.1 },
        { dimension: 'edgeDensity', min: 0.3 },
      ]),
    ).toBe('inside');
    expect(
      matchRanges(entry, [
        { dimension: 'flowMagnitude', max: 0.1 },
        { dimension: 'symmetry', min: 0.5 },
      ]),
    ).toBe('unknown');
    expect(
      matchRanges(entry, [
        { dimension: 'edgeDensity', max: 0.1 },
        { dimension: 'symmetry', min: 0.5 },
      ]),
    ).toBe('outside');
  });

  test('filtering leaves unmeasured entries out unless asked, and never counts them inside', () => {
    const entries = [
      {
        id: 'slow',
        perceptual: summary({ flowMagnitude: { value: 0.02, uncertainty: 0 } }),
      },
      {
        id: 'fast',
        perceptual: summary({ flowMagnitude: { value: 0.4, uncertainty: 0 } }),
      },
      { id: 'unmeasured', perceptual: undefined },
      { id: 'untracked', perceptual: summary({}) },
    ];
    const ranges = [{ dimension: 'flowMagnitude' as const, max: 0.1 }];
    const get = (entry: (typeof entries)[number]) => entry.perceptual;
    expect(
      filterByPerceptualRanges(entries, get, ranges).map((e) => e.id),
    ).toEqual(['slow']);
    expect(
      filterByPerceptualRanges(entries, get, ranges, {
        unknown: 'include',
      }).map((e) => e.id),
    ).toEqual(['slow', 'unmeasured', 'untracked']);
  });

  test('sorting puts unmeasured entries last in either direction', () => {
    const entries = [
      { id: 'a', perceptual: undefined },
      {
        id: 'b',
        perceptual: summary({ symmetry: { value: 0.9, uncertainty: 0 } }),
      },
      { id: 'c', perceptual: summary({}) },
      {
        id: 'd',
        perceptual: summary({ symmetry: { value: 0.1, uncertainty: 0 } }),
      },
    ];
    const get = (entry: (typeof entries)[number]) => entry.perceptual;
    expect(sortByDimension(entries, get, 'symmetry').map((e) => e.id)).toEqual([
      'd',
      'b',
      'a',
      'c',
    ]);
    expect(
      sortByDimension(entries, get, 'symmetry', 'descending').map((e) => e.id),
    ).toEqual(['b', 'd', 'a', 'c']);
  });
});
