/**
 * What a group of Tune controls needs from the pane that holds it: the code
 * to read, and one way to write it.
 */
import { getFieldOverwriteKind } from 'milkdrop-toolchain/src/formatter.ts';
import type { EditorPaneHost } from './editor-pane-host.ts';

export interface TuneControlHost extends EditorPaneHost {
  readField(name: string): number | null;
  /** One transaction for a whole group, such as a colour's channels. */
  writeFields(updates: Record<string, number>): void;
  /** Swaps the whole buffer, for edits that rewrite an equation. */
  replaceDoc(next: string): void;
  /** Shows a value on the running preset without a recompile. */
  onLiveFieldChange?: (key: string, value: number) => void;
  /** The chip that says whether the code or an equation owns these fields. */
  createStateChip(keys: string[], label: string): HTMLButtonElement;
  /** Repaints the hint under whichever control is being edited. */
  refreshLiveHints(): void;
}

/**
 * Transient hint shown under a control while it is being dragged. It only
 * appears on fields a preset's equations rewrite every frame — the readout is
 * moving and the stage may not be, so the row says which. Relative equations
 * (`cx = cx + sin(time)`) reload the base first, so a drag does move the
 * stage; absolute equations discard it. Returns '' when nothing to warn about.
 */
export function liveHintForFields(doc: string, keys: string[]): string {
  for (const key of keys) {
    const kind = getFieldOverwriteKind(doc, key);
    if (kind === 'none') continue;
    return kind === 'relative'
      ? 'Overwritten every frame: this drag moves its base'
      : "Overwritten every frame: this value won't stick";
  }
  return '';
}

/** The hint element itself, empty and hidden until its control has focus. */
export function createLiveHint(): HTMLDivElement {
  const liveHint = document.createElement('div');
  liveHint.className = 'stims-editor__live-hint';
  liveHint.hidden = true;
  liveHint.setAttribute('aria-hidden', 'true');
  return liveHint;
}
