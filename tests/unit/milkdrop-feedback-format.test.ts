import { expect, test } from 'bun:test';
import { WEBGL_MILKDROP_BACKEND_BEHAVIOR } from '../../src/js/milkdrop/backend-behavior.ts';
import { resolveWebGLFeedbackBehavior } from '../../src/js/milkdrop/feedback-manager-webgl.ts';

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
