import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  EditorPanel,
  type EditorPanelCallbacks,
} from '../../src/js/milkdrop/overlay/editor-panel.ts';
import type {
  MilkdropDiagnostic,
  MilkdropEditorSessionState,
} from '../../src/js/milkdrop/types.ts';

/**
 * The editor panel's toolbar, Escape and status line, as a keyboard and a
 * screen reader meet them. Before: Escape out of the code parked focus on
 * Apply, above the code, so the next Tab went back in and indented the
 * preset; no state change was announced, "Holding last good frame"
 * included; and the link control the guide pointed at was in a menu.
 */
describe('editor panel keyboard, toolbar and status', () => {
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

  const callbacks = (): EditorPanelCallbacks => ({
    onEditorSourceChange: mock(() => {}),
    onDuplicatePreset: mock(() => {}),
    onExport: mock(() => {}),
    onDeletePreset: mock(() => {}),
    onRequestImport: mock(() => {}),
    onCopyShareLink: mock(() => {}),
  });

  /** Runs `body` against a panel attached to the document, then removes it. */
  const withPanel = async (body: (panel: EditorPanel) => unknown) => {
    const panel = new EditorPanel(callbacks());
    document.body.append(panel.element);
    try {
      await body(panel);
    } finally {
      panel.dispose();
      panel.element.remove();
    }
  };

  const error = (line: number): MilkdropDiagnostic => ({
    severity: 'error',
    code: 'unclosed_paren',
    message: `Unclosed parenthesis at line ${line}.`,
    line,
  });

  const state = (
    overrides: Partial<MilkdropEditorSessionState> = {},
  ): MilkdropEditorSessionState => ({
    source: 'zoom=1.0\nrot=0.0\n',
    diagnostics: [],
    latestCompiled: null,
    activeCompiled: null,
    dirty: false,
    ...overrides,
  });

  const viewOf = (panel: EditorPanel): EditorView => {
    const dom = panel.element.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view) throw new Error('the panel did not mount its CodeMirror view');
    return view;
  };

  /** A keystroke's worth of text, then the panel's 80ms repaint. */
  const typeAndPause = async (panel: EditorPanel, text: string) => {
    const view = viewOf(panel);
    view.dispatch({
      changes: { from: view.state.doc.length, insert: text },
      annotations: Transaction.userEvent.of('input.type'),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
  };

  const statusLine = (panel: EditorPanel) =>
    panel.element.querySelector('.stims-editor__state') as HTMLElement;
  /** What assistive tech reads from the status line: its text, minus the
   * parts hidden from it. */
  const heard = (element: HTMLElement) =>
    Array.from(element.childNodes)
      .filter(
        (node) =>
          node.nodeType !== 1 ||
          (node as HTMLElement).getAttribute('aria-hidden') !== 'true',
      )
      .map((node) => node.textContent)
      .join('');

  test('Escape out of the code lands after it, not on Apply above it', () =>
    withPanel((panel) => {
      panel.setSessionState(state());
      const view = viewOf(panel);
      view.contentDOM.focus();
      // happy-dom exposes its constructors on `window`, not on the module's
      // own global scope the way a browser does.
      const KeyboardEventCtor =
        window.KeyboardEvent ?? globalThis.KeyboardEvent;
      view.contentDOM.dispatchEvent(
        new KeyboardEventCtor('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );

      const focused = document.activeElement as HTMLElement | null;
      expect(focused?.closest('.stims-editor__problems')).not.toBeNull();
      expect(focused?.tagName).toBe('BUTTON');
      // Past the code in document order, so Tab moves on to the dock and
      // Shift+Tab is the way back in.
      expect(
        view.dom.compareDocumentPosition(focused as Node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }));

  test('the preset menu exposes find, go-to-line, problem, format and comment actions', () =>
    withPanel((panel) => {
      panel.setSessionState(state());
      const menu = panel.element.querySelector('[role="menu"]') as HTMLElement;
      const items = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      for (const label of [
        'Find in code',
        'Go to line',
        'Next problem',
        'Previous problem',
        'Format preset',
        'Toggle line comment',
      ]) {
        expect(
          items.some((item) => item.textContent?.startsWith(label)),
          label,
        ).toBe(true);
      }
    }));

  test('Format preset rewrites the source and reports it', () =>
    withPanel((panel) => {
      panel.setSessionState(state({ source: 'zoom=1.0\nrot=0.0\n' }));
      const menu = panel.element.querySelector('[role="menu"]') as HTMLElement;
      const format = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent?.startsWith('Format preset'));
      format?.click();
      expect(panel.getEditorSource()).toContain('title="MilkDrop Session"');
      expect(panel.getEditorSource()).toContain('zoom=1');
      expect(
        panel.element.querySelector('.stims-editor__action-notice')
          ?.textContent,
      ).toContain('Formatted preset code');
    }));

  test('Toggle line comment comments the current line', () =>
    withPanel((panel) => {
      panel.setSessionState(state({ source: 'zoom=1.0\nrot=0.0\n' }));
      const menu = panel.element.querySelector('[role="menu"]') as HTMLElement;
      const comment = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent?.startsWith('Toggle line comment'));
      comment?.click();
      expect(panel.getEditorSource().split('\n')[0]).toMatch(/^\/\/ /);
    }));

  test('Copy link is on the toolbar; Jump to variable is in the menu', () =>
    withPanel((panel) => {
      panel.setSessionState(state());
      const toolbar = panel.element.querySelector(
        '.stims-editor__toolbar',
      ) as HTMLElement;
      const menu = toolbar.querySelector('[role="menu"]') as HTMLElement;
      const outsideMenu = Array.from(
        toolbar.querySelectorAll<HTMLButtonElement>('button'),
      ).filter((button) => !menu.contains(button));

      expect(outsideMenu.map((button) => button.textContent)).toContain(
        'Copy link',
      );
      expect(
        outsideMenu.some((button) =>
          button.textContent?.includes('Jump to variable'),
        ),
      ).toBe(false);

      const jump = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent?.startsWith('Jump to variable'));
      expect(jump).toBeDefined();
      jump?.click();
      const input = panel.element.querySelector('.stims-editor__jump-input');
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);
    }));

  test('the status line announces errors and their count', () =>
    withPanel((panel) => {
      const line = statusLine(panel);
      expect(line.getAttribute('role')).toBe('status');

      panel.setSessionState(state());
      expect(heard(line)).toBe('Synced');

      panel.setSessionState(state({ dirty: true, diagnostics: [error(1)] }));
      expect(heard(line)).toBe('Holding last good frame: 1 error');

      panel.setSessionState(
        state({ dirty: true, diagnostics: [error(1), error(2)] }),
      );
      expect(heard(line)).toBe('Holding last good frame: 2 errors');

      panel.setSessionState(state({ dirty: true }));
      expect(heard(line)).toBe('Draft live');
    }));

  test('a pause in typing is shown as Queued but not announced', () =>
    withPanel(async (panel) => {
      panel.setSessionState(state({ dirty: true }));
      const line = statusLine(panel);
      const note = panel.element.querySelector(
        '.stims-editor__note',
      ) as HTMLElement;
      expect(note.getAttribute('role')).toBe('status');
      expect(note.textContent).toBe(
        'Draft is live on stage and saved in this browser. Revert restores the original.',
      );

      await typeAndPause(panel, 'warp=0.1\n');

      expect(line.textContent).toContain('Queued');
      expect(heard(line)).toBe('Draft live');
      // The live note keeps saying the draft is live instead of flipping to
      // "Queued" at every pause.
      expect(note.textContent).toBe(
        'Draft is live on stage and saved in this browser. Revert restores the original.',
      );
    }));

  test('the first edit still teaches the apply shortcut', () =>
    withPanel(async (panel) => {
      panel.setSessionState(state());

      await typeAndPause(panel, 'warp=0.1\n');

      const note = panel.element.querySelector(
        '.stims-editor__note',
      ) as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(
        'Applies when you pause typing. Cmd/Ctrl+Enter applies it now.',
      );
    }));

  const press = (target: Element, key: string) => {
    const KeyboardEventCtor = window.KeyboardEvent ?? globalThis.KeyboardEvent;
    const event = new KeyboardEventCtor('keydown', {
      key,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  };

  // Compared here rather than in `expect`, which prints both DOM trees when
  // they differ and takes most of a minute over it.
  const hasFocus = (element: Element | undefined) =>
    document.activeElement === element;

  const openPresetMenu = (panel: EditorPanel) => {
    const button = panel.element.querySelector(
      '[aria-label="Preset actions"]',
    ) as HTMLButtonElement;
    const menu = panel.element.querySelector('[role="menu"]') as HTMLElement;
    button.click();
    const item = (label: string) =>
      Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((entry) => entry.textContent?.startsWith(label)) as
        | HTMLButtonElement
        | undefined;
    return { button, menu, item };
  };

  // The menu hides the row that holds focus, and a browser then drops focus
  // on the page: the next Tab started from nowhere, and a screen reader was
  // taken out of the editor.
  test('picking from the preset menu hands focus back to its button', () =>
    withPanel((panel) => {
      panel.setSessionState(state());
      const { button, menu, item } = openPresetMenu(panel);
      const keepA = item('Keep this as A');
      keepA?.focus();
      expect(hasFocus(keepA)).toBe(true);

      keepA?.click();

      expect(menu.hidden).toBe(true);
      expect(hasFocus(button)).toBe(true);
    }));

  test('Tab closes the preset menu and leaves from its button', () =>
    withPanel((panel) => {
      panel.setSessionState(state());
      const { button, menu } = openPresetMenu(panel);

      const event = press(document.activeElement as Element, 'Tab');

      expect(menu.hidden).toBe(true);
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(hasFocus(button)).toBe(true);
      // The browser's own Tab still has to run, or focus is stuck there.
      expect(event.defaultPrevented).toBe(false);
    }));

  test('Jump to variable names the row the arrows are on', () =>
    withPanel((panel) => {
      panel.setSessionState(
        state({ source: 'zoom=1.0\nrot=0.0\nper_frame_1=zoom=1.1;\n' }),
      );
      openPresetMenu(panel).item('Jump to variable')?.click();
      const input = document.activeElement as HTMLInputElement;
      /** The row a screen reader is told is highlighted. */
      const announced = () =>
        document.getElementById(
          input.getAttribute('aria-activedescendant') ?? '',
        );

      expect(input.getAttribute('role')).toBe('combobox');
      const list = document.getElementById(
        input.getAttribute('aria-controls') ?? '',
      );
      expect(list?.getAttribute('role')).toBe('listbox');
      expect(list?.getAttribute('aria-label')).toBeTruthy();
      expect(announced()?.textContent).toContain('zoom');

      let scrolledTo = 0;
      (list?.children[1] as HTMLElement).scrollIntoView = () => {
        scrolledTo += 1;
      };
      press(input, 'ArrowDown');
      expect(announced()?.textContent).toContain('rot');
      expect(announced()?.getAttribute('aria-selected')).toBe('true');
      // The list shows about eight of its ten rows, so the row has to be
      // brought into view as well as named.
      expect(scrolledTo).toBe(1);

      input.value = 'nothing-is-called-this';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(announced()?.textContent).toBe('No assignments match');
    }));

  test('all eleven panes are still there, in four groups', () =>
    withPanel((panel) => {
      const tabs = Array.from(
        panel.element.querySelectorAll<HTMLElement>('[role="tab"]'),
      );
      expect(
        tabs
          .filter((tab) => tab.closest('.stims-editor__tabs'))
          .map((tab) => tab.textContent),
      ).toEqual(['Tune', 'Understand', 'Write', 'Advanced']);
      expect(tabs.map((tab) => tab.dataset.pane).filter(Boolean)).toEqual([
        'tune',
        'outline',
        'links',
        'inspect',
        'insert',
        'reference',
        'assist',
        'history',
        'shader',
        'compat',
        'textures',
      ]);
    }));
});
