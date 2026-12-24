import { expect, test } from 'bun:test';
import { Camera, Scene } from 'three';
import { createSharedMilkdropFeedbackManager } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import { WEBGL_MILKDROP_BACKEND_BEHAVIOR } from '../../src/js/milkdrop/renderer-adapter.ts';

// The flash audit, previews and thumbnails call gl.readPixels after a frame,
// and it reads whatever is bound. A frame that ended on a blur buffer had
// presets that flash 20 times a second rated as not flashing at all.
test('a frame with blur passes ends with the screen bound', () => {
  const manager = createSharedMilkdropFeedbackManager(
    64,
    36,
    WEBGL_MILKDROP_BACKEND_BEHAVIOR,
  ) as unknown as {
    blurEnabled: boolean;
    profile: { feedbackSoftness: number };
    blurTargets: unknown[];
    render: (renderer: unknown, scene: Scene, camera: Camera) => void;
    dispose: () => void;
  };
  manager.blurEnabled = true;
  let bound: unknown = null;
  const drawnInto: unknown[] = [];

  try {
    expect(manager.profile.feedbackSoftness).toBeGreaterThan(0.01);
    manager.render(
      {
        setRenderTarget: (target: unknown) => {
          bound = target;
        },
        render: () => drawnInto.push(bound),
        getContext: () => ({ getExtension: () => null }),
      },
      new Scene(),
      new Camera(),
    );
    // The blur did run, and the screen was drawn after it.
    expect(drawnInto).toContain(manager.blurTargets.at(-1));
    expect(drawnInto.at(-1)).toBe(null);
    expect(bound).toBe(null);
  } finally {
    manager.dispose();
  }
});
