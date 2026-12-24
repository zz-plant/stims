/**
 * The sounds that drive each line, shown at the end of that line, and the
 * scroll to the first of them when a preset opens.
 */
import { EditorView } from '@codemirror/view';
import type { PresetDataflow } from 'milkdrop-toolchain/src/preset-dataflow.ts';
import {
  audioSourcesByLine,
  type FieldAudio,
  formatAudioSources,
} from './editor-audio-sources.ts';
import { setAudioSourcesReader } from './editor-codemirror.ts';

/** The inline sources' tooltip: `zoom follows bass, mid (motion)`. */
function describeAudioSources(fields: FieldAudio[]): string {
  return `${fields
    .map(
      ({ field, audio, channel }) =>
        `${field} follows ${audio.join(', ')}${channel ? ` (${channel})` : ''}`,
    )
    .join('; ')}, through the equations on stage.`;
}

export class AudioTags {
  /** The dataflow the code's inline sources were last read from. */
  private painted: PresetDataflow | null = null;
  /** A preset just loaded: once its sources are known, scroll the code to
   * the first line that has some, unless the visitor got there first. */
  private revealPending = false;
  private revealObserver: ResizeObserver | null = null;

  constructor(private readonly editor: EditorView) {}

  presetLoaded() {
    this.revealPending = true;
  }

  /** The visitor has a place in the code; do not move them off it. */
  cancelReveal() {
    this.revealPending = false;
  }

  /** Replacing the whole buffer deletes every tag; read them again even when
   * the compile on stage is the one they came from. */
  documentReplaced() {
    this.painted = null;
  }

  dispose() {
    this.revealObserver?.disconnect();
    this.revealObserver = null;
  }

  /** Puts the driving sounds on the code's lines, from the same dataflow the
   * Tune chips read, and on a fresh preset scrolls the first of them into
   * view: the code opens on line 1, and the first-run preset's equations
   * start at line 208. */
  update(dataflow: PresetDataflow | null): void {
    if (dataflow !== this.painted) {
      this.painted = dataflow;
      this.editor.dispatch({
        effects: setAudioSourcesReader.of(
          dataflow
            ? (doc) =>
                audioSourcesByLine(doc, dataflow).map(({ line, fields }) => ({
                  line,
                  text: formatAudioSources(fields),
                  title: describeAudioSources(fields),
                }))
            : null,
        ),
      });
    }
    if (!this.revealPending || !dataflow) return;
    const first = audioSourcesByLine(
      this.editor.state.doc.toString(),
      dataflow,
    )[0];
    if (!first) {
      this.revealPending = false;
      return;
    }
    const scroller = this.editor.scrollDOM;
    const reveal = () => {
      // The visitor may have clicked into the code, or a preset load may
      // have replaced it, while this waited for layout.
      if (!this.revealPending || first.line > this.editor.state.doc.lines)
        return;
      this.revealPending = false;
      this.editor.dispatch({
        effects: EditorView.scrollIntoView(
          this.editor.state.doc.line(first.line).from,
          { y: 'start' },
        ),
      });
    };
    // The first compile can arrive before the panel has its height: the code
    // is then as tall as the document, there is nothing to scroll, and an
    // immediate scroll was lost. Wait until the code scrolls.
    if (
      scroller.scrollHeight > scroller.clientHeight ||
      typeof ResizeObserver === 'undefined'
    ) {
      reveal();
      return;
    }
    this.revealObserver?.disconnect();
    const observer = new ResizeObserver(() => {
      if (scroller.scrollHeight <= scroller.clientHeight) return;
      observer.disconnect();
      this.revealObserver = null;
      reveal();
    });
    this.revealObserver = observer;
    observer.observe(scroller);
  }
}
