import { primingHoldForMeasurement } from 'flash-guard';
import { useEffect, useRef } from 'react';
import {
  getActiveAccessibilityPreference,
  subscribeToAccessibilityPreference,
} from '../../core/accessibility-preferences.ts';
import type { PresetSensoryProfile } from '../../core/sensory-profile.ts';
import {
  createFlashSafetyController,
  createStageCompositedScale,
} from '../../core/services/flash-safety.ts';
import {
  getSensoryBrightnessCeiling,
  isSensoryRampActive,
  subscribeToSensoryMoodKnobs,
} from '../../core/services/sensory-translation.ts';
import {
  FLASH_CALM_ENTER_SCALE,
  FLASH_CALM_EXIT_SCALE,
  setStageFlashCalm,
  setStageLuminanceChannel,
} from '../../core/services/stage-luminance.ts';

/**
 * Runs the WCAG flash governor over whatever the stage is currently showing.
 *
 * The canvas is created by the renderer after mount and replaced whenever the
 * backend changes, so this watches the stage for it rather than taking it as
 * a prop — the same reason `use-stage-canvas-sync.ts` uses a MutationObserver.
 * Attaching to a stale canvas would silently protect nothing.
 *
 * Gated inside the controller on the `reduceFlashing` accessibility
 * preference, so this hook can stay mounted unconditionally.
 *
 * `activeProfile` is the catalog's offline measurement for the preset now on
 * screen. It is what lets the governor start clamped on content already
 * known to flash, instead of rediscovering it a flash at a time — the
 * reactive path's one structural weakness. The hold it implies is kept and
 * applied to every controller this hook creates, because the profile
 * usually arrives before the renderer has made its canvas, and a controller
 * built for a new canvas would otherwise start unprimed on the same preset.
 */
export function useFlashSafety(
  stageRef: { current: HTMLDivElement | null },
  activeProfile?: PresetSensoryProfile,
) {
  const controllerRef = useRef<ReturnType<
    typeof createFlashSafetyController
  > | null>(null);
  const primingHoldRef = useRef(0);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof requestAnimationFrame !== 'function') {
      return;
    }

    // Held in an object, not reassigned locals, so React Compiler compiles
    // this hook (#1540).
    const attached: {
      controller: ReturnType<typeof createFlashSafetyController> | null;
      canvas: HTMLCanvasElement | null;
    } = { controller: null, canvas: null };

    const attach = () => {
      const canvas = stage.querySelector('canvas');
      if (canvas === attached.canvas) return;

      attached.controller?.stop();
      attached.controller = null;
      controllerRef.current = null;
      attached.canvas = null;
      setStageFlashCalm(stage, false);

      if (!(canvas instanceof HTMLCanvasElement)) return;
      attached.canvas = canvas;
      const calm = { active: false };
      const readComposited = createStageCompositedScale(stage);
      const controller = createFlashSafetyController({
        canvas,
        applyLuminanceScale: (scale) => {
          // Below the readable floor, brightness dimming would turn dark
          // content black. Switch to the fixed contrast-compressed view
          // instead: it keeps the picture visible and cannot flash.
          if (scale < FLASH_CALM_ENTER_SCALE) {
            if (!calm.active) {
              calm.active = true;
              setStageFlashCalm(stage, true);
            }
            setStageLuminanceChannel(stage, 'governor', 1);
            return;
          }
          if (calm.active && scale >= FLASH_CALM_EXIT_SCALE) {
            calm.active = false;
            setStageFlashCalm(stage, false);
          }
          setStageLuminanceChannel(stage, 'governor', calm.active ? 1 : scale);
        },
        // The governor's own channel plus the blackout, not the visitor's
        // comfort ceiling. A recording carries the governor and the blackout
        // but omits the ceiling, so the governor must decide against that
        // same content; feeding it the ceiling too would let a swing the
        // ceiling made sub-threshold through at full strength in the file.
        // Over-clamping the live view while a ceiling is active is the safe
        // direction; under-clamping the recording is not. In the calm view
        // the raw canvas is judged unmodified so the governor keeps sampling
        // the real strobe until the content calms down.
        compositedScale: () => (calm.active ? 1 : readComposited()),
      });
      attached.controller = controller;
      controllerRef.current = controller;
      if (primingHoldRef.current > 0) controller.prime(primingHoldRef.current);
      controller.start();
    };

    attach();

    const observer =
      typeof MutationObserver === 'function'
        ? new MutationObserver(attach)
        : null;
    observer?.observe(stage, { subtree: true, childList: true });

    // A drawing-buffer resize (e.g. the editor closing and restoring the
    // stage size) is a layout discontinuity, not a flash: the feedback
    // restarts and the canvas luma dips for a few frames, but the content
    // did not strobe. Treating that dip as a flash clamped the governor to
    // ~0.1 and read as a black stage (#1408). Reset the governor's history
    // and release the mitigation on a real size change so it does not.
    const lastSize = { width: stage.clientWidth, height: stage.clientHeight };
    const resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            const w = stage.clientWidth;
            const h = stage.clientHeight;
            if (w === lastSize.width && h === lastSize.height) return;
            lastSize.width = w;
            lastSize.height = h;
            controllerRef.current?.release();
          })
        : null;
    resizeObserver?.observe(stage);

    return () => {
      observer?.disconnect();
      resizeObserver?.disconnect();
      attached.controller?.stop();
      controllerRef.current = null;
      setStageFlashCalm(stage, false);
    };
  }, [stageRef]);

  // Separate effect: the preset changes far more often than the canvas does,
  // and rebuilding the controller on every switch would throw away the
  // window the governor is mid-way through measuring. The hold is stored
  // first, so a controller that attaches later still gets it, and a preset
  // with no hold clears it rather than leaving the last one's behind.
  useEffect(() => {
    const hold = activeProfile ? primingHoldForMeasurement(activeProfile) : 0;
    primingHoldRef.current = hold;
    if (hold > 0) {
      controllerRef.current?.prime(hold);
    }
  }, [activeProfile]);
}

/**
 * Holds the visitor's brightness ceiling on the stage.
 *
 * Separate from the governor's own effect and deliberately not gated on
 * `reduceFlashing`: this one is a comfort preference someone set on purpose,
 * and it applies whether or not they also asked for flash mitigation. Both
 * write through `stage-luminance.ts`, which composes them.
 */
export function useStageBrightness(stageRef: {
  current: HTMLDivElement | null;
}) {
  const appliedToRef = useRef<HTMLDivElement | null>(null);

  // Deliberately no dependency array. The stage arrives through a ref, so
  // there is no value whose change announces it — a version of this keyed on
  // [stageRef] ran exactly once, and on any commit order where the stage
  // mounts later it found null and never applied the ceiling again for the
  // rest of the session. That is a silent failure of a setting the
  // preference calls a real limit rather than a hint.
  //
  // Re-checking each commit is cheap: setStageLuminanceChannel early-returns
  // when the channel has not moved, so the steady state is one comparison.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    appliedToRef.current = stage;
    setStageLuminanceChannel(
      stage,
      'ceiling',
      getActiveAccessibilityPreference().stageBrightness,
    );
  });

  useEffect(() => {
    const unsubscribe = subscribeToAccessibilityPreference((preference) => {
      const stage = stageRef.current ?? appliedToRef.current;
      if (!stage) return;
      setStageLuminanceChannel(stage, 'ceiling', preference.stageBrightness);
    });

    return () => {
      unsubscribe();
      // Leaving the ceiling engaged on a stage this hook no longer owns
      // would dim a canvas nothing is watching. Released against the stage we
      // actually wrote to: by teardown the ref may already be null.
      const stage = appliedToRef.current;
      if (stage) setStageLuminanceChannel(stage, 'ceiling', 1);
      appliedToRef.current = null;
    };
  }, [stageRef]);
}

/**
 * Holds the sensory mood dial's brightness ceiling on the stage, composing
 * with the visitor's comfort ceiling and the flash governor. Multiplicative,
 * same as the other channels. A one-shot change (a voice command, a palette
 * action) eases in over a few seconds, so this writes every frame until the
 * ramp ends.
 */
export function useStageSensoryBrightness(stageRef: {
  current: HTMLDivElement | null;
}) {
  const appliedToRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    appliedToRef.current = stage;
    setStageLuminanceChannel(stage, 'sensory', getSensoryBrightnessCeiling());
  });

  useEffect(() => {
    // An object, not a reassigned `let`, so React Compiler compiles this
    // hook (#1540).
    const ramp = { frame: 0 };
    const write = () => {
      ramp.frame = 0;
      const stage = stageRef.current ?? appliedToRef.current;
      if (!stage) return;
      setStageLuminanceChannel(stage, 'sensory', getSensoryBrightnessCeiling());
      if (isSensoryRampActive()) ramp.frame = requestAnimationFrame(write);
    };
    const unsubscribe = subscribeToSensoryMoodKnobs(() => {
      if (ramp.frame) cancelAnimationFrame(ramp.frame);
      write();
    });

    return () => {
      unsubscribe();
      if (ramp.frame) cancelAnimationFrame(ramp.frame);
      const stage = appliedToRef.current;
      if (stage) setStageLuminanceChannel(stage, 'sensory', 1);
      appliedToRef.current = null;
    };
  }, [stageRef]);
}
