import { describe, expect, test } from 'bun:test';
import type { RenderTarget } from 'three';
import { createSharedMilkdropFeedbackManager } from '../../src/js/milkdrop/feedback-manager-shared.ts';
import { WEBGL_MILKDROP_BACKEND_BEHAVIOR } from '../../src/js/milkdrop/renderer-adapter.ts';

// three.js treats any `samples > 0` as MSAA. Without
// WEBGL_multisampled_render_to_texture (desktop browsers, iOS Safari) a
// one-sample target gets a hidden multisampled renderbuffer the size of the
// texture plus a resolve blit every frame, and anti-aliases nothing.
describe('milkdrop feedback target multisampling', () => {
  test('WebGL feedback targets carry no single-sample MSAA', () => {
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
      const all = [
        manager.sceneTarget,
        manager.warpTarget,
        manager.warpUvTarget,
        ...manager.targets,
        manager.displayTarget,
        ...manager.blurTargets,
        ...manager.blurHTargets,
      ];
      expect(all).toHaveLength(12);
      expect(all.map((target) => target.samples)).toEqual(
        new Array(12).fill(0),
      );
    } finally {
      manager.dispose();
    }
  });
});
