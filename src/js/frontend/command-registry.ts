/**
 * One registry and one dispatcher for every way of driving Stims.
 *
 * The palette, the keyboard, voice commands, MIDI pads, the agent API and the
 * embed/live message channel each used to find a command in a list of their
 * own and call it directly. They now name a command by id and hand it to the
 * dispatcher, which looks it up here, applies the rules that hold whichever
 * surface asked (an embedding page may run only the reviewed visual
 * commands), runs it, and appends what happened to the command log.
 *
 * The log is append-only and stamped against a monotonic clock, so it can be
 * replayed: `replayCommandLog` feeds the successful entries back through the
 * dispatcher at their original spacing. That is the input-trace half of
 * research issue H3.
 *
 * Pure module: no React, no DOM. The app's instance lives in app-commands.ts;
 * tests make their own with `createCommandSystem`.
 */
import type { CommandAction } from './command-palette-registry.ts';

/** Which surface asked for a command. Recorded in the log. */
export type CommandSource =
  | 'palette'
  | 'keyboard'
  | 'voice'
  | 'midi'
  | 'agent'
  /** The stage dock's buttons. */
  | 'dock'
  /** An AI agent in the visitor's browser, through WebMCP tools. */
  | 'webmcp'
  /** The local MCP server's live-session tools. */
  | 'mcp'
  /** A same-origin page over postMessage: live channel, OBS, research bridge. */
  | 'bridge'
  /** An external page embedding Stims. Only REMOTE_COMMAND_IDS may run. */
  | 'embed'
  | 'replay';

export type CommandParams = Record<string, unknown>;

/** What a command returns when it refuses its params or the current state. */
export type CommandRejection = { error: string; suggestions?: string[] };

/** What a command returns to hand its caller a result (e.g. editor state). */
type CommandValue = { value: unknown };

type CommandResult =
  | CommandRejection
  | CommandValue
  | null
  | undefined
  // biome-ignore lint/suspicious/noConfusingVoidType: palette rows return void
  | void;

/**
 * A command. Palette rows (CommandAction) are commands as they stand: the
 * extra fields are for parameterized commands such as the agent verbs.
 */
export interface Command extends Omit<CommandAction, 'run'> {
  /** Documented params, name to description. Present on parameterized verbs. */
  params?: Readonly<Record<string, string>>;
  /** False keeps it out of the replayable log (default true). */
  recordable?: boolean;
  /**
   * True when run returns a promise (edit-source waits for the compile).
   * Such a command runs only through `dispatchAsync`.
   */
  async?: boolean;
  /** Runs the command. A returned rejection means nothing changed. */
  run: (params?: CommandParams) => CommandResult | Promise<CommandResult>;
}

/**
 * Commands an external embedding page may run. Public embeds delegate visual
 * controls, not device access, clipboard writes or session sharing, so a new
 * command stays private until it is reviewed and added here.
 */
export const REMOTE_COMMAND_IDS: readonly string[] = [
  'next-preset',
  'previous-preset',
  'select-preset',
  'set-field',
  'crossfade',
  'pin-parameter',
  'unpin-parameter',
  'toggle-preset-lock',
  'toggle-autoplay',
  'toggle-transition-mode',
  'transition-cut',
  'transition-1s',
  'transition-2.5s',
  'transition-5s',
  'toggle-blackout',
];

export function isRemoteCommandId(id: string): boolean {
  return REMOTE_COMMAND_IDS.includes(id);
}

type CommandGroupSource = readonly Command[] | (() => readonly Command[]);

export interface CommandRegistry {
  /**
   * Set (or replace) a named group of commands. A getter is read on every
   * lookup, so a list that rebuilds (the palette's) never goes stale.
   * An empty list removes the group.
   */
  setGroup(name: string, commands: CommandGroupSource): void;
  /** The command with this id, optionally only within one group. */
  get(id: string, group?: string): Command | undefined;
  /** Every command in group order (first registration wins the position). */
  list(group?: string): Command[];
  groups(): string[];
}

function readGroup(source: CommandGroupSource): readonly Command[] {
  return typeof source === 'function' ? source() : source;
}

export function createCommandRegistry(): CommandRegistry {
  const groups = new Map<string, CommandGroupSource>();

  const list = (group?: string): Command[] => {
    if (group !== undefined) {
      const source = groups.get(group);
      return source ? [...readGroup(source)] : [];
    }
    const all: Command[] = [];
    for (const source of groups.values()) all.push(...readGroup(source));
    return all;
  };

  return {
    setGroup(name, commands) {
      if (Array.isArray(commands) && commands.length === 0) {
        groups.delete(name);
        return;
      }
      // Static lists are checked now; a getter's ids are checked by tests,
      // because its contents only exist once the app has built them.
      if (Array.isArray(commands)) {
        const taken = new Set(
          [...groups.entries()]
            .filter(([other]) => other !== name)
            .flatMap(([, source]) => readGroup(source).map((c) => c.id)),
        );
        const seen = new Set<string>();
        for (const command of commands as readonly Command[]) {
          if (taken.has(command.id) || seen.has(command.id)) {
            throw new Error(
              `Command "${command.id}" is registered twice (group "${name}").`,
            );
          }
          seen.add(command.id);
        }
      }
      groups.set(name, commands);
    },
    get(id, group) {
      return list(group).find((command) => command.id === id);
    },
    list,
    groups: () => [...groups.keys()],
  };
}

/** One dispatched command, as the log keeps it. */
export interface CommandLogEntry {
  /** Increases by one per entry for the life of the log, never reused. */
  seq: number;
  /** Milliseconds since the log started, from a monotonic clock. */
  atMs: number;
  /** Epoch milliseconds, for lining the log up with other records. */
  wallTime: number;
  id: string;
  source: CommandSource;
  /** A JSON copy of the params, when any were given. */
  params?: CommandParams;
  ok: boolean;
  /** Why it did not run, when ok is false. */
  error?: string;
  /** False for a command marked not recordable; replay skips it. */
  recordable: boolean;
}

export interface CommandLog {
  /** Entries after `sinceSeq` (default: all that are still held). */
  entries(sinceSeq?: number): CommandLogEntry[];
  /** Seq of the newest entry, 0 when empty. */
  lastSeq(): number;
  /** Called after each append. Returns an unsubscribe. */
  subscribe(listener: (entry: CommandLogEntry) => void): () => void;
  append(
    entry: Omit<CommandLogEntry, 'seq' | 'atMs' | 'wallTime'>,
  ): CommandLogEntry;
}

const DEFAULT_COMMAND_LOG_CAPACITY = 5_000;

export function createCommandLog({
  capacity = DEFAULT_COMMAND_LOG_CAPACITY,
  now = () => globalThis.performance?.now() ?? Date.now(),
  wallClock = () => Date.now(),
}: {
  /** Oldest entries drop past this; seq keeps counting so a gap shows. */
  capacity?: number;
  now?: () => number;
  wallClock?: () => number;
} = {}): CommandLog {
  const origin = now();
  const held: CommandLogEntry[] = [];
  const listeners = new Set<(entry: CommandLogEntry) => void>();
  let seq = 0;

  return {
    entries: (sinceSeq = 0) => held.filter((entry) => entry.seq > sinceSeq),
    lastSeq: () => seq,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    append(fields) {
      seq += 1;
      const entry: CommandLogEntry = Object.freeze({
        ...fields,
        seq,
        atMs: Math.max(0, now() - origin),
        wallTime: wallClock(),
      });
      held.push(entry);
      if (held.length > capacity) held.splice(0, held.length - capacity);
      for (const listener of listeners) listener(entry);
      return entry;
    },
  };
}

type CommandOutcome =
  | { ok: true; value?: unknown }
  | {
      ok: false;
      /** unknown: no such command; remote-refused: not for embedding pages;
       * rejected: the command refused its params or the current state. */
      code: 'unknown' | 'remote-refused' | 'rejected';
      error: string;
      suggestions?: string[];
    };

interface DispatchOptions {
  source: CommandSource;
  /** Look the id up only in this group, e.g. 'palette' for a pad binding. */
  group?: string;
}

export type CommandDispatch = (
  id: string,
  params: CommandParams | undefined,
  options: DispatchOptions,
) => CommandOutcome;

/** Like CommandDispatch, and also runs async commands, awaiting them. */
export type AsyncCommandDispatch = (
  id: string,
  params: CommandParams | undefined,
  options: DispatchOptions,
) => Promise<CommandOutcome>;

function cloneParams(
  params: CommandParams | undefined,
): CommandParams | undefined {
  if (params === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(params)) as CommandParams;
  } catch {
    // Params that will not serialise still run; the log notes the shape only.
    return { unserializable: true };
  }
}

function isRejection(result: CommandResult): result is CommandRejection {
  return typeof result === 'object' && result !== null && 'error' in result;
}

function toOutcome(result: CommandResult): CommandOutcome {
  if (isRejection(result)) {
    return {
      ok: false,
      code: 'rejected',
      error: result.error,
      ...(result.suggestions ? { suggestions: result.suggestions } : {}),
    };
  }
  if (typeof result === 'object' && result !== null && 'value' in result) {
    return { ok: true, value: result.value };
  }
  return { ok: true };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createCommandDispatchers({
  registry,
  log,
}: {
  registry: CommandRegistry;
  log: CommandLog;
}): { dispatch: CommandDispatch; dispatchAsync: AsyncCommandDispatch } {
  const recorder =
    (
      id: string,
      params: CommandParams | undefined,
      source: CommandSource,
      command: Command | undefined,
    ) =>
    (outcome: CommandOutcome): CommandOutcome => {
      log.append({
        id,
        source,
        ...(params !== undefined ? { params: cloneParams(params) } : {}),
        ok: outcome.ok,
        ...(outcome.ok ? {} : { error: outcome.error }),
        recordable: command?.recordable !== false,
      });
      return outcome;
    };

  /** The rules that hold before any command runs, whoever asked. */
  const refusal = (
    id: string,
    command: Command | undefined,
    source: CommandSource,
  ): CommandOutcome | null => {
    if (!command) {
      return { ok: false, code: 'unknown', error: `Unknown command "${id}".` };
    }
    // The message bridge refuses these before they get here; this keeps the
    // rule true for any other path an embedding page might reach.
    if (source === 'embed' && !isRemoteCommandId(id)) {
      return {
        ok: false,
        code: 'remote-refused',
        error: `"${id}" is not available to embedding pages.`,
      };
    }
    return null;
  };

  const dispatch: CommandDispatch = (id, params, { source, group }) => {
    const command = registry.get(id, group);
    const record = recorder(id, params, source, command);
    const refused = refusal(id, command, source);
    if (refused || !command) return record(refused as CommandOutcome);
    if (command.async) {
      return record({
        ok: false,
        code: 'rejected',
        error: `"${id}" runs asynchronously; it can only be run through the agent API.`,
      });
    }
    let result: CommandResult;
    try {
      result = command.run(params) as CommandResult;
    } catch (error) {
      record({ ok: false, code: 'rejected', error: errorMessage(error) });
      throw error;
    }
    return record(toOutcome(result));
  };

  // Logged when the command finishes, so an entry's time is its settle time.
  const dispatchAsync: AsyncCommandDispatch = async (
    id,
    params,
    { source, group },
  ) => {
    const command = registry.get(id, group);
    const record = recorder(id, params, source, command);
    const refused = refusal(id, command, source);
    if (refused || !command) return record(refused as CommandOutcome);
    let result: CommandResult;
    try {
      result = await command.run(params);
    } catch (error) {
      record({ ok: false, code: 'rejected', error: errorMessage(error) });
      throw error;
    }
    return record(toOutcome(result));
  };

  return { dispatch, dispatchAsync };
}

export interface CommandSystem {
  registry: CommandRegistry;
  log: CommandLog;
  /** Runs a command now. Surfaces with no use for a result call this. */
  dispatch: CommandDispatch;
  /** Also runs async commands; the agent API calls this. */
  dispatchAsync: AsyncCommandDispatch;
}

export function createCommandSystem(
  logOptions?: Parameters<typeof createCommandLog>[0],
): CommandSystem {
  const registry = createCommandRegistry();
  const log = createCommandLog(logOptions);
  return { registry, log, ...createCommandDispatchers({ registry, log }) };
}

export interface ReplayReport {
  /** Entries dispatched. */
  replayed: number;
  /** Of those, the ones the dispatcher refused now, or that threw. */
  failed: CommandLogEntry[];
  /** True when cancel() stopped it early. */
  cancelled: boolean;
}

/**
 * Feed logged commands back through a dispatcher at their original spacing
 * (scaled by `speed`). Only entries that ran and are recordable replay; the
 * replayed dispatches are logged with source 'replay'.
 */
export function replayCommandLog(
  entries: readonly CommandLogEntry[],
  dispatch: CommandDispatch | AsyncCommandDispatch,
  {
    speed = 1,
    schedule = (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      return () => clearTimeout(timer);
    },
  }: {
    speed?: number;
    schedule?: (run: () => void, delayMs: number) => () => void;
  } = {},
): { done: Promise<ReplayReport>; cancel: () => void } {
  const queue = entries.filter((entry) => entry.ok && entry.recordable);
  const report: ReplayReport = { replayed: 0, failed: [], cancelled: false };
  let cancelPending: (() => void) | null = null;
  let finish: (report: ReplayReport) => void = () => {};
  const done = new Promise<ReplayReport>((resolve) => {
    finish = resolve;
  });

  const step = async (index: number) => {
    if (report.cancelled) return;
    if (index >= queue.length) {
      finish(report);
      return;
    }
    const entry = queue[index];
    report.replayed += 1;
    try {
      const outcome = await dispatch(entry.id, entry.params, {
        source: 'replay',
      });
      if (!outcome.ok) report.failed.push(entry);
    } catch {
      // The dispatcher has already logged the throw. Count it as failed and
      // carry on, so `done` always settles with a full report.
      report.failed.push(entry);
    }
    if (report.cancelled) return;
    const next = queue[index + 1];
    if (!next) {
      finish(report);
      return;
    }
    const gap = Math.max(0, next.atMs - entry.atMs) / Math.max(speed, 1e-6);
    cancelPending = schedule(() => void step(index + 1), gap);
  };

  if (queue.length === 0) finish(report);
  else cancelPending = schedule(() => void step(0), 0);

  return {
    done,
    cancel: () => {
      if (report.cancelled) return;
      report.cancelled = true;
      cancelPending?.();
      finish(report);
    },
  };
}
