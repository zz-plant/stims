/**
 * Tune's faders: one per numeric field, with its reset, its MIDI map button
 * and the tick that shows the value the last frame used.
 */
import { isFieldShadowedByEquations } from 'milkdrop-toolchain/src/formatter.ts';
import {
  frameValueName,
  type PresetDataflow,
} from 'milkdrop-toolchain/src/preset-dataflow.ts';
import { webMidiService } from '../../core/services/webmidi-controller.ts';
import {
  formatControlValue,
  positionToValue,
  type ScalarControlConfig,
  valueToPosition,
} from '../preset-controls.ts';
import { subscribeVariables } from '../variable-probe.ts';
import {
  createLiveHint,
  liveHintForFields,
  type TuneControlHost,
} from './editor-tune-host.ts';
import type { ModulationControls } from './editor-tune-modulation.ts';

export class ScalarControls {
  private readonly inputs = new Map<
    string,
    {
      input: HTMLInputElement;
      display: HTMLSpanElement;
      defaultValue: number;
      learnButton: HTMLButtonElement;
      liveHint: HTMLDivElement;
      liveTick: HTMLSpanElement;
      config: ScalarControlConfig;
    }
  >();
  /** Faders whose tick follows the frame, keyed to the name the VM keeps
   * that field's value under. */
  private readonly liveTickNames = new Map<string, string>();
  private disposeLiveFeed: (() => void) | null = null;
  // The slider whose "learn" button is currently armed, waiting for the
  // next CC from any device — mirrors webMidiService.getLearnTarget() but
  // scoped to "was it *this* editor's UI that armed it", so a learn
  // started from the Performance hardware panel doesn't light up a slider.
  private learningKey: string | null = null;

  constructor(
    private readonly host: TuneControlHost,
    private readonly modulation: ModulationControls,
    private readonly onLearnChange: () => void,
  ) {}

  remove(key: string) {
    this.inputs.delete(key);
  }

  /** A device sent something: stop listening once the map is made. */
  settleLearn() {
    if (this.learningKey && webMidiService.getLearnTarget() === null) {
      this.learningKey = null;
    }
  }

  refreshLearnButtons() {
    this.inputs.forEach((item, key) => {
      const armed = this.learningKey === key;
      item.learnButton.dataset.armed = armed ? 'true' : 'false';
      item.learnButton.setAttribute('aria-pressed', String(armed));
      item.learnButton.title = armed
        ? `Listening… move a knob or fader to map it to ${key}.`
        : `Map ${key} to a MIDI control: click, then move a knob or fader.`;
    });
  }

  refreshLiveHints(doc: string) {
    this.inputs.forEach((item) => {
      const active = document.activeElement === item.input;
      item.liveHint.textContent = active
        ? liveHintForFields(doc, [item.config.key])
        : '';
      item.liveHint.hidden = !active || item.liveHint.textContent === '';
    });
  }

  /**
   * One scalar row: fader on its declared scale, live value in that scale's
   * own units, MIDI-learn, reset, and a modulation control that writes the
   * per_frame equation when a fader alone cannot reach the field.
   */
  render(
    s: ScalarControlConfig,
    {
      perFrameField = true,
    }: {
      /** MIDI-learn and modulation drive a per-frame value, which only a
       * built-in field has; a custom wave or shape field has neither. */
      perFrameField?: boolean;
    } = {},
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__slider';

    const label = document.createElement('label');
    label.className = 'stims-editor__slider-label';
    label.textContent = s.label;
    label.title = s.hint ?? `Double-click to reset ${s.label}`;

    const valDisplay = document.createElement('span');
    valDisplay.className = 'stims-editor__slider-value';

    const controls = document.createElement('div');
    controls.className = 'stims-editor__slider-row';

    // The input always spans 0..1; the scale maps that onto the field. Giving
    // the input the field's own min/max would put the value back on a linear
    // track and undo the whole point.
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.001';
    input.className = 'stims-editor__slider-input';
    input.dataset.scale = s.scale;
    // The label's title hint is hover-only; fold it into the fader's name.
    input.setAttribute(
      'aria-label',
      s.hint ? `${s.label}. ${s.hint}` : s.label,
    );

    const applyValue = (value: number) => {
      input.value = String(valueToPosition(value, s));
      valDisplay.textContent = formatControlValue(value, s);
      input.setAttribute('aria-valuetext', formatControlValue(value, s));
    };

    const resetToDefault = () => {
      this.host.writeFields({ [s.key]: s.defaultValue });
      applyValue(s.defaultValue);
    };
    label.addEventListener('dblclick', resetToDefault);

    applyValue(this.host.readField(s.key) ?? s.defaultValue);

    input.addEventListener('input', () => {
      let value = positionToValue(Number.parseFloat(input.value), s);
      // Snap to the neutral value near the detent. Without it a ratio control
      // can only reach exactly 1.0 by luck, and "no change" is the single
      // most useful position on the track.
      if (s.neutral !== undefined) {
        const neutralPos = valueToPosition(s.neutral, s);
        if (Math.abs(Number.parseFloat(input.value) - neutralPos) < 0.012) {
          value = s.neutral;
        }
      }
      const quantised = Number(
        (Math.round(value / s.step) * s.step).toFixed(6),
      );
      valDisplay.textContent = formatControlValue(quantised, s);
      // Live first: the running VM reflects the drag immediately. The doc
      // write below still recompiles so the value persists into the source.
      this.host.onLiveFieldChange?.(s.key, quantised);
      this.host.writeFields({ [s.key]: quantised });
    });

    const learnButton = document.createElement('button');
    learnButton.type = 'button';
    learnButton.className = 'stims-editor__slider-btn';
    learnButton.textContent = '⏺';
    learnButton.setAttribute('aria-label', `Map ${s.label} to a MIDI control`);
    learnButton.setAttribute('aria-pressed', 'false');
    learnButton.title = `Map ${s.label} to a MIDI control: click, then move a knob or fader.`;
    learnButton.addEventListener('click', () => this.toggleLearn(s.key));

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'stims-editor__slider-btn';
    resetButton.textContent = '↺';
    resetButton.setAttribute('aria-label', `Reset ${s.label} to default`);
    resetButton.title = `Reset to ${s.defaultValue}`;
    resetButton.addEventListener('click', resetToDefault);

    // Where the preset's own equations put the field on the last frame, on
    // the fader's track. The fader holds the base value; on a field the
    // per-frame code recomputes, that is what the equation starts from or
    // throws away, and this tick is what was drawn.
    const track = document.createElement('div');
    track.className = 'stims-editor__slider-track';
    const liveTick = document.createElement('span');
    liveTick.className = 'stims-editor__live-tick';
    liveTick.hidden = true;
    liveTick.setAttribute('aria-hidden', 'true');
    track.append(input, liveTick);

    controls.append(
      track,
      ...(perFrameField ? [learnButton] : []),
      resetButton,
    );

    const liveHint = createLiveHint();

    this.inputs.set(s.key, {
      input,
      display: valDisplay,
      defaultValue: s.defaultValue,
      learnButton,
      liveHint,
      liveTick,
      config: s,
    });

    // Shown only while the handle is held: the readout is moving and the
    // stage may not be, and the permanent chip is too easy to miss mid-drag.
    input.addEventListener('focus', () => this.host.refreshLiveHints());
    input.addEventListener('blur', () => {
      liveHint.hidden = true;
      liveHint.textContent = '';
    });

    const head = document.createElement('div');
    head.className = 'stims-editor__control-head';
    head.append(label, this.host.createStateChip([s.key], s.label), valDisplay);

    row.append(
      head,
      controls,
      liveHint,
      ...(perFrameField ? [this.modulation.render(s)] : []),
    );
    return row;
  }

  updateFromDoc() {
    this.inputs.forEach((item, key) => {
      if (document.activeElement === item.input) {
        return;
      }
      const val = this.host.readField(key) ?? item.defaultValue;
      item.input.value = String(valueToPosition(val, item.config));
      item.display.textContent = formatControlValue(val, item.config);
      item.input.setAttribute(
        'aria-valuetext',
        formatControlValue(val, item.config),
      );
    });
  }

  private toggleLearn(key: string): void {
    if (this.learningKey === key) {
      webMidiService.cancelLearn();
      this.learningKey = null;
    } else {
      webMidiService.beginLearn(key);
      this.learningKey = key;
    }
    this.onLearnChange();
  }

  /**
   * Which faders show the value the frame used: a field the per-frame code
   * recomputes, so one number per frame is what was drawn. A field per-pixel
   * code varies across the mesh has no single number to show. The feed from
   * the running preset is subscribed only while one of those faders is on
   * screen, so a closed dock or another tab costs nothing.
   */
  refreshLiveTicks(
    doc: string,
    dataflow: PresetDataflow | null,
    visible: boolean,
  ) {
    this.liveTickNames.clear();
    this.inputs.forEach((item, key) => {
      const name =
        dataflow && isFieldShadowedByEquations(doc, key)
          ? frameValueName(dataflow, key)
          : null;
      if (name) this.liveTickNames.set(key, name);
      else item.liveTick.hidden = true;
    });
    const wanted = visible && this.liveTickNames.size > 0;
    if (wanted && !this.disposeLiveFeed) {
      this.disposeLiveFeed = subscribeVariables((variables) =>
        this.paintLiveTicks(variables),
      );
    } else if (!wanted && this.disposeLiveFeed) {
      this.stopLiveFeed();
    }
  }

  private paintLiveTicks(variables: Readonly<Record<string, number>>) {
    this.liveTickNames.forEach((name, key) => {
      const item = this.inputs.get(key);
      if (!item) return;
      const value = variables[name];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        item.liveTick.hidden = true;
        return;
      }
      item.liveTick.hidden = false;
      item.liveTick.style.setProperty(
        '--live-position',
        String(valueToPosition(value, item.config)),
      );
    });
  }

  stopLiveFeed() {
    this.disposeLiveFeed?.();
    this.disposeLiveFeed = null;
    this.inputs.forEach((item) => {
      item.liveTick.hidden = true;
    });
  }
}
