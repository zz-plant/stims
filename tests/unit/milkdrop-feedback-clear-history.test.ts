import { expect, test } from 'bun:test';
import { createSharedMilkdropFeedbackManager } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import { WEBGL_MILKDROP_BACKEND_BEHAVIOR } from '../../src/js/milkdrop/renderer-adapter.ts';

// A capture that resets the clock must not start from the last preset's
// picture. The display and blur targets are read by the next frame's shaders,
// so they count as history as much as the feedback pair does.
test('clearHistory empties every WebGL target the next frame can read', () => {
  const manager = createSharedMilkdropFeedbackManager(
    320,
    180,
    WEBGL_MILKDROP_BACKEND_BEHAVIOR,
  ) as unknown as {
    targets: unknown[];
    warpTarget: unknown;
    sceneTarget: unknown;
    displayTarget: unknown;
    blurTargets: unknown[];
    blurHTargets: unknown[];
    lastRenderer: unknown;
    clearHistory: () => void;
    dispose: () => void;
  };
  let bound: unknown = null;
  const cleared = new Set<unknown>();
  manager.lastRenderer = {
    setRenderTarget: (target: unknown) => {
      bound = target;
    },
    clear: () => cleared.add(bound),
  };

  try {
    manager.clearHistory();
    for (const target of [
      ...manager.targets,
      manager.warpTarget,
      manager.sceneTarget,
      manager.displayTarget,
      ...manager.blurTargets,
      ...manager.blurHTargets,
    ]) {
      expect(cleared.has(target)).toBe(true);
    }
    expect(bound).toBe(null);
  } finally {
    manager.dispose();
  }
});
