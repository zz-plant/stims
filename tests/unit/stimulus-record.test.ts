/**
 * Stimulus records and sets (#1793): strict parsing, content ids, and the
 * readiness gate a set passes before any protocol may present it.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CharacterizeOptions,
  characterizeCapture,
} from '../../src/js/core/perceptual-evidence.ts';
import type { PerceptualCapture } from '../../src/js/core/perceptual-metrics.ts';
import {
  createExperienceManifest,
  type ExperienceManifest,
} from '../../src/js/milkdrop/experience-manifest.ts';
import { findReferenceExperience } from '../../src/js/milkdrop/reference-experiences.ts';
import {
  canonicalJson,
  checkStimulusSetReadiness,
  parseStimulusRecord,
  parseStimulusSet,
  STIMULUS_RECORD_VERSION,
  type StimulusRecord,
  type StimulusSet,
  stimulusRecordId,
  stimulusSetId,
} from '../../src/js/milkdrop/stimulus-record.ts';

const SCENE = 'stims-liquid-light';
const experience = findReferenceExperience(SCENE);
if (!experience) throw new Error('missing reference experience');
const source = readFileSync(
  join(import.meta.dir, `../../public/milkdrop-presets/${SCENE}.milk`),
  'utf8',
);

function manifest(seed: number, speed: number): ExperienceManifest {
  const made = createExperienceManifest({
    id: `trial-${seed}`,
    experience: experience as NonNullable<typeof experience>,
    source,
    driver: 'autonomous',
    seed,
    parameters: { speed },
    constraints: { maxBrightness: 0.6 },
  });
  if (!made.ok) throw new Error(made.errors.join('\n'));
  return made.manifest;
}

const SIZE = 48;

/** A smooth texture drifting right at `speed` frame widths per second. */
function drift(fps: number, seconds: number, speed: number): PerceptualCapture {
  const deltaMs = 1000 / fps;
  const frames: Uint8ClampedArray[] = [];
  for (let f = 0; f < Math.round(fps * seconds); f += 1) {
    const t = f / fps;
    const frame = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const u = x - speed * SIZE * t;
        const v = Math.round(
          255 *
            (0.5 +
              0.2 * Math.sin((2 * Math.PI * u) / 17) +
              0.2 * Math.sin((2 * Math.PI * y) / 13 + 0.7)),
        );
        const i = (y * SIZE + x) * 4;
        frame[i] = v;
        frame[i + 1] = v;
        frame[i + 2] = v;
        frame[i + 3] = 255;
      }
    }
    frames.push(frame);
  }
  return { width: SIZE, height: SIZE, deltaMs, frames };
}

function evidence(
  m: ExperienceManifest,
  fps: number,
  speed: number,
  overrides: Partial<CharacterizeOptions> = {},
) {
  return characterizeCapture({
    capture: drift(fps, 1, speed),
    subject: { presetId: m.source.id, sourceRevision: m.source.revision },
    scenario: { driver: 'autonomous', seed: m.seed, audio: 'none' },
    renderer: 'fixture',
    warmupSeconds: 0,
    governor: 'off',
    measuredAt: '2026-12-03T12:00:00.000Z',
    ...overrides,
  });
}

function record(seed: number, speed: number, audited = true): StimulusRecord {
  const m = manifest(seed, 0.5);
  return {
    version: STIMULUS_RECORD_VERSION,
    manifest: m,
    toolchain: { engine: 'test-engine', compiler: 'test-compiler' },
    audio: { kind: 'none' },
    inputs: [
      { atMs: 0, kind: 'control', via: 'dial', target: 'speed', value: 0.5 },
      { atMs: 250, kind: 'pointer', x: 0.25, y: 0.75, down: true },
    ],
    renderer: {
      requested: 'webgpu',
      used: 'webgl',
      width: 1280,
      height: 720,
      devicePixelRatio: 2,
      quality: 1,
    },
    timing: { stepMs: 1000 / 60, frameCount: 60 },
    evidence: audited ? [evidence(m, 60, speed), evidence(m, 30, speed)] : [],
  };
}

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

function set(
  stimuli: StimulusRecord[],
  overrides: Partial<StimulusSet> = {},
): StimulusSet {
  const [a, b] = stimuli as [StimulusRecord, StimulusRecord];
  return {
    version: 1,
    id: 'drift-versus-drift',
    title: 'Two drifts',
    manipulated: 'Which seed the scene starts from',
    matched: [
      {
        dimension: 'flowMagnitude',
        tolerance: { kind: 'relative', value: 0.05 },
      },
    ],
    ceiling: { maxBrightness: 0.7 },
    stimuli,
    conditions: [
      {
        id: 'first',
        label: 'First',
        level: 'seed 1',
        stimuli: [stimulusRecordId(a)],
      },
      {
        id: 'second',
        label: 'Second',
        level: 'seed 2',
        stimuli: [stimulusRecordId(b)],
      },
    ],
    ...overrides,
  };
}

const matchedPair = () => [record(1, 0.1), record(2, 0.1)];

describe('stimulus records', () => {
  test('round-trip through JSON unchanged, with a stable content id', () => {
    const original = record(1, 0.1);
    const parsed = parseStimulusRecord(roundTrip(original));
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    expect(parsed.value).toEqual(original);
    expect(stimulusRecordId(parsed.value)).toBe(stimulusRecordId(original));
    expect(stimulusRecordId(original)).toMatch(/^stim-[0-9a-f]{16}$/);
  });

  test('the id names the content: any change gives a new id', () => {
    const a = record(1, 0.1, false);
    const b = record(2, 0.1, false);
    expect(stimulusRecordId(a)).not.toBe(stimulusRecordId(b));
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }),
    );
  });

  test('an unknown format version fails with a plain reason', () => {
    const raw = { ...(roundTrip(record(1, 0.1, false)) as object), version: 2 };
    const parsed = parseStimulusRecord(raw);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.errors[0]).toContain('reads version 1');
  });

  test('refuses raw audio, unknown fields and undeclared controls', () => {
    const base = roundTrip(record(1, 0.1, false)) as Record<string, unknown>;
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...base, audio: { kind: 'microphone' } }, 'audio.kind'],
      [{ ...base, participant: 'someone' }, 'unknown fields'],
      [
        {
          ...base,
          inputs: [
            { atMs: 0, kind: 'control', via: 'dial', target: 'warp', value: 1 },
          ],
        },
        'declared control',
      ],
      [
        {
          ...base,
          inputs: [
            { atMs: 500, kind: 'pointer', x: 0.5, y: 0.5, down: false },
            { atMs: 100, kind: 'pointer', x: 0.5, y: 0.5, down: true },
          ],
        },
        'earlier than',
      ],
      [
        {
          ...base,
          inputs: [{ atMs: 5000, kind: 'pointer', x: 0.5, y: 0.5, down: true }],
        },
        'after the stimulus ends',
      ],
    ];
    for (const [raw, reason] of cases) {
      const parsed = parseStimulusRecord(raw);
      expect(parsed.ok).toBe(false);
      expect(!parsed.ok && parsed.errors.join(' ')).toContain(reason);
    }
  });

  test('refuses evidence measured on a different seed', () => {
    const own = record(1, 0.1);
    const other = record(9, 0.1);
    const raw = roundTrip({ ...own, evidence: other.evidence });
    const parsed = parseStimulusRecord(raw);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.errors.join(' ')).toContain('different scene');
  });
});

describe('stimulus sets', () => {
  test('round-trip through JSON, and any changed record changes the set id', () => {
    const original = set(matchedPair());
    const parsed = parseStimulusSet(roundTrip(original));
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    expect(parsed.value).toEqual(original);
    const changed = set([record(1, 0.1), record(3, 0.1)]);
    expect(stimulusSetId(changed)).not.toBe(stimulusSetId(original));
  });

  test('a condition naming a stimulus the set lacks is refused', () => {
    const original = set(matchedPair());
    const raw = roundTrip({
      ...original,
      conditions: [
        ...original.conditions,
        { id: 'ghost', label: 'Ghost', level: 'none', stimuli: ['stim-0000'] },
      ],
    });
    const parsed = parseStimulusSet(raw);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.errors.join(' ')).toContain("doesn't hold");
  });
});

describe('readiness', () => {
  test('a measured, matched, calm set is ready, and reports what it matched', () => {
    const readiness = checkStimulusSetReadiness(set(matchedPair()));
    expect(readiness.problems).toEqual([]);
    expect(readiness.ready).toBe(true);
    expect(readiness.matched[0]?.withinTolerance).toBe(true);
    expect(readiness.matched[0]?.byCondition.first).toBeGreaterThan(0);
  });

  test('an unmeasured stimulus is excluded, never assumed calm', () => {
    const readiness = checkStimulusSetReadiness(
      set([record(1, 0.1), record(2, 0.1, false)]),
    );
    expect(readiness.ready).toBe(false);
    expect(readiness.problems.join(' ')).toContain('no flash audit');
    expect(readiness.problems.join(' ')).toContain("isn't measured");
  });

  test('needs an audit at both 60 and 30 fps', () => {
    const [a, b] = matchedPair() as [StimulusRecord, StimulusRecord];
    b.evidence = b.evidence.slice(0, 1);
    const readiness = checkStimulusSetReadiness(set([a, b]));
    expect(readiness.ready).toBe(false);
    expect(readiness.problems.join(' ')).toContain('at 30 fps');
  });

  test('mitigated output never counts as an audit', () => {
    const [a, b] = matchedPair() as [StimulusRecord, StimulusRecord];
    b.evidence = b.evidence.map((e) => ({
      ...e,
      flash: { ...e.flash, governor: 'on' as const },
    }));
    const readiness = checkStimulusSetReadiness(set([a, b]));
    expect(readiness.ready).toBe(false);
    expect(readiness.problems.join(' ')).toContain('no flash audit');
  });

  test('a stimulus rated high flash risk blocks the set', () => {
    const [a, b] = matchedPair() as [StimulusRecord, StimulusRecord];
    b.evidence = b.evidence.map((e) => ({
      ...e,
      flash: { ...e.flash, riskLevel: 'high' as const },
    }));
    const readiness = checkStimulusSetReadiness(set([a, b]));
    expect(readiness.ready).toBe(false);
    expect(readiness.problems.join(' ')).toContain('high flash risk');
  });

  test('conditions that differ on a matched property are not ready', () => {
    const readiness = checkStimulusSetReadiness(
      set([record(1, 0.1), record(2, 0.3)]),
    );
    expect(readiness.ready).toBe(false);
    expect(readiness.matched[0]?.withinTolerance).toBe(false);
    expect(readiness.problems.join(' ')).toContain('over the tolerance');
  });

  test('a stimulus brighter than the set ceiling is not ready', () => {
    const readiness = checkStimulusSetReadiness(
      set(matchedPair(), { ceiling: { maxBrightness: 0.5 } }),
    );
    expect(readiness.ready).toBe(false);
    expect(readiness.problems.join(' ')).toContain("set's ceiling");
  });
});
