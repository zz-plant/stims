/**
 * The Tune pane: the preset's fields as faders, swatches, switches, modes and
 * ranges, plus the settings of one custom wave or shape. Each kind of control
 * is its own module (editor-tune-*.ts); this one lays them out by subject,
 * says who owns each field, and commits every write the same way.
 */
import type { EditorView } from '@codemirror/view';
import {
  computeMidiGutterInfo,
  findMilkdropEquationLine,
  isFieldShadowedByEquations,
  readMilkdropField,
  upsertMilkdropFields,
} from 'milkdrop-toolchain/src/formatter.ts';
import {
  controlAudio,
  type PresetDataflow,
} from 'milkdrop-toolchain/src/preset-dataflow.ts';
import { webMidiService } from '../../core/services/webmidi-controller.ts';
import {
  COLOR_GROUPS,
  CONTROL_SECTIONS,
  ENUM_CONTROLS,
  RANGE_CONTROLS,
  SCALAR_CONTROLS,
  TOGGLE_CONTROLS,
} from '../preset-controls.ts';
import { parseSlotName, slotControls } from '../slot-controls.ts';
import type { MilkdropEditorSessionState } from '../types';
import { setMidiGutterInfo } from './editor-codemirror.ts';
import { createSubhead } from './editor-elements.ts';
import type { EditorPaneHost } from './editor-pane-host.ts';
import { EnumControls, ToggleControls } from './editor-tune-choices.ts';
import { ColorControls } from './editor-tune-colors.ts';
import type { TuneControlHost } from './editor-tune-host.ts';
import { PresetKnobs } from './editor-tune-knobs.ts';
import { ModulationControls } from './editor-tune-modulation.ts';
import { RangeControls } from './editor-tune-ranges.ts';
import { ScalarControls } from './editor-tune-scalars.ts';

/**
 * The audio signals the equations on stage feed into any of `keys`: [] when
 * none reaches them, null when the analysis has none of them (nothing on
 * stage yet, or the draft has run ahead of the last compile). Read from the
 * dataflow, so a field that follows bass through a q variable says bass.
 */
function audioReaching(
  dataflow: PresetDataflow | null,
  keys: readonly string[],
): string[] | null {
  if (!dataflow) return null;
  const reached = keys
    .map((key) => controlAudio(dataflow, key))
    .filter((audio): audio is string[] => audio !== null);
  return reached.length > 0 ? [...new Set(reached.flat())].sort() : null;
}

export class TunePane implements TuneControlHost {
  readonly element: HTMLElement;
  readonly editor: EditorView;
  readonly onLiveFieldChange?: (key: string, value: number) => void;
  private readonly modulation: ModulationControls;
  private readonly scalars: ScalarControls;
  private readonly toggles: ToggleControls;
  private readonly enums: EnumControls;
  private readonly ranges: RangeControls;
  private readonly colors: ColorControls;
  private readonly knobs: PresetKnobs;
  /** One entry per Tune control: the fields it writes and the chip reporting
   * who currently owns them. */
  private fieldStateCells: Array<{
    chip: HTMLButtonElement;
    keys: string[];
    label: string;
  }> = [];
  /** Which audio reaches each field, from the equations on stage. */
  private dataflow: PresetDataflow | null = null;
  /** Whether the pane is on screen: its tab selected, the dock open. */
  private visible = true;
  /** The custom wave or shape Tune shows controls for (`shape_1`). */
  private tunedSlot: string | null = null;
  private slotWrap: HTMLElement | null = null;
  private slotPicker: HTMLSelectElement | null = null;
  private slotControlsWrap: HTMLElement | null = null;
  private slotSignature = '';
  /** What the shown slot's controls registered, so the next pick can take
   * it back out of the shared control maps. */
  private slotKeys: string[] = [];
  private slotColorLabels: string[] = [];
  private midiTargets: Set<string>;
  private readonly disposeMidiListener: () => void;
  private lastControlFlushAt = 0;
  private controlFlushTimer: number | null = null;
  private filterInput: HTMLInputElement | null = null;
  private drivenToggle: HTMLInputElement | null = null;

  constructor(
    host: EditorPaneHost,
    private readonly options: {
      onLiveFieldChange?: (key: string, value: number) => void;
      /** A control changed the code: mark the draft queued and repaint. */
      onEdited: () => void;
      /** Hands the code to the engine now, without the typing pause. */
      flush: () => void;
      /** Selects the Tune tab. */
      bringForward: () => void;
    },
  ) {
    this.editor = host.editor;
    this.onLiveFieldChange = options.onLiveFieldChange;
    this.modulation = new ModulationControls(this);
    this.scalars = new ScalarControls(this, this.modulation, () =>
      this.refreshControlState(),
    );
    this.toggles = new ToggleControls(this);
    this.enums = new EnumControls(this);
    this.ranges = new RangeControls(this);
    this.colors = new ColorControls(this);
    this.knobs = new PresetKnobs(host, {
      onLiveFieldChange: options.onLiveFieldChange,
      onWritten: () => this.fieldWritten(),
    });
    this.element = this.renderSliders();
    this.midiTargets = webMidiService.getEnabledTargets();
    this.disposeMidiListener = webMidiService.onDevicesChanged(() => {
      this.midiTargets = webMidiService.getEnabledTargets();
      this.scalars.settleLearn();
      this.refreshMidiGutter();
      this.refreshControlState();
    });
    this.refreshControlState();
  }

  /** The code, or the compile on stage, changed: repaint every control. */
  update(
    state: MilkdropEditorSessionState,
    presetId: string | null,
    dataflow: PresetDataflow | null,
  ) {
    this.dataflow = dataflow;
    this.knobs.update(state.source, presetId);
    this.paintSlots(state.latestCompiled ?? state.activeCompiled);
    this.scalars.updateFromDoc();
    this.colors.updateFromDoc();
    this.toggles.updateFromDoc();
    this.enums.updateFromDoc();
    this.ranges.updateFromDoc();
    this.modulation.updateFromDoc();
    this.refreshMidiGutter();
    this.refreshControlState();
  }

  dispose() {
    this.scalars.stopLiveFeed();
    this.disposeMidiListener();
    if (this.controlFlushTimer !== null) {
      window.clearTimeout(this.controlFlushTimer);
      this.controlFlushTimer = null;
    }
  }

  /** Tune went on or off screen: start or stop the ticks' feed. */
  setVisible(visible: boolean) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      this.scalars.stopLiveFeed();
      return;
    }
    this.scalars.refreshLiveTicks(
      this.editor.state.doc.toString(),
      this.dataflow,
      true,
    );
  }

  /** Tune pane. Each row is label + live value on one line, fader and its
   * two controls on the next. In the old 140px column beside the code the
   * label, value, MIDI dot, learn and reset controls all fought for the
   * same line; at full panel width they no longer have to. */
  private renderSliders(): HTMLElement {
    const panel = document.createElement('div');
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Parameter sliders');

    const filterBar = document.createElement('div');
    filterBar.className = 'stims-editor__tune-filter';
    const filterInput = document.createElement('input');
    filterInput.type = 'search';
    filterInput.className = 'stims-editor__tune-filter-input';
    filterInput.placeholder = 'Filter controls';
    filterInput.setAttribute('aria-label', 'Filter Tune controls');
    filterInput.addEventListener('input', () => this.applyFilter());
    const drivenLabel = document.createElement('label');
    drivenLabel.className = 'stims-editor__tune-filter-toggle';
    const drivenToggle = document.createElement('input');
    drivenToggle.type = 'checkbox';
    drivenToggle.addEventListener('change', () => this.applyFilter());
    drivenLabel.append(drivenToggle, ' Driven by audio only');
    filterBar.append(filterInput, drivenLabel);
    panel.appendChild(filterBar);
    this.filterInput = filterInput;
    this.drivenToggle = drivenToggle;

    // Controls lead. With the intro paragraph and the wave-or-shape picker
    // above them, Tune's first control started at the bottom edge of a
    // 1280x720 window and the sounds the chips name sat below the fold
    // (docs/PRODUCT_MOMENTS.md, "Open one up"). The picker now follows the
    // labelled controls it can wait behind, and the teaching copy folds
    // into a disclosure at the bottom.

    // The preset's own parameters: they are what its author meant to be
    // tuned. Empty (and hidden) for presets without any.
    panel.appendChild(this.knobs.element);

    for (const section of CONTROL_SECTIONS) {
      panel.appendChild(this.renderSection(section));
    }

    // One custom wave's or shape's own settings, picked here or from its
    // Outline row. Hidden for presets that have none.
    this.slotWrap = document.createElement('section');
    this.slotWrap.className = 'stims-editor__section stims-editor__slot';
    this.slotWrap.dataset.section = 'slot';
    this.slotWrap.setAttribute('aria-label', 'Custom wave or shape');
    this.slotWrap.hidden = true;
    const pickerRow = document.createElement('label');
    pickerRow.className = 'stims-editor__slot-picker';
    const pickerLabel = document.createElement('span');
    pickerLabel.className = 'stims-editor__slider-label';
    pickerLabel.textContent = 'Wave or shape';
    const picker = document.createElement('select');
    picker.className = 'stims-editor__mod-select';
    picker.addEventListener('change', () =>
      this.tuneSlot(picker.value || null),
    );
    this.slotPicker = picker;
    pickerRow.append(pickerLabel, picker);
    this.slotControlsWrap = document.createElement('div');
    this.slotControlsWrap.className = 'stims-editor__slot-controls';
    this.slotWrap.append(pickerRow, this.slotControlsWrap);
    panel.appendChild(this.slotWrap);

    // The pane's one explanation, folded behind a summary so it costs one
    // row instead of three: what the chips say and where a click on one
    // goes. Still present for whoever opens it; no longer in the way of
    // the controls it explains.
    const hint = document.createElement('details');
    hint.className = 'stims-editor__hint-details';
    const hintSummary = document.createElement('summary');
    hintSummary.textContent = 'How Tune works';
    const hintBody = document.createElement('p');
    hintBody.textContent =
      'Moving a control rewrites the matching line in the draft. The chip beside each control says whether that line sets the value (set) or an equation recomputes it every frame (eq), and which audio bands drive it (eq · bass, mid, treb). midi means a MIDI control or an agent drives it; eq ⚠ means one does, but the equations overwrite it every frame. Click an eq chip to jump to that equation. The ⏺ beside a slider maps it to the next MIDI knob or fader you move; + and × choose whether audio modulation adds to the value or multiplies it.';
    hint.append(hintSummary, hintBody);
    panel.appendChild(hint);

    return panel;
  }

  /**
   * One subject's controls, in whatever forms that subject needs.
   *
   * The pane used to be ordered by widget type — every fader, then every
   * switch, then every mode, then every range, then every colour. That is a
   * taxonomy of controls rather than of the thing being edited, and it split
   * the main wave across four separate places: its mode under Modes, its
   * colour under Colour, its four flags under Switches, and its volume
   * fade-in under Ranges. Ordering by subject puts them back together, and
   * widget type becomes just how each field happens to render.
   */
  private renderSection(
    section: (typeof CONTROL_SECTIONS)[number],
  ): HTMLElement {
    const wrap = document.createElement('section');
    wrap.className = 'stims-editor__section';
    wrap.dataset.section = section.id;
    wrap.setAttribute('aria-label', section.label);

    const heading = createSubhead(section.label);
    heading.title = section.hint;
    wrap.appendChild(heading);

    const enums = ENUM_CONTROLS.filter((c) => c.section === section.id);
    const scalars = SCALAR_CONTROLS.filter((c) => c.section === section.id);
    const colors = COLOR_GROUPS.filter((c) => c.section === section.id);
    const toggles = TOGGLE_CONTROLS.filter((c) => c.section === section.id);
    const ranges = RANGE_CONTROLS.filter((c) => c.section === section.id);

    // Mode first: for the wave it decides what the rest of the section even
    // means, and it is the one control here that is not a quantity.
    for (const config of enums) {
      wrap.appendChild(this.enums.render(config));
    }

    if (colors.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'stims-editor__colors';
      for (const group of colors) {
        grid.appendChild(this.colors.render(group));
      }
      wrap.appendChild(grid);
    }

    if (scalars.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'stims-editor__sliders';
      for (const config of scalars) {
        grid.appendChild(this.scalars.render(config));
      }
      wrap.appendChild(grid);
    }

    for (const config of ranges) {
      wrap.appendChild(this.ranges.render(config));
    }

    // Switches last: they are the cheapest to scan and the least likely to
    // be what someone opened the section for.
    if (toggles.length > 0) {
      const bank = document.createElement('div');
      bank.className = 'stims-editor__toggle-bank';
      for (const config of toggles) {
        bank.appendChild(this.toggles.render(config));
      }
      wrap.appendChild(bank);
    }

    return wrap;
  }

  /**
   * The Tune pane's wave-or-shape picker, one entry per custom wave and shape
   * the preset defines, marked when it is switched off. Rebuilt only when
   * that list changes, so typing does not close an open picker.
   */
  private paintSlots(compiled: MilkdropEditorSessionState['activeCompiled']) {
    const picker = this.slotPicker;
    if (!picker || !this.slotWrap) return;
    const slots = compiled
      ? [
          ...compiled.ir.customWaves.map((wave) => ({
            name: `wave_${wave.index - 1}`,
            on: Number(wave.fields.enabled ?? 0) > 0,
          })),
          ...compiled.ir.customShapes.map((shape) => ({
            name: `shape_${shape.index - 1}`,
            on: Number(shape.fields.enabled ?? 0) > 0,
          })),
        ]
      : [];
    const signature = slots.map((slot) => `${slot.name}:${slot.on}`).join('|');
    if (signature === this.slotSignature) return;
    this.slotSignature = signature;
    this.slotWrap.hidden = slots.length === 0;
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Pick one to tune';
    picker.replaceChildren(
      none,
      ...slots.map((slot) => {
        const option = document.createElement('option');
        option.value = slot.name;
        option.textContent = slot.on ? slot.name : `${slot.name} (off)`;
        return option;
      }),
    );
    if (
      this.tunedSlot !== null &&
      !slots.some((slot) => slot.name === this.tunedSlot)
    ) {
      this.tuneSlot(null);
    } else {
      picker.value = this.tunedSlot ?? '';
    }
  }

  /**
   * Shows one custom wave's or shape's controls in Tune: the selection
   * decides what the properties show, as in Framer. The controls are the
   * pane's own faders, swatches and switches, registered in the same maps,
   * so the buffer keeps them current and each move is a line in the draft.
   */
  tuneSlot(name: string | null) {
    for (const key of this.slotKeys) {
      this.scalars.remove(key);
      this.toggles.remove(key);
    }
    for (const label of this.slotColorLabels) this.colors.remove(label);
    const taken = new Set(this.slotKeys);
    this.fieldStateCells = this.fieldStateCells.filter(
      (cell) => !cell.keys.some((key) => taken.has(key)),
    );
    this.slotKeys = [];
    this.slotColorLabels = [];

    const parsed = name ? parseSlotName(name) : null;
    this.tunedSlot = parsed ? name : null;
    if (this.slotPicker) this.slotPicker.value = this.tunedSlot ?? '';
    const wrap = this.slotControlsWrap;
    if (!wrap) return;
    if (!parsed) {
      wrap.replaceChildren();
      return;
    }

    const controls = slotControls(parsed.kind, parsed.slot);
    const toggles = document.createElement('div');
    toggles.className = 'stims-editor__toggle-bank';
    for (const config of controls.toggles) {
      toggles.appendChild(this.toggles.render(config));
    }
    const colors = document.createElement('div');
    colors.className = 'stims-editor__colors';
    for (const group of controls.colors) {
      colors.appendChild(this.colors.render(group));
    }
    const sliders = document.createElement('div');
    sliders.className = 'stims-editor__sliders';
    for (const config of controls.scalars) {
      sliders.appendChild(
        this.scalars.render(config, { perFrameField: false }),
      );
    }
    wrap.replaceChildren(toggles, colors, sliders);
    this.slotKeys = [
      ...controls.toggles.map((config) => config.key),
      ...controls.scalars.map((config) => config.key),
      ...controls.colors.flatMap((group) => [
        ...group.rgb,
        ...(group.alpha ? [group.alpha.key] : []),
      ]),
    ];
    this.slotColorLabels = controls.colors.map((group) => group.label);
    this.scalars.updateFromDoc();
    this.colors.updateFromDoc();
    this.toggles.updateFromDoc();
    this.refreshControlState();
  }

  /** From an Outline row: tune that wave or shape and bring Tune forward. */
  showSlot(name: string) {
    this.tuneSlot(name);
    this.options.bringForward();
    this.slotWrap?.scrollIntoView?.({ block: 'nearest' });
  }

  /**
   * A control's state cell. Any MilkDrop field is either a literal the buffer
   * owns or a value the preset's own equations rewrite every frame, and a
   * control that cannot tell you which is lying about roughly half the
   * catalog: the fader moves, the line changes, and the next frame overwrites
   * it. The chip names the owner, and on a driven field it jumps to the
   * equation doing the overwriting.
   */
  createStateChip(keys: string[], label: string): HTMLButtonElement {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'stims-editor__state-chip';
    chip.dataset.state = 'static';
    chip.addEventListener('click', () => {
      const doc = this.editor.state.doc.toString();
      const driven = keys.find((key) => isFieldShadowedByEquations(doc, key));
      const line = driven ? findMilkdropEquationLine(doc, driven) : null;
      if (line === null) return;
      const target = this.editor.state.doc.line(line);
      this.editor.dispatch({
        selection: { anchor: target.from },
        scrollIntoView: true,
      });
      this.editor.focus();
    });
    this.fieldStateCells.push({ chip, keys, label });
    return chip;
  }

  private refreshMidiGutter(): void {
    const entries =
      this.midiTargets.size === 0
        ? []
        : computeMidiGutterInfo(
            this.editor.state.doc.toString(),
            this.midiTargets,
          );
    this.editor.dispatch({ effects: setMidiGutterInfo.of(entries) });
  }

  /** Keeps every Tune control's state chip and the sliders' "listening"
   * learn-button state in sync with the buffer and webMidiService. Cheap
   * enough to call on every doc change — there are under 20 controls. */
  private refreshControlState(): void {
    const doc = this.editor.state.doc.toString();
    const { dataflow } = this;

    for (const cell of this.fieldStateCells) {
      const driven = cell.keys.filter((key) =>
        isFieldShadowedByEquations(doc, key),
      );
      const bound = cell.keys.filter((key) => this.midiTargets.has(key));
      const state =
        driven.length > 0 && bound.length > 0
          ? 'shadowed'
          : driven.length > 0
            ? 'driven'
            : bound.length > 0
              ? 'bound'
              : 'static';
      // What the equations feed into a driven field: the audio, by the names
      // the code uses, so the chip answers "why does this move?" too. Every
      // driving band, not a count: "eq · bass +2" hid mid and treble in a
      // tooltip while the visible chip claimed to name the sounds
      // (docs/PRODUCT_MOMENTS.md, "Open one up").
      const audio = state === 'driven' ? audioReaching(dataflow, driven) : null;
      const audioList = audio?.length ? ` · ${audio.join(', ')}` : '';

      cell.chip.dataset.state = state;
      cell.chip.textContent =
        state === 'static'
          ? 'set'
          : state === 'bound'
            ? 'midi'
            : state === 'driven'
              ? `eq${audioList}`
              : 'eq ⚠';
      // Only the equation states have somewhere to jump to.
      cell.chip.disabled = driven.length === 0;
      const row = cell.chip.closest<HTMLElement>(
        '.stims-editor__slider, .stims-editor__toggle-wrap, .stims-editor__enum, .stims-editor__range, .stims-editor__color',
      );
      if (row) row.dataset.tuneKeys = cell.keys.join(' ');
      cell.chip.title =
        state === 'static'
          ? `${cell.label} is a fixed value in this preset, so this control sets it.`
          : state === 'bound'
            ? `MIDI/MCP is driving ${bound.join(', ')}.`
            : state === 'driven'
              ? `This preset recomputes ${driven.join(', ')} every frame${
                  audio?.length ? ` from ${audio.join(', ')}` : ''
                }, so the control's value is overwritten.${
                  audio?.length === 0 ? ' No audio reaches it.' : ''
                } Click to jump to the equation.`
              : `MIDI/MCP is bound to ${bound.join(', ')}, but this preset's equations recompute ${driven.join(', ')} every frame, so it has no visible effect. Click to jump to the equation.`;
      cell.chip.setAttribute(
        'aria-label',
        `${cell.label} value source: ${state}${
          audio?.length ? `, computed from ${audio.join(', ')}` : ''
        }`,
      );
    }

    this.scalars.refreshLearnButtons();
    this.scalars.refreshLiveTicks(doc, dataflow, this.visible);
    this.refreshLiveHints();
    this.applyFilter();
  }

  /** Filter Tune rows by label/key/audio and optionally to audio-driven ones. */
  private applyFilter(): void {
    const query = (this.filterInput?.value ?? '').trim().toLowerCase();
    const drivenOnly = this.drivenToggle?.checked ?? false;
    const rowSelector =
      '.stims-editor__slider, .stims-editor__toggle-wrap, .stims-editor__enum, .stims-editor__range, .stims-editor__color';
    for (const row of this.element.querySelectorAll<HTMLElement>(rowSelector)) {
      const label =
        row
          .querySelector('.stims-editor__slider-label')
          ?.textContent?.toLowerCase() ?? '';
      const chip = row.querySelector<HTMLElement>('.stims-editor__state-chip');
      const chipText = chip?.textContent?.toLowerCase() ?? '';
      const state = chip?.dataset.state ?? 'static';
      const keys = row.dataset.tuneKeys?.toLowerCase() ?? '';
      const matchesQuery =
        query === '' ||
        label.includes(query) ||
        chipText.includes(query) ||
        keys.includes(query);
      const matchesDriven =
        !drivenOnly || state === 'driven' || state === 'shadowed';
      row.hidden = !(matchesQuery && matchesDriven);
    }
    for (const section of this.element.querySelectorAll<HTMLElement>(
      '.stims-editor__section',
    )) {
      const rows = section.querySelectorAll<HTMLElement>(rowSelector);
      if (rows.length === 0) continue;
      section.hidden = ![...rows].some((row) => !row.hidden);
    }
  }

  /**
   * The transient overwrite hint, recomputed cheaply on every doc change and
   * on focus. It only shows while a control is actually being edited: the
   * readout is moving and the stage may not be, so the row says which. Blur
   * listeners hide it; focus and doc changes (re)populate it.
   */
  refreshLiveHints(): void {
    const doc = this.editor.state.doc.toString();
    this.scalars.refreshLiveHints(doc);
    this.ranges.refreshLiveHints(doc);
    this.colors.refreshLiveHints(doc);
  }

  readField(name: string): number | null {
    return readMilkdropField(this.editor.state.doc.toString(), name);
  }

  /**
   * One transaction for a whole group — the four channels of a colour, both
   * halves of an XY pair. Writing them one at a time dispatched four separate
   * doc changes and four separate recompiles for a single swatch drag.
   */
  writeFields(updates: Record<string, number>): void {
    const doc = this.editor.state.doc.toString();
    // Was a hand-rolled regex that only matched the canonical spelling and,
    // on a miss, appended the new line to the very end of the buffer — i.e.
    // inside [warp_shader] for any preset that has one, where the parser
    // swallows it as shader text. upsertMilkdropFields knows the aliases and
    // inserts ahead of the shader sections.
    const newDoc = upsertMilkdropFields(doc, updates);

    if (newDoc !== doc) {
      this.editor.dispatch({
        changes: { from: 0, to: doc.length, insert: newDoc },
        scrollIntoView: false,
      });
      this.fieldWritten();
    }
  }

  /** Single place that swaps the whole buffer and pushes it downstream, so
   * equation edits and field edits commit through identical plumbing. */
  replaceDoc(next: string): void {
    const doc = this.editor.state.doc.toString();
    if (next === doc) return;
    this.editor.dispatch({
      changes: { from: 0, to: doc.length, insert: next },
      scrollIntoView: false,
    });
    this.options.onEdited();
    this.options.flush();
  }

  private fieldWritten() {
    this.options.onEdited();
    this.scheduleControlFlush();
  }

  /**
   * Throttled flush for continuous control input (slider/swatch drags).
   * Flushing on every `input` event recompiled the preset per pointermove;
   * leading + ~90ms trailing keeps the visual response immediate while
   * bounding recompiles to ~11Hz for the duration of a drag.
   */
  private scheduleControlFlush(): void {
    const now = performance.now();
    const elapsed = now - this.lastControlFlushAt;
    if (elapsed >= 90) {
      this.lastControlFlushAt = now;
      this.options.flush();
      return;
    }
    if (this.controlFlushTimer !== null) return;
    this.controlFlushTimer = window.setTimeout(() => {
      this.controlFlushTimer = null;
      this.lastControlFlushAt = performance.now();
      this.options.flush();
    }, 90 - elapsed);
  }
}
