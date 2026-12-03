/**
 * The authoritative simulation clock for autonomous visual sessions.
 *
 * Audio-driven presets take their time from the frame driver that happens to
 * be running (the idle preview or the audio loop). An autonomous session has
 * no audio transport to lean on, so it needs one clock that every part of the
 * experience reads: the preset's `time`, modulators, crossfades and any seeded
 * variation. Three properties matter, and each one is tested:
 *
 * - **Pause freezes everything.** While paused, `tick()` reports no advance,
 *   so nothing that reads the clock can move.
 * - **Resume without a jump or catch-up.** The first tick after `resume()`,
 *   or after `noteDiscontinuity()` (a hidden tab coming back), advances by
 *   zero. The time spent away is dropped, never replayed.
 * - **Replay is exact.** With a fixed step, simulation time is an integer
 *   count of steps, so a 30 fps display and a 60 fps display reach exactly the
 *   same time at the same instant, and a stepped replay from the same seed
 *   produces the same sequence bit for bit.
 *
 * The seeded random stream lives here too: anything that varies "randomly"
 * inside an autonomous scene draws from `random()`, so the seed in a shared
 * link reproduces the variation as well as the timing.
 *
 * Legacy audio-driven presets do not use this clock; their frame-dependent
 * behaviour is unchanged.
 */

import { createSeededRandom } from './deterministic-random.ts';

export interface SimulationTick {
  /** Simulation seconds since the clock started (or was reset). */
  time: number;
  /** Simulation milliseconds this tick advanced. Zero while paused. */
  deltaMs: number;
  /** Ticks that advanced time since the start (or reset). */
  frame: number;
}

export interface SimulationClockSnapshot extends SimulationTick {
  seed: number;
  paused: boolean;
  fixedStepMs: number | null;
}

export interface SimulationClockOptions {
  /** Seed for the clock's random stream. Defaults to 1. */
  seed?: number;
  /**
   * Quantise time into steps of this many milliseconds. Leave unset for a
   * free-running clock that follows the display. Replays and captures set it
   * so frame rate cannot change what the scene computes.
   */
  fixedStepMs?: number;
  /**
   * Largest wall-clock gap one tick may advance, in milliseconds. A long
   * stall (a GC pause, a slow frame) moves the scene by at most this much,
   * so it can never lurch forward. Defaults to 100.
   */
  maxDeltaMs?: number;
}

export interface SimulationClock {
  readonly seed: number;
  readonly fixedStepMs: number | null;
  /**
   * Advance from a wall-clock timestamp (a rAF timestamp in a browser).
   * The first call after creation, resume or a discontinuity anchors and
   * advances by zero.
   */
  tick(wallNowMs: number): SimulationTick;
  /**
   * Advance by exactly one step (or `deltaMs`), whether or not the clock is
   * paused: the editor's single-frame Step, and deterministic replay.
   */
  step(deltaMs?: number): SimulationTick;
  pause(): void;
  resume(): void;
  isPaused(): boolean;
  /**
   * The wall clock jumped in a way that is not simulation time: a hidden tab
   * came back, a device woke. The next tick re-anchors instead of catching up.
   */
  noteDiscontinuity(): void;
  /** Back to time zero; optionally reseed the random stream. */
  reset(seed?: number): void;
  /** The seeded random stream, in [0, 1). */
  random(): number;
  snapshot(): SimulationClockSnapshot;
}

const DEFAULT_MAX_DELTA_MS = 100;
const DEFAULT_STEP_MS = 1000 / 60;

function normalizeSeed(seed: number | undefined): number {
  if (seed === undefined || !Number.isFinite(seed)) return 1;
  return Math.trunc(seed) >>> 0;
}

export function createSimulationClock(
  options: SimulationClockOptions = {},
): SimulationClock {
  let seed = normalizeSeed(options.seed);
  const fixedStepMs =
    options.fixedStepMs !== undefined &&
    Number.isFinite(options.fixedStepMs) &&
    options.fixedStepMs > 0
      ? options.fixedStepMs
      : null;
  const maxDeltaMs =
    options.maxDeltaMs !== undefined &&
    Number.isFinite(options.maxDeltaMs) &&
    options.maxDeltaMs > 0
      ? options.maxDeltaMs
      : DEFAULT_MAX_DELTA_MS;

  let random = createSeededRandom(seed);
  let paused = false;
  let anchorMs: number | null = null;
  // Free-running time is a float sum; fixed-step time is an integer count of
  // steps so it never accumulates rounding drift.
  let freeTimeMs = 0;
  let steps = 0;
  let carryMs = 0;
  let frame = 0;
  let lastDeltaMs = 0;

  const currentTimeMs = () =>
    fixedStepMs === null ? freeTimeMs : steps * fixedStepMs;

  const result = (deltaMs: number): SimulationTick => {
    lastDeltaMs = deltaMs;
    return { time: currentTimeMs() / 1000, deltaMs, frame };
  };

  const advanceBy = (requestedMs: number): SimulationTick => {
    const deltaMs = Math.min(maxDeltaMs, Math.max(0, requestedMs));
    if (deltaMs === 0) return result(0);
    if (fixedStepMs === null) {
      freeTimeMs += deltaMs;
      frame += 1;
      return result(deltaMs);
    }
    carryMs += deltaMs;
    // A tiny epsilon keeps 16.6667 + 16.6667 + 16.6666 from leaving a step
    // stranded by float rounding.
    const whole = Math.floor(carryMs / fixedStepMs + 1e-9);
    if (whole === 0) return result(0);
    carryMs = Math.max(0, carryMs - whole * fixedStepMs);
    steps += whole;
    frame += 1;
    return result(whole * fixedStepMs);
  };

  return {
    get seed() {
      return seed;
    },
    fixedStepMs,

    tick(wallNowMs) {
      if (!Number.isFinite(wallNowMs)) return result(0);
      if (paused) {
        // Keep re-anchoring while paused so resume never sees the gap.
        anchorMs = null;
        return result(0);
      }
      if (anchorMs === null) {
        anchorMs = wallNowMs;
        return result(0);
      }
      const elapsed = wallNowMs - anchorMs;
      anchorMs = wallNowMs;
      return advanceBy(elapsed);
    },

    step(deltaMs) {
      const stepMs =
        deltaMs !== undefined && Number.isFinite(deltaMs) && deltaMs > 0
          ? deltaMs
          : (fixedStepMs ?? DEFAULT_STEP_MS);
      if (fixedStepMs === null) {
        freeTimeMs += Math.min(maxDeltaMs, stepMs);
        frame += 1;
        return result(Math.min(maxDeltaMs, stepMs));
      }
      const whole = Math.max(1, Math.round(stepMs / fixedStepMs));
      steps += whole;
      frame += 1;
      return result(whole * fixedStepMs);
    },

    pause() {
      paused = true;
      anchorMs = null;
    },

    resume() {
      paused = false;
      anchorMs = null;
      carryMs = 0;
    },

    isPaused() {
      return paused;
    },

    noteDiscontinuity() {
      anchorMs = null;
      carryMs = 0;
    },

    reset(nextSeed) {
      if (nextSeed !== undefined) seed = normalizeSeed(nextSeed);
      random = createSeededRandom(seed);
      anchorMs = null;
      freeTimeMs = 0;
      steps = 0;
      carryMs = 0;
      frame = 0;
      lastDeltaMs = 0;
    },

    random() {
      return random();
    },

    snapshot() {
      return {
        time: currentTimeMs() / 1000,
        deltaMs: lastDeltaMs,
        frame,
        seed,
        paused,
        fixedStepMs,
      };
    },
  };
}

/**
 * The same clock, with a listener told about every tick and step that
 * reaches it. The frame loop only advances an unpaused clock (or a held
 * Step), so the listener runs exactly when the scene does: while the clock
 * is paused it is never called, and work that hangs off it stops too.
 */
export function observeSimulationClock(
  clock: SimulationClock,
  onAdvance: (tick: SimulationTick) => void,
): SimulationClock {
  return {
    get seed() {
      return clock.seed;
    },
    fixedStepMs: clock.fixedStepMs,
    tick(wallNowMs) {
      const tick = clock.tick(wallNowMs);
      onAdvance(tick);
      return tick;
    },
    step(deltaMs) {
      const tick = clock.step(deltaMs);
      onAdvance(tick);
      return tick;
    },
    pause: () => clock.pause(),
    resume: () => clock.resume(),
    isPaused: () => clock.isPaused(),
    noteDiscontinuity: () => clock.noteDiscontinuity(),
    reset: (seed) => clock.reset(seed),
    random: () => clock.random(),
    snapshot: () => clock.snapshot(),
  };
}
