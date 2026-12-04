import { describe, expect, test } from 'bun:test';
import { buildAgentVerbCommands } from '../../src/js/frontend/agent-state.ts';
import { COMMAND_GROUPS } from '../../src/js/frontend/app-commands.ts';
import {
  type Command,
  type CommandLogEntry,
  createCommandLog,
  createCommandRegistry,
  createCommandSystem,
  REMOTE_COMMAND_IDS,
  replayCommandLog,
} from '../../src/js/frontend/command-registry.ts';
import { buildPaletteActions } from '../../src/js/frontend/palette-actions.ts';
import { paletteActionContext } from '../frontend-harness.tsx';

/**
 * One registry and dispatcher behind every control surface. These tests run
 * real commands through it and read what the log kept, the record a replay
 * (research issue H3) is built from.
 */

function counter(id: string, extra: Partial<Command> = {}) {
  const calls: unknown[] = [];
  const command: Command = {
    id,
    label: id,
    run: (params) => {
      calls.push(params);
    },
    ...extra,
  };
  return { command, calls };
}

/** A clock the test moves by hand. */
function manualClock(start = 1_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('registry', () => {
  test('finds a command by id, in any group or only in the one named', () => {
    const registry = createCommandRegistry();
    const next = counter('next-preset').command;
    const verb = counter('select-preset').command;
    registry.setGroup('palette', [next]);
    registry.setGroup('agent-verbs', [verb]);

    expect(registry.get('select-preset')).toBe(verb);
    expect(registry.get('select-preset', 'palette')).toBeUndefined();
    expect(registry.get('next-preset', 'palette')).toBe(next);
    expect(registry.list().map((c) => c.id)).toEqual([
      'next-preset',
      'select-preset',
    ]);
  });

  test('a getter group is read at lookup, so a rebuilt list is never stale', () => {
    const registry = createCommandRegistry();
    let rows: Command[] = [counter('a').command];
    registry.setGroup('palette', () => rows);
    rows = [counter('b').command];
    expect(registry.get('a')).toBeUndefined();
    expect(registry.get('b')?.id).toBe('b');
  });

  test('refuses an id that another group already has', () => {
    const registry = createCommandRegistry();
    registry.setGroup('palette', [counter('next-preset').command]);
    expect(() =>
      registry.setGroup('agent-verbs', [counter('next-preset').command]),
    ).toThrow('registered twice');
  });

  test('an empty list removes the group', () => {
    const registry = createCommandRegistry();
    registry.setGroup('agent-verbs', [counter('crossfade').command]);
    registry.setGroup('agent-verbs', []);
    expect(registry.groups()).toEqual([]);
    expect(registry.get('crossfade')).toBeUndefined();
  });
});

describe('dispatcher', () => {
  test('runs the command and logs who asked, with what', () => {
    const commands = createCommandSystem();
    const { command, calls } = counter('set-field');
    commands.registry.setGroup('agent-verbs', [command]);

    const outcome = commands.dispatch(
      'set-field',
      { key: 'zoom', value: 1.2 },
      { source: 'agent' },
    );

    expect(outcome).toEqual({ ok: true });
    expect(calls).toEqual([{ key: 'zoom', value: 1.2 }]);
    expect(commands.log.entries()).toMatchObject([
      {
        seq: 1,
        id: 'set-field',
        source: 'agent',
        params: { key: 'zoom', value: 1.2 },
        ok: true,
        recordable: true,
      },
    ]);
  });

  test('an unknown id runs nothing and is logged as a failure', () => {
    const commands = createCommandSystem();
    const outcome = commands.dispatch('nxt-preset', undefined, {
      source: 'keyboard',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'unknown' });
    expect(commands.log.entries()[0]).toMatchObject({
      id: 'nxt-preset',
      source: 'keyboard',
      ok: false,
    });
  });

  test('a command that refuses its params reports why and changes nothing', () => {
    const commands = createCommandSystem();
    commands.registry.setGroup('agent-verbs', [
      {
        id: 'crossfade',
        label: 'Crossfade',
        run: () => ({ error: 'needs position', suggestions: ['0.5'] }),
      },
    ]);
    const outcome = commands.dispatch('crossfade', {}, { source: 'agent' });
    expect(outcome).toEqual({
      ok: false,
      code: 'rejected',
      error: 'needs position',
      suggestions: ['0.5'],
    });
    expect(commands.log.entries()[0]).toMatchObject({
      ok: false,
      error: 'needs position',
    });
  });

  test('an embedding page may run only the reviewed remote commands', () => {
    const commands = createCommandSystem();
    const share = counter('copy-share-link');
    const next = counter('next-preset');
    commands.registry.setGroup('palette', [share.command, next.command]);

    expect(
      commands.dispatch('copy-share-link', undefined, { source: 'embed' }),
    ).toMatchObject({ ok: false, code: 'remote-refused' });
    expect(share.calls).toHaveLength(0);

    expect(
      commands.dispatch('next-preset', undefined, { source: 'embed' }),
    ).toEqual({ ok: true });
    expect(next.calls).toHaveLength(1);

    // The same command from the viewer's own page is not restricted.
    expect(
      commands.dispatch('copy-share-link', undefined, { source: 'bridge' }),
    ).toEqual({ ok: true });
  });

  test('a scoped lookup ignores commands outside the group', () => {
    const commands = createCommandSystem();
    const verb = counter('select-preset');
    commands.registry.setGroup('agent-verbs', [verb.command]);
    const outcome = commands.dispatch('select-preset', undefined, {
      source: 'midi',
      group: 'palette',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'unknown' });
    expect(verb.calls).toHaveLength(0);
  });

  test('a command that throws is logged, then the error still surfaces', () => {
    const commands = createCommandSystem();
    commands.registry.setGroup('palette', [
      {
        id: 'boom',
        label: 'Boom',
        run: () => {
          throw new Error('stage not mounted');
        },
      },
    ]);
    expect(() =>
      commands.dispatch('boom', undefined, { source: 'palette' }),
    ).toThrow('stage not mounted');
    expect(commands.log.entries()[0]).toMatchObject({
      id: 'boom',
      ok: false,
      error: 'stage not mounted',
    });
  });
});

describe('async commands', () => {
  const slowEdit = (result: Awaited<ReturnType<Command['run']>>) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const command: Command = {
      id: 'edit-source',
      label: 'Edit',
      async: true,
      run: async () => {
        await gate;
        return result;
      },
    };
    return { command, release };
  };

  test('run only through dispatchAsync, which hands back their result', async () => {
    const commands = createCommandSystem();
    const { command, release } = slowEdit({ value: { dirty: true } });
    commands.registry.setGroup('agent-verbs', [command]);

    expect(
      commands.dispatch('edit-source', {}, { source: 'agent' }),
    ).toMatchObject({ ok: false, code: 'rejected' });

    const pending = commands.dispatchAsync(
      'edit-source',
      { append: 'zoom=1' },
      { source: 'agent' },
    );
    // Logged when it finishes, not when it starts.
    expect(commands.log.entries().map((e) => e.ok)).toEqual([false]);
    release();
    expect(await pending).toEqual({ ok: true, value: { dirty: true } });
    expect(commands.log.entries()[1]).toMatchObject({
      id: 'edit-source',
      ok: true,
      params: { append: 'zoom=1' },
    });
  });

  test('a refusal is reported and logged', async () => {
    const commands = createCommandSystem();
    const { command, release } = slowEdit({ error: 'superseded' });
    commands.registry.setGroup('agent-verbs', [command]);
    release();
    expect(
      await commands.dispatchAsync('edit-source', {}, { source: 'agent' }),
    ).toMatchObject({ ok: false, code: 'rejected', error: 'superseded' });
    expect(commands.log.entries()[0]).toMatchObject({ ok: false });
  });

  test('dispatchAsync runs ordinary commands too, and keeps the embed rule', async () => {
    const commands = createCommandSystem();
    const next = counter('next-preset');
    const share = counter('copy-share-link');
    commands.registry.setGroup('palette', [next.command, share.command]);
    expect(
      await commands.dispatchAsync('next-preset', undefined, {
        source: 'embed',
      }),
    ).toEqual({ ok: true });
    expect(
      await commands.dispatchAsync('copy-share-link', undefined, {
        source: 'embed',
      }),
    ).toMatchObject({ ok: false, code: 'remote-refused' });
    expect(share.calls).toHaveLength(0);
  });

  test('a replay runs a logged async command again', async () => {
    const commands = createCommandSystem();
    const edits: unknown[] = [];
    commands.registry.setGroup('agent-verbs', [
      {
        id: 'edit-source',
        label: 'Edit',
        async: true,
        run: async (params) => {
          edits.push(params);
        },
      },
    ]);
    await commands.dispatchAsync(
      'edit-source',
      { append: 'a' },
      {
        source: 'agent',
      },
    );
    const { done } = replayCommandLog(
      commands.log.entries(),
      commands.dispatchAsync,
      { schedule: (run) => (setTimeout(run, 0), () => {}) },
    );
    expect(await done).toMatchObject({ replayed: 1, failed: [] });
    expect(edits).toEqual([{ append: 'a' }, { append: 'a' }]);
  });
});

describe('command log', () => {
  test('stamps each entry against the clock it was given', () => {
    const clock = manualClock();
    const log = createCommandLog({ now: clock.now, wallClock: () => 42 });
    clock.advance(250);
    const first = log.append({
      id: 'a',
      source: 'palette',
      ok: true,
      recordable: true,
    });
    clock.advance(1_000);
    const second = log.append({
      id: 'b',
      source: 'palette',
      ok: true,
      recordable: true,
    });
    expect([first.atMs, second.atMs]).toEqual([250, 1_250]);
    expect(first.wallTime).toBe(42);
  });

  test('keeps a copy of the params, not the caller’s object', () => {
    const commands = createCommandSystem();
    commands.registry.setGroup('agent-verbs', [counter('set-field').command]);
    const params = { key: 'zoom', value: 1 };
    commands.dispatch('set-field', params, { source: 'agent' });
    params.value = 99;
    expect(commands.log.entries()[0].params).toEqual({ key: 'zoom', value: 1 });
  });

  test('past capacity the oldest entries go, but seq keeps counting', () => {
    const log = createCommandLog({ capacity: 2 });
    for (const id of ['a', 'b', 'c']) {
      log.append({ id, source: 'palette', ok: true, recordable: true });
    }
    expect(log.entries().map((e) => [e.seq, e.id])).toEqual([
      [2, 'b'],
      [3, 'c'],
    ]);
    expect(log.lastSeq()).toBe(3);
    expect(log.entries(2).map((e) => e.id)).toEqual(['c']);
  });

  test('entries cannot be edited after the fact', () => {
    const log = createCommandLog();
    const entry = log.append({
      id: 'a',
      source: 'palette',
      ok: true,
      recordable: true,
    });
    expect(() => {
      (entry as { id: string }).id = 'b';
    }).toThrow();
    expect(log.entries()[0].id).toBe('a');
  });

  test('tells subscribers about each entry as it lands', () => {
    const commands = createCommandSystem();
    commands.registry.setGroup('palette', [counter('next-preset').command]);
    const seen: string[] = [];
    const stop = commands.log.subscribe((entry) =>
      seen.push(`${entry.source}:${entry.id}`),
    );
    commands.dispatch('next-preset', undefined, { source: 'voice' });
    stop();
    commands.dispatch('next-preset', undefined, { source: 'voice' });
    expect(seen).toEqual(['voice:next-preset']);
  });
});

describe('replay', () => {
  /** A scheduler that records delays and runs callbacks when told. */
  function steppedScheduler() {
    const pending: Array<{ run: () => void; delayMs: number }> = [];
    return {
      delays: [] as number[],
      schedule(run: () => void, delayMs: number) {
        this.delays.push(delayMs);
        const job = { run, delayMs };
        pending.push(job);
        return () => {
          const index = pending.indexOf(job);
          if (index >= 0) pending.splice(index, 1);
        };
      },
      /** Runs each due callback, letting its awaited dispatch finish. */
      async runAll() {
        while (pending.length > 0) {
          pending.shift()?.run();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      },
    };
  }

  function recordSession() {
    const clock = manualClock();
    const source = createCommandSystem({ now: clock.now });
    source.registry.setGroup('palette', [
      counter('next-preset').command,
      counter('toggle-blackout').command,
      counter('open-settings', { recordable: false }).command,
    ]);
    source.registry.setGroup('agent-verbs', [counter('set-field').command]);
    source.dispatch('next-preset', undefined, { source: 'keyboard' });
    clock.advance(500);
    source.dispatch('nope', undefined, { source: 'keyboard' });
    source.dispatch('open-settings', undefined, { source: 'palette' });
    source.dispatch('set-field', { key: 'warp', value: 2 }, { source: 'midi' });
    clock.advance(1_500);
    source.dispatch('toggle-blackout', undefined, { source: 'palette' });
    return source.log.entries();
  }

  test('runs what ran, in order, at the original spacing', async () => {
    const entries = recordSession();
    const target = createCommandSystem();
    const next = counter('next-preset');
    const blackout = counter('toggle-blackout');
    const setField = counter('set-field');
    target.registry.setGroup('palette', [next.command, blackout.command]);
    target.registry.setGroup('agent-verbs', [setField.command]);
    const scheduler = steppedScheduler();

    const { done } = replayCommandLog(entries, target.dispatch, {
      speed: 2,
      schedule: scheduler.schedule.bind(scheduler),
    });
    await scheduler.runAll();
    const report = await done;

    expect(report).toEqual({ replayed: 3, failed: [], cancelled: false });
    // The unknown id and the unrecordable command were skipped.
    expect(target.log.entries().map((e) => [e.id, e.source])).toEqual([
      ['next-preset', 'replay'],
      ['set-field', 'replay'],
      ['toggle-blackout', 'replay'],
    ]);
    expect(setField.calls).toEqual([{ key: 'warp', value: 2 }]);
    // 500 ms and 1,500 ms gaps, halved by speed 2.
    expect(scheduler.delays).toEqual([0, 250, 750]);
  });

  test('reports commands the current version no longer has', async () => {
    const entries = recordSession();
    const target = createCommandSystem();
    target.registry.setGroup('palette', [counter('next-preset').command]);
    const scheduler = steppedScheduler();
    const { done } = replayCommandLog(entries, target.dispatch, {
      schedule: scheduler.schedule.bind(scheduler),
    });
    await scheduler.runAll();
    const report = await done;
    expect(report.failed.map((e: CommandLogEntry) => e.id)).toEqual([
      'set-field',
      'toggle-blackout',
    ]);
  });

  test('a command that throws now is reported, and replay carries on', async () => {
    const entries = recordSession();
    const target = createCommandSystem();
    const blackout = counter('toggle-blackout');
    target.registry.setGroup('palette', [
      {
        id: 'next-preset',
        label: 'Next',
        run: () => {
          throw new Error('engine not ready');
        },
      },
      blackout.command,
    ]);
    target.registry.setGroup('agent-verbs', [counter('set-field').command]);
    const scheduler = steppedScheduler();
    const { done } = replayCommandLog(entries, target.dispatch, {
      schedule: scheduler.schedule.bind(scheduler),
    });
    await scheduler.runAll();
    const report = await done;
    expect(report.failed.map((e: CommandLogEntry) => e.id)).toEqual([
      'next-preset',
    ]);
    expect(report.replayed).toBe(3);
    expect(blackout.calls).toHaveLength(1);
  });

  test('cancel stops before the next command', async () => {
    const entries = recordSession();
    const target = createCommandSystem();
    const next = counter('next-preset');
    target.registry.setGroup('palette', [next.command]);
    const scheduler = steppedScheduler();
    const replay = replayCommandLog(entries, target.dispatch, {
      schedule: scheduler.schedule.bind(scheduler),
    });
    replay.cancel();
    await scheduler.runAll();
    expect(await replay.done).toMatchObject({ replayed: 0, cancelled: true });
    expect(next.calls).toHaveLength(0);
  });
});

describe('the app’s real command lists', () => {
  const verbs = () =>
    buildAgentVerbCommands({
      getSnapshot: () => ({ catalogSize: 1, engineReady: true }) as never,
      resolvePresetId: (id) => id,
      getPresetIds: () => [],
      selectPreset: () => {},
      setField: () => {},
      setCrossfade: () => {},
      pinParameter: () => true,
      unpinParameter: () => true,
    });

  test('palette rows and agent verbs register side by side with no clash', () => {
    const commands = createCommandSystem();
    commands.registry.setGroup(
      COMMAND_GROUPS.palette,
      buildPaletteActions(paletteActionContext()),
    );
    expect(() =>
      commands.registry.setGroup(COMMAND_GROUPS.agentVerbs, verbs()),
    ).not.toThrow();
  });

  test('every command an embed may run exists', () => {
    // Live mode adds the blackout row, so take the rows from both modes.
    const ids = new Set([
      ...buildPaletteActions(paletteActionContext()).map((a) => a.id),
      ...buildPaletteActions(paletteActionContext({ liveMode: true })).map(
        (a) => a.id,
      ),
      ...verbs().map((verb) => verb.id),
    ]);
    expect(REMOTE_COMMAND_IDS.filter((id) => !ids.has(id))).toEqual([]);
  });
});
