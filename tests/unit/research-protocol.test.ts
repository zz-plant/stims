/**
 * The voluntary protocol runner (#1793): stop, skip and withdraw work from
 * every screen, nothing unfinished is filed as complete, and comfort
 * controls are logged without ever being refused.
 */
import { describe, expect, test } from 'bun:test';
import {
  consentLines,
  createParticipantCode,
  debriefLines,
  parseResearchProtocol,
  type ResearchProtocol,
  type ResearchSession,
  type Screen,
  startResearchSession,
} from '../../src/js/milkdrop/research-protocol.ts';
import {
  createResearchStore,
  type ResearchBackend,
  type ResearchStore,
} from '../../src/js/milkdrop/research-store.ts';
import {
  type StimulusSet,
  stimulusRecordId,
  stimulusSetId,
} from '../../src/js/milkdrop/stimulus-record.ts';
import { readyStimulus, readyStimulusSet } from '../stimulus-fixtures.ts';

const set = readyStimulusSet();
const [first, second] = set.stimuli.map(stimulusRecordId) as [string, string];

function mapBackend(): ResearchBackend & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
}

function rawProtocol(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    id: 'drift-comfort',
    title: 'Two drifts',
    setId: stimulusSetId(set),
    consent: {
      purpose: 'How two slow drifts feel to watch.',
      recorded: ['Your answers', 'When you skip or stop'],
      unresponsiveTrials:
        "One trial replays your own earlier inputs, so it won't respond to you.",
    },
    exposureMs: 20_000,
    questions: [
      {
        id: 'absorbed',
        kind: 'scale',
        prompt: 'How absorbed are you right now?',
        low: 'Not at all',
        high: 'Completely',
        points: 5,
        timing: 'during',
      },
      {
        id: 'comfort',
        kind: 'scale',
        prompt: 'How comfortable was that?',
        low: 'Not at all',
        high: 'Very',
        points: 7,
        timing: 'after',
      },
      {
        id: 'again',
        kind: 'scale',
        prompt: 'Would you like to see it again?',
        low: 'No',
        high: 'Yes',
        points: 5,
        timing: 'after',
      },
    ],
    trials: [
      { id: 't1', condition: 'first', stimuli: [first], control: 'self' },
      { id: 't2', condition: 'second', stimuli: [second], control: 'self' },
      {
        id: 't3',
        condition: 'first',
        stimuli: [first],
        control: 'external',
        yokedFrom: 't1',
      },
    ],
    ...overrides,
  };
}

function protocol(overrides: Record<string, unknown> = {}): ResearchProtocol {
  const parsed = parseResearchProtocol(rawProtocol(overrides));
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
  return parsed.protocol;
}

function start(options: { set?: StimulusSet; store?: ResearchStore } = {}): {
  session: ResearchSession;
  store: ResearchStore;
  tick: (ms: number) => void;
} {
  let clock = 0;
  const store = options.store ?? createResearchStore(mapBackend());
  const started = startResearchSession({
    protocol: protocol(),
    set: options.set ?? set,
    store,
    now: () => clock,
    isoNow: () => '2026-12-03T15:00:00.000Z',
    randomBytes: (bytes) => bytes.fill(7),
  });
  if (!started.ok) throw new Error(started.problems.join('\n'));
  return {
    session: started.session,
    store,
    tick: (ms) => {
      clock += ms;
    },
  };
}

/** Each distinct screen a session reaches, with how to get there. */
const ROUTES: Array<{ name: string; go: (s: ResearchSession) => void }> = [
  { name: 'consent', go: () => {} },
  { name: 'presenting with a during-question', go: (s) => s.consent(true) },
  {
    name: 'presenting with no question',
    go: (s) => {
      s.consent(true);
      s.answer(3);
    },
  },
  {
    name: 'an after-question',
    go: (s) => {
      s.consent(true);
      s.answer(3);
      s.exposureEnded();
    },
  },
  {
    name: 'the second after-question',
    go: (s) => {
      s.consent(true);
      s.answer(3);
      s.exposureEnded();
      s.answer(6);
    },
  },
  {
    name: 'the second trial',
    go: (s) => {
      s.consent(true);
      s.answer(3);
      s.exposureEnded();
      s.answer(6);
      s.answer(4);
    },
  },
  {
    name: 'the debrief',
    go: (s) => {
      s.consent(true);
      for (let i = 0; i < 3; i += 1) s.skip();
    },
  },
];

const screenKind = (screen: Screen) =>
  screen.kind === 'presenting'
    ? `presenting:${screen.question === null ? 'none' : 'question'}`
    : screen.kind;

describe('protocol format', () => {
  test('a valid protocol parses and survives JSON', () => {
    const parsed = parseResearchProtocol(
      JSON.parse(JSON.stringify(rawProtocol())),
    );
    expect(parsed.ok).toBe(true);
  });

  test('a protocol can carry no setting for Reduce flashing or any comfort control', () => {
    const parsed = parseResearchProtocol(
      rawProtocol({ reduceFlashing: false }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.join(' ')).toContain('reduceFlashing');
  });

  test('a trial that ignores input must be disclosed at consent', () => {
    const raw = rawProtocol();
    const consent = { ...raw.consent } as Record<string, unknown>;
    delete consent.unresponsiveTrials;
    const parsed = parseResearchProtocol({ ...raw, consent });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.join(' ')).toContain("won't respond");
  });

  test('an external trial must replay an earlier self trial of the same stimulus', () => {
    const later = parseResearchProtocol(
      rawProtocol({
        trials: [
          {
            id: 't0',
            condition: 'first',
            stimuli: [first],
            control: 'external',
            yokedFrom: 't1',
          },
          { id: 't1', condition: 'first', stimuli: [first], control: 'self' },
        ],
      }),
    );
    expect(later.ok).toBe(false);
    const other = parseResearchProtocol(
      rawProtocol({
        trials: [
          { id: 't1', condition: 'first', stimuli: [first], control: 'self' },
          {
            id: 't2',
            condition: 'second',
            stimuli: [second],
            control: 'external',
            yokedFrom: 't1',
          },
        ],
      }),
    );
    expect(other.ok).toBe(false);
  });

  test('a pairwise question needs two-stimulus trials, and only then', () => {
    const parsed = parseResearchProtocol(
      rawProtocol({
        questions: [
          {
            id: 'prefer',
            kind: 'pairwise',
            prompt: 'Which felt better?',
            timing: 'after',
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(false);
  });

  test('an unknown version fails clearly', () => {
    const parsed = parseResearchProtocol(rawProtocol({ version: 2 }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors[0]).toContain("can't read");
  });
});

describe('starting a session', () => {
  test('a set that is not ready cannot be started', () => {
    const unaudited = { ...readyStimulus(2), evidence: [] };
    const notReady = readyStimulusSet([readyStimulus(1), unaudited]);
    const started = startResearchSession({
      protocol: { ...protocol(), setId: stimulusSetId(notReady) },
      set: notReady,
      store: createResearchStore(null),
      now: () => 0,
    });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.problems[0]).toContain("isn't ready");
  });

  test('a protocol written for another set cannot be started', () => {
    const changed = { ...set, title: 'Changed' };
    const started = startResearchSession({
      protocol: protocol(),
      set: changed,
      store: createResearchStore(null),
      now: () => 0,
    });
    expect(started.ok).toBe(false);
  });

  test('consent names the ceiling and the trials that ignore input, and promises nothing', () => {
    const lines = consentLines(protocol(), set);
    expect(lines.join('\n')).toContain('70% of full brightness');
    expect(lines.join('\n')).toContain("won't respond to you");
    expect(lines.join('\n')).not.toMatch(/help|benefit|improve|therap/iu);
  });

  test('declining consent ends the session and stores nothing', () => {
    const backend = mapBackend();
    const { session } = start({ store: createResearchStore(backend) });
    session.consent(false);
    expect(session.screen()).toEqual({ kind: 'ended', reason: 'declined' });
    expect(session.data()).toBeNull();
    expect(backend.map.size).toBe(0);
  });
});

describe('the participant leads', () => {
  test('every route reaches a different screen', () => {
    const kinds = ROUTES.map(({ go }) => {
      const { session } = start();
      go(session);
      return `${screenKind(session.screen())}`;
    });
    expect(kinds).toEqual([
      'consent',
      'presenting:question',
      'presenting:none',
      'question',
      'question',
      'presenting:question',
      'debrief',
    ]);
  });

  for (const route of ROUTES) {
    test(`stop from ${route.name} ends at once and files nothing unfinished as complete`, () => {
      const { session, store } = start();
      route.go(session);
      const before =
        session.data()?.trials.filter((t) => t.status === 'complete').length ??
        0;
      session.stop();
      expect(session.screen()).toEqual({ kind: 'ended', reason: 'stopped' });
      const data = session.data();
      const complete =
        data?.trials.filter((t) => t.status === 'complete').length ?? 0;
      expect(complete).toBe(before);
      for (const trial of data?.trials ?? []) {
        if (trial.status === 'complete') {
          expect(trial.responses.length).toBe(3);
        }
      }
      expect(store.load('drift-comfort')).toEqual(data ?? null);
    });

    test(`skip from ${route.name} never files a trial as complete`, () => {
      const { session } = start();
      route.go(session);
      const before =
        session.data()?.trials.filter((t) => t.status === 'complete').length ??
        0;
      session.skip();
      const after = session.data()?.trials ?? [];
      expect(after.filter((t) => t.status === 'complete').length).toBe(before);
    });

    test(`withdraw from ${route.name} leaves the store empty`, () => {
      const backend = mapBackend();
      const { session, store } = start({ store: createResearchStore(backend) });
      route.go(session);
      session.comfort('freeze', true);
      session.withdraw();
      expect(session.screen()).toEqual({ kind: 'ended', reason: 'withdrawn' });
      expect(session.data()).toBeNull();
      expect(store.studies()).toEqual([]);
      expect(backend.map.size).toBe(0);
    });

    test(`comfort controls work on ${route.name} and are logged, never refused`, () => {
      const { session } = start();
      route.go(session);
      const screen = session.screen();
      session.comfort('reduce-flashing', true);
      session.comfort('brightness-ceiling', 0.4);
      expect(session.screen()).toEqual(screen);
      const data = session.data();
      if (data) {
        expect(data.comfort.map((e) => e.control)).toEqual([
          'reduce-flashing',
          'brightness-ceiling',
        ]);
      }
    });
  }

  test('a skipped trial keeps what was answered, filed as skipped', () => {
    const { session } = start();
    session.consent(true);
    session.answer(2);
    session.skip();
    const [trial] = session.data()?.trials ?? [];
    expect(trial?.status).toBe('skipped');
    expect(trial?.responses.map((r) => r.question)).toEqual(['absorbed']);
    expect(session.screen()).toEqual({
      kind: 'presenting',
      trial: 1,
      question: 0,
    });
  });

  test('a full run records responses relative to onset, with exposure as context', () => {
    const { session, store, tick } = start();
    session.consent(true);
    for (let i = 0; i < 3; i += 1) {
      tick(5_000);
      session.answer(4);
      tick(15_000);
      session.comfort('freeze', i === 1);
      session.exposureEnded();
      tick(2_000);
      session.answer(6);
      session.answer(2);
    }
    expect(session.screen()).toEqual({ kind: 'debrief' });
    session.finish();
    const data = session.data();
    expect(data?.ended).toBe('completed');
    expect(data?.participant).toBe(createParticipantCode((b) => b.fill(7)));
    expect(data?.trials.map((t) => t.status)).toEqual([
      'complete',
      'complete',
      'complete',
    ]);
    expect(data?.trials[0]?.responses).toEqual([
      { question: 'absorbed', value: 4, atMs: 5_000 },
      { question: 'comfort', value: 6, atMs: 22_000 },
      { question: 'again', value: 2, atMs: 22_000 },
    ]);
    expect(data?.trials[0]?.exposedMs).toBe(20_000);
    expect(data?.comfort[1]).toEqual({
      control: 'freeze',
      value: true,
      atMs: 20_000,
      trial: 't2',
    });
    expect(store.load('drift-comfort')).toEqual(data);
  });

  test('answers outside the scale are ignored', () => {
    const { session } = start();
    session.consent(true);
    session.answer(9);
    session.answer(2.5);
    expect(session.data()?.trials).toEqual([]);
    expect(session.screen()).toEqual({
      kind: 'presenting',
      trial: 0,
      question: 0,
    });
  });

  test('the debrief says which trial replayed the participant’s own inputs', () => {
    const { session } = start();
    session.consent(true);
    for (let i = 0; i < 3; i += 1) session.skip();
    const data = session.data();
    if (!data) throw new Error('no data');
    const lines = debriefLines(protocol(), data).join('\n');
    expect(lines).toContain('Trial 3 replayed your own inputs from trial 1');
    expect(lines).toContain('You answered 0 of 3 trials');
  });

  test('a store that refuses writes leaves the session running and says so', () => {
    const backend = mapBackend();
    backend.setItem = () => {
      const error = new Error('full');
      error.name = 'QuotaExceededError';
      throw error;
    };
    const { session } = start({ store: createResearchStore(backend) });
    session.consent(true);
    expect(session.lastWrite()).toEqual({ persisted: false, reason: 'quota' });
    session.answer(3);
    session.exposureEnded();
    expect(session.screen().kind).toBe('question');
  });

  test('participant codes are random per study and carry no other data', () => {
    const a = createParticipantCode((b) => b.fill(1));
    const b = createParticipantCode((bytes) => bytes.fill(2));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^p-[a-z2-9]{10}$/u);
    expect(createParticipantCode()).not.toBe(createParticipantCode());
  });
});
