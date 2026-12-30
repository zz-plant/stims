import { describe, expect, test } from 'bun:test';
import {
  findCostProblems,
  mergeRun,
  type PresetFrameCosts,
  parsePresetFrameCosts,
  readLowestReadings,
  SCRIPT_LIMIT_MS,
  serializePresetFrameCosts,
  serializeSkips,
  weakDeviceSkips,
} from '../../scripts/preset-lab-cost-ingest.ts';

const RUN = { machine: 'test machine', measuredAt: '2026-12-30' };

function costs(presets: PresetFrameCosts['presets']): PresetFrameCosts {
  return { version: 3, run: RUN, presets };
}

describe('reading a results file', () => {
  test('keeps the lowest script reading of each preset', () => {
    const text = [
      'script\ta\t0.52\t0.04\tmore',
      'script\ta\t0.41\t0.03',
      'script\tb\t1.25',
      'script\tfailed\tE\tno frames',
      '# a note',
      '',
    ].join('\n');

    expect([...readLowestReadings(text)]).toEqual([
      ['a', 0.41],
      ['b', 1.25],
    ]);
  });

  test('leaves out drawing times, which a processor can fake', () => {
    expect(readLowestReadings('drawing\ta\t58.5\n').size).toBe(0);
  });
});

describe('merging a run', () => {
  const browsable = new Set(['a', 'b', 'c']);

  test('replaces what it timed and keeps the rest', () => {
    const run = { machine: 'another machine', measuredAt: '2027-01-02' };
    const merged = mergeRun(
      costs({ a: 0.5, b: 0.6 }),
      run,
      new Map([['b', 1.2345]]),
      browsable,
    );

    expect(merged).toEqual({ version: 3, run, presets: { a: 0.5, b: 1.23 } });
  });

  test('drops presets that are not in Browse', () => {
    const merged = mergeRun(
      costs({ gone: 0.5 }),
      RUN,
      new Map([
        ['a', 0.4],
        ['alsoGone', 0.4],
      ]),
      browsable,
    );

    expect(merged.presets).toEqual({ a: 0.4 });
  });
});

test('the skip list holds presets over the limit, not at it', () => {
  expect(
    weakDeviceSkips(
      costs({
        heavy: SCRIPT_LIMIT_MS + 0.01,
        atLimit: SCRIPT_LIMIT_MS,
        light: 0.3,
      }),
    ),
  ).toEqual(['heavy']);
});

describe('the check', () => {
  const table = costs({ a: 0.5, heavy: SCRIPT_LIMIT_MS + 1 });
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
    for (const bad of [0, -1, '3', null]) {
      expect(() => parsePresetFrameCosts(costs({ a: bad as number }))).toThrow(
        '"a"',
      );
    }
  });

  test('rejects a run without a date', () => {
    expect(() =>
      parsePresetFrameCosts({ ...table, run: { ...RUN, measuredAt: '' } }),
    ).toThrow('date');
  });
});
