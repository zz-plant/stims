import { describe, expect, jest, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { AudioMatchToast } from '../../src/js/frontend/AudioMatchToast.tsx';
import {
  ContextualHelp,
  useHelpHints,
} from '../../src/js/frontend/ContextualHelp.tsx';
import { WorkspaceToast } from '../../src/js/frontend/WorkspaceToast.tsx';
import { resetDeviceDetectCache } from '../../src/js/utils/browser/device-detect.ts';

describe('passive first-use guidance', () => {
  test('WorkspaceToast and ContextualHelp render passive status surfaces with no dismiss buttons', () => {
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          createElement(
            'div',
            null,
            createElement(WorkspaceToast, {
              toast: { message: 'Preset saved', tone: 'info' },
            }),
            createElement(ContextualHelp, {
              anchor: 'stage',
              hint: {
                id: 'first-play',
                message: 'Press → for another preset',
                autoHideMs: 7000,
                anchor: 'stage',
              },
            }),
            createElement(ContextualHelp, {
              anchor: 'panel',
              hint: {
                id: 'first-play',
                message: 'Press → for another preset',
                autoHideMs: 7000,
                anchor: 'stage',
              },
            }),
          ),
        );
      });

      expect(
        container.querySelector('.stims-shell__toast')?.textContent,
      ).toContain('Preset saved');
      expect(container.querySelectorAll('button')).toHaveLength(0);
      expect(container.querySelectorAll('[data-anchor="stage"]')).toHaveLength(
        1,
      );
      // A stage-addressed hint must not render in the panel slot.
      expect(container.querySelectorAll('[data-anchor="panel"]')).toHaveLength(
        0,
      );
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  test('useHelpHints shows an unseen hint once, auto-hides it, and remembers it across triggers', () => {
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.removeItem('stims:seen-hints');
    jest.useFakeTimers();

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let triggerShow: ((id: string) => void) | null = null;

    function Harness() {
      const { visibleHint, showHint } = useHelpHints();
      triggerShow = showHint;
      return createElement(ContextualHelp, {
        hint: visibleHint,
        anchor: 'stage',
      });
    }

    try {
      act(() => root.render(createElement(Harness)));
      expect(container.querySelector('[data-anchor="stage"]')).toBeNull();

      act(() => triggerShow?.('first-play'));
      expect(
        container.querySelector('[data-anchor="stage"]')?.textContent,
      ).toContain('for another preset');

      act(() => {
        jest.advanceTimersByTime(7500);
      });
      expect(container.querySelector('[data-anchor="stage"]')).toBeNull();

      // Re-triggering the same hint stays quiet because it was already seen.
      act(() => triggerShow?.('first-play'));
      expect(container.querySelector('[data-anchor="stage"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
      localStorage.removeItem('stims:seen-hints');
      jest.useRealTimers();
    }
  });

  test('the editor hint holds its place until dismissed, and phones skip it', () => {
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.removeItem('stims:seen-hints');
    jest.useFakeTimers();
    const userAgent = navigator.userAgent;
    const setUserAgent = (value: string) => {
      Object.defineProperty(navigator, 'userAgent', {
        value,
        configurable: true,
      });
      resetDeviceDetectCache();
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let help: ReturnType<typeof useHelpHints> | null = null;
    function Harness() {
      help = useHelpHints(true);
      return createElement(ContextualHelp, {
        hint: help.visibleHint,
        anchor: 'panel',
      });
    }
    const hint = () => container.querySelector('[data-anchor="panel"]');

    try {
      act(() => root.render(createElement(Harness)));
      setUserAgent('Mozilla/5.0 (Linux; Android 16; Pixel 9) Mobile');
      act(() => help?.showHint('editor-open'));
      expect(hint()).toBeNull();

      setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
      act(() => help?.showHint('editor-open'));
      act(() => {
        jest.advanceTimersByTime(60_000);
      });
      expect(hint()?.textContent).toContain('Edits run live');
      act(() => help?.dismissHint());
      expect(hint()).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
      setUserAgent(userAgent);
      localStorage.removeItem('stims:seen-hints');
      jest.useRealTimers();
    }
  });

  test('the audio-match toast self-clears, pauses while held, and can be dismissed while held', () => {
    (
      globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    jest.useFakeTimers();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let dismissed = 0;
    const render = () =>
      act(() =>
        root.render(
          createElement(AudioMatchToast, {
            match: { presetId: 'p', name: 'Match' },
            onSelect: () => {},
            onDismiss: () => {
              dismissed += 1;
            },
          }),
        ),
      );

    try {
      render();
      const toast = container.querySelector('.stims-shell__audio-match');
      expect(toast).not.toBeNull();

      act(() => {
        toast?.dispatchEvent(new Event('pointerover', { bubbles: true }));
      });
      act(() => {
        jest.advanceTimersByTime(60_000);
      });
      expect(dismissed).toBe(0);

      act(() => {
        toast?.dispatchEvent(new Event('pointerout', { bubbles: true }));
      });
      act(() => {
        jest.advanceTimersByTime(60_000);
      });
      expect(dismissed).toBe(1);

      act(() => {
        toast?.dispatchEvent(new Event('pointerover', { bubbles: true }));
      });
      const dismiss = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss suggestion"]',
      );
      expect(dismiss).not.toBeNull();
      act(() => dismiss?.click());
      expect(dismissed).toBe(2);
    } finally {
      act(() => root.unmount());
      container.remove();
      jest.useRealTimers();
    }
  });
});
