/**
 * lab:stimulus-verify (#1793): re-rendering a stimulus set through the VM
 * and failing when its state digests or its matched properties drift.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseStimulusDigests,
  renderStimulus,
  verifyStimulusSet,
} from '../../scripts/lab-stimulus-verify.ts';
import type { StimulusRecord } from '../../src/js/milkdrop/stimulus-record.ts';
import { readyStimulus, readyStimulusSet } from '../stimulus-fixtures.ts';

const SCENE = 'stims-liquid-light';
const SOURCE = readFileSync(
  join(import.meta.dir, `../../public/milkdrop-presets/${SCENE}.milk`),
  'utf8',
);
const readSource = (id: string) => (id === SCENE ? SOURCE : null);

function withInputs(
  record: StimulusRecord,
  inputs: StimulusRecord['inputs'],
): StimulusRecord {
  return { ...record, inputs };
}

function digestsOf(record: StimulusRecord): string[] {
  const result = renderStimulus(record, SOURCE);
  if (!result.ok) throw new Error(result.reason);
  return result.digests;
}

describe('renderStimulus', () => {
  test('digests one frame per step of the record', () => {
    expect(digestsOf(readyStimulus(1))).toHaveLength(60);
  });

  test('a replayed control trace gives the same digests (H3)', () => {
    const trace: StimulusRecord['inputs'] = [
      { atMs: 0, kind: 'control', via: 'dial', target: 'speed', value: 0.5 },
      { atMs: 400, kind: 'control', via: 'dial', target: 'speed', value: 1.5 },
    ];
    const self = withInputs(readyStimulus(1), trace);
    const external = withInputs(readyStimulus(1), structuredClone(trace));
    expect(digestsOf(external)).toEqual(digestsOf(self));
  });

  test('a control change moves the state from the frame it lands on', () => {
    const base = readyStimulus(1);
    const turned = withInputs(base, [
      ...base.inputs,
      { atMs: 500, kind: 'control', via: 'dial', target: 'speed', value: 1.5 },
    ]);
    const a = digestsOf(base);
    const b = digestsOf(turned);
    const first = a.findIndex((digest, frame) => digest !== b[frame]);
    // 500 ms at 60 fps is frame 30.
    expect(first).toBe(30);
  });

  test('refuses a scene whose source has changed', () => {
    const result = renderStimulus(readyStimulus(1), `${SOURCE}\n// edited`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('different revision');
  });

  test('refuses audio it has no copy of, and specs it cannot read', () => {
    const clip = renderStimulus(
      {
        ...readyStimulus(1),
        audio: { kind: 'clip', hash: 'fnv1a64-0123456789abcdef' },
      },
      SOURCE,
    );
    expect(clip.ok).toBe(false);
    const garbled = renderStimulus(
      { ...readyStimulus(1), audio: { kind: 'synthetic', spec: 'loud' } },
      SOURCE,
    );
    expect(garbled.ok).toBe(false);
  });

  test('renders a synthetic spec that synthetic-stimulus.ts reads', () => {
    const ramp = renderStimulus(
      {
        ...readyStimulus(1),
        audio: {
          kind: 'synthetic',
          spec: JSON.stringify({ type: 'ramp', from: 0, to: 1 }),
        },
      },
      SOURCE,
    );
    expect(ramp.ok).toBe(true);
  });
});

describe('verifyStimulusSet', () => {
  test('a set verifies against the digests it recorded', () => {
    const set = readyStimulusSet();
    const recorded = verifyStimulusSet(set, readSource);
    expect(recorded.ok).toBe(true);
    const again = verifyStimulusSet(set, readSource, recorded.digests);
    expect(again.ok).toBe(true);
    expect(again.stimuli.every((s) => s.ok)).toBe(true);
  });

  test('names the first frame whose state digest drifted', () => {
    const set = readyStimulusSet();
    const { digests } = verifyStimulusSet(set, readSource);
    const [id] = Object.keys(digests.stimuli) as [string];
    const entry = digests.stimuli[id] as { backend: string; digests: string[] };
    entry.digests[17] = '00000000';
    const verdict = verifyStimulusSet(set, readSource, digests);
    expect(verdict.ok).toBe(false);
    const failed = verdict.stimuli.find((s) => s.id === id);
    expect(failed?.ok).toBe(false);
    expect(failed?.detail).toContain('frame 17');
  });

  test('refuses digests recorded on another backend', () => {
    const set = readyStimulusSet();
    const { digests } = verifyStimulusSet(set, readSource);
    for (const entry of Object.values(digests.stimuli))
      entry.backend = 'webgpu';
    const verdict = verifyStimulusSet(set, readSource, digests);
    expect(verdict.stimuli.every((s) => !s.ok)).toBe(true);
  });

  test('refuses digests recorded for a different set', () => {
    const { digests } = verifyStimulusSet(readyStimulusSet(), readSource);
    const other = readyStimulusSet([readyStimulus(3), readyStimulus(4)]);
    const verdict = verifyStimulusSet(other, readSource, digests);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain('not this set');
  });

  test('fails when a matched property is outside its tolerance', () => {
    const set = readyStimulusSet([
      readyStimulus(1, 0.1),
      readyStimulus(2, 0.3),
    ]);
    const verdict = verifyStimulusSet(set, readSource);
    expect(verdict.stimuli.every((s) => s.ok)).toBe(true);
    expect(verdict.ok).toBe(false);
    expect(verdict.readiness.matched[0]?.withinTolerance).toBe(false);
  });

  test('fails when a scene is missing', () => {
    const verdict = verifyStimulusSet(readyStimulusSet(), () => null);
    expect(verdict.ok).toBe(false);
    expect(verdict.stimuli.every((s) => !s.ok)).toBe(true);
  });
});

describe('parseStimulusDigests', () => {
  test('reads what verify wrote and refuses anything else', () => {
    const { digests } = verifyStimulusSet(readyStimulusSet(), readSource);
    expect(parseStimulusDigests(JSON.stringify(digests))).toEqual(digests);
    expect(typeof parseStimulusDigests('{')).toBe('string');
    expect(typeof parseStimulusDigests('{"version":2}')).toBe('string');
  });
});
