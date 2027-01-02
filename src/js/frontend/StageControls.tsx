/**
 * Stage Controls Overlay Component — renders the floating on-stage navigation bar, playback toggles,
 * PiP controls, audio volume meters, preset transition progress, and overlay dialog triggers.
 */

import { describeShaderApproximation } from 'milkdrop-toolchain/src/shader-execution-mode.ts';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import styles from '../../css/StageControls.module.css';
import {
  getActiveAccessibilityPreference,
  subscribeToAccessibilityPreference,
} from '../core/accessibility-preferences.ts';
import {
  isPresetLocked,
  isShowRunning,
  subscribePresetLock,
  togglePresetLock,
} from '../core/preset-lock.ts';
import { noteActionUse } from '../core/services/action-telemetry.ts';
import {
  getExternalDisplayState,
  hasMultipleScreens,
  subscribeExternalDisplay,
} from '../core/services/external-display-service.ts';
import {
  getProjectorState,
  subscribeProjector,
} from '../core/services/projector-window-service.ts';
import {
  isRecordingActive,
  subscribeRecordingActive,
} from '../core/services/recording-state.ts';
import {
  isCanvasInspectorActive,
  toggleCanvasInspectorForSource,
} from '../milkdrop/overlay/stage-overlays.ts';
import { splitPresetDisplay } from '../milkdrop/preset-credit.ts';
import { DEFAULT_BLEND_DURATION_SECONDS } from '../milkdrop/runtime/first-run-preset.ts';
import type { UiIconName } from '../ui/icon-library.ts';
import { isSmartTvDevice } from '../utils/browser/device-detect.ts';
import { AudioStatusControl } from './AudioStatusControl.tsx';
import { runPaletteCommand } from './app-commands.ts';
import { CuttlefishMascot } from './CuttlefishMascot.tsx';
import { displayAudioCapture } from './display-audio-capture.ts';
import { buildCanvasInspectorHooks } from './editor-reveal.ts';
import { pulseHaptic } from './haptics.ts';
import {
  useBottomOverlaySignal,
  useEscapeHandler,
} from './hooks/use-escape-handler.ts';
import { useListKeyboardNav } from './hooks/use-list-keyboard-nav.ts';
import { useAutoHideActivity } from './hooks/useAutoHideActivity.ts';
import { usePictureInPicture } from './hooks/usePictureInPicture.ts';
import { usePresetTransition } from './hooks/usePresetTransition.ts';
import { PanelLoadBoundary } from './PanelLoadBoundary.tsx';
import { prefetchMenuPanelChunks } from './panel-chunks.ts';
import { getPanelTitle } from './panel-registry.ts';
import { openPerformPicker } from './perform-pins.ts';
import { SwatchGraph, SwatchNumber, useStageBandReads } from './Swatch.tsx';
import {
  ariaKeyShortcutsFor,
  readShortcutOverrides,
  type ShortcutOverrides,
  shortcutHintFor,
  subscribeShortcutOverrides,
} from './shortcut-registry.ts';
import { getSyncSessionState, subscribeSyncSession } from './sync-session.ts';
import { UiIcon } from './UiIcon.tsx';
import { IconButton } from './ui/IconButton.tsx';
import { ShellDialog } from './ui/ShellDialog.tsx';
import { ToggleButton } from './ui/ToggleButton.tsx';
import {
  cameraMenuLabel,
  castMenuLabel,
  copyEmbedCodeLabel,
  embedCodeNote,
  embedCodeState,
  endWatchParty,
  isCameraInputOn,
  nearbyPresetRequest,
  openRecordPanel,
  panelToggleLabel,
  playbackToggleLabel,
  playNearbyPreset,
  presentToExternalDisplayAction,
  projectorMenuLabel,
  recordMenuLabel,
  refreshCameraInput,
  SOUND_KEEPS_PLAYING,
  setTransition,
  soundStopsOnPause,
  startAudioSource,
  startOrCopyWatchPartyAction,
  subscribeCameraInput,
  toggleCameraAction,
  togglePanel,
  toggleProjectorAction,
  toggleReduceFlashingAction,
} from './workspace-actions.ts';
import { useEngineSnapshot, useWorkspace } from './workspace-context.tsx';
import { findActivePresetEntry } from './workspace-helpers.ts';

type MenuItem = {
  icon: UiIconName;
  label: string;
  // The bare action. The menu wraps it in `run` (close, then refocus the
  // trigger) at the button, so these lists hold no function that reads a
  // ref: React Compiler skips a component that passes one through a call
  // during render, and these lists go through `.map` there.
  action: () => void;
  active?: boolean;
  // Short group header rendered above the item. Separators between groups
  // are placed by the column layout, not by the items.
  sectionLabel?: string;
  // Stable automation id, matching the command-palette action id where one
  // exists — labels are copy and may change; data-action must not.
  actionId?: string;
  // Shown under the row, and read with it, when its outcome differs from what
  // the rows around it suggest.
  note?: string | null;
  // Still runs, because running it says why it cannot; marked so that reason
  // is no surprise.
  unavailable?: boolean;
  // Moves within the menu instead of leaving it, so `run` must not close it.
  keepsMenuOpen?: boolean;
};

/** Which rows the open menu is showing. */
type MenuView = 'all' | 'share' | 'tools';

/**
 * The compact bar, and with it the one-column menu; matches
 * StageControls.module.css. A phone held sideways is 640-930px wide, but
 * only about 375px tall, and the full bar left its title a few letters.
 */
const SINGLE_COLUMN_MENU_QUERY =
  '(max-width: 639px), (horizontal-viewport-segments: 2), (pointer: coarse) and (max-height: 500px)';

/**
 * Controls the bar shows from 640px up, next to the button that opens the
 * menu. The two-column menu leaves them out; the one-column menu lists them,
 * because the bar drops most of them at the same width.
 */
const ACTIONS_ON_THE_WIDE_BAR: readonly string[] = [
  'nearby-preset',
  'save-preset',
  'toggle-playback',
  'open-share',
  'toggle-fullscreen',
];

/** Names the one-column menu's second page, on its row and as its title. */
const TOOLS_MENU_LABEL = 'Screens, live set and tools';

const VideoShareDialog = lazy(() =>
  import('./VideoShareDialog.tsx').then((module) => ({
    default: module.VideoShareDialog,
  })),
);

/**
 * The transition ladder the stage menu offers as directly pickable options.
 * A subset of the durations Settings offers, chosen so every rung is
 * meaningfully different mid-set rather than eight near-identical values.
 * Settings keeps the full list for when precision matters.
 *
 * The product default (DEFAULT_BLEND_DURATION_SECONDS, 2.5s) is a rung. It
 * was not, and the same state was then reported three ways at once: the
 * trigger printed "2.5s", this ladder marked nothing (exact match), and the
 * overflow menu's copy of it marked "2s" (nearest match) — for every visitor
 * who had never touched the setting.
 */
const TRANSITION_STEPS = [
  { mode: 'cut' as const, seconds: 0 },
  { mode: 'blend' as const, seconds: 1 },
  { mode: 'blend' as const, seconds: DEFAULT_BLEND_DURATION_SECONDS },
  { mode: 'blend' as const, seconds: 5 },
];

function describeTransitionStep(step: (typeof TRANSITION_STEPS)[number]) {
  return step.mode === 'cut'
    ? 'Instant cut'
    : `Blend ${formatSeconds(step.seconds)}s`;
}

/** 2 -> "2", 2.5 -> "2.5", 0.3 -> "0.3": trailing zeros dropped. */
function formatSeconds(seconds: number): string {
  return Number(seconds.toFixed(2)).toString();
}

/**
 * Whether a rung is the engine's current transition. Exact, not nearest, in
 * both ladders: an off-ladder value from Settings (3s, 8s) marks nothing,
 * and the ladder's group label prints the real value instead.
 */
function isTransitionStep(
  step: (typeof TRANSITION_STEPS)[number],
  mode: 'blend' | 'cut',
  seconds: number,
): boolean {
  return (
    mode === step.mode && (step.mode === 'cut' || step.seconds === seconds)
  );
}

/** The palette id a rung dispatches: transition-cut, transition-2.5s, … */
function transitionActionId(step: (typeof TRANSITION_STEPS)[number]) {
  return step.mode === 'cut'
    ? 'transition-cut'
    : `transition-${formatSeconds(step.seconds)}s`;
}

/**
 * The sources worth one-click access mid-set. YouTube and file playback need
 * a URL or a picker, so they stay in the audio setup panel; these three start
 * (or fail with a useful message) straight from the menu.
 */
/**
 * The dock menu lists the same actions the command palette does, so it
 * teaches the same keys. Resolved per render through the registry rather
 * than baked in, so a rebind is reflected here too. Module-level so React
 * does not remount it (and lose its subtree) on every parent render.
 */
const MenuHint = ({
  actionId,
  overrides,
}: {
  actionId: string;
  overrides: ShortcutOverrides;
}) => {
  const hint = shortcutHintFor(actionId, overrides);
  if (!hint) return null;
  return <kbd className={styles.menuHint}>{hint}</kbd>;
};

/**
 * "Tab" alone named nothing a first-time visitor could act on, and both Mic
 * and Tab open a browser prompt; the accessible names say so, and the group
 * hint says it for everyone.
 */
const AUDIO_SOURCE_OPTIONS = [
  { source: 'demo' as const, shortLabel: 'Demo', name: 'Demo audio' },
  {
    source: 'microphone' as const,
    shortLabel: 'Mic',
    name: 'Microphone (asks for microphone access)',
  },
  {
    source: 'tab' as const,
    shortLabel: 'Tab audio',
    name: 'Tab or system audio (asks what to share)',
  },
];

/**
 * The stage element as it is now, for a handler to read when it runs.
 *
 * A function rather than `ui.stageRef.current` inline in a callback: React
 * Compiler infers that `.current` read as a dependency the callback's list
 * cannot name (a `.current` in a dependency list is the bug, not the fix),
 * and skips the whole component. Named as a ref instead, the read makes every
 * menu list that reaches the handler a ref read during render. Read here, the
 * dependency is `ui`, which is what the list already says.
 */
function currentStageElement(ui: {
  stageRef: { readonly current: HTMLElement | null };
}): HTMLElement | null {
  return ui.stageRef.current;
}

/**
 * How long the transition a folded Next starts leaves the dock folded. A
 * switch passes through idle between its load and its blend, so "until the
 * transition ends" would unfold it partway; this outlasts a slow switch.
 */
const KEEP_FOLDED_AFTER_NEXT_MS = 10_000;

export function StageControls({
  isFullscreen,
  onToggleFullscreen,
  onOpenPalette,
  onOpenShortcuts,
  onOpenSets,
}: {
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onOpenPalette?: () => void;
  /** The ? dialog: every key and every stage gesture. */
  onOpenShortcuts?: () => void;
  /** Saved preset sets: save the queue under a name, load or share one. */
  onOpenSets?: () => void;
}) {
  const { ui, engine } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  const [videoShareOpen, setVideoShareOpen] = useState(false);
  const panel = ui.routeState.panel;
  const transitionMode = engineSnapshot?.transitionMode ?? 'blend';
  const blendDuration =
    engineSnapshot?.blendDuration ?? DEFAULT_BLEND_DURATION_SECONDS;
  // What the engine actually holds, not the nearest rung: Settings can set
  // 3s or 8s, and the bar must not claim "2.5s" for either.
  const transitionShortLabel =
    transitionMode === 'cut' ? 'Cut' : `${formatSeconds(blendDuration)}s`;
  const transitionOnLadder = TRANSITION_STEPS.some((step) =>
    isTransitionStep(step, transitionMode, blendDuration),
  );
  const transitionLabel =
    transitionMode === 'cut'
      ? 'Instant cut'
      : `Blend ${formatSeconds(blendDuration)}s`;

  // MilkDrop titles carry the author chain inline ("Krash & Rovastar -
  // Cerebral Demons"), so 93% of the catalog would print the credit twice in
  // the one always-visible strip of chrome — once in full, once truncated.
  // splitPresetDisplay peels the chain off for the byline slot.
  const { title: presetTitle, byline: presetAuthor } = splitPresetDisplay(
    engine.selectedPreset?.title ?? engine.featuredPreset?.title ?? '',
    engine.selectedPreset?.author ?? engine.featuredPreset?.author ?? undefined,
  );
  const currentPresetId =
    engine.selectedPreset?.id ?? engine.featuredPreset?.id ?? null;
  const activeCatalogNumber = (engine.selectedPreset ?? engine.featuredPreset)
    ?.catalogNumber;
  const stageBandReads = useStageBandReads();
  const embedState = embedCodeState(
    findActivePresetEntry(engineSnapshot?.activePresetId, engine) ??
      engine.selectedPreset ??
      engine.featuredPreset,
    engineSnapshot?.sessionState?.dirty ?? false,
  );

  // When the active backend cannot run a preset's shader text, the renderer
  // substitutes a uniform-only approximation — a plausible frame that is not
  // the preset. That used to be invisible: 19 of the 1201 bundled presets
  // carrying shader text are approximated on WebGPU and nothing said so. This
  // marker is deliberately small and sits with the title rather than shouting
  // from a banner: it should be findable by someone wondering why a preset
  // looks wrong, not a warning aimed at everyone watching.
  const shaderApproximation = describeShaderApproximation(
    engineSnapshot?.shaderExecution,
    engineSnapshot?.backend,
  );

  // Shared by the dock item and the palette's `queue-add`: the verb must not
  // mean different things depending on which surface invoked it.
  const queueCurrentPreset = () => {
    const presetId = engineSnapshot?.activePresetId ?? currentPresetId;
    if (!presetId) {
      ui.setStatusMessage('No preset to queue yet.');
      return;
    }
    ui.presetQueue.add(presetId);
    ui.setStatusMessage('Queued. It shows under Up next.');
  };
  // favoritePresets is the store-derived list, so it stays fresh across
  // toggles even if the selectedPreset entry object is a stale snapshot.
  const presetSaved =
    currentPresetId !== null &&
    engine.favoritePresets.some((preset) => preset.id === currentPresetId);

  const syncSession = useSyncExternalStore(
    subscribeSyncSession,
    getSyncSessionState,
  );

  // Read through the store rather than local state: `L` on the MilkDrop
  // keybinding layer toggles the same flag, and a control that only tracked
  // its own clicks would sit there showing the wrong thing.
  const presetLocked = useSyncExternalStore(
    subscribePresetLock,
    isPresetLocked,
    () => false,
  );
  // Read as state rather than through the registry's defaulted argument, so
  // a rebind re-renders the hints: compiled, a call with constant arguments
  // runs once.
  const shortcutOverrides = useSyncExternalStore(
    subscribeShortcutOverrides,
    readShortcutOverrides,
    readShortcutOverrides,
  );
  const reduceFlashing = useSyncExternalStore(
    subscribeToAccessibilityPreference,
    () => getActiveAccessibilityPreference().reduceFlashing,
    () => false,
  );
  // The projector can be closed from its own window, so the row follows the
  // service rather than its own clicks.
  const projector = useSyncExternalStore(
    subscribeProjector,
    getProjectorState,
    getProjectorState,
  );
  const hostingRoom =
    syncSession.role === 'host' && syncSession.status !== 'idle'
      ? syncSession.room
      : null;
  // The menu rows for these say which way a click goes, so they follow the
  // services rather than their own clicks: a cast can end from the receiver,
  // a recording from its panel, a camera from its device.
  const casting = useSyncExternalStore(
    subscribeExternalDisplay,
    () => getExternalDisplayState().mode !== null,
    () => false,
  );
  const recording = useSyncExternalStore(
    subscribeRecordingActive,
    isRecordingActive,
    () => false,
  );
  const cameraOn = useSyncExternalStore(
    subscribeCameraInput,
    isCameraInputOn,
    () => false,
  );

  const [showMenu, setShowMenu] = useState(false);
  const [menuView, setMenuView] = useState<MenuView>('all');
  // Read as the menu opens: any resize closes it, so this cannot outlive the
  // layout it was read in.
  const [singleColumnMenu, setSingleColumnMenu] = useState(false);
  // A pointer resting on the bar, or focus inside it. Measured before this
  // existed: hover the pill, hold still for the 3s timer, and the bar faded
  // out from under the cursor (`:hover` true, `data-visible` false) — the
  // first click after a pause to read the title landed on the stage. Focus
  // had a CSS `:focus-within` reprieve, but that kept the bar painted while
  // the JS flag said hidden, so the reveal handle rendered on top of the
  // title at the same time. Holding through the timer makes the flag and
  // the picture agree; the CSS rule stays as the hard a11y guarantee.
  const [pointerOnBar, setPointerOnBar] = useState(false);
  const [focusOnBar, setFocusOnBar] = useState(false);
  // An open menu holds the bar up. The menus render as siblings of the bar,
  // so the bar's own `:focus-within` reprieve cannot see focus inside them.
  //
  // So does a pause. Three seconds after Space the bar faded and a paused
  // stage was a frozen frame under a "Controls" handle — the same picture as
  // a hung renderer, with the only "Paused" anywhere in a toast that had
  // already gone. Every video player keeps its transport up while paused;
  // the bar's status slot is where this one says "Paused".
  const playbackPaused = engineSnapshot?.playbackPaused ?? false;
  const smartTv = isSmartTvDevice();
  const { visible, signalActivity } = useAutoHideActivity(
    smartTv ? 7000 : 3000,
    true,
    showMenu || pointerOnBar || focusOnBar || playbackPaused,
  );
  const transition = usePresetTransition();
  // Handed the transport so the popout can carry real controls where the
  // browser supports a document-based one; see usePictureInPicture.
  const pip = usePictureInPicture(ui.stageRef, {
    paused: playbackPaused,
    previousPreset: () => void engine.handlePreviousPreset(),
    nextPreset: () => void engine.handleShufflePreset(),
    togglePlayback: () => engine.handleTogglePlayback(),
    playbackLabel: (paused) =>
      playbackToggleLabel(engineSnapshot?.audioSource ?? null, paused),
  });
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const shareBtnRef = useRef<HTMLButtonElement>(null);
  // Whether the bar's Share button opened the menu, so closing hands focus
  // back to it. Phones have no such button, so they always return to ≡.
  const openedFromShareRef = useRef(false);
  const focusMenuOpener = useCallback(() => {
    (openedFromShareRef.current
      ? shareBtnRef.current
      : menuBtnRef.current
    )?.focus();
  }, []);
  const foldedEditRef = useRef<HTMLButtonElement>(null);
  const foldedNextRef = useRef<HTMLButtonElement>(null);
  const keepFoldedUntilRef = useRef(Number.NEGATIVE_INFINITY);

  // Toasts render above every overlay, so they have to know when something
  // occupies the bottom of the screen and move out of its way. Sheets publish
  // that from the shell as data-sheet-open; this menu is bottom-anchored too.
  useBottomOverlaySignal(showMenu);

  // A stable registration: the menu must keep Escape while it is open, even
  // as the shell re-renders around it.
  useEscapeHandler(showMenu, () => {
    setShowMenu(false);
    focusMenuOpener();
  });

  // ARIA already promises menu semantics (role="menu"/"menuitem"); this
  // backs that up with the arrow-key traversal a screen reader user would
  // reasonably expect from it, instead of leaving Tab as the only path.
  useListKeyboardNav(menuRef, {
    // Prefix match covers menuitem, menuitemcheckbox, and menuitemradio, so
    // the transition/audio radio options are on the same roving-tabindex
    // path as the plain items.
    itemSelector: '[role^="menuitem"]',
    orientation: 'vertical',
    deps: [showMenu, menuView],
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: menuView is the trigger, not a value read here: switching view replaces the row that held focus
  useEffect(() => {
    if (!showMenu) return;
    const firstItem =
      menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]');
    firstItem?.focus();
  }, [showMenu, menuView]);

  // Opening this menu is the strongest signal of intent the UI gets before a
  // click: nearly every item in it opens a code-split panel, and the download
  // could not start until one was picked. Start them here instead, while the
  // menu is being read. Idempotent, so reopening the menu costs nothing.
  useEffect(() => {
    if (!showMenu) return;
    prefetchMenuPanelChunks();
    refreshCameraInput();
  }, [showMenu]);

  useEffect(() => {
    if (!showMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      const { target } = event;
      if (
        target instanceof Node &&
        (menuRef.current?.contains(target) ||
          menuBtnRef.current?.contains(target) ||
          shareBtnRef.current?.contains(target))
      )
        return;
      setShowMenu(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, {
      passive: true,
    });
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [showMenu]);

  useEffect(() => {
    if (!showMenu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      // The menu pattern closes on Tab: focus is meant to leave the menu and
      // continue through the page. Without this, Tab walked focus into the
      // content the menu is covering while the menu stayed open on top of it.
      // Focus is left where Tab sends it rather than pulled back to the
      // button, which is the point of pressing Tab.
      if (event.key === 'Tab') {
        setShowMenu(false);
      }
    };
    const handleResize = () => setShowMenu(false);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('orientationchange', handleResize, {
      passive: true,
    });
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, [showMenu]);

  // A transition is exactly the moment the user is wondering what's
  // happening, so surface the dock even if it had auto-hidden — the pill is
  // where the loading/blending state is narrated.
  //
  // Except after the folded dock's Next. Unfolding moved the controls under a
  // thumb about to tap again, and at 390px wide that spot became Edit. The
  // folded row has to stay put for the repeat tap to mean the same thing.
  useEffect(() => {
    if (transition.phase === 'idle') return;
    if (performance.now() < keepFoldedUntilRef.current) return;
    // Nor during an AI's show, which changes presets on the bar for minutes:
    // nobody is waiting for one of these to load.
    if (isShowRunning()) return;
    signalActivity();
  }, [transition.phase, signalActivity]);

  useEffect(() => {
    // An object, not a reassigned `let`, so React Compiler compiles this
    // component (#1540).
    const pending: { activityFrame: number | null } = { activityFrame: null };
    // Not from the folded dock's own buttons. Bringing the bar back marks them
    // inert, so a tap's pointerdown (or the focus it moves) arrived first and
    // dropped the click it was for: the editor stayed shut and a second tap
    // landed on the bar's previous-preset button underneath. The Edit chip
    // signals the activity itself once the editor is opening; Next never does,
    // because the bar would cover the preset it just brought up.
    const fromFoldedButton = (event: Event) =>
      event.target instanceof Node &&
      Boolean(
        foldedEditRef.current?.contains(event.target) ||
          foldedNextRef.current?.contains(event.target),
      );
    const handlePointerMove = (event: PointerEvent) => {
      if (pending.activityFrame !== null || fromFoldedButton(event)) return;
      pending.activityFrame = requestAnimationFrame(() => {
        pending.activityFrame = null;
        signalActivity();
      });
    };
    const handleActivity = (event: Event) => {
      if (!fromFoldedButton(event)) signalActivity();
    };
    document.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    document.addEventListener('pointerdown', handleActivity, { passive: true });
    document.addEventListener('wheel', handleActivity, { passive: true });
    document.addEventListener('keydown', handleActivity);
    // Tabbing into the dock counts as activity too, so the hide timer resets
    // while a keyboard user is reading it (the CSS :focus-within rule is the
    // hard guarantee that focus is never left on a hidden control).
    document.addEventListener('focusin', handleActivity);
    return () => {
      if (pending.activityFrame !== null)
        cancelAnimationFrame(pending.activityFrame);
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerdown', handleActivity);
      document.removeEventListener('wheel', handleActivity);
      document.removeEventListener('keydown', handleActivity);
      document.removeEventListener('focusin', handleActivity);
    };
  }, [signalActivity]);

  // These buttons, the transition rungs and the audio sources do exactly what
  // their palette rows do, so they run those commands (and are logged); the
  // inline handler is the fallback for a dock rendered without App.
  const handleShuffle = useCallback(() => {
    signalActivity();
    pulseHaptic(10);
    runPaletteCommand(
      'next-preset',
      'dock',
      () => void engine.handleShufflePreset(),
    );
  }, [engine, signalActivity]);

  const handlePrevious = useCallback(() => {
    signalActivity();
    pulseHaptic(10);
    runPaletteCommand(
      'previous-preset',
      'dock',
      () => void engine.handlePreviousPreset(),
    );
  }, [engine, signalActivity]);

  // Nearby is the small step in the wandering trio: Back, Nearby, Surprise
  // me. It reuses the visual-embedding index behind the finder's "by look"
  // tab, so "similar" means one thing across the app.
  const handleNearby = useCallback(() => {
    signalActivity();
    pulseHaptic(10);
    void playNearbyPreset(
      nearbyPresetRequest({
        stage: currentStageElement(ui),
        catalog: engine.catalog,
        currentPresetId,
        play: (presetId) => engine.handlePresetSelection(presetId),
        announce: ui.setStatusMessage,
      }),
    );
  }, [engine, ui, currentPresetId, signalActivity]);

  const handleToggleLock = useCallback(() => {
    signalActivity();
    pulseHaptic(10);
    ui.setStatusMessage(
      togglePresetLock()
        ? 'Keeping this preset. Autoplay won’t change it.'
        : 'Autoplay can move on again.',
    );
  }, [ui, signalActivity]);

  const handleBrowse = useCallback(() => {
    signalActivity();
    pulseHaptic(10);
    ui.updatePanel(panel === 'browse' ? null : 'browse');
  }, [ui, panel, signalActivity]);

  const handleToggleSave = useCallback(() => {
    if (!currentPresetId) return;
    signalActivity();
    pulseHaptic(10);
    void engine.toggleFavoritePreset(currentPresetId, !presetSaved);
  }, [engine, currentPresetId, presetSaved, signalActivity]);

  // Start hosting and copy the room link in one action; when already
  // hosting, just copy. Shared body with the command palette.
  const handleWatchParty = useCallback(() => {
    startOrCopyWatchPartyAction(ui.setStatusMessage);
  }, [ui]);

  // Panel surface for the shared action bodies; reads live route state.
  const menuSurface = {
    updatePanel: ui.updatePanel,
    routePanel: () => ui.routeState.panel ?? null,
  };

  const run = useCallback(
    (fn: () => void) => {
      signalActivity();
      pulseHaptic(10);
      setShowMenu(false);
      fn();
      // Activating an item unmounts the menu, which would drop focus to
      // <body>; hand it back to the trigger, mirroring the Escape path.
      // Actions that open a panel place their own focus in a later effect,
      // so this synchronous restore never fights them.
      focusMenuOpener();
    },
    [signalActivity, focusMenuOpener],
  );

  // The bar's two menu buttons: pressing the one showing closes it, and the
  // other switches the open menu to its view.
  const toggleMenuView = (view: MenuView) => {
    signalActivity();
    pulseHaptic(10);
    openedFromShareRef.current = view === 'share';
    if (showMenu && menuView === view) {
      setShowMenu(false);
      return;
    }
    setSingleColumnMenu(
      window.matchMedia?.(SINGLE_COLUMN_MENU_QUERY).matches ?? false,
    );
    setMenuView(view);
    setShowMenu(true);
  };

  // The setlist the Presets section is named for. Saving and loading sets was
  // a palette-only command, so nothing on screen said they existed.
  const presetSetsItems: MenuItem[] = onOpenSets
    ? [
        {
          icon: 'music' as const,
          label: 'Preset sets…',
          actionId: 'queue-manage-sets',
          action: onOpenSets,
        },
      ]
    : [];

  const presetItems: MenuItem[] = [
    {
      icon: 'grid' as const,
      label: panelToggleLabel('browse', panel === 'browse'),
      action: () => togglePanel(menuSurface, 'browse'),
      actionId: 'open-browse',
      active: panel === 'browse',
    },
    {
      icon: 'eye' as const,
      label: panelToggleLabel('finder', panel === 'finder'),
      actionId: 'find-similar',
      action: () => togglePanel(menuSurface, 'finder'),
      active: panel === 'finder',
    },
    {
      icon: 'nearby' as const,
      label: 'Play a similar-looking preset',
      actionId: 'nearby-preset',
      action: () => handleNearby(),
    },
    {
      icon: 'pin' as const,
      label: presetLocked ? 'Let autoplay move on' : 'Keep this preset',
      actionId: 'toggle-preset-lock',
      action: () => handleToggleLock(),
      active: presetLocked,
    },
    {
      icon: 'bookmark' as const,
      label: 'Queue this preset to play next',
      actionId: 'queue-add',
      action: () => queueCurrentPreset(),
    },
    ...(singleColumnMenu ? [] : presetSetsItems),
    // Listed in the one-column menu: on phones the bar drops the star to
    // give the title room to be read, and press-and-hold on the stage is a
    // gesture nobody can see.
    ...(currentPresetId
      ? [
          {
            icon: 'star' as const,
            label: presetSaved ? 'Remove from saved' : 'Save preset',
            actionId: 'save-preset',
            action: () => handleToggleSave(),
            active: presetSaved,
          } satisfies MenuItem,
        ]
      : []),
  ];

  const recordItem: MenuItem = {
    icon: 'video' as const,
    label: recordMenuLabel({ panelOpen: panel === 'capture', recording }),
    actionId: 'open-record',
    action: () => openRecordPanel(menuSurface),
    active: panel === 'capture',
  };

  const studioItems: MenuItem[] = [
    {
      icon: 'share' as const,
      label: 'Share…',
      actionId: 'open-share',
      action: () => setMenuView('share'),
      keepsMenuOpen: true,
    },
    // Stopping a take stays one tap from ≡: it is the one share verb that
    // cannot wait for a second menu while the recording runs on.
    ...(recording ? [recordItem] : []),
    {
      icon: 'sparkles' as const,
      label: panelToggleLabel('synthesize', panel === 'synthesize'),
      actionId: 'open-generate',
      action: () => togglePanel(menuSurface, 'synthesize'),
      active: panel === 'synthesize',
    },
    {
      icon: 'wand' as const,
      label: panelToggleLabel('refine', panel === 'refine'),
      actionId: 'open-refine',
      action: () => togglePanel(menuSurface, 'refine'),
      active: panel === 'refine',
    },
    {
      icon: 'pencil' as const,
      label: panelToggleLabel('editor', panel === 'editor'),
      actionId: 'open-editor',
      action: () => togglePanel(menuSurface, 'editor'),
      active: panel === 'editor',
    },
  ];

  const liveSliderItem: MenuItem = {
    icon: 'gauge' as const,
    label: 'Add live sliders…',
    actionId: 'perform-pin',
    action: () => openPerformPicker(),
  };

  const playbackItems: MenuItem[] = [
    ...(engineSnapshot?.audioSource
      ? [
          {
            icon: playbackPaused ? ('play' as const) : ('pause' as const),
            label: playbackToggleLabel(
              engineSnapshot.audioSource,
              playbackPaused,
            ),
            actionId: 'toggle-playback',
            action: () => engine.handleTogglePlayback(),
          } satisfies MenuItem,
          {
            icon: 'volume-off' as const,
            // Says where it goes. This unmounts the engine and shows the
            // start page; as "Stop audio" it sat behind a mute glyph and
            // read as pause — the thing above it is pause.
            label: 'Stop audio and go back to start',
            actionId: 'stop-audio',
            action: () => engine.handleAudioStop(),
          } satisfies MenuItem,
        ]
      : []),
  ];

  const fullscreenItem: MenuItem = {
    icon: 'expand' as const,
    label: isFullscreen ? 'Exit full screen' : 'Full screen',
    actionId: 'toggle-fullscreen',
    action: () => onToggleFullscreen(),
  };

  /** Other places the picture can go, and the camera that can feed it. */
  const screenItems: MenuItem[] = [
    ...(!smartTv && pip.supported
      ? [
          {
            icon: 'picture-in-picture' as const,
            label: pip.active
              ? 'Exit picture in picture'
              : 'Picture in picture',
            actionId: 'toggle-pip',
            action: () => pip.toggle(),
            active: pip.active,
          } satisfies MenuItem,
        ]
      : []),
    ...(!smartTv
      ? [
          {
            icon: 'external-link' as const,
            label: projectorMenuLabel(projector.open, hasMultipleScreens()),
            actionId: 'toggle-projector',
            action: () =>
              toggleProjectorAction({
                stage: () => ui.stageRef.current,
                announce: ui.setStatusMessage,
              }),
            active: projector.open,
          } satisfies MenuItem,
          {
            icon: 'arrow-right' as const,
            label: castMenuLabel(casting),
            actionId: 'external-display',
            action: () => presentToExternalDisplayAction(ui.setStatusMessage),
            active: casting,
          } satisfies MenuItem,
        ]
      : []),
    {
      icon: 'image' as const,
      label: cameraMenuLabel(cameraOn),
      actionId: 'toggle-camera',
      action: () => toggleCameraAction(ui.setStatusMessage),
      active: cameraOn,
    },
  ];

  const toolItems: MenuItem[] = [
    {
      icon: 'eye' as const,
      label: isCanvasInspectorActive()
        ? 'Stop inspecting the stage'
        : 'Inspect the stage',
      actionId: 'toggle-canvas-inspector',
      action: () => {
        const stage = ui.stageRef?.current ?? null;
        void toggleCanvasInspectorForSource(
          stage,
          engineSnapshot?.currentSource,
          engineSnapshot?.activePresetId,
          buildCanvasInspectorHooks({
            openEditor: () => ui.updatePanel('editor'),
            announce: ui.setStatusMessage,
            readBase: (control) => engine.getBaseFieldLive(control),
            setLive: (control, value) => engine.updateFieldLive(control, value),
            readStage: () => engine.getStageLayout(),
          }),
        ).then(
          (on) =>
            ui.setStatusMessage(
              on
                ? 'Inspecting the stage. Click a spot to see what drives it.'
                : 'Stopped inspecting the stage.',
            ),
          () =>
            ui.setStatusMessage(
              'Could not load the stage inspector. Reload the page and try again.',
            ),
        );
      },
      active: isCanvasInspectorActive(),
    },
    ...(onOpenPalette
      ? [
          {
            icon: 'menu' as const,
            label: 'Command palette',
            actionId: 'open-palette',
            action: onOpenPalette,
          } satisfies MenuItem,
        ]
      : []),
    {
      // Not sparkles: in this menu that icon marks Generate with AI.
      icon: 'megaphone' as const,
      label: "What's new",
      actionId: 'open-whats-new',
      action: () => {
        window.open('/whats-new/', '_blank', 'noopener,noreferrer');
      },
    },
  ];

  // Settings leads this group as the route to everything the menu does not
  // list; as one of the last items it sat below the fold of a menu that
  // scrolled at every common height.
  const workspaceItems: MenuItem[] = [
    {
      icon: 'sliders' as const,
      label: panelToggleLabel('settings', panel === 'settings'),
      actionId: 'open-settings',
      action: () => togglePanel(menuSurface, 'settings'),
      active: panel === 'settings',
    },
    // A safety setting, so a tap from the stage rather than the last switch
    // on the fourth Settings tab, and near the top of the phone's scroll
    // rather than the bottom.
    {
      icon: 'sun' as const,
      label: 'Reduce flashing',
      actionId: 'toggle-reduce-flashing',
      action: () => toggleReduceFlashingAction(ui.setStatusMessage),
      active: reduceFlashing,
    },
    ...(singleColumnMenu ? [] : toolItems),
    // The swipe-up, hold-to-save and Shift+scroll gestures are listed only
    // in this dialog. On a phone, with no ? key, it sat three levels down
    // (Settings, its fourth tab, a button), so it stays on the first page.
    ...(onOpenShortcuts
      ? [
          {
            icon: 'info' as const,
            label: 'Shortcuts and gestures',
            actionId: 'open-shortcuts',
            action: onOpenShortcuts,
          } satisfies MenuItem,
        ]
      : []),
  ];

  const toolsMenuItem: MenuItem = {
    icon: 'arrow-right' as const,
    label: `${TOOLS_MENU_LABEL}…`,
    actionId: 'open-tools-menu',
    action: () => setMenuView('tools'),
    keepsMenuOpen: true,
  };

  /** A group's rows for the open layout, headed by its section label. */
  const menuSection = (label: string, items: MenuItem[]): MenuItem[] =>
    (singleColumnMenu
      ? items
      : items.filter(
          (item) =>
            !item.actionId || !ACTIONS_ON_THE_WIDE_BAR.includes(item.actionId),
        )
    ).map((item, index) =>
      index === 0 ? { ...item, sectionLabel: label } : item,
    );

  // Every way to hand this preset to someone, one menu down. As separate rows
  // they filled the phone menu's fourth screen, where almost nobody reached
  // them, and Record sat in another group altogether.
  const shareItems: MenuItem[] = [
    {
      icon: 'link' as const,
      label: engineSnapshot?.sessionState?.dirty
        ? 'Share link (carries your edits)'
        : 'Share link',
      actionId: 'share-link',
      action: () => void ui.handleShowCurrentLink(),
    },
    {
      icon: 'external-link' as const,
      label: copyEmbedCodeLabel(embedState),
      actionId: 'copy-embed-code',
      action: () => void ui.handleCopyEmbedCode(),
      note: embedCodeNote(embedState),
      unavailable: embedState === 'local',
    },
    recordItem,
    {
      // Not the link icon: Share link above copies a link, this publishes a
      // clip and the preset's code where anyone with the address can see it.
      icon: 'upload' as const,
      label: 'Publish a video link…',
      // No data-action: there is no palette row for it to match, so the
      // click is noted here instead of by the delegated listener.
      action: () => {
        noteActionUse('publish-video-link', 'menu');
        setVideoShareOpen(true);
      },
    },
    {
      icon: 'pulse' as const,
      label: hostingRoom
        ? 'Copy watch party link'
        : 'Start watch party (copies link)',
      actionId: 'watch-party',
      action: handleWatchParty,
    },
    ...(hostingRoom
      ? [
          {
            icon: 'close' as const,
            label: 'End watch party',
            actionId: 'end-watch-party',
            action: () => endWatchParty(ui.setStatusMessage),
          } satisfies MenuItem,
        ]
      : []),
  ];

  /** "Previous" -> "Previous (P)", and just "Previous" when unbound. */
  const withHint = (label: string, actionId: string) => {
    const hint = shortcutHintFor(actionId, shortcutOverrides);
    return hint ? `${label} (${hint})` : label;
  };
  const playbackLabel = playbackToggleLabel(
    engineSnapshot?.audioSource ?? null,
    playbackPaused,
  );
  const playbackHint =
    !playbackPaused && !soundStopsOnPause(engineSnapshot?.audioSource ?? null)
      ? `${withHint(playbackLabel, 'toggle-playback')}. ${SOUND_KEEPS_PLAYING}`
      : withHint(playbackLabel, 'toggle-playback');

  const transitionGroup = () => (
    <>
      {/* Direct picks, not a cycle: mid-set there is no time to click
        through the ladder to reach the rung you want. A rung is marked
        only on an exact match; when Settings holds a value off this
        ladder the label carries it, because this menu is the only
        place the transition is shown at all. */}
      {/* biome-ignore lint/a11y/useSemanticElements: role=group is the ARIA menu pattern for menuitemradio sets; fieldset carries form semantics a menu must not have */}
      <div
        className={styles.menuGroup}
        role="group"
        aria-label={
          transitionOnLadder
            ? 'Transition'
            : `Transition, currently ${transitionLabel}`
        }
      >
        <span className={styles.menuGroupLabel} aria-hidden="true">
          Transition
          {transitionOnLadder ? null : (
            <span className={styles.menuGroupValue}>
              {' '}
              · {transitionShortLabel}
            </span>
          )}
        </span>
        {/* A tap here mid-set changes the saved default that Settings
            shows too, not only the next switch. */}
        <span className={styles.menuGroupHint} id="menu-transition-hint">
          Sets how the next preset arrives and saves it as your default.
        </span>
        <div className={styles.menuGroupOptions}>
          {TRANSITION_STEPS.map((step) => {
            const checked = isTransitionStep(
              step,
              transitionMode,
              blendDuration,
            );
            return (
              <button
                key={describeTransitionStep(step)}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                aria-label={`Transition: ${describeTransitionStep(step)}`}
                aria-describedby="menu-transition-hint"
                className={styles.menuOption}
                data-action={transitionActionId(step)}
                data-active={String(checked)}
                onClick={() =>
                  run(() =>
                    runPaletteCommand(transitionActionId(step), 'dock', () =>
                      setTransition(
                        engine,
                        ui.setStatusMessage,
                        step.mode,
                        step.seconds,
                      ),
                    ),
                  )
                }
              >
                {step.mode === 'cut'
                  ? 'Cut'
                  : `${formatSeconds(step.seconds)}s`}
              </button>
            );
          })}
        </div>
      </div>
    </>
  );

  const { canCaptureDisplayAudio } = displayAudioCapture();
  const audioSourceOptions = canCaptureDisplayAudio
    ? AUDIO_SOURCE_OPTIONS
    : AUDIO_SOURCE_OPTIONS.filter((option) => option.source !== 'tab');

  const audioSourceGroup = () => (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: role=group is the ARIA menu pattern for menuitemradio sets; fieldset carries form semantics a menu must not have */}
      <div className={styles.menuGroup} role="group" aria-label="Audio source">
        <span className={styles.menuGroupLabel} aria-hidden="true">
          Audio source
        </span>
        <span className={styles.menuGroupHint} aria-hidden="true">
          {canCaptureDisplayAudio
            ? 'Replaces the current sound. Mic and Tab audio ask the browser for permission.'
            : 'Replaces the current sound. Mic asks the browser for permission.'}
        </span>
        <div className={styles.menuGroupOptions}>
          {audioSourceOptions.map((option) => (
            <button
              key={option.source}
              type="button"
              role="menuitemradio"
              aria-checked={engineSnapshot?.audioSource === option.source}
              aria-label={option.name}
              className={styles.menuOption}
              data-action={`audio-${option.source}`}
              data-active={String(
                engineSnapshot?.audioSource === option.source,
              )}
              onClick={() =>
                run(() =>
                  runPaletteCommand(`audio-${option.source}`, 'dock', () =>
                    startAudioSource(engine, option.source),
                  ),
                )
              }
            >
              {option.shortLabel}
            </button>
          ))}
        </div>
      </div>
    </>
  );

  const backToAllActions = () => (
    <>
      <div className={styles.menuSep} />
      <button
        type="button"
        role="menuitem"
        className={styles.menuItem}
        data-active="false"
        onClick={() => {
          openedFromShareRef.current = false;
          setMenuView('all');
        }}
      >
        <UiIcon
          name="arrow-left"
          className="stims-icon-slot stims-icon-slot--sm"
        />
        <span>All actions</span>
      </button>
    </>
  );

  const renderMenuItem = (item: MenuItem) => {
    const noteId = item.note ? `menu-note-${item.actionId}` : null;
    const button = (
      <button
        type="button"
        data-action={item.actionId}
        {...(item.active === undefined
          ? { role: 'menuitem' as const }
          : {
              role: 'menuitemcheckbox' as const,
              'aria-checked': item.active,
            })}
        className={styles.menuItem}
        data-active={String(item.active ?? false)}
        // Naming the item explicitly keeps the visible key out of the
        // accessible name ("Browse presets", not "Browse presets B"), and
        // aria-keyshortcuts is what announces the key instead.
        aria-label={item.label}
        aria-describedby={noteId ?? undefined}
        aria-disabled={item.unavailable ? true : undefined}
        aria-keyshortcuts={
          item.actionId
            ? ariaKeyShortcutsFor(item.actionId, shortcutOverrides)
            : undefined
        }
        onClick={() => {
          if (item.keepsMenuOpen) item.action();
          else run(item.action);
        }}
      >
        <UiIcon
          name={item.icon}
          className="stims-icon-slot stims-icon-slot--sm"
        />
        <span>{item.label}</span>
        {item.actionId ? (
          <MenuHint actionId={item.actionId} overrides={shortcutOverrides} />
        ) : null}
      </button>
    );
    return (
      <div key={item.label}>
        {item.sectionLabel ? (
          <div className={styles.menuLabel} aria-hidden="true">
            {item.sectionLabel}
          </div>
        ) : null}
        {button}
        {noteId ? (
          <span className={styles.menuNote} id={noteId}>
            {item.note}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <div
        className={styles.bar}
        data-visible={String(visible)}
        data-telemetry-surface="dock"
      >
        {/* Hover and focus are tracked on the pill, the element the pointer
            can actually hit — the bar around it is pointer-events: none. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: these handlers only note that a pointer or focus is inside the container of buttons, to keep it from auto-hiding; the buttons themselves are the interactions */}
        <div
          className={`${styles.pill} stims-stock`}
          data-on-stage="true"
          data-transition={
            transition.phase !== 'idle' ? transition.phase : undefined
          }
          data-paused={playbackPaused ? 'true' : undefined}
          onPointerEnter={() => {
            setPointerOnBar(true);
            signalActivity();
          }}
          onPointerLeave={() => setPointerOnBar(false)}
          onFocus={() => setFocusOnBar(true)}
          onBlur={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            ) {
              setFocusOnBar(false);
            }
          }}
        >
          {/* The strip's transmission graph along its top edge: the three
              bands live, lit where this preset's equations read them. */}
          <SwatchGraph
            reads={stageBandReads}
            labels={false}
            orient="edge"
            className={styles.edgeGraph}
          />
          {transition.phase === 'blending' ? (
            <span
              key={transition.blendNonce}
              className={styles.blendSweep}
              aria-hidden="true"
              style={
                {
                  '--blend-ms': `${transition.blendDurationMs}ms`,
                } as React.CSSProperties
              }
            />
          ) : null}
          <AudioStatusControl onActivity={signalActivity} />
          <IconButton
            className={styles.navBtn}
            data-primary="true"
            data-action="previous-preset"
            label="Back to the last preset"
            actionId="previous-preset"
            onClick={handlePrevious}
          >
            <UiIcon
              name="arrow-left"
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </IconButton>
          {/* The wandering trio reads left to right as Back, Nearby,
              Surprise me — one step back, a small step sideways, a big step
              anywhere. Nearby is not primary: it is the considered move, and
              giving all three the same weight would leave the bar with no
              answer to "what do I press?" again. */}
          <IconButton
            className={styles.navBtn}
            data-action="nearby-preset"
            label="Play a similar-looking preset"
            actionId="nearby-preset"
            onClick={handleNearby}
          >
            <UiIcon
              name="nearby"
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </IconButton>
          <IconButton
            className={styles.navBtn}
            data-primary="true"
            data-action="next-preset"
            label="Play a random preset"
            actionId="next-preset"
            onClick={handleShuffle}
          >
            <UiIcon
              name="shuffle"
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </IconButton>

          {/* In the bar, not floating above it. As a separate pill over the
              bar's right end it read as a notification rather than a control,
              and it took the slot where the transition length used to sit —
              a setting first-time visitors could not decode as "2.5s", which
              lives in the menu's Transition row now. The label stays: an
              icon alone would not say that the visual is code you can edit,
              which is the claim the landing page makes. Phones keep the
              pencil and drop the word, which the folded dock's Edit chip
              carries there: with the word, the preset title had 46px. */}
          {panel !== 'editor' ? (
            <button
              type="button"
              className={styles.editEntry}
              data-action="open-editor"
              aria-label="Edit this preset"
              title={withHint('Edit this preset', 'open-editor')}
              aria-keyshortcuts={ariaKeyShortcutsFor(
                'open-editor',
                shortcutOverrides,
              )}
              onClick={() => {
                signalActivity();
                ui.updatePanel('editor');
              }}
            >
              <UiIcon
                name="pencil"
                className="stims-icon-slot stims-icon-slot--sm"
              />
              <span className={styles.editLabel}>Edit</span>
            </button>
          ) : null}

          <CuttlefishMascot active={visible} />

          <button
            type="button"
            className={styles.titleBtn}
            data-action="open-browse"
            data-active={String(panel === 'browse')}
            // The visible text is the preset title, so the name has to
            // start with it: a name that replaces the visible label outright
            // leaves voice-control users unable to activate the button by the
            // words they can see (WCAG 2.5.3 Label in Name).
            aria-label={
              shaderApproximation
                ? `${presetTitle}. ${getPanelTitle('browse')}. ${shaderApproximation.detail}`
                : `${presetTitle}. ${getPanelTitle('browse')}`
            }
            title={
              shaderApproximation
                ? `${withHint(getPanelTitle('browse'), 'open-browse')}\n\n${shaderApproximation.detail}`
                : withHint(getPanelTitle('browse'), 'open-browse')
            }
            aria-keyshortcuts={ariaKeyShortcutsFor(
              'open-browse',
              shortcutOverrides,
            )}
            onClick={handleBrowse}
          >
            <SwatchNumber
              value={activeCatalogNumber}
              edited={engineSnapshot?.sessionState?.dirty ?? false}
              className={styles.number}
            />
            <span className={styles.titleText}>{presetTitle}</span>
            {playbackPaused ? (
              <span className={styles.statusText} data-static="true">
                Paused
              </span>
            ) : transition.phase === 'loading' ? (
              <span className={styles.statusText}>Loading…</span>
            ) : presetAuthor ? (
              <span className={styles.authorText}>{presetAuthor}</span>
            ) : null}
            {/* Last in the pill, after the byline: this annotates the whole
                title, and wedging it between the name and its author reads as
                part of the credit. */}
            {shaderApproximation ? (
              <span
                className={styles.fidelityMark}
                data-shader-execution={engineSnapshot?.shaderExecution ?? ''}
              >
                {shaderApproximation.label}
              </span>
            ) : null}
          </button>

          {currentPresetId ? (
            <ToggleButton
              className={styles.navBtn}
              data-action="save-preset"
              pressed={presetSaved}
              aria-label={presetSaved ? 'Remove from saved' : 'Save preset'}
              hint={withHint(
                presetSaved ? 'Remove from saved' : 'Save preset',
                'save-preset',
              )}
              aria-keyshortcuts={ariaKeyShortcutsFor(
                'save-preset',
                shortcutOverrides,
              )}
              onClick={handleToggleSave}
            >
              <UiIcon
                name="star"
                className="stims-icon-slot stims-icon-slot--sm"
              />
            </ToggleButton>
          ) : null}

          {/* The transport control every visualizer is expected to have.
              This slot used to hold "Stop audio" behind a mute glyph, and
              stopping audio unmounts the engine and returns to the start
              page — so the button that looked like mute was the exit. Pause
              holds the frame and keeps the session; stopping lives in the
              menu under a label that says where it goes. */}
          {engineSnapshot?.audioSource ? (
            <IconButton
              className={styles.navBtn}
              data-action="toggle-playback"
              data-paused={String(playbackPaused)}
              label={playbackLabel}
              hint={playbackHint}
              actionId="toggle-playback"
              onClick={() => {
                signalActivity();
                pulseHaptic(10);
                engine.handleTogglePlayback();
              }}
            >
              <UiIcon
                name={playbackPaused ? 'play' : 'pause'}
                className="stims-icon-slot stims-icon-slot--sm"
              />
            </IconButton>
          ) : null}

          {/* Below 640px this is the first row of ≡ Create and share instead:
              the bar has no width left for it there. */}
          <IconButton
            ref={shareBtnRef}
            className={styles.navBtn}
            data-action="open-share"
            aria-expanded={showMenu && menuView === 'share'}
            aria-haspopup="menu"
            label="Share"
            onClick={() => toggleMenuView('share')}
          >
            <UiIcon
              name="share"
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </IconButton>

          <ToggleButton
            className={styles.navBtn}
            data-action="toggle-fullscreen"
            pressed={isFullscreen}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
            hint={withHint(
              isFullscreen ? 'Exit full screen' : 'Full screen',
              'toggle-fullscreen',
            )}
            aria-keyshortcuts={ariaKeyShortcutsFor(
              'toggle-fullscreen',
              shortcutOverrides,
            )}
            onClick={() => {
              signalActivity();
              pulseHaptic(10);
              onToggleFullscreen();
            }}
          >
            <UiIcon
              name={isFullscreen ? 'shrink' : 'expand'}
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </ToggleButton>

          <IconButton
            ref={menuBtnRef}
            className={styles.menuBtn}
            aria-expanded={showMenu && menuView !== 'share'}
            aria-haspopup="menu"
            label="More actions"
            hintAlign="end"
            onClick={() => toggleMenuView('all')}
          >
            <UiIcon
              name="menu"
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </IconButton>
        </div>
      </div>

      {showMenu ? (
        // Presentational only: the document pointerdown listener above already
        // closes the menu on any press outside it, and this sits underneath.
        <div className={styles.menuScrim} aria-hidden="true" />
      ) : null}

      {showMenu ? (
        <div
          ref={menuRef}
          className={styles.menu}
          role="menu"
          data-telemetry-surface="menu"
          data-view={menuView}
          aria-label={
            menuView === 'share'
              ? 'Share'
              : menuView === 'tools'
                ? TOOLS_MENU_LABEL
                : 'More actions'
          }
        >
          {menuView === 'share' ? (
            <div className={styles.menuColumn}>
              {shareItems.map(renderMenuItem)}
              {backToAllActions()}
            </div>
          ) : menuView === 'tools' ? (
            <div className={styles.menuColumn}>
              {menuSection('Screens', screenItems).map(renderMenuItem)}
              <div className={styles.menuSep} />
              <div className={styles.menuLabel} aria-hidden="true">
                Live set
              </div>
              {transitionGroup()}
              {renderMenuItem(liveSliderItem)}
              {presetSetsItems.map(renderMenuItem)}
              <div className={styles.menuSep} />
              {menuSection('Tools', toolItems).map(renderMenuItem)}
              {backToAllActions()}
            </div>
          ) : singleColumnMenu ? (
            // The columns below, stacked, were three screens of rows on a
            // phone. One column keeps the everyday rows and sends the rest
            // to a second page, as Share does. It gets its own order rather
            // than a CSS reorder, so Tab and the arrow keys still walk the
            // rows in the order they are drawn.
            <div className={styles.menuColumn}>
              {menuSection('Presets', presetItems).map(renderMenuItem)}
              <div className={styles.menuSep} />
              {menuSection('Create and share', studioItems).map(renderMenuItem)}
              <div className={styles.menuSep} />
              {menuSection('Workspace and system', workspaceItems).map(
                renderMenuItem,
              )}
              <div className={styles.menuSep} />
              <div className={styles.menuLabel} aria-hidden="true">
                Playback
              </div>
              {audioSourceGroup()}
              {playbackItems.map(renderMenuItem)}
              {renderMenuItem(fullscreenItem)}
              <div className={styles.menuSep} />
              {/* Whatever is running stays one tap from ≡ to stop. */}
              {[...screenItems, ...toolItems]
                .filter((item) => item.active)
                .map(renderMenuItem)}
              {renderMenuItem(toolsMenuItem)}
            </div>
          ) : (
            <>
              {/* Two columns from 640px up. As a single column the menu was
                  1186px tall in a 694px viewport. What to play and how it
                  plays come first; the studio tools lead the second column,
                  as they carry the landing's promise (edit the code). */}
              <div className={styles.menuColumn}>
                {menuSection('Presets and setlist', presetItems).map(
                  renderMenuItem,
                )}
                <div className={styles.menuSep} />
                <div className={styles.menuLabel} aria-hidden="true">
                  Live VJ and audio
                </div>
                {transitionGroup()}
                {audioSourceGroup()}
                {renderMenuItem(liveSliderItem)}
                {menuSection('', playbackItems).map(renderMenuItem)}
              </div>
              <div className={styles.menuColumn}>
                {menuSection('Create', studioItems).map(renderMenuItem)}
                <div className={styles.menuSep} />
                {menuSection('Workspace and system', workspaceItems).map(
                  renderMenuItem,
                )}
                <div className={styles.menuSep} />
                {menuSection('Display and streaming', [
                  fullscreenItem,
                  ...screenItems,
                ]).map(renderMenuItem)}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* The folded dock. Always mounted, never conditional — the handle and
          the transport are two states of one control, and rendering the
          handle only while `visible` is false let both occupy the same patch
          of screen at once: the bar takes 300ms to fade out, the handle
          appeared instantly, and for that window the preset title sat
          underneath the word "Controls". Driving both from the same flag
          lets the CSS hand off cleanly — the incoming one waits for the
          outgoing one to clear. */}
      <div
        className={styles.foldedDock}
        data-visible={String(!visible)}
        data-telemetry-surface="dock"
      >
        {/* The bar is `visibility: hidden` while folded, so its Edit button
            leaves the accessibility tree exactly when a visitor reading the
            stage would most need to find it (docs/PRODUCT_MOMENTS.md,
            "Open one up"). A second Edit, shown only in the folded state,
            keeps the promise's action in the tree and on the screen. Phones
            keep it too: the editor sheet there leaves the middle of the
            stage in view above it, so the edit can be watched as it runs. */}
        <button
          ref={foldedEditRef}
          type="button"
          className={styles.foldedEdit}
          data-action="open-editor"
          data-visible={String(!visible)}
          aria-label="Edit this preset"
          title={withHint('Edit this preset', 'open-editor')}
          aria-keyshortcuts={ariaKeyShortcutsFor(
            'open-editor',
            shortcutOverrides,
          )}
          inert={visible || undefined}
          onClick={() => {
            signalActivity();
            ui.updatePanel('editor');
          }}
        >
          <UiIcon
            name="pencil"
            className="stims-icon-slot stims-icon-slot--sm"
          />
          Edit
        </button>
        {/* Changing the preset is the commonest thing done on a phone, and
            the bar is folded most of the time there, so it would cost a tap
            to unfold first. Hidden with a pointer, which unfolds by moving. */}
        <IconButton
          ref={foldedNextRef}
          className={styles.foldedNext}
          data-action="next-preset"
          data-visible={String(!visible)}
          label="Play a random preset"
          actionId="next-preset"
          inert={visible || undefined}
          onClick={() => {
            keepFoldedUntilRef.current =
              performance.now() + KEEP_FOLDED_AFTER_NEXT_MS;
            pulseHaptic(10);
            runPaletteCommand(
              'next-preset',
              'dock',
              () => void engine.handleShufflePreset(),
            );
          }}
        >
          <UiIcon
            name="shuffle"
            className="stims-icon-slot stims-icon-slot--sm"
          />
        </IconButton>
        <IconButton
          className={styles.handle}
          data-visible={String(!visible)}
          label="Show controls"
          // Hidden by `visibility` in CSS, which already removes it from the
          // tab order; `inert` additionally keeps a mid-transition frame from
          // catching a click aimed at the transport underneath it.
          inert={visible || undefined}
          onClick={() => signalActivity()}
        >
          <span className={styles.handleIcon} aria-hidden="true">
            <UiIcon
              name="chevron-up"
              className="stims-icon-slot stims-icon-slot--sm"
            />
          </span>
          {/* A bare chevron on an unlabeled pill was the only visible UI on
              an idle stage; first-time visitors had to guess what it did. */}
          <span>Controls</span>
        </IconButton>
      </div>
      {videoShareOpen ? (
        <PanelLoadBoundary
          frame={(message) => (
            <ShellDialog
              onClose={() => setVideoShareOpen(false)}
              labelledBy="video-share-failed"
              closeLabel="Close video link"
              heading={<h2 id="video-share-failed">Publish a video link</h2>}
            >
              {message}
            </ShellDialog>
          )}
        >
          <Suspense fallback={null}>
            <VideoShareDialog onClose={() => setVideoShareOpen(false)} />
          </Suspense>
        </PanelLoadBoundary>
      ) : null}
    </>
  );
}
