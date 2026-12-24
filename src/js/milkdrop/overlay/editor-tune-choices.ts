/**
 * Tune's switches, and the button rows for fields that pick one of a set.
 */
import type {
  EnumControlConfig,
  ToggleControlConfig,
} from '../preset-controls.ts';
import type { TuneControlHost } from './editor-tune-host.ts';

export class ToggleControls {
  private readonly inputs = new Map<
    string,
    { button: HTMLButtonElement; config: ToggleControlConfig }
  >();

  constructor(private readonly host: TuneControlHost) {}

  remove(key: string) {
    this.inputs.delete(key);
  }

  /**
   * One boolean field. The format stores these as floats, so they arrived
   * here as faders you had to drag to 1.000 to switch on.
   */
  render(toggle: ToggleControlConfig): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stims-editor__toggle';
    button.textContent = toggle.label;
    button.title = toggle.hint;
    // The hint is part of the accessible name, not just a hover tooltip.
    button.setAttribute('aria-label', `${toggle.label}. ${toggle.hint}`);
    button.setAttribute('role', 'switch');

    button.addEventListener('click', () => {
      const current = this.host.readField(toggle.key);
      const on = (current ?? toggle.defaultValue) >= 0.5;
      this.host.writeFields({ [toggle.key]: on ? 0 : 1 });
      this.updateFromDoc();
    });

    this.inputs.set(toggle.key, { button, config: toggle });

    // The chip belongs on the switch itself: one the preset overwrites every
    // frame looks identical to one that works.
    const wrap = document.createElement('div');
    wrap.className = 'stims-editor__toggle-wrap';
    wrap.append(button, this.host.createStateChip([toggle.key], toggle.label));
    return wrap;
  }

  updateFromDoc(): void {
    this.inputs.forEach((item, key) => {
      const value = this.host.readField(key) ?? item.config.defaultValue;
      const on = value >= 0.5;
      item.button.dataset.on = on ? 'true' : 'false';
      item.button.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
}

export class EnumControls {
  private readonly inputs = new Map<
    string,
    { buttons: HTMLButtonElement[]; config: EnumControlConfig }
  >();

  constructor(private readonly host: TuneControlHost) {}

  /**
   * A small-integer field that picks one of a fixed set. "Wave mode: 5" is
   * not a number you can reason about, and as a fader it was a value you
   * scrubbed past looking for the shape you wanted.
   */
  render(config: EnumControlConfig): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__enum';

    const label = document.createElement('span');
    label.className = 'stims-editor__slider-label';
    label.textContent = config.label;
    label.title = config.hint;

    const head = document.createElement('div');
    head.className = 'stims-editor__control-head';
    head.append(label, this.host.createStateChip([config.key], config.label));

    const bank = document.createElement('div');
    bank.className = 'stims-editor__segmented';
    bank.setAttribute('role', 'radiogroup');
    // The hint used to live only in the label's title, i.e. hover-only;
    // folding it into the group name gives everyone the same information.
    bank.setAttribute(
      'aria-label',
      config.hint ? `${config.label}. ${config.hint}` : config.label,
    );

    const defaultValue = Math.round(config.defaultValue);
    const buttons: HTMLButtonElement[] = [];
    for (const option of config.options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'stims-editor__segment';
      button.textContent = option.label;
      if (option.hint) {
        button.title = option.hint;
        // Per-option hints were hover-only too.
        button.setAttribute('aria-label', `${option.label}. ${option.hint}`);
      } else {
        button.title = `${config.label}: ${option.label}`;
      }
      button.setAttribute('role', 'radio');
      button.setAttribute(
        'aria-checked',
        String(option.value === defaultValue),
      );
      button.addEventListener('click', () => {
        this.host.writeFields({ [config.key]: option.value });
        this.updateFromDoc();
      });
      buttons.push(button);
      bank.appendChild(button);
    }
    // Roving tabindex: the checked radio (or the first, when the default
    // matches no option) is the group's single Tab stop; updateFromDoc
    // keeps this in sync with the doc afterwards.
    const checkedIndex = config.options.findIndex(
      (option) => option.value === defaultValue,
    );
    buttons.forEach((button, index) => {
      button.tabIndex = index === Math.max(checkedIndex, 0) ? 0 : -1;
    });

    // Radio-group arrow keys: moving focus also selects, per the ARIA
    // pattern (and matching how native radios behave).
    bank.addEventListener('keydown', (event) => {
      const current = buttons.indexOf(event.target as HTMLButtonElement);
      if (current === -1) return;
      let next: number;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowDown':
          next = (current + 1) % buttons.length;
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
          next = (current - 1 + buttons.length) % buttons.length;
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = buttons.length - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.host.writeFields({ [config.key]: config.options[next].value });
      this.updateFromDoc();
      buttons[next].focus();
    });

    this.inputs.set(config.key, { buttons, config });
    row.append(head, bank);
    return row;
  }

  updateFromDoc(): void {
    this.inputs.forEach((item, key) => {
      const value = Math.round(
        this.host.readField(key) ?? item.config.defaultValue,
      );
      const selectedIndex = item.config.options.findIndex(
        (option) => option.value === value,
      );
      item.config.options.forEach((option, index) => {
        const selected = option.value === value;
        item.buttons[index].dataset.on = selected ? 'true' : 'false';
        item.buttons[index].setAttribute(
          'aria-checked',
          selected ? 'true' : 'false',
        );
        // Keep the roving tab stop on the checked radio; if the doc holds a
        // value outside the enum, fall back to the first option so the
        // group stays Tab-reachable.
        item.buttons[index].tabIndex =
          index === Math.max(selectedIndex, 0) ? 0 : -1;
      });
    });
  }
}
