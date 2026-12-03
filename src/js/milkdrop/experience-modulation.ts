/**
 * Evaluates an experience manifest on the session's simulation clock.
 *
 * Each declared control is
 *
 *     clamp(value + Σ depth × shape(phase + hz × time))
 *
 * the same base-plus-bounded-offsets rule as `frontend/live-modulation.ts`,
 * but as a pure function of simulation time instead of a rAF loop with its
 * own accumulators. That is what makes a configuration replay exactly: the
 * session clock owns time, so pausing the clock freezes every modulator,
 * resuming continues without a jump, and two runs from the same manifest and
 * seed produce the same values frame for frame. Nothing here keeps state, so
 * nothing can leak across remounts or session switches.
 *
 * Ceilings are applied last, downstream of everything a manifest asks for.
 * The viewer's personal ceilings live on their device; a manifest's own
 * constraints can only tighten them ({@link tightenCeilings}).
 */
import type {
  ExperienceManifest,
  ManifestLfoShape,
  ManifestModulator,
} from './experience-manifest.ts';
import {
  clampControlValue,
  type ReferenceExperience,
} from './reference-experiences.ts';

export interface ExperienceCeilings {
  /** Brightness ceiling in [0, 1], or null for none. */
  maxBrightness: number | null;
  /** Brightness held steady: modulators on it are ignored. */
  reduceFlashing: boolean;
}

export const NO_CEILINGS: ExperienceCeilings = Object.freeze({
  maxBrightness: null,
  reduceFlashing: false,
});

/**
 * Combine the viewer's ceilings with a manifest's constraints, keeping the
 * stricter of each. A manifest can lower the brightness ceiling or turn
 * reduce-flashing on; it can never raise the ceiling or turn it off.
 */
export function tightenCeilings(
  personal: ExperienceCeilings,
  shared: ExperienceManifest['constraints'],
): ExperienceCeilings {
  const candidates = [personal.maxBrightness, shared.maxBrightness ?? null]
    .filter(
      (value): value is number => value !== null && Number.isFinite(value),
    )
    .map((value) => Math.min(1, Math.max(0, value)));
  return {
    maxBrightness: candidates.length > 0 ? Math.min(...candidates) : null,
    reduceFlashing: personal.reduceFlashing || shared.reduceFlashing === true,
  };
}

function hash32(a: number, b: number, c: number): number {
  let h = (a ^ Math.imul(b, 0x9e3779b1) ^ Math.imul(c, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** A seeded number in [0, 1) for one harmonic of one modulator. */
function seeded(seed: number, salt: number, index: number): number {
  return hash32(seed >>> 0, salt, index) / 0x100000000;
}

const DRIFT_HARMONICS = 4;

/**
 * The shaped value of an oscillator in [-1, 1] at a cycle position. Every
 * shape is continuous and repeats once per cycle, so no modulator can make a
 * parameter jump, and rebasing the phase by whole cycles changes nothing.
 */
export function shapeAt(
  shape: ManifestLfoShape,
  cyclePosition: number,
  seed: number,
  salt: number,
): number {
  const fraction = cyclePosition - Math.floor(cyclePosition);
  switch (shape) {
    case 'triangle':
      return 1 - 4 * Math.abs(fraction - 0.5);
    case 'drift': {
      // A few harmonics with seeded weights and phases: irregular within a
      // cycle, smooth everywhere, and the same for the same seed.
      let sum = 0;
      let weight = 0;
      for (let k = 1; k <= DRIFT_HARMONICS; k += 1) {
        const amplitude = (0.3 + 0.7 * seeded(seed, salt, 2 * k)) / k;
        const phase = seeded(seed, salt, 2 * k + 1);
        sum += amplitude * Math.sin(2 * Math.PI * (k * fraction + phase));
        weight += amplitude;
      }
      return weight > 0 ? sum / weight : 0;
    }
    default:
      return Math.sin(fraction * Math.PI * 2);
  }
}

export interface ExperienceFrame {
  /** Every declared control's value at this time, ceilings applied. */
  values: Record<string, number>;
  /**
   * Ceilings the scene cannot meet: its brightness control cannot go below
   * its own minimum. The interface should say so rather than imply the
   * ceiling holds.
   */
  unmetCeilings: string[];
}

/** Every declared control's value at a simulation time. */
export function evaluateExperience(
  experience: ReferenceExperience,
  manifest: ExperienceManifest,
  timeSeconds: number,
  ceilings: ExperienceCeilings = NO_CEILINGS,
): ExperienceFrame {
  const time = Number.isFinite(timeSeconds) ? Math.max(0, timeSeconds) : 0;
  const values: Record<string, number> = {};
  const unmetCeilings: string[] = [];
  for (const control of experience.controls) {
    let value = manifest.parameters[control.variable] ?? control.default;
    const holdSteady = control.brightness === true && ceilings.reduceFlashing;
    if (!holdSteady) {
      manifest.modulators.forEach((modulator, index) => {
        if (modulator.target !== control.variable) return;
        const position = modulator.source.phase + modulator.source.hz * time;
        value +=
          modulator.depth *
          shapeAt(modulator.source.shape, position, manifest.seed, index);
      });
    }
    value = clampControlValue(control, value);
    if (control.brightness && ceilings.maxBrightness !== null) {
      if (ceilings.maxBrightness < control.min) {
        unmetCeilings.push(
          `${experience.title} can't be dimmed below ${control.min} brightness.`,
        );
      }
      value = Math.max(control.min, Math.min(value, ceilings.maxBrightness));
    }
    values[control.variable] = value;
  }
  return { values, unmetCeilings };
}

/**
 * Change a modulator's rate without a jump: the starting phase is rebased so
 * the cycle position at `timeSeconds` is unchanged, and the oscillator
 * carries on from where it is at the new speed.
 */
export function retuneModulator(
  modulator: ManifestModulator,
  timeSeconds: number,
  hz: number,
): ManifestModulator {
  const time = Number.isFinite(timeSeconds) ? Math.max(0, timeSeconds) : 0;
  const position = modulator.source.phase + modulator.source.hz * time;
  const raw = position - hz * time;
  const phase = ((raw % 1) + 1) % 1;
  return { ...modulator, source: { ...modulator.source, hz, phase } };
}
