import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  EditorPanel,
  type EditorPanelCallbacks,
} from '../../src/js/milkdrop/overlay/editor-panel.ts';
import {
  SCALAR_CONTROLS,
  valueToPosition,
} from '../../src/js/milkdrop/preset-controls.ts';
import type { MilkdropEditorSessionState } from '../../src/js/milkdrop/types.ts';
import {
  hasVariableListeners,
  publishVariables,
} from '../../src/js/milkdrop/variable-probe.ts';

/**
 * The Tune pane's non-fader controls. A MilkDrop colour is three or four
 * unrelated scalars and any field can be either a literal the buffer owns or
 * a value the preset's own equations rewrite every frame — these controls
 * only help if they collapse the first and report the second.
 */
describe('editor panel colour groups and value-source chips', () => {
  let OriginalMutationObserver: typeof globalThis.MutationObserver;

  beforeAll(() => {
    OriginalMutationObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
      disconnect() {}
      observe() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof MutationObserver;
  });

  afterAll(() => {
    globalThis.MutationObserver = OriginalMutationObserver;
  });

  const createMockCallbacks = (): EditorPanelCallbacks => ({
    onEditorSourceChange: mock(() => {}),
    onDuplicatePreset: mock(() => {}),
    onExport: mock(() => {}),
    onDeletePreset: mock(() => {}),
    onRequestImport: mock(() => {}),
    onCopyShareLink: mock(() => {}),
  });

  const stateFor = (source: string): MilkdropEditorSessionState => ({
    source,
    diagnostics: [],
    latestCompiled: null,
    activeCompiled: null,
    dirty: false,
  });

  const swatchFor = (panel: EditorPanel, label: string) => {
    const rows = Array.from(
      panel.element.querySelectorAll('.stims-editor__color'),
    );
    const row = rows.find(
      (candidate) =>
        candidate.querySelector('.stims-editor__slider-label')?.textContent ===
        label,
    );
    return row?.querySelector(
      '.stims-editor__color-swatch',
    ) as HTMLInputElement | null;
  };

  const chipFor = (panel: EditorPanel, label: string) => {
    const heads = Array.from(
      panel.element.querySelectorAll('.stims-editor__control-head'),
    );
    const head = heads.find(
      (candidate) =>
        candidate.querySelector('.stims-editor__slider-label')?.textContent ===
        label,
    );
    return head?.querySelector(
      '.stims-editor__state-chip',
    ) as HTMLButtonElement | null;
  };

  test('Tune filters controls by label, key and audio-driven state', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      stateFor('zoom=1.0\nper_frame_1=zoom=1+bass;\nrot=0.0\n'),
    );
    const filter = panel.element.querySelector<HTMLInputElement>(
      '[aria-label="Filter Tune controls"]',
    );
    const driven = panel.element.querySelector<HTMLInputElement>(
      '.stims-editor__tune-filter-toggle input',
    );
    const row = (label: string) =>
      Array.from(
        panel.element.querySelectorAll<HTMLElement>('.stims-editor__slider'),
      ).find(
        (candidate) =>
          candidate.querySelector('.stims-editor__slider-label')
            ?.textContent === label,
      );
    if (!filter || !driven) throw new Error('Expected Tune filters to render.');

    filter.value = 'zoom';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(row('Zoom')?.hidden).toBe(false);
    expect(row('Rot')?.hidden).toBe(true);

    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    driven.checked = true;
    driven.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row('Zoom')?.hidden).toBe(false);
    expect(row('Rot')?.hidden).toBe(true);

    driven.checked = false;
    driven.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row('Rot')?.hidden).toBe(false);
    panel.dispose();
  });

  test('a swatch reflects the preset it was handed, through alias spellings', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      stateFor('fOuterBorderR=1.0\nfOuterBorderG=0.0\nfOuterBorderB=0.0\n'),
    );

    expect(swatchFor(panel, 'Outer border')?.value).toBe('#ff0000');

    panel.dispose();
  });

  test('moving a swatch writes all three channels in one edit', () => {
    const callbacks = createMockCallbacks();
    const panel = new EditorPanel(callbacks);
    panel.setSessionState(stateFor('bg_r=0\nbg_g=0\nbg_b=0\n'));

    const swatch = swatchFor(panel, 'Background');
    expect(swatch).not.toBeNull();
    if (!swatch) return;

    swatch.value = '#3366ff';
    swatch.dispatchEvent(new Event('input', { bubbles: true }));

    expect(panel.readVariableFromEditor('bg_r')).toBeCloseTo(0x33 / 255, 3);
    expect(panel.readVariableFromEditor('bg_g')).toBeCloseTo(0x66 / 255, 3);
    expect(panel.readVariableFromEditor('bg_b')).toBeCloseTo(1, 3);

    // One transaction, not three: a swatch drag would otherwise queue a
    // recompile per channel.
    expect(callbacks.onEditorSourceChange).toHaveBeenCalledTimes(1);

    panel.dispose();
  });

  test('a swatch writes the spelling the preset already uses', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      stateFor('fOuterBorderR=0.0\nfOuterBorderG=0.0\nfOuterBorderB=0.0\n'),
    );

    const swatch = swatchFor(panel, 'Outer border');
    if (!swatch) throw new Error('missing outer border swatch');
    swatch.value = '#ffffff';
    swatch.dispatchEvent(new Event('input', { bubbles: true }));

    const source = panel.getEditorSource();
    expect(source).toContain('fOuterBorderR=1');
    expect(source).not.toContain('ob_r=');

    panel.dispose();
  });

  test('the chip says "set" when the buffer owns the value', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(stateFor('zoom=1.02\n'));

    const chip = chipFor(panel, 'Zoom');
    expect(chip?.dataset.state).toBe('static');
    expect(chip?.textContent).toBe('set');
    // Nothing to jump to.
    expect(chip?.disabled).toBe(true);

    panel.dispose();
  });

  test('the chip says "eq" when the preset recomputes the field each frame', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      stateFor('zoom=1.02\nper_frame_1=zoom = 1.0 + bass*0.1;\n'),
    );

    const chip = chipFor(panel, 'Zoom');
    expect(chip?.dataset.state).toBe('driven');
    expect(chip?.textContent).toBe('eq');
    // Clickable, because there is an equation line to jump to.
    expect(chip?.disabled).toBe(false);
    expect(chip?.title).toContain('overwritten');

    panel.dispose();
  });

  test('a colour group reports driven when any one of its channels is', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      stateFor(
        'wave_r=1\nwave_g=1\nwave_b=1\nper_frame_1=wave_b = sin(time);\n',
      ),
    );

    expect(chipFor(panel, 'Wave')?.dataset.state).toBe('driven');

    panel.dispose();
  });

  test('the chip follows the buffer as the source changes', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(stateFor('rot=0.1\n'));
    expect(chipFor(panel, 'Rot')?.dataset.state).toBe('static');

    panel.setSessionState(stateFor('rot=0.1\nper_frame_1=rot = time*0.01;\n'));
    expect(chipFor(panel, 'Rot')?.dataset.state).toBe('driven');

    panel.dispose();
  });

  // With a compile on stage, a driven chip also says which audio its
  // equations feed into the field, read from the dataflow analysis.
  let serial = 0;
  const compiledStateFor = (source: string): MilkdropEditorSessionState => {
    const compiled = compileMilkdropPresetSource(source, {
      id: `chip-audio-${serial++}`,
    });
    return {
      source,
      diagnostics: [],
      latestCompiled: compiled,
      activeCompiled: compiled,
      dirty: false,
    };
  };

  test('a driven chip names the audio its equation follows', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor('zoom=1.02\nper_frame_1=zoom = 1.0 + bass*0.1;\n'),
    );

    const chip = chipFor(panel, 'Zoom');
    expect(chip?.dataset.state).toBe('driven');
    expect(chip?.textContent).toBe('eq · bass');
    expect(chip?.title).toContain('every frame from bass,');
    expect(chip?.getAttribute('aria-label')).toBe(
      'Zoom value source: driven, computed from bass',
    );

    panel.dispose();
  });

  test('Tune chips trace HPSS signals and refresh after an equation edit', () => {
    const panel = new EditorPanel(createMockCallbacks());
    try {
      panel.setSessionState(
        compiledStateFor(
          'per_frame_1=q1 = percussive + harmonic;\nper_frame_2=zoom = 1 + q1*0.1;\n',
        ),
      );
      const chip = chipFor(panel, 'Zoom');
      expect(chip?.textContent).toBe('eq · harmonic, percussive');
      expect(chip?.title).toContain('every frame from harmonic, percussive,');
      expect(chip?.getAttribute('aria-label')).toBe(
        'Zoom value source: driven, computed from harmonic, percussive',
      );

      panel.setSessionState(
        compiledStateFor('per_pixel_1=zoom = 1 + percussiveRatio*rad*0.1;\n'),
      );
      expect(chipFor(panel, 'Zoom')?.textContent).toBe('eq · percussiveratio');
      expect(chipFor(panel, 'Zoom')?.title).toContain(
        'every frame from percussiveratio,',
      );
    } finally {
      panel.dispose();
    }
  });

  test('the audio is traced through variables, not matched as text', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor(
        [
          // zoom never names a signal: it follows bass_att through q1
          'per_frame_1=q1 = 0.9*q1 + 0.1*bass_att;',
          'per_frame_2=zoom = 1.0 + q1*0.05;',
          // rot names none either, and none reaches it: only the clock
          'per_frame_3=rot = 0.01*sin(time);',
        ].join('\n'),
      ),
    );

    expect(chipFor(panel, 'Zoom')?.textContent).toBe('eq · bass_att');
    expect(chipFor(panel, 'Rot')?.textContent).toBe('eq');
    expect(chipFor(panel, 'Rot')?.title).toContain('No audio reaches it.');

    panel.dispose();
  });

  test('per-pixel equations count, and several signals are summarised', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor('per_pixel_1=rot = rot + 0.01*(mid + treb_att)*rad;\n'),
    );

    const chip = chipFor(panel, 'Rot');
    expect(chip?.textContent).toBe('eq · mid, treb_att');
    expect(chip?.title).toContain('every frame from mid, treb_att,');

    panel.dispose();
  });

  test('the chip re-reads the audio when the equation changes', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor('per_frame_1=zoom = 1.0 + bass*0.1;\n'),
    );
    expect(chipFor(panel, 'Zoom')?.textContent).toBe('eq · bass');

    panel.setSessionState(
      compiledStateFor('per_frame_1=zoom = 1.0 + treb*0.1;\n'),
    );
    expect(chipFor(panel, 'Zoom')?.textContent).toBe('eq · treb');

    panel.dispose();
  });

  // The fader holds the base value; on a field the per-frame code recomputes,
  // a tick on its track shows what the frame actually drew with.
  const tickFor = (panel: EditorPanel, label: string) => {
    const rows = Array.from(
      panel.element.querySelectorAll('.stims-editor__slider'),
    );
    const row = rows.find(
      (candidate) =>
        candidate.querySelector('.stims-editor__slider-label')?.textContent ===
        label,
    );
    return row?.querySelector<HTMLElement>('.stims-editor__live-tick') ?? null;
  };
  const tabFor = (panel: EditorPanel, pane: string) =>
    panel.element.querySelector<HTMLButtonElement>(`[data-pane="${pane}"]`);

  test('a fader the per-frame code drives shows the value the frame used', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor('zoom=1.0\nper_frame_1=zoom = 1.0 + bass*0.1;\n'),
    );
    const tick = tickFor(panel, 'Zoom');
    // Nothing has rendered yet, so there is nothing to show.
    expect(tick?.hidden).toBe(true);

    publishVariables({ zoom: 1.2 });
    const zoom = SCALAR_CONTROLS.find((control) => control.key === 'zoom');
    if (!zoom || !tick) throw new Error('missing zoom fader');
    expect(tick.hidden).toBe(false);
    expect(Number(tick.style.getPropertyValue('--live-position'))).toBeCloseTo(
      valueToPosition(1.2, zoom),
      6,
    );
    // The fader itself still holds the base value.
    expect(panel.readVariableFromEditor('zoom')).toBe(1);

    panel.dispose();
    expect(hasVariableListeners()).toBe(false);
  });

  test('no tick where no single value per frame decides the field', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor(
        [
          // per-frame code sets rot, then per-pixel code varies it across
          // the mesh, so the per-frame number is not what was drawn
          'per_frame_1=rot = 0.1*bass;',
          'per_pixel_1=rot = rot + 0.1*rad;',
          // zoom is a literal the buffer owns
          'zoom=1.02',
        ].join('\n'),
      ),
    );

    expect(hasVariableListeners()).toBe(false);
    publishVariables({ rot: 0.3, zoom: 1.2 });
    expect(tickFor(panel, 'Rot')?.hidden).toBe(true);
    expect(tickFor(panel, 'Zoom')?.hidden).toBe(true);

    panel.dispose();
  });

  test('the feed runs only while Tune is on screen', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(
      compiledStateFor('per_frame_1=zoom = 1.0 + bass*0.1;\n'),
    );
    expect(hasVariableListeners()).toBe(true);

    tabFor(panel, 'outline')?.click();
    expect(hasVariableListeners()).toBe(false);
    tabFor(panel, 'tune')?.click();
    expect(hasVariableListeners()).toBe(true);

    const dockToggle = panel.element.querySelector<HTMLButtonElement>(
      '.stims-editor__dock-toggle',
    );
    dockToggle?.click();
    expect(hasVariableListeners()).toBe(false);
    expect(tickFor(panel, 'Zoom')?.hidden).toBe(true);
    dockToggle?.click();
    expect(hasVariableListeners()).toBe(true);

    panel.dispose();
    expect(hasVariableListeners()).toBe(false);
  });

  // A custom wave's or shape's own settings, shown for the one picked.
  const slotSource = [
    'wavecode_0_enabled=1',
    'wavecode_0_bDrawThick=0',
    'shapecode_1_enabled=0',
    'shapecode_1_rad=0.2',
    'shapecode_1_sides=5',
    'shape_1_per_frame1=x = 0.5 + 0.1*sin(time);',
  ].join('\n');
  const slotPicker = (panel: EditorPanel) =>
    panel.element.querySelector<HTMLSelectElement>(
      '[data-section="slot"] select',
    );
  const pick = (panel: EditorPanel, value: string) => {
    const picker = slotPicker(panel);
    if (!picker) throw new Error('missing wave-or-shape picker');
    picker.value = value;
    picker.dispatchEvent(new Event('change'));
  };
  const slotLabels = (panel: EditorPanel) =>
    Array.from(
      panel.element.querySelectorAll(
        '.stims-editor__slot-controls .stims-editor__slider-label, .stims-editor__slot-controls .stims-editor__toggle',
      ),
      (node) => node.textContent,
    );

  test('the picker lists the waves and shapes the preset defines', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(compiledStateFor(slotSource));

    const options = Array.from(
      slotPicker(panel)?.options ?? [],
      (option) => option.textContent,
    );
    expect(options).toEqual(['Pick one to tune', 'wave_0', 'shape_1 (off)']);
    // Nothing is shown until something is picked.
    expect(slotLabels(panel)).toEqual([]);

    panel.setSessionState(compiledStateFor('zoom=1\n'));
    expect(
      panel.element.querySelector<HTMLElement>('[data-section="slot"]')?.hidden,
    ).toBe(true);

    panel.dispose();
  });

  test('a picked shape gets its own controls, writing its own lines', () => {
    const callbacks = createMockCallbacks();
    const panel = new EditorPanel(callbacks);
    panel.setSessionState(compiledStateFor(slotSource));
    pick(panel, 'shape_1');

    expect(slotLabels(panel)).toEqual([
      'Draw',
      'Additive',
      'Thick outline',
      'Textured',
      'Center',
      'Edge',
      'Border',
      'Sides',
      'Radius',
      'X',
      'Y',
      'Angle',
    ]);
    // The fader shows the shape's value, not the default.
    const radius = panel.element.querySelector<HTMLInputElement>(
      '.stims-editor__slot-controls input[aria-label^="Radius"]',
    );
    expect(radius?.getAttribute('aria-valuetext')).toBe('0.20');

    // Its code recomputes x every frame; nothing recomputes the radius.
    expect(chipFor(panel, 'X')?.dataset.state).toBe('driven');
    expect(chipFor(panel, 'Radius')?.dataset.state).toBe('static');

    // A slot field has no per-frame value for MIDI or modulation to drive.
    const radiusRow = radius?.closest('.stims-editor__slider');
    // Strings, not elements: a failing matcher that prints a DOM node
    // stalls or aborts the runner.
    expect(
      radiusRow?.querySelector('.stims-editor__mod') ? 'modulation' : 'none',
    ).toBe('none');
    expect(
      radiusRow?.querySelector(
        '[aria-label^="Map "][aria-label$="to a MIDI control"]',
      )
        ? 'learn'
        : 'none',
    ).toBe('none');

    // Switching it on rewrites the shape's own line.
    const draw = Array.from(
      panel.element.querySelectorAll<HTMLButtonElement>(
        '.stims-editor__slot-controls .stims-editor__toggle',
      ),
    ).find((button) => button.textContent === 'Draw');
    draw?.click();
    expect(panel.getEditorSource()).toContain('shapecode_1_enabled=1');
    expect(panel.getEditorSource()).not.toContain('shapecode_1_enabled=0');

    panel.dispose();
  });

  test('a wave switch writes the spelling the preset uses', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(compiledStateFor(slotSource));
    pick(panel, 'wave_0');

    const thick = Array.from(
      panel.element.querySelectorAll<HTMLButtonElement>(
        '.stims-editor__slot-controls .stims-editor__toggle',
      ),
    ).find((button) => button.textContent === 'Thick');
    expect(thick?.getAttribute('aria-checked')).toBe('false');
    thick?.click();
    expect(panel.getEditorSource()).toContain('wavecode_0_bDrawThick=1');
    expect(thick?.getAttribute('aria-checked')).toBe('true');

    // Picking another takes the first one's controls away.
    pick(panel, 'shape_1');
    expect(slotLabels(panel)).not.toContain('Thick');
    pick(panel, '');
    expect(slotLabels(panel)).toEqual([]);

    panel.dispose();
  });

  test('the Outline’s Tune button picks the shape and brings Tune forward', () => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(compiledStateFor(slotSource));
    tabFor(panel, 'outline')?.click();

    panel.element
      .querySelector<HTMLButtonElement>('[aria-label="Tune shape_1"]')
      ?.click();

    expect(tabFor(panel, 'tune')?.getAttribute('aria-selected')).toBe('true');
    expect(slotPicker(panel)?.value).toBe('shape_1');
    expect(slotLabels(panel)).toContain('Sides');

    panel.dispose();
  });
});

/**
 * Toggles, mode pickers, ranges and modulation. Each of these replaced a
 * fader, so the thing worth asserting is that it writes the same field the
 * fader did — and, for modulation, that it edits the preset's code without
 * disturbing anything it did not author.
 */
describe('editor panel toggles, modes, ranges and modulation', () => {
  let OriginalMutationObserver: typeof globalThis.MutationObserver;

  beforeAll(() => {
    OriginalMutationObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
      disconnect() {}
      observe() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof MutationObserver;
  });

  afterAll(() => {
    globalThis.MutationObserver = OriginalMutationObserver;
  });

  const createMockCallbacks = (): EditorPanelCallbacks => ({
    onEditorSourceChange: mock(() => {}),
    onDuplicatePreset: mock(() => {}),
    onExport: mock(() => {}),
    onDeletePreset: mock(() => {}),
    onRequestImport: mock(() => {}),
    onCopyShareLink: mock(() => {}),
  });

  const stateFor = (source: string): MilkdropEditorSessionState => ({
    source,
    diagnostics: [],
    latestCompiled: null,
    activeCompiled: null,
    dirty: false,
  });

  const open = (source: string) => {
    const panel = new EditorPanel(createMockCallbacks());
    panel.setSessionState(stateFor(source));
    return panel;
  };

  const toggleNamed = (panel: EditorPanel, label: string) =>
    [...panel.element.querySelectorAll('.stims-editor__toggle')].find(
      (node) => node.textContent === label,
    ) as HTMLButtonElement | undefined;

  test('a toggle reflects the preset through its long spelling', () => {
    const panel = open('bDarken=1\nbBrighten=0\n');

    expect(toggleNamed(panel, 'Darken')?.dataset.on).toBe('true');
    expect(toggleNamed(panel, 'Brighten')?.dataset.on).toBe('false');

    panel.dispose();
  });

  test('a toggle flips the field it owns', () => {
    const panel = open('bDarken=0\n');

    toggleNamed(panel, 'Darken')?.click();

    expect(panel.readVariableFromEditor('darken')).toBe(1);
    expect(toggleNamed(panel, 'Darken')?.dataset.on).toBe('true');

    toggleNamed(panel, 'Darken')?.click();
    expect(panel.readVariableFromEditor('darken')).toBe(0);

    panel.dispose();
  });

  test('a toggle falls back to the MilkDrop default, not to zero', () => {
    // texture_wrap and wave_brighten default to 1. Showing them as off would
    // misreport every preset that simply omits them.
    const panel = open('zoom=1.0\n');

    expect(toggleNamed(panel, 'Wrap edges')?.dataset.on).toBe('true');
    expect(toggleNamed(panel, 'Max wave color')?.dataset.on).toBe('true');
    expect(toggleNamed(panel, 'Solarize')?.dataset.on).toBe('false');

    panel.dispose();
  });

  test('the wave mode picker selects the preset’s mode and writes a new one', () => {
    const panel = open('nWaveMode=3\n');

    const segments = [
      ...panel.element.querySelectorAll('.stims-editor__segment'),
    ] as HTMLButtonElement[];
    const selected = segments.filter((s) => s.dataset.on === 'true');
    expect(selected.map((s) => s.textContent)).toContain('Explosive');

    segments.find((s) => s.textContent === 'Line')?.click();
    expect(panel.readVariableFromEditor('wave_mode')).toBe(4);

    panel.dispose();
  });

  test('a range control writes both of its fields', () => {
    const panel = open('blur1_min=0\nblur1_max=1\n');

    // Targeted by label, not by position: sections are ordered by subject, so
    // the first range in the pane is the wave's volume fade, not a blur pass.
    const input = panel.element.querySelector(
      '.stims-editor__range-input[aria-label^="Blur 1 lower bound"]',
    ) as HTMLInputElement;
    input.value = '0.4';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(panel.readVariableFromEditor('blur1_min')).toBeCloseTo(0.4, 3);
    expect(panel.readVariableFromEditor('blur1_max')).toBeCloseTo(1, 3);

    panel.dispose();
  });

  test('range handles sort themselves rather than sticking', () => {
    const panel = open('blur1_min=0\nblur1_max=1\n');

    // Drag the lower handle past the upper one.
    // Targeted by label, not by position: sections are ordered by subject, so
    // the first range in the pane is the wave's volume fade, not a blur pass.
    const input = panel.element.querySelector(
      '.stims-editor__range-input[aria-label^="Blur 1 lower bound"]',
    ) as HTMLInputElement;
    input.value = '0.9';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    const low = panel.readVariableFromEditor('blur1_min') ?? 0;
    const high = panel.readVariableFromEditor('blur1_max') ?? 0;
    expect(low).toBeLessThanOrEqual(high);

    panel.dispose();
  });

  test('turning on a modulation writes a per_frame equation', () => {
    const panel = open('zoom=1.2\n');

    const select = panel.element.querySelector(
      'select[aria-label="Zoom modulation source"]',
    ) as HTMLSelectElement;
    select.value = 'bass_att';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    const source = panel.getEditorSource();
    expect(source).toContain('per_frame_1=zoom = 1.2');
    expect(source).toContain('bass_att');

    panel.dispose();
  });

  test('a modulation swings around the fader’s current value', () => {
    // Switching modulation on should not jump the preset to a new value.
    const panel = open('zoom=0.75\n');

    const select = panel.element.querySelector(
      'select[aria-label="Zoom modulation source"]',
    ) as HTMLSelectElement;
    select.value = 'treb_att';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(panel.getEditorSource()).toContain('zoom = 0.75');

    panel.dispose();
  });

  test('selecting "no modulation" removes the equation again', () => {
    const panel = open('zoom=1.2\nper_frame_1=zoom = 1.2 + 0.08*bass_att\n');

    const select = panel.element.querySelector(
      'select[aria-label="Zoom modulation source"]',
    ) as HTMLSelectElement;
    expect(select.value).toBe('bass_att');

    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(panel.getEditorSource()).not.toContain('bass_att');

    panel.dispose();
  });

  test('a hand-written equation disables the control instead of rewriting it', () => {
    const panel = open(
      'zoom=1.0\nper_frame_1=zoom = 1.0 + 0.1*sin(time*0.7)*bass\n',
    );

    const select = panel.element.querySelector(
      'select[aria-label="Zoom modulation source"]',
    ) as HTMLSelectElement;
    const row = select.closest('.stims-editor__mod') as HTMLElement;

    expect(row.dataset.state).toBe('custom');
    expect(select.disabled).toBe(true);
    // And the preset's own code is still there, untouched.
    expect(panel.getEditorSource()).toContain('sin(time*0.7)');

    panel.dispose();
  });

  test('the modulation row reads back what the buffer holds', () => {
    const panel = open('per_frame_1=warp = 0.5*(1 + 0.4*mid_att)\n');

    const select = panel.element.querySelector(
      'select[aria-label="Warp modulation source"]',
    ) as HTMLSelectElement;
    const row = select.closest('.stims-editor__mod') as HTMLElement;
    const mode = row.querySelector(
      '.stims-editor__mod-mode',
    ) as HTMLButtonElement;

    expect(row.dataset.state).toBe('on');
    expect(select.value).toBe('mid_att');
    expect(mode.textContent).toBe('×');

    panel.dispose();
  });
});

/**
 * Live drag feedback. Continuous controls (faders, ranges, colour swatches)
 * report each value to the running VM through `onLiveFieldChange` as they
 * move, so the visual responds mid-drag; the doc write/compile still happens
 * on the same event so the value persists into the source.
 */
describe('editor panel live drag feedback', () => {
  let OriginalMutationObserver: typeof globalThis.MutationObserver;

  beforeAll(() => {
    OriginalMutationObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
      disconnect() {}
      observe() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof MutationObserver;
  });

  afterAll(() => {
    globalThis.MutationObserver = OriginalMutationObserver;
  });

  const createMockCallbacks = (): EditorPanelCallbacks => ({
    onEditorSourceChange: mock(() => {}),
    onDuplicatePreset: mock(() => {}),
    onExport: mock(() => {}),
    onDeletePreset: mock(() => {}),
    onRequestImport: mock(() => {}),
    onCopyShareLink: mock(() => {}),
  });

  const stateFor = (source: string): MilkdropEditorSessionState => ({
    source,
    diagnostics: [],
    latestCompiled: null,
    activeCompiled: null,
    dirty: false,
  });

  const recorded = (onLiveFieldChange: ReturnType<typeof mock>) =>
    onLiveFieldChange.mock.calls as Array<[string, number]>;

  test('a fader reports a live value for its key while dragging', () => {
    const onLiveFieldChange = mock(() => {});
    const panel = new EditorPanel({
      ...createMockCallbacks(),
      onLiveFieldChange,
    });
    panel.setSessionState(stateFor('zoom=1.0\n'));

    const input = panel.element.querySelector(
      '.stims-editor__slider-input[aria-label^="Zoom."]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();
    if (!input) return;

    input.value = '0.75';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onLiveFieldChange).toHaveBeenCalledTimes(1);
    expect(recorded(onLiveFieldChange)[0]?.[0]).toBe('zoom');
    expect(recorded(onLiveFieldChange)[0]?.[1]).toBeGreaterThan(1);

    // The doc write still happens so the value persists into the source.
    expect(panel.readVariableFromEditor('zoom')).toBeGreaterThan(1);

    panel.dispose();
  });

  test('a range handle reports live values for both of its fields', () => {
    const onLiveFieldChange = mock(() => {});
    const panel = new EditorPanel({
      ...createMockCallbacks(),
      onLiveFieldChange,
    });
    panel.setSessionState(stateFor('blur1_min=0\nblur1_max=1\n'));

    const input = panel.element.querySelector(
      '.stims-editor__range-input[aria-label^="Blur 1 lower bound"]',
    ) as HTMLInputElement;
    input.value = '0.4';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onLiveFieldChange).toHaveBeenCalledTimes(2);
    expect(recorded(onLiveFieldChange).map((call) => call[0])).toEqual([
      'blur1_min',
      'blur1_max',
    ]);

    panel.dispose();
  });

  test('a colour swatch reports live updates for all three channels', () => {
    const onLiveFieldChange = mock(() => {});
    const panel = new EditorPanel({
      ...createMockCallbacks(),
      onLiveFieldChange,
    });
    panel.setSessionState(stateFor('bg_r=0\nbg_g=0\nbg_b=0\n'));

    const rows = Array.from(
      panel.element.querySelectorAll('.stims-editor__color'),
    );
    const row = rows.find(
      (candidate) =>
        candidate.querySelector('.stims-editor__slider-label')?.textContent ===
        'Background',
    );
    const swatch = row?.querySelector(
      '.stims-editor__color-swatch',
    ) as HTMLInputElement | null;
    if (!swatch) throw new Error('missing background swatch');

    swatch.value = '#3366ff';
    swatch.dispatchEvent(new Event('input', { bubbles: true }));

    expect(onLiveFieldChange).toHaveBeenCalledTimes(3);
    expect(recorded(onLiveFieldChange).map((call) => call[0])).toEqual([
      'bg_r',
      'bg_g',
      'bg_b',
    ]);
    expect(recorded(onLiveFieldChange)[0]?.[1]).toBeCloseTo(0x33 / 255, 3);
    expect(recorded(onLiveFieldChange)[1]?.[1]).toBeCloseTo(0x66 / 255, 3);
    expect(recorded(onLiveFieldChange)[2]?.[1]).toBeCloseTo(1, 3);

    panel.dispose();
  });
});

/**
 * The transient overwrite hint. A control on a field the preset's own
 * equations rewrite every frame shows it only while focused (i.e. mid-drag):
 * the readout is moving and the stage may not be, so the row says which.
 */
describe('editor panel live overwrite hint', () => {
  let OriginalMutationObserver: typeof globalThis.MutationObserver;

  beforeAll(() => {
    OriginalMutationObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
      disconnect() {}
      observe() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof MutationObserver;
  });

  afterAll(() => {
    globalThis.MutationObserver = OriginalMutationObserver;
  });

  const createMockCallbacks = (): EditorPanelCallbacks => ({
    onEditorSourceChange: mock(() => {}),
    onDuplicatePreset: mock(() => {}),
    onExport: mock(() => {}),
    onDeletePreset: mock(() => {}),
    onRequestImport: mock(() => {}),
    onCopyShareLink: mock(() => {}),
  });

  const stateFor = (source: string): MilkdropEditorSessionState => ({
    source,
    diagnostics: [],
    latestCompiled: null,
    activeCompiled: null,
    dirty: false,
  });

  const hintFor = (panel: EditorPanel, label: string) => {
    const input = panel.element.querySelector(
      `.stims-editor__slider-input[aria-label^="${label}."]`,
    ) as HTMLInputElement | null;
    const row = input?.closest('.stims-editor__slider');
    return row?.querySelector(
      '.stims-editor__live-hint',
    ) as HTMLDivElement | null;
  };

  test('an absolutely overwritten field warns that the value will not stick', () => {
    const panel = new EditorPanel(createMockCallbacks());
    document.body.appendChild(panel.element);
    panel.setSessionState(
      stateFor('zoom=1.0\nper_frame_1=zoom = 1.0 + bass*0.1\n'),
    );

    const input = panel.element.querySelector(
      '.stims-editor__slider-input[aria-label^="Zoom."]',
    ) as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const hint = hintFor(panel, 'Zoom');
    expect(hint).not.toBeNull();
    expect(hint?.hidden).toBe(false);
    expect(hint?.textContent).toContain('Overwritten every frame');
    expect(hint?.textContent).toContain("won't stick");

    input.blur();
    expect(hint?.hidden).toBe(true);

    panel.dispose();
  });

  test('a relative equation says the drag moves its base instead', () => {
    const panel = new EditorPanel(createMockCallbacks());
    document.body.appendChild(panel.element);
    panel.setSessionState(
      stateFor('cx=0.5\nper_frame_1=cx = cx + sin(time)*0.01\n'),
    );

    const input = panel.element.querySelector(
      '.stims-editor__slider-input[aria-label^="Center X."]',
    ) as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const hint = hintFor(panel, 'Center X');
    expect(hint?.hidden).toBe(false);
    expect(hint?.textContent).toContain('Overwritten every frame');
    expect(hint?.textContent).toContain('moves its base');

    panel.dispose();
  });

  test('a field the preset does not overwrite stays quiet', () => {
    const panel = new EditorPanel(createMockCallbacks());
    document.body.appendChild(panel.element);
    panel.setSessionState(stateFor('zoom=1.0\n'));

    const input = panel.element.querySelector(
      '.stims-editor__slider-input[aria-label^="Zoom."]',
    ) as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    expect(hintFor(panel, 'Zoom')?.hidden).toBe(true);

    panel.dispose();
  });
});
