import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setGpuNameForTests } from '../../src/js/core/gpu-name.ts';
import { resolveFrameCapHz } from '../../src/js/core/power-state.ts';
import { createAdaptiveQualityController } from '../../src/js/core/services/adaptive-quality-controller.ts';

const originalNavigator = globalThis.navigator;
const originalMatchMedia = globalThis.window?.matchMedia;

beforeEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...originalNavigator,
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      maxTouchPoints: 0,
      hardwareConcurrency: 8,
      deviceMemory: 8,
    },
  });
  setGpuNameForTests(null);
  if (typeof globalThis.window === 'undefined') return;
  globalThis.window.matchMedia = ((query: string) =>
    ({
      media: query,
      matches: false,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList) as typeof window.matchMedia;
});

afterEach(() => {
  setGpuNameForTests(undefined);
  if (typeof globalThis.window !== 'undefined' && originalMatchMedia) {
    globalThis.window.matchMedia = originalMatchMedia;
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  });
});

describe('the last quality step and the 30 fps cap', () => {
  test('a machine that misses budget everywhere ends on floor, capped at 30', () => {
    const controller = createAdaptiveQualityController({
      backend: 'webgl',
      capabilities: null,
    });
    for (let index = 0; index < 600; index += 1) {
      controller.recordFrame({ frameMs: 60, phases: { renderMs: 50 } });
    }
    const state = controller.getState();
    expect(state.qualityStepId).toBe('floor');
    expect(state.qualityStep).toBe(state.qualityStepCount - 1);
    expect(state.renderScaleMultiplier).toBeCloseTo(0.6, 6);
    expect(state.feedbackResolutionMultiplier).toBeCloseTo(0.45, 6);
    expect(state.frameCapHz).toBe(30);
  });

  test('holds the cap a while, then lifts it before giving back resolution', () => {
    const controller = createAdaptiveQualityController({
      backend: 'webgl',
      capabilities: null,
    });
    for (let index = 0; index < 600; index += 1) {
      controller.recordFrame({ frameMs: 60, phases: { renderMs: 50 } });
      if (controller.getState().frameCapHz !== null) break;
    }
    expect(controller.getState().frameCapHz).toBe(30);

    for (let index = 0; index < 100; index += 1) {
      controller.recordFrame({ frameMs: 6, phases: { renderMs: 4 } });
    }
    expect(controller.getState().frameCapHz).toBe(30);

    for (let index = 0; index < 600; index += 1) {
      controller.recordFrame({ frameMs: 6, phases: { renderMs: 4 } });
      if (controller.getState().frameCapHz === null) break;
    }
    const lifted = controller.getState();
    expect(lifted.frameCapHz).toBeNull();
    expect(lifted.qualityStepId).toBe('floor');
  });

  test('a configured step lock never asks for the cap', () => {
    const controller = createAdaptiveQualityController({
      backend: 'webgl',
      capabilities: null,
      lockedQualityStep: 6,
    });
    for (let index = 0; index < 300; index += 1) {
      controller.recordFrame({ frameMs: 60, phases: { renderMs: 50 } });
    }
    expect(controller.getState().frameCapHz).toBeNull();
  });
});

describe('resolveFrameCapHz with the controller cap', () => {
  const desktop = {
    powerSavingCapHz: null,
    exempt: false,
    powerSaverOff: false,
    isMobile: false,
    observedRefreshHz: 60,
  };

  test('applies the controller cap on its own or under the power saver', () => {
    expect(resolveFrameCapHz({ ...desktop, adaptiveCapHz: 30 })).toBe(30);
    expect(
      resolveFrameCapHz({
        ...desktop,
        powerSavingCapHz: 60,
        adaptiveCapHz: 30,
      }),
    ).toBe(30);
    expect(resolveFrameCapHz(desktop)).toBeNull();
  });

  test('power saver off, agent mode and recordings run uncapped', () => {
    expect(
      resolveFrameCapHz({ ...desktop, adaptiveCapHz: 30, powerSaverOff: true }),
    ).toBeNull();
    expect(
      resolveFrameCapHz({ ...desktop, adaptiveCapHz: 30, exempt: true }),
    ).toBeNull();
  });
});
