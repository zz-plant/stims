/**
 * Photosensitivity profile for a preset, and the one place a measurement is
 * turned into a risk level.
 *
 * This type existed in frontend/contracts.ts with no producer and no
 * consumer — nothing wrote it, nothing read it, and zero of the 1787
 * catalog entries carried one, even though the WCAG 2.3.1 instrument
 * (scripts/analyze-preset-flash.ts) has been shipping the whole time. It
 * lives in core now because both the merge script and the UI need it, and
 * because there must be a single definition of where the bands fall (the
 * classifier is `flash-guard`'s): a warning in the UI and a filter in Browse
 * are worthless if they disagree about what "high" means.
 *
 * WCAG 2.3.1 sets the general and red flash threshold at 3 flashes per
 * second. That is the line for "flags for review", not a medical
 * determination — see the caveats on classifyFlashRisk.
 */

import type {
  FlashRiskLevel,
  FlashMeasurement as RiskMeasurement,
} from 'flash-guard';
import { classifyFlashRisk } from 'flash-guard';

/**
 * The risk bands, their classifier and their labels come from `flash-guard`,
 * so the catalog, the Browse filter and the live governor share one
 * definition of where "high" starts. The WCAG limit is re-exported under
 * its old name for the merge script and the UI.
 */
export {
  classifyFlashRisk,
  describeFlashRisk,
  FLASHES_PER_SECOND_LIMIT as WCAG_FLASHES_PER_SECOND_LIMIT,
  type FlashRiskLevel,
} from 'flash-guard';

export type PresetSensoryProfile = {
  flashRiskLevel: FlashRiskLevel;
  maxTransitionsPerSecondEstimate: number;
  meanLuminance: number;
  /**
   * Luminance swing of the preset's strongest flash, the audit's
   * `maxFlashLuminanceDelta`; what the governor is primed from
   * (`primingHoldForMeasurement`). Absent on profiles measured before the
   * audit recorded it.
   */
  maxLuminanceDelta?: number;
  /** ISO timestamp of the lab run that produced this entry. */
  measuredAt: string;
};

/**
 * The measurement a profile is built from: what the classifier reads, plus
 * the figures the stored profile keeps. Structurally a subset of the lab's
 * FlashAnalysis.
 */
export type FlashMeasurement = RiskMeasurement & {
  meanLuminance: number;
  /** Std-dev of frame-to-frame luminance change. */
  luminanceVolatility: number;
  /** Swing of the strongest flash; absent from reports that predate it. */
  maxFlashLuminanceDelta?: number;
};

/** Build the stored profile from a measurement plus the run's timestamp. */
export function toSensoryProfile(
  measurement: FlashMeasurement,
  measuredAt: string,
): PresetSensoryProfile {
  return {
    flashRiskLevel: classifyFlashRisk(measurement),
    maxTransitionsPerSecondEstimate: Math.max(
      measurement.peakFlashesPerSecond,
      measurement.peakRedFlashesPerSecond,
    ),
    meanLuminance: measurement.meanLuminance,
    // The swing of the strongest flash, never the volatility: a standard
    // deviation of frame means is not the size of any swing, so a clamp
    // sized from it was arbitrary. Left out when the report has no swing,
    // and priming falls back to its gentle default.
    ...(typeof measurement.maxFlashLuminanceDelta === 'number'
      ? { maxLuminanceDelta: measurement.maxFlashLuminanceDelta }
      : {}),
    measuredAt,
  };
}

/** True when this preset should carry a visible photosensitivity warning. */
export function warnsForPhotosensitivity(
  profile: PresetSensoryProfile | undefined,
): boolean {
  return profile?.flashRiskLevel === 'high';
}

/**
 * Whether a "reduce flashing" preference should hide this preset.
 *
 * Unmeasured presets are *kept*, not hidden. Hiding them would silently
 * shrink the catalog to whatever the lab happens to have covered and would
 * imply the remainder had been cleared, which is the opposite of true.
 * The UI's job is to say the risk is unknown, not to pretend it is high.
 */
export function hiddenByFlashPreference(
  profile: PresetSensoryProfile | undefined,
): boolean {
  return profile?.flashRiskLevel === 'high';
}

/**
 * Whether a stream overlay (`?stream=1`, core/stream-mode.ts) may show this
 * preset.
 *
 * The opposite default to {@link hiddenByFlashPreference}: only presets the
 * audit *measured* at 'none' or 'low' pass. A sitting visitor who chose
 * Reduce flashing keeps unmeasured presets because hiding them would imply
 * the rest were cleared. A stream is different: whoever sets it up cannot
 * watch every preset first, and thousands of viewers they never meet see
 * whatever autoplay picks, so an unknown counts as a no. 'medium' fails too:
 * its band starts at 2 flashes a second, close enough to the WCAG 3/s limit
 * that a one-second window cannot vouch for it.
 */
export function isSafeForStream(
  profile: PresetSensoryProfile | undefined,
): boolean {
  return (
    profile?.flashRiskLevel === 'none' || profile?.flashRiskLevel === 'low'
  );
}
