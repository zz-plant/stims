/**
 * A/B compare: the original against your edit, or two kept versions of the
 * code, swapped by one toolbar button (Cmd/Ctrl+Shift+B).
 */
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { createEditorButton } from './editor-elements.ts';
import { samePresetSource } from './source-diff.ts';

export class AbCompare {
  readonly button: HTMLButtonElement;
  /** The edit, with its undo history, while A/B shows the original. */
  private editState: EditorState | null = null;
  private slot: 'A' | 'B' = 'A';
  /** Whether slot A was seeded from the original preset (labels read
   * "Original" / "Your edit") or captured by hand ("Slot A" / "Slot B"). */
  private baseline: 'original' | 'snapshot' = 'snapshot';
  private noticeTimer: number | undefined;
  private sourceA: string | null = null;
  private sourceB: string | null = null;

  constructor(
    private readonly editor: EditorView,
    private readonly options: {
      presetId: () => string | null;
      getOriginalSource?: () => Promise<string | null>;
      showReadOnly: (source: string) => EditorState;
      restoreState: (state: EditorState) => void;
      endReadOnly: () => void;
      /** Replaces the buffer without reporting it as an edit. */
      replaceQuietly: (source: string) => void;
      /** Puts the buffer on the stage. */
      apply: () => void;
      showNotice: (text: string) => void;
    },
  ) {
    this.button = createEditorButton('Show original', {
      title: 'Compare with the original (Cmd/Ctrl+Shift+B)',
      ariaLabel: 'Show original (Cmd/Ctrl+Shift+B)',
      onClick: () => void this.toggle(),
    });
    this.button.dataset.action = 'ab-toggle';
    this.button.setAttribute('aria-pressed', 'false');
  }

  /** Whether the read-only original is what the code area shows now. */
  get showingOriginal(): boolean {
    return this.editState !== null;
  }

  /** Puts the edit back, cursor and undo history too, if the original shows. */
  putEditBack() {
    if (this.editState === null) return;
    this.options.restoreState(this.editState);
    this.editState = null;
  }

  dispose() {
    window.clearTimeout(this.noticeTimer);
  }

  /**
   * Flip between the two A/B slots. The first press with nothing captured
   * compares against the original preset: slot A is the source as shipped
   * (or saved), slot B the buffer as it stands. It used to seed slot A with
   * whatever the buffer happened to hold, so "A/B" compared an edit with
   * itself until you thought to snapshot something first.
   *
   * Swaps stay out of undo history: they change which version is showing,
   * not the code, and as undo steps they interleaved with real edits.
   */
  async toggle(): Promise<void> {
    if (this.baseline === 'original') {
      this.toggleOriginalComparison();
      return;
    }
    if (this.sourceA === null && this.sourceB === null) {
      const presetId = this.options.presetId();
      const original = (await this.options.getOriginalSource?.()) ?? null;
      // A preset switch while the original was loading owns the editor now.
      if (presetId !== this.options.presetId()) return;
      if (original !== null) {
        const currentDoc = this.editor.state.doc.toString();
        if (samePresetSource(original, currentDoc)) {
          this.paintButton('No edits yet');
          return;
        }
        this.sourceA = original;
        this.sourceB = currentDoc;
        this.baseline = 'original';
        this.toggleOriginalComparison();
        return;
      }
    }

    const currentDoc = this.editor.state.doc.toString();
    if (this.sourceA === null) {
      this.sourceA = currentDoc;
    }
    if (this.slot === 'A') {
      this.sourceA = currentDoc;
      if (this.sourceB === null) {
        // Nothing to swap to yet: this press keeps the current code as B.
        // It used to do that with no visible change at all.
        this.slot = 'B';
        this.paintButton();
        this.options.showNotice(
          'Kept the current code as B. Edit it, then press again to compare with A.',
        );
        this.options.apply();
        return;
      }
      this.showSlot('B');
    } else {
      this.sourceB = currentDoc;
      this.showSlot('A');
    }
  }

  /**
   * Original ⇄ your edit. The original is shown read-only; going back puts
   * the edited state back exactly as it was, cursor and undo history too.
   */
  private toggleOriginalComparison() {
    if (this.editState === null) {
      if (this.sourceA === null) return;
      this.editState = this.options.showReadOnly(this.sourceA);
      this.slot = 'A';
    } else {
      this.options.restoreState(this.editState);
      this.editState = null;
      this.sourceB = this.editor.state.doc.toString();
      this.slot = 'B';
    }
    this.paintButton();
    this.options.apply();
  }

  /** Put one slot's source in the buffer and on the stage. */
  private showSlot(slot: 'A' | 'B') {
    const source = slot === 'A' ? this.sourceA : this.sourceB;
    if (source !== null) {
      this.options.replaceQuietly(source);
    }
    this.slot = slot;
    this.paintButton();
    this.options.apply();
  }

  /**
   * The button names what the next press shows; the view on screen now is
   * its pressed state and its tooltip. It used to name the view on screen,
   * so "Original" was the label of the press that left the original.
   */
  private paintButton(notice?: string) {
    const { button } = this;
    window.clearTimeout(this.noticeTimer);
    if (notice) {
      button.textContent = notice;
      this.noticeTimer = window.setTimeout(() => this.paintButton(), 2400);
      return;
    }
    if (this.sourceA === null && this.sourceB === null) {
      button.dataset.slot = 'none';
      button.textContent = 'Show original';
      button.title = 'Compare with the original (Cmd/Ctrl+Shift+B)';
      button.setAttribute('aria-label', 'Show original (Cmd/Ctrl+Shift+B)');
      button.setAttribute('aria-pressed', 'false');
      return;
    }
    button.dataset.slot = this.slot;
    const original = this.baseline === 'original';
    const showing =
      this.slot === 'A'
        ? original
          ? 'the original'
          : 'A'
        : original
          ? 'your edit'
          : 'B';
    const next =
      this.slot === 'A'
        ? original
          ? 'Back to your edit'
          : this.sourceB === null
            ? 'Keep this as B'
            : 'Show B'
        : original
          ? 'Show original'
          : 'Show A';
    button.textContent = next;
    button.title = `Showing ${showing}. Cmd/Ctrl+Shift+B does the same.`;
    button.setAttribute('aria-label', `${next} (now showing ${showing})`);
    // Pressed while the comparison is away from the code you were editing.
    button.setAttribute('aria-pressed', String(this.slot === 'A' && original));
  }

  keepAsA(): void {
    this.sourceA = this.editor.state.doc.toString();
    this.slot = 'A';
    this.baseline = 'snapshot';
    this.paintButton();
    this.options.showNotice('Kept the current code as A.');
  }

  keepAsB(): void {
    this.sourceB = this.editor.state.doc.toString();
    this.slot = 'B';
    this.baseline = 'snapshot';
    this.paintButton();
    this.options.showNotice('Kept the current code as B.');
  }

  /**
   * The menu's way out of a comparison. Unlike clear, which a
   * preset load calls and where the buffer is about to be replaced, the
   * user stays on this preset, so the edit they were comparing comes back
   * first: clearing while the original showed used to drop it.
   */
  stopComparing(): void {
    if (this.editState !== null) {
      this.options.restoreState(this.editState);
      this.editState = null;
      this.clear();
      this.options.apply();
      this.options.showNotice('Stopped comparing. Your edit is back.');
      return;
    }
    const hadSlots = this.sourceA !== null || this.sourceB !== null;
    this.clear();
    if (hadSlots) {
      this.options.showNotice('Stopped comparing. The code shown stays.');
    }
  }

  clear(): void {
    if (this.editState !== null) {
      // Dropped, not restored: whatever replaces the buffer next (a preset
      // load, a revert) is what should be there. The menu goes through
      // stopComparing, which restores the edit first.
      this.editState = null;
      this.options.endReadOnly();
    }
    this.sourceA = null;
    this.sourceB = null;
    this.slot = 'A';
    this.baseline = 'snapshot';
    this.paintButton();
  }

  getState(): {
    slot: 'A' | 'B';
    sourceA: string | null;
    sourceB: string | null;
  } {
    return {
      slot: this.slot,
      sourceA: this.sourceA,
      sourceB: this.sourceB,
    };
  }
}
