/**
 * Preset Navigation Controller — controls preset switching, random shuffle order, JIT prewarming,
 * history navigation, and smooth blend transition triggers between active visualizer scenes.
 */

import { formatRenderBackendName } from 'milkdrop-toolchain/src/common-types.ts';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { prewarmMilkdropPrograms } from 'milkdrop-toolchain/src/expression-jit.ts';
import {
  isShaderApproximated,
  resolveShaderExecutionMode,
} from 'milkdrop-toolchain/src/shader-execution-mode.ts';
import { getSessionRandom } from '../../core/deterministic-random.ts';
import {
  notePresetShown,
  noteShaderExecution,
} from '../../core/services/preset-telemetry';
import { samePresetSource } from '../overlay/source-diff.ts';
import { loadPresetPictures } from '../preset-pictures.ts';
import type {
  MilkdropCatalogEntry,
  MilkdropCatalogStore,
  MilkdropCompiledPreset,
  MilkdropEditorSession,
  MilkdropPresetSource,
  MilkdropRenderBackend,
} from '../types';
import { describeWebglFallback } from './backend-fallback';
import type { MilkdropCatalogCoordinator } from './catalog-coordinator';
import { FIRST_RUN_PRESET_ID } from './first-run-preset';
import { createPresetLoadTrace } from './preset-load-trace';
import type { MilkdropPresetSelectionReason } from './startup.ts';

export function createMilkdropPresetNavigationController({
  catalogStore,
  catalogCoordinator,
  session,
  getActivePresetId,
  getActiveBackend,
  applyCompiledPreset,
  applyPresetPerformanceOverride,
  beginPresetTransition,
  waitForPresetWarmup,
  setOverlayStatus,
  shouldFallbackToWebgl,
  triggerWebglFallback,
  rememberLastPreset,
  noteSelectionReason,
  excludeFromRandom,
  scopeRandom,
  refuseSelection,
}: {
  catalogStore: MilkdropCatalogStore;
  catalogCoordinator: MilkdropCatalogCoordinator;
  session: MilkdropEditorSession;
  getActivePresetId: () => string;
  getActiveBackend: () => MilkdropRenderBackend;
  applyCompiledPreset: (compiled: MilkdropCompiledPreset) => void;
  applyPresetPerformanceOverride: (presetId: string) => void;
  /**
   * Starts the pre-fade pipeline warm-up for the incoming preset (the
   * runtime's seam), or returns null when this switch stays synchronous.
   * Awaited before the blend begins: both arrivals of one switch must wait
   * on the SAME warm-up, or this (the later arrival) would apply cold
   * pipelines while the session subscriber's apply is still waiting to
   * start the fade. Optional so stub callers (tests, preview runtimes) need
   * no stub of their own.
   */
  waitForPresetWarmup?: (
    compiled: MilkdropCompiledPreset,
  ) => Promise<boolean> | null;
  /**
   * Starts the crossfade into the preset about to be applied and reports what
   * it decided. The blend-vs-cut policy lives with the frame state it reads,
   * so this controller does not re-derive it.
   */
  beginPresetTransition: () => {
    mode: 'blend' | 'cut';
    durationSeconds: number;
  };
  setOverlayStatus: (message: string) => void;
  shouldFallbackToWebgl: (compiled: MilkdropCompiledPreset) => boolean;
  /** True when the page is reloading into WebGL; false leaves the switch to
   * carry on with the current backend. */
  triggerWebglFallback: (args: { presetId: string; reason: string }) => boolean;
  rememberLastPreset: (id: string) => void;
  /** Records why the current preset was chosen, for runtime state/debugging.
   * Purely observational — optional so callers that do not surface it (tests,
   * preview runtimes) need not supply a stub. */
  noteSelectionReason?: (reason: MilkdropPresetSelectionReason) => void;
  /**
   * Presets autoplay must never pick, whatever their weight: those the
   * catalog measured as high flash risk while Reduce flashing is on. The
   * setting already hid them from Browse; autoplay could still land on one.
   */
  excludeFromRandom?: (entry: MilkdropCatalogEntry) => boolean;
  /**
   * Where the random pick looks first, after the exclusions: a collection
   * route, or a paced-breathing session's calm set (runtime/selection-scope.ts).
   * Returns true for an entry in scope. When no eligible entry is in scope,
   * the pick falls back to every eligible entry, so a scope never stops
   * autoplay outright.
   */
  scopeRandom?: (entry: MilkdropCatalogEntry) => boolean;
  /**
   * Presets that may not go on stage at all, however they are asked for
   * (`?preset=`, a remembered preset, an embed or agent command): a stream
   * overlay's unmeasured and flashing presets. Receives undefined for an id
   * the catalog does not list. A refused request is replaced with a random
   * pick, which `excludeFromRandom` must already keep inside the allowed
   * set; if there is none, the stage keeps what it has.
   */
  refuseSelection?: (entry: MilkdropCatalogEntry | undefined) => boolean;
}) {
  const syncCatalog = () =>
    catalogCoordinator.scheduleCatalogSync({
      activePresetId: getActivePresetId(),
      activeBackend: getActiveBackend(),
    });

  const isBackendSelectable = (id: string, backend = getActiveBackend()) => {
    const entry = catalogCoordinator
      .getCatalogEntries()
      .find((candidate) => candidate.id === id);
    if (!entry) {
      return true;
    }
    return entry.supports[backend].status !== 'unsupported';
  };

  // Prefers the deliberate first-run pick over the head of the sort order. See
  // first-run-preset.ts for the measurements behind it. Falls back to sort
  // order when that preset is missing from the catalog or unsupported here, so
  // a bad id degrades to the previous behaviour rather than to no preset.
  const getFirstSelectablePresetId = (backend = getActiveBackend()) => {
    const entries = catalogCoordinator.getCatalogEntries();
    const selectable = (entry: (typeof entries)[number]) =>
      entry.supports[backend].status !== 'unsupported';

    const firstRunEntry = entries.find(
      (entry) => entry.id === FIRST_RUN_PRESET_ID && selectable(entry),
    );

    return (firstRunEntry ?? entries.find(selectable))?.id ?? null;
  };

  let currentLoadRequestRevision = 0;
  // The preset the newest request asked for, whether or not it has loaded.
  let latestRequestedPresetId: string | null = null;

  // Best-effort warm-up for the next likely switch. Resolves the adjacent
  // selectable preset's source and pre-compiles it into the shared raw-string
  // cache in idle, so a next/prev or autoplay advance applies in ~0ms instead
  // of blocking the main thread for a full parse+IR rebuild right before the
  // blend begins.
  let adjacentPrefetchTimer: ReturnType<typeof setTimeout> | null = null;

  const prefetchPresetById = async (id: string) => {
    try {
      const source = await catalogStore.getPresetSource(id);
      if (!source) {
        return;
      }
      const compiled = compileMilkdropPresetSource(source.raw, source, {
        cacheCompile: true,
      });
      // The switch itself draws the preset's random textures.
      void loadPresetPictures(compiled, getActiveBackend(), {
        redrawRandom: false,
      });
    } catch {
      // Prefetch is invisible to the user; a failure just costs a cold
      // compile later.
    }
  };

  const prefetchAdjacentPreset = async (presetId: string) => {
    const entries = catalogCoordinator.getCatalogEntries();
    const backend = getActiveBackend();
    const pool = entries.filter(
      (entry) => entry.supports[backend].status !== 'unsupported',
    );
    const currentIndex = pool.findIndex((entry) => entry.id === presetId);
    const next = pool[(currentIndex + 1) % pool.length];
    if (!next || next.id === getActivePresetId()) {
      return;
    }
    await prefetchPresetById(next.id);
  };

  const scheduleAdjacentPresetPrefetch = (presetId: string) => {
    if (adjacentPrefetchTimer !== null) {
      clearTimeout(adjacentPrefetchTimer);
    }
    adjacentPrefetchTimer = setTimeout(() => {
      adjacentPrefetchTimer = null;
      void prefetchAdjacentPreset(presetId);
    }, 250);
  };

  const selectPreset = async (
    id: string,
    options: {
      recordHistory?: boolean;
      skipIfAlreadyActive?: boolean;
      /** Why this preset is being selected; surfaced on the runtime state so
       * an unexpected preset can be traced to its cause. Defaults to
       * 'requested' (a UI/route/agent selection). */
      reason?: MilkdropPresetSelectionReason;
      /** Skip if any selection was requested after this revision (from
       * `getLoadRequestRevision`). The newest request supersedes older
       * ones, so a pick decided before an async wait would otherwise cancel
       * whatever was chosen during it. */
      unlessRequestedSince?: number;
      /** Load the preset's own source and delete any stored draft of it.
       * Restoring a saved configuration uses this: the configuration was
       * saved against the shipped scene, so an edited draft would run a
       * different scene under its name. */
      discardDraft?: boolean;
    } = {},
  ) => {
    if (
      options.unlessRequestedSince !== undefined &&
      options.unlessRequestedSince !== currentLoadRequestRevision
    ) {
      return;
    }
    if (refuseSelection) {
      const findEntry = (presetId: string) =>
        catalogCoordinator
          .getCatalogEntries()
          .find((candidate) => candidate.id === presetId);
      if (refuseSelection(findEntry(id))) {
        const replacement = pickRandomPresetId();
        if (
          replacement &&
          replacement !== id &&
          !refuseSelection(findEntry(replacement))
        ) {
          await selectPreset(replacement, options);
        }
        return;
      }
    }
    const requestRevision = ++currentLoadRequestRevision;
    latestRequestedPresetId = id;
    noteSelectionReason?.(options.reason ?? 'requested');
    const trace = createPresetLoadTrace(id);
    try {
      // Startup sets this. The first-run preset is compiled into the bundle and
      // is already mounted and rendering by the time catalog selection resolves
      // to that same id, so the fetch + recompile + re-apply below would just
      // rebuild what is on screen. A stored draft still has to win, so only
      // skip when there is nothing edited to apply.
      if (options.skipIfAlreadyActive && id === getActivePresetId()) {
        trace.step('reuseActive');
        if (!(await catalogStore.getDraft(id))) {
          applyPresetPerformanceOverride(id);
          rememberLastPreset(id);
          // The load below is the only other place that starts the dwell
          // clock, so without this the preset a new visitor sees first never
          // reported a view.
          notePresetShown(id, getActiveBackend());
          trace.done('already active');
          return;
        }
      }

      trace.step('getPresetSource');

      const source = await catalogStore.getPresetSource(id);
      if (requestRevision !== currentLoadRequestRevision) {
        trace.done('superseded');
        return;
      }
      trace.step('resolveSource');
      if (!source) {
        trace.error(`Preset ${id} not found in store or bundle`);
        setOverlayStatus(`Preset ${id} could not be loaded.`);
        trace.done('not found');
        return;
      }
      trace.adapter('source origin', source.origin);

      if (options.discardDraft) {
        await catalogStore.clearDraft(id);
      }
      let draft = options.discardDraft ? null : await catalogStore.getDraft(id);
      if (requestRevision !== currentLoadRequestRevision) {
        trace.done('superseded');
        return;
      }
      // A draft identical to the file changes nothing today but would pin
      // this preset to its current copy when the file is updated. This is
      // the cheap, exact case; the runtime clears drafts equal to the
      // *formatted* original (what loads used to save) once the stage is
      // idle, since that comparison needs a compile.
      if (draft !== null && samePresetSource(draft, source.raw)) {
        void catalogStore.clearDraft(id);
        draft = null;
      }
      if (draft) {
        trace.adapter(
          'draft applied',
          `overriding raw source with edited draft`,
        );
      }
      const resolvedSource: MilkdropPresetSource = {
        ...source,
        raw: draft ?? source.raw,
      };

      trace.step('compile');
      const nextState = await session.loadPreset(resolvedSource, {
        savedEdits: draft !== null,
      });
      if (requestRevision !== currentLoadRequestRevision) {
        trace.done('superseded');
        return;
      }
      const nextCompiled = nextState.activeCompiled;
      trace.step('compilationResult');
      if (!nextCompiled) {
        trace.error(`Compilation failed for ${id}`);
        setOverlayStatus(`Preset ${id} did not compile.`);
        trace.done('compile failed');
        return;
      }

      if (nextState.diagnostics) {
        trace.recordDiagnostics(nextState.diagnostics);
      }

      const hasErrors =
        nextState.diagnostics?.some?.((d) => d.severity === 'error') ?? false;
      if (hasErrors) {
        const errorCount =
          nextState.diagnostics?.filter?.((d) => d.severity === 'error')
            .length ?? 0;
        trace.warn(
          `Compilation had ${errorCount} error(s) — using last-good fallback`,
        );
      }

      if (shouldFallbackToWebgl(nextCompiled)) {
        const reason = describeWebglFallback(nextCompiled);
        trace.adapter('WebGL fallback', reason);
        if (triggerWebglFallback({ presetId: id, reason })) {
          trace.done('fallback to WebGL');
          return;
        }
      }

      trace.step('performanceOverride');
      applyPresetPerformanceOverride(nextCompiled.source.id);

      // Pre-fade pipeline warm-up: the session subscriber (this switch's
      // first arrival) already started it when the compile published, and
      // the runtime dedupes, so this joins the same warm-up. Awaiting here
      // overlaps it with the history and JIT steps below — and the
      // transition decision under it deliberately waits, because
      // beginPresetTransition is what starts the fade: it must not begin
      // until the incoming preset's pipelines are warm or the warm-up's
      // deadline has passed. Absent (WebGL, agent mode, cut preference),
      // the switch below is exactly today's, synchronously.
      const warmed = waitForPresetWarmup?.(nextCompiled) ?? null;
      if (warmed !== null) {
        trace.step('pipelineWarmup');
        await warmed;
        if (requestRevision !== currentLoadRequestRevision) {
          trace.done('superseded');
          return;
        }
      }

      trace.step('blendTransition');
      const transition = beginPresetTransition();
      trace.adapter(
        'transition',
        transition.mode === 'blend'
          ? `blend (${transition.durationSeconds.toFixed(2)}s)`
          : 'cut',
      );

      if (options.recordHistory !== false) {
        await catalogCoordinator.rememberSelection(id);
        if (requestRevision !== currentLoadRequestRevision) {
          trace.done('superseded');
          return;
        }
      }

      rememberLastPreset(id);

      // Pre-warm the equation JIT before the swap: otherwise every
      // `new Function` parse lands in the first rendered frame of the new
      // preset — one long task that visibly hitches playback mid-blend.
      trace.step('jitPrewarm');
      await prewarmMilkdropPrograms(
        nextCompiled.ir,
        () => requestRevision !== currentLoadRequestRevision,
      );
      if (requestRevision !== currentLoadRequestRevision) {
        trace.done('superseded');
        return;
      }

      trace.step('applyCompiledPreset');
      applyCompiledPreset(nextCompiled);
      const shaderExecution = resolveShaderExecutionMode(
        nextCompiled,
        getActiveBackend(),
      );
      notePresetShown(nextCompiled.source.id, getActiveBackend());
      noteShaderExecution(
        nextCompiled.source.id,
        shaderExecution,
        getActiveBackend(),
      );
      // The status line is where this app already says what it just did, and
      // it is the only place a substitution can be reported at the moment it
      // happens. Approximated presets are rare (19 of 1201 shader-bearing
      // bundled presets, on WebGPU), so naming it here costs nothing on a
      // normal load and is the difference between a silently wrong picture
      // and a reported one. It rides the existing "Loaded X." line rather
      // than adding a surface of its own, so it is a clause on a message the
      // viewer already sees, not a new banner.
      //
      // A stored draft replaces the file on every load and the editor then
      // reads "Synced", so a visitor coming back to a preset they edited saw
      // their version with nothing saying it was theirs, and no hint that
      // the original was one button away. The " — " keeps it a visible
      // toast rather than the quiet plain-load one.
      const clauses = [
        draft
          ? 'with your saved edits (Revert in the editor restores the original)'
          : null,
        isShaderApproximated(shaderExecution)
          ? `shader text approximated on ${formatRenderBackendName(getActiveBackend())}`
          : null,
      ].filter(Boolean);
      setOverlayStatus(
        clauses.length > 0
          ? `Loaded ${nextCompiled.title} — ${clauses.join('; ')}.`
          : `Loaded ${nextCompiled.title}.`,
      );
      scheduleAdjacentPresetPrefetch(id);

      trace.step('catalogSync');
      await syncCatalog();
      trace.done();
    } catch (error) {
      if (requestRevision === currentLoadRequestRevision) {
        trace.error(`Unexpected failure loading preset: ${error}`);
        setOverlayStatus(`Failed to load preset "${id}".`);
        trace.done('error');
      } else {
        trace.done('superseded error');
      }
      throw error;
    }
  };

  const selectAdjacentPreset = async (direction: 1 | -1) => {
    const catalogEntries = catalogCoordinator.getCatalogEntries();
    if (!catalogEntries.length) {
      return;
    }
    const selectableEntries = catalogEntries.filter(
      (entry) => entry.supports[getActiveBackend()].status !== 'unsupported',
    );
    const navigationPool = selectableEntries.length
      ? selectableEntries
      : catalogEntries;
    const currentIndex = catalogEntries.findIndex(
      (entry) => entry.id === getActivePresetId(),
    );
    const navigationIndex = navigationPool.findIndex(
      (entry) => entry.id === getActivePresetId(),
    );
    const nextIndex =
      navigationIndex >= 0
        ? (navigationIndex + direction + navigationPool.length) %
          navigationPool.length
        : currentIndex >= 0
          ? Math.min(currentIndex, navigationPool.length - 1)
          : 0;
    const next = navigationPool[nextIndex];
    if (next) {
      await selectPreset(next.id);
    }
  };

  const pickRandomPresetId = (): string | null => {
    const catalogEntries = catalogCoordinator.getCatalogEntries();
    if (!catalogEntries.length) {
      return null;
    }
    const activePresetId = getActivePresetId();
    const activeBackend = getActiveBackend();
    // Excluded before the backend fallback below, so that fallback can
    // never reach an excluded preset either.
    const unscoped = excludeFromRandom
      ? catalogEntries.filter((entry) => !excludeFromRandom(entry))
      : catalogEntries;
    const scoped = scopeRandom ? unscoped.filter(scopeRandom) : unscoped;
    const eligible = scoped.length ? scoped : unscoped;
    const pool = eligible.filter((entry) => {
      if (entry.id === activePresetId) {
        return false;
      }
      return entry.supports[activeBackend].status === 'supported';
    });
    const candidates = pool.length
      ? pool
      : eligible.filter((entry) => entry.id !== activePresetId);
    if (!candidates.length) {
      return null;
    }

    const scatterWeight = (entry: (typeof candidates)[number]) => {
      const fidelityWeight =
        entry.fidelityClass === 'exact'
          ? 8
          : entry.fidelityClass === 'near-exact'
            ? 6
            : entry.fidelityClass === 'partial'
              ? 4
              : 2;
      const favoriteWeight = entry.isFavorite ? 6 : 0;
      const historyBonus =
        entry.historyIndex !== undefined && entry.historyIndex >= 0 ? 3 : 0;
      // 5 minutes: long enough that a preset shown near the start of a
      // shuffle session has fully rotated out of "recent" by the time a
      // typical autoplay interval (well under 5 minutes) would risk
      // resurfacing it, short enough that it doesn't bias variety across an
      // entire long session — only against picking the same handful of
      // presets back-to-back.
      const recentPenalty =
        entry.lastOpenedAt && entry.lastOpenedAt > Date.now() - 300_000
          ? -4
          : 0;
      return Math.max(
        1,
        fidelityWeight + favoriteWeight + historyBonus + recentPenalty,
      );
    };

    const scoredPool = candidates.map((entry) => ({
      entry,
      weight: scatterWeight(entry),
    }));
    const totalWeight = scoredPool.reduce((sum, s) => sum + s.weight, 0);
    let roll = getSessionRandom()() * totalWeight;
    const picked = scoredPool.find((s) => {
      roll -= s.weight;
      return roll <= 0;
    });

    return picked?.entry.id ?? candidates[0]?.id ?? null;
  };

  // Autoplay's next pick used to be rolled at switch time, so its fetch +
  // parse + IR rebuild always landed on the exact frame the blend began.
  // Planning the pick ahead (the frame loop calls this a few seconds before
  // the advance) lets the source fetch and compile happen in the quiet window
  // instead, and the switch itself becomes a warm-cache apply.
  let plannedRandomPresetId: string | null = null;

  const isPlannedPickStillValid = (id: string) =>
    id !== getActivePresetId() && isBackendSelectable(id);

  const prepareNextRandomPreset = () => {
    if (
      plannedRandomPresetId !== null &&
      isPlannedPickStillValid(plannedRandomPresetId)
    ) {
      return;
    }
    plannedRandomPresetId = pickRandomPresetId();
    if (plannedRandomPresetId) {
      void prefetchPresetById(plannedRandomPresetId);
    }
  };

  const selectRandomPreset = async () => {
    const planned =
      plannedRandomPresetId !== null &&
      isPlannedPickStillValid(plannedRandomPresetId)
        ? plannedRandomPresetId
        : null;
    plannedRandomPresetId = null;
    const selectionId = planned ?? pickRandomPresetId();
    if (selectionId) {
      await selectPreset(selectionId, { reason: 'autoplay' });
    }
  };

  const goBackPreset = async () => {
    const previousId = await catalogCoordinator.consumePreviousSelection(
      getActivePresetId(),
    );
    if (previousId) {
      await selectPreset(previousId, { recordHistory: false });
    }
  };

  return {
    getFirstSelectablePresetId,
    isBackendSelectable,
    getLoadRequestRevision: () => currentLoadRequestRevision,
    getLatestRequestedPresetId: () => latestRequestedPresetId,
    selectPreset,
    selectAdjacentPreset,
    selectRandomPreset,
    prepareNextRandomPreset,
    goBackPreset,
  };
}
