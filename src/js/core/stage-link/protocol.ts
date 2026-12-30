/**
 * What crosses the link between a Stims tab and the AI its visitor invited.
 *
 *   AI → https://toil.fyi/mcp (scripts/mcp-stage-tools.ts)
 *      → StageLink Durable Object in stims-sync (scripts/stage-link-room.ts)
 *      → the tab (src/js/frontend/stage-link/), over a WebSocket it opened.
 *
 * Everything here is written for a hostile sender. A command is one of the
 * named actions below, `parseStageCommand` copies out only the fields that
 * action has, and there is no action for a setting, for the flash
 * protection, for the editor, for saving a preset or for running code.
 * The tab applies this check itself: the Worker's copy is a courtesy.
 *
 * The relay passes commands and replies through without knowing the actions,
 * so a new action needs the site released and not the relay.
 *
 * No DOM, Node or Worker imports: all three ends share this file.
 */
import {
  INSTRUMENTS,
  type Instrument,
  parseScore,
  type Score,
} from './score.ts';
import { type MoveParser, parseShow, SHOW_LIMITS, type Show } from './show.ts';
import {
  parseWords,
  readingSeconds,
  WORDS_LIMITS,
  WORDS_STYLES,
  type WordsStyle,
} from './words.ts';

export const STAGE_LINK_VERSION = 1;

/** No 0/o, 1/i/l: the code is read off one screen and typed into another. */
export const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const CODE_LENGTH = 8;

export const LINK_LIMITS = {
  /** An unused code stops working after this. */
  codeLifetimeMs: 10 * 60_000,
  /** A connection with no command for this long ends. */
  idleMs: 30 * 60_000,
  /** And no connection outlives this. */
  sessionMs: 3 * 60 * 60_000,
  /** How long a dropped connection may take to come back. Minutes, because a
   * phone drops it whenever another app is in front, and the AI's app often
   * is. */
  resumeMs: 5 * 60_000,
  /** One command, as JSON. A ten-minute show with 30 parts is about 12 KB. */
  commandBytes: 20_000,
  replyBytes: 8_000,
  /** Commands in any minute. */
  commandsPerMinute: 40,
  /** Commands waiting for the tab at once. */
  inFlight: 3,
  /** How long the AI waits for the tab. */
  replyMs: 12_000,
  /** Presets cut in faster than this would itself be a strobe. */
  presetGapMs: 4_000,
  minGlideSeconds: 1,
  maxGlideSeconds: 60,
  /** One sway, there and back. Three flashes a second is the limit for
   * safety; this is one every four. */
  minSwaySeconds: 4,
  maxSwaySeconds: 60,
  scenes: 12,
  sceneName: 40,
} as const;

/** What an AI may move, by the name it uses, and how far. */
export const GLIDE_CONTROLS = {
  zoom: {
    field: 'zoom',
    min: 0.85,
    max: 1.15,
    about: '1 is still; above 1 pushes in, below 1 pulls out',
  },
  spin: {
    field: 'rot',
    min: -0.2,
    max: 0.2,
    about: '0 is still; the sign is the direction',
  },
  warp: {
    field: 'warp',
    min: 0.01,
    max: 4,
    about: 'how much the picture ripples',
  },
  drift_x: {
    field: 'dx',
    min: -0.05,
    max: 0.05,
    about: 'slides the picture sideways',
  },
  drift_y: {
    field: 'dy',
    min: -0.05,
    max: 0.05,
    about: 'slides the picture up or down',
  },
  trails: {
    field: 'decay',
    min: 0.85,
    max: 0.999,
    about: 'how long light lingers; 0.98 is usual',
  },
  center_x: {
    field: 'cx',
    min: 0,
    max: 1,
    about: 'the point everything turns around, left to right',
  },
  center_y: { field: 'cy', min: 0, max: 1, about: 'the same, top to bottom' },
  wave_red: {
    field: 'wave_r',
    min: 0,
    max: 1,
    about: 'color of the drawn waveform',
  },
  wave_green: {
    field: 'wave_g',
    min: 0,
    max: 1,
    about: 'color of the drawn waveform',
  },
  wave_blue: {
    field: 'wave_b',
    min: 0,
    max: 1,
    about: 'color of the drawn waveform',
  },
  tint_red: { field: 'mesh_r', min: 0, max: 1, about: 'color of the tint' },
  tint_green: { field: 'mesh_g', min: 0, max: 1, about: 'color of the tint' },
  tint_blue: { field: 'mesh_b', min: 0, max: 1, about: 'color of the tint' },
  tint_amount: {
    field: 'mesh_alpha',
    min: 0,
    max: 0.4,
    about: 'lays the tint over the picture; 0 is none, 0.15 is plain to see',
  },
} as const satisfies Record<
  string,
  { field: string; min: number; max: number; about: string }
>;

export type GlideControl = keyof typeof GLIDE_CONTROLS;
export const GLIDE_CONTROL_NAMES = Object.keys(
  GLIDE_CONTROLS,
) as GlideControl[];

export interface Sway {
  /** How far to each side, as a share of the control's range. */
  amount: number;
  /** One sway, there and back. */
  seconds: number;
}

export interface GlideMove {
  to: Partial<Record<GlideControl, number>>;
  seconds: number;
  sway: Sway | null;
}
export type StageShow = Show<GlideMove>;

export type StageCommand =
  | { action: 'check' }
  /** `after`: when the show that is on has ended. */
  | { action: 'show'; show: StageShow; when: 'now' | 'after' }
  | { action: 'say'; text: string; style: WordsStyle; seconds: number }
  | { action: 'music'; score: Score }
  | { action: 'preset'; presetId: string }
  | ({ action: 'glide' } & GlideMove)
  | { action: 'scene'; do: 'save'; name: string }
  | { action: 'scene'; do: 'recall'; name: string; seconds: number }
  | { action: 'stop'; what: 'music' | 'movement' | 'everything' };

/** Where a planned show is. Numbers only: the AI wrote the names. */
export interface ShowReport {
  /** 'held' while the visitor has the AI paused. */
  state: 'playing' | 'held' | 'finished' | 'stopped';
  /** Counted from 1. */
  section: number;
  sections: number;
  /** Until the end by the way that leads there without further choices. */
  secondsLeft: number;
  /** Another show is waiting for this one to end. */
  another: boolean;
  /** What the people watching chose, in order; choice 0 means nobody did. */
  picks: Array<{ section: number; choice: number }>;
  /** The visitor chose a picture or a sound of their own during the show, and
   * the show has left that to them since. */
  handsOff: Array<'picture' | 'music'>;
}

/** What the tab says about itself. Nothing private: no file names, no
 * microphone level, no preset the visitor made. */
export interface StageReport {
  /** Null when a preset of the visitor's own is on stage. */
  presetId: string | null;
  /** 'live' once the picture is moving. */
  stage: 'starting' | 'live';
  /** The visitor has the tab in view. A hidden tab may not draw. */
  visible: boolean;
  /** The visitor paused the picture. */
  picturePaused: boolean;
  reduceFlashing: boolean;
  music: {
    playing: boolean;
    tempo: number | null;
    instruments: Instrument[];
    /** Loudness of the AI's own music just now, 0 to 1. */
    level: number;
    /** The browser is holding the sound until the visitor taps the page. */
    blocked: boolean;
  };
  controls: Partial<Record<GlideControl, number>>;
  swaying: GlideControl[];
  /** Whose sound the picture is moving to. 'theirs' is anything the visitor
   * chose, and says no more than that: not what, and not whether it is the
   * microphone. Null from a page or a relay older than this field. */
  sound: 'ai' | 'theirs' | 'none' | null;
  show: ShowReport | null;
  /** How many scenes are saved. The AI named them, so it has the names. */
  scenes: number;
}

/** Choices kept for the report, the newest ones. */
export const MAX_PICKS = 20;

const STAGE_REFUSALS = [
  'bad-request',
  'paused',
  'too-fast',
  'not-ready',
  'unknown-preset',
  'flashing-preset',
  'preset-did-not-load',
  'unknown-scene',
  'too-many-scenes',
  'kept-preset',
  'failed',
] as const;
export type StageRefusal = (typeof STAGE_REFUSALS)[number];

export type StageReply =
  | {
      ok: true;
      report: StageReport;
      /** Glide only: controls the preset sets itself every frame. */
      overridden?: GlideControl[];
      /** Glide only: where each control started. */
      from?: Partial<Record<GlideControl, number>>;
      /** Music only: seconds until the new music comes in. */
      startsIn?: number;
    }
  | { ok: false; refusal: StageRefusal };

/** Durable Object → tab. */
export type ToTab =
  | { type: 'code'; code: string; expiresAt: number; resumeKey: string }
  | { type: 'connected'; endsAt: number }
  | { type: 'command'; v: number; id: string; command: unknown }
  | { type: 'ended'; reason: EndReason };

/** Tab → Durable Object. */
export type FromTab =
  | { type: 'reply'; id: string; reply: StageReply }
  | { type: 'stop' };

export type EndReason =
  /** Nobody used the code in time. */
  | 'code-expired'
  /** Connected, then quiet too long, or for the longest a link may last. */
  | 'timed-out'
  | 'stopped';

export type CommandResult =
  | { ok: true; command: StageCommand }
  | { ok: false; error: string };

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function seconds(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return clamp(value, min, max);
}

function own<T extends object>(table: T, key: string): key is string & keyof T {
  return Object.hasOwn(table, key);
}

const parseGlide: MoveParser<GlideMove> = (input, defaultSeconds) => {
  const fail = (error: string) => ({ error });
  if (!input.to || typeof input.to !== 'object' || Array.isArray(input.to)) {
    return fail('to must map control names to numbers.');
  }
  const entries = Object.entries(input.to);
  if (entries.length === 0) return fail('Name at least one control in to.');
  if (entries.length > GLIDE_CONTROL_NAMES.length) {
    return fail('Too many controls in to.');
  }
  const to: Partial<Record<GlideControl, number>> = {};
  for (const [name, value] of entries) {
    if (!own(GLIDE_CONTROLS, name)) {
      return fail(
        `There is no control called "${name.slice(0, 40)}". Use: ${GLIDE_CONTROL_NAMES.join(', ')}.`,
      );
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return fail(`${name} must be a number.`);
    }
    const { min, max } = GLIDE_CONTROLS[name];
    to[name] = clamp(value, min, max);
  }
  const length = seconds(
    input.seconds,
    clamp(
      defaultSeconds,
      LINK_LIMITS.minGlideSeconds,
      LINK_LIMITS.maxGlideSeconds,
    ),
    LINK_LIMITS.minGlideSeconds,
    LINK_LIMITS.maxGlideSeconds,
  );
  if (length === null) return fail('seconds must be a number.');

  let sway: Sway | null = null;
  if (input.sway !== undefined && input.sway !== null) {
    const raw = input.sway as Record<string, unknown>;
    const period = seconds(
      raw.seconds,
      12,
      LINK_LIMITS.minSwaySeconds,
      LINK_LIMITS.maxSwaySeconds,
    );
    const amount =
      typeof raw.amount === 'number' && Number.isFinite(raw.amount)
        ? clamp(raw.amount, 0, 1)
        : null;
    if (period === null || amount === null) {
      return fail('sway needs an amount from 0 to 1 and a length in seconds.');
    }
    sway = { amount, seconds: period };
  }
  return { move: { to, seconds: length, sway } };
};

/** Turns whatever arrived into one of the commands above, or says why not. */
export function parseStageCommand(input: unknown): CommandResult {
  const fail = (error: string): CommandResult => ({ ok: false, error });
  if (!input || typeof input !== 'object') return fail('Send one command.');
  const raw = input as Record<string, unknown>;
  switch (raw.action) {
    case 'check':
      return { ok: true, command: { action: 'check' } };
    case 'music': {
      const result = parseScore(raw);
      return result.ok
        ? { ok: true, command: { action: 'music', score: result.score } }
        : result;
    }
    case 'preset': {
      if (
        typeof raw.presetId !== 'string' ||
        raw.presetId === '' ||
        raw.presetId.length > 256
      ) {
        return fail('presetId must be an id from search_presets.');
      }
      return {
        ok: true,
        command: { action: 'preset', presetId: raw.presetId },
      };
    }
    case 'glide': {
      const result = parseGlide(raw, 6);
      return 'error' in result
        ? fail(result.error)
        : { ok: true, command: { action: 'glide', ...result.move } };
    }
    case 'show': {
      const when = raw.when ?? 'now';
      if (when !== 'now' && when !== 'after') {
        return fail('when must be "now" or "after".');
      }
      const result = parseShow(raw.show, parseGlide);
      return result.ok
        ? { ok: true, command: { action: 'show', show: result.show, when } }
        : result;
    }
    case 'say': {
      const style = WORDS_STYLES.find((name) => name === (raw.style ?? 'line'));
      if (!style) return fail(`style must be ${WORDS_STYLES.join(' or ')}.`);
      const words = parseWords(raw.text, WORDS_LIMITS[style], 'text');
      if (!words.ok) return words;
      const needs = readingSeconds(words.text);
      const length = seconds(
        raw.seconds,
        needs + 2,
        needs,
        WORDS_LIMITS.maxSeconds,
      );
      if (length === null) return fail('seconds must be a number.');
      return {
        ok: true,
        command: { action: 'say', text: words.text, style, seconds: length },
      };
    }
    case 'scene': {
      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (name === '' || name.length > LINK_LIMITS.sceneName) {
        return fail(`name must be 1 to ${LINK_LIMITS.sceneName} characters.`);
      }
      if (raw.do === 'save') {
        return { ok: true, command: { action: 'scene', do: 'save', name } };
      }
      if (raw.do === 'recall') {
        const length = seconds(
          raw.seconds,
          4,
          LINK_LIMITS.minGlideSeconds,
          LINK_LIMITS.maxGlideSeconds,
        );
        if (length === null) return fail('seconds must be a number.');
        return {
          ok: true,
          command: { action: 'scene', do: 'recall', name, seconds: length },
        };
      }
      return fail('do must be "save" or "recall".');
    }
    case 'stop':
      if (
        raw.what !== 'music' &&
        raw.what !== 'movement' &&
        raw.what !== 'everything'
      ) {
        return fail('what must be "music", "movement" or "everything".');
      }
      return { ok: true, command: { action: 'stop', what: raw.what } };
    default:
      return fail('That is not something an AI can do here.');
  }
}

/**
 * Rebuilds a reply from its known fields, for the end that shows it to an AI.
 *
 * The tab is no more trusted than the AI is. A code can come from anyone, and
 * a doctored tab could answer with text written to steer the AI that reads
 * it. So a reply carries no free text at all: names are matched against the
 * lists in this folder, numbers are numbers, and the rest is dropped.
 */
export function parseStageReply(input: unknown): StageReply | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  if (raw.ok === false) {
    const refusal = STAGE_REFUSALS.find((known) => known === raw.refusal);
    return { ok: false, refusal: refusal ?? 'failed' };
  }
  if (raw.ok !== true || !raw.report || typeof raw.report !== 'object') {
    return null;
  }
  const report = raw.report as Record<string, unknown>;
  const music = (report.music ?? {}) as Record<string, unknown>;
  const number = (value: unknown, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? clamp(value, min, max)
      : null;
  const list = (value: unknown): unknown[] =>
    Array.isArray(value) ? value.slice(0, 40) : [];
  const controls = (value: unknown) => {
    const kept: Partial<Record<GlideControl, number>> = {};
    if (value && typeof value === 'object') {
      for (const name of GLIDE_CONTROL_NAMES) {
        const found = number(
          (value as Record<string, unknown>)[name],
          -1000,
          1000,
        );
        if (found !== null) kept[name] = found;
      }
    }
    return kept;
  };
  const startsIn = number(raw.startsIn, 0, 60);
  return {
    ok: true,
    report: {
      presetId:
        typeof report.presetId === 'string' && report.presetId.length <= 256
          ? report.presetId
          : null,
      stage: report.stage === 'live' ? 'live' : 'starting',
      visible: report.visible === true,
      picturePaused: report.picturePaused === true,
      reduceFlashing: report.reduceFlashing === true,
      music: {
        playing: music.playing === true,
        tempo: number(music.tempo, 0, 400),
        instruments: INSTRUMENTS.filter((name) =>
          list(music.instruments).includes(name),
        ),
        level: number(music.level, 0, 1) ?? 0,
        blocked: music.blocked === true,
      },
      sound:
        (['ai', 'theirs', 'none'] as const).find(
          (known) => known === report.sound,
        ) ?? null,
      show: parseShowReport(report.show),
      controls: controls(report.controls),
      swaying: GLIDE_CONTROL_NAMES.filter((name) =>
        list(report.swaying).includes(name),
      ),
      scenes: number(report.scenes, 0, LINK_LIMITS.scenes) ?? 0,
    },
    ...(raw.overridden
      ? {
          overridden: GLIDE_CONTROL_NAMES.filter((name) =>
            list(raw.overridden).includes(name),
          ),
        }
      : {}),
    ...(raw.from ? { from: controls(raw.from) } : {}),
    ...(startsIn !== null ? { startsIn } : {}),
  };
}

function parseShowReport(input: unknown): ShowReport | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const count = (value: unknown, max: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.round(clamp(value, 0, max))
      : 0;
  const state = (['playing', 'held', 'finished', 'stopped'] as const).find(
    (known) => known === raw.state,
  );
  if (!state) return null;
  return {
    state,
    section: count(raw.section, SHOW_LIMITS.sections),
    sections: count(raw.sections, SHOW_LIMITS.sections),
    secondsLeft: count(raw.secondsLeft, SHOW_LIMITS.playedSeconds),
    another: raw.another === true,
    picks: (Array.isArray(raw.picks) ? raw.picks.slice(-MAX_PICKS) : []).map(
      (pick) => ({
        section: count(pick?.section, SHOW_LIMITS.sections),
        choice: count(pick?.choice, SHOW_LIMITS.choices),
      }),
    ),
    handsOff: (['picture', 'music'] as const).filter(
      (what) => Array.isArray(raw.handsOff) && raw.handsOff.includes(what),
    ),
  };
}

/** `K7QF-2MPA`, `k7qf 2mpa` and `k7qf2mpa` are the same code. */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 40) return null;
  const code = input.toLowerCase().replace(/[\s-]+/g, '');
  if (code.length !== CODE_LENGTH) return null;
  for (const letter of code) {
    if (!CODE_ALPHABET.includes(letter)) return null;
  }
  return code;
}

/** For the screen: `K7QF-2MPA`. */
export function formatCode(code: string): string {
  const upper = code.toUpperCase();
  return `${upper.slice(0, 4)}-${upper.slice(4)}`;
}

/** At most `limit` events in any `windowMs`. */
export class RateWindow {
  private times: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Milliseconds to wait, or 0 when this one may go ahead. */
  take(now: number): number {
    this.times = this.times.filter((at) => now - at < this.windowMs);
    if (this.times.length >= this.limit) {
      return Math.max(1, (this.times[0] ?? now) + this.windowMs - now);
    }
    this.times.push(now);
    return 0;
  }
}
