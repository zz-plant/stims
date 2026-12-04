/**
 * Keyboard Shortcut Registry — defines global keyboard shortcuts, platform-specific key combinations
 * (Mac vs Windows/Linux), priority scopes, and visual shortcut cheat sheets.
 */

import { readStored, writeStored } from '../core/state/browser-storage.ts';

export type ShortcutActionId =
  | 'palette'
  | 'audio'
  | 'fullscreen'
  | 'browse'
  | 'settings'
  | 'editor'
  | 'refine'
  | 'visualsearch'
  | 'inspect'
  | 'shuffle'
  | 'previous'
  | 'favorite'
  | 'quick-select'
  | 'help'
  | 'close'
  | 'compile'
  | 'editor-compare'
  | 'queue-add'
  | 'preset-lock'
  | 'autoplay'
  | 'live-performance'
  | 'tap-tempo'
  | 'tempo-follow-music'
  | 'record'
  | 'generate'
  | 'theme'
  | 'blackout'
  | 'flash'
  | 'transition-mode'
  | 'wave-mode-next'
  | 'wave-mode-previous'
  | 'zoom-in'
  | 'zoom-out'
  | 'warp-up'
  | 'warp-down'
  | 'wave-scale-up'
  | 'wave-scale-down'
  | 'rotate-right'
  | 'rotate-left';

export type ShortcutDefinition = {
  id: ShortcutActionId;
  label: string;
  defaultKeys: string[];
  configurable?: boolean;
  /**
   * Sub-heading the shortcuts dialog draws above this entry and the ones
   * that follow it. Entries are authored in group order; only the first of
   * a run needs to name it.
   */
  group?: string;
  /**
   * The command-palette action this binding corresponds to.
   *
   * Set on every binding that has a palette equivalent, whether or not the
   * palette is what runs it — it is the join that lets any surface showing
   * that action look up its key (see shortcutHintFor).
   */
  paletteActionId?: string;
  /**
   * Dispatch by running `paletteActionId` instead of a bespoke handler in
   * useKeyboardShortcuts.
   *
   * Kept separate from paletteActionId because several bindings correspond to
   * a palette action but must NOT be dispatched through it: 'shuffle' and
   * 'previous' are gated on liveMode in the hook, and routing them here would
   * quietly bypass that gate and call the engine before it is mounted.
   */
  dispatchViaPalette?: boolean;
};

export const SHORTCUT_STORAGE_KEY = 'stims:keyboard-shortcuts:v1';

export const SHORTCUT_REGISTRY: ShortcutDefinition[] = [
  {
    // The most-reached-for shortcut in the app was the one the help dialog
    // never mentioned: it lived as a hardcoded Cmd+K handler inside
    // CommandPalette.tsx, outside this registry, so it appeared in no list
    // and could not be rebound. The palette is also the only route to the
    // ~20 actions that have no key of their own, which made it the worst
    // possible thing to leave undiscoverable.
    id: 'palette',
    label: 'Command palette (everything else)',
    defaultKeys: ['Cmd+K'],
    paletteActionId: 'open-palette',
  },
  {
    // Space used to stop audio, which unmounts the engine and lands on the
    // start page — the most universal media key doing the app's most
    // destructive thing, with no key to undo it. It now holds the picture
    // and releases it; stopping audio is a named item in the dock menu.
    id: 'audio',
    label: 'Pause or resume the visuals (on the start page: choose audio)',
    defaultKeys: ['Space'],
    paletteActionId: 'toggle-playback',
  },
  {
    id: 'fullscreen',
    label: 'Full screen',
    defaultKeys: ['F'],
    paletteActionId: 'toggle-fullscreen',
  },
  {
    id: 'browse',
    label: 'Browse presets',
    defaultKeys: ['B'],
    paletteActionId: 'open-browse',
  },
  {
    id: 'settings',
    label: 'Settings',
    defaultKeys: ['S'],
    paletteActionId: 'open-settings',
  },
  {
    id: 'editor',
    label: 'Edit preset code',
    defaultKeys: ['E'],
    paletteActionId: 'open-editor',
  },
  {
    id: 'refine',
    label: 'Refine with AI',
    defaultKeys: ['G'],
    paletteActionId: 'open-refine',
  },
  {
    id: 'visualsearch',
    label: 'Find a preset by sound, look or reference',
    defaultKeys: ['M'],
    paletteActionId: 'find-similar',
  },
  {
    id: 'inspect',
    label: 'Inspect the stage: click a spot to name its equations',
    defaultKeys: ['Alt+I'],
    paletteActionId: 'toggle-canvas-inspector',
    dispatchViaPalette: true,
  },
  {
    id: 'shuffle',
    label: 'Play a random preset',
    defaultKeys: ['N', 'ArrowRight'],
    paletteActionId: 'next-preset',
  },
  {
    id: 'previous',
    label: 'Back to the last preset',
    // Backspace came from the runtime's own key layer, where it went back
    // undocumented; kept as an alias now that the layer is gone.
    defaultKeys: ['P', 'ArrowLeft', 'Backspace'],
    paletteActionId: 'previous-preset',
  },
  {
    id: 'favorite',
    label: 'Save this preset, or remove it from saved',
    // Not L: that is preset lock, below.
    defaultKeys: ['A'],
    paletteActionId: 'save-preset',
  },
  {
    // L was owned by the MilkDrop runtime's own document-level key layer
    // (runtime/ui-bridge.ts) since before this registry existed, and this
    // entry only documented it. That layer is gone — the standalone overlay
    // it served redirects here now — so the shell dispatches the key itself.
    id: 'preset-lock',
    label: 'Keep this preset (autoplay won’t change it)',
    defaultKeys: ['L'],
    paletteActionId: 'toggle-preset-lock',
    dispatchViaPalette: true,
  },
  {
    // The digits pick the numbered cards while Browse is open; the cards
    // wear their numbers, so the mapping is visible rather than guessed. The
    // numbers are only worn while the search field is not focused — a digit
    // typed there is a search — so the label says when they answer.
    id: 'quick-select',
    label: 'Play a numbered preset in Browse (once you leave the search box)',
    defaultKeys: ['1–9'],
    configurable: false,
  },
  {
    id: 'help',
    label: 'Show this list',
    defaultKeys: ['?'],
    paletteActionId: 'open-shortcuts',
  },
  {
    id: 'close',
    label: 'Close the open panel',
    defaultKeys: ['Esc'],
    configurable: false,
  },
  {
    id: 'compile',
    label: 'Apply edits to the stage now (in the editor)',
    defaultKeys: ['Cmd+Enter'],
    configurable: false,
  },
  // Bound inside the code editor (editor-panel.ts), listed here so the one
  // way to compare an edit with the original is written down somewhere.
  {
    id: 'editor-compare',
    label: 'Compare your edit with the original (in the editor)',
    defaultKeys: ['Cmd+Shift+B'],
    configurable: false,
  },
  // Bound by dispatching the palette action of the same name.
  //
  // A letter has to clear two claimants, and only the first is visible from
  // this file:
  //   1. this registry;
  //   2. the focused-canvas surface (core/unified-input.ts), which
  //      stopPropagation()s its pointer, gesture and performance
  //      (E/X/Q/Z/R/space/1-3/brackets) keys.
  // The MilkDrop runtime used to be a third, with its own document-level
  // handler for H, L, R, W and an I/J/O/Q nudge map; those bindings now live
  // here (the nudge group below) or were retired (R duplicated N). With D
  // and Y (stage utilities) and K (tap tempo) taken, no bare letter is free
  // after everything below, so a new binding needs a Shift chord; the canvas
  // holds Q, R, X and Z as performance keys whenever the stage has focus.
  {
    id: 'queue-add',
    label: 'Queue this preset to play next',
    // Not Q: the canvas takes it as a performance key.
    defaultKeys: ['U'],
    paletteActionId: 'queue-add',
    dispatchViaPalette: true,
  },
  {
    // Shift+D, for "display" — the mode is about driving one.
    id: 'live-performance',
    label: 'Turn live performance mode on or off',
    defaultKeys: ['Shift+D'],
    paletteActionId: 'toggle-live-performance',
    dispatchViaPalette: true,
  },
  {
    id: 'autoplay',
    label: 'Turn autoplay on or off',
    defaultKeys: ['T'],
    paletteActionId: 'toggle-autoplay',
    dispatchViaPalette: true,
  },
  {
    // K, for "kick": tap it on the beat, starting on the downbeat.
    id: 'tap-tempo',
    label: 'Tap tempo (first tap is the downbeat; one tap later re-syncs)',
    defaultKeys: ['K'],
    paletteActionId: 'tap-tempo',
    dispatchViaPalette: true,
  },
  {
    id: 'tempo-follow-music',
    label: 'Clear tapped tempo (follow the music)',
    defaultKeys: ['Shift+K'],
    paletteActionId: 'tempo-follow-music',
    dispatchViaPalette: true,
  },
  {
    // C, not R: the overlay layer owns R.
    id: 'record',
    label: 'Record video (press again to stop and save)',
    defaultKeys: ['C'],
    paletteActionId: 'open-record',
    dispatchViaPalette: true,
  },
  {
    // Shift+G pairs with G (refine): both are the AI panels, and the shifted
    // variant reads as the heavier of the two.
    id: 'generate',
    label: 'Generate with AI',
    defaultKeys: ['Shift+G'],
    paletteActionId: 'open-generate',
    dispatchViaPalette: true,
  },
  {
    id: 'theme',
    label: 'Cycle theme (dark / light / system)',
    defaultKeys: ['V'],
    paletteActionId: 'cycle-theme',
    dispatchViaPalette: true,
  },
  // ── Live stage utilities ────────────────────────────────────────────
  // Presentation-only cuts a performer reaches for mid-show. Both act on
  // the presentation layer (a luminance channel and an overlay), so no
  // preset state, equation or audio source is touched. The hook handles
  // keydown and keyup for these: they are holds, and the flash must end
  // when the key does.
  {
    // D, not B/W/F: those are taken (browse, next waveform, full screen).
    // A hold cuts the picture; two fast taps latch it for the whole
    // break; one more press brings it back.
    id: 'blackout',
    group: 'Live stage utilities',
    label: 'Black out the stage (hold, or double-tap to keep it dark)',
    defaultKeys: ['D'],
    // The palette row latches (stage-utilities toggleBlackout); the key
    // keeps its own hold handling in useKeyboardShortcuts.
    paletteActionId: 'toggle-blackout',
  },
  {
    // Y, for the moment the lights hit. Never latches: a white screen is
    // for the drop, and the strobe is made by tapping. Off while Reduce
    // flashing is on (stage-utilities handleFlashKeyDown).
    id: 'flash',
    label:
      'White flash (hold; tap repeatedly to strobe; off while Reduce flashing is on)',
    defaultKeys: ['Y'],
  },
  // ── Tune the playing preset ─────────────────────────────────────────
  // The MilkDrop runtime's old nudge keys, kept on the letters people knew
  // (I zoom, O warp, J wave scale, W wave mode, H blend/cut) with the
  // shifted chord as the opposite direction. Q (video echo zoom) is not
  // carried over: the canvas takes Q as a performance key, so it would be
  // dead whenever the stage had focus. Each step edits the preset's source,
  // the same as a drag in the editor, and says where the value landed.
  {
    id: 'transition-mode',
    group: 'Tune the playing preset',
    label: 'Switch between blend and cut (saved as your default)',
    defaultKeys: ['H'],
    paletteActionId: 'toggle-transition-mode',
    dispatchViaPalette: true,
  },
  {
    id: 'wave-mode-next',
    label: 'Next waveform (edits this preset)',
    defaultKeys: ['W'],
    paletteActionId: 'wave-mode-next',
    dispatchViaPalette: true,
  },
  {
    id: 'wave-mode-previous',
    label: 'Previous waveform (edits this preset)',
    defaultKeys: ['Shift+W'],
    paletteActionId: 'wave-mode-previous',
    dispatchViaPalette: true,
  },
  {
    id: 'zoom-in',
    label: 'Zoom in (edits this preset)',
    defaultKeys: ['I'],
    paletteActionId: 'nudge-zoom-in',
    dispatchViaPalette: true,
  },
  {
    id: 'zoom-out',
    label: 'Zoom out (edits this preset)',
    defaultKeys: ['Shift+I'],
    paletteActionId: 'nudge-zoom-out',
    dispatchViaPalette: true,
  },
  {
    id: 'warp-up',
    label: 'More warp (edits this preset)',
    defaultKeys: ['O'],
    paletteActionId: 'nudge-warp-up',
    dispatchViaPalette: true,
  },
  {
    id: 'warp-down',
    label: 'Less warp (edits this preset)',
    defaultKeys: ['Shift+O'],
    paletteActionId: 'nudge-warp-down',
    dispatchViaPalette: true,
  },
  {
    id: 'wave-scale-up',
    label: 'Bigger waveform (edits this preset)',
    defaultKeys: ['J'],
    paletteActionId: 'nudge-wave-scale-up',
    dispatchViaPalette: true,
  },
  {
    id: 'wave-scale-down',
    label: 'Smaller waveform (edits this preset)',
    defaultKeys: ['Shift+J'],
    paletteActionId: 'nudge-wave-scale-down',
    dispatchViaPalette: true,
  },
  {
    id: 'rotate-right',
    label: 'Rotate clockwise (edits this preset)',
    defaultKeys: ['>'],
    paletteActionId: 'nudge-rotate-right',
    dispatchViaPalette: true,
  },
  {
    id: 'rotate-left',
    label: 'Rotate counterclockwise (edits this preset)',
    defaultKeys: ['<'],
    paletteActionId: 'nudge-rotate-left',
    dispatchViaPalette: true,
  },
];

export type ShortcutOverrides = Partial<Record<ShortcutActionId, string[]>>;

function normalizeKey(key: string) {
  return key.trim();
}

export function getShortcutKeys(
  id: ShortcutActionId,
  overrides: ShortcutOverrides = {},
) {
  const def = SHORTCUT_REGISTRY.find((entry) => entry.id === id);
  return overrides[id]?.filter(Boolean) ?? def?.defaultKeys ?? [];
}

// Reads happen on every document keydown (useKeyboardShortcuts), so the
// parsed overrides are cached; writes go through writeShortcutOverrides
// below, and cross-tab edits invalidate via the storage event.
let overridesCache: ShortcutOverrides | null = null;
const overridesListeners = new Set<() => void>();
function notifyOverridesListeners() {
  for (const listener of overridesListeners) listener();
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === SHORTCUT_STORAGE_KEY || event.key === null) {
      overridesCache = null;
      notifyOverridesListeners();
    }
  });
}

/**
 * Subscribes to rebinds, for `useSyncExternalStore` with
 * `readShortcutOverrides` as the snapshot (it returns the same object until
 * the bindings change).
 *
 * A component that shows hints should read the overrides this way and pass
 * them to `shortcutHintFor` / `ariaKeyShortcutsFor`, not lean on their
 * defaulted argument: React Compiler memoizes a call whose arguments never
 * change, so a defaulted read is made once and a rebind never shows.
 */
export function subscribeShortcutOverrides(listener: () => void) {
  overridesListeners.add(listener);
  return () => {
    overridesListeners.delete(listener);
  };
}

export function readShortcutOverrides(): ShortcutOverrides {
  if (overridesCache) return overridesCache;
  try {
    const parsed = JSON.parse(
      readStored(SHORTCUT_STORAGE_KEY) ?? '{}',
    ) as ShortcutOverrides;
    overridesCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    overridesCache = {};
  }
  return overridesCache;
}

/** Returns false (instead of throwing) when the write could not persist. */
export function writeShortcutOverrides(overrides: ShortcutOverrides): boolean {
  // A quota/private-browsing failure here runs inside a keydown handler;
  // letting it throw would take down the whole app via the error boundary
  // for what is only a rebind that fails to persist.
  if (!writeStored(SHORTCUT_STORAGE_KEY, JSON.stringify(overrides))) {
    console.warn('[shortcuts] Could not save shortcut overrides.');
    return false;
  }
  overridesCache = overrides;
  notifyOverridesListeners();
  return true;
}

type ParsedShortcut = {
  /** Cmd on Apple, Ctrl elsewhere — matched against either. */
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
};

/** Aliases so 'Esc', 'Escape', 'Space', 'Return' all land on one spelling. */
const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  return: 'enter',
  ' ': 'space',
  spacebar: 'space',
  del: 'delete',
};

function canonicalKey(key: string): string {
  // The space bar arrives as ' ', which trims away to nothing — resolve it
  // before normalizeKey() can erase it.
  if (key === ' ') return 'space';
  const lower = normalizeKey(key).toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
}

/**
 * Parses 'Cmd+Enter' / 'Shift+/' / 'B' into modifiers plus a key.
 *
 * 'Cmd', 'Ctrl', 'Control', 'Command' and 'Mod' all collapse to one flag:
 * a binding written for one desktop platform should work on the other, and
 * nothing here wants to distinguish Cmd from Ctrl.
 */
export function parseShortcut(spec: string): ParsedShortcut {
  const parts = normalizeKey(spec).split('+');
  const key = canonicalKey(parts.pop() ?? '');
  const parsed: ParsedShortcut = { mod: false, alt: false, shift: false, key };
  for (const part of parts) {
    switch (part.trim().toLowerCase()) {
      case 'cmd':
      case 'command':
      case 'ctrl':
      case 'control':
      case 'meta':
      case 'mod':
        parsed.mod = true;
        break;
      case 'alt':
      case 'option':
        parsed.alt = true;
        break;
      case 'shift':
        parsed.shift = true;
        break;
      default:
        break;
    }
  }
  return parsed;
}

/**
 * True when `event` is exactly the chord `spec` describes.
 *
 * The modifier comparison is the point. Matching on `event.key` alone meant
 * every single-letter binding also fired on its Cmd/Ctrl equivalent, and
 * because the handler calls preventDefault(), that took the browser's own
 * Save, Find, Print and Select-all down with it. A binding that declares no
 * modifier now requires that none of Cmd/Ctrl/Alt are held.
 *
 * Shift is compared only for keys where it is a real distinction. Letters,
 * digits and named keys must match exactly, so 'Shift+X' and 'X' stay
 * separate bindings rather than both firing on one press. Punctuation is
 * exempt: '?' already arrives as '?' with Shift held on a US layout, so
 * demanding shift === false there would make the help key unreachable.
 */
export function eventMatchesShortcutSpec(
  event: Pick<
    KeyboardEvent,
    'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
  >,
  spec: string,
): boolean {
  const parsed = parseShortcut(spec);
  if (!parsed.key) return false;
  if (canonicalKey(event.key) !== parsed.key) return false;

  const mod = event.metaKey || event.ctrlKey;
  if (parsed.mod !== mod) return false;
  if (parsed.alt !== event.altKey) return false;
  // Punctuation reaches us already shifted; letters/digits/named keys do not.
  const shiftIsSignificant = !(
    parsed.key.length === 1 && !/[a-z0-9]/.test(parsed.key)
  );
  if (shiftIsSignificant && parsed.shift !== event.shiftKey) return false;
  if (!shiftIsSignificant && parsed.shift && !event.shiftKey) return false;
  return true;
}

export function eventMatchesShortcut(
  event: Pick<
    KeyboardEvent,
    'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'
  >,
  id: ShortcutActionId,
  overrides: ShortcutOverrides = {},
) {
  return getShortcutKeys(id, overrides).some((candidate) =>
    eventMatchesShortcutSpec(event, candidate),
  );
}

const APPLE_PLATFORM =
  typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '');

/**
 * Renders a binding for display: 'Cmd+K' on Apple, 'Ctrl+K' everywhere else.
 *
 * Specs are authored with 'Cmd' because that is what the matcher treats as
 * interchangeable with Ctrl, but showing a Windows user "Cmd" names a key
 * their keyboard does not have.
 */
export function formatShortcutForDisplay(spec: string): string {
  if (APPLE_PLATFORM) return spec;
  return spec.replace(/\b(cmd|command|meta|mod)\b/gi, 'Ctrl');
}

function definitionForPaletteAction(paletteActionId: string) {
  return SHORTCUT_REGISTRY.find(
    (entry) => entry.paletteActionId === paletteActionId,
  );
}

/**
 * The key to show next to a command-palette action, wherever that action is
 * listed — the palette, the stage dock's menu, a button tooltip.
 *
 * Reads through overrides rather than returning the default. Every hint used
 * to be a hardcoded literal at its call site, which meant that rebinding a
 * shortcut in the shortcuts dialog left every other surface advertising the
 * old key. Returns undefined when the action has no binding.
 */
export function shortcutHintFor(
  paletteActionId: string,
  overrides: ShortcutOverrides = readShortcutOverrides(),
): string | undefined {
  const def = definitionForPaletteAction(paletteActionId);
  if (!def) return undefined;
  const [first] = getShortcutKeys(def.id, overrides);
  return first ? formatShortcutForDisplay(first) : undefined;
}

/**
 * The same binding as an `aria-keyshortcuts` value.
 *
 * A tooltip reading "Previous (P)" is invisible to a screen reader; this is
 * the attribute that announces the key on the control itself. Modifier names
 * follow the attribute's own vocabulary (Alt/Control/Meta/Shift), and a
 * Cmd-or-Ctrl binding is published as both so neither platform's user is told
 * about a key they do not have.
 */
export function ariaKeyShortcutsFor(
  paletteActionId: string,
  overrides: ShortcutOverrides = readShortcutOverrides(),
): string | undefined {
  const def = definitionForPaletteAction(paletteActionId);
  if (!def) return undefined;
  const specs = getShortcutKeys(def.id, overrides).flatMap((spec) => {
    const parsed = parseShortcut(spec);
    if (!parsed.key) return [];
    // The attribute wants real key names ('ArrowLeft', 'Escape'), so take the
    // spelling as authored rather than the lowercased form the matcher uses.
    const authored = spec.split('+').pop()?.trim() ?? '';
    const key = authored.length === 1 ? authored.toUpperCase() : authored;
    const suffix = [
      parsed.alt ? 'Alt' : null,
      parsed.shift ? 'Shift' : null,
      key,
    ]
      .filter(Boolean)
      .join('+');
    return parsed.mod ? [`Meta+${suffix}`, `Control+${suffix}`] : [suffix];
  });
  return specs.length > 0 ? specs.join(' ') : undefined;
}
