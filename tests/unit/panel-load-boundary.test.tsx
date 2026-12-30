import { afterEach, expect, spyOn, test } from 'bun:test';
import { createElement, lazy, Suspense } from 'react';
import { StimsErrorBoundary } from '../../src/js/frontend/ErrorBoundary.tsx';
import { PanelLoadBoundary } from '../../src/js/frontend/PanelLoadBoundary.tsx';
import { renderWorkspace } from '../frontend-harness.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** An app with music playing and one panel, whose code fails with `message`. */
async function openPanelThatFails(message: string) {
  const quiet = spyOn(console, 'error').mockImplementation(() => {});
  cleanups.push(() => quiet.mockRestore());
  const Panel = lazy(() => Promise.reject(new Error(message)));
  const rendered = renderWorkspace(
    createElement(
      StimsErrorBoundary,
      null,
      createElement('p', { id: 'music' }, 'playing'),
      createElement(
        PanelLoadBoundary,
        null,
        createElement(Suspense, { fallback: null }, createElement(Panel)),
      ),
    ),
  );
  cleanups.push(() => rendered.dispose());
  const { container } = rendered;
  for (let i = 0; i < 100 && !container.querySelector('button'); i += 1) {
    await Bun.sleep(5);
  }
  return container;
}

test.each([
  'Failed to fetch dynamically imported module: https://toil.fyi/assets/x.js',
  'error loading dynamically imported module: https://toil.fyi/assets/x.js',
  'Importing a module script failed.',
  'Unable to preload CSS for /assets/x.css',
])(
  'a panel that never arrived leaves the rest running: %s',
  async (message) => {
    const app = await openPanelThatFails(message);

    expect(app.querySelector('#music')?.textContent).toBe('playing');
    expect(app.querySelector('[role="alert"]')?.textContent).toContain(
      'This panel couldn’t load',
    );
  },
);

test('a panel that breaks still reaches the app’s error screen', async () => {
  const app = await openPanelThatFails('undefined is not a function');

  expect(app.querySelector('#music')).toBeNull();
  expect(app.textContent).toContain('Unexpected error');
});
