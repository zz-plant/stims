/**
 * Sensory translation layer for visual regulation dials.
 *
 * Exposes three physical dials:
 *  1. `overloadCeiling` (0.0 to 1.0, default 1.0): dynamically scales the maximum stage brightness
 *     ceiling and dampens camera and field motion toward rest. It has no contrast stage: a CSS
 *     `contrast()` below 1 lifts black toward grey, brightening dark scenes behind the flash
 *     governor's back, and a highlight-only curve would need an SVG filter on the stage.
 *  2. `predictability` (0.0 to 1.0, default 0): sets how long a low-pass filter takes to follow
 *     frame-to-frame jumps, both in the preset's q-variables and in its camera and field motion
 *     (zoom, rotation, offset, warp, stretch), so changes ease in instead of stepping. The time
 *     constant runs from none at 0 to `MAX_PREDICTABILITY_SECONDS` at 1, on a square curve so
 *     each step of the slider is a similar step to the eye, and it is in seconds, so the
 *     smoothing is the same at any frame rate. It smooths whatever drives a jump, random or not;
 *     it does not rewrite the preset's own `rand()`.
 *  3. `breathingCadenceSeconds` (number | null, selectable 4s - 12s, default null): generates a
 *     continuous sinusoidal LFO factor (0.02 * sin(2 * PI * t / T)) to subtly pace visual expansion
 *     with an adjustable breathing cadence.
 *
 * REGULATORY POSTURE (docs/SENSORY_ACCESSIBILITY.md#regulatory-posture):
 * Controls are strictly characterized in physical terms (e.g. "smooths rapid transitions",
 * "cycles visual pulse to a 6-second breathing rhythm"). Never make clinical, therapeutic,
 * or diagnostic claims.
 *
 * DOWNSTREAM SAFETY INVARIANT:
 * The live flash governor (`packages/flash-guard/`) enforces hard WCAG 2.3.1 general-flash
 * and red-flash safety limits. The sensory dials layer operates upstream and can NEVER bypass,
 * override, or raise luminance above the governor's active clamp.
 */

import {
  getMotionScale,
  MIN_STAGE_BRIGHTNESS,
} from '../accessibility-preferences.ts';
import { readStored, writeStored } from '../state/browser-storage.ts';

export const SENSORY_MOOD_KNOBS_STORAGE_KEY = 'stims:sensory-mood-knobs';

export const DEFAULT_OVERLOAD_CEILING = 1.0;
export const DEFAULT_PREDICTABILITY = 0;
export const DEFAULT_BREATHING_CADENCE_SECONDS: number | null = null;

export const MIN_OVERLOAD_CEILING = 0.0;
export const MAX_OVERLOAD_CEILING = 1.0;

export const MIN_PREDICTABILITY = 0.0;
export const MAX_PREDICTABILITY = 1.0;

export const MIN_BREATHING_CADENCE_SECONDS = 4.0;
export const MAX_BREATHING_CADENCE_SECONDS = 12.0;

/** Default LFO amplitude for breathing expansion (2% modulation) */
export const DEFAULT_BREATHING_LFO_AMPLITUDE = 0.02;

/**
 * The filter's time constant at predictability 1, in seconds: about how long
 * a jump takes to come two-thirds of the way through.
 */
export const MAX_PREDICTABILITY_SECONDS = 1.0;

/** The frame length the dial's 60 fps figures assume, in milliseconds. */
export const REFERENCE_FRAME_MS = 1000 / 60;

/**
 * Stored dials written before #1681's fix carry no `predictabilityScale`.
 * Their predictability was a per-frame low-pass alpha of
 * `0.05 + 0.95 * (1 - p)`, which did nothing visible below about 0.8.
 */
const PREDICTABILITY_SCALE = 2;
const LEGACY_MIN_SMOOTHING_ALPHA = 0.05;
const LEGACY_DEFAULT_PREDICTABILITY = 0.5;

/**
 * How long a one-shot change of the overload dial takes to reach the stage
 * (#1679's instrumental-continuity rule asks for 2–4 s). A dragged slider
 * passes no ramp: the hand already moves it gradually.
 */
export const SENSORY_RAMP_MS = 3000;

export interface SetSensoryKnobsOptions {
  /** Ease the overload dial to its new value over this many milliseconds. */
  rampMs?: number;
}

export interface SensoryMoodKnobs {
  /**
   * Overload ceiling (0.0 to 1.0, default 1.0).
   * Dynamically scales the stage brightness ceiling and the motion dampener.
   */
  overloadCeiling: number;

  /**
   * Predictability (0.0 to 1.0, default 0).
   * Sets the time constant of a low-pass filter on frame-to-frame jumps in
   * the preset's q-variables and its camera and field motion.
   */
  predictability: number;

  /**
   * Breathing cadence in seconds (null or 4.0 to 12.0, default null).
   * When set, generates a continuous sinusoidal LFO factor (0.02 * sin(2 * PI * t / T))
   * to subtly pace visual expansion with breathing.
   */
  breathingCadenceSeconds: number | null;
}

export const DEFAULT_SENSORY_MOOD_KNOBS: Readonly<SensoryMoodKnobs> =
  Object.freeze({
    overloadCeiling: DEFAULT_OVERLOAD_CEILING,
    predictability: DEFAULT_PREDICTABILITY,
    breathingCadenceSeconds: DEFAULT_BREATHING_CADENCE_SECONDS,
  });

export interface OverloadTranslation {
  /** Stage brightness ceiling (0.3 to 1.0) */
  brightnessCeiling: number;
  /** Motion dampener scale (0.0 to 1.0) */
  motionDampener: number;
}

export interface PredictabilityTranslation {
  /**
   * The filter's time constant in seconds (0 to `MAX_PREDICTABILITY_SECONDS`).
   * 0 passes jumps straight through.
   */
  timeConstantSeconds: number;
  /**
   * The low-pass coefficient for one frame at the reference 60 fps (about
   * 0.017 to 1). Use `predictabilitySmoothingAlpha` for a real frame length.
   */
  smoothingAlpha: number;
}

export interface SensoryModulationFrame {
  /** Stage brightness ceiling derived from overload ceiling (0.3 to 1.0) */
  brightnessCeiling: number;
  /** Motion scale factor (0.0 to 1.0) */
  motionDampener: number;
  /** Filter smoothing coefficient for q-variables and motion at 60 fps (about 0.017 to 1.0) */
  smoothingAlpha: number;
  /** Continuous sinusoidal breathing expansion LFO (-0.02 to +0.02, or 0 if disabled) */
  breathingExpansionFactor: number;
  /** Composed stage brightness strictly respecting downstream flash governor clamp */
  effectiveBrightness: number;
}

export function clampOverloadCeiling(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_OVERLOAD_CEILING;
  }
  return Math.min(MAX_OVERLOAD_CEILING, Math.max(MIN_OVERLOAD_CEILING, value));
}

export function clampPredictability(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_PREDICTABILITY;
  }
  return Math.min(MAX_PREDICTABILITY, Math.max(MIN_PREDICTABILITY, value));
}

export function clampBreathingCadence(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.min(
    MAX_BREATHING_CADENCE_SECONDS,
    Math.max(MIN_BREATHING_CADENCE_SECONDS, value),
  );
}

export function sanitizeSensoryMoodKnobs(raw: unknown): SensoryMoodKnobs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SENSORY_MOOD_KNOBS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    overloadCeiling: clampOverloadCeiling(obj.overloadCeiling),
    predictability: clampPredictability(obj.predictability),
    breathingCadenceSeconds: clampBreathingCadence(obj.breathingCadenceSeconds),
  };
}

export function translateOverloadCeiling(
  overloadCeilingInput: unknown,
): OverloadTranslation {
  const overload = clampOverloadCeiling(overloadCeilingInput);
  const brightnessCeiling =
    MIN_STAGE_BRIGHTNESS + (1.0 - MIN_STAGE_BRIGHTNESS) * overload;
  const motionDampener = overload;

  return {
    brightnessCeiling,
    motionDampener,
  };
}

/**
 * The filter's time constant for a dial position. A square curve: the dial
 * was linear in per-frame alpha before #1681, which put every visible change
 * in its top fifth.
 */
export function predictabilityTimeConstantSeconds(
  predictabilityInput: unknown,
): number {
  const pred = clampPredictability(predictabilityInput);
  return MAX_PREDICTABILITY_SECONDS * pred * pred;
}

/**
 * The low-pass coefficient for one frame of `deltaMs`: an exponential
 * filter with the dial's time constant, so a jump eases in over the same
 * wall time at 30, 60 or 120 fps. 1 passes the value straight through.
 */
export function predictabilitySmoothingAlpha(
  predictabilityInput: unknown,
  deltaMs: number = REFERENCE_FRAME_MS,
): number {
  const tau = predictabilityTimeConstantSeconds(predictabilityInput);
  if (tau <= 0) return 1;
  const dt =
    Number.isFinite(deltaMs) && deltaMs > 0
      ? deltaMs / 1000
      : REFERENCE_FRAME_MS / 1000;
  return 1 - Math.exp(-dt / tau);
}

export function translatePredictability(
  predictabilityInput: unknown,
): PredictabilityTranslation {
  return {
    timeConstantSeconds: predictabilityTimeConstantSeconds(predictabilityInput),
    smoothingAlpha: predictabilitySmoothingAlpha(predictabilityInput),
  };
}

export function applyPredictabilityFilter(
  previousValue: number,
  targetValue: number,
  predictability: unknown,
  deltaMs: number = REFERENCE_FRAME_MS,
): number {
  if (!Number.isFinite(previousValue)) return targetValue;
  if (!Number.isFinite(targetValue)) return previousValue;
  const alpha = predictabilitySmoothingAlpha(predictability, deltaMs);
  return previousValue + alpha * (targetValue - previousValue);
}

/**
 * The dial position that gives a stored pre-#1681 predictability the same
 * smoothing it had at 60 fps. The old default, 0.5, comes back as the new
 * default, 0: its 22 ms time constant was below a frame and a half, and
 * measured the same as no smoothing.
 */
export function migrateLegacyPredictability(legacy: unknown): number {
  if (typeof legacy !== 'number' || !Number.isFinite(legacy)) {
    return DEFAULT_PREDICTABILITY;
  }
  if (legacy === LEGACY_DEFAULT_PREDICTABILITY) return DEFAULT_PREDICTABILITY;
  const p = Math.min(1, Math.max(0, legacy));
  const alpha =
    LEGACY_MIN_SMOOTHING_ALPHA + (1 - LEGACY_MIN_SMOOTHING_ALPHA) * (1 - p);
  if (alpha >= 1) return 0;
  const tau = -(REFERENCE_FRAME_MS / 1000) / Math.log(1 - alpha);
  return clampPredictability(Math.sqrt(tau / MAX_PREDICTABILITY_SECONDS));
}

export function calculateBreathingLFO(
  timeSeconds: number,
  cadenceSecondsInput: unknown,
  amplitude: number = DEFAULT_BREATHING_LFO_AMPLITUDE,
): number {
  const cadence = clampBreathingCadence(cadenceSecondsInput);
  if (cadence === null || cadence <= 0) {
    return 0;
  }
  if (typeof timeSeconds !== 'number' || !Number.isFinite(timeSeconds)) {
    return 0;
  }
  const safeAmp =
    typeof amplitude === 'number' && Number.isFinite(amplitude)
      ? amplitude
      : DEFAULT_BREATHING_LFO_AMPLITUDE;

  return safeAmp * Math.sin((2 * Math.PI * timeSeconds) / cadence);
}

/**
 * Composes stage brightness ceiling with downstream flash governor clamp.
 *
 * DOWNSTREAM SAFETY INVARIANT:
 * The flash governor (packages/flash-guard/) enforces WCAG 2.3.1 and broadcast safety standards.
 * The governor scale is multiplicative and strictly bounds effective stage brightness.
 * This function guarantees that sensory brightness can never bypass or elevate above the governor clamp.
 */
export function composeBrightnessWithGovernor(
  sensoryBrightness: number,
  governorScale: number = 1.0,
): number {
  const safeSensory = Number.isFinite(sensoryBrightness)
    ? Math.min(1.0, Math.max(0.0, sensoryBrightness))
    : 1.0;
  const safeGovernor = Number.isFinite(governorScale)
    ? Math.min(1.0, Math.max(0.0, governorScale))
    : 1.0;

  const multiplied = safeSensory * safeGovernor;
  // Invariant guarantee: cannot exceed governor scale
  return Math.min(multiplied, safeGovernor);
}

export function verifyFlashGovernorInvariant(
  effectiveBrightness: number,
  governorScale: number,
): boolean {
  return effectiveBrightness <= governorScale + 1e-9;
}

export type SensoryMoodSubscriber = (knobs: SensoryMoodKnobs) => void;

/** Eased 0→1 with zero slope at both ends, so a ramp neither lurches nor stops dead. */
function easeInOut(t: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

/** Save the dials, marked with the predictability scale they are on. */
function writeStoredKnobs(knobs: SensoryMoodKnobs): void {
  writeStored(
    SENSORY_MOOD_KNOBS_STORAGE_KEY,
    JSON.stringify({ ...knobs, predictabilityScale: PREDICTABILITY_SCALE }),
  );
}

interface OverloadRamp {
  from: number;
  startMs: number;
  durationMs: number;
}

export class SensoryTranslationService {
  private knobs: SensoryMoodKnobs;
  private readonly subscribers = new Set<SensoryMoodSubscriber>();
  private overloadRamp: OverloadRamp | null = null;
  private readonly now: () => number;

  constructor(
    initialKnobs?: Partial<SensoryMoodKnobs>,
    now: () => number = () => performance.now(),
  ) {
    this.knobs = this.loadInitialKnobs(initialKnobs);
    this.now = now;
  }

  private loadInitialKnobs(
    override?: Partial<SensoryMoodKnobs>,
  ): SensoryMoodKnobs {
    if (override) {
      return sanitizeSensoryMoodKnobs(override);
    }
    const stored = readStored(SENSORY_MOOD_KNOBS_STORAGE_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        const knobs = sanitizeSensoryMoodKnobs(parsed);
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          parsed.predictabilityScale !== PREDICTABILITY_SCALE
        ) {
          // Saved before #1681: keep the smoothing it gave, on the new scale.
          knobs.predictability = migrateLegacyPredictability(
            parsed?.predictability,
          );
          writeStoredKnobs(knobs);
        }
        return knobs;
      } catch {
        // Fall back to defaults on corrupt storage
      }
    }
    return { ...DEFAULT_SENSORY_MOOD_KNOBS };
  }

  getKnobs(): SensoryMoodKnobs {
    return { ...this.knobs };
  }

  setKnobs(
    partial: Partial<SensoryMoodKnobs>,
    options: SetSensoryKnobsOptions = {},
  ): SensoryMoodKnobs {
    const next: SensoryMoodKnobs = {
      overloadCeiling:
        partial.overloadCeiling !== undefined
          ? clampOverloadCeiling(partial.overloadCeiling)
          : this.knobs.overloadCeiling,
      predictability:
        partial.predictability !== undefined
          ? clampPredictability(partial.predictability)
          : this.knobs.predictability,
      breathingCadenceSeconds:
        partial.breathingCadenceSeconds !== undefined
          ? clampBreathingCadence(partial.breathingCadenceSeconds)
          : this.knobs.breathingCadenceSeconds,
    };

    if (
      next.overloadCeiling === this.knobs.overloadCeiling &&
      next.predictability === this.knobs.predictability &&
      next.breathingCadenceSeconds === this.knobs.breathingCadenceSeconds
    ) {
      return this.knobs;
    }

    if (next.overloadCeiling !== this.knobs.overloadCeiling) {
      const rampMs = options.rampMs ?? 0;
      // A ramp interrupted by another change continues from where the stage
      // is now, not from the old target, so it never jumps.
      this.overloadRamp =
        rampMs > 0
          ? {
              from: this.getAppliedOverloadCeiling(),
              startMs: this.now(),
              durationMs: rampMs,
            }
          : null;
    }

    this.knobs = next;
    writeStoredKnobs(next);
    this.notifySubscribers();
    return this.knobs;
  }

  resetKnobs(): SensoryMoodKnobs {
    return this.setKnobs(DEFAULT_SENSORY_MOOD_KNOBS);
  }

  /**
   * The overload value the stage shows right now: the dial itself, or a point
   * on the way to it while a ramp runs. Everything that renders reads this;
   * the Settings dial and storage hold the target.
   */
  getAppliedOverloadCeiling(): number {
    const target = this.knobs.overloadCeiling;
    const ramp = this.overloadRamp;
    if (!ramp) return target;
    const t = (this.now() - ramp.startMs) / ramp.durationMs;
    if (!(t < 1)) {
      this.overloadRamp = null;
      return target;
    }
    return ramp.from + (target - ramp.from) * easeInOut(Math.max(0, t));
  }

  /** Whether the overload dial is still easing toward its value. */
  isRamping(): boolean {
    this.getAppliedOverloadCeiling();
    return this.overloadRamp !== null;
  }

  subscribe(subscriber: SensoryMoodSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  private notifySubscribers(): void {
    for (const sub of this.subscribers) {
      sub({ ...this.knobs });
    }
  }

  /**
   * Translates the active dials into physical rendering parameters for a frame at `timeSeconds`.
   * Enforces downstream flash governor invariant.
   */
  translate(
    timeSeconds: number,
    governorScale: number = 1.0,
  ): SensoryModulationFrame {
    const overload = translateOverloadCeiling(this.getAppliedOverloadCeiling());
    const pred = translatePredictability(this.knobs.predictability);
    const breathingExpansionFactor = calculateBreathingLFO(
      timeSeconds,
      this.knobs.breathingCadenceSeconds,
    );
    const effectiveBrightness = composeBrightnessWithGovernor(
      overload.brightnessCeiling,
      governorScale,
    );

    return {
      brightnessCeiling: overload.brightnessCeiling,
      motionDampener: overload.motionDampener,
      smoothingAlpha: pred.smoothingAlpha,
      breathingExpansionFactor,
      effectiveBrightness,
    };
  }

  filterStep(previous: number, current: number): number {
    return applyPredictabilityFilter(
      previous,
      current,
      this.knobs.predictability,
    );
  }

  getLFO(timeSeconds: number): number {
    return calculateBreathingLFO(
      timeSeconds,
      this.knobs.breathingCadenceSeconds,
    );
  }
}

let globalService: SensoryTranslationService | null = null;

export function getSensoryTranslationService(): SensoryTranslationService {
  if (!globalService) {
    globalService = new SensoryTranslationService();
  }
  return globalService;
}

export function getSensoryMoodKnobs(): SensoryMoodKnobs {
  return getSensoryTranslationService().getKnobs();
}

export function setSensoryMoodKnobs(
  partial: Partial<SensoryMoodKnobs>,
  options?: SetSensoryKnobsOptions,
): SensoryMoodKnobs {
  return getSensoryTranslationService().setKnobs(partial, options);
}

export function isSensoryRampActive(): boolean {
  return getSensoryTranslationService().isRamping();
}

export function resetSensoryMoodKnobs(): SensoryMoodKnobs {
  return getSensoryTranslationService().resetKnobs();
}

export function subscribeToSensoryMoodKnobs(
  listener: SensoryMoodSubscriber,
): () => void {
  return getSensoryTranslationService().subscribe(listener);
}

export function resetSensoryTranslationServiceStateForTests(
  initial?: Partial<SensoryMoodKnobs>,
  now?: () => number,
): void {
  globalService = new SensoryTranslationService(initial, now);
}

/**
 * Convenience: current sensory motion dampener (0.0–1.0) derived from the
 * overload ceiling dial. Composes multiplicatively with the accessibility
 * motion scale.
 */
export function getSensoryMotionDampener(): number {
  return getSensoryTranslationService().translate(0, 1.0).motionDampener;
}

/**
 * The motion scale the live frame loop applies: the accessibility motion
 * preference composed with the sensory overload dampener. One helper so the
 * runtime and its measurement read the same composition.
 */
export function getEffectiveMotionScale(): number {
  const base = getMotionScale();
  const dampener = getSensoryMotionDampener();
  return base * (Number.isFinite(dampener) ? dampener : 1);
}

/**
 * Convenience: current sensory brightness ceiling (0.3–1.0) derived from the
 * overload ceiling dial. Composes multiplicatively with the accessibility
 * brightness ceiling via the 'sensory' stage-luminance channel.
 */
export function getSensoryBrightnessCeiling(): number {
  return getSensoryTranslationService().translate(0, 1.0).brightnessCeiling;
}
