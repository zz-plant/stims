/**
 * Every modal dialog closes the same three ways: the × in its header, Escape,
 * and a tap on the backdrop beside the card.
 *
 * Each dialog used to wire those by hand, and one added without a piece
 * shipped without it (the command palette had no ×). The dialogs now go
 * through `ShellDialog` / `useShellDialog`; these tests hold each real dialog
 * to the contract, so a dialog that drops off the shell fails here.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { act, createRef } from 'react';
import { CommandPalette } from '../../src/js/frontend/CommandPalette.tsx';
import { CreditsDialog } from '../../src/js/frontend/CreditsDialog.tsx';
import { ManageSetsDialog } from '../../src/js/frontend/ManageSetsDialog.tsx';
import { PacedBreathingLayer } from '../../src/js/frontend/PacedBreathingLayer.tsx';
import {
  getBreathingSetupRequest,
  openBreathingSetup,
} from '../../src/js/frontend/paced-breathing.ts';
import { SharedSetDialog } from '../../src/js/frontend/SharedSetDialog.tsx';
import { ShortcutsDialog } from '../../src/js/frontend/ShortcutsDialog.tsx';
import { ShellDialog } from '../../src/js/frontend/ui/ShellDialog.tsx';
import {
  buildTestPaletteActions,
  type RenderedWorkspace,
  renderWorkspace,
} from '../frontend-harness.tsx';

let view: RenderedWorkspace | null = null;
afterEach(() => {
  view?.dispose();
  view = null;
});

function pressEscape() {
  const event = new Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'key', { value: 'Escape' });
  act(() => {
    document.dispatchEvent(event);
  });
}

function closeButton(): HTMLButtonElement | null {
  return (
    view?.container.querySelector<HTMLButtonElement>(
      '[role="dialog"] .stims-shell__dialog-close',
    ) ?? null
  );
}

type Case = { name: string; render: (onClose: () => void) => ReactNode };

const cases: Case[] = [
  {
    name: 'About Stims',
    render: (onClose) => (
      <CreditsDialog open onClose={onClose} creditsRef={createRef()} />
    ),
  },
  {
    name: 'Shortcuts',
    render: (onClose) => (
      <ShortcutsDialog open onClose={onClose} shortcutsRef={createRef()} />
    ),
  },
  {
    name: 'Preset sets',
    render: (onClose) => (
      <ManageSetsDialog
        open
        onClose={onClose}
        currentQueueIds={[]}
        onLoadQueue={() => {}}
        onNotify={() => {}}
      />
    ),
  },
  {
    name: 'Shared set',
    render: (onClose) => (
      <SharedSetDialog
        open
        onClose={onClose}
        payload={{ v: 1, title: 'Reprise', presets: ['a'] }}
        catalog={[{ id: 'a', title: 'Alpha' }]}
        existingQueueCount={0}
        onLoadQueue={() => {}}
        onSaveSet={() => {}}
      />
    ),
  },
];

describe.each(cases)('$name dialog', ({ render }) => {
  test('is a named modal dialog with a × in its header', () => {
    view = renderWorkspace(render(() => {}));
    const dialog = view.container.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(
      dialog?.getAttribute('aria-label') ||
        dialog?.getAttribute('aria-labelledby'),
    ).toBeTruthy();
    expect(closeButton()?.getAttribute('aria-label')).toMatch(/^Close /);
  });

  test('closes from the ×, from Escape and from the backdrop', () => {
    let closed = 0;
    view = renderWorkspace(render(() => closed++));
    view.click(closeButton());
    expect(closed).toBe(1);
    pressEscape();
    expect(closed).toBe(2);
    view.click(view.container.querySelector('[data-shell-overlay]'));
    expect(closed).toBe(3);
  });

  test('a tap on the card itself does not close it', () => {
    let closed = 0;
    view = renderWorkspace(render(() => closed++));
    view.click(view.container.querySelector('[role="dialog"]'));
    expect(closed).toBe(0);
  });
});

test('paced breathing setup closes from its ×', () => {
  openBreathingSetup({ rate: 6 });
  view = renderWorkspace(<PacedBreathingLayer liveMode />);
  expect(getBreathingSetupRequest()).not.toBeNull();
  view.click(closeButton());
  expect(getBreathingSetupRequest()).toBeNull();
});

test('the command palette has a × beside its field', () => {
  let closed = 0;
  view = renderWorkspace(
    <CommandPalette
      open
      onClose={() => closed++}
      actions={buildTestPaletteActions()}
    />,
  );
  const close = view.byLabel('Close command palette');
  expect(close).not.toBeNull();
  view.click(close);
  expect(closed).toBe(1);
  pressEscape();
  expect(closed).toBe(2);
});

test('a busy dialog ignores a stray backdrop tap but still closes from the ×', () => {
  let closed = 0;
  view = renderWorkspace(
    <ShellDialog
      onClose={() => closed++}
      label="Uploading"
      closeLabel="Cancel upload"
      heading={<h2>Uploading</h2>}
      closeOnBackdrop={false}
    >
      <p>Working</p>
    </ShellDialog>,
  );
  view.click(view.container.querySelector('[data-shell-overlay]'));
  expect(closed).toBe(0);
  view.click(view.byLabel('Cancel upload'));
  expect(closed).toBe(1);
});

test('a closed dialog renders nothing and does not claim Escape', () => {
  let closed = 0;
  view = renderWorkspace(
    <ShellDialog
      open={false}
      onClose={() => closed++}
      label="Hidden"
      closeLabel="Close hidden"
      heading={<h2>Hidden</h2>}
    >
      <p>Hidden</p>
    </ShellDialog>,
  );
  expect(view.container.querySelector('[role="dialog"]')).toBeNull();
  pressEscape();
  expect(closed).toBe(0);
});
