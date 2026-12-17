import { expect, test } from 'bun:test';
import { setGpuNameForTests } from '../../src/js/core/gpu-name.ts';
import {
  getFeedbackBackendProfile,
  WEBGL_MILKDROP_BACKEND_BEHAVIOR,
} from '../../src/js/milkdrop/backend-behavior.ts';
import {
  createMilkdropWebGLFeedbackManager,
  resolveWebGLFeedbackBehavior,
} from '../../src/js/milkdrop/feedback-manager-webgl.ts';

test('weak devices get 8-bit feedback targets, everyone else half-float', () => {
  expect(
    resolveWebGLFeedbackBehavior({ mobile: false, eightBit: false })
      .useHalfFloatFeedback,
  ).toBe(true);
  expect(
    resolveWebGLFeedbackBehavior({ mobile: false, eightBit: true })
      .useHalfFloatFeedback,
  ).toBe(false);
  expect(
    resolveWebGLFeedbackBehavior({ mobile: true, eightBit: true })
      .useHalfFloatFeedback,
  ).toBe(false);
});

test('the format choice keeps the mobile resolution base', () => {
  const mobile = resolveWebGLFeedbackBehavior({ mobile: true, eightBit: true });
  expect(mobile.feedbackProfile.feedbackResolutionScale).toBe(1);
  const desktop = resolveWebGLFeedbackBehavior({
    mobile: false,
    eightBit: true,
  });
  expect(desktop.feedbackProfile).toBe(
    WEBGL_MILKDROP_BACKEND_BEHAVIOR.feedbackProfile,
  );
  // The shared constant is never mutated.
  expect(WEBGL_MILKDROP_BACKEND_BEHAVIOR.useHalfFloatFeedback).toBe(true);
});

test('low- and mid-tier desktops drop the feedback base to 1x too', () => {
  const lowTier = resolveWebGLFeedbackBehavior({
    mobile: false,
    eightBit: false,
    lowTier: true,
  });
  expect(lowTier.feedbackProfile.feedbackResolutionScale).toBe(1);
  expect(
    getFeedbackBackendProfile('webgpu', { lowTier: true })
      .feedbackResolutionScale,
  ).toBe(1);
  expect(
    getFeedbackBackendProfile('webgpu').feedbackResolutionScale,
  ).toBeGreaterThan(1);
});

test('a weak-GPU laptop builds its feedback chain at canvas size', () => {
  const originalNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...originalNavigator,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      hardwareConcurrency: 4,
      deviceMemory: 8,
    },
  });
  const feedbackWidth = () => {
    const manager = createMilkdropWebGLFeedbackManager(320, 180) as unknown as {
      targets: Array<{ width: number }>;
      dispose: () => void;
    };
    try {
      return manager.targets[0]?.width;
    } finally {
      manager.dispose();
    }
  };
  try {
    setGpuNameForTests(null);
    expect(feedbackWidth()).toBe(400);
    setGpuNameForTests(
      'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(feedbackWidth()).toBe(320);
  } finally {
    setGpuNameForTests(undefined);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: originalNavigator,
    });
  }
});
