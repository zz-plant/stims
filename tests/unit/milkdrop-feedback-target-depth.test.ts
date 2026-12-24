import { describe, expect, test } from 'bun:test';
import type { RenderTarget } from 'three';
import { createSharedMilkdropFeedbackManager } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import { createMilkdropWebGPUFeedbackManager } from '../../src/js/milkdrop/feedback-manager-webgpu.ts';
import { WEBGL_MILKDROP_BACKEND_BEHAVIOR } from '../../src/js/milkdrop/renderer-adapter.ts';

// Only the scene target has geometry drawn into it with depth testing. Every
// other feedback target is written by fullscreen-quad passes, where a depth
// attachment is cleared and stored each pass and changes no pixel.
describe('milkdrop feedback target depth attachments', () => {
  test('WebGL feedback keeps depth on the scene target only', () => {
    const manager = createSharedMilkdropFeedbackManager(
      320,
      180,
      WEBGL_MILKDROP_BACKEND_BEHAVIOR,
    ) as unknown as {
      sceneTarget: RenderTarget;
      warpTarget: RenderTarget;
      warpUvTarget: RenderTarget;
      targets: RenderTarget[];
      displayTarget: RenderTarget;
      blurTargets: RenderTarget[];
      blurHTargets: RenderTarget[];
      dispose: () => void;
    };

    try {
      expect(manager.sceneTarget.depthBuffer).toBe(true);
      const fullscreenOnly = [
        manager.warpTarget,
        manager.warpUvTarget,
        ...manager.targets,
        manager.displayTarget,
        ...manager.blurTargets,
        ...manager.blurHTargets,
      ];
      expect(fullscreenOnly).toHaveLength(11);
      for (const target of fullscreenOnly) {
        expect(target.depthBuffer).toBe(false);
      }
    } finally {
      manager.dispose();
    }
  });

  test('WebGPU feedback keeps depth on the scene target only', () => {
    const manager = createMilkdropWebGPUFeedbackManager(
      320,
      180,
    ) as unknown as {
      sceneTarget: RenderTarget;
      targets: RenderTarget[];
      displayTargets: RenderTarget[];
      warpTarget: RenderTarget;
      blurTargets: RenderTarget[];
      blurHTargets: RenderTarget[];
      dispose: () => void;
    };

    try {
      expect(manager.sceneTarget.depthBuffer).toBe(true);
      const fullscreenOnly = [
        ...manager.targets,
        ...manager.displayTargets,
        manager.warpTarget,
        ...manager.blurTargets,
        ...manager.blurHTargets,
      ];
      expect(fullscreenOnly).toHaveLength(11);
      for (const target of fullscreenOnly) {
        expect(target.depthBuffer).toBe(false);
      }
    } finally {
      manager.dispose();
    }
  });
});
