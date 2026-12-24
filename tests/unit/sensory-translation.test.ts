import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { MIN_STAGE_BRIGHTNESS } from '../../src/js/core/accessibility-preferences.ts';
import {
  applyPredictabilityFilter,
  calculateBreathingLFO,
  clampBreathingCadence,
  clampOverloadCeiling,
  clampPredictability,
  composeBrightnessWithGovernor,
  DEFAULT_BREATHING_LFO_AMPLITUDE,
  DEFAULT_OVERLOAD_CEILING,
  DEFAULT_PREDICTABILITY,
  DEFAULT_SENSORY_MOOD_KNOBS,
  getSensoryMoodKnobs,
  MAX_BREATHING_CADENCE_SECONDS,
  MAX_OVERLOAD_CEILING,
  MAX_PREDICTABILITY,
  MAX_PREDICTABILITY_SECONDS,
  MIN_BREATHING_CADENCE_SECONDS,
  MIN_OVERLOAD_CEILING,
  MIN_PREDICTABILITY,
  migrateLegacyPredictability,
  predictabilitySmoothingAlpha,
  resetSensoryMoodKnobs,
  resetSensoryTranslationServiceStateForTests,
  SENSORY_MOOD_KNOBS_STORAGE_KEY,
  SENSORY_RAMP_MS,
  SensoryTranslationService,
  sanitizeSensoryMoodKnobs,
  setSensoryMoodKnobs,
  subscribeToSensoryMoodKnobs,
  translateOverloadCeiling,
  translatePredictability,
  verifyFlashGovernorInvariant,
} from '../../src/js/core/services/sensory-translation.ts';

beforeEach(() => {
  localStorage.clear();
  resetSensoryTranslationServiceStateForTests();
});

afterAll(() => {
  localStorage.clear();
  resetSensoryTranslationServiceStateForTests();
});

describe('Sensory translation: clamping & sanitization', () => {
  test('clampOverloadCeiling enforces [0.0, 1.0] and handles invalid inputs', () => {
    expect(clampOverloadCeiling(0)).toBe(MIN_OVERLOAD_CEILING);
    expect(clampOverloadCeiling(0.7)).toBe(0.7);
    expect(clampOverloadCeiling(1.0)).toBe(MAX_OVERLOAD_CEILING);

    // Below min / above max
    expect(clampOverloadCeiling(-0.5)).toBe(MIN_OVERLOAD_CEILING);
    expect(clampOverloadCeiling(1.5)).toBe(MAX_OVERLOAD_CEILING);

    // Non-finite or invalid
    expect(clampOverloadCeiling(Number.NaN)).toBe(DEFAULT_OVERLOAD_CEILING);
    expect(clampOverloadCeiling(Number.POSITIVE_INFINITY)).toBe(
      DEFAULT_OVERLOAD_CEILING,
    );
    expect(clampOverloadCeiling('0.8')).toBe(DEFAULT_OVERLOAD_CEILING);
    expect(clampOverloadCeiling(null)).toBe(DEFAULT_OVERLOAD_CEILING);
    expect(clampOverloadCeiling(undefined)).toBe(DEFAULT_OVERLOAD_CEILING);
  });

  test('clampPredictability enforces [0.0, 1.0] and handles invalid inputs', () => {
    expect(clampPredictability(0)).toBe(MIN_PREDICTABILITY);
    expect(clampPredictability(0.42)).toBe(0.42);
    expect(clampPredictability(1)).toBe(MAX_PREDICTABILITY);

    // Below min / above max
    expect(clampPredictability(-10)).toBe(MIN_PREDICTABILITY);
    expect(clampPredictability(2.5)).toBe(MAX_PREDICTABILITY);

    // Non-finite or invalid
    expect(clampPredictability(Number.NaN)).toBe(DEFAULT_PREDICTABILITY);
    expect(clampPredictability('0.5')).toBe(DEFAULT_PREDICTABILITY);
    expect(clampPredictability(null)).toBe(DEFAULT_PREDICTABILITY);
    expect(clampPredictability(undefined)).toBe(DEFAULT_PREDICTABILITY);
  });

  test('clampBreathingCadence enforces null or [4.0, 12.0]', () => {
    expect(clampBreathingCadence(null)).toBeNull();
    expect(clampBreathingCadence(undefined)).toBeNull();

    // Valid range
    expect(clampBreathingCadence(4.0)).toBe(MIN_BREATHING_CADENCE_SECONDS);
    expect(clampBreathingCadence(6.5)).toBe(6.5);
    expect(clampBreathingCadence(12.0)).toBe(MAX_BREATHING_CADENCE_SECONDS);

    // Clamping to bounds
    expect(clampBreathingCadence(1.0)).toBe(MIN_BREATHING_CADENCE_SECONDS);
    expect(clampBreathingCadence(18.0)).toBe(MAX_BREATHING_CADENCE_SECONDS);

    // Invalid non-numbers
    expect(clampBreathingCadence('6')).toBeNull();
    expect(clampBreathingCadence(Number.NaN)).toBeNull();
    expect(clampBreathingCadence({})).toBeNull();
  });

  test('sanitizeSensoryMoodKnobs validates full object safely', () => {
    expect(sanitizeSensoryMoodKnobs(null)).toEqual(DEFAULT_SENSORY_MOOD_KNOBS);
    expect(sanitizeSensoryMoodKnobs('invalid')).toEqual(
      DEFAULT_SENSORY_MOOD_KNOBS,
    );

    const sanitized = sanitizeSensoryMoodKnobs({
      overloadCeiling: 2.0,
      predictability: -1.0,
      breathingCadenceSeconds: 20,
    });
    expect(sanitized).toEqual({
      overloadCeiling: 1.0,
      predictability: 0.0,
      breathingCadenceSeconds: 12.0,
    });
  });
});

describe('Sensory translation: mathematical translation', () => {
  test('translateOverloadCeiling maps overload ceiling to brightness and motion', () => {
    // Default / full setting (1.0)
    const full = translateOverloadCeiling(1.0);
    expect(full.brightnessCeiling).toBe(1.0);
    expect(full.motionDampener).toBe(1.0);

    // Maximum dampening setting (0.0)
    const zero = translateOverloadCeiling(0.0);
    expect(zero.brightnessCeiling).toBe(MIN_STAGE_BRIGHTNESS);
    expect(zero.motionDampener).toBe(0.0);

    // Mid setting (0.5)
    const mid = translateOverloadCeiling(0.5);
    expect(mid.brightnessCeiling).toBeCloseTo(0.3 + 0.7 * 0.5, 6);
    expect(mid.motionDampener).toBe(0.5);
    // Both outputs reach the stage: the brightness channel and the dampener.
    expect(Object.keys(mid)).toEqual(['brightnessCeiling', 'motionDampener']);
  });

  test('translatePredictability maps the dial to a time constant on a square curve', () => {
    // Zero predictability passes jumps straight through.
    const low = translatePredictability(0.0);
    expect(low.timeConstantSeconds).toBe(0);
    expect(low.smoothingAlpha).toBe(1.0);

    const high = translatePredictability(1.0);
    expect(high.timeConstantSeconds).toBe(MAX_PREDICTABILITY_SECONDS);
    expect(high.smoothingAlpha).toBeCloseTo(
      1 - Math.exp(-1 / 60 / MAX_PREDICTABILITY_SECONDS),
      9,
    );

    const mid = translatePredictability(0.5);
    expect(mid.timeConstantSeconds).toBeCloseTo(
      0.25 * MAX_PREDICTABILITY_SECONDS,
      9,
    );
    // Every output the dial computes is one the frame loop reads.
    expect(Object.keys(mid)).toEqual(['timeConstantSeconds', 'smoothingAlpha']);
  });

  // #1681: the dial was linear in per-frame alpha, so 0 and 0.5 measured the
  // same on the stage. Each step of the slider must now smooth more.
  test('every step along the dial smooths more than the one before', () => {
    let previous = Number.POSITIVE_INFINITY;
    for (let step = 0; step <= 20; step += 1) {
      const alpha = predictabilitySmoothingAlpha(step / 20);
      expect(alpha).toBeLessThan(previous);
      previous = alpha;
    }
    // A quarter of the way up already takes several frames to follow a jump.
    expect(translatePredictability(0.25).timeConstantSeconds).toBeGreaterThan(
      3 / 60,
    );
  });

  test('the smoothing takes the same wall time at any frame rate', () => {
    // One second of steps at 30 fps and at 120 fps closes the same share of
    // a jump.
    const settle = (fps: number) => {
      let value = 0;
      for (let frame = 0; frame < fps; frame += 1) {
        value = applyPredictabilityFilter(value, 1, 0.7, 1000 / fps);
      }
      return value;
    };
    expect(settle(30)).toBeCloseTo(settle(120), 9);
  });

  test('a stored pre-#1681 predictability keeps the smoothing it had', () => {
    // The old default lands on the new default.
    expect(migrateLegacyPredictability(0.5)).toBe(0);
    expect(migrateLegacyPredictability(0)).toBe(0);
    // Old 1.0 was a per-frame alpha of 0.05 at 60 fps.
    const migrated = migrateLegacyPredictability(1);
    expect(predictabilitySmoothingAlpha(migrated)).toBeCloseTo(0.05, 9);
    const old = (p: number) => 0.05 + 0.95 * (1 - p);
    for (const legacy of [0.2, 0.7, 0.9]) {
      expect(
        predictabilitySmoothingAlpha(migrateLegacyPredictability(legacy)),
      ).toBeCloseTo(old(legacy), 9);
    }
    expect(migrateLegacyPredictability('x')).toBe(0);
  });

  test('applyPredictabilityFilter dampens step jumps according to predictability', () => {
    // At 0 a jump from 10 to 20 is instantaneous.
    expect(applyPredictabilityFilter(10, 20, 0.0)).toBe(20);

    // At 1 one 60 fps frame moves it a small share of the way.
    const filteredHigh = applyPredictabilityFilter(10, 20, 1.0);
    expect(filteredHigh).toBeCloseTo(
      10 + predictabilitySmoothingAlpha(1) * 10,
      9,
    );
    expect(filteredHigh).toBeLessThan(10.2);

    // Handles non-finite inputs gracefully
    expect(applyPredictabilityFilter(Number.NaN, 20, 0.5)).toBe(20);
    expect(applyPredictabilityFilter(10, Number.NaN, 0.5)).toBe(10);
  });

  test('calculateBreathingLFO produces exact continuous sinusoidal expansion', () => {
    // Inactive when cadence is null
    expect(calculateBreathingLFO(0, null)).toBe(0);
    expect(calculateBreathingLFO(5.5, null)).toBe(0);

    // Inactive when time is invalid
    expect(calculateBreathingLFO(Number.NaN, 6.0)).toBe(0);

    const cadence = 6.0; // 6-second breathing cycle
    const amp = DEFAULT_BREATHING_LFO_AMPLITUDE; // 0.02

    // t = 0 -> sin(0) = 0
    expect(calculateBreathingLFO(0, cadence)).toBeCloseTo(0, 6);

    // t = 1.5s (T/4) -> peak expansion +0.02
    expect(calculateBreathingLFO(1.5, cadence)).toBeCloseTo(amp, 6);

    // t = 3.0s (T/2) -> return to baseline 0
    expect(calculateBreathingLFO(3.0, cadence)).toBeCloseTo(0, 6);

    // t = 4.5s (3T/4) -> peak contraction -0.02
    expect(calculateBreathingLFO(4.5, cadence)).toBeCloseTo(-amp, 6);

    // t = 6.0s (T) -> full cycle return to 0
    expect(calculateBreathingLFO(6.0, cadence)).toBeCloseTo(0, 6);

    // Periodicity check: f(t) == f(t + T)
    const val1 = calculateBreathingLFO(1.23, cadence);
    const val2 = calculateBreathingLFO(1.23 + cadence, cadence);
    expect(val1).toBeCloseTo(val2, 6);

    // Custom amplitude support
    const customAmp = 0.05;
    expect(calculateBreathingLFO(1.5, cadence, customAmp)).toBeCloseTo(
      customAmp,
      6,
    );
  });
});

describe('Sensory translation: downstream flash governor safety invariant', () => {
  test('composeBrightnessWithGovernor strictly respects governor clamp', () => {
    // Normal case without governor dimming (governor = 1.0)
    expect(composeBrightnessWithGovernor(1.0, 1.0)).toBe(1.0);
    expect(composeBrightnessWithGovernor(0.5, 1.0)).toBe(0.5);

    // Governor active dimming to 0.40
    const dimmed = composeBrightnessWithGovernor(1.0, 0.4);
    expect(dimmed).toBe(0.4); // Cannot exceed governor scale
    expect(verifyFlashGovernorInvariant(dimmed, 0.4)).toBe(true);

    // Both dials dimmed: sensory ceiling 0.5 * governor 0.4 = 0.20
    const doubleDimmed = composeBrightnessWithGovernor(0.5, 0.4);
    expect(doubleDimmed).toBeCloseTo(0.2, 6);
    expect(verifyFlashGovernorInvariant(doubleDimmed, 0.4)).toBe(true);

    // Governor blackout (0.0) -> effective brightness is 0.0
    expect(composeBrightnessWithGovernor(1.0, 0.0)).toBe(0.0);
    expect(composeBrightnessWithGovernor(0.0, 1.0)).toBe(0.0);
  });

  test('governor scale strictly bounds effective brightness across all value combinations', () => {
    const testValues = [0.0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0];
    for (const sensory of testValues) {
      for (const governor of testValues) {
        const effective = composeBrightnessWithGovernor(sensory, governor);
        expect(effective).toBeLessThanOrEqual(governor + 1e-9);
        expect(effective).toBeLessThanOrEqual(sensory + 1e-9);
        expect(verifyFlashGovernorInvariant(effective, governor)).toBe(true);
      }
    }
  });
});

describe('Sensory translation: service & subscription lifecycle', () => {
  test('initializes with default values and translates frames', () => {
    const service = new SensoryTranslationService();
    expect(service.getKnobs()).toEqual(DEFAULT_SENSORY_MOOD_KNOBS);

    const frame = service.translate(0, 1.0);
    expect(frame.brightnessCeiling).toBe(1.0);
    expect(frame.motionDampener).toBe(1.0);
    expect(frame.smoothingAlpha).toBe(1);
    expect(frame.breathingExpansionFactor).toBe(0);
    expect(frame.effectiveBrightness).toBe(1.0);
  });

  test('setKnobs updates state, notifies subscribers, and persists to storage', () => {
    const service = new SensoryTranslationService();
    let notifiedKnobs: unknown = null;

    const unsubscribe = service.subscribe((knobs) => {
      notifiedKnobs = knobs;
    });

    service.setKnobs({
      overloadCeiling: 0.6,
      predictability: 0.8,
      breathingCadenceSeconds: 8.0,
    });

    expect(service.getKnobs()).toEqual({
      overloadCeiling: 0.6,
      predictability: 0.8,
      breathingCadenceSeconds: 8.0,
    });
    expect(notifiedKnobs).toEqual({
      overloadCeiling: 0.6,
      predictability: 0.8,
      breathingCadenceSeconds: 8.0,
    });

    // Check storage persistence
    const stored = localStorage.getItem(SENSORY_MOOD_KNOBS_STORAGE_KEY);
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored as string);
    expect(parsed.overloadCeiling).toBe(0.6);
    expect(parsed.predictability).toBe(0.8);
    expect(parsed.breathingCadenceSeconds).toBe(8.0);

    // Unsubscribe verification
    unsubscribe();
    notifiedKnobs = null;
    service.setKnobs({ overloadCeiling: 0.2 });
    expect(notifiedKnobs).toBeNull();
  });

  test('resetKnobs restores defaults and notifies subscribers', () => {
    const service = new SensoryTranslationService();
    service.setKnobs({
      overloadCeiling: 0.3,
      predictability: 0.1,
      breathingCadenceSeconds: 4.0,
    });

    const reset = service.resetKnobs();
    expect(reset).toEqual(DEFAULT_SENSORY_MOOD_KNOBS);
    expect(service.getKnobs()).toEqual(DEFAULT_SENSORY_MOOD_KNOBS);
  });

  test('singleton exports coordinate through shared service', () => {
    expect(getSensoryMoodKnobs()).toEqual(DEFAULT_SENSORY_MOOD_KNOBS);

    let observed: unknown = null;
    const unsub = subscribeToSensoryMoodKnobs((k) => {
      observed = k;
    });

    setSensoryMoodKnobs({
      overloadCeiling: 0.75,
      breathingCadenceSeconds: 6.0,
    });

    expect(getSensoryMoodKnobs().overloadCeiling).toBe(0.75);
    expect(getSensoryMoodKnobs().breathingCadenceSeconds).toBe(6.0);
    expect((observed as { overloadCeiling?: number })?.overloadCeiling).toBe(
      0.75,
    );

    resetSensoryMoodKnobs();
    expect(getSensoryMoodKnobs()).toEqual(DEFAULT_SENSORY_MOOD_KNOBS);
    unsub();
  });

  test('dials saved before #1681 load on the new scale and are saved back', () => {
    localStorage.setItem(
      SENSORY_MOOD_KNOBS_STORAGE_KEY,
      JSON.stringify({
        overloadCeiling: 0.7,
        predictability: 1,
        breathingCadenceSeconds: null,
      }),
    );
    const service = new SensoryTranslationService();
    const knobs = service.getKnobs();
    expect(knobs.overloadCeiling).toBe(0.7);
    expect(knobs.predictability).toBeCloseTo(migrateLegacyPredictability(1), 9);
    const saved = JSON.parse(
      localStorage.getItem(SENSORY_MOOD_KNOBS_STORAGE_KEY) as string,
    );
    expect(saved.predictabilityScale).toBe(2);
    // Loading again does not migrate a second time.
    expect(new SensoryTranslationService().getKnobs().predictability).toBe(
      knobs.predictability,
    );

    // Someone who never touched the dial had the old default saved.
    localStorage.setItem(
      SENSORY_MOOD_KNOBS_STORAGE_KEY,
      JSON.stringify({ overloadCeiling: 0.4, predictability: 0.5 }),
    );
    expect(new SensoryTranslationService().getKnobs().predictability).toBe(
      DEFAULT_PREDICTABILITY,
    );
  });

  test('service reloads persisted values across instances', () => {
    const s1 = new SensoryTranslationService();
    s1.setKnobs({ overloadCeiling: 0.45, predictability: 0.85 });

    // New instance loads from localStorage
    const s2 = new SensoryTranslationService();
    expect(s2.getKnobs().overloadCeiling).toBe(0.45);
    expect(s2.getKnobs().predictability).toBe(0.85);
  });
});

describe('Sensory translation: overload ramps', () => {
  const clocked = (initial: number) => {
    let now = 1000;
    const service = new SensoryTranslationService(
      { overloadCeiling: initial },
      () => now,
    );
    return {
      service,
      at: (ms: number) => {
        now = 1000 + ms;
      },
    };
  };

  test('a ramped change eases the stage from the old value to the new one', () => {
    const { service, at } = clocked(1.0);
    service.setKnobs({ overloadCeiling: 0.3 }, { rampMs: SENSORY_RAMP_MS });

    // The dial (and storage) hold the target at once; the stage eases.
    expect(service.getKnobs().overloadCeiling).toBe(0.3);
    expect(service.getAppliedOverloadCeiling()).toBe(1.0);
    expect(service.isRamping()).toBe(true);

    at(SENSORY_RAMP_MS / 4);
    const quarter = service.getAppliedOverloadCeiling();
    at(SENSORY_RAMP_MS / 2);
    expect(service.getAppliedOverloadCeiling()).toBeCloseTo(0.65, 6);
    // Eased: the first quarter covers less than a quarter of the distance.
    expect(1.0 - quarter).toBeLessThan(0.7 / 4);
    expect(service.translate(0).motionDampener).toBeCloseTo(0.65, 6);

    at(SENSORY_RAMP_MS);
    expect(service.getAppliedOverloadCeiling()).toBe(0.3);
    expect(service.isRamping()).toBe(false);
  });

  test('a change without a ramp reaches the stage at once', () => {
    const { service } = clocked(1.0);
    service.setKnobs({ overloadCeiling: 0.3 });
    expect(service.getAppliedOverloadCeiling()).toBe(0.3);
    expect(service.isRamping()).toBe(false);
  });

  test('an interrupted ramp continues from where the stage is, without a jump', () => {
    const { service, at } = clocked(1.0);
    service.setKnobs({ overloadCeiling: 0.3 }, { rampMs: SENSORY_RAMP_MS });
    at(SENSORY_RAMP_MS / 2);
    const midway = service.getAppliedOverloadCeiling();

    service.setKnobs({ overloadCeiling: 1.0 }, { rampMs: SENSORY_RAMP_MS });
    expect(service.getAppliedOverloadCeiling()).toBeCloseTo(midway, 9);
    at(SENSORY_RAMP_MS / 2 + SENSORY_RAMP_MS);
    expect(service.getAppliedOverloadCeiling()).toBe(1.0);
  });

  test('a dragged slider cancels a running ramp', () => {
    const { service, at } = clocked(1.0);
    service.setKnobs({ overloadCeiling: 0.3 }, { rampMs: SENSORY_RAMP_MS });
    at(500);
    service.setKnobs({ overloadCeiling: 0.8 });
    expect(service.getAppliedOverloadCeiling()).toBe(0.8);
    expect(service.isRamping()).toBe(false);
  });
});
