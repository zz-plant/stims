/**
 * Ties the flash governor (the `flash-guard` package) to the Stims stage.
 *
 * The package owns the WCAG decision, the sampler and the loop that connects
 * them; this module supplies the four things only the app knows:
 *
 * - When to sample. Frames come from the render loops' frame-drawn
 *   notification (`core/frame-drawn.ts`), in the same task as the draw. Read
 *   from a separate requestAnimationFrame callback, a WebGPU canvas came back
 *   fully transparent and a WebGL one (no preserveDrawingBuffer outside agent
 *   mode) at about a quarter of its on-screen brightness, so the governor
 *   never saw a flash in production.
 * - Whether to act. Gated on the `reduceFlashing` accessibility preference,
 *   which already means "do not hand me strobing content" for the catalog.
 *   Clamping live output is the runtime half of the same promise, and the
 *   preference defaults on unless the visitor has saved an opt-out.
 * - Who hears about the fallback. A sampler that gives up on its worker reads
 *   on the main thread, the most expensive path on the devices likeliest to
 *   reach it, and nothing on screen would say so.
 * - Where the mitigation goes. The stage's CSS brightness filter is shared
 *   with the visitor's comfort ceiling, so the governor writes its channel
 *   through `stage-luminance.ts` and reads the composed scale back for its
 *   feedback correction.
 */
import {
  createFlashController,
  createFlashSampler,
  type FlashController,
  type FlashControllerOptions,
} from 'flash-guard';
import {
  getActiveAccessibilityPreference,
  subscribeToAccessibilityPreference,
} from '../accessibility-preferences.ts';
import { subscribeToFrameDrawn } from '../frame-drawn.ts';
import { noteFieldReportFlashDecision } from './field-reports.ts';
import {
  noteSubstitution,
  setPresetFlashGuardProbe,
} from './preset-telemetry.ts';
import {
  setStageLuminanceChannel,
  stageLuminanceScale,
} from './stage-luminance.ts';

/**
 * The package's controller options, with the app's frame source and
 * preference gate as defaults. Tests override them to run without a DOM.
 */
export type FlashSafetyOptions = FlashControllerOptions;

export function createFlashSafetyController(
  options: FlashSafetyOptions,
): FlashController {
  const isEnabled =
    options.isEnabled ??
    (() => getActiveAccessibilityPreference().reduceFlashing);
  const sampler =
    options.sampler ??
    createFlashSampler({
      onOffThreadChange: (offThread) => {
        if (!offThread) noteSubstitution('flash-sampler-main-thread', '');
      },
    });
  const controller = createFlashController({
    subscribeToFrames: subscribeToFrameDrawn,
    ...options,
    sampler,
    isEnabled,
    // Counts flashes and dimmed time for an opted-in field report.
    onDecision: (decision, nowMs) => {
      noteFieldReportFlashDecision(decision, nowMs);
      options.onDecision?.(decision, nowMs);
    },
  });
  setPresetFlashGuardProbe(() => ({
    enabled: isEnabled(),
    offThread: sampler.offThread,
  }));

  // A preference change should take effect now, not on the next strobe.
  const unsubscribe = subscribeToAccessibilityPreference(() => {
    if (!isEnabled()) controller.release();
  });

  return {
    ...controller,
    stop: () => {
      unsubscribe();
      controller.stop();
    },
  };
}

/**
 * Applies a luminance scale to a stage element as a CSS brightness filter.
 *
 * Writes through `stage-luminance.ts` rather than touching `style.filter`
 * directly: the visitor's comfort ceiling shares that one property, and the
 * governor would overwrite it every frame.
 */
export function createStageLuminanceApplier(stage: HTMLElement) {
  return (scale: number) => {
    setStageLuminanceChannel(stage, 'governor', scale);
  };
}

/**
 * The composed scale the governor should judge its samples through: its own
 * channel times the presentation (blackout) channel, but NOT the visitor's
 * comfort ceiling.
 *
 * Paired with the applier above so a caller cannot wire one without the
 * other and leave the governor reading its own channel.
 *
 * The ceiling is deliberately excluded. A recording carries the governor and
 * the blackout but omits the ceiling (a comfort setting for this screen, not
 * for the file), so the governor must decide against that same content: if it
 * were fed the ceiling too, a swing the ceiling made sub-threshold would read
 * as "already mitigated", the governor would hold back, and the recording —
 * which has no ceiling — would encode the flash at full strength. Over-clamping
 * the live view when a ceiling is active is the safe direction; under-clamping
 * the recording is not.
 */
export function createStageCompositedScale(stage: HTMLElement) {
  return () => stageLuminanceScale(stage, ['governor', 'presentation']);
}
