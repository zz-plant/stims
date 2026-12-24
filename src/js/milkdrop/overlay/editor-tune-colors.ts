/**
 * Tune's colour swatches: three channels, and an alpha where the field has
 * one, as a single control.
 */
import {
  type ColorGroupConfig,
  channelsToHex,
  clamp01,
  hexToChannels,
} from '../preset-controls.ts';
import {
  createLiveHint,
  liveHintForFields,
  type TuneControlHost,
} from './editor-tune-host.ts';

export class ColorControls {
  private readonly inputs = new Map<
    string,
    {
      group: ColorGroupConfig;
      swatch: HTMLInputElement;
      hexLabel: HTMLSpanElement;
      alphaInput: HTMLInputElement | null;
      liveHint: HTMLDivElement;
    }
  >();

  constructor(private readonly host: TuneControlHost) {}

  remove(label: string) {
    this.inputs.delete(label);
  }

  refreshLiveHints(doc: string) {
    this.inputs.forEach((item) => {
      const keys = [...item.group.rgb];
      if (item.group.alpha) keys.push(item.group.alpha.key);
      const active =
        document.activeElement === item.swatch ||
        document.activeElement === item.alphaInput;
      if (!active) {
        item.liveHint.hidden = true;
        item.liveHint.textContent = '';
        return;
      }
      item.liveHint.textContent = liveHintForFields(doc, keys);
      item.liveHint.hidden = item.liveHint.textContent === '';
    });
  }

  /**
   * One colour group. MilkDrop stores every colour as separate 0..1 scalars,
   * so a preset's palette arrives as ~21 unrelated numbers; editing them as
   * faders means guessing what (0.65, 0.20, 0.90) looks like and moving three
   * controls to shift one hue.
   */
  render(group: ColorGroupConfig): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__color';

    const swatch = document.createElement('input');
    swatch.type = 'color';
    swatch.className = 'stims-editor__color-swatch';
    swatch.setAttribute('aria-label', `${group.label} color`);
    swatch.title = group.hint;

    const label = document.createElement('label');
    label.className = 'stims-editor__slider-label';
    label.textContent = group.label;

    const hexLabel = document.createElement('span');
    hexLabel.className = 'stims-editor__color-hex';

    // Alpha rides with the colour rather than sitting rows away as its own
    // fader: for four of these six groups alpha defaults to 0, so the swatch
    // alone would be a colour you cannot see and cannot explain.
    let alphaInput: HTMLInputElement | null = null;
    const controls = document.createElement('div');
    controls.className = 'stims-editor__color-controls';
    controls.appendChild(swatch);

    if (group.alpha) {
      const alpha = group.alpha;
      alphaInput = document.createElement('input');
      alphaInput.type = 'range';
      alphaInput.min = '0';
      alphaInput.max = '1';
      alphaInput.step = '0.01';
      alphaInput.className = 'stims-editor__slider-input';
      alphaInput.setAttribute('aria-label', `${group.label} alpha`);
      alphaInput.addEventListener('input', () => {
        const next = Number.parseFloat(alphaInput?.value ?? '0');
        this.host.onLiveFieldChange?.(alpha.key, next);
        this.host.writeFields({ [alpha.key]: next });
        this.updateHexLabel(group);
      });
      controls.appendChild(alphaInput);
    }

    swatch.addEventListener('input', () => {
      const [r, g, b] = hexToChannels(swatch.value);
      this.host.onLiveFieldChange?.(group.rgb[0], r);
      this.host.onLiveFieldChange?.(group.rgb[1], g);
      this.host.onLiveFieldChange?.(group.rgb[2], b);
      this.host.writeFields({
        [group.rgb[0]]: r,
        [group.rgb[1]]: g,
        [group.rgb[2]]: b,
      });
      this.updateHexLabel(group);
    });

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.className = 'stims-editor__slider-btn';
    resetButton.textContent = '↺';
    resetButton.setAttribute('aria-label', `Reset ${group.label} color`);
    resetButton.title = 'Reset to the MilkDrop default';
    resetButton.addEventListener('click', () => {
      const updates: Record<string, number> = {
        [group.rgb[0]]: group.defaultRgb[0],
        [group.rgb[1]]: group.defaultRgb[1],
        [group.rgb[2]]: group.defaultRgb[2],
      };
      if (group.alpha) {
        updates[group.alpha.key] = group.alpha.defaultValue;
      }
      this.host.writeFields(updates);
      this.updateFromDoc();
    });
    controls.appendChild(resetButton);

    const keys = [...group.rgb];
    if (group.alpha) keys.push(group.alpha.key);

    const head = document.createElement('div');
    head.className = 'stims-editor__control-head';
    head.append(label, this.host.createStateChip(keys, group.label), hexLabel);

    row.append(head, controls);

    const liveHint = createLiveHint();

    this.inputs.set(group.label, {
      group,
      swatch,
      hexLabel,
      alphaInput,
      liveHint,
    });
    swatch.addEventListener('focus', () => this.host.refreshLiveHints());
    alphaInput?.addEventListener('focus', () => this.host.refreshLiveHints());
    const clearColorHint = () => {
      liveHint.hidden = true;
      liveHint.textContent = '';
    };
    swatch.addEventListener('blur', clearColorHint);
    alphaInput?.addEventListener('blur', clearColorHint);
    row.append(liveHint);
    return row;
  }

  private readChannels(group: ColorGroupConfig): {
    rgb: [number, number, number];
    alpha: number | null;
  } {
    const rgb = group.rgb.map((key, index) => {
      const value = this.host.readField(key);
      return value === null ? group.defaultRgb[index] : value;
    }) as [number, number, number];
    const alpha = group.alpha
      ? (this.host.readField(group.alpha.key) ?? group.alpha.defaultValue)
      : null;
    return { rgb, alpha };
  }

  private updateHexLabel(group: ColorGroupConfig): void {
    const item = this.inputs.get(group.label);
    if (!item) return;
    const { rgb, alpha } = this.readChannels(group);
    item.hexLabel.textContent =
      alpha === null
        ? channelsToHex(rgb)
        : `${channelsToHex(rgb)} · ${alpha.toFixed(2)}`;
  }

  updateFromDoc(): void {
    this.inputs.forEach((item) => {
      const active = document.activeElement;
      if (active === item.swatch || active === item.alphaInput) {
        return;
      }
      const { rgb, alpha } = this.readChannels(item.group);
      item.swatch.value = channelsToHex(rgb);
      if (item.alphaInput && alpha !== null) {
        item.alphaInput.value = String(clamp01(alpha));
      }
      this.updateHexLabel(item.group);
    });
  }
}
