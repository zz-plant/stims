/**
 * Tune's audio modulation: a signal, a mode and a depth under each fader,
 * written as the field's per-frame equation.
 */
import type { ScalarControlConfig } from '../preset-controls.ts';
import {
  MODULATION_SOURCES,
  type Modulation,
  type ModulationMode,
  type ModulationSource,
  readModulation,
  writeModulation,
} from '../preset-modulation.ts';
import type { TuneControlHost } from './editor-tune-host.ts';

export class ModulationControls {
  private readonly rows = new Map<
    string,
    {
      row: HTMLElement;
      sourceSelect: HTMLSelectElement;
      modeButton: HTMLButtonElement;
      depth: HTMLInputElement;
      readout: HTMLSpanElement;
      config: ScalarControlConfig;
    }
  >();

  constructor(private readonly host: TuneControlHost) {}

  /**
   * The modulation control, folded under each scalar row.
   *
   * On a per-frame-heavy preset most of these fields are not literals — the
   * fader above writes a value the next frame discards, which is what the
   * `eq` chip reports. This is the control that actually reaches them: pick a
   * signal and a depth and it writes the `per_frame_` equation, leaving the
   * fader's value as the base the modulation swings around.
   */
  render(s: ScalarControlConfig): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__mod';

    const sourceSelect = document.createElement('select');
    sourceSelect.className = 'stims-editor__mod-select';
    sourceSelect.setAttribute('aria-label', `${s.label} modulation source`);
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'No modulation';
    sourceSelect.appendChild(none);
    for (const source of MODULATION_SOURCES) {
      const option = document.createElement('option');
      option.value = source.key;
      option.textContent = source.label;
      option.title = source.hint;
      // Option titles never show in most pickers; keep the hint in the
      // accessible name instead.
      option.setAttribute('aria-label', `${source.label}. ${source.hint}`);
      sourceSelect.appendChild(option);
    }

    const modeButton = document.createElement('button');
    modeButton.type = 'button';
    modeButton.className = 'stims-editor__mod-mode';
    // The glyph ('+' / '×') means nothing on its own; updateFromDoc
    // keeps this name in sync with the current mode.
    modeButton.setAttribute('aria-label', `${s.label} modulation mode`);

    const depth = document.createElement('input');
    depth.type = 'range';
    depth.className = 'stims-editor__slider-input';
    depth.min = '-1';
    depth.max = '1';
    depth.step = '0.01';
    depth.setAttribute('aria-label', `${s.label} modulation depth`);

    const readout = document.createElement('span');
    readout.className = 'stims-editor__mod-readout';

    const state = () =>
      readModulation(this.host.editor.state.doc.toString(), s.key);

    const commit = (next: Modulation | null) => {
      const doc = this.host.editor.state.doc.toString();
      const updated = writeModulation(doc, s.key, next);
      if (updated === doc) return;
      this.host.replaceDoc(updated);
    };

    const currentModulation = (): Modulation => {
      const now = state();
      if (now.kind === 'modulated') return now.modulation;
      return {
        // A new modulation swings around whatever the fader currently says,
        // so switching one on does not jump the value.
        base: this.host.readField(s.key) ?? s.defaultValue,
        depth: s.scale === 'ratio' ? 0.2 : 0.1,
        mode: s.scale === 'ratio' ? 'multiply' : 'add',
        source: 'bass_att',
      };
    };

    sourceSelect.addEventListener('change', () => {
      const value = sourceSelect.value;
      if (!value) {
        commit(null);
      } else {
        commit({
          ...currentModulation(),
          source: value as ModulationSource,
        });
      }
      this.updateFromDoc();
    });

    modeButton.addEventListener('click', () => {
      const now = state();
      if (now.kind !== 'modulated') return;
      const mode: ModulationMode =
        now.modulation.mode === 'add' ? 'multiply' : 'add';
      commit({ ...now.modulation, mode });
      this.updateFromDoc();
    });

    depth.addEventListener('input', () => {
      const now = state();
      if (now.kind !== 'modulated') return;
      commit({
        ...now.modulation,
        depth: Number.parseFloat(depth.value),
      });
    });

    row.append(sourceSelect, modeButton, depth, readout);
    this.rows.set(s.key, {
      row,
      sourceSelect,
      modeButton,
      depth,
      readout,
      config: s,
    });
    return row;
  }

  updateFromDoc(): void {
    const doc = this.host.editor.state.doc.toString();
    this.rows.forEach((item, key) => {
      const state = readModulation(doc, key);

      if (state.kind === 'custom') {
        // The preset wrote something richer than this control can express.
        // Offering to "edit" it would mean silently replacing their code, so
        // the row steps aside and points at the line instead.
        item.row.dataset.state = 'custom';
        item.sourceSelect.disabled = true;
        item.modeButton.disabled = true;
        item.depth.disabled = true;
        item.sourceSelect.value = '';
        item.readout.textContent = 'hand-written equation';
        item.readout.title = `Line ${state.line}: ${state.text}`;
        return;
      }

      item.sourceSelect.disabled = false;
      if (state.kind === 'none') {
        item.row.dataset.state = 'none';
        item.sourceSelect.value = '';
        item.modeButton.disabled = true;
        item.depth.disabled = true;
        item.modeButton.textContent = '+';
        item.readout.textContent = '';
        item.readout.title = '';
        return;
      }

      const { modulation } = state;
      item.row.dataset.state = 'on';
      item.sourceSelect.value = modulation.source;
      item.modeButton.disabled = false;
      item.depth.disabled = false;
      if (document.activeElement !== item.depth) {
        item.depth.value = String(modulation.depth);
      }
      item.modeButton.textContent = modulation.mode === 'add' ? '+' : '×';
      const modeHint =
        modulation.mode === 'add'
          ? 'Added to the base value. Click for multiply.'
          : 'Scales the base value. Click for add.';
      item.modeButton.title = modeHint;
      item.modeButton.setAttribute(
        'aria-label',
        `${item.config.label} modulation mode: ${
          modulation.mode === 'add' ? 'add' : 'multiply'
        }. ${modeHint}`,
      );
      item.readout.textContent = `${modulation.depth >= 0 ? '+' : ''}${modulation.depth.toFixed(2)}`;
      item.readout.title = `${item.config.label} = ${modulation.base} ${
        modulation.mode === 'add' ? '+' : '×'
      } ${modulation.depth} × ${modulation.source}`;
    });
  }
}
