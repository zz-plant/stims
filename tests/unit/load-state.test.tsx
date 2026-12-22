/**
 * LoadState is the one way a panel says that something did not load or
 * matched nothing. A failed load is announced, and offers a second try when
 * the panel can make one.
 */
import { describe, expect, test } from 'bun:test';
import { LoadState } from '../../src/js/frontend/ui/LoadState.tsx';
import { renderWorkspace } from '../frontend-harness.tsx';

function buttonNamed(container: HTMLElement, name: string) {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === name,
  );
}

describe('LoadState', () => {
  test('a failed load is announced and offers to try again', () => {
    let retries = 0;
    const view = renderWorkspace(
      <LoadState
        kind="error"
        title="The preset list didn't load"
        detail="Network error"
        onRetry={() => {
          retries += 1;
        }}
      />,
    );
    try {
      const state = view.container.querySelector('[data-load-state="error"]');
      expect(state?.getAttribute('role')).toBe('alert');
      expect(view.text()).toContain("The preset list didn't load");
      expect(view.text()).toContain('Network error');
      view.click(buttonNamed(view.container, 'Try again'));
      expect(retries).toBe(1);
    } finally {
      view.dispose();
    }
  });

  test('while a second try runs, the button says so and waits', () => {
    const view = renderWorkspace(
      <LoadState kind="error" title="Failed" onRetry={() => {}} retrying />,
    );
    try {
      const button = buttonNamed(view.container, 'Trying again…');
      expect(button).toBeTruthy();
      expect(button?.disabled).toBe(true);
    } finally {
      view.dispose();
    }
  });

  test('an empty result is not an alert, and carries its own action', () => {
    const view = renderWorkspace(
      <LoadState
        kind="empty"
        title="Nothing matches that"
        action={
          <button type="button" className="ctl-btn">
            Clear filters
          </button>
        }
      />,
    );
    try {
      const state = view.container.querySelector('[data-load-state="empty"]');
      expect(state?.hasAttribute('role')).toBe(false);
      expect(buttonNamed(view.container, 'Clear filters')).toBeTruthy();
      expect(buttonNamed(view.container, 'Try again')).toBeUndefined();
    } finally {
      view.dispose();
    }
  });
});
