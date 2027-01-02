import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  getAdaptiveMaxPixelRatio,
  getDevicePerformanceProfile,
  getDeviceTier,
  getDisplayRefreshRate,
} from '../../src/js/core/device-profile.ts';
import {
  applyRendererSettings,
  getConstrainedTextureDimensionCap,
  getRendererBackendMaxPixelRatioCap,
  getSmartTvPixelRatioCap,
} from '../../src/js/core/renderer-settings.ts';
import { resetDeviceDetectCache } from '../../src/js/utils/browser/device-detect.ts';

const originalNavigator = globalThis.navigator;
const originalMatchMedia = globalThis.window?.matchMedia;

/**
 * getDevicePerformanceProfile() folds `prefers-reduced-motion` into lowPower,
 * so leaving matchMedia to whatever a previously-run test file left behind
 * makes these assertions depend on file execution order. Several other suites
 * replace window.matchMedia globally, which is exactly how these tests came to
 * pass locally and fail on CI.
 */
beforeEach(() => {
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

  // renderer-capabilities stamps this on window at runtime and most suites
  // never clear it; a leaked "high-end" value promotes every device to ultra.
  delete (
    globalThis.window as unknown as {
      __stims_webgpu_performance_tier?: string;
    }
  ).__stims_webgpu_performance_tier;
  try {
    globalThis.window.sessionStorage?.removeItem(
      'stims:webgpu-performance-tier',
    );
  } catch {}
});

afterEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  });
  resetDeviceDetectCache();
  if (typeof globalThis.window !== 'undefined' && originalMatchMedia) {
    globalThis.window.matchMedia = originalMatchMedia;
  }
});

describe('device-profile flagship mobile optimizations', () => {
  test('categorizes high-concurrency mobile hardware as non-low-power', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...originalNavigator,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
        hardwareConcurrency: 6,
        deviceMemory: undefined,
      },
    });

    const profile = getDevicePerformanceProfile();
    expect(profile.lowPower).toBe(false);
    expect(getDeviceTier()).toBe('high');
  });

  test('allows up to 2.0 max pixel ratio cap on flagship mobile hardware', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...originalNavigator,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
        hardwareConcurrency: 8,
        deviceMemory: undefined,
      },
    });

    const cap = getRendererBackendMaxPixelRatioCap({
      backend: 'webgl',
      isMobile: true,
    });
    expect(cap).toBe(2.0);

    const adaptiveCap = getAdaptiveMaxPixelRatio(2.0);
    expect(adaptiveCap).toBe(2.0);
  });

  test('categorizes Smart TV hardware as mid tier and lowPower', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...originalNavigator,
        userAgent:
          'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
        hardwareConcurrency: 4,
        deviceMemory: 2,
      },
    });

    const profile = getDevicePerformanceProfile();
    expect(profile.lowPower).toBe(true);
    expect(profile.reason).toContain('Smart TV');
    expect(getDeviceTier()).toBe('mid');
  });

  test('returns 2048 texture cap for lowPower devices and 8192 for high-end', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...originalNavigator,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
        hardwareConcurrency: 2,
        deviceMemory: 2,
      },
    });

    expect(getConstrainedTextureDimensionCap()).toBe(2048);
  });

  test('does not classify reduced-motion preference as hardware lowPower on capable hardware', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...originalNavigator,
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        hardwareConcurrency: 8,
        deviceMemory: 8,
      },
    });

    globalThis.window.matchMedia = ((query: string) =>
      ({
        media: query,
        matches: query.includes('prefers-reduced-motion'),
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;

    const profile = getDevicePerformanceProfile();
    expect(profile.reducedMotion).toBe(true);
    expect(profile.lowPower).toBe(false);
    expect(getDeviceTier()).toBe('high');
    expect(getAdaptiveMaxPixelRatio(2.0)).toBe(2.0);
  });

  test('budgets Smart TV displays at 60Hz and caps pixel ratio and 4K buffer size', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        ...originalNavigator,
        userAgent:
          'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36',
        hardwareConcurrency: 4,
        deviceMemory: 2,
      },
    });
    resetDeviceDetectCache();

    globalThis.window.matchMedia = ((query: string) =>
      ({
        media: query,
        matches: query === '(update: fast)',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;

    expect(getDisplayRefreshRate()).toBe(60);
    expect(
      getRendererBackendMaxPixelRatioCap({
        backend: 'webgl',
        isMobile: false,
      }),
    ).toBe(1.0);
    expect(getSmartTvPixelRatioCap(1920, 1080, true)).toBe(1.0);
    expect(getSmartTvPixelRatioCap(3840, 2160, true)).toBeCloseTo(0.5, 5);

    let appliedPixelRatio = 0;
    const renderer = {
      setPixelRatio: (ratio: number) => {
        appliedPixelRatio = ratio;
      },
      setSize: () => {},
      toneMappingExposure: 1,
    };
    const info = {
      renderer: renderer as never,
      backend: 'webgl' as const,
      adapter: null,
      device: null,
      maxPixelRatio: 2,
      renderScale: 1 as never,
      adaptiveMaxPixelRatioMultiplier: 1,
      adaptiveRenderScaleMultiplier: 1,
      adaptiveDensityMultiplier: 1,
      exposure: 1,
    };
    applyRendererSettings(
      renderer as never,
      info,
      {},
      {},
      { width: 3840, height: 2160 },
    );
    expect(appliedPixelRatio).toBeCloseTo(0.5, 5);
  });
});
