import { describe, expect, mock, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { VisualSessionState } from '../../src/js/core/visual-session.ts';
import { VisualSessionControls } from '../../src/js/frontend/VisualSessionControls.tsx';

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

function render(session: VisualSessionState | null) {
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
    root.render(createElement(VisualSessionControls, { session, ...handlers }));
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
});
