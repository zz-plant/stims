/**
 * Spec #1683, rule 2: every completed stage gesture is one step on the
 * editor's undo stack. A gesture's source reaches the editor the way every
 * app-written source does, as a whole-buffer replace, and CodeMirror joins
 * replaces that come within half a second. Without the undo-step mark, two
 * quick pinches came off together on one Undo.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { gestureCommitSource } from '../../src/js/frontend/hooks/use-canvas-gestures.ts';
import { EditorPanel } from '../../src/js/milkdrop/overlay/editor-panel.ts';
import { markEditorUndoStep } from '../../src/js/milkdrop/overlay/editor-undo-steps.ts';

const ORIGINAL = 'title=Alpha\nzoom=1.000\nrot=0.000\n';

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

function mount() {
  const panel = new EditorPanel({
    onEditorSourceChange: mock((_source: string) => {}),
    getOriginalSource: async () => ORIGINAL,
    onDuplicatePreset: mock(() => {}),
    onExport: mock(() => {}),
    onDeletePreset: mock(() => {}),
    onRequestImport: mock(() => {}),
    onCopyShareLink: mock(() => {}),
  });
  document.body.appendChild(panel.element);
  /** What the session sends the editor after any source change. */
  const arrive = (source: string) => {
    const compiled = compileMilkdropPresetSource(source, { id: 'alpha' });
    panel.setSessionState({
      source,
      diagnostics: [],
      latestCompiled: compiled,
      activeCompiled: compiled,
      dirty: source !== ORIGINAL,
    });
  };
  /** The workspace's gesture commit: write the delta, mark it, send it. */
  const gesture = (delta: { zoom: number; rot: number }) => {
    const next = gestureCommitSource(panel.getEditorSource(), delta);
    if (next === null) throw new Error('gesture changed nothing');
    markEditorUndoStep(next);
    arrive(next);
    return next;
  };
  const undo = () =>
    panel.element
      .querySelector<HTMLButtonElement>('[aria-label="Undo last edit"]')
      ?.click();
  const dispose = () => {
    panel.dispose();
    panel.element.remove();
  };
  arrive(ORIGINAL);
  return { panel, arrive, gesture, undo, dispose };
}

describe('stage gesture undo', () => {
  test('a gesture writes its delta into the draft', () => {
    const { panel, gesture, dispose } = mount();
    gesture({ zoom: 0.1, rot: 0 });
    expect(panel.getEditorSource()).toContain('zoom = zoom + 0.1000;');
    dispose();
  });

  test('two quick gestures take two Undos', () => {
    const { panel, gesture, undo, dispose } = mount();
    const afterPinch = gesture({ zoom: 0.1, rot: 0 });
    const afterTwirl = gesture({ zoom: 0, rot: 0.2 });
    expect(panel.getEditorSource()).toBe(afterTwirl);
    undo();
    expect(panel.getEditorSource()).toBe(afterPinch);
    undo();
    expect(panel.getEditorSource()).toBe(ORIGINAL);
    dispose();
  });

  test('a gesture right after another app edit is its own step', () => {
    const { panel, arrive, gesture, undo, dispose } = mount();
    const tuned = ORIGINAL.replace('zoom=1.000', 'zoom=1.100');
    arrive(tuned);
    gesture({ zoom: 0, rot: 0.2 });
    undo();
    expect(panel.getEditorSource()).toBe(tuned);
    dispose();
  });

  test('unmarked app writes still join, so a gizmo drag stays one Undo', () => {
    const { panel, arrive, undo, dispose } = mount();
    arrive(ORIGINAL.replace('zoom=1.000', 'zoom=1.050'));
    arrive(ORIGINAL.replace('zoom=1.000', 'zoom=1.100'));
    undo();
    expect(panel.getEditorSource()).toBe(ORIGINAL);
    dispose();
  });
});
