/**
 * Applies an autonomous visual session to a running toy runtime.
 *
 * `core/visual-session.ts` decides what the session is (preview, running,
 * paused, stopped; which driver; whether audio is heard or modulates).
 * `core/simulation-clock.ts` owns time. This controller is the only place
 * the two meet the runtime, so the engine session gains one narrow
 * vocabulary instead of learning the state machine itself:
 *
 * - preview, paused and the `still` driver hold the picture and pause the
 *   clock, so nothing moves and the canvas keeps a stationary frame;
 * - running releases the hold and resumes the clock without a jump;
 * - the scene reads the absent signal (silence), never the decorative sine
 *   spectrum the idle preview uses. Live-audio modulation inside a session
 *   needs the audio loop, which autonomous sessions do not start yet, so the
 *   modulation switch is recorded but the runtime stays on the absent signal;
 * - stop hands frame time back to the frame drivers and the decorative
 *   preview, exactly as a session without this controller behaves.
 *
 * No audio context is created here. Turning sound or audio modulation on is
 * an explicit call, and the engine session decides how to start audio.
 */
import {
  createSimulationClock,
  type SimulationClock,
} from '../../core/simulation-clock.ts';
import type { ToyRuntimeInstance } from '../../core/toy-runtime.ts';
import {
  type AudioOutput,
  type AutonomousDriver,
  createVisualSession,
  isClockRunning,
  type VisualSession,
  type VisualSessionOptions,
  type VisualSessionState,
} from '../../core/visual-session.ts';

type RuntimeSurface = Pick<
  ToyRuntimeInstance,
  | 'setFrameHold'
  | 'stepHeldFrame'
  | 'isFrameHeld'
  | 'setSceneSignal'
  | 'attachSimulationClock'
>;

export interface VisualSessionController {
  /** Open a session in its stationary preview. Replaces any earlier one. */
  begin(options: VisualSessionOptions): VisualSessionState;
  start(): VisualSessionState | null;
  pause(): VisualSessionState | null;
  resume(): VisualSessionState | null;
  /** Leave the session; the runtime goes back to its ordinary drivers. */
  stop(): VisualSessionState | null;
  setDriver(driver: AutonomousDriver): VisualSessionState | null;
  setAudioOutput(output: AudioOutput): VisualSessionState | null;
  setAudioModulation(enabled: boolean): VisualSessionState | null;
  /** Render one more stationary frame while held (a preset finished loading). */
  refreshStill(): boolean;
  /**
   * Report whether the renderer can draw yet. The preview's first stationary
   * frame is queued when the session begins, but a slow renderer or WebGPU
   * adapter can still be attaching then, and the frame loop drops a frame it
   * has nothing to draw with. When the renderer becomes ready while the
   * picture is held, one more stationary frame is queued so the preview (or a
   * Still session) is never left blank.
   */
  noteRendererReady(ready: boolean): boolean;
  /** Re-apply the session to the runtime (after it remounts or a hold was released). */
  reapply(): void;
  getState(): VisualSessionState | null;
  getClock(): SimulationClock | null;
  /** True while a session wants the picture held. */
  wantsHold(): boolean;
}

export function createVisualSessionController({
  getRuntime,
  onChange,
}: {
  getRuntime: () => RuntimeSurface | null;
  onChange?: (state: VisualSessionState | null) => void;
}): VisualSessionController {
  let session: VisualSession | null = null;
  let clock: SimulationClock | null = null;
  let unsubscribe: (() => void) | null = null;
  let rendererReady = false;

  const wantsHold = () => {
    const state = session?.getState();
    if (!state || state.phase === 'stopped') return false;
    return !isClockRunning(state);
  };

  const apply = () => {
    const runtime = getRuntime();
    const state = session?.getState() ?? null;
    if (!state || state.phase === 'stopped') {
      runtime?.attachSimulationClock?.(null);
      runtime?.setSceneSignal?.('synthetic');
      return;
    }
    if (!clock) return;
    runtime?.attachSimulationClock?.(clock);
    // 'synthetic' would feed the idle preview's decorative sine spectrum,
    // which is exactly the fake soundtrack a session must never show.
    runtime?.setSceneSignal?.('absent');
    if (isClockRunning(state)) {
      clock.resume();
      runtime?.setFrameHold?.(false);
    } else {
      clock.pause();
      runtime?.setFrameHold?.(true);
    }
  };

  const finish = () => {
    unsubscribe?.();
    unsubscribe = null;
    const runtime = getRuntime();
    runtime?.attachSimulationClock?.(null);
    runtime?.setSceneSignal?.('synthetic');
    runtime?.setFrameHold?.(false);
  };

  const act = (
    fn: (current: VisualSession) => VisualSessionState,
  ): VisualSessionState | null => {
    if (!session) return null;
    return fn(session);
  };

  return {
    begin(options) {
      finish();
      session = createVisualSession(options);
      clock = createSimulationClock({ seed: session.getState().seed });
      clock.pause();
      unsubscribe = session.subscribe((state) => {
        if (state.phase === 'stopped') {
          finish();
        } else {
          apply();
        }
        onChange?.(state);
      });
      apply();
      // Draw one stationary frame so the preview is a picture, not a blank.
      getRuntime()?.stepHeldFrame?.();
      const state = session.getState();
      onChange?.(state);
      return state;
    },

    start: () => act((current) => current.start()),
    pause: () => act((current) => current.pause()),
    resume: () => act((current) => current.resume()),
    stop() {
      const state = act((current) => current.stop());
      session = null;
      clock = null;
      onChange?.(null);
      return state;
    },
    setDriver: (driver) => act((current) => current.setDriver(driver)),
    setAudioOutput: (output) =>
      act((current) => current.setAudioOutput(output)),
    setAudioModulation: (enabled) =>
      act((current) => current.setAudioModulation(enabled)),

    refreshStill() {
      if (!wantsHold()) return false;
      return getRuntime()?.stepHeldFrame?.() ?? false;
    },

    noteRendererReady(ready) {
      const becameReady = ready && !rendererReady;
      rendererReady = ready;
      if (!becameReady || !wantsHold()) return false;
      return getRuntime()?.stepHeldFrame?.() ?? false;
    },

    reapply: apply,
    getState: () => session?.getState() ?? null,
    getClock: () => clock,
    wantsHold,
  };
}
