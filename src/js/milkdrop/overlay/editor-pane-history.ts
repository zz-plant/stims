/**
 * The History pane: named versions, kept per preset in this browser, and the
 * automatic checkpoints taken before an AI edit or a restore.
 */
import { isolateHistory } from '@codemirror/commands';
import { attachTwoStepConfirm } from '../../core/two-step-confirm.ts';
import type { createVersionStore } from '../named-versions.ts';
import { buildDiffElement, formatRelativeTime } from './editor-elements.ts';
import type { EditorPaneHost } from './editor-pane-host.ts';
import { computeSourceDiff } from './source-diff.ts';
import {
  formatAudioReachSummary,
  summarizeAudioReach,
} from './version-compare-summary.ts';

const MAX_CHECKPOINTS = 32;
const MAX_CHECKPOINTS_PER_PRESET = 8;

export class HistoryPane {
  readonly element: HTMLElement;
  private presetId: string | null = null;
  /** Checkpoints, each tagged with the preset it was taken on: Restore
   * pastes the whole buffer, so a checkpoint from another preset would
   * replace this one's code with that one's. */
  private snapshots: Array<{
    presetId: string | null;
    source: string;
    timestamp: number;
    label: string;
  }> = [];
  private historyList: HTMLElement | null = null;
  private versionsList: HTMLElement | null = null;
  private versionNameInput: HTMLInputElement | null = null;
  private versionSaveButton: HTMLButtonElement | null = null;
  private versionStatus: HTMLElement | null = null;

  constructor(
    private readonly host: EditorPaneHost,
    private readonly versions: ReturnType<typeof createVersionStore>,
    private readonly onSourceRestored: (source: string) => void,
  ) {
    this.element = this.render();
  }

  /** Another preset loaded: show its versions and checkpoints. */
  setPreset(presetId: string | null) {
    this.presetId = presetId;
    if (this.versionStatus) this.versionStatus.textContent = '';
    this.paintVersions();
    this.renderHistorySnapshots();
  }

  private render(): HTMLElement {
    const pane = document.createElement('div');

    // Named versions: the author's own bookmarks, kept per preset in the
    // browser. Unlike the automatic checkpoints below, they survive a reload.
    const versionsHeading = document.createElement('p');
    versionsHeading.className = 'stims-editor__hint';
    versionsHeading.textContent =
      'Save a named version to come back to, diff against, or restore. Kept in this browser.';
    const form = document.createElement('div');
    form.className = 'stims-editor__version-form';
    this.versionNameInput = document.createElement('input');
    this.versionNameInput.type = 'text';
    this.versionNameInput.className = 'stims-editor__version-name';
    this.versionNameInput.placeholder = 'Name this version';
    this.versionNameInput.maxLength = 60;
    this.versionNameInput.setAttribute('aria-label', 'Version name');
    this.versionSaveButton = document.createElement('button');
    this.versionSaveButton.type = 'button';
    this.versionSaveButton.className = 'stims-editor__btn';
    this.versionSaveButton.textContent = 'Save version';
    this.versionSaveButton.addEventListener('click', () =>
      this.saveNamedVersion(),
    );
    this.versionNameInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.saveNamedVersion();
    });
    form.append(this.versionNameInput, this.versionSaveButton);
    this.versionStatus = document.createElement('p');
    this.versionStatus.className = 'stims-editor__hint';
    this.versionStatus.setAttribute('aria-live', 'polite');
    this.versionsList = document.createElement('div');
    this.versionsList.className = 'stims-editor__versions';

    const hint = document.createElement('p');
    hint.className = 'stims-editor__hint';
    hint.textContent =
      'Automatic checkpoints: taken before each applied AI edit and before each restore. Not kept after a reload.';
    this.historyList = document.createElement('div');
    this.historyList.className = 'stims-editor__history';
    pane.append(
      versionsHeading,
      form,
      this.versionStatus,
      this.versionsList,
      hint,
      this.historyList,
    );
    this.paintVersions();
    this.renderHistorySnapshots();
    return pane;
  }

  private saveNamedVersion() {
    const presetKey = this.presetId;
    if (!presetKey || !this.versionStatus) return;
    const result = this.versions.save(
      presetKey,
      this.versionNameInput?.value ?? '',
      this.host.editor.state.doc.toString(),
    );
    if (result.ok) {
      if (this.versionNameInput) this.versionNameInput.value = '';
      this.versionStatus.textContent = `Saved \u201c${result.version.name}\u201d.`;
    } else {
      this.versionStatus.textContent =
        result.reason === 'too-large'
          ? 'This preset is too large to keep as a version.'
          : result.reason === 'empty-source'
            ? 'There is nothing to save yet.'
            : 'Could not save: this browser is blocking or has filled its storage.';
    }
    this.paintVersions();
  }

  /** Replace the buffer with `source`, checkpointing what was there first. */
  restoreSource(source: string) {
    const currentSource = this.host.editor.state.doc.toString();
    if (currentSource === source) return;
    this.pushSnapshot(currentSource, 'Before restore');
    this.host.editor.dispatch({
      changes: {
        from: 0,
        to: this.host.editor.state.doc.length,
        insert: source,
      },
      annotations: isolateHistory.of('full'),
    });
    this.onSourceRestored(source);
    this.host.editor.focus();
  }

  private paintVersions() {
    const list = this.versionsList;
    if (!list) return;
    const presetKey = this.presetId;
    if (this.versionSaveButton) this.versionSaveButton.disabled = !presetKey;
    if (!presetKey) {
      const none = document.createElement('p');
      none.className = 'stims-editor__hint';
      none.textContent = 'Open a preset to save versions of it.';
      list.replaceChildren(none);
      return;
    }
    const saved = this.versions.list(presetKey);
    if (saved.length === 0) {
      const none = document.createElement('p');
      none.className = 'stims-editor__hint';
      none.textContent = 'No saved versions of this preset yet.';
      list.replaceChildren(none);
      return;
    }
    list.replaceChildren(
      ...saved.map((version) => {
        const row = document.createElement('div');
        row.className = 'stims-editor__version';
        row.dataset.versionId = version.id;
        const head = document.createElement('div');
        head.className = 'stims-editor__history-row';
        const meta = document.createElement('span');
        meta.className = 'stims-editor__history-meta';
        meta.textContent = `${version.name} \u00b7 ${formatRelativeTime(version.savedAt)}`;
        const compare = document.createElement('button');
        compare.type = 'button';
        compare.className = 'stims-editor__btn';
        compare.textContent = 'Compare';
        compare.setAttribute('aria-expanded', 'false');
        const restore = document.createElement('button');
        restore.type = 'button';
        restore.className = 'stims-editor__btn';
        restore.textContent = 'Restore version';
        restore.title =
          'Puts this version in the editor and on stage. The code there now is kept as a checkpoint.';
        restore.setAttribute('aria-label', `Restore version ${version.name}`);
        restore.addEventListener('click', () =>
          this.restoreSource(version.source),
        );
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'stims-editor__btn';
        remove.textContent = 'Delete';
        remove.title = "Deletes this saved version. This can't be undone.";
        remove.setAttribute('aria-label', `Delete version ${version.name}`);
        attachTwoStepConfirm(remove, {
          confirmLabel: 'Delete this version',
          onConfirm: () => {
            this.versions.remove(presetKey, version.id);
            this.paintVersions();
          },
        });
        head.append(meta, compare, restore, remove);
        row.appendChild(head);

        // Compare opens a panel: a picker for the other side (the current
        // source, or any other saved version) above the diff from this
        // version to it.
        let panel: HTMLElement | null = null;
        compare.addEventListener('click', () => {
          if (panel) {
            panel.remove();
            panel = null;
            compare.setAttribute('aria-expanded', 'false');
            return;
          }
          panel = document.createElement('div');
          panel.className = 'stims-editor__version-compare';
          panel.dataset.versionDiff = version.id;
          const pickerLabel = document.createElement('label');
          pickerLabel.className = 'stims-editor__hint';
          pickerLabel.textContent = 'Changes from this version to ';
          const picker = document.createElement('select');
          picker.className = 'stims-editor__version-target';
          picker.setAttribute('aria-label', `Compare ${version.name} with`);
          const current = document.createElement('option');
          current.value = '';
          current.textContent = 'the current source';
          picker.appendChild(current);
          for (const other of saved) {
            if (other.id === version.id) continue;
            const option = document.createElement('option');
            option.value = other.id;
            option.textContent = `\u201c${other.name}\u201d`;
            picker.appendChild(option);
          }
          pickerLabel.appendChild(picker);
          const output = document.createElement('div');
          const paintDiff = () => {
            const target = saved.find((other) => other.id === picker.value);
            const targetSource = target
              ? target.source
              : this.host.editor.state.doc.toString();
            const diff = computeSourceDiff(version.source, targetSource);
            if (diff.length === 0) {
              const same = document.createElement('p');
              same.className = 'stims-editor__hint';
              same.textContent = target
                ? `Identical to \u201c${target.name}\u201d.`
                : 'Identical to the current source.';
              output.replaceChildren(same);
            } else {
              output.replaceChildren(buildDiffElement(diff));
            }
            // The audio-reach summary (version-compare-summary.ts): a
            // plain-language reading of how the preset's relationship with
            // the music changed, under the line diff it is derived from.
            const reach = summarizeAudioReach(version.source, targetSource);
            if (reach.length > 0) {
              const note = document.createElement('p');
              note.className = 'stims-editor__version-listen';
              note.title =
                'Derived from the static dataflow of both sources: which sounds each control and drawn part can reach, not what is audible right now.';
              const heading = document.createElement('strong');
              heading.textContent = 'What changed in how it reacts to sound: ';
              note.append(heading, `${formatAudioReachSummary(reach)}.`);
              output.appendChild(note);
            }
          };
          picker.addEventListener('change', paintDiff);
          paintDiff();
          panel.append(pickerLabel, output);
          row.appendChild(panel);
          compare.setAttribute('aria-expanded', 'true');
        });
        return row;
      }),
    );
  }

  pushSnapshot(source: string, label: string) {
    this.snapshots.push({
      presetId: this.presetId,
      source,
      timestamp: Date.now(),
      label,
    });
    // Cap history so a long editing session doesn't grow this unbounded;
    // only the most recent checkpoints are ever useful to restore. Eight per
    // preset, across the last few presets touched.
    if (this.snapshots.length > MAX_CHECKPOINTS) {
      this.snapshots.splice(0, this.snapshots.length - MAX_CHECKPOINTS);
    }
    const mine = this.snapshots.filter(
      (snapshot) => snapshot.presetId === this.presetId,
    );
    if (mine.length > MAX_CHECKPOINTS_PER_PRESET) {
      const drop = new Set(
        mine.slice(0, mine.length - MAX_CHECKPOINTS_PER_PRESET),
      );
      this.snapshots = this.snapshots.filter((snapshot) => !drop.has(snapshot));
    }
    this.renderHistorySnapshots();
  }

  private renderHistorySnapshots() {
    if (!this.historyList) return;
    this.historyList.replaceChildren();
    const snapshots = this.snapshots.filter(
      (snapshot) => snapshot.presetId === this.presetId,
    );
    if (snapshots.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'stims-editor__history-empty';
      empty.textContent = 'No checkpoints yet.';
      this.historyList.appendChild(empty);
      return;
    }
    [...snapshots].reverse().forEach((snapshot) => {
      const row = document.createElement('div');
      row.className = 'stims-editor__history-row';

      const meta = document.createElement('span');
      meta.className = 'stims-editor__history-meta';
      meta.textContent = `${snapshot.label} · ${formatRelativeTime(snapshot.timestamp)}`;

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'stims-editor__btn';
      // Named apart from a saved version's Restore: a checkpoint is gone
      // after a reload, a version is not.
      restoreBtn.textContent = 'Restore checkpoint';
      restoreBtn.title =
        'Puts this checkpoint in the editor and on stage. Checkpoints last until the page reloads.';
      restoreBtn.addEventListener('click', () =>
        this.restoreSource(snapshot.source),
      );

      row.append(meta, restoreBtn);
      this.historyList?.appendChild(row);
    });
  }
}
