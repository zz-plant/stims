/**
 * The study export (#1793): the preview is the saved file byte for byte,
 * it carries records rather than media, and delete all leaves nothing.
 */
import { describe, expect, test } from 'bun:test';
import {
  buildStudyExport,
  deleteStudyData,
  type ExportEnvironment,
  exportFileBytes,
  RESEARCH_EXPORT_SCHEMA,
} from '../../src/js/milkdrop/research-export.ts';
import {
  parseResearchProtocol,
  type ResearchProtocol,
  type ResearchSessionData,
  startResearchSession,
} from '../../src/js/milkdrop/research-protocol.ts';
import {
  createResearchStore,
  type ResearchBackend,
} from '../../src/js/milkdrop/research-store.ts';
import {
  parseStimulusSet,
  stimulusRecordId,
  stimulusSetId,
} from '../../src/js/milkdrop/stimulus-record.ts';
import { readyStimulusSet } from '../stimulus-fixtures.ts';

const set = readyStimulusSet();
const [first, second] = set.stimuli.map(stimulusRecordId) as [string, string];
const environment: ExportEnvironment = {
  device: 'desktop',
  orientation: 'landscape',
};

function protocol(): ResearchProtocol {
  const parsed = parseResearchProtocol({
    version: 1,
    id: 'drift-comfort',
    title: 'Two drifts',
    setId: stimulusSetId(set),
    consent: {
      purpose: 'How two slow drifts feel to watch.',
      recorded: ['Your answers'],
      unresponsiveTrials: 'One trial replays your own earlier inputs.',
    },
    exposureMs: 20_000,
    questions: [
      {
        id: 'comfort',
        kind: 'scale',
        prompt: 'How comfortable was that?',
        low: 'Not at all',
        high: 'Very',
        points: 7,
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
  });
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
  return parsed.protocol;
}

function mapBackend() {
  const map = new Map<string, string>();
  const backend: ResearchBackend = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
  return { map, backend };
}

/** Runs a session: answers trial 1, skips 2, uses Freeze, stops in 3. */
function runSession() {
  let clock = 0;
  const { map, backend } = mapBackend();
  const store = createResearchStore(backend);
  const started = startResearchSession({
    protocol: protocol(),
    set,
    store,
    now: () => clock,
    isoNow: () => '2026-12-03T15:42:17.123Z',
    randomBytes: (bytes) => bytes.fill(3),
  });
  if (!started.ok) throw new Error(started.problems.join('\n'));
  const { session } = started;
  session.consent(true);
  clock += 20_000;
  session.exposureEnded();
  clock += 1_500;
  session.answer(5);
  clock += 3_000;
  session.skip();
  clock += 4_000;
  session.comfort('freeze', true);
  session.stop();
  const data = session.data() as ResearchSessionData;
  return { data, store, map };
}

function lines(text: string) {
  return text
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('study export', () => {
  test('the session file holds the study, each trial, comfort events and matched values', () => {
    const { data } = runSession();
    const built = buildStudyExport({
      protocol: protocol(),
      set,
      data,
      environment,
    });
    if (!built.ok) throw new Error(built.problem);
    const [session, setFile, schema] = built.export.files;
    expect(session?.name).toBe(`drift-comfort-${data.participant}.jsonl`);
    expect(setFile?.name).toBe(`${stimulusSetId(set)}.json`);
    expect(schema?.name).toBe('stims-study-export-v1.schema.json');

    const rows = lines(session?.text ?? '');
    expect(rows.map((r) => r.type)).toEqual([
      'study',
      'trial',
      'trial',
      'trial',
      'comfort',
      'matched',
    ]);
    expect(rows[0]).toMatchObject({
      version: 1,
      participant: data.participant,
      consentedOn: '2026-12-03',
      ended: 'stopped',
      manipulated: set.manipulated,
      environment,
    });
    expect(rows[1]).toMatchObject({
      order: 1,
      level: 'seed 1',
      status: 'complete',
      responses: [{ question: 'comfort', value: 5, atMs: 21_500 }],
      exposedMs: 20_000,
    });
    expect(rows.slice(1, 4).map((r) => r.status)).toEqual([
      'complete',
      'skipped',
      'stopped',
    ]);
    expect(rows[3]).toMatchObject({ control: 'external', yokedFrom: 't1' });
    expect(rows[4]).toEqual({
      type: 'comfort',
      control: 'freeze',
      value: true,
      trial: 't3',
      atMs: 4_000,
    });
    expect(rows[5]).toMatchObject({
      dimension: 'flowMagnitude',
      withinTolerance: true,
    });
    expect(Object.keys(RESEARCH_EXPORT_SCHEMA.lines)).toEqual([
      'study',
      'trial',
      'comfort',
      'matched',
    ]);
  });

  test('the preview is the saved file, byte for byte', () => {
    const { data } = runSession();
    const built = buildStudyExport({
      protocol: protocol(),
      set,
      data,
      environment,
    });
    if (!built.ok) throw new Error(built.problem);
    for (const file of built.export.files) {
      const saved = exportFileBytes(file);
      expect(new TextDecoder().decode(saved)).toBe(file.text);
      expect(saved.byteLength).toBe(Buffer.byteLength(file.text, 'utf8'));
    }
  });

  test('the set file re-parses to the same set, so stimuli can be re-rendered', () => {
    const { data } = runSession();
    const built = buildStudyExport({
      protocol: protocol(),
      set,
      data,
      environment,
    });
    if (!built.ok) throw new Error(built.problem);
    const parsed = parseStimulusSet(
      JSON.parse(built.export.files[1]?.text ?? ''),
    );
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    expect(stimulusSetId(parsed.value)).toBe(stimulusSetId(set));
  });

  test('no audio, frames, clock times or identifiers beyond the participant code', () => {
    const { data } = runSession();
    const built = buildStudyExport({
      protocol: protocol(),
      set,
      data,
      environment: {
        device: 'laptop',
        orientation: 'landscape',
        userAgent: 'Mozilla/5.0',
      } as unknown as ExportEnvironment,
    });
    if (!built.ok) throw new Error(built.problem);
    const session = built.export.files[0]?.text ?? '';
    const study = lines(session)[0];
    expect(study?.environment).toEqual({
      device: 'unknown',
      orientation: 'landscape',
    });
    expect(session).not.toContain('Mozilla');
    expect(session).not.toContain('15:42');
    expect(session).not.toMatch(/data:|base64|"frames"|"pixels"/u);
    for (const file of built.export.files) {
      // No long runs of encoded bytes anywhere: media would show up as one.
      expect(file.text).not.toMatch(/[A-Za-z0-9+/]{200,}/u);
      expect(file.text).not.toMatch(/userAgent|deviceId|accountId|email/iu);
    }
  });

  test('data from another study is refused', () => {
    const { data } = runSession();
    const built = buildStudyExport({
      protocol: protocol(),
      set,
      data: { ...data, protocol: 'other-study' },
      environment,
    });
    expect(built.ok).toBe(false);
  });

  test('delete all leaves nothing of the study on the device', () => {
    const { store, map } = runSession();
    expect(map.size).toBe(1);
    deleteStudyData(store, 'drift-comfort');
    expect(map.size).toBe(0);
    expect(store.load('drift-comfort')).toBeNull();
  });
});
