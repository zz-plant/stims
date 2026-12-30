/**
 * Pre-fade pipeline warm-up gate — the scheduling half of killing the
 * transition-start spike on preset switches.
 *
 * On a headed hardware WebGPU tab, every blend's first frames measured
 * 258–433ms single frames while the incoming preset's GPU pipelines compiled
 * (see the 2026-10-11 hardware spot-check in docs/RUNTIME_PERFORMANCE.md). The adapter's `warmupPreset` seam moves that
 * compilation before the fade; this module owns everything around it:
 *
 * - when a switch may warm at all (WebGPU, non-agent, non-preview, blend
 *   wanted) — everything else keeps today's synchronous switch, unchanged;
 * - one shared warm-up per switch, so the two arrivals of one switch (the
 *   session subscriber and the navigation controller) cannot race each
 *   other into applying cold pipelines;
 * - a hard deadline, so a wedged or slow compile delays the switch by a
 *   bounded amount and then falls back to starting the fade exactly as it
 *   does today;
 * - the pictures an incoming preset samples, fetched before it goes on stage
 *   on either backend and in every mode, so it never opens on a missing one;
 * - a currency check, so a switch superseded during its warm-up window (a
 *   rapid second switch) never applies out of order.
 *
 * The blend itself is untouched: the same transition controller, the same
 * workload gates, the same picture — only the moment the fade begins moves.
 */

import type {
  MilkdropCompiledPreset,
  MilkdropRendererAdapter,
} from '../types.ts';

export type MilkdropPresetPipelineWarmupGate = (
  compiled: MilkdropCompiledPreset,
) => Promise<boolean> | null;

/**
 * How long a preset switch may hold the fade back while the incoming
 * preset's WebGPU pipelines pre-warm.
 *
 * The measured cost this bounds is real but finite—single frames of
 * 258–433ms at blend start on a 120Hz hardware tab—which the warm-up turns
 * into a pipeline-cache hit when it completes. Measured hardware warm-up
 * durations (2026-10-12, M-series, real WebGPU, incoming-preset composite
 * and field materials): 236ms on a light comp-shader preset, 855ms on a
 * mid-weight one, 1122ms and 1611ms on the heaviest switched to; the first
 * 300ms
 * deadline timed out on the heavy tail and fell back to exactly the spikes
 * it exists to remove. 1500ms misses only the rare 1.6s-class compile, and
 * a deadline miss degrades gracefully: 1500ms of the work is already paid,
 * so the measured fallback hitch was 50–68ms, not the 258–1008ms of a
 * cold build. The wait is invisible in the way that matters — the old
 * preset keeps playing until the fade starts — and the bound stays well
 * under the transition controller's presentable-hold cap, past which a
 * wedged compile falls back to today's behavior, cold pipelines and all.
 */
export const PRESET_PIPELINE_WARMUP_DEADLINE_MS = 1500;

/** Settles with `work`, or with false at the deadline. Never rejects: a
 * failed warm-up or picture falls back to switching without it. */
function withDeadline(work: Promise<unknown>, deadlineMs: number) {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), deadlineMs);
    work.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

/**
 * Builds the gate. `wantsBlendTransition` should read the live preference
 * (transition mode plus duration, and any armed manual crossfade) — a switch
 * that asked for a cut asked for immediacy, and warming it would delay it
 * for nothing the performer asked to see.
 */
export function createMilkdropPresetPipelineWarmupGate({
  getAdapter,
  getBackend,
  isAgentMode,
  isPreviewMode,
  wantsBlendTransition,
  loadPictures,
  deadlineMs = PRESET_PIPELINE_WARMUP_DEADLINE_MS,
}: {
  getAdapter: () => MilkdropRendererAdapter | null;
  getBackend: () => 'webgl' | 'webgpu';
  isAgentMode: () => boolean;
  isPreviewMode: () => boolean;
  wantsBlendTransition: () => boolean;
  /** Fetches the pictures a preset samples, within its own time limit; null
   * when all are here already. */
  loadPictures?: (compiled: MilkdropCompiledPreset) => Promise<void> | null;
  /** Overridable so tests can expire the deadline deterministically. */
  deadlineMs?: number;
}): MilkdropPresetPipelineWarmupGate {
  /** The warm-up armed for the pending or last switch. Single slot: a newer
   * switch's warm-up replaces it, both arrivals of one switch share it, and
   * it deliberately outlives resolution — the navigation controller reaches
   * the gate after the session subscriber did (across its own async steps),
   * and a later arrival joining an already-settled warm-up must resolve
   * immediately rather than arm a second, redundant warm-up for the same
   * preset. */
  let pending: { presetId: string; done: Promise<boolean> } | null = null;

  /** The same single slot for pictures. Keyed on the compiled preset, so
   * both arrivals of one switch share one load (and one random draw) while
   * choosing the preset again later starts a new one. */
  let pictures: {
    compiled: MilkdropCompiledPreset;
    done: Promise<boolean> | null;
  } | null = null;

  const waitForPictures = (compiled: MilkdropCompiledPreset) => {
    if (pictures?.compiled !== compiled) {
      const loading = loadPictures?.(compiled) ?? null;
      pictures = { compiled, done: loading && loading.then(() => true) };
    }
    return pictures.done;
  };

  const warmPipelines = (compiled: MilkdropCompiledPreset) => {
    const adapter = getAdapter();
    const warm = adapter?.warmupPreset;
    if (
      !adapter ||
      !warm ||
      getBackend() !== 'webgpu' ||
      isAgentMode() ||
      isPreviewMode() ||
      !wantsBlendTransition()
    ) {
      return null;
    }
    if (pending?.presetId !== compiled.source.id) {
      pending = {
        presetId: compiled.source.id,
        // A failed compile falls back to today's synchronous first-frame
        // compilation, which is the old behavior rather than a new failure.
        done: withDeadline(
          Promise.resolve(warm.call(adapter, compiled)),
          deadlineMs,
        ),
      };
    }
    return pending.done;
  };

  return (compiled) => {
    const picturesReady = waitForPictures(compiled);
    const pipelinesReady = warmPipelines(compiled);
    if (!picturesReady || !pipelinesReady) {
      return picturesReady ?? pipelinesReady;
    }
    return Promise.all([picturesReady, pipelinesReady]).then((ready) =>
      ready.every(Boolean),
    );
  };
}

/**
 * Runs one preset switch through the gate: apply synchronously when no
 * warm-up applies, or once the warm-up resolves — and only if the switch is
 * still the current one. A switch superseded during its warm-up window (a
 * rapid second switch published a newer session state) never applies: its
 * continuation would yank the stage back to a preset the user already left.
 */
export function scheduleMilkdropPresetSwitchThroughWarmup({
  compiled,
  gate,
  isSwitchStillCurrent,
  apply,
}: {
  compiled: MilkdropCompiledPreset;
  gate: MilkdropPresetPipelineWarmupGate;
  /** False once a newer selection superseded this switch (or the runtime
   * went away); re-checked when the warm-up resolves, not at schedule time. */
  isSwitchStillCurrent: () => boolean;
  /** Everything the switch does once it proceeds: blend decision, apply,
   * catalog side effects. */
  apply: () => void | Promise<void>;
}): void {
  const warmed = gate(compiled);
  if (warmed === null) {
    if (isSwitchStillCurrent()) {
      apply();
    }
    return;
  }
  void warmed.then(() => {
    if (isSwitchStillCurrent()) {
      apply();
    }
  });
}
