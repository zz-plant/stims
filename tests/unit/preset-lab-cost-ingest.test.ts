import { describe, expect, test } from 'bun:test';
import {
  FRAME_COST_LIMITS_MS,
  findCostProblems,
  mergeRun,
  type PresetFrameCosts,
  parsePresetFrameCosts,
  readLowestReadings,
  serializePresetFrameCosts,
  serializeSkips,
  weakDeviceSkips,
} from '../../scripts/preset-lab-cost-ingest.ts';

const RUN = { machine: 'test machine', measuredAt: '2026-12-30' };

function costs(presets: PresetFrameCosts['presets']): PresetFrameCosts {
  return { version: 2, runs: { script: RUN, drawing: RUN }, presets };
}

const { script: SCRIPT_LIMIT, drawing: DRAWING_LIMIT } = FRAME_COST_LIMITS_MS;

describe('reading a results file', () => {
  test('keeps the lowest reading of each preset, of the kind asked for', () => {
    const text = [
      'script\ta\t0.52\t0.04\tmore',
      'script\ta\t0.41\t0.03',
      'script\tb\t1.25',
      'drawing\ta\t9.1',
      'script\tfailed\tE\tno frames',
      '# a note',
      '',
    ].join('\n');

    expect([...readLowestReadings(text, 'script')]).toEqual([
      ['a', 0.41],
      ['b', 1.25],
    ]);
  });
});

describe('merging a run', () => {
  const browsable = new Set(['a', 'b', 'c']);

  test('replaces one kind and leaves the other as it was', () => {
    const merged = mergeRun(
      costs({ a: [0.5, 9], b: [0.6, null] }),
      'drawing',
      { machine: 'another machine', measuredAt: '2027-01-02' },
      new Map([['b', 12.3456]]),
      browsable,
    );

    expect(merged.presets).toEqual({ a: [0.5, 9], b: [0.6, 12.35] });
    expect(merged.runs.script).toEqual(RUN);
    expect(merged.runs.drawing.machine).toBe('another machine');
  });

  test('drops presets that are not in Browse', () => {
    const merged = mergeRun(
      costs({ gone: [0.5, 9] }),
      'script',
      RUN,
      new Map([
        ['a', 0.4],
        ['alsoGone', 0.4],
      ]),
      browsable,
    );

    expect(merged.presets).toEqual({ a: [0.4, null] });
  });
});

describe('the skip list', () => {
  test('holds presets over either limit, and no untimed or at-limit ones', () => {
    expect(
      weakDeviceSkips(
        costs({
          slowToDraw: [0.3, DRAWING_LIMIT + 0.01],
          atBoth: [SCRIPT_LIMIT, DRAWING_LIMIT],
          heavyScript: [SCRIPT_LIMIT + 0.01, null],
          untimedDrawing: [0.3, null],
        }),
      ),
    ).toEqual(['heavyScript', 'slowToDraw']);
  });
});

describe('the check', () => {
  const table = costs({ a: [0.5, 9], heavy: [0.5, DRAWING_LIMIT + 1] });
  const text = serializePresetFrameCosts(table);
  const browsable = new Set(['a', 'heavy']);

  test('passes on what the ingest writes', () => {
    expect(parsePresetFrameCosts(JSON.parse(text))).toEqual(table);
    expect(
      findCostProblems(text, serializeSkips(['heavy']), browsable),
    ).toEqual([]);
  });

  test('catches a skip list edited by hand', () => {
    expect(
      findCostProblems(text, serializeSkips(['a', 'heavy']), browsable),
    ).toEqual(['weak-device-skips.json does not match the frame costs.']);
  });

  test('catches a preset that left the catalog', () => {
    expect(
      findCostProblems(text, serializeSkips(['heavy']), new Set(['heavy'])),
    ).toEqual([expect.stringContaining('"a"')]);
  });

  test('rejects a time that no run could have measured', () => {
    for (const bad of [0, -1, '3']) {
      expect(() =>
        parsePresetFrameCosts(costs({ a: [bad as number, null] })),
      ).toThrow('"a"');
    }
  });

  test('rejects a run without a date', () => {
    expect(() =>
      parsePresetFrameCosts({
        ...table,
        runs: { script: RUN, drawing: { ...RUN, measuredAt: '' } },
      }),
    ).toThrow('drawing');
  });
});
