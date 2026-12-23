import { describe, expect, test } from 'bun:test';
import {
  createDockTabs,
  type DockGroup,
} from '../../src/js/milkdrop/overlay/editor-dock-tabs.ts';

/**
 * The dock's two rows of tabs: a group strip, and a pane row inside each group
 * that has more than one pane.
 */

const pane = (id: string, label: string) => ({
  id,
  label,
  content: document.createElement('div'),
});

function mountTabs() {
  const groups: DockGroup[] = [
    { id: 'tune', label: 'Tune', panes: [pane('tune', 'Tune')] },
    {
      id: 'write',
      label: 'Write',
      panes: [pane('insert', 'Insert'), pane('reference', 'Reference')],
    },
    {
      id: 'advanced',
      label: 'Advanced',
      panes: [pane('shader', 'Shader'), pane('textures', 'Textures')],
    },
  ];
  const opened: string[] = [];
  const tabs = createDockTabs(groups, (id) => opened.push(id));
  const root = document.createElement('div');
  root.append(tabs.strip, tabs.body);
  document.body.append(root);
  const tab = (id: string) => {
    const found = root.querySelector<HTMLButtonElement>(`#stims-editor-${id}`);
    if (!found) throw new Error(`no tab ${id}`);
    return found;
  };
  /** Panes on screen: not hidden, and not inside a hidden group. */
  const showing = () =>
    Array.from(root.querySelectorAll<HTMLElement>('.stims-editor__pane'))
      .filter((node) => !node.closest('[hidden]'))
      .map((node) => node.id.replace('stims-editor-pane-', ''));
  const press = (target: HTMLElement, key: string) => {
    const KeyboardEventCtor = window.KeyboardEvent ?? globalThis.KeyboardEvent;
    target.dispatchEvent(
      new KeyboardEventCtor('keydown', { key, bubbles: true }),
    );
  };
  return { tabs, root, tab, showing, press, opened };
}

describe('editor dock tabs', () => {
  test('one pane shows at a time, and each group reopens where it was left', () => {
    const { tab, showing, root } = mountTabs();
    expect(showing()).toEqual(['tune']);

    tab('group-write').click();
    expect(showing()).toEqual(['insert']);
    tab('tab-reference').click();
    expect(showing()).toEqual(['reference']);

    tab('group-advanced').click();
    expect(showing()).toEqual(['shader']);
    tab('group-write').click();
    expect(showing()).toEqual(['reference']);
    root.remove();
  });

  test('opening a pane by id brings its group forward', () => {
    const { tabs, tab, showing, opened, root } = mountTabs();
    tabs.select('textures');
    expect(showing()).toEqual(['textures']);
    expect(tabs.selected()).toBe('textures');
    expect(opened).toEqual(['textures']);
    expect(tab('group-advanced').getAttribute('aria-selected')).toBe('true');
    expect(tab('tab-textures').getAttribute('aria-selected')).toBe('true');

    tabs.select('no-such-pane');
    expect(showing()).toEqual(['textures']);
    root.remove();
  });

  test('arrows stay in their own row, and each row is one Tab stop', () => {
    const { tab, showing, press, root } = mountTabs();
    tab('tab-tune').focus();
    press(tab('tab-tune'), 'ArrowRight');
    expect(document.activeElement?.id).toBe('stims-editor-group-write');
    expect(showing()).toEqual(['insert']);

    tab('tab-insert').focus();
    press(tab('tab-insert'), 'ArrowLeft');
    expect(document.activeElement?.id).toBe('stims-editor-tab-reference');
    press(tab('tab-reference'), 'Home');
    expect(showing()).toEqual(['insert']);

    press(tab('group-write'), 'End');
    expect(document.activeElement?.id).toBe('stims-editor-group-advanced');
    for (const row of root.querySelectorAll('[role="tablist"]')) {
      expect(row.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(
        1,
      );
    }
    root.remove();
  });

  test('every tab names a panel that exists, and every panel its tab', () => {
    const { root } = mountTabs();
    const tabs = Array.from(root.querySelectorAll('[role="tab"]'));
    // Three groups, two of them with two panes.
    expect(tabs).toHaveLength(7);
    for (const node of tabs) {
      const panel = root.querySelector(
        `#${node.getAttribute('aria-controls')}`,
      );
      expect(panel?.getAttribute('role')).toBe('tabpanel');
      expect(panel?.getAttribute('aria-labelledby')).toBe(node.id);
    }
    root.remove();
  });

  test('a problem in a closed group counts on the group; a plain count does not', () => {
    const { tabs, tab, root } = mountTabs();
    tabs.badge('textures').setCount(3, 'muted');
    expect(tab('tab-textures').textContent).toBe('Textures · 3');
    expect(tab('group-advanced').textContent).toBe('Advanced');

    tabs.badge('shader').setCount(2, 'danger');
    expect(tab('tab-shader').textContent).toBe('Shader · 2');
    expect(tab('group-advanced').textContent).toBe('Advanced · 2');

    tabs.badge('shader').setCount(0, 'muted');
    expect(tab('tab-shader').textContent).toBe('Shader');
    expect(tab('group-advanced').textContent).toBe('Advanced');
    root.remove();
  });
});
