/**
 * The live preset editor: the code, its toolbar, the Problems strip and the
 * dock, and what happens to them when the session changes.
 *
 * Each part of it is its own module: a dock tab is an editor-pane-*.ts, a kind
 * of Tune control an editor-tune-*.ts, and A/B compare, the "⋯" menu, the jump
 * popover and the audio tags have one each.
 */

import {
  isolateHistory,
  redo,
  toggleComment,
  undo,
} from '@codemirror/commands';
import { nextDiagnostic, previousDiagnostic } from '@codemirror/lint';
import { gotoLine, openSearchPanel } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import type {
  AudioCut,
  AudioCutOutcome,
} from 'milkdrop-toolchain/src/audio-cuts.ts';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  analyzePresetDataflow,
  dataflowSignature,
  drawnPartAudio,
  type PresetDataflow,
} from 'milkdrop-toolchain/src/preset-dataflow.ts';
import { renderIconSvg } from '../../ui/icon-library.ts';
import { findControlLine } from '../control-line.ts';
import {
  COLOR_GROUPS,
  type ColorGroupConfig,
  SCALAR_CONTROLS,
  type ScalarControlConfig,
} from '../preset-controls.ts';
import { clearRenderIsolation } from '../render-isolation.ts';
import type { MilkdropDiagnostic, MilkdropEditorSessionState } from '../types';
import { createEditorView } from './editor-codemirror.ts';
import { computeAstDiagnostics, mergeDiagnostics } from './editor-parser';

export { computeAstDiagnostics, mergeDiagnostics };

import {
  browserVersionStorage,
  createVersionStore,
  type VersionStorage,
} from '../named-versions.ts';
import {
  compatibilityCategoryLabel,
  getPrimaryDegradationReason,
} from './degradation-reason.ts';
import { AbCompare } from './editor-ab-compare.ts';
import { createActionsMenu } from './editor-actions-menu.ts';
import { AudioTags } from './editor-audio-tags.ts';
import { createDockTabs, type DockGroup } from './editor-dock-tabs.ts';
import { createEditorButton } from './editor-elements.ts';
import { AssistPane } from './editor-pane-assist.ts';
import { CompatPane } from './editor-pane-compat.ts';
import { HistoryPane } from './editor-pane-history.ts';
import { InsertPane } from './editor-pane-insert.ts';
import { InspectPane } from './editor-pane-inspect.ts';
import { LinksPane } from './editor-pane-links.ts';
import { OutlinePane } from './editor-pane-outline.ts';
import { ReferencePane } from './editor-pane-reference.ts';
import { ShaderPane } from './editor-pane-shader.ts';
import { TexturesPane } from './editor-pane-textures.ts';
import { TunePane } from './editor-pane-tune.ts';
import { takeEditorUndoStep } from './editor-undo-steps.ts';
import { VariableJumpPopover } from './editor-variable-jump-popover.ts';
import { setWatchedVariables } from './watcher-hud.ts';

/**
 * Kept as the module's public names because tests, the MIDI layer and the MCP
 * tools address the Tune pane through them; the declarations themselves now
 * live in preset-controls.ts alongside the scale maths.
 */
export type SliderConfig = ScalarControlConfig;
export const DEFAULT_EDITOR_SLIDERS: ScalarControlConfig[] = SCALAR_CONTROLS;
export const DEFAULT_EDITOR_COLOR_GROUPS: ColorGroupConfig[] = COLOR_GROUPS;
export type { ColorGroupConfig };

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;');
}

export type EditorPanelCallbacks = {
  onEditorSourceChange: (source: string) => void;
  /**
   * A code edit the visitor typed, pasted, cut or dropped into the buffer has
   * been committed down the apply path (the same debounce that hands the draft
   * to the engine). Panel-driven writes — Tune controls, session reloads, AI
   * proposals — dispatch without a user annotation and never fire this.
   */
  onUserCodeEditApplied?: () => void;
  /**
   * A Tune-pane control committed a value into the draft: a fader, swatch,
   * switch, mode, range, parameter knob, or modulation. Fired when the value
   * actually changed the buffer, whatever the commit cadence.
   */
  onTuneControlCommit?: () => void;
  /** Live feedback for a numeric field during a drag: applied to the running
   * VM without a recompile. The value is committed to the source separately
   * (on release), so the runtime staying absent only degrades to the old
   * compile-only behavior. */
  onLiveFieldChange?: (key: string, value: number) => void;
  /**
   * The Links pane switched audio links off (or back on): apply this whole
   * set to the running preset, without a recompile, and say what was cut and
   * what was refused. Null or absent when nothing is running.
   */
  onAudioCutsChange?: (
    cuts: AudioCut[],
  ) => Pick<AudioCutOutcome, 'applied' | 'refused'> | null;
  /** Hold or release the stage; returns the state actually applied (holding
   * needs live audio). */
  onSetStageFrozen?: (frozen: boolean) => boolean;
  /** Render exactly one frame while the stage is held. */
  onStepFrame?: () => boolean;
  /**
   * The preset's source as it was before any edit: the bundled file, or the
   * saved version of a preset the visitor made. Revert and A/B compare read
   * it. Resolves null when there is nothing to compare against.
   */
  getOriginalSource?: () => Promise<string | null>;
  /**
   * The backend the stage is currently rendering with, or null when the
   * caller cannot tell. Panes that report per-backend behavior (volume
   * texture samples differ: WebGL slices a bundled 2D atlas, WebGPU reads
   * native 3D volumes) say which view they are showing instead of guessing.
   */
  getActiveBackend?: () => 'webgl' | 'webgpu' | null;
  onDuplicatePreset: () => void;
  onExport: () => void;
  onDeletePreset: () => void;
  onRequestImport: () => void;
  /**
   * Copy a link that carries the editor's live source in a `#code=` hash.
   *
   * The shell has written that hash into the address bar on every keystroke
   * since remix links shipped, so the link already existed — it just had no
   * name, no button, and nothing anywhere saying an unsaved draft travels in
   * a URL. Sharing work in progress was a feature you could only use if you
   * had read the router.
   */
  onCopyShareLink: () => void;
};

export class EditorPanel {
  readonly element: HTMLElement;

  private readonly referencePane: ReferencePane;
  private readonly insertPane: InsertPane;
  private readonly compatPane: CompatPane;
  private readonly texturesPane: TexturesPane;
  private readonly outlinePane: OutlinePane;
  private readonly linksPane: LinksPane;
  private readonly inspectPane: InspectPane;
  private readonly shaderPane: ShaderPane;
  private readonly tunePane: TunePane;
  private readonly assistPane: AssistPane;
  private readonly historyPane: HistoryPane;
  private readonly compare: AbCompare;
  private readonly audioTags: AudioTags;
  private readonly variableJump: VariableJumpPopover;
  private readonly callbacks: EditorPanelCallbacks;
  private readonly note: HTMLElement;
  private readonly actionNotice: HTMLElement;
  private actionNoticeTimer: number | undefined;
  private readonly stateEl: HTMLElement;
  private readonly stateLabel: HTMLElement;
  /** What the state line says to a screen reader; see renderSessionState. */
  private readonly stateAnnouncement: HTMLElement;
  private readonly safetyFlag: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly problems: HTMLElement;
  private readonly problemsToggle: HTMLButtonElement;
  private readonly problemsCount: HTMLElement;
  private readonly problemsBody: HTMLElement;
  private readonly diagnosticsList: HTMLElement;
  private readonly deleteButton: HTMLButtonElement;
  /** Renamed per compile: what the link carries depends on `state.dirty`. */
  private readonly shareLinkButton: HTMLButtonElement;
  private readonly editor: EditorView;
  private readonly clearEditorDebounce: () => void;
  private readonly resetEditorHistory: () => void;
  private readonly unsubscribeTheme: () => void;
  private readonly flushEditorDocChange: () => boolean;
  private readonly setEditorDiagnostics: (
    diagnostics: MilkdropDiagnostic[],
  ) => void;
  private readonly disposeActionsMenu: () => void;
  private readonly disposeDiagnosticsListener: () => void;
  private readonly disposeDockTabs: () => void;
  private suppressEditorChange = false;
  private readonly applyButton: HTMLButtonElement;
  private hasBufferedEdits = false;

  private setBufferedEdits(pending: boolean) {
    this.hasBufferedEdits = pending;
    this.applyButton.hidden = !pending;
  }
  private bufferedEditDebounceId: number | null = null;
  /** Identity of the preset the buffer currently belongs to, so a preset
   * switch can be told apart from the session echoing back the user's own
   * in-progress edits. */
  private lastPresetId: string | null = null;
  private lastSessionState: MilkdropEditorSessionState | null = null;
  /** Which audio reaches each field, read from the equations on stage. Kept
   * with its signature: every fader move recompiles, and only an equation
   * change can change the answer. */
  private controlDataflow: {
    signature: string;
    dataflow: PresetDataflow;
  } | null = null;
  /** The note's last content, so an unchanged note is not rewritten: it is
   * a live region, and a rewrite can be read out again. */
  private noteKey = '';

  constructor(
    callbacks: EditorPanelCallbacks,
    options: { versionStorage?: VersionStorage | null } = {},
  ) {
    this.callbacks = callbacks;
    const versions = createVersionStore(
      'versionStorage' in options
        ? (options.versionStorage ?? null)
        : browserVersionStorage(),
    );
    this.element = document.createElement('section');
    this.element.className = 'stims-editor';
    this.element.setAttribute('aria-label', 'Preset code editor');

    // ── Status line ───────────────────────────────────────────────
    // The dot carries the buffer state; the flag only appears when the
    // stage is showing something other than what the draft says. It shares
    // the Problems strip's row under the code: a row of its own above the
    // toolbar took a line and a half from the code to say "Synced".

    this.stateEl = document.createElement('span');
    this.stateEl.className = 'stims-editor__state';
    this.stateEl.dataset.state = 'synced';
    // A live region, so a compile error is heard as well as seen: "Holding
    // last good frame" was never announced. It speaks from its own text, not
    // the visible label, which flips to "Queued" at every pause in typing.
    this.stateEl.setAttribute('role', 'status');
    this.stateEl.setAttribute('aria-atomic', 'true');
    const stateDot = document.createElement('span');
    stateDot.className = 'stims-editor__dot';
    stateDot.setAttribute('aria-hidden', 'true');
    this.stateLabel = document.createElement('span');
    this.stateLabel.textContent = 'Synced';
    this.stateLabel.setAttribute('aria-hidden', 'true');
    this.stateAnnouncement = document.createElement('span');
    this.stateAnnouncement.className = 'stims-editor__sr-only';
    this.stateAnnouncement.textContent = 'Synced';
    this.stateEl.append(stateDot, this.stateLabel, this.stateAnnouncement);

    const flags = document.createElement('div');
    flags.className = 'stims-editor__flags';
    this.safetyFlag = document.createElement('span');
    this.safetyFlag.className = 'stims-editor__flag stims-editor__flag--safety';
    this.safetyFlag.hidden = true;
    // The apply shortcut is also part of the Update button's accessible
    // name, so the visual chip can stay decorative.
    const shortcutHint = document.createElement('span');
    shortcutHint.className = 'stims-editor__shortcut';
    shortcutHint.textContent = '⌘/Ctrl+⏎';
    shortcutHint.title = 'Apply the draft immediately';
    shortcutHint.setAttribute('aria-hidden', 'true');
    const scrubHint = document.createElement('span');
    scrubHint.className = 'stims-editor__shortcut';
    scrubHint.textContent = '⌥ drag number to scrub';
    flags.append(this.safetyFlag, scrubHint, shortcutHint);

    // ── Toolbar ───────────────────────────────────────────────────
    // One primary action, one destructive-free secondary, undo/redo as a
    // single segmented control, the share link, and everything else behind an
    // overflow menu. The old row gave nine buttons identical weight. It wraps
    // rather than overflows: at 1280x720 it ran 58px past the panel and the
    // menu, with Remix, Download and Import in it, sat off screen.
    const toolbar = document.createElement('div');
    toolbar.className = 'stims-editor__toolbar';

    // Edits reach the stage on their own after a short pause; this only
    // skips the wait. "Update now" read as a save.
    const applyButton = createEditorButton('Apply to stage now', {
      variant: 'primary',
      title:
        'Edits reach the stage on their own after a short pause; this applies them at once (Cmd/Ctrl+Enter). It does not save.',
      ariaLabel: 'Apply to stage now (Cmd/Ctrl+Enter)',
      onClick: () => this.applyCurrentSource(),
    });
    this.applyButton = applyButton;
    this.setBufferedEdits(false);
    applyButton.dataset.action = 'apply';

    // Back to the preset as shipped (or as saved, for one you made). This
    // used to reset to the *active* source, which with edits applied as you
    // type was the edit itself — so it did nothing, and an edited preset had
    // no way back. Undoable like any other edit. "Revert" on the button, as
    // the notes above the code call it; the full name keeps the destination,
    // and the shorter label keeps the toolbar to one row in the desktop rail.
    const revertButton = createEditorButton('Revert', {
      title:
        'Put back the preset as shipped, or as you last saved it if it is yours. Cmd/Ctrl+Z undoes it.',
      ariaLabel: 'Revert to original',
      onClick: () => void this.revertToOriginal(),
    });
    revertButton.dataset.action = 'editor-revert-original';

    // CodeMirror's history() extension already answers to Cmd/Ctrl+Z, but
    // that was invisible outside the editor — no button, no way to tell
    // undo is even possible without trying it.
    const undoRedo = document.createElement('div');
    undoRedo.className = 'stims-editor__pair';
    undoRedo.append(
      createEditorButton('↶', {
        variant: 'icon',
        title: 'Undo (Cmd/Ctrl+Z)',
        ariaLabel: 'Undo last edit',
        onClick: () => {
          undo(this.editor);
          this.editor.focus();
        },
      }),
      createEditorButton('↷', {
        variant: 'icon',
        title: 'Redo (Cmd/Ctrl+Shift+Z)',
        ariaLabel: 'Redo last undone edit',
        onClick: () => {
          redo(this.editor);
          this.editor.focus();
        },
      }),
    );

    const menu = createActionsMenu({
      onJumpToVariable: () => this.variableJump.open(),
      onFind: () => openSearchPanel(this.editor),
      onGoToLine: () => gotoLine(this.editor),
      onNextProblem: () => nextDiagnostic(this.editor),
      onPreviousProblem: () => previousDiagnostic(this.editor),
      onFormat: () => this.formatPreset(),
      onToggleComment: () => {
        toggleComment(this.editor);
        this.editor.focus();
      },
      onRemix: () => this.callbacks.onDuplicatePreset(),
      onKeepAsA: () => this.compare.keepAsA(),
      onKeepAsB: () => this.compare.keepAsB(),
      onStopComparing: () => this.compare.stopComparing(),
      onImport: () => this.callbacks.onRequestImport(),
      onExport: () => this.exportPreset(),
      onDelete: () => this.callbacks.onDeletePreset(),
    });
    this.deleteButton = menu.deleteButton;
    this.disposeActionsMenu = menu.dispose;

    // "Copy link" everywhere it is named: here, in the first-edit guide and
    // in the hint the first edit raises. It was a menu item, "Copy link to
    // this edit", that the guide sent people to "the editor toolbar" for.
    this.shareLinkButton = createEditorButton('Copy link', {
      title:
        'Copies a link to this preset. Edit anything and the link carries your draft too.',
      ariaLabel: 'Copy link to this preset',
      onClick: () => this.callbacks.onCopyShareLink(),
    });
    this.shareLinkButton.dataset.action = 'editor-copy-share-link';

    this.note = document.createElement('div');
    this.note.className = 'stims-editor__note';
    this.note.setAttribute('role', 'status');
    this.note.textContent = '';
    this.note.hidden = true;

    // What a toolbar or menu action did, when that is not visible in the
    // code: an A/B slot taken, an export that is not the editor's text.
    this.actionNotice = document.createElement('p');
    this.actionNotice.className =
      'stims-editor__hint stims-editor__action-notice';
    this.actionNotice.setAttribute('aria-live', 'polite');
    this.actionNotice.hidden = true;

    // ── Stage: the code, and anything layered over it ─────────────
    this.stage = document.createElement('div');
    this.stage.className = 'stims-editor__stage';
    const editorHost = document.createElement('div');
    editorHost.className = 'stims-editor__code';

    const editorViewState = createEditorView({
      parent: editorHost,
      onDocChange: (source) => this.callbacks.onEditorSourceChange(source),
      onUserCodeEditApplied: () => this.callbacks.onUserCodeEditApplied?.(),
      onBufferedEdit: () => {
        // The flag must flip synchronously (commit logic reads it), but the
        // diagnostics + control re-render below cost a full preset parse and
        // dozens of whole-document scans — far too much to run undebounced on
        // every keystroke. 80ms trailing keeps feedback near-instant at
        // typing pauses without paying per character.
        this.setBufferedEdits(true);
        if (this.bufferedEditDebounceId !== null) {
          window.clearTimeout(this.bufferedEditDebounceId);
        }
        this.bufferedEditDebounceId = window.setTimeout(() => {
          this.bufferedEditDebounceId = null;
          const currentDoc = this.editor.state.doc.toString();
          const astDiag = computeAstDiagnostics(currentDoc);
          const combined = mergeDiagnostics(
            this.lastSessionState?.diagnostics ?? [],
            astDiag,
          );
          this.setEditorDiagnostics(combined);
          if (this.lastSessionState) {
            this.renderSessionState({
              ...this.lastSessionState,
              source: currentDoc,
              diagnostics: combined,
            });
          }
        }, 80);
      },
      isChangeSuppressed: () => this.suppressEditorChange,
      onQuickFixDiagnostic: (diagnostic) =>
        this.assistPane.applyQuickFixForDiagnostic(diagnostic),
      // Escape out of the code lands on the control after it, as Tab would
      // anywhere else. It used to land on Apply, above the code, so the next
      // Tab went straight back in and indented the preset.
      onEscapeBlur: () => this.problemsToggle.focus(),
      onJumpToVariable: () => this.variableJump.open(),
      onFormatPreset: () => this.formatPreset(),
      onToggleAbSnapshot: () => void this.toggleAbSnapshot(),
    });
    this.editor = editorViewState.view;
    this.resetEditorHistory = editorViewState.resetHistory;
    this.clearEditorDebounce = editorViewState.clearDebounce;
    this.unsubscribeTheme = editorViewState.unsubscribeTheme;
    this.flushEditorDocChange = editorViewState.flushDocChange;
    this.setEditorDiagnostics = editorViewState.setDiagnostics;

    this.variableJump = new VariableJumpPopover(this.editor, this.stage);
    this.audioTags = new AudioTags(this.editor);
    this.compare = new AbCompare(this.editor, {
      presetId: () => this.lastPresetId,
      getOriginalSource: callbacks.getOriginalSource,
      showReadOnly: editorViewState.showReadOnly,
      restoreState: editorViewState.restoreState,
      endReadOnly: editorViewState.endReadOnly,
      replaceQuietly: (source) => {
        this.suppressEditorChange = true;
        this.editor.dispatch({
          changes: {
            from: 0,
            to: this.editor.state.doc.length,
            insert: source,
          },
          annotations: isolateHistory.of('full'),
        });
        this.suppressEditorChange = false;
      },
      apply: () => this.applyCurrentSource(),
      showNotice: (text) => this.showActionNotice(text),
    });
    toolbar.append(
      applyButton,
      revertButton,
      this.compare.button,
      undoRedo,
      this.shareLinkButton,
      menu.element,
    );

    const host = { editor: this.editor };
    this.historyPane = new HistoryPane(host, versions, (source) =>
      this.callbacks.onEditorSourceChange(source),
    );
    this.assistPane = new AssistPane(host, {
      stage: this.stage,
      checkpoint: (source, label) =>
        this.historyPane.pushSnapshot(source, label),
      onEditorSourceChange: (source) =>
        this.callbacks.onEditorSourceChange(source),
      showNotice: (text) => this.showActionNotice(text),
    });

    // Clicking or tabbing into the code before the sources arrive means the
    // visitor has a place in it already; the reveal would move them off it.
    editorHost.addEventListener('focusin', () => {
      this.audioTags.cancelReveal();
    });

    this.stage.append(this.note, editorHost);

    // ── Problems strip ────────────────────────────────────────────
    // An IDE problems panel: pinned directly under the code, collapsible,
    // and scrolling on its own so a noisy compile can't push the dock off
    // screen. The old "Console" section sat ~2000px below the editor.
    this.problems = document.createElement('section');
    this.problems.className = 'stims-editor__problems';
    this.problems.dataset.open = 'true';
    const problemsHead = document.createElement('div');
    problemsHead.className = 'stims-editor__problems-head';
    const problemsToggle = document.createElement('button');
    this.problemsToggle = problemsToggle;
    problemsToggle.type = 'button';
    problemsToggle.className = 'stims-editor__problems-toggle';
    problemsToggle.setAttribute('aria-expanded', 'true');
    const problemsCaret = document.createElement('span');
    problemsCaret.className = 'stims-editor__caret';
    problemsCaret.textContent = '▾';
    problemsCaret.setAttribute('aria-hidden', 'true');
    const problemsLabel = document.createElement('span');
    problemsLabel.className = 'stims-editor__legend';
    problemsLabel.textContent = 'Problems';
    this.problemsCount = document.createElement('span');
    this.problemsCount.className = 'stims-editor__count';
    this.problemsCount.textContent = 'clean';
    problemsToggle.append(problemsCaret, problemsLabel, this.problemsCount);
    problemsToggle.addEventListener('click', () => {
      const open = this.problems.dataset.open !== 'true';
      this.problems.dataset.open = String(open);
      problemsToggle.setAttribute('aria-expanded', String(open));
    });
    problemsHead.append(
      this.stateEl,
      flags,
      problemsToggle,
      this.assistPane.quickFixButton,
    );
    this.problemsBody = document.createElement('div');
    this.problemsBody.className = 'stims-editor__problems-body';
    this.diagnosticsList = document.createElement('div');
    this.diagnosticsList.className = 'stims-editor__problems-list';
    this.problemsBody.appendChild(this.diagnosticsList);
    this.problems.append(problemsHead, this.problemsBody);

    // ── Dock ──────────────────────────────────────────────────────
    // Tabs replace stacked rail sections: at this panel width stacking
    // meant everything past the first section was unreachable.
    const dock = document.createElement('div');
    dock.className = 'stims-editor__dock';
    dock.dataset.open = 'true';

    this.referencePane = new ReferencePane(host);
    this.insertPane = new InsertPane(host);
    this.compatPane = new CompatPane(host);
    this.texturesPane = new TexturesPane(host, {
      getActiveBackend: callbacks.getActiveBackend,
    });
    this.linksPane = new LinksPane(callbacks.onAudioCutsChange);
    this.outlinePane = new OutlinePane(host, {
      onTuneSlot: (slot) => this.tunePane.showSlot(slot),
    });
    this.inspectPane = new InspectPane(host, {
      onSetStageFrozen: callbacks.onSetStageFrozen,
      onStepFrame: callbacks.onStepFrame,
      // Pins are the stage HUD's watch set (watcher-hud.ts), which keeps
      // plotting after the editor closes, so the names leave the pane.
      onPinsChanged: (names) => setWatchedVariables(names),
    });
    this.shaderPane = new ShaderPane(host);
    this.tunePane = new TunePane(host, {
      onLiveFieldChange: callbacks.onLiveFieldChange,
      onEdited: () => {
        this.setBufferedEdits(true);
        this.callbacks.onTuneControlCommit?.();
        if (this.lastSessionState) {
          this.renderSessionState(this.lastSessionState);
        }
      },
      flush: () => this.flushEditorDocChange(),
      bringForward: () => dockTabs.select('tune'),
    });

    const pane = (id: string, label: string, content: HTMLElement) => ({
      id,
      label,
      hint: TAB_HINTS[id],
      content,
    });
    // Tune is the only group of one, so its controls sit straight under the
    // strip. The rest are grouped by what someone opens them to do.
    const groups: DockGroup[] = [
      {
        id: 'tune',
        label: 'Tune',
        panes: [pane('tune', 'Tune', this.tunePane.element)],
      },
      {
        id: 'understand',
        label: 'Understand',
        panes: [
          pane('outline', 'Outline', this.outlinePane.element),
          pane('links', 'Links', this.linksPane.element),
          pane('inspect', 'Inspect', this.inspectPane.element),
        ],
      },
      {
        id: 'write',
        label: 'Write',
        panes: [
          pane('insert', 'Insert', this.insertPane.element),
          pane('reference', 'Reference', this.referencePane.element),
          pane('assist', 'Assist', this.assistPane.element),
          pane('history', 'History', this.historyPane.element),
        ],
      },
      {
        id: 'advanced',
        label: 'Advanced',
        panes: [
          pane('shader', 'Shader', this.shaderPane.element),
          pane('compat', 'Compat', this.compatPane.element),
          pane('textures', 'Textures', this.texturesPane.element),
        ],
      },
    ];
    const dockTabs = createDockTabs(groups, (paneId) => {
      // Selecting a tab in a collapsed dock should show it, not silently
      // change a hidden selection.
      dock.dataset.open = 'true';
      paintDockToggle(true);
      this.inspectPane.setInspectActive(paneId === 'inspect');
      this.tunePane.setVisible(paneId === 'tune');
    });
    this.compatPane.bindTab(dockTabs.badge('compat'));
    this.shaderPane.bindTab(dockTabs.badge('shader'));
    this.texturesPane.bindTab(dockTabs.badge('textures'));

    const dockToggle = document.createElement('button');
    dockToggle.type = 'button';
    dockToggle.className = 'stims-editor__dock-toggle';
    // The glyph alone never said which way it goes, and the tooltip stayed
    // "Collapse" after a collapse; both now follow the state.
    const paintDockToggle = (open: boolean) => {
      dockToggle.textContent = open ? '▾' : '▴';
      const label = open
        ? 'Collapse the tabs to give the code more room'
        : 'Expand the tabs';
      dockToggle.title = label;
      dockToggle.setAttribute('aria-label', label);
      dockToggle.setAttribute('aria-expanded', String(open));
    };
    paintDockToggle(true);
    dockToggle.addEventListener('click', () => {
      const open = dock.dataset.open !== 'true';
      dock.dataset.open = String(open);
      paintDockToggle(open);
      this.tunePane.setVisible(open && dockTabs.selected() === 'tune');
    });
    // Sibling of the tablist, not a child of it. A `role="tablist"` may only
    // contain tabs, so putting the collapse button inside made every child
    // suspect to assistive tech (axe: aria-required-children) and put a
    // non-tab in the arrow-key roving order. A flex row keeps the same
    // visual arrangement.
    const tabRow = document.createElement('div');
    tabRow.className = 'stims-editor__tabrow';
    tabRow.append(dockTabs.strip, dockToggle);
    dock.append(tabRow, dockTabs.body);
    this.disposeDockTabs = dockTabs.dispose;

    this.element.append(
      toolbar,
      this.actionNotice,
      this.stage,
      this.problems,
      dock,
    );

    const diagnosticsListener = ((
      e: CustomEvent<{ diagnostics: MilkdropDiagnostic[] }>,
    ) => {
      this.setEditorDiagnostics(e.detail.diagnostics);
    }) as EventListener;
    window.addEventListener('stims:editor:diagnostics', diagnosticsListener);
    this.disposeDiagnosticsListener = () => {
      window.removeEventListener(
        'stims:editor:diagnostics',
        diagnosticsListener,
      );
    };
  }

  /** Reflect the stage's hold state; called by the host whenever it changes. */
  setStageFrozen(frozen: boolean) {
    this.inspectPane.setStageFrozen(frozen);
  }

  setVisible(visible: boolean) {
    this.element.hidden = !visible;
  }

  setDeleteEnabled(enabled: boolean) {
    this.deleteButton.hidden = !enabled;
  }

  /** Insert pane: signal references and multi-line patterns. Both were
   * separate rail sections with identical affordances — one grid of
   * insertable code, grouped by whether it is a single reactive term or a
   * whole move. */

  setSessionState(state: MilkdropEditorSessionState) {
    const nextSource = state.source;
    const currentDoc = this.editor.state.doc.toString();

    // A buffered draft belongs to the preset it was typed against. Holding on
    // to it across a preset switch would leave the editor showing one preset
    // while another renders, and the pending debounce would then commit the
    // old preset's text as the new one's source.
    const nextPresetId =
      state.latestCompiled?.source.id ??
      state.activeCompiled?.source.id ??
      null;
    // The first load counts as well as a switch: before it the buffer is
    // empty, and that empty buffer must not be one Undo away.
    const presetLoaded =
      nextPresetId !== null && nextPresetId !== this.lastPresetId;
    const presetChanged = presetLoaded && this.lastPresetId !== null;
    if (presetChanged) {
      // Old preset's variables, min/max and sparklines would mislead.
      this.inspectPane.resetHistory();
      this.setBufferedEdits(false);
      this.clearEditorDebounce();
    }
    if (presetLoaded) {
      this.audioTags.presetLoaded();
      // A/B slots hold whole buffers. Carried across a switch, toggling
      // pasted the previous preset's code into this one.
      this.compare.clear();
      this.lastPresetId = nextPresetId;
      this.historyPane.setPreset(nextPresetId);
    }

    const preserveBufferedDraft =
      this.hasBufferedEdits && nextSource !== currentDoc;

    const astDiag = computeAstDiagnostics(
      preserveBufferedDraft ? currentDoc : nextSource,
    );
    const combinedDiagnostics = mergeDiagnostics(state.diagnostics, astDiag);

    if (preserveBufferedDraft) {
      if (this.lastSessionState) {
        this.renderSessionState({
          ...this.lastSessionState,
          source: currentDoc,
          diagnostics: combinedDiagnostics,
        });
      }
      return;
    }

    this.lastSessionState = state;
    if (nextSource !== currentDoc) {
      // A pending AI proposal was reviewed against the outgoing document;
      // it must not survive a preset switch.
      this.assistPane.discardAssistedEdit();
      this.suppressEditorChange = true;
      this.editor.dispatch({
        changes: {
          from: 0,
          to: this.editor.state.doc.length,
          insert: nextSource,
        },
        // A stage gesture is one undo step of its own; everything else may
        // join the edit before it (see editor-undo-steps.ts).
        ...(takeEditorUndoStep(nextSource)
          ? { annotations: isolateHistory.of('full') }
          : {}),
      });
      this.suppressEditorChange = false;
      this.audioTags.documentReplaced();
    }
    if (nextSource === this.editor.state.doc.toString()) {
      this.setBufferedEdits(false);
    }
    if (presetLoaded) {
      this.resetEditorHistory();
    }
    this.setEditorDiagnostics(combinedDiagnostics);
    this.renderSessionState({
      ...state,
      diagnostics: combinedDiagnostics,
    });
  }

  getEditorSource(): string {
    return this.editor.state.doc.toString();
  }

  private renderSessionState(state: MilkdropEditorSessionState) {
    const errors = state.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'error',
    );
    const warnings = state.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'warning',
    );
    const hasErrors = errors.length > 0;
    const primaryReason = getPrimaryDegradationReason(state.latestCompiled);
    const activeCompatibility = state.latestCompiled?.ir.compatibility.parity;
    const latestWebglStatus =
      state.latestCompiled?.ir.compatibility.backends.webgl.status;
    const latestWebgpuStatus =
      state.latestCompiled?.ir.compatibility.backends.webgpu.status;
    const isDegraded = Boolean(
      activeCompatibility &&
        (activeCompatibility.fidelityClass === 'partial' ||
          activeCompatibility.fidelityClass === 'fallback' ||
          latestWebglStatus !== 'supported' ||
          latestWebgpuStatus !== 'supported'),
    );
    const shouldShowStatus = hasErrors || state.dirty || this.hasBufferedEdits;
    // The status label already names the state and the problems strip
    // already counts it, so the note only carries what neither says: what
    // to do next.
    // Both notes name the toolbar's Revert button by its label; they used to
    // say "Reset", which no control here is called. They also answer the
    // question an editor raises first: is this kept? A draft that compiles
    // is saved per preset in this browser (draft-persistence.ts) and comes
    // back on the next load; text with errors is not, so the stage and the
    // saved copy both hold the last version that ran.
    // The note is a live region, so it changes only when its message does:
    // once a draft is live, a pause in typing leaves it saying so instead of
    // flipping to "Queued" and back, which the state line already shows.
    const baseStatus = hasErrors
      ? 'Fix the errors below. Until then the stage and your saved draft keep the last version that ran; Revert restores the original.'
      : state.dirty
        ? 'Draft is live on stage and saved in this browser. Revert restores the original.'
        : this.hasBufferedEdits
          ? 'Applies when you pause typing. Cmd/Ctrl+Enter applies it now.'
          : '';

    const noteKey = `${hasErrors}|${shouldShowStatus}|${baseStatus}`;
    if (noteKey !== this.noteKey) {
      this.noteKey = noteKey;
      if (hasErrors) {
        this.note.innerHTML = `${renderIconSvg('warning', {
          className: 'stims-editor__note-icon',
        })}<span>${escapeHtml(baseStatus)}</span>`;
      } else {
        this.note.textContent = baseStatus;
      }
      this.note.hidden = !shouldShowStatus;
      this.note.classList.toggle('stims-editor__note--error', hasErrors);
    }

    // The dot answers "is what I see on stage what I typed?" — the only
    // question the old four badges were collectively trying to answer.
    const state_ = hasErrors
      ? 'error'
      : this.hasBufferedEdits
        ? 'queued'
        : state.dirty
          ? 'dirty'
          : 'synced';
    // Says out loud that the draft rides along, at the one moment the claim
    // is checkable: the reader has unsaved edits in front of them.
    this.shareLinkButton.setAttribute(
      'aria-label',
      state.dirty ? 'Copy link to this edit' : 'Copy link to this preset',
    );
    this.shareLinkButton.title = state.dirty
      ? 'Copies a link carrying your unsaved source, so it opens in their editor exactly as it is here.'
      : 'Copies a link to this preset. Edit anything and the link carries your draft too.';

    this.stateEl.dataset.state = state_;
    this.stateLabel.textContent = hasErrors
      ? 'Holding last good frame'
      : this.hasBufferedEdits
        ? 'Queued'
        : state.dirty
          ? 'Draft live'
          : 'Synced';
    // Heard: an error count that changes, and the draft going live or back
    // to the original. Not heard: "Queued", at every pause in typing.
    const announcement = hasErrors
      ? `Holding last good frame: ${errors.length} ${
          errors.length === 1 ? 'error' : 'errors'
        }`
      : this.hasBufferedEdits
        ? this.stateAnnouncement.textContent
        : state.dirty
          ? 'Draft live'
          : 'Synced';
    if (announcement !== this.stateAnnouncement.textContent) {
      this.stateAnnouncement.textContent = announcement;
    }

    this.updateControlDataflow(state.activeCompiled);
    this.linksPane.update(
      state.activeCompiled,
      this.controlDataflow?.dataflow ?? null,
      this.controlDataflow?.signature ?? null,
    );
    this.audioTags.update(this.controlDataflow?.dataflow ?? null);
    this.compatPane.update(state);
    this.shaderPane.update(state);
    this.texturesPane.update(state);
    const dataflow = this.controlDataflow?.dataflow ?? null;
    this.outlinePane.update(
      state,
      state.activeCompiled && dataflow
        ? drawnPartAudio(state.activeCompiled.ir, dataflow)
        : null,
    );
    // Fidelity degradation only. Error counts are the status label's and the
    // problems strip's job — this flag reports the one thing neither can:
    // the stage is rendering a simplified version of what compiled.
    this.safetyFlag.hidden = !isDegraded;
    this.safetyFlag.textContent = 'Simplified';
    this.safetyFlag.dataset.tone = 'warning';
    this.safetyFlag.title =
      'This preset uses features the active backend cannot render at full fidelity.';

    const problemTotal = errors.length + warnings.length;
    this.problemsCount.textContent =
      problemTotal === 0
        ? 'clean'
        : `${errors.length} err · ${warnings.length} warn`;
    this.problemsCount.dataset.tone =
      errors.length > 0 ? 'danger' : warnings.length > 0 ? 'warning' : 'muted';

    this.diagnosticsList.replaceChildren();
    this.assistPane.setError(errors[0] ?? null);
    const derivedNotices = [
      primaryReason
        ? {
            severity: primaryReason.blocking
              ? ('warning' as const)
              : ('info' as const),
            message: `${compatibilityCategoryLabel(primaryReason.category)}: ${primaryReason.message}`,
          }
        : null,
    ].filter(Boolean) as Array<{
      severity: 'warning' | 'info';
      message: string;
    }>;
    const consoleMessages = [
      ...state.diagnostics.slice(0, 12),
      ...derivedNotices,
    ];

    // A clean compile is the header's "clean" and nothing else: the line
    // under it cost the code two lines of height on every first open.
    this.problemsBody.hidden = consoleMessages.length === 0;
    consoleMessages.slice(0, 15).forEach((diagnostic) => {
      const item = document.createElement('div');
      item.className = `stims-editor__problem stims-editor__problem--${diagnostic.severity}`;

      // Severity as a fixed-width mono tag rather than a filled pill: the
      // column reads as a log, and the tags stop competing with the code
      // for attention. (These were inline styles before.)
      const severityTag = document.createElement('span');
      severityTag.className = 'stims-editor__problem-tag';
      severityTag.textContent = diagnostic.severity;

      const hasLine = 'line' in diagnostic && Boolean(diagnostic.line);
      if (hasLine) {
        const lineTag = document.createElement('span');
        lineTag.className = 'stims-editor__problem-line';
        lineTag.textContent = `Line ${diagnostic.line}`;
        item.append(severityTag, lineTag);
      } else {
        item.append(severityTag);
      }

      const messageSpan = document.createElement('span');
      messageSpan.textContent = diagnostic.message;
      item.appendChild(messageSpan);

      if (hasLine && diagnostic.line) {
        const lineNum = diagnostic.line;
        item.classList.add('stims-editor__problem--jump');
        item.title = 'Jump to this line';
        // The row acts as a button, so it must be reachable and operable
        // from the keyboard like one.
        item.setAttribute('role', 'button');
        item.tabIndex = 0;
        const jumpToLine = () => {
          if (lineNum >= 1 && lineNum <= this.editor.state.doc.lines) {
            const line = this.editor.state.doc.line(lineNum);
            this.editor.dispatch({
              selection: { anchor: line.from },
              scrollIntoView: true,
            });
            this.editor.focus();
          }
        };
        item.addEventListener('click', jumpToLine);
        item.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          jumpToLine();
        });
      }
      this.diagnosticsList.appendChild(item);
    });

    this.tunePane.update(state, this.lastPresetId, dataflow);
  }

  /** Re-reads which audio reaches each field when the equations on stage
   * change. With nothing on stage there is no answer, rather than an old one. */
  private updateControlDataflow(
    compiled: MilkdropEditorSessionState['activeCompiled'],
  ): void {
    if (!compiled) {
      this.controlDataflow = null;
      return;
    }
    const signature = dataflowSignature(compiled.ir);
    if (this.controlDataflow?.signature === signature) return;
    this.controlDataflow = {
      signature,
      dataflow: analyzePresetDataflow(compiled.ir),
    };
  }

  dispose() {
    this.tunePane.dispose();
    this.inspectPane.dispose();
    this.texturesPane.dispose();
    this.variableJump.close();
    this.disposeDiagnosticsListener();
    this.disposeActionsMenu();
    this.audioTags.dispose();
    this.disposeDockTabs();
    this.compare.dispose();
    window.clearTimeout(this.actionNoticeTimer);
    // Solo and Mute hide parts of the live picture; closing the editor
    // closes the only place that shows they are on, so they end with it.
    clearRenderIsolation();
    this.clearEditorDebounce();
    if (this.bufferedEditDebounceId !== null) {
      window.clearTimeout(this.bufferedEditDebounceId);
      this.bufferedEditDebounceId = null;
    }
    this.unsubscribeTheme();
    this.assistPane.discardAssistedEdit();
    this.editor.destroy();
    this.element.remove();
  }

  /** Rewrite the buffer in canonical MilkDrop field order/spacing. */
  private formatPreset() {
    const source = this.editor.state.doc.toString();
    const compiled = compileMilkdropPresetSource(source, {
      id: this.lastPresetId ?? 'custom-preset',
    });
    if (compiled.diagnostics.some((d) => d.severity === 'error')) {
      this.showActionNotice('Fix the errors before formatting.');
      return;
    }
    const formatted = compiled.formattedSource;
    if (formatted === source) {
      this.showActionNotice('Preset is already formatted.');
      return;
    }
    const selection = this.editor.state.selection.main;
    const oldLine = this.editor.state.doc.lineAt(selection.head);
    const column = selection.head - oldLine.from;
    this.editor.dispatch({
      changes: { from: 0, to: source.length, insert: formatted },
      selection: { anchor: 0 },
    });
    const line = this.editor.state.doc.line(
      Math.min(oldLine.number, this.editor.state.doc.lines),
    );
    const anchor = Math.min(line.to, line.from + column);
    this.editor.dispatch({
      selection: { anchor },
      scrollIntoView: true,
    });
    this.showActionNotice('Formatted preset code.');
    this.editor.focus();
  }

  private applyCurrentSource() {
    this.setBufferedEdits(true);
    if (this.lastSessionState) {
      this.renderSessionState(this.lastSessionState);
    }
    this.flushEditorDocChange();
    this.editor.focus();
  }

  private showActionNotice(text: string) {
    window.clearTimeout(this.actionNoticeTimer);
    this.actionNotice.textContent = text;
    this.actionNotice.hidden = false;
    this.actionNoticeTimer = window.setTimeout(() => {
      this.actionNotice.hidden = true;
      this.actionNotice.textContent = '';
    }, 6000);
  }

  /**
   * Export writes what is on stage. When the editor holds something else
   * (code that does not compile, or the original under A/B), the file would
   * not match what the user is looking at, so say which one they got.
   */
  private exportPreset() {
    this.callbacks.onExport();
    const state = this.lastSessionState;
    const hasErrors =
      state?.diagnostics.some((diag) => diag.severity === 'error') ?? false;
    if (this.compare.showingOriginal) {
      this.showActionNotice(
        'Downloaded the original, which is on stage now. Go back to your edit to download that instead.',
      );
    } else if (hasErrors) {
      this.showActionNotice(
        "Downloaded the last version that ran. The editor's code has errors, so it is not in the file.",
      );
    } else {
      this.showActionNotice('Downloaded the .milk file.');
    }
  }

  /** Replace the buffer with the original preset, as one undoable edit. */
  private async revertToOriginal(): Promise<void> {
    const presetId = this.lastPresetId;
    const original = (await this.callbacks.getOriginalSource?.()) ?? null;
    if (original === null || presetId !== this.lastPresetId) return;
    // Mid-comparison, put the edit back first so the revert is a step its
    // undo history can take back.
    this.compare.putEditBack();
    this.compare.clear();
    this.historyPane.restoreSource(original);
  }

  public toggleAbSnapshot(): Promise<void> {
    return this.compare.toggle();
  }

  public snapshotSlotA(): void {
    this.compare.keepAsA();
  }

  public snapshotSlotB(): void {
    this.compare.keepAsB();
  }

  public clearSnapshots(): void {
    this.compare.clear();
  }

  public getSnapshotState() {
    return this.compare.getState();
  }

  public readVariableFromEditor(variableName: string): number | null {
    return this.tunePane.readField(variableName);
  }

  public writeVariableToEditor(variableName: string, value: number): void {
    this.tunePane.writeFields({ [variableName]: value });
  }

  /**
   * Selects the line that assigns `control` and scrolls it into view, for
   * a request from outside the editor (the canvas inspector's Edit code).
   * Returns false when the preset never sets it, so the caller can say so.
   */
  revealControl(control: string): boolean {
    const lineNumber = findControlLine(
      this.editor.state.doc.toString(),
      control,
    );
    if (lineNumber === null || lineNumber > this.editor.state.doc.lines) {
      return false;
    }
    const line = this.editor.state.doc.line(lineNumber);
    // Centred, not at the edge: the line arrives out of context, so the
    // code around it should show too.
    this.editor.dispatch({
      selection: { anchor: line.from, head: line.to },
      effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
    });
    this.editor.focus();
    return true;
  }
}

const TAB_HINTS: Record<string, string> = {
  outline: "The preset's parts by line, with solo and mute for what each draws",
  links: 'Which sounds move which controls, with a switch to hold one at rest',
  assist: 'Change or explain the code with AI, or apply a quick restyle',
  inspect: "Live values of the preset's variables, and a stage pause",
  shader: 'The warp and composite shaders, and the GPU code they become',
  compat:
    'What will not run as written here, and what will not carry back to MilkDrop 2',
  textures: 'The images this preset samples',
  history: 'Saved versions and automatic checkpoints',
};
