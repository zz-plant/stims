/**
 * Reference perceptual experiences: first-party scenes with declared controls.
 *
 * Each experience is an ordinary bundled MilkDrop preset (credited, versioned,
 * readable by any MilkDrop engine) plus a declaration of the controls it
 * supports. The declaration is the contract (#1789): every control names the
 * `per_frame_init` literal it sets, a label, a unit, bounds, a default and a
 * response curve. A control a scene does not support is simply not declared,
 * so the interface never offers a dial that moves nothing.
 *
 * The bounds here match the clamps inside each preset's `per_frame` code, so
 * a hand-edited source still cannot push a scene past them, and the editor's
 * Tune pane uses these bounds instead of its generic 0..2v guess.
 *
 * Each experience also records which parts are simulated and which are only
 * physically inspired, so no screen or doc claims more realism than the
 * shader computes. Flash and contrast are not certified here: a scene with no
 * measured `sensoryProfile` in the catalog is unmeasured, and the live
 * governor is mitigation, not a guarantee.
 */
import {
  findPresetKnobs,
  type PresetKnob,
  setKnobValue,
} from './preset-knobs.ts';

export type ControlCurve = 'linear' | 'log';

export interface ExperienceControl {
  /** The `per_frame_init` variable the control writes. */
  variable: string;
  label: string;
  /** What one unit means, in plain words. */
  unit: string;
  min: number;
  max: number;
  default: number;
  /** Snap to multiples of this (integer controls such as symmetry). */
  step?: number;
  /** How a fader's travel maps onto the range. */
  curve: ControlCurve;
  description: string;
  /**
   * This control sets the scene's peak brightness, so a brightness ceiling
   * (personal or shared) caps it. At most one control per scene.
   */
  brightness?: true;
}

export interface ReferenceExperience {
  /** Bundled catalog id; the source is `/milkdrop-presets/<id>.milk`. */
  id: string;
  title: string;
  /** Bumped whenever the scene's look or controls change. */
  revision: number;
  technique: string;
  /** What the shader actually computes from a physical model. */
  simulated: string[];
  /** What only resembles a physical effect. */
  physicallyInspired: string[];
  controls: ExperienceControl[];
  /** Controls the issue lists that this scene does not support yet. */
  absentControls: string[];
}

export const REFERENCE_EXPERIENCES: readonly ReferenceExperience[] = [
  {
    id: 'stims-liquid-light',
    title: 'Liquid Light',
    revision: 1,
    technique:
      'A slowly drifting height field from two layers of smooth noise, lit by an analytic caustic approximation with per-channel dispersion and slope shading.',
    simulated: [
      'Caustic focusing from the height field curvature: brightness follows 1/|1 + k·laplacian(h)|, the first-order lens approximation.',
      'Dispersion as a different focusing strength per colour channel.',
    ],
    physicallyInspired: [
      'The height field is noise, not a fluid simulation.',
      'Shadows are slope shading, not traced occlusion.',
    ],
    controls: [
      {
        variable: 'speed',
        label: 'Speed',
        unit: 'field drift per second',
        min: 0,
        max: 1,
        default: 0.25,
        curve: 'linear',
        description:
          'How fast the surface evolves. Only the phase rate changes, so detail stays the same.',
      },
      {
        variable: 'turbulence',
        label: 'Turbulence',
        unit: 'level (0 to 1)',
        min: 0,
        max: 1,
        default: 0.5,
        curve: 'linear',
        description: 'How much the fine noise layer roughens the surface.',
      },
      {
        variable: 'refraction',
        label: 'Refraction',
        unit: 'level (0 to 1)',
        min: 0,
        max: 1,
        default: 0.5,
        curve: 'linear',
        description: 'How strongly the surface bends light into caustics.',
      },
      {
        variable: 'dispersion',
        label: 'Dispersion',
        unit: 'level (0 to 1)',
        min: 0,
        max: 1,
        default: 0.35,
        curve: 'linear',
        description: 'How far red and blue focus apart at the caustic edges.',
      },
      {
        variable: 'scale',
        label: 'Spatial scale',
        unit: 'times the default feature size',
        min: 0.5,
        max: 2,
        default: 1,
        curve: 'log',
        description: 'The size of the ripples on screen.',
      },
      {
        variable: 'caustics',
        label: 'Caustic density',
        unit: 'level (0.1 to 1)',
        min: 0.1,
        max: 1,
        default: 0.6,
        curve: 'linear',
        description: 'How many bright focusing lines form.',
      },
      {
        variable: 'luminance',
        brightness: true,
        label: 'Luminance',
        unit: 'output level (0.1 to 0.7)',
        min: 0.1,
        max: 0.7,
        default: 0.45,
        curve: 'linear',
        description: 'Overall brightness; capped below full white.',
      },
    ],
    absentControls: ['pointer disturbance'],
  },
  {
    id: 'stims-harmonic-garden',
    title: 'Harmonic Garden',
    revision: 1,
    technique:
      'Up to four rotated Lissajous figures drawn as fine additive custom waves, each turn phase-shifted into filaments, with a trail that fades by half-life.',
    simulated: [
      'Lissajous curves from two phase-offset oscillators at the chosen frequency ratio.',
      'Trail fade as true exponential decay with the stated half-life at any frame rate.',
    ],
    physicallyInspired: ['The filament glow is additive blending, not optics.'],
    controls: [
      {
        variable: 'speed',
        label: 'Speed',
        unit: 'radians of phase per second',
        min: 0,
        max: 1,
        default: 0.2,
        curve: 'linear',
        description:
          'How fast the figures turn. Detail and the number of filaments stay the same.',
      },
      {
        variable: 'ratio_a',
        label: 'Horizontal harmonic',
        unit: 'frequency ratio',
        min: 1,
        max: 5,
        default: 3,
        step: 1,
        curve: 'linear',
        description: 'Horizontal oscillator frequency.',
      },
      {
        variable: 'ratio_b',
        label: 'Vertical harmonic',
        unit: 'frequency ratio',
        min: 1,
        max: 5,
        default: 2,
        step: 1,
        curve: 'linear',
        description: 'Vertical oscillator frequency.',
      },
      {
        variable: 'drift',
        label: 'Phase drift',
        unit: 'radians per second',
        min: 0,
        max: 0.5,
        default: 0.05,
        curve: 'linear',
        description: 'How slowly the shape itself morphs, separate from speed.',
      },
      {
        variable: 'symmetry',
        label: 'Symmetry',
        unit: 'rotated copies',
        min: 1,
        max: 4,
        default: 4,
        step: 1,
        curve: 'linear',
        description: 'How many rotated copies of the figure are drawn.',
      },
      {
        variable: 'detail',
        label: 'Density',
        unit: 'filaments per figure',
        min: 1,
        max: 6,
        default: 4,
        step: 1,
        curve: 'linear',
        description:
          'How many phase-shifted turns make up each figure. Does not change speed.',
      },
      {
        variable: 'trail',
        label: 'Trail half-life',
        unit: 'seconds',
        min: 0.2,
        max: 6,
        default: 1.5,
        curve: 'log',
        description: 'How long a drawn line takes to fade to half.',
      },
      {
        variable: 'hue',
        label: 'Palette',
        unit: 'hue (0 to 1)',
        min: 0,
        max: 1,
        default: 0.55,
        curve: 'linear',
        description: 'The base colour the copies are spread around.',
      },
      {
        variable: 'luminance',
        brightness: true,
        label: 'Luminance',
        unit: 'line level (0.1 to 0.7)',
        min: 0.1,
        max: 0.7,
        default: 0.5,
        curve: 'linear',
        description: 'Line brightness; capped below full white.',
      },
    ],
    absentControls: [],
  },
  {
    id: 'stims-living-geometry',
    title: 'Living Geometry',
    revision: 2,
    technique:
      'Gray-Scott reaction-diffusion run in the warp feedback shader, with the two chemicals stored in the red and green channels, started from patches scattered over the field and then perturbed by a slow drifting seed.',
    simulated: [
      'Gray-Scott reaction-diffusion: an explicit Euler step of du = Du·lap(u) − u·v² + F(1 − u) and dv = Dv·lap(v) + u·v² − (F + k)v per frame.',
    ],
    physicallyInspired: [
      'Colour is a palette over the second chemical, not a material.',
      'Persistence is an extra decay on the second chemical, outside the model.',
    ],
    controls: [
      {
        variable: 'speed',
        label: 'Speed',
        unit: 'reaction steps per frame',
        min: 0.1,
        max: 1,
        default: 0.8,
        curve: 'linear',
        description:
          'How far the reaction advances each frame. The pattern scale stays the same.',
      },
      {
        variable: 'growth',
        label: 'Growth',
        unit: 'feed rate F',
        min: 0.02,
        max: 0.06,
        default: 0.037,
        curve: 'linear',
        description: 'How fast fresh material feeds the pattern.',
      },
      {
        variable: 'order',
        label: 'Order',
        unit: 'kill rate k',
        min: 0.045,
        max: 0.07,
        default: 0.06,
        curve: 'linear',
        description: 'Moves the pattern between spots, stripes and mazes.',
      },
      {
        variable: 'diffusion',
        label: 'Diffusion ratio',
        unit: 'Du / Dv',
        min: 1.5,
        max: 4,
        default: 2,
        curve: 'linear',
        description: 'How much faster the first chemical spreads.',
      },
      {
        variable: 'scale',
        label: 'Scale',
        unit: 'times the default feature size',
        min: 0.75,
        max: 2,
        default: 1,
        curve: 'log',
        description: 'The size of the pattern features.',
      },
      {
        variable: 'persistence',
        label: 'Persistence',
        unit: 'level (0 to 1)',
        min: 0,
        max: 1,
        default: 0.85,
        curve: 'linear',
        description: 'How long grown structure lasts before it fades.',
      },
      {
        variable: 'perturbation',
        label: 'Perturbation',
        unit: 'level (0 to 1)',
        min: 0,
        max: 1,
        default: 0.4,
        curve: 'linear',
        description:
          'Strength of the slow seed that keeps the pattern growing.',
      },
      {
        variable: 'luminance',
        brightness: true,
        label: 'Luminance',
        unit: 'output level (0.1 to 0.7)',
        min: 0.1,
        max: 0.7,
        default: 0.5,
        curve: 'linear',
        description: 'Overall brightness; capped below full white.',
      },
    ],
    absentControls: ['advection'],
  },
];

export function findReferenceExperience(
  id: string | null | undefined,
): ReferenceExperience | null {
  if (!id) return null;
  return (
    REFERENCE_EXPERIENCES.find((experience) => experience.id === id) ?? null
  );
}

/** Clamp a value into a control's bounds and snap it to its step. */
export function clampControlValue(
  control: ExperienceControl,
  value: number,
): number {
  if (!Number.isFinite(value)) return control.default;
  const bounded = Math.min(control.max, Math.max(control.min, value));
  if (!control.step) return bounded;
  const snapped =
    control.min +
    Math.round((bounded - control.min) / control.step) * control.step;
  return Math.min(control.max, Math.max(control.min, snapped));
}

/**
 * Map a fader position in [0, 1] onto a control's range by its curve. A log
 * curve gives equal travel to equal ratios (0.5x to 1x as much as 1x to 2x).
 */
export function controlValueAt(
  control: ExperienceControl,
  position: number,
): number {
  const t = Math.min(1, Math.max(0, Number.isFinite(position) ? position : 0));
  const raw =
    control.curve === 'log' && control.min > 0
      ? control.min * (control.max / control.min) ** t
      : control.min + (control.max - control.min) * t;
  return clampControlValue(control, raw);
}

/** The fader position in [0, 1] for a value: the inverse of controlValueAt. */
export function controlPositionOf(
  control: ExperienceControl,
  value: number,
): number {
  const v = clampControlValue(control, value);
  if (control.max === control.min) return 0;
  if (control.curve === 'log' && control.min > 0) {
    return Math.log(v / control.min) / Math.log(control.max / control.min);
  }
  return (v - control.min) / (control.max - control.min);
}

/**
 * The scene's source with declared controls set. Values are clamped to the
 * declared bounds; variables the scene does not declare are ignored, so a
 * shared configuration can never inject arbitrary source.
 */
export function applyExperienceControls(
  experience: ReferenceExperience,
  source: string,
  values: Readonly<Record<string, number>>,
): string {
  let next = source;
  for (const control of experience.controls) {
    const value = values[control.variable];
    if (value === undefined) continue;
    const knob = findPresetKnobs(next).find(
      (candidate) =>
        candidate.name.toLowerCase() === control.variable.toLowerCase(),
    );
    if (!knob) continue;
    next = setKnobValue(next, knob, clampControlValue(control, value));
  }
  return next;
}

/** Current control values read from a scene's source. */
export function readExperienceControls(
  experience: ReferenceExperience,
  source: string,
): Record<string, number> {
  const knobs = findPresetKnobs(source);
  const values: Record<string, number> = {};
  for (const control of experience.controls) {
    const knob = knobs.find(
      (candidate) =>
        candidate.name.toLowerCase() === control.variable.toLowerCase(),
    );
    if (knob) values[control.variable] = knob.value;
  }
  return values;
}

/** A preset knob described by a declared control. */
export interface DescribedKnob extends PresetKnob {
  label?: string;
  unit?: string;
  step?: number;
  description?: string;
  /** The declared control, whose response curve the fader follows. */
  control?: ExperienceControl;
}

/** Whether a knob's fader moves along a curve rather than its raw value. */
function curvedControl(knob: DescribedKnob): ExperienceControl | null {
  const control = knob.control;
  return control && control.curve === 'log' && control.min > 0 && !control.step
    ? control
    : null;
}

/**
 * The fader position for a knob's value: a value for a linear knob, a
 * position from 0 to 1 for a knob with a declared response curve.
 */
export function knobInputValue(knob: DescribedKnob, value: number): number {
  const control = curvedControl(knob);
  return control ? controlPositionOf(control, value) : value;
}

/** The value a fader position stands for: the inverse of knobInputValue. */
export function knobValueFromInput(knob: DescribedKnob, input: number): number {
  const control = curvedControl(knob);
  return control ? controlValueAt(control, input) : input;
}

/** The fader's range and step: 0 to 1 for a curved knob, else its bounds. */
export function knobInputRange(knob: DescribedKnob): {
  min: number;
  max: number;
  step: number;
} {
  if (curvedControl(knob)) return { min: 0, max: 1, step: 1 / 500 };
  return {
    min: knob.min,
    max: knob.max,
    step: knob.step ?? (knob.max - knob.min) / 500,
  };
}

/**
 * The Tune pane's knobs for a preset, with a reference experience's declared
 * labels, units and bounds in place of the generic 0..2v range. Knobs of any
 * other preset come back unchanged.
 */
export function describePresetKnobs(
  presetId: string | null | undefined,
  knobs: PresetKnob[],
): DescribedKnob[] {
  const experience = findReferenceExperience(presetId);
  if (!experience) return knobs;
  return knobs.map((knob) => {
    const control = experience.controls.find(
      (candidate) =>
        candidate.variable.toLowerCase() === knob.name.toLowerCase(),
    );
    if (!control) return knob;
    return {
      ...knob,
      min: control.min,
      max: control.max,
      label: control.label,
      unit: control.unit,
      step: control.step,
      description: control.description,
      control,
    };
  });
}
