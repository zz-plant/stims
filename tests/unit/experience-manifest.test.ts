/**
 * Portable experience manifests (#1790): the format, its validation, the
 * deterministic modulation evaluator and the ceilings a link can only
 * tighten.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, strToU8 } from 'fflate';
import {
  checkManifestSource,
  compareManifestParameters,
  createExperienceManifest,
  decodeExperienceManifest,
  type ExperienceManifest,
  encodeExperienceManifest,
  MANIFEST_TOKEN_PREFIX,
  MAX_MANIFEST_JSON_BYTES,
  MAX_MANIFEST_MODULATORS,
  type ManifestModulator,
  parseExperienceManifest,
  parseExperienceManifestJson,
  serializeExperienceManifest,
  sourceRevisionOf,
} from '../../src/js/milkdrop/experience-manifest.ts';
import {
  evaluateExperience,
  NO_CEILINGS,
  retuneModulator,
  shapeAt,
  tightenCeilings,
} from '../../src/js/milkdrop/experience-modulation.ts';
import {
  findReferenceExperience,
  type ReferenceExperience,
} from '../../src/js/milkdrop/reference-experiences.ts';

const PRESET_DIR = join(import.meta.dir, '../../public/milkdrop-presets');

function experienceFor(id: string): ReferenceExperience {
  const experience = findReferenceExperience(id);
  if (!experience) throw new Error(`missing ${id}`);
  return experience;
}

const garden = experienceFor('stims-harmonic-garden');
const gardenSource = readFileSync(
  join(PRESET_DIR, 'stims-harmonic-garden.milk'),
  'utf8',
);

function lfo(
  target: string,
  depth: number,
  hz = 0.05,
  shape: 'sine' | 'triangle' | 'drift' = 'sine',
  phase = 0,
): ManifestModulator {
  return { target, source: { kind: 'lfo', shape, hz, phase }, depth };
}

function gardenManifest(
  overrides: Partial<Parameters<typeof createExperienceManifest>[0]> = {},
): ExperienceManifest {
  const result = createExperienceManifest({
    id: 'evening-garden',
    title: 'Evening garden',
    experience: garden,
    source: gardenSource,
    driver: 'autonomous',
    seed: 8421,
    parameters: { speed: 0.2, detail: 3, hue: 0.4 },
    modulators: [lfo('drift', 0.04, 0.032), lfo('hue', 0.1, 0.01, 'drift')],
    constraints: { maxBrightness: 0.6 },
    ...overrides,
  });
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result.manifest;
}

/** The manifest as plain JSON, for corrupting one field at a time. */
function rawGarden(): Record<string, unknown> {
  return JSON.parse(serializeExperienceManifest(gardenManifest()));
}

function errorsFor(raw: unknown): string[] {
  const result = parseExperienceManifest(raw);
  if (result.ok) throw new Error('expected a rejection');
  return result.errors;
}

describe('experience manifest format', () => {
  test('a configuration with controls and several modulators round-trips exactly', () => {
    const manifest = gardenManifest();
    const json = serializeExperienceManifest(manifest);
    const reparsed = parseExperienceManifestJson(json);
    expect(reparsed).toEqual({ ok: true, manifest });
    const token = encodeExperienceManifest(manifest);
    expect(token.startsWith(MANIFEST_TOKEN_PREFIX)).toBe(true);
    expect(token).toMatch(/^[A-Za-z0-9_~-]+$/u);
    expect(decodeExperienceManifest(token)).toEqual({ ok: true, manifest });
    // Serialisation is canonical: the same manifest, the same text.
    expect(
      serializeExperienceManifest(reparsed.ok ? reparsed.manifest : manifest),
    ).toBe(json);
  });

  test('the source revision is a content hash that ignores line endings', () => {
    const revision = sourceRevisionOf(gardenSource);
    expect(revision).toMatch(/^fnv1a64-[0-9a-f]{16}$/u);
    expect(sourceRevisionOf(gardenSource.replace(/\n/gu, '\r\n'))).toBe(
      revision,
    );
    expect(sourceRevisionOf(`${gardenSource}\n// edited`)).not.toBe(revision);
  });

  test('a restored configuration names a missing scene or a changed revision', () => {
    const manifest = gardenManifest();
    expect(checkManifestSource(manifest, gardenSource)).toEqual({ ok: true });
    const changed = checkManifestSource(
      manifest,
      gardenSource.replace('detail=4;', 'detail=5;'),
    );
    expect(changed).toMatchObject({ ok: false, reason: 'revision' });
    expect(checkManifestSource(manifest, null)).toMatchObject({
      ok: false,
      reason: 'missing',
    });
  });

  test('an unknown format version fails clearly instead of being guessed at', () => {
    expect(errorsFor({ ...rawGarden(), version: 2 })[0]).toContain(
      'format version 2',
    );
    const { version: _version, ...noVersion } = rawGarden();
    expect(errorsFor(noVersion)[0]).toContain('no format version');
  });

  test('invalid imports are rejected with a reason, not loaded half-way', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...rawGarden(), extra: true }, 'Unknown fields: extra'],
      [
        {
          ...rawGarden(),
          source: { id: 'not-a-scene', revision: sourceRevisionOf('x') },
        },
        'Unknown scene',
      ],
      [
        { ...rawGarden(), source: { id: garden.id, revision: 'latest' } },
        'content hash',
      ],
      [{ ...rawGarden(), parameters: { zoom: 2 } }, 'no control called "zoom"'],
      [
        { ...rawGarden(), parameters: { speed: 3 } },
        'Speed is 3, outside 0 to 1',
      ],
      [{ ...rawGarden(), parameters: { speed: Number.NaN } }, 'finite'],
      [{ ...rawGarden(), parameters: { detail: 2.5 } }, 'whole steps'],
      [{ ...rawGarden(), driver: 'audio' }, 'driver'],
      [{ ...rawGarden(), seed: -1 }, 'seed'],
      [{ ...rawGarden(), id: '../../etc' }, 'id must be'],
      [{ ...rawGarden(), renderer: 'native' }, 'renderer'],
      [{ ...rawGarden(), constraints: { maxBrightness: 2 } }, 'maxBrightness'],
    ];
    for (const [raw, message] of cases) {
      expect(errorsFor(raw).join(' ')).toContain(message);
    }
  });

  test('hostile values are refused with a reason, never thrown on', () => {
    const hostile = { toString: null };
    const raw = {
      ...rawGarden(),
      source: { id: hostile, revision: sourceRevisionOf('x') },
    };
    expect(errorsFor(raw).join(' ')).toContain('Unknown scene an object');
    const json = JSON.stringify(raw);
    expect(() => parseExperienceManifestJson(json)).not.toThrow();
    const modulated = {
      ...rawGarden(),
      modulators: [
        { target: 'hue', source: { kind: hostile }, depth: 0.1 },
        {
          target: 'hue',
          source: { kind: 'lfo', shape: hostile, hz: 0.1 },
          depth: 0.1,
        },
      ],
    };
    const errors = errorsFor(modulated).join(' ');
    expect(errors).toContain('slow oscillators only');
    expect(errors).toContain('smooth shapes');
  });

  test('modulators name declared smooth controls with slow, smooth shapes only', () => {
    const withModulator = (modulator: unknown) => ({
      ...rawGarden(),
      modulators: [modulator],
    });
    const cases: [unknown, string][] = [
      [lfo('zoom', 0.1), 'does not declare'],
      [lfo('symmetry', 1), 'whole steps'],
      [
        {
          target: 'hue',
          source: { kind: 'bio', channel: 'heartRate' },
          depth: 0.1,
        },
        'Body signals never drive',
      ],
      [
        { target: 'hue', source: { kind: 'audio', band: 'bass' }, depth: 0.1 },
        'slow oscillators only',
      ],
      [
        {
          target: 'hue',
          source: { kind: 'lfo', shape: 'square', hz: 0.1 },
          depth: 0.1,
        },
        'smooth shapes',
      ],
      [lfo('hue', 0.1, 4), 'rate between'],
      [lfo('hue', 5), 'depth no larger'],
      [lfo('hue', 0.1, 0.1, 'sine', 1), 'starting phase'],
      [{ ...lfo('hue', 0.1), code: 'q1=1' }, 'unknown fields'],
    ];
    for (const [modulator, message] of cases) {
      expect(errorsFor(withModulator(modulator)).join(' ')).toContain(message);
    }
    const tooMany = Array.from({ length: MAX_MANIFEST_MODULATORS + 1 }, () =>
      lfo('hue', 0.01),
    );
    expect(
      errorsFor({ ...rawGarden(), modulators: tooMany }).join(' '),
    ).toContain(`at most ${MAX_MANIFEST_MODULATORS}`);
  });

  test('oversized, damaged and foreign tokens are refused before parsing', () => {
    const huge = JSON.stringify({
      ...rawGarden(),
      title: 'x'.repeat(MAX_MANIFEST_JSON_BYTES),
    });
    expect(parseExperienceManifestJson(huge)).toMatchObject({ ok: false });
    // A small token that inflates far past the limit.
    const bomb = deflateSync(strToU8(' '.repeat(MAX_MANIFEST_JSON_BYTES * 50)));
    let binary = '';
    for (const byte of bomb) binary += String.fromCharCode(byte);
    const bombToken = `${MANIFEST_TOKEN_PREFIX}${btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')}`;
    expect(decodeExperienceManifest(bombToken)).toMatchObject({ ok: false });
    expect(
      decodeExperienceManifest(`${MANIFEST_TOKEN_PREFIX}@@@`),
    ).toMatchObject({ ok: false });
    expect(decodeExperienceManifest('s1~abc')).toMatchObject({ ok: false });
    expect(
      decodeExperienceManifest(`${MANIFEST_TOKEN_PREFIX}AAAA`),
    ).toMatchObject({ ok: false });
  });

  test('comparing two configurations lists the controls they disagree on', () => {
    const a = gardenManifest();
    const b = gardenManifest({
      id: 'b',
      parameters: { speed: 0.5, detail: 3, hue: 0.4 },
    });
    expect(compareManifestParameters(a, b)).toEqual([
      { variable: 'speed', label: 'Speed', a: 0.2, b: 0.5 },
    ]);
    expect(compareManifestParameters(a, a)).toEqual([]);
  });
});

describe('modulation on the session clock', () => {
  test('replay is exact: the same manifest and time give the same values', () => {
    const manifest = gardenManifest();
    const run = () =>
      Array.from(
        { length: 120 },
        (_, frame) => evaluateExperience(garden, manifest, frame / 60).values,
      );
    expect(run()).toEqual(run());
  });

  test('pausing the clock freezes every modulator', () => {
    const manifest = gardenManifest();
    // A paused clock reports the same time, so the values cannot move.
    expect(evaluateExperience(garden, manifest, 12.5)).toEqual(
      evaluateExperience(garden, manifest, 12.5),
    );
  });

  test('time zero is the declared initial state plus each modulator at its starting phase', () => {
    const manifest = gardenManifest({
      modulators: [lfo('drift', 0.04, 0.032)],
    });
    const { values } = evaluateExperience(garden, manifest, 0);
    expect(values.speed).toBe(0.2);
    expect(values.detail).toBe(3);
    // sin(0) = 0, so the drift modulator starts at the base value.
    expect(values.drift).toBe(
      garden.controls.find((c) => c.variable === 'drift')?.default ??
        Number.NaN,
    );
    // Every declared control is present, defaults filled in.
    expect(Object.keys(values).sort()).toEqual(
      garden.controls.map((c) => c.variable).sort(),
    );
  });

  test('every value stays inside its control bounds, even with full-range depth', () => {
    const manifest = gardenManifest({
      modulators: [
        lfo('hue', 1, 0.5),
        lfo('hue', 1, 0.37, 'triangle'),
        lfo('trail', 5.8, 0.2, 'drift'),
      ],
    });
    for (let frame = 0; frame < 600; frame += 1) {
      const { values } = evaluateExperience(garden, manifest, frame / 30);
      for (const control of garden.controls) {
        const value = values[control.variable] ?? Number.NaN;
        expect(value).toBeGreaterThanOrEqual(control.min);
        expect(value).toBeLessThanOrEqual(control.max);
      }
    }
  });

  test('no shape ever jumps: a tiny time step makes a tiny change', () => {
    for (const shape of ['sine', 'triangle', 'drift'] as const) {
      let previous = shapeAt(shape, 0, 7, 0);
      for (let i = 1; i <= 4000; i += 1) {
        const value = shapeAt(shape, i / 1000, 7, 0);
        expect(value).toBeGreaterThanOrEqual(-1);
        expect(value).toBeLessThanOrEqual(1);
        expect(Math.abs(value - previous)).toBeLessThan(0.03);
        previous = value;
      }
    }
  });

  test('drift is seeded: the seed picks the variation, and the same seed repeats it', () => {
    const at = (seed: number) =>
      Array.from({ length: 20 }, (_, i) => shapeAt('drift', i / 20, seed, 0));
    expect(at(1)).toEqual(at(1));
    expect(at(1)).not.toEqual(at(2));
  });

  test('changing a modulator rate keeps its phase, so the scene does not jump', () => {
    for (const shape of ['sine', 'triangle', 'drift'] as const) {
      const before = gardenManifest({
        modulators: [lfo('hue', 0.2, 0.05, shape, 0.3)],
      });
      const time = 37.3;
      const retuned = retuneModulator(
        before.modulators[0] as ManifestModulator,
        time,
        0.2,
      );
      expect(retuned.source.phase).toBeGreaterThanOrEqual(0);
      expect(retuned.source.phase).toBeLessThan(1);
      const after: ExperienceManifest = { ...before, modulators: [retuned] };
      expect(evaluateExperience(garden, after, time).values.hue).toBeCloseTo(
        evaluateExperience(garden, before, time).values.hue ?? Number.NaN,
        9,
      );
      // And it is still a valid manifest.
      expect(
        parseExperienceManifest(JSON.parse(serializeExperienceManifest(after)))
          .ok,
      ).toBe(true);
    }
  });
});

describe('ceilings', () => {
  test('a shared configuration can lower the brightness ceiling but never raise it', () => {
    expect(
      tightenCeilings(
        { maxBrightness: 0.4, reduceFlashing: false },
        { maxBrightness: 0.9 },
      ),
    ).toEqual({ maxBrightness: 0.4, reduceFlashing: false });
    expect(
      tightenCeilings(
        { maxBrightness: 0.8, reduceFlashing: false },
        { maxBrightness: 0.3 },
      ),
    ).toEqual({ maxBrightness: 0.3, reduceFlashing: false });
    expect(tightenCeilings(NO_CEILINGS, {})).toEqual(NO_CEILINGS);
  });

  test('a shared configuration can turn reduce flashing on but never off', () => {
    expect(
      tightenCeilings(
        { maxBrightness: null, reduceFlashing: true },
        { reduceFlashing: false },
      ).reduceFlashing,
    ).toBe(true);
    expect(
      tightenCeilings(NO_CEILINGS, { reduceFlashing: true }).reduceFlashing,
    ).toBe(true);
  });

  test('the brightness ceiling caps the scene, downstream of every modulator', () => {
    const manifest = gardenManifest({
      parameters: { luminance: 0.7 },
      modulators: [lfo('luminance', 0.6, 0.5)],
      constraints: {},
    });
    const ceilings = tightenCeilings(NO_CEILINGS, { maxBrightness: 0.35 });
    for (let frame = 0; frame < 120; frame += 1) {
      expect(
        evaluateExperience(garden, manifest, frame / 60, ceilings).values
          .luminance,
      ).toBeLessThanOrEqual(0.35);
    }
  });

  test('reduce flashing holds brightness steady while other modulators keep moving', () => {
    const manifest = gardenManifest({
      parameters: { luminance: 0.5 },
      modulators: [lfo('luminance', 0.2, 0.5), lfo('hue', 0.2, 0.5)],
      constraints: {},
    });
    const ceilings = tightenCeilings(NO_CEILINGS, { reduceFlashing: true });
    const a = evaluateExperience(garden, manifest, 0.5, ceilings).values;
    const b = evaluateExperience(garden, manifest, 1.2, ceilings).values;
    expect(a.luminance).toBe(0.5);
    expect(b.luminance).toBe(0.5);
    expect(a.hue).not.toBe(b.hue);
  });

  test('a ceiling below what the scene can reach is reported, not silently implied', () => {
    const manifest = gardenManifest({ constraints: {} });
    const frame = evaluateExperience(garden, manifest, 0, {
      maxBrightness: 0.05,
      reduceFlashing: false,
    });
    expect(frame.values.luminance).toBe(0.1);
    expect(frame.unmetCeilings.length).toBe(1);
  });
});
