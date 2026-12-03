/**
 * Reference perceptual experiences (#1789): three first-party scenes with
 * declared controls. These tests run each scene silently in the VM, with no
 * audio and no renderer, and check the contract the declaration promises.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { findPresetKnobs } from '../../src/js/milkdrop/preset-knobs.ts';
import {
  applyExperienceControls,
  clampControlValue,
  controlPositionOf,
  controlValueAt,
  describePresetKnobs,
  REFERENCE_EXPERIENCES,
  type ReferenceExperience,
  readExperienceControls,
} from '../../src/js/milkdrop/reference-experiences.ts';
import { createMilkdropSignalTracker } from '../../src/js/milkdrop/runtime-signals.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

const PRESET_DIR = join(import.meta.dir, '../../public/milkdrop-presets');
const catalog = JSON.parse(
  readFileSync(join(PRESET_DIR, 'catalog.json'), 'utf8'),
) as { presets?: { id: string }[] } | { id: string }[];
const catalogIds = new Set(
  (Array.isArray(catalog) ? catalog : (catalog.presets ?? [])).map(
    (entry) => entry.id,
  ),
);

function sourceOf(experience: ReferenceExperience): string {
  return readFileSync(join(PRESET_DIR, `${experience.id}.milk`), 'utf8');
}

type Frame = {
  q: number[];
  waves: { count: number; points: number }[];
  shapes: number;
  decay: number;
};

/** Run a scene silently: no analyser, every bin 0, waveform centred. */
function runSilently(
  source: string,
  frames: number,
  speedAt?: (frame: number) => number,
): Frame[] {
  const compiled = compileMilkdropPresetSource(source, { id: 'reference' });
  const vm = createMilkdropVM(compiled, undefined, {
    frameDeadlineMs: Number.POSITIVE_INFINITY,
  });
  const tracker = createMilkdropSignalTracker();
  const frequencyData = new Uint8Array(512);
  const waveformData = new Uint8Array(512).fill(128);
  const out: Frame[] = [];
  for (let frame = 0; frame < frames; frame += 1) {
    if (speedAt) vm.setField('speed', speedAt(frame));
    const result = vm.step(
      tracker.update({
        time: frame / 60,
        deltaMs: 1000 / 60,
        analyser: null,
        frequencyData,
        waveformData,
      }),
    );
    const vars = result.variables as Record<string, number>;
    out.push({
      q: Array.from({ length: 9 }, (_, i) => vars[`q${i + 1}`] ?? 0),
      waves: result.customWaves.map((wave) => ({
        count: wave.positions.length,
        points: wave.positions.length / 3,
      })),
      shapes: result.shapes.length,
      decay: vars.decay ?? 0,
    });
  }
  return out;
}

describe('reference experiences', () => {
  test('there are three, each a bundled catalog preset', () => {
    expect(REFERENCE_EXPERIENCES.map((e) => e.id)).toEqual([
      'stims-liquid-light',
      'stims-harmonic-garden',
      'stims-living-geometry',
    ]);
    for (const experience of REFERENCE_EXPERIENCES) {
      expect(catalogIds.has(experience.id)).toBe(true);
    }
  });

  for (const experience of REFERENCE_EXPERIENCES) {
    describe(experience.title, () => {
      const source = sourceOf(experience);

      test('compiles with no diagnostics and credits its source', () => {
        const compiled = compileMilkdropPresetSource(source, {
          id: experience.id,
        });
        expect(
          compiled.diagnostics.filter((d) => d.severity === 'error'),
        ).toEqual([]);
        expect(source).toContain(
          `Stims - ${experience.title} (reference experience, revision ${experience.revision})`,
        );
      });

      test('declares exactly the controls the source exposes, with sane bounds', () => {
        const knobs = findPresetKnobs(source)
          .map((k) => k.name)
          .sort();
        const declared = experience.controls.map((c) => c.variable).sort();
        // Every knob is declared, and every declared control moves a knob:
        // nothing is offered that does nothing.
        expect(declared).toEqual(knobs);
        const values = readExperienceControls(experience, source);
        for (const control of experience.controls) {
          expect(Number.isFinite(control.min)).toBe(true);
          expect(Number.isFinite(control.max)).toBe(true);
          expect(control.min).toBeLessThan(control.max);
          expect(control.default).toBeGreaterThanOrEqual(control.min);
          expect(control.default).toBeLessThanOrEqual(control.max);
          expect(values[control.variable]).toBe(control.default);
          expect(control.label.length).toBeGreaterThan(0);
          expect(control.unit.length).toBeGreaterThan(0);
        }
      });

      test('says what is simulated and what is only inspired', () => {
        expect(experience.simulated.length).toBeGreaterThan(0);
        expect(experience.physicallyInspired.length).toBeGreaterThan(0);
      });

      test('plays deterministically in silence, with motion and finite values', () => {
        const a = runSilently(source, 90);
        const b = runSilently(source, 90);
        expect(a).toEqual(b);
        for (const frame of a) {
          for (const value of frame.q)
            expect(Number.isFinite(value)).toBe(true);
        }
        // Something advances with no audio at all.
        const moving = a[89]?.q.some((value, i) => value !== a[1]?.q[i]);
        expect(moving).toBe(true);
      });

      test('a value past the bounds is clamped inside the source too', () => {
        const extremes: Record<string, number> = {};
        for (const control of experience.controls) {
          extremes[control.variable] = control.max * 100 + 100;
        }
        // Applying clamps; a hand edit past the bounds is clamped by the
        // scene's own per_frame code, so it still runs finite.
        const applied = applyExperienceControls(experience, source, extremes);
        const values = readExperienceControls(experience, applied);
        for (const control of experience.controls) {
          expect(values[control.variable]).toBeCloseTo(control.max, 3);
        }
        let handEdited = source;
        for (const knob of findPresetKnobs(source)) {
          handEdited = handEdited.replace(
            `${knob.name}=${source.split('\n')[knob.line - 1]?.slice(knob.from, knob.to)};`,
            `${knob.name}=1000;`,
          );
        }
        for (const frame of runSilently(handEdited, 30)) {
          for (const value of frame.q)
            expect(Number.isFinite(value)).toBe(true);
        }
      });
    });
  }
});

describe('control semantics', () => {
  const liquid = REFERENCE_EXPERIENCES[0] as ReferenceExperience;
  const garden = REFERENCE_EXPERIENCES[1] as ReferenceExperience;
  const living = REFERENCE_EXPERIENCES[2] as ReferenceExperience;

  test('speed changes the phase rate and nothing else', () => {
    const base = sourceOf(liquid);
    const slow = runSilently(
      applyExperienceControls(liquid, base, { speed: 0.2 }),
      60,
    );
    const fast = runSilently(
      applyExperienceControls(liquid, base, { speed: 0.8 }),
      60,
    );
    // Phase (q1) runs four times as fast...
    expect((fast[59]?.q[0] ?? 0) / (slow[59]?.q[0] ?? 1)).toBeCloseTo(4, 5);
    // ...while every detail parameter is identical.
    expect(fast[59]?.q.slice(1, 7)).toEqual(slow[59]?.q.slice(1, 7));
  });

  test('changing speed preserves density in Harmonic Garden', () => {
    const base = sourceOf(garden);
    const slow = runSilently(
      applyExperienceControls(garden, base, { speed: 0.1 }),
      30,
    );
    const fast = runSilently(
      applyExperienceControls(garden, base, { speed: 1 }),
      30,
    );
    expect(fast[29]?.waves).toEqual(slow[29]?.waves);
    // Filament count (q6) and symmetry (q5) do not follow speed.
    expect(fast[29]?.q[5]).toBe(slow[29]?.q[5]);
    expect(fast[29]?.q[4]).toBe(slow[29]?.q[4]);
  });

  test('changing detail does not change speed', () => {
    const base = sourceOf(garden);
    const sparse = runSilently(
      applyExperienceControls(garden, base, { detail: 1 }),
      60,
    );
    const dense = runSilently(
      applyExperienceControls(garden, base, { detail: 6 }),
      60,
    );
    expect(dense[59]?.q[0]).toBe(sparse[59]?.q[0]);
    expect(dense[59]?.q[5]).toBe(6);
    expect(sparse[59]?.q[5]).toBe(1);
  });

  test('trail is a half-life: decay per frame halves the line in that many seconds', () => {
    const base = sourceOf(garden);
    const frames = runSilently(
      applyExperienceControls(garden, base, { trail: 2 }),
      5,
    );
    const decay = frames[4]?.decay ?? 0;
    // At 60 fps, 120 frames of decay leave half.
    expect(decay ** 120).toBeCloseTo(0.5, 2);
  });

  test('a speed ramp keeps the phase continuous, with no jump or reset', () => {
    const base = sourceOf(liquid);
    const frames = runSilently(base, 120, (frame) =>
      frame < 60 ? 0.25 : 0.25 + ((frame - 60) / 60) * 0.5,
    );
    let previous = frames[0]?.q[0] ?? 0;
    for (const frame of frames.slice(1)) {
      const phase = frame.q[0] ?? 0;
      const step = phase - previous;
      // Monotonic, and never more than the fastest speed times the largest
      // allowed time step.
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThanOrEqual(0.75 * 0.1 + 1e-9);
      previous = phase;
    }
  });

  test('applying controls ignores undeclared variables', () => {
    const base = sourceOf(living);
    const applied = applyExperienceControls(living, base, {
      zoom: 5,
      ph: 99,
      growth: 0.05,
    });
    expect(readExperienceControls(living, applied).growth).toBe(0.05);
    expect(applied.replace('growth=0.05', 'growth=0.037')).toBe(base);
  });

  test('integer controls snap and log curves give equal travel to equal ratios', () => {
    const symmetry = garden.controls.find((c) => c.variable === 'symmetry');
    const trail = garden.controls.find((c) => c.variable === 'trail');
    if (!symmetry || !trail) throw new Error('missing controls');
    expect(clampControlValue(symmetry, 2.6)).toBe(3);
    expect(clampControlValue(symmetry, Number.NaN)).toBe(symmetry.default);
    const scale = liquid.controls.find((c) => c.variable === 'scale');
    if (!scale) throw new Error('missing scale');
    // 0.5 to 2: the midpoint of the fader is 1x.
    expect(controlValueAt(scale, 0.5)).toBeCloseTo(1, 9);
    expect(controlPositionOf(scale, 1)).toBeCloseTo(0.5, 9);
    for (const position of [0, 0.25, 0.7, 1]) {
      expect(
        controlPositionOf(trail, controlValueAt(trail, position)),
      ).toBeCloseTo(position, 9);
    }
  });

  test('the Tune pane gets declared labels and bounds for these scenes only', () => {
    const base = sourceOf(living);
    const described = describePresetKnobs(
      'stims-living-geometry',
      findPresetKnobs(base),
    );
    const growth = described.find((knob) => knob.name === 'growth');
    expect(growth).toMatchObject({ label: 'Growth', min: 0.02, max: 0.06 });
    const other = findPresetKnobs(base);
    expect(describePresetKnobs('some-other-preset', other)).toBe(other);
  });
});
