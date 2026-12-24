/**
 * Tune's two-handled ranges, for field pairs that are two ends of one thing.
 */
import type { RangeControlConfig } from '../preset-controls.ts';
import {
  createLiveHint,
  liveHintForFields,
  type TuneControlHost,
} from './editor-tune-host.ts';

export class RangeControls {
  private readonly inputs = new Map<
    string,
    {
      minInput: HTMLInputElement;
      maxInput: HTMLInputElement;
      readout: HTMLSpanElement;
      liveHint: HTMLDivElement;
      config: RangeControlConfig;
    }
  >();

  constructor(private readonly host: TuneControlHost) {}

  refreshLiveHints(doc: string) {
    this.inputs.forEach((item) => {
      const active =
        document.activeElement === item.minInput ||
        document.activeElement === item.maxInput;
      if (!active) {
        item.liveHint.hidden = true;
        item.liveHint.textContent = '';
        return;
      }
      item.liveHint.textContent = liveHintForFields(doc, [
        item.config.minKey,
        item.config.maxKey,
      ]);
      item.liveHint.hidden = item.liveHint.textContent === '';
    });
  }

  /**
   * A field pair that is two ends of one thing — a blur pass's output range,
   * or the loudness window the wave fades in across. Two faders that only
   * make sense together become one control that shows the span directly.
   */
  render(config: RangeControlConfig): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__range';

    const label = document.createElement('span');
    label.className = 'stims-editor__slider-label';
    label.textContent = config.label;
    label.title = config.hint;

    const readout = document.createElement('span');
    readout.className = 'stims-editor__slider-value';

    const head = document.createElement('div');
    head.className = 'stims-editor__control-head';
    head.append(
      label,
      this.host.createStateChip([config.minKey, config.maxKey], config.label),
      readout,
    );

    // Two overlaid range inputs rather than a custom-drawn track: keyboard
    // support, focus handling and screen-reader semantics come for free, and
    // each handle stays an independently addressable control.
    const track = document.createElement('div');
    track.className = 'stims-editor__range-track';

    const makeHandle = (which: 'min' | 'max') => {
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(config.min);
      input.max = String(config.max);
      input.step = String(config.step);
      input.className = 'stims-editor__range-input';
      input.dataset.handle = which;
      const boundName = `${config.label} ${which === 'min' ? 'lower' : 'upper'} bound`;
      // The pair's hint otherwise lives only in the label's hover title.
      input.setAttribute(
        'aria-label',
        config.hint ? `${boundName}. ${config.hint}` : boundName,
      );
      return input;
    };

    const minInput = makeHandle('min');
    const maxInput = makeHandle('max');

    const commit = () => {
      // The handles may cross while dragging and are sorted on commit, which
      // is far less frustrating than a hard stop that makes the handle you
      // are dragging stick to the other one.
      const low = Math.min(
        Number.parseFloat(minInput.value),
        Number.parseFloat(maxInput.value),
      );
      const high = Math.max(
        Number.parseFloat(minInput.value),
        Number.parseFloat(maxInput.value),
      );
      readout.textContent = `${low.toFixed(2)} – ${high.toFixed(2)}`;
      this.host.onLiveFieldChange?.(config.minKey, low);
      this.host.onLiveFieldChange?.(config.maxKey, high);
      this.host.writeFields({
        [config.minKey]: low,
        [config.maxKey]: high,
      });
    };

    minInput.addEventListener('input', commit);
    maxInput.addEventListener('input', commit);

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'stims-editor__slider-btn';
    resetButton.textContent = '↺';
    resetButton.setAttribute('aria-label', `Reset ${config.label}`);
    resetButton.title = `Reset to ${config.defaultMin} – ${config.defaultMax}`;
    resetButton.addEventListener('click', () => {
      this.host.writeFields({
        [config.minKey]: config.defaultMin,
        [config.maxKey]: config.defaultMax,
      });
      this.updateFromDoc();
    });

    track.append(minInput, maxInput);

    const controls = document.createElement('div');
    controls.className = 'stims-editor__slider-row';
    controls.append(track, resetButton);

    const liveHint = createLiveHint();

    this.inputs.set(config.label, {
      minInput,
      maxInput,
      readout,
      liveHint,
      config,
    });
    minInput.addEventListener('focus', () => this.host.refreshLiveHints());
    maxInput.addEventListener('focus', () => this.host.refreshLiveHints());
    const clearRangeHint = () => {
      liveHint.hidden = true;
      liveHint.textContent = '';
    };
    minInput.addEventListener('blur', clearRangeHint);
    maxInput.addEventListener('blur', clearRangeHint);
    row.append(head, controls, liveHint);
    return row;
  }

  updateFromDoc(): void {
    this.inputs.forEach((item) => {
      const active = document.activeElement;
      if (active === item.minInput || active === item.maxInput) return;
      const low =
        this.host.readField(item.config.minKey) ?? item.config.defaultMin;
      const high =
        this.host.readField(item.config.maxKey) ?? item.config.defaultMax;
      item.minInput.value = String(low);
      item.maxInput.value = String(high);
      item.readout.textContent = `${low.toFixed(2)} – ${high.toFixed(2)}`;
    });
  }
}
