import { describe, expect, mock, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { VisualSessionState } from '../../src/js/core/visual-session.ts';
import {
  type SavedConfigurationEntry,
  VisualSessionControls,
  type VisualSessionControlsProps,
} from '../../src/js/frontend/VisualSessionControls.tsx';

/**
 * What a viewer sees in a session without sound: the preview names that
 * nothing moves until they start it, and each phase offers the right verb.
 */
const base: VisualSessionState = {
  driver: 'autonomous',
  phase: 'preview',
  seed: 1,
  audioOutput: 'none',
  audioModulation: false,
  touchInput: false,
  reducedMotionDefault: false,
};

function render(
  session: VisualSessionState | null,
  extra: Partial<VisualSessionControlsProps> = {},
) {
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const handlers = {
    onStart: mock(() => {}),
    onPause: mock(() => {}),
    onResume: mock(() => {}),
    onStill: mock(() => {}),
    onMove: mock(() => {}),
    onExit: mock(() => {}),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(VisualSessionControls, { session, ...handlers, ...extra }),
    );
  });
  const buttons = () =>
    [...container.querySelectorAll('button')].map((b) => b.textContent);
  const press = (label: string) => {
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === label,
    );
    if (!button) throw new Error(`No ${label} button`);
    act(() => button.click());
  };
  const cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  return { container, handlers, buttons, press, cleanup };
}

describe('visual session controls', () => {
  test('the preview says nothing moves until started, and Start starts it', () => {
    const view = render(base);
    expect(view.container.textContent).toContain(
      'Nothing moves or sounds until you start it.',
    );
    expect(view.buttons()).toEqual(['Start', 'Still', 'Exit']);
    view.press('Start');
    expect(view.handlers.onStart).toHaveBeenCalledTimes(1);
    view.cleanup();
  });

  test('running offers Pause; paused offers Resume', () => {
    const running = render({ ...base, phase: 'running' });
    expect(running.buttons()).toEqual(['Pause', 'Still', 'Exit']);
    running.press('Pause');
    expect(running.handlers.onPause).toHaveBeenCalledTimes(1);
    running.cleanup();

    const paused = render({ ...base, phase: 'paused' });
    expect(paused.buttons()).toEqual(['Resume', 'Still', 'Exit']);
    paused.press('Resume');
    expect(paused.handlers.onResume).toHaveBeenCalledTimes(1);
    paused.cleanup();
  });

  test('a reduced-motion start says why it is still and offers to allow motion', () => {
    const view = render({
      ...base,
      driver: 'still',
      reducedMotionDefault: true,
    });
    expect(view.container.textContent).toContain('reduced motion');
    expect(view.buttons()).toEqual(['Allow motion', 'Exit']);
    view.press('Allow motion');
    expect(view.handlers.onMove).toHaveBeenCalledTimes(1);
    expect(view.handlers.onStart).not.toHaveBeenCalled();
    view.cleanup();
  });

  test('Exit leaves the session', () => {
    const view = render({ ...base, phase: 'running' });
    view.press('Exit');
    expect(view.handlers.onExit).toHaveBeenCalledTimes(1);
    view.cleanup();
  });

  test('renders nothing without a session', () => {
    const view = render(null);
    expect(view.container.innerHTML).toBe('');
    view.cleanup();
  });

  describe('experience configurations', () => {
    function configurable(saved = [{ id: 'evening', name: 'Evening' }]) {
      let stored = [...saved];
      const extra = {
        configurableScene: 'Living Geometry',
        listSavedConfigurations: () => stored,
        onSaveConfiguration: mock(async (name: string) => {
          stored = [{ id: 'new', name }, ...stored];
          return true;
        }),
        onCopyConfigurationLink: mock(() => {}),
        onLoadConfiguration: mock((_id: string) => {}),
        onDeleteConfiguration: mock(({ id }: SavedConfigurationEntry) => {
          stored = stored.filter((entry) => entry.id !== id);
        }),
      };
      return { extra, view: render(base, extra) };
    }

    test('a reference scene offers save, share and its saved settings', () => {
      const { extra, view } = configurable();
      expect(view.buttons()).toContain('Save settings');
      view.press('Copy link');
      expect(extra.onCopyConfigurationLink).toHaveBeenCalledTimes(1);
      view.press('Restore');
      expect(extra.onLoadConfiguration).toHaveBeenCalledWith('evening');
      view.cleanup();
    });

    test('saving asks for a name and lists the new configuration', async () => {
      const { extra, view } = configurable([]);
      expect(view.buttons()).not.toContain('Restore');
      view.press('Save settings');
      const input = view.container.querySelector('input');
      expect(input?.value).toBe('Living Geometry');
      const form = view.container.querySelector('form');
      await act(async () => {
        form?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });
      expect(extra.onSaveConfiguration).toHaveBeenCalledWith('Living Geometry');
      expect(view.buttons()).toContain('Restore');
      expect(view.container.querySelector('option')?.textContent).toBe(
        'Living Geometry',
      );
      view.cleanup();
    });

    test('Delete takes a second press and removes the chosen entry', () => {
      const { extra, view } = configurable([
        { id: 'evening', name: 'Evening' },
        { id: 'morning', name: 'Morning' },
      ]);
      const select = view.container.querySelector('select');
      if (!select) throw new Error('No saved list');
      act(() => {
        select.value = 'morning';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      view.press('Delete');
      expect(extra.onDeleteConfiguration).not.toHaveBeenCalled();
      view.press('Delete for good');
      expect(extra.onDeleteConfiguration).toHaveBeenCalledWith({
        id: 'morning',
        name: 'Morning',
      });
      expect(
        [...view.container.querySelectorAll('option')].map(
          (option) => option.textContent,
        ),
      ).toEqual(['Evening']);

      view.press('Delete');
      view.press('Delete for good');
      expect(view.container.querySelector('select')).toBeNull();
      expect(view.buttons()).not.toContain('Delete');
      view.cleanup();
    });

    test('other presets offer no configuration controls', () => {
      const view = render(base, {
        configurableScene: null,
        onSaveConfiguration: async () => true,
        onCopyConfigurationLink: () => {},
        onLoadConfiguration: () => {},
        onDeleteConfiguration: () => {},
      });
      expect(view.buttons()).toEqual(['Start', 'Still', 'Exit']);
      view.cleanup();
    });

    test('a refused configuration says why', () => {
      const view = render(base, {
        configuration: {
          state: 'error',
          message:
            'This configuration was saved for a different revision of Living Geometry, so it was not applied.',
        },
      });
      expect(view.container.textContent).toContain('so it was not applied');
      view.cleanup();
    });

    test('a playing configuration names itself and any ceiling it cannot meet', () => {
      const view = render(base, {
        configuration: {
          state: 'active',
          id: 'evening',
          title: 'Evening',
          sceneTitle: 'Living Geometry',
          unmetCeilings: [
            "Living Geometry can't be dimmed below 0.2 brightness.",
          ],
        },
      });
      expect(view.container.textContent).toContain(
        '“Evening” on Living Geometry.',
      );
      expect(view.container.textContent).toContain("can't be dimmed below");
      view.cleanup();
    });
  });
});
