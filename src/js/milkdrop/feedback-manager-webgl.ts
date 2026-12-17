import { getDeviceTier, isLowOrMidDeviceTier } from '../core/device-profile.ts';
import { getActiveQualityPreset } from '../core/state/quality-preset-store.ts';
import { isMobileDevice } from '../utils/browser/device-detect';
import {
  getFeedbackBackendProfile,
  type MilkdropBackendBehavior,
  WEBGL_MILKDROP_BACKEND_BEHAVIOR,
} from './backend-behavior';
import { createSharedMilkdropFeedbackManager } from './feedback-manager-shared.ts';

const BATTERY_SAVER_QUALITY_PRESET_ID = 'performance';

/**
 * 8-bit (RGBA8) feedback targets on the weakest devices: the low device tier,
 * or a session started on Battery saver. Half-float targets move twice the
 * bytes per pixel through every warp, blend, blur and composite pass, and
 * some older mobile GPUs cannot render to them at all. MilkDrop itself drew
 * its feedback loop into 8-bit surfaces, so presets were authored against
 * this precision; the cost is some banding in slow dark fades.
 *
 * Read once, when the feedback chain is created: changing the preset
 * mid-session keeps the format until the next load.
 */
function shouldUse8BitFeedback(): boolean {
  try {
    if (getDeviceTier() === 'low') {
      return true;
    }
    return getActiveQualityPreset().id === BATTERY_SAVER_QUALITY_PRESET_ID;
  } catch {
    return false;
  }
}

export function resolveWebGLFeedbackBehavior({
  mobile,
  eightBit,
  lowTier = false,
}: {
  mobile: boolean;
  eightBit: boolean;
  lowTier?: boolean;
}): MilkdropBackendBehavior {
  return {
    ...WEBGL_MILKDROP_BACKEND_BEHAVIOR,
    ...(mobile || lowTier
      ? {
          feedbackProfile: getFeedbackBackendProfile('webgl', {
            mobile,
            lowTier,
          }),
        }
      : {}),
    useHalfFloatFeedback: !eightBit,
  };
}

export function createMilkdropWebGLFeedbackManager(
  width: number,
  height: number,
) {
  return createSharedMilkdropFeedbackManager(
    width,
    height,
    resolveWebGLFeedbackBehavior({
      mobile: isMobileDevice(),
      eightBit: shouldUse8BitFeedback(),
      lowTier: isLowOrMidDeviceTier(),
    }),
  );
}
