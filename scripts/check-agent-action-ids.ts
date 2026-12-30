/**
 * Guard against drift between the command palette's action-id catalog and
 * the stage dock's `data-action` attributes.
 *
 * Both lists exist so browser automation can select a control by a stable
 * id instead of fragile aria-label/text matching:
 *   - the palette's authoritative action list is `buildPaletteActions` in
 *     palette-actions.ts (see command-palette-registry.ts for the
 *     `CommandAction` type/matching logic only — it does not enumerate ids)
 *   - the dock wires matching `data-action="<id>"` attributes onto its
 *     buttons/menu items in StageControls.tsx
 *
 * Nothing stops these two lists from drifting apart as the app evolves: a
 * new palette action added without its dock counterpart, or a dock
 * data-action typo'd against no real palette id. This is a plain text scan
 * (matching this repo's other `check-*` scripts), not a TS parser — good
 * enough to catch literal-id drift without the cost of a real AST.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const PALETTE_PATH = join(REPO_ROOT, 'src/js/frontend/palette-actions.ts');
const FIRST_RUN_PRESET_PATH = join(
  REPO_ROOT,
  'src/js/milkdrop/runtime/first-run-preset.ts',
);

/** The product default crossfade, as its declaration spells it ("2.5"). */
function readDefaultBlendDurationSeconds(): string {
  const source = readFileSync(FIRST_RUN_PRESET_PATH, 'utf8');
  const match = source.match(
    /export const DEFAULT_BLEND_DURATION_SECONDS = ([\d.]+);/,
  );
  if (!match) {
    throw new Error(
      `Could not read DEFAULT_BLEND_DURATION_SECONDS from ${FIRST_RUN_PRESET_PATH}; the dock's transition ladder names it as a rung.`,
    );
  }
  return match[1];
}
const STAGE_CONTROLS_PATH = join(
  REPO_ROOT,
  'src/js/frontend/StageControls.tsx',
);

function logError(msg: string) {
  console.error(`\x1b[31m[ERROR]\x1b[0m ${msg}`);
}

function logWarning(msg: string) {
  console.warn(`\x1b[33m[WARN]\x1b[0m ${msg}`);
}

function logInfo(msg: string) {
  console.log(`\x1b[32m[INFO]\x1b[0m ${msg}`);
}

/**
 * Palette action ids that are deliberately palette-only — no natural dock
 * button exists for them. Every entry here must be justified by reading the
 * dock source, not added just to make the check pass.
 *
 * - 'toggle-autoplay': StageControls.tsx has no autoplay control at all
 *   (confirmed: no "autoplay" occurrence in the file); autoplay is only
 *   toggled via the command palette / keyboard shortcut.
 */
// - 'open-shortcuts', 'cycle-theme', 'use-webgl': preference-level commands.
//   The dock is for things you reach for mid-performance; these are settings
//   you change once, so they get a palette row (and a Settings control) but
//   no permanent dock slot.
// - 'queue-take': the cue monitor owns this verb with its own Take button,
//   which is a larger and better-placed target than a dock menu row would be;
//   the palette row exists so automation and keyboard users can reach it.
// - 'queue-skip', 'queue-fade': same as queue-take — the cue monitor owns
//   these with its own buttons, right next to the preview they act on. The
//   palette rows exist so automation and keyboard users can reach them.
// - 'queue-clear': queue management, not a mid-performance move.
// - 'queue-save-set', 'queue-share-set', 'queue-manage-sets': set management
//   and sharing actions are modal workflows and set preparation, not
//   mid-performance moves on the main stage dock. 'queue-share-set' also
//   lives in CueMonitor beside queue-clear.
const PALETTE_ONLY_EXEMPT = new Set([
  'queue-take',
  'queue-skip',
  'queue-fade',
  'queue-clear',
  'queue-save-set',
  'queue-share-set',
  'toggle-autoplay',
  // Set once before a set, from the settings sheet or the palette. A dock
  // button would sit one mis-click away from silently changing how the
  // renderer behaves mid-show.
  'toggle-live-performance',
  // Multimodal Clef Omni decision action to auto-switch performance scenes.
  'auto-switch-scene',
  'cycle-theme',
  'use-webgl',
  // An authoring instrument, not a mid-performance move (StageControls.tsx
  // has no watch control of any kind, confirmed: no "watch" occurrence in
  // the file). The HUD plots over the stage from the palette; its watch set
  // comes from the editor's Inspect pins, not from a dock control.
  'toggle-watcher-hud',
  // Sensory mood dials: palette-only quick moods; the full controls live in
  // Settings → Comfort → Sensory mood. Dock buttons would invite
  // mid-show accidental changes to a self-regulation control.
  'sensory-calm',
  'sensory-stimulate',
  'sensory-reset',
  'sensory-breathing-toggle',
  // Handing the page to an AI is set up once, from Settings or the palette.
  // While one is connected its own card carries Pause and Disconnect.
  'ai-stage-link',
  // A session the visitor sets up and sits with, not a mid-show move: it
  // hides the dock while it runs, so a dock button would vanish on press.
  'paced-breathing',
  // Keyboard-first tuning of the playing preset (shortcut-registry.ts binds
  // H, W, I, O, J and < >). The dock's transition control opens the ladder
  // of durations, which covers blend-vs-cut; a bar button per nudge would
  // be ten buttons for what is a keyboard idiom.
  'toggle-transition-mode',
  'wave-mode-next',
  'wave-mode-previous',
  'nudge-zoom-in',
  'nudge-zoom-out',
  'nudge-warp-up',
  'nudge-warp-down',
  'nudge-wave-scale-up',
  'nudge-wave-scale-down',
  'nudge-rotate-right',
  'nudge-rotate-left',
  // Local file playlist navigation is only relevant when playing a multi-track
  // audio file playlist; its controls live in the audio popover
  // (AudioStatusControl.tsx) and AudioSourcePanel.tsx rather than occupying fixed
  // dock buttons on the main stage bar.
  'next-audio-track',
  'prev-audio-track',
  // Tempo is timed by hand: K and Shift+K, or a MIDI pad learned to these
  // ids. A dock menu row closes after each click, so it cannot be tapped in
  // time, and the cue monitor's BPM readout says who owns the tempo.
  'tap-tempo',
  'tempo-follow-music',
  'tempo-nudge-earlier',
  'tempo-nudge-later',
  // A live cut made on the beat: the D key (held, or latched with a double
  // tap) or a MIDI pad mapped to this id, which runs the palette row. A menu
  // row is two taps away, too slow for the moment it exists for.
  'toggle-blackout',
]);

/**
 * Dock data-action ids that are deliberately dock-only — no palette action
 * exists (or reasonably could exist) for them. Every entry here must be
 * justified by reading palette-actions.ts' action list, not added just to
 * make the check pass.
 *
 * - 'toggle-pip': Picture-in-Picture is gated behind a browser support
 *   check (`pip.supported`) that only makes sense as a dock control.
 * - 'open-palette': the dock's "open command palette" button — a palette
 *   action to open the palette from within itself would be meaningless.
 * - 'transition-menu': the trigger that opens the transition ladder. The
 *   rungs inside it carry the palette ids (transition-cut / -1s / -2.5s /
 *   -5s); the trigger itself only discloses them.
 */
const DOCK_ONLY_EXEMPT = new Set([
  'toggle-pip',
  'open-palette',
  // Switches the open menu to its Share sheet. The palette lists the sheet's
  // rows itself, so it has no equivalent of the switch.
  'open-share',
  // Likewise the one-column menu's second page.
  'open-tools-menu',
]);

function extractPaletteActionIds(source: string): string[] {
  const startMarker = 'export function buildPaletteActions(';
  const startIdx = source.indexOf(startMarker);
  if (startIdx === -1) {
    throw new Error(
      `Could not find "${startMarker}" in ${PALETTE_PATH}. The palette action builder may have moved or been renamed — update this script's boundary marker.`,
    );
  }
  // Bound the scan to the builder's returned array: it ends at the first
  // top-level `];\n}` after the start.
  const rest = source.slice(startIdx);
  const endMatch = /\n {2}\];\n\}/.exec(rest);
  if (!endMatch) {
    throw new Error(
      `Could not find the end of buildPaletteActions' returned array in ${PALETTE_PATH}. The function may have been restructured — update this script's boundary pattern.`,
    );
  }
  const block = rest.slice(0, endMatch.index);

  const ids: string[] = [];
  const idPattern = /id:\s*'([a-z0-9.-]+)'/g;
  let match: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
  while ((match = idPattern.exec(block)) !== null) {
    ids.push(match[1]);
  }
  return ids;
}

/** Small option arrays StageControls.tsx builds template-literal
 * data-action ids from, so we can resolve those to real ids instead of
 * skipping them. Kept in sync by hand with StageControls.tsx's own
 * TRANSITION_STEPS / AUDIO_SOURCE_OPTIONS — if those change shape, this
 * resolver (or its ids) needs a matching update. */
function resolveTemplateDockActionIds(source: string): {
  ids: string[];
  warnings: string[];
} {
  const ids: string[] = [];
  const warnings: string[] = [];

  // TRANSITION_STEPS: { mode: 'cut' | 'blend', seconds: number }[], rendered
  // via data-action={transitionActionId(step)} — 'transition-cut' or
  // `transition-${seconds}s`. One rung is spelled by name
  // (DEFAULT_BLEND_DURATION_SECONDS) so the default is on the ladder by
  // construction; it is resolved from its declaration.
  const transitionBlockMatch = source.match(
    /const TRANSITION_STEPS = \[([\s\S]*?)\];/,
  );
  if (transitionBlockMatch) {
    const stepPattern =
      /\{\s*mode:\s*'(cut|blend)'\s*as const,\s*seconds:\s*([\d.]+|DEFAULT_BLEND_DURATION_SECONDS)\s*\}/g;
    const defaultSeconds = readDefaultBlendDurationSeconds();
    let m: RegExpExecArray | null;
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
    while ((m = stepPattern.exec(transitionBlockMatch[1])) !== null) {
      const [, mode, secondsSource] = m;
      const seconds =
        secondsSource === 'DEFAULT_BLEND_DURATION_SECONDS'
          ? defaultSeconds
          : secondsSource;
      ids.push(mode === 'cut' ? 'transition-cut' : `transition-${seconds}s`);
    }
    if (ids.length === 0) {
      warnings.push(
        'Found TRANSITION_STEPS but could not parse any {mode, seconds} entries out of it — check the shape has not changed.',
      );
    }
  } else {
    warnings.push(
      'Could not find TRANSITION_STEPS in StageControls.tsx to resolve its templated data-action ids.',
    );
  }

  // AUDIO_SOURCE_OPTIONS: { source: 'demo' | 'microphone' | 'tab', ... }[],
  // rendered via data-action={`audio-${option.source}`}
  const audioBlockMatch = source.match(
    /const AUDIO_SOURCE_OPTIONS = \[([\s\S]*?)\];/,
  );
  if (audioBlockMatch) {
    const sourcePattern = /source:\s*'([a-z-]+)'\s*as const/g;
    let m: RegExpExecArray | null;
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
    while ((m = sourcePattern.exec(audioBlockMatch[1])) !== null) {
      ids.push(`audio-${m[1]}`);
    }
    if (ids.length === 0) {
      warnings.push(
        'Found AUDIO_SOURCE_OPTIONS but could not parse any {source} entries out of it — check the shape has not changed.',
      );
    }
  } else {
    warnings.push(
      'Could not find AUDIO_SOURCE_OPTIONS in StageControls.tsx to resolve its templated data-action ids.',
    );
  }

  return { ids, warnings };
}

function extractDockActionIds(source: string): {
  ids: string[];
  warnings: string[];
} {
  const ids: string[] = [];
  const warnings: string[] = [];

  // `data-action="literal-id"` — static string attribute
  const staticAttrPattern = /data-action="([a-z0-9.-]+)"/g;
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
  while ((m = staticAttrPattern.exec(source)) !== null) {
    ids.push(m[1]);
  }

  // `data-action={item.actionId}` — resolved by reading each MenuItem's own
  // `actionId: 'literal-id'` field. We don't try to correlate these two
  // patterns positionally (too fragile against reordering); instead we just
  // collect every `actionId: '...'` literal directly, since every
  // data-action={item.actionId} usage in this file is fed exclusively by
  // MenuItem objects with a literal actionId string.
  const actionIdFieldPattern = /actionId:\s*'([a-z0-9.-]+)'/g;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
  while ((m = actionIdFieldPattern.exec(source)) !== null) {
    ids.push(m[1]);
  }

  // Confirm every `data-action={...}` computed usage is one we resolved
  // above (`item.actionId`, the transition ladder's `transitionActionId(step)`
  // — resolved from TRANSITION_STEPS by resolveTemplateDockActionIds — or an
  // audio-source template literal), otherwise warn instead of silently
  // missing coverage.
  const computedAttrPattern = /data-action=\{([^}]+)\}/g;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex exec loop
  while ((m = computedAttrPattern.exec(source)) !== null) {
    const expr = m[1].trim();
    const isKnownShape =
      expr === 'item.actionId' ||
      // A MenuItem's companion button, fed by its own `actionId:` literal.
      expr === 'companion.actionId' ||
      expr === 'transitionActionId(step)' ||
      expr.startsWith('`audio-');
    if (!isKnownShape) {
      warnings.push(
        `Unrecognized computed data-action expression "${expr}" in StageControls.tsx — this script does not statically resolve it, so it is not checked for drift.`,
      );
    }
  }

  const templateResult = resolveTemplateDockActionIds(source);
  ids.push(...templateResult.ids);
  warnings.push(...templateResult.warnings);

  return { ids: [...new Set(ids)], warnings };
}

export function checkAgentActionIds(): boolean {
  let paletteSource: string;
  let stageControlsSource: string;
  try {
    paletteSource = readFileSync(PALETTE_PATH, 'utf8');
  } catch (error) {
    logError(`Failed to read ${PALETTE_PATH}: ${(error as Error).message}`);
    return false;
  }
  try {
    stageControlsSource = readFileSync(STAGE_CONTROLS_PATH, 'utf8');
  } catch (error) {
    logError(
      `Failed to read ${STAGE_CONTROLS_PATH}: ${(error as Error).message}`,
    );
    return false;
  }

  let paletteIds: string[];
  try {
    paletteIds = extractPaletteActionIds(paletteSource);
  } catch (error) {
    logError((error as Error).message);
    return false;
  }
  if (paletteIds.length === 0) {
    logError(
      `Parsed zero action ids out of paletteActions in ${PALETTE_PATH} — the extraction regex is likely broken.`,
    );
    return false;
  }

  const { ids: dockIds, warnings: dockWarnings } =
    extractDockActionIds(stageControlsSource);
  if (dockIds.length === 0) {
    logError(
      `Parsed zero data-action ids out of ${STAGE_CONTROLS_PATH} — the extraction regex is likely broken.`,
    );
    return false;
  }
  for (const warning of dockWarnings) {
    logWarning(warning);
  }

  logInfo(
    `Parsed ${paletteIds.length} palette action ids and ${dockIds.length} dock data-action ids.`,
  );

  const paletteIdSet = new Set(paletteIds);
  const dockIdSet = new Set(dockIds);

  let errorsCount = 0;

  for (const id of paletteIds) {
    if (dockIdSet.has(id)) continue;
    if (PALETTE_ONLY_EXEMPT.has(id)) {
      logInfo(`Palette action "${id}" is deliberately palette-only (exempt).`);
      continue;
    }
    logError(
      `Palette action "${id}" (defined in palette-actions.ts) has no matching data-action in StageControls.tsx, and is not on the PALETTE_ONLY_EXEMPT list. Either add a dock control with data-action="${id}", or add it to PALETTE_ONLY_EXEMPT with a comment justifying why it is palette-only.`,
    );
    errorsCount += 1;
  }

  for (const id of dockIds) {
    if (paletteIdSet.has(id)) continue;
    if (DOCK_ONLY_EXEMPT.has(id)) {
      logInfo(`Dock data-action "${id}" is deliberately dock-only (exempt).`);
      continue;
    }
    logError(
      `Dock data-action "${id}" (in StageControls.tsx) does not match any palette action id in palette-actions.ts — likely a typo or a stale id left after a rename. Either fix the id, or add it to DOCK_ONLY_EXEMPT with a comment justifying why it is dock-only.`,
    );
    errorsCount += 1;
  }

  // Exempt entries that turned out to no longer be needed are themselves a
  // form of drift (dead documentation of a gap that closed) — flag them so
  // the lists stay minimal and truthful.
  for (const id of PALETTE_ONLY_EXEMPT) {
    if (!paletteIdSet.has(id)) {
      logError(
        `PALETTE_ONLY_EXEMPT lists "${id}", but it is no longer a palette action id — remove it from the exempt list in scripts/check-agent-action-ids.ts.`,
      );
      errorsCount += 1;
    } else if (dockIdSet.has(id)) {
      logError(
        `PALETTE_ONLY_EXEMPT lists "${id}", but a matching dock data-action now exists — remove it from the exempt list in scripts/check-agent-action-ids.ts.`,
      );
      errorsCount += 1;
    }
  }
  for (const id of DOCK_ONLY_EXEMPT) {
    if (!dockIdSet.has(id)) {
      logError(
        `DOCK_ONLY_EXEMPT lists "${id}", but it is no longer a dock data-action id — remove it from the exempt list in scripts/check-agent-action-ids.ts.`,
      );
      errorsCount += 1;
    } else if (paletteIdSet.has(id)) {
      logError(
        `DOCK_ONLY_EXEMPT lists "${id}", but a matching palette action now exists — remove it from the exempt list in scripts/check-agent-action-ids.ts.`,
      );
      errorsCount += 1;
    }
  }

  if (errorsCount > 0) {
    logError(`Agent action id drift check failed with ${errorsCount} errors.`);
    return false;
  }

  logInfo('Agent action id drift check passed successfully.');
  return true;
}

if (import.meta.main) {
  const ok = checkAgentActionIds();
  if (!ok) {
    process.exit(1);
  }
}
