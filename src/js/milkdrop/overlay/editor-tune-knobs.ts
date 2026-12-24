/**
 * Tune's "Preset parameters": faders for the constants a preset's author set
 * once in per_frame_init, found in the code by preset-knobs.ts.
 */
import { findPresetKnobs, formatKnobValue } from '../preset-knobs.ts';
import {
  type DescribedKnob,
  describePresetKnobs,
  knobInputRange,
  knobInputValue,
  knobValueFromInput,
} from '../reference-experiences.ts';
import { createSubhead } from './editor-elements.ts';
import type { EditorPaneHost } from './editor-pane-host.ts';

export class PresetKnobs {
  /** Empty, and hidden, for a preset without any. */
  readonly element: HTMLElement;
  private signature = '';
  private readonly inputs = new Map<
    string,
    { input: HTMLInputElement; display: HTMLElement }
  >();

  constructor(
    private readonly host: EditorPaneHost,
    private readonly options: {
      onLiveFieldChange?: (key: string, value: number) => void;
      /** The parameter's line was rewritten; queue it for the stage. */
      onWritten: () => void;
    },
  ) {
    this.element = document.createElement('section');
    this.element.className = 'stims-editor__section';
    this.element.dataset.section = 'knobs';
    this.element.setAttribute('aria-label', 'Preset parameters');
    this.element.hidden = true;
  }

  /**
   * Sliders for the preset's own parameters: constants set once in
   * per_frame_init and only read afterwards (see preset-knobs.ts). Rebuilt
   * only when the set of parameters changes, so a drag is never torn down
   * by the recompile it causes.
   */
  update(source: string, presetId: string | null) {
    const wrap = this.element;
    // A reference experience declares its controls' labels and bounds.
    const knobs = describePresetKnobs(presetId, findPresetKnobs(source));
    // The preset id keys it too: declared labels and bounds follow it.
    const signature = `${presetId}:${knobs
      .map((k) => `${k.name}@${k.line}`)
      .join('|')}`;
    if (signature === this.signature) {
      for (const knob of knobs) {
        const entry = this.inputs.get(knob.name);
        if (!entry || entry.input === document.activeElement) continue;
        entry.input.value = String(knobInputValue(knob, knob.value));
        entry.input.setAttribute('aria-valuetext', formatKnobValue(knob.value));
        entry.display.textContent = formatKnobValue(knob.value);
      }
      return;
    }
    this.signature = signature;
    this.inputs.clear();
    wrap.replaceChildren();
    wrap.hidden = knobs.length === 0;
    if (knobs.length === 0) return;

    const heading = createSubhead('Preset parameters');
    heading.title =
      'Values this preset sets once in per_frame_init and only reads afterwards. Moving one rewrites that line.';
    wrap.appendChild(heading);
    for (const knob of knobs) wrap.appendChild(this.renderKnob(knob));
  }

  private renderKnob(knob: DescribedKnob): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__slider';
    row.dataset.knob = knob.name;
    const label = document.createElement('label');
    label.className = 'stims-editor__slider-label';
    label.textContent = knob.label ?? knob.name;
    label.title = knob.description
      ? `${knob.description} (${knob.unit}; ${knob.name}, line ${knob.line})`
      : `per_frame_init, line ${knob.line}`;
    const display = document.createElement('span');
    display.className = 'stims-editor__slider-value';
    display.textContent = formatKnobValue(knob.value);
    const controls = document.createElement('div');
    controls.className = 'stims-editor__slider-row';
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'stims-editor__slider-input';
    // A declared response curve maps the fader's travel, so a log control
    // gives equal travel to equal ratios (its midpoint is the geometric mean).
    const range = knobInputRange(knob);
    input.min = String(range.min);
    input.max = String(range.max);
    input.step = String(range.step);
    input.value = String(knobInputValue(knob, knob.value));
    input.setAttribute('aria-valuetext', formatKnobValue(knob.value));
    input.setAttribute(
      'aria-label',
      `Preset parameter ${knob.label ?? knob.name}`,
    );
    input.addEventListener('input', () => {
      const value = Number(
        formatKnobValue(
          knobValueFromInput(knob, Number.parseFloat(input.value)),
        ),
      );
      display.textContent = formatKnobValue(value);
      input.setAttribute('aria-valuetext', formatKnobValue(value));
      this.options.onLiveFieldChange?.(knob.name, value);
      this.writeKnob(knob.name, value);
    });
    controls.appendChild(input);
    // Same shape as every other Tune row: label and value on one line, the
    // fader under them.
    const head = document.createElement('div');
    head.className = 'stims-editor__control-head';
    head.append(label, display);
    row.append(head, controls);
    this.inputs.set(knob.name, { input, display });
    return row;
  }

  /** Rewrite one parameter's literal, found fresh in the current buffer. */
  private writeKnob(name: string, value: number) {
    const doc = this.host.editor.state.doc;
    const knob = findPresetKnobs(doc.toString()).find((k) => k.name === name);
    if (!knob || knob.line > doc.lines) return;
    const line = doc.line(knob.line);
    this.host.editor.dispatch({
      changes: {
        from: line.from + knob.from,
        to: line.from + knob.to,
        insert: formatKnobValue(value),
      },
      scrollIntoView: false,
    });
    // Same commit path as every other Tune control: mark the draft queued,
    // repaint, and flush to the engine at the control rate rather than the
    // typing debounce, so a drag recompiles steadily instead of in bursts.
    this.options.onWritten();
  }
}
