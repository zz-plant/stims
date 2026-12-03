/**
 * The voluntary preference protocol runner (#1793, part 2), as a state
 * machine with no rendering and no timers of its own.
 *
 * A protocol presents a ready stimulus set (`stimulus-record.ts`) one trial
 * at a time and asks short first-person questions. The participant leads:
 *
 * - Stop, skip and withdraw are allowed from every screen, cost nothing and
 *   never ask to continue. A skipped or stopped trial is kept as skipped or
 *   stopped, never as complete.
 * - Withdrawing deletes everything this participant gave the study.
 * - Comfort controls (Freeze, the brightness ceiling, the motion scale,
 *   Reduce flashing) are the participant's. A protocol can't set them; their
 *   use is logged as data and never blocked.
 * - Time spent is recorded as context only. Nothing here scores it.
 *
 * Nothing is stored before consent, and only the research store
 * (`research-store.ts`) is ever written. A set that isn't ready, by
 * `checkStimulusSetReadiness`, can't be started.
 */

import type { ResearchStore, ResearchWriteResult } from './research-store.ts';
import {
  checkStimulusSetReadiness,
  type StimulusSet,
  stimulusRecordId,
  stimulusSetId,
} from './stimulus-record.ts';

export const RESEARCH_PROTOCOL_VERSION = 1;
export const RESEARCH_SESSION_VERSION = 1;
export const MAX_PROTOCOL_TRIALS = 200;
export const MAX_PROTOCOL_QUESTIONS = 6;
export const MAX_COMFORT_EVENTS = 2_000;

// ---------------------------------------------------------------------------
// Protocol format

export type ProtocolQuestion =
  | {
      id: string;
      kind: 'scale';
      /** One short question about the experience, never about symptoms. */
      prompt: string;
      /** Words for each end of the scale. */
      low: string;
      high: string;
      points: 5 | 7;
      /** Asked while the stimulus plays, or once it has ended. */
      timing: 'during' | 'after';
    }
  | {
      id: string;
      kind: 'pairwise';
      /** Which of a two-stimulus trial's stimuli the participant preferred. */
      prompt: string;
      timing: 'after';
    };

/**
 * Who controls the stimulus in a trial. `external` replays the input trace
 * of an earlier `self` trial (`yokedFrom`), so the two differ only in who is
 * in control. `none` takes no input at all.
 */
export type TrialControl = 'self' | 'external' | 'none';

export interface ProtocolTrial {
  id: string;
  /** A condition of the set. */
  condition: string;
  /** One stimulus, or two for a pairwise trial, all from that condition or
   * (for a pairwise trial) from any condition of the set. */
  stimuli: string[];
  control: TrialControl;
  /** For an `external` trial: the `self` trial whose inputs it replays. */
  yokedFrom?: string;
  /** For a trial with a light concurrent task (H6): the task in plain words. */
  task?: string;
}

export interface ResearchProtocol {
  version: typeof RESEARCH_PROTOCOL_VERSION;
  id: string;
  title: string;
  /** The content id of the stimulus set it presents. */
  setId: string;
  consent: {
    /** What the study is about, in plain words, with no promised benefit. */
    purpose: string;
    /** Each kind of thing recorded, in plain words. */
    recorded: string[];
    /** Required when any trial doesn't respond to input: says so plainly. */
    unresponsiveTrials?: string;
  };
  /** How long each stimulus plays, in milliseconds. */
  exposureMs: number;
  questions: ProtocolQuestion[];
  trials: ProtocolTrial[];
}

export type ProtocolParseResult =
  | { ok: true; protocol: ResearchProtocol }
  | { ok: false; errors: string[] };

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const SET_ID_PATTERN = /^set-[0-9a-f]{16}$/u;
const MAX_TEXT = 280;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

const isText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  Array.from(value).length <= MAX_TEXT;

const isId = (value: unknown): value is string =>
  typeof value === 'string' && ID_PATTERN.test(value);

function checkKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  errors: string[],
) {
  const extra = Object.keys(raw).filter((key) => !allowed.includes(key));
  if (extra.length > 0) {
    errors.push(`${where} has unknown fields: ${extra.join(', ')}.`);
  }
}

function parseQuestion(
  raw: unknown,
  index: number,
  errors: string[],
): ProtocolQuestion | null {
  const where = `Question ${index + 1}`;
  if (!isPlainObject(raw)) {
    errors.push(`${where} must be an object.`);
    return null;
  }
  if (!isId(raw.id)) errors.push(`${where} needs a short id.`);
  if (!isText(raw.prompt)) errors.push(`${where} needs a short prompt.`);
  if (raw.kind === 'scale') {
    checkKeys(
      raw,
      ['id', 'kind', 'prompt', 'low', 'high', 'points', 'timing'],
      where,
      errors,
    );
    if (!isText(raw.low) || !isText(raw.high)) {
      errors.push(`${where} needs words for both ends of its scale.`);
    }
    if (raw.points !== 5 && raw.points !== 7) {
      errors.push(`${where} must have 5 or 7 points.`);
    }
    if (raw.timing !== 'during' && raw.timing !== 'after') {
      errors.push(`${where} must be asked during or after the stimulus.`);
    }
    return {
      id: String(raw.id),
      kind: 'scale',
      prompt: String(raw.prompt),
      low: String(raw.low),
      high: String(raw.high),
      points: raw.points === 7 ? 7 : 5,
      timing: raw.timing === 'during' ? 'during' : 'after',
    };
  }
  if (raw.kind === 'pairwise') {
    checkKeys(raw, ['id', 'kind', 'prompt', 'timing'], where, errors);
    if (raw.timing !== 'after') {
      errors.push(`${where} compares two stimuli, so it's asked after both.`);
    }
    return {
      id: String(raw.id),
      kind: 'pairwise',
      prompt: String(raw.prompt),
      timing: 'after',
    };
  }
  errors.push(`${where} must be a scale or a pairwise choice.`);
  return null;
}

function parseTrial(
  raw: unknown,
  index: number,
  errors: string[],
): ProtocolTrial | null {
  const where = `Trial ${index + 1}`;
  if (!isPlainObject(raw)) {
    errors.push(`${where} must be an object.`);
    return null;
  }
  checkKeys(
    raw,
    ['id', 'condition', 'stimuli', 'control', 'yokedFrom', 'task'],
    where,
    errors,
  );
  if (!isId(raw.id)) errors.push(`${where} needs a short id.`);
  if (!isId(raw.condition)) errors.push(`${where} must name a condition.`);
  const stimuli = Array.isArray(raw.stimuli) ? raw.stimuli : [];
  if (
    stimuli.length < 1 ||
    stimuli.length > 2 ||
    !stimuli.every((s) => typeof s === 'string')
  ) {
    errors.push(`${where} presents one stimulus, or two to compare.`);
  }
  if (
    raw.control !== 'self' &&
    raw.control !== 'external' &&
    raw.control !== 'none'
  ) {
    errors.push(`${where} must say who controls it: self, external or none.`);
  }
  if (raw.yokedFrom !== undefined && !isId(raw.yokedFrom)) {
    errors.push(`${where} must name the trial it replays by id.`);
  }
  if (raw.task !== undefined && !isText(raw.task)) {
    errors.push(`${where} describes its task in short text.`);
  }
  const trial: ProtocolTrial = {
    id: String(raw.id),
    condition: String(raw.condition),
    stimuli: stimuli.map(String),
    control:
      raw.control === 'external' || raw.control === 'none'
        ? raw.control
        : 'self',
  };
  if (raw.yokedFrom !== undefined) trial.yokedFrom = String(raw.yokedFrom);
  if (raw.task !== undefined) trial.task = String(raw.task);
  return trial;
}

/**
 * Reads a protocol strictly. Unknown fields are refused, so a protocol can
 * carry no setting for comfort controls (Reduce flashing among them).
 */
export function parseResearchProtocol(raw: unknown): ProtocolParseResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['A protocol must be an object.'] };
  }
  if (raw.version !== RESEARCH_PROTOCOL_VERSION) {
    return {
      ok: false,
      errors: [
        typeof raw.version === 'number'
          ? `This protocol uses format version ${raw.version}, which this version of Stims can't read. It reads version ${RESEARCH_PROTOCOL_VERSION}.`
          : 'This protocol has no format version.',
      ],
    };
  }
  checkKeys(
    raw,
    [
      'version',
      'id',
      'title',
      'setId',
      'consent',
      'exposureMs',
      'questions',
      'trials',
    ],
    'The protocol',
    errors,
  );
  if (!isId(raw.id)) errors.push('The protocol needs a short id.');
  if (!isText(raw.title)) errors.push('The protocol needs a short title.');
  if (typeof raw.setId !== 'string' || !SET_ID_PATTERN.test(raw.setId)) {
    errors.push(
      "The protocol must name its stimulus set by the set's content id.",
    );
  }

  let consent: ResearchProtocol['consent'] = { purpose: '', recorded: [] };
  if (!isPlainObject(raw.consent)) {
    errors.push('The protocol needs consent text.');
  } else {
    checkKeys(
      raw.consent,
      ['purpose', 'recorded', 'unresponsiveTrials'],
      'consent',
      errors,
    );
    if (!isText(raw.consent.purpose)) {
      errors.push('consent.purpose must say what the study is about.');
    }
    const recorded = Array.isArray(raw.consent.recorded)
      ? raw.consent.recorded
      : [];
    if (recorded.length === 0 || !recorded.every(isText)) {
      errors.push('consent.recorded must list what is recorded.');
    }
    if (
      raw.consent.unresponsiveTrials !== undefined &&
      !isText(raw.consent.unresponsiveTrials)
    ) {
      errors.push('consent.unresponsiveTrials must be short text.');
    }
    consent = {
      purpose: String(raw.consent.purpose),
      recorded: recorded.map(String),
    };
    if (raw.consent.unresponsiveTrials !== undefined) {
      consent.unresponsiveTrials = String(raw.consent.unresponsiveTrials);
    }
  }

  if (
    typeof raw.exposureMs !== 'number' ||
    !Number.isInteger(raw.exposureMs) ||
    raw.exposureMs < 1000 ||
    raw.exposureMs > 10 * 60 * 1000
  ) {
    errors.push(
      'exposureMs must be whole milliseconds, 1 second to 10 minutes.',
    );
  }

  const rawQuestions = Array.isArray(raw.questions) ? raw.questions : null;
  if (!rawQuestions || rawQuestions.length === 0) {
    errors.push('The protocol needs at least one question.');
  } else if (rawQuestions.length > MAX_PROTOCOL_QUESTIONS) {
    errors.push(
      `A trial asks at most ${MAX_PROTOCOL_QUESTIONS} questions, to keep each one short.`,
    );
  }
  const questions = (rawQuestions ?? [])
    .slice(0, MAX_PROTOCOL_QUESTIONS)
    .map((q, i) => parseQuestion(q, i, errors))
    .filter((q): q is ProtocolQuestion => q !== null);
  if (new Set(questions.map((q) => q.id)).size !== questions.length) {
    errors.push('Question ids must be different.');
  }

  const rawTrials = Array.isArray(raw.trials) ? raw.trials : null;
  if (!rawTrials || rawTrials.length === 0) {
    errors.push('The protocol needs at least one trial.');
  } else if (rawTrials.length > MAX_PROTOCOL_TRIALS) {
    errors.push(`A protocol has at most ${MAX_PROTOCOL_TRIALS} trials.`);
  }
  const trials = (rawTrials ?? [])
    .slice(0, MAX_PROTOCOL_TRIALS)
    .map((t, i) => parseTrial(t, i, errors))
    .filter((t): t is ProtocolTrial => t !== null);

  const trialIds = new Set<string>();
  trials.forEach((trial, index) => {
    const where = `Trial ${index + 1}`;
    if (trialIds.has(trial.id))
      errors.push(`${where} reuses the id ${trial.id}.`);
    if (trial.control === 'external') {
      const source = trials.findIndex((t) => t.id === trial.yokedFrom);
      if (source < 0 || source >= index) {
        errors.push(
          `${where} replays another trial's inputs, so it must name an earlier trial.`,
        );
      } else if (trials[source]?.control !== 'self') {
        errors.push(`${where} must replay a trial the participant controlled.`);
      } else if (
        trials[source]?.stimuli.join(' ') !== trial.stimuli.join(' ')
      ) {
        errors.push(
          `${where} must present the same stimulus as the trial it replays.`,
        );
      }
    } else if (trial.yokedFrom !== undefined) {
      errors.push(
        `${where} only replays another trial when its control is external.`,
      );
    }
    trialIds.add(trial.id);
  });

  const hasPairwise = questions.some((q) => q.kind === 'pairwise');
  if (hasPairwise && trials.some((t) => t.stimuli.length !== 2)) {
    errors.push(
      'A pairwise question needs every trial to present two stimuli.',
    );
  }
  if (!hasPairwise && trials.some((t) => t.stimuli.length !== 1)) {
    errors.push(
      'A trial presents two stimuli only to compare them in a pairwise question.',
    );
  }
  if (
    trials.some((t) => t.control !== 'self') &&
    consent.unresponsiveTrials === undefined
  ) {
    errors.push(
      "Some trials won't respond to input, so consent.unresponsiveTrials must say so.",
    );
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    protocol: {
      version: RESEARCH_PROTOCOL_VERSION,
      id: String(raw.id),
      title: String(raw.title),
      setId: String(raw.setId),
      consent,
      exposureMs: raw.exposureMs as number,
      questions,
      trials,
    },
  };
}

/** Problems with presenting `protocol` over `set`, in plain words. */
export function checkProtocolAgainstSet(
  protocol: ResearchProtocol,
  set: StimulusSet,
): string[] {
  const problems: string[] = [];
  if (stimulusSetId(set) !== protocol.setId) {
    problems.push(
      'This protocol was written for another stimulus set, or the set has changed since.',
    );
    return problems;
  }
  const readiness = checkStimulusSetReadiness(set);
  if (!readiness.ready) {
    problems.push("The stimulus set isn't ready:", ...readiness.problems);
  }
  const stimulusIds = new Set(set.stimuli.map(stimulusRecordId));
  const conditions = new Map(set.conditions.map((c) => [c.id, c]));
  protocol.trials.forEach((trial, index) => {
    const condition = conditions.get(trial.condition);
    if (!condition) {
      problems.push(
        `Trial ${index + 1} names a condition the set doesn't have.`,
      );
      return;
    }
    for (const id of trial.stimuli) {
      if (!stimulusIds.has(id)) {
        problems.push(
          `Trial ${index + 1} presents a stimulus the set doesn't have.`,
        );
      } else if (
        trial.stimuli.length === 1 &&
        !condition.stimuli.includes(id)
      ) {
        problems.push(
          `Trial ${index + 1} presents a stimulus outside its condition.`,
        );
      }
    }
  });
  return problems;
}

/**
 * What the consent screen says, line by line: the purpose, what is recorded,
 * where it's kept, how to stop and delete, the brightness ceiling, and any
 * trials that won't respond to input. It promises no benefit.
 */
export function consentLines(
  protocol: ResearchProtocol,
  set: StimulusSet,
): string[] {
  const lines = [
    protocol.consent.purpose,
    'What is recorded:',
    ...protocol.consent.recorded.map((item) => `- ${item}`),
    'Comfort controls you use, such as Freeze or the brightness ceiling, are recorded too. They always work.',
    'Everything stays on this device unless you choose to export it. You see the export before it is saved.',
    'You can skip any trial or stop at any time, with no effect on anything else.',
    'Withdrawing deletes everything you gave this study from this device.',
    `No scene is brighter than ${Math.round(set.ceiling.maxBrightness * 100)}% of full brightness.`,
  ];
  if (protocol.consent.unresponsiveTrials) {
    lines.push(protocol.consent.unresponsiveTrials);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Sessions

export type Screen =
  | { kind: 'consent' }
  /** A stimulus plays. `question` is a during-question shown over it. */
  | { kind: 'presenting'; trial: number; question: number | null }
  /** An after-question, with the stimulus ended. */
  | { kind: 'question'; trial: number; question: number }
  | { kind: 'debrief' }
  | {
      kind: 'ended';
      reason: 'completed' | 'stopped' | 'declined' | 'withdrawn';
    };

export type ComfortControl =
  | 'freeze'
  | 'brightness-ceiling'
  | 'motion-scale'
  | 'reduce-flashing';

export interface ComfortEvent {
  control: ComfortControl;
  /** The control's new value: on/off, or a share from 0 to 1. */
  value: boolean | number;
  /** Milliseconds since the trial's stimulus began, or since consent. */
  atMs: number;
  /** The trial it happened in, or null between trials. */
  trial: string | null;
}

export interface TrialResponse {
  question: string;
  /** A scale point (1 to its points) or, for pairwise, 1 or 2. */
  value: number;
  /** Milliseconds since the trial's stimulus began. */
  atMs: number;
}

export interface TrialResult {
  trial: string;
  condition: string;
  stimuli: string[];
  control: TrialControl;
  /** Only `complete` trials count as answered. */
  status: 'complete' | 'skipped' | 'stopped';
  responses: TrialResponse[];
  /** How long the stimulus played before it ended or was left. Context only. */
  exposedMs: number;
}

export interface ResearchSessionData {
  version: typeof RESEARCH_SESSION_VERSION;
  protocol: string;
  set: string;
  participant: string;
  consentedAt: string;
  /** Results in the order the trials were presented. */
  trials: TrialResult[];
  comfort: ComfortEvent[];
  /** How the session ended, once it has. */
  ended: 'completed' | 'stopped' | null;
}

export interface ResearchSession {
  screen(): Screen;
  /** The data so far, or null before consent and after withdrawal. */
  data(): ResearchSessionData | null;
  /** The result of the last write, or null if nothing has been written. */
  lastWrite(): ResearchWriteResult | null;
  /** Consent screen only. Declining ends the session and stores nothing. */
  consent(accept: boolean): void;
  /** While presenting: the stimulus has played for its exposure. */
  exposureEnded(): void;
  /** Answers the question on screen. */
  answer(value: number): void;
  /** Leaves the current trial. It's kept as skipped, never as complete. */
  skip(): void;
  /** Ends the session. Anything unfinished is kept as stopped. */
  stop(): void;
  /** Ends the session and deletes everything the participant gave it. */
  withdraw(): void;
  /** Records a comfort control the participant used. Never refused. */
  comfort(control: ComfortControl, value: boolean | number): void;
  /** Debrief only: finishes the session. */
  finish(): void;
}

export interface SessionOptions {
  protocol: ResearchProtocol;
  set: StimulusSet;
  store: ResearchStore;
  /** Milliseconds from any fixed origin. */
  now: () => number;
  /** For the consent timestamp. */
  isoNow?: () => string;
  /** Fills a byte array with random values. Defaults to the platform's. */
  randomBytes?: (bytes: Uint8Array) => Uint8Array;
}

export type SessionStart =
  | { ok: true; session: ResearchSession }
  | { ok: false; problems: string[] };

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * A random participant code for one study, made on the device and linked to
 * nothing else.
 */
export function createParticipantCode(
  randomBytes: (bytes: Uint8Array) => Uint8Array = (bytes) =>
    globalThis.crypto.getRandomValues(bytes),
): string {
  const bytes = randomBytes(new Uint8Array(10));
  let code = '';
  for (const byte of bytes) {
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return `p-${code}`;
}

/**
 * Starts a session at its consent screen, or says why it can't: a protocol
 * written for another set, or a set that isn't ready.
 */
export function startResearchSession(options: SessionOptions): SessionStart {
  const { protocol, set, store, now } = options;
  const problems = checkProtocolAgainstSet(protocol, set);
  if (problems.length > 0) return { ok: false, problems };

  const duringQuestions = protocol.questions
    .map((q, index) => ({ q, index }))
    .filter(({ q }) => q.timing === 'during')
    .map(({ index }) => index);
  const afterQuestions = protocol.questions
    .map((q, index) => ({ q, index }))
    .filter(({ q }) => q.timing === 'after')
    .map(({ index }) => index);

  let screen: Screen = { kind: 'consent' };
  let data: ResearchSessionData | null = null;
  let lastWrite: ResearchWriteResult | null = null;
  let consentedAtMs = 0;
  let trialStartedAt = 0;
  let exposureEndedAt: number | null = null;
  let current: TrialResult | null = null;
  let answered = new Set<number>();

  const persist = () => {
    if (data) lastWrite = store.save(protocol.id, data);
  };

  const beginTrial = (index: number) => {
    const trial = protocol.trials[index];
    if (!trial || !data) {
      screen = { kind: 'debrief' };
      return;
    }
    trialStartedAt = now();
    exposureEndedAt = null;
    answered = new Set();
    current = {
      trial: trial.id,
      condition: trial.condition,
      stimuli: [...trial.stimuli],
      control: trial.control,
      status: 'stopped',
      responses: [],
      exposedMs: 0,
    };
    screen = {
      kind: 'presenting',
      trial: index,
      question: duringQuestions[0] ?? null,
    };
  };

  /** Files the current trial with `status` and clears it. */
  const closeTrial = (status: TrialResult['status']) => {
    if (!current || !data) return;
    current.status = status;
    current.exposedMs = Math.max(
      0,
      Math.round((exposureEndedAt ?? now()) - trialStartedAt),
    );
    data.trials.push(current);
    current = null;
  };

  const trialIndex = (): number | null =>
    screen.kind === 'presenting' || screen.kind === 'question'
      ? screen.trial
      : null;

  const nextAfterQuestion = (): number | null =>
    afterQuestions.find((q) => !answered.has(q)) ?? null;

  /** After the exposure ends, or an after-question is answered. */
  const advanceAfter = (index: number) => {
    const next = nextAfterQuestion();
    if (next !== null) {
      screen = { kind: 'question', trial: index, question: next };
      return;
    }
    closeTrial('complete');
    persist();
    beginTrial(index + 1);
  };

  const ended = () => screen.kind === 'ended';

  const session: ResearchSession = {
    screen: () => screen,
    data: () => (data ? structuredClone(data) : null),
    lastWrite: () => lastWrite,

    consent(accept) {
      if (screen.kind !== 'consent') return;
      if (!accept) {
        screen = { kind: 'ended', reason: 'declined' };
        return;
      }
      consentedAtMs = now();
      data = {
        version: RESEARCH_SESSION_VERSION,
        protocol: protocol.id,
        set: protocol.setId,
        participant: createParticipantCode(options.randomBytes),
        consentedAt: (options.isoNow ?? (() => new Date().toISOString()))(),
        trials: [],
        comfort: [],
        ended: null,
      };
      persist();
      beginTrial(0);
    },

    exposureEnded() {
      if (screen.kind !== 'presenting') return;
      exposureEndedAt = now();
      advanceAfter(screen.trial);
    },

    answer(value) {
      if (!current) return;
      const index = trialIndex();
      const questionIndex =
        screen.kind === 'presenting' || screen.kind === 'question'
          ? screen.question
          : null;
      if (index === null || questionIndex === null) return;
      const question = protocol.questions[questionIndex];
      if (!question) return;
      const max = question.kind === 'scale' ? question.points : 2;
      if (!Number.isInteger(value) || value < 1 || value > max) return;
      current.responses.push({
        question: question.id,
        value,
        atMs: Math.round(now() - trialStartedAt),
      });
      answered.add(questionIndex);
      if (screen.kind === 'presenting') {
        // The stimulus keeps playing; show the next during-question, if any.
        const next = duringQuestions.find((q) => !answered.has(q)) ?? null;
        screen = { kind: 'presenting', trial: index, question: next };
        return;
      }
      advanceAfter(index);
    },

    skip() {
      const index = trialIndex();
      if (index === null) return;
      if (exposureEndedAt === null) exposureEndedAt = now();
      closeTrial('skipped');
      persist();
      beginTrial(index + 1);
    },

    stop() {
      if (ended()) return;
      if (!data) {
        // Before consent there is nothing to keep.
        screen = { kind: 'ended', reason: 'stopped' };
        return;
      }
      if (current) {
        if (exposureEndedAt === null) exposureEndedAt = now();
        closeTrial('stopped');
      }
      data.ended = 'stopped';
      persist();
      screen = { kind: 'ended', reason: 'stopped' };
    },

    withdraw() {
      if (screen.kind === 'ended' && screen.reason === 'withdrawn') return;
      data = null;
      current = null;
      store.deleteStudy(protocol.id);
      lastWrite = null;
      screen = { kind: 'ended', reason: 'withdrawn' };
    },

    comfort(control, value) {
      if (!data || ended()) return;
      if (data.comfort.length >= MAX_COMFORT_EVENTS) return;
      const inTrial = current !== null;
      data.comfort.push({
        control,
        value,
        atMs: Math.round(now() - (inTrial ? trialStartedAt : consentedAtMs)),
        trial: current?.trial ?? null,
      });
      persist();
    },

    finish() {
      if (screen.kind !== 'debrief' || !data) return;
      data.ended = 'completed';
      persist();
      screen = { kind: 'ended', reason: 'completed' };
    },
  };
  return { ok: true, session };
}

/**
 * What the debrief says: how many trials were answered, and which trials
 * didn't respond to input, so nothing about the design stays hidden.
 */
export function debriefLines(
  protocol: ResearchProtocol,
  data: ResearchSessionData,
): string[] {
  const complete = data.trials.filter((t) => t.status === 'complete').length;
  const lines = [
    `You answered ${complete} of ${protocol.trials.length} trials. Skipped trials count for nothing and cost nothing.`,
  ];
  const presented = data.trials.map((t) =>
    protocol.trials.findIndex((p) => p.id === t.trial),
  );
  const unresponsive = presented
    .filter((index) => index >= 0 && protocol.trials[index]?.control !== 'self')
    .map((index) => {
      const trial = protocol.trials[index];
      return trial?.control === 'external'
        ? `Trial ${index + 1} replayed your own inputs from trial ${protocol.trials.findIndex((p) => p.id === trial.yokedFrom) + 1}, so it didn't respond to what you did.`
        : `Trial ${index + 1} didn't respond to input.`;
    });
  lines.push(...unresponsive);
  lines.push(
    'Your data is on this device only. You can export it, or delete it, from here.',
  );
  return lines;
}
