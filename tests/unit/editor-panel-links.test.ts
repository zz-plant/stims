import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import type { AudioCut } from 'milkdrop-toolchain/src/audio-cuts.ts';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { EditorPanel } from '../../src/js/milkdrop/overlay/editor-panel.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

/**
 * The Links tab lists which sounds move which controls and switches one link
 * at a time. The switches drive a real VM here, so a refusal the VM makes
 * shows on the row instead of a switch that claims the link is off.
 */
describe('editor panel Links tab', () => {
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

  const SOURCE = [
    'title=Links',
    'per_frame_1=zoom = 1 + 0.1*bass + 0.05*treb;',
    'per_frame_2=gmegabuf(1) = mid;',
    'per_frame_3=rot = 0.01*gmegabuf(1);',
    'per_pixel_1=warp = warp + 0.1*vol*rad;',
  ].join('\n');

  const mount = (id = 'links-ui') => {
    const compiled = compileMilkdropPresetSource(SOURCE, { id });
    const vm = createMilkdropVM(compiled);
    const sent: AudioCut[][] = [];
    const panel = new EditorPanel({
      onEditorSourceChange: mock(() => {}),
      onDuplicatePreset: mock(() => {}),
      onExport: mock(() => {}),
      onDeletePreset: mock(() => {}),
      onRequestImport: mock(() => {}),
      onCopyShareLink: mock(() => {}),
      onAudioCutsChange: (cuts) => {
        sent.push(cuts);
        return vm.setAudioCuts(cuts);
      },
    });
    document.body.appendChild(panel.element);
    panel.setSessionState({
      source: SOURCE,
      diagnostics: [],
      latestCompiled: compiled,
      activeCompiled: compiled,
      dirty: false,
    });
    return { panel, sent };
  };
  const row = (panel: EditorPanel, target: string) =>
    panel.element.querySelector<HTMLElement>(
      `.stims-editor__links-row[data-target="${target}"]`,
    );
  const toggle = (panel: EditorPanel, target: string, signal: string) =>
    row(panel, target)?.querySelector<HTMLButtonElement>(
      `[data-signal="${signal}"]`,
    ) ?? null;
  const status = (panel: EditorPanel) =>
    panel.element.querySelector('.stims-editor__links-status')?.textContent;

  test('has its own tab', () => {
    const { panel } = mount();
    expect(
      panel.element.querySelector('[data-pane="links"]')?.textContent,
    ).toBe('Links');
  });

  test('switches one link off and back on, and says so', () => {
    const { panel, sent } = mount();
    const bass = toggle(panel, 'zoom', 'bass');
    expect(bass?.getAttribute('aria-pressed')).toBe('true');
    expect(toggle(panel, 'zoom', 'treb')).not.toBeNull();

    bass?.click();
    expect(sent.at(-1)).toEqual([{ control: 'zoom', signal: 'bass' }]);
    expect(toggle(panel, 'zoom', 'bass')?.getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(toggle(panel, 'zoom', 'treb')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(status(panel)).toBe('zoom no longer follows bass.');

    toggle(panel, 'zoom', 'bass')?.click();
    expect(sent.at(-1)).toEqual([]);
    expect(toggle(panel, 'zoom', 'bass')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(status(panel)).toBe('zoom follows bass again.');
  });

  test('shows a refused link as still on, with the reason', () => {
    const { panel } = mount();
    toggle(panel, 'rot', 'mid')?.click();
    expect(toggle(panel, 'rot', 'mid')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(
      row(panel, 'rot')?.querySelector('.stims-editor__links-note')
        ?.textContent,
    ).toContain('megabuf');
    expect(status(panel)).toStartWith('rot still follows mid.');
  });

  test('lists a per-pixel control without switches, and says why', () => {
    const { panel } = mount();
    const warp = row(panel, 'warp');
    expect(warp?.querySelector('button')).toBeNull();
    expect(warp?.textContent).toContain('vol');
    expect(
      warp?.querySelector('.stims-editor__links-note')?.textContent,
    ).toContain('per-pixel');
  });

  test('offers to switch everything back on only while a link is off', () => {
    const { panel, sent } = mount();
    const restore = panel.element.querySelector<HTMLButtonElement>(
      '.stims-editor__links-restore',
    );
    expect(restore?.hidden).toBe(true);
    toggle(panel, 'zoom', 'treb')?.click();
    expect(restore?.hidden).toBe(false);
    restore?.click();
    expect(sent.at(-1)).toEqual([]);
    expect(restore?.hidden).toBe(true);
  });
});
