/**
 * Autonomous visual sessions: a visual phenomenon to inhabit without sound.
 *
 * The public session contract used to start from an AudioSource. This module
 * is the other half: a session whose lifecycle and clock belong to the
 * visuals, so a viewer can watch without music, a microphone prompt or a
 * simulated soundtrack. It is a small, pure state machine; the engine session
 * (`frontend/engine/milkdrop-engine-session.ts`) applies its decisions to the
 * runtime.
 *
 * Driver contract
 * ---------------
 * - `autonomous`: the simulation clock and the scene's own oscillators drive
 *   motion. No audio context is created and no device permission is asked.
 * - `touch`: autonomous, plus pointer input may disturb the scene.
 * - `still`: one stationary frame. Nothing advances until the viewer changes
 *   the driver. Reduced motion resolves to this.
 * - `audio`: the existing audio-driven session (`?audio=`). Not managed here;
 *   listed so a session can say which driver is in charge.
 *
 * Audio is two independent switches, never one
 * ---------------------------------------------
 * `audioOutput` is whether sound is heard (`none`, `muted`, `audible`).
 * `audioModulation` is whether sound moves the picture. Muted audio can still
 * modulate; audible audio can leave the picture alone. Changing either never
 * resets the visual field or the clock.
 *
 * Absent audio semantics
 * ----------------------
 * When `audioModulation` is off, the scene reads the absent signal
 * ({@link ABSENT_AUDIO_SIGNAL}): every spectrum bin is 0 and the waveform
 * sits at its centre line (128). MilkDrop's `bass`, `mid` and `treb` (and
 * their `_att` forms) therefore read as 0, which presets see as silence.
 * Nothing synthesises a fake soundtrack: the decorative sine spectrum the idle
 * preview uses is never fed to an autonomous session.
 *
 * Consent
 * -------
 * A session opens in `preview`: one stationary frame. Motion starts only on an
 * explicit `start()`, and sound only on an explicit `setAudioOutput()`. A link
 * can choose the driver but cannot start motion or sound by itself.
 */

import {
  getMotionScale,
  isFreezeFrameActive,
} from './accessibility-preferences.ts';

export type VisualDriver = 'autonomous' | 'touch' | 'still' | 'audio';
export type AutonomousDriver = Exclude<VisualDriver, 'audio'>;
export type AudioOutput = 'none' | 'muted' | 'audible';
export type VisualSessionPhase = 'preview' | 'running' | 'paused' | 'stopped';

export const AUTONOMOUS_DRIVERS: readonly AutonomousDriver[] = [
  'autonomous',
  'touch',
  'still',
];

/** What an autonomous scene reads in place of audio when modulation is off. */
export const ABSENT_AUDIO_SIGNAL = Object.freeze({
  frequencyBin: 0,
  waveformCenter: 128,
});

export interface VisualSessionState {
  driver: AutonomousDriver;
  phase: VisualSessionPhase;
  seed: number;
  audioOutput: AudioOutput;
  audioModulation: boolean;
  /** Pointer input reaches the scene. True only for the `touch` driver. */
  touchInput: boolean;
  /** The driver was chosen because reduced motion was requested. */
  reducedMotionDefault: boolean;
}

export interface VisualSessionOptions {
  /** Requested driver; `null` means the link did not choose one. */
  driver?: AutonomousDriver | null;
  seed?: number | null;
  /** `prefers-reduced-motion` or the in-app motion scale at zero. */
  reducedMotion?: boolean;
}

export type VisualSessionListener = (state: VisualSessionState) => void;

export interface VisualSession {
  getState(): VisualSessionState;
  /** Begin motion. A no-op for the `still` driver and after `stop()`. */
  start(): VisualSessionState;
  pause(): VisualSessionState;
  resume(): VisualSessionState;
  stop(): VisualSessionState;
  /** Change the driver without resetting the visual field. */
  setDriver(driver: AutonomousDriver): VisualSessionState;
  setAudioOutput(output: AudioOutput): VisualSessionState;
  setAudioModulation(enabled: boolean): VisualSessionState;
  subscribe(listener: VisualSessionListener): () => void;
}

export function isAutonomousDriver(value: unknown): value is AutonomousDriver {
  return (
    typeof value === 'string' &&
    (AUTONOMOUS_DRIVERS as readonly string[]).includes(value)
  );
}

/**
 * The driver a new experience starts with. Reduced motion defaults to still
 * unless the viewer (not a link) explicitly asked for motion; a link choosing
 * `autonomous` is not that ask, so it resolves to still too.
 */
export function resolveInitialDriver(
  requested: AutonomousDriver | null | undefined,
  reducedMotion: boolean,
): { driver: AutonomousDriver; reducedMotionDefault: boolean } {
  if (reducedMotion) {
    return { driver: 'still', reducedMotionDefault: requested !== 'still' };
  }
  return { driver: requested ?? 'autonomous', reducedMotionDefault: false };
}

/**
 * Whether a new experience should open still: the OS asks for reduced motion,
 * or the in-app motion scale is at zero, or Freeze is on.
 */
export function detectReducedMotion(): boolean {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return true;
    }
  } catch {
    // matchMedia can throw in odd embeds; fall through to in-app settings.
  }
  return getMotionScale() === 0 || isFreezeFrameActive();
}

/** Whether this state needs an AudioContext at all. */
export function needsAudioContext(state: VisualSessionState): boolean {
  return state.audioOutput !== 'none' || state.audioModulation;
}

/** Whether the simulation clock should be advancing. */
export function isClockRunning(state: VisualSessionState): boolean {
  return state.phase === 'running' && state.driver !== 'still';
}

/** Which signal the scene reads in place of audio. */
export function resolveSceneSignal(
  state: VisualSessionState,
): 'absent' | 'live-audio' {
  return state.audioModulation ? 'live-audio' : 'absent';
}

const DEFAULT_SEED = 1;

export function createVisualSession(
  options: VisualSessionOptions = {},
): VisualSession {
  const initial = resolveInitialDriver(
    options.driver ?? null,
    options.reducedMotion ?? false,
  );
  let state: VisualSessionState = {
    driver: initial.driver,
    phase: 'preview',
    seed:
      options.seed !== null &&
      options.seed !== undefined &&
      Number.isFinite(options.seed)
        ? Math.trunc(options.seed) >>> 0
        : DEFAULT_SEED,
    audioOutput: 'none',
    audioModulation: false,
    touchInput: initial.driver === 'touch',
    reducedMotionDefault: initial.reducedMotionDefault,
  };
  const listeners = new Set<VisualSessionListener>();

  const commit = (next: VisualSessionState): VisualSessionState => {
    const changed = (Object.keys(next) as (keyof VisualSessionState)[]).some(
      (key) => next[key] !== state[key],
    );
    state = next;
    if (changed) {
      for (const listener of [...listeners]) listener(state);
    }
    return state;
  };

  return {
    getState: () => state,

    start() {
      if (state.phase === 'stopped' || state.driver === 'still') return state;
      if (state.phase === 'running') return state;
      return commit({ ...state, phase: 'running' });
    },

    pause() {
      if (state.phase !== 'running') return state;
      return commit({ ...state, phase: 'paused' });
    },

    resume() {
      if (state.phase !== 'paused') return state;
      return commit({ ...state, phase: 'running' });
    },

    stop() {
      if (state.phase === 'stopped') return state;
      // Stopping also releases audio: nothing keeps sounding after exit.
      return commit({
        ...state,
        phase: 'stopped',
        audioOutput: 'none',
        audioModulation: false,
      });
    },

    setDriver(driver) {
      if (state.phase === 'stopped') return state;
      const phase: VisualSessionPhase =
        driver === 'still' && state.phase === 'running'
          ? 'paused'
          : state.phase;
      return commit({
        ...state,
        driver,
        phase,
        touchInput: driver === 'touch',
        reducedMotionDefault: false,
      });
    },

    setAudioOutput(output) {
      if (state.phase === 'stopped') return state;
      return commit({ ...state, audioOutput: output });
    },

    setAudioModulation(enabled) {
      if (state.phase === 'stopped') return state;
      return commit({ ...state, audioModulation: enabled });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
