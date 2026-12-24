import { describe, expect, test } from 'bun:test';
import {
  type RunGh,
  renderIssue,
  syncIssue,
} from '../../scripts/daily-check-issue.ts';
import {
  emptyState,
  type Problem,
  recordPreset,
} from '../../scripts/daily-check-state.ts';

const problem = (over: Partial<Problem> = {}): Problem => ({
  kind: 'blank-webgpu',
  subject: 'orb-lava-lamp',
  detail: 'draws on WebGL',
  since: '2026-12-01',
  commit: 'abcdef0123456789',
  ...over,
});

/** GitHub with one issue at most, remembering what it was asked. */
function fakeGitHub(startState = 'OPEN') {
  const calls: string[] = [];
  const github = { state: startState, body: '', calls };
  const gh: RunGh = async (args, input) => {
    calls.push(args[1] as string);
    if (args[1] === 'view') return github.state;
    if (args[1] === 'create') {
      github.state = 'OPEN';
      github.body = input ?? '';
      return 'https://github.com/zz-plant/stims/issues/2001';
    }
    if (args[1] === 'edit') github.body = input ?? '';
    if (args[1] === 'close') github.state = 'CLOSED';
    return '';
  };
  return { github, gh };
}

describe('the issue text', () => {
  test('says how many of what, and links each preset', () => {
    const { title, body } = renderIssue(
      [
        problem(),
        problem({ subject: 'another' }),
        problem({
          kind: 'freeze',
          subject: 'switching',
          detail: 'one frame held for 300 ms',
        }),
      ],
      'Apple M1 Max',
    );
    expect(title).toBe('Daily Mac check: 1 freeze, 2 blank');
    expect(body).toContain(
      '- [another](https://toil.fyi/?preset=another): draws on WebGL (since 2026-12-01, Stims abcdef01)',
    );
    expect(body).toContain('Graphics card: Apple M1 Max.');
  });

  test('a graphics card name cannot carry markup or a path', () => {
    const { body } = renderIssue([problem()], '<b>/Users/someone</b> @team');
    expect(body).toContain('Graphics card: bUserssomeoneb team.');
  });

  test('stays under the size GitHub accepts', () => {
    const many = Array.from({ length: 1790 }, (_, i) =>
      problem({ subject: `a-preset-with-a-rather-long-name-${i}` }),
    );
    const { body } = renderIssue(many, 'M1');
    expect(body.length).toBeLessThan(65_536);
    expect(body).toContain('- and 1590 more');
  });
});

describe('keeping one issue', () => {
  const options = { gpu: 'M1', day: '2026-12-03' };

  test('nothing wrong means GitHub is not contacted', async () => {
    const { github, gh } = fakeGitHub();
    await syncIssue(emptyState(), { gh, ...options });
    expect(github.calls).toEqual([]);
  });

  test('opens once, edits on a change, closes when all pass', async () => {
    const { github, gh } = fakeGitHub();
    const state = emptyState();
    state.problems['blank-webgpu:orb-lava-lamp'] = problem();
    await syncIssue(state, { gh, ...options });
    expect(state.issue?.number).toBe(2001);

    await syncIssue(state, { gh, ...options });
    expect(github.calls).toEqual(['create', 'view']);

    state.problems['blank-webgpu:b'] = problem({ subject: 'b' });
    await syncIssue(state, { gh, ...options });
    expect(github.calls.at(-1)).toBe('edit');
    expect(github.body).toContain('?preset=b');

    state.problems = {};
    await syncIssue(state, { gh, ...options });
    expect(github.state).toBe('CLOSED');
    expect(state.issue).toBeNull();
  });

  test('closing it by hand silences what it listed, not what comes later', async () => {
    const { github, gh } = fakeGitHub();
    const state = emptyState();
    state.problems['blank-webgpu:a'] = problem({ subject: 'a' });
    await syncIssue(state, { gh, ...options });
    github.state = 'CLOSED';
    await syncIssue(state, { gh, ...options });
    expect(state.issue).toBeNull();

    const blank = (id: string, day: string) =>
      recordPreset(
        state,
        {
          id,
          outcome: 'blank-webgpu',
          flash: 'unknown',
          catalogFlash: 'unknown',
          ms: 1,
        },
        day,
        'c',
      );
    for (const id of ['a', 'b']) {
      blank(id, '2026-12-04');
      blank(id, '2026-12-05');
    }
    expect(Object.keys(state.problems)).toEqual(['blank-webgpu:b']);
    await syncIssue(state, { gh, ...options });
    expect(github.calls.filter((call) => call === 'create')).toHaveLength(2);
    expect(github.body).not.toContain('?preset=a)');
  });

  test('a failed post leaves the problem to try again', async () => {
    const state = emptyState();
    state.problems['blank-webgpu:a'] = problem({ subject: 'a' });
    const gh: RunGh = async () => {
      throw new Error('offline');
    };
    await expect(syncIssue(state, { gh, ...options })).rejects.toThrow();
    expect(state.issue).toBeNull();
    expect(Object.keys(state.problems)).toHaveLength(1);
  });
});
