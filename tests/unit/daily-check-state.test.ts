import { describe, expect, test } from 'bun:test';
import {
  DAILY_BUDGET_MS,
  type DailyState,
  dismissIssue,
  emptyState,
  looksLikeMachineTrouble,
  type PresetResult,
  planBatch,
  recordCanary,
  recordPreset,
  recordQueued,
  recordSmoothness,
  remainingMs,
  startDay,
} from '../../scripts/daily-check-state.ts';

const result = (
  id: string,
  outcome: PresetResult['outcome'],
  more: Partial<PresetResult> = {},
): PresetResult => ({
  id,
  outcome,
  flash: 'none',
  catalogFlash: 'unknown',
  ms: 1000,
  ...more,
});
const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}`;
const problems = (state: DailyState) => Object.keys(state.problems);

describe('one failure is not a problem', () => {
  test('a blank preset counts only after failing on a second day', () => {
    const state = emptyState();
    recordPreset(state, result('a', 'blank-webgpu'), day(1), 'c1');
    recordPreset(state, result('a', 'blank-webgpu'), day(1), 'c1');
    expect(problems(state)).toEqual([]);

    recordPreset(state, result('a', 'blank-webgpu'), day(2), 'c1');
    expect(state.problems['blank-webgpu:a']).toMatchObject({
      since: day(1),
      detail: 'draws on WebGL',
    });
  });

  test('passing in between starts over', () => {
    const state = emptyState();
    recordPreset(state, result('a', 'no-load'), day(1), 'c1');
    recordPreset(state, result('a', 'draws'), day(2), 'c1');
    recordPreset(state, result('a', 'no-load'), day(3), 'c1');
    expect(problems(state)).toEqual([]);
  });

  test('a problem goes away when the preset passes', () => {
    const state = emptyState();
    recordPreset(state, result('a', 'no-load'), day(1), 'c1');
    recordPreset(state, result('a', 'no-load'), day(2), 'c1');
    expect(problems(state)).toEqual(['no-load:a']);
    recordPreset(state, result('a', 'draws'), day(3), 'c2');
    expect(problems(state)).toEqual([]);
  });
});

describe('what counts as broken', () => {
  const twice = (r: PresetResult, state = emptyState()) => {
    recordPreset(state, r, day(1), 'c1');
    recordPreset(state, r, day(2), 'c1');
    return problems(state);
  };

  test('blank on both renderers counts only if it has drawn here', () => {
    expect(twice(result('a', 'blank-both'))).toEqual([]);
    const state = emptyState();
    recordPreset(state, result('a', 'draws'), day(1), 'c1');
    expect(twice(result('a', 'blank-both'), state)).toEqual(['went-blank:a']);
  });

  test('flashing counts only against a calm rating', () => {
    const flashes = (catalogFlash: PresetResult['catalogFlash']) =>
      twice(result('a', 'draws', { flash: 'high', catalogFlash }));
    expect(flashes('none')).toEqual(['flash:a']);
    expect(flashes('low')).toEqual(['flash:a']);
    expect(flashes('medium')).toEqual([]);
    expect(flashes('high')).toEqual([]);
    expect(flashes('unknown')).toEqual([]);
  });

  test('a preset Stims itself moves to WebGL is fine', () => {
    expect(twice(result('a', 'webgl-only'))).toEqual([]);
  });

  test('many failures at once are the machine, a few are not', () => {
    const run = (failed: number, passed: number) =>
      looksLikeMachineTrouble([
        ...Array.from({ length: failed }, (_, i) => result(`f${i}`, 'no-load')),
        ...Array.from({ length: passed }, (_, i) => result(`p${i}`, 'draws')),
      ]);
    expect(run(5, 5)).toBe(true);
    expect(run(5, 45)).toBe(false);
    expect(run(2, 0)).toBe(false);
  });

  test('a known-good preset failing three days running is reported', () => {
    const state = emptyState();
    recordCanary(state, false, day(1), 'c1');
    recordCanary(state, false, day(1), 'c1');
    recordCanary(state, false, day(2), 'c1');
    expect(problems(state)).toEqual([]);
    recordCanary(state, false, day(3), 'c1');
    expect(problems(state)).toEqual(['cannot-draw:webgpu']);
    recordCanary(state, true, day(4), 'c1');
    expect(problems(state)).toEqual([]);
  });
});

describe('the batch', () => {
  const catalog = ['a', 'b', 'c', 'd'];

  test('picks up where it stopped and starts over at the end', () => {
    const state = emptyState();
    for (const id of ['a', 'b']) {
      recordPreset(state, result(id, 'draws'), day(1), 'c1');
    }
    expect(planBatch(state, catalog, day(2), 'c1')).toEqual(['c', 'd']);
    for (const id of ['c', 'd']) {
      recordPreset(state, result(id, 'draws'), day(2), 'c1');
    }
    expect(planBatch(state, catalog, day(3), 'c1')).toEqual(catalog);
    expect(state.cycle).toBe(2);
  });

  test("yesterday's suspects come first, today's wait", () => {
    const state = emptyState();
    recordPreset(state, result('b', 'no-load'), day(1), 'c1');
    recordPreset(state, result('a', 'no-load'), day(2), 'c1');
    expect(planBatch(state, catalog, day(2), 'c1')).toEqual(['b', 'c', 'd']);
  });

  test('a new version retests known problems, once', () => {
    const state = emptyState();
    state.retestedOn = 'c1';
    recordPreset(state, result('b', 'no-load'), day(1), 'c1');
    recordPreset(state, result('b', 'no-load'), day(2), 'c1');
    expect(planBatch(state, catalog, day(3), 'c1')[0]).toBe('a');
    expect(planBatch(state, catalog, day(3), 'c2')[0]).toBe('b');
  });

  test('queued presets go after retests, once per version', () => {
    const state = emptyState();
    recordPreset(state, result('b', 'no-load'), day(1), 'c1');
    const plan = (commit: string) =>
      planBatch(state, catalog, day(2), commit, ['d', 'gone', 'b']);
    expect(plan('c1')).toEqual(['b', 'd', 'a', 'c']);

    recordPreset(state, result('d', 'draws'), day(2), 'c1');
    recordQueued(state, 'd', 'c1');
    expect(plan('c1')).toEqual(['b', 'a', 'c']);
    expect(plan('c2')).toEqual(['b', 'd', 'a', 'c']);
  });

  test('presets that left the catalog are not tested', () => {
    const state = emptyState();
    recordPreset(state, result('gone', 'no-load'), day(1), 'c1');
    expect(planBatch(state, catalog, day(2), 'c1')).toEqual(catalog);
  });

  test('the budget is per day', () => {
    const state = emptyState();
    startDay(state, day(1));
    state.day.spentMs = 200_000;
    startDay(state, day(1));
    expect(remainingMs(state)).toBe(DAILY_BUDGET_MS - 200_000);
    startDay(state, day(2));
    expect(remainingMs(state)).toBe(DAILY_BUDGET_MS);
  });
});

describe('smoothness', () => {
  const feed = (
    state: DailyState,
    from: number,
    rows: Array<{ freeze?: number; work?: number; gpu?: string }>,
  ) => {
    rows.forEach(({ freeze = 40, work = 4, gpu = 'M1' }, i) => {
      recordSmoothness(state, {
        day: day(from + i),
        commit: `c${from + i}`,
        gpu,
        browser: '1',
        switches: [freeze - 5, freeze, freeze + 300],
        work: { heavy: work },
      });
    });
  };
  const normal = Array.from({ length: 5 }, () => ({}));

  test('slower for three days in a row is a problem, two is not', () => {
    const state = emptyState();
    feed(state, 1, [...normal, { work: 7 }, { work: 7 }]);
    expect(problems(state)).toEqual([]);
    feed(state, 8, [{ work: 7.2 }]);
    expect(state.problems['slow:heavy']).toMatchObject({
      since: day(6),
      commit: 'c6',
      detail: '7.0 ms of script per frame, normally 4.0 ms',
    });
    feed(state, 9, [{}]);
    expect(problems(state)).toEqual([]);
  });

  test('one good day between bad ones is not a slowdown', () => {
    const state = emptyState();
    feed(state, 1, [...normal, { work: 9 }, { work: 9 }, {}, { work: 9 }]);
    expect(problems(state)).toEqual([]);
  });

  test('a small change of a small number is not a slowdown', () => {
    const state = emptyState();
    const small = { work: 1 };
    const slightlyMore = { work: 1.8 };
    feed(state, 1, [
      ...Array.from({ length: 5 }, () => small),
      ...Array.from({ length: 3 }, () => slightlyMore),
    ]);
    expect(problems(state)).toEqual([]);
  });

  test('a freeze anyone would see is reported even if it was always there', () => {
    const state = emptyState();
    feed(state, 1, [{ freeze: 300 }, { freeze: 280 }]);
    expect(problems(state)).toEqual([]);
    feed(state, 3, [{ freeze: 310 }]);
    expect(problems(state)).toEqual(['freeze:switching']);
  });

  test('another graphics card has its own normal', () => {
    const state = emptyState();
    const slowCard = { work: 9, gpu: 'M0' };
    feed(state, 1, [...normal, slowCard, slowCard, slowCard]);
    expect(problems(state)).toEqual([]);
  });

  test('closing the issue makes the slower speed the new normal', () => {
    const state = emptyState();
    const slow = { work: 7 };
    feed(state, 1, [...normal, slow, slow, slow]);
    state.issue = { number: 1, keys: ['slow:heavy'], bodyHash: '' };
    dismissIssue(state, day(8));
    feed(state, 9, [slow, slow, slow]);
    expect(problems(state)).toEqual([]);
  });

  test('a freeze that was dismissed is not reported again until it is fixed', () => {
    const state = emptyState();
    const freeze = { freeze: 300 };
    feed(state, 1, [freeze, freeze, freeze]);
    state.issue = { number: 1, keys: ['freeze:switching'], bodyHash: '' };
    dismissIssue(state, day(3));
    feed(state, 4, [freeze, freeze, freeze]);
    expect(problems(state)).toEqual([]);
    feed(state, 7, [{}, freeze, freeze, freeze]);
    expect(problems(state)).toEqual(['freeze:switching']);
  });
});
