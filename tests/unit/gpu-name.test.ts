import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  getDeviceTier,
  getRecommendedQualityPresetId,
} from '../../src/js/core/device-profile.ts';
import {
  classifyGpuName,
  setGpuNameForTests,
} from '../../src/js/core/gpu-name.ts';
import { createAdaptiveQualityController } from '../../src/js/core/services/adaptive-quality-controller.ts';

const originalNavigator = globalThis.navigator;
const originalMatchMedia = globalThis.window?.matchMedia;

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
});

function useDesktop(cores: number, memory: number) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...originalNavigator,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      hardwareConcurrency: cores,
      deviceMemory: memory,
    },
  });
}

afterEach(() => {
  setGpuNameForTests(undefined);
  if (typeof globalThis.window !== 'undefined' && originalMatchMedia) {
    globalThis.window.matchMedia = originalMatchMedia;
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  });
  if (typeof globalThis.window !== 'undefined') {
    delete (
      globalThis.window as unknown as {
        __stims_webgpu_performance_tier?: string;
      }
    ).__stims_webgpu_performance_tier;
  }
});

describe('classifyGpuName', () => {
  test.each([
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))', 'low'],
    ['llvmpipe (LLVM 15.0.7, 256 bits)', 'low'],
    ['Mesa Intel(R) UHD Graphics 600 (GLK 2)', 'low'],
    ['Mesa Intel(R) HD Graphics 500 (APL 2)', 'low'],
    ['Mali-T860', 'low'],
    ['Adreno (TM) 506', 'low'],
    ['PowerVR Rogue GE8320', 'low'],
    [
      'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'mid',
    ],
    ['Intel(R) HD Graphics, or similar', 'mid'],
    ['ANGLE (Intel, Intel(R) Iris(R) Plus Graphics 655, OpenGL 4.1)', 'mid'],
    ['Mali-G52 MC2', 'mid'],
    ['Adreno (TM) 610', 'mid'],
    ['ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics Direct3D11)', 'mid'],
  ] as const)('%s is %s', (name, expected) => {
    expect(classifyGpuName(name)).toBe(expected);
  });

  test.each([
    'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max, Unspecified Version)',
    'Apple GPU',
    'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11)',
    'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11)',
    'Adreno (TM) 740',
    'Mali-G610',
    'WebKit WebGL',
    '',
  ])('leaves %s alone', (name) => {
    expect(classifyGpuName(name)).toBeNull();
  });
});

describe('weak GPU names cap the device tier', () => {
  test('a 4-core Intel UHD laptop starts on the TV preset, not Balanced', () => {
    useDesktop(4, 8);
    setGpuNameForTests(null);
    expect(getDeviceTier()).toBe('high');

    setGpuNameForTests(
      'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(getDeviceTier()).toBe('mid');
    expect(getRecommendedQualityPresetId()).toBe('tv');
  });

  test('a Gemini Lake Chromebook starts on Battery saver', () => {
    useDesktop(4, 4);
    setGpuNameForTests('Mesa Intel(R) UHD Graphics 600 (GLK 2)');
    expect(getDeviceTier()).toBe('low');
    expect(getRecommendedQualityPresetId()).toBe('performance');
  });

  test('a many-core CPU does not lift a weak GPU to ultra', () => {
    useDesktop(12, 16);
    setGpuNameForTests(
      'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(getDeviceTier()).toBe('mid');
  });

  test('never raises a tier', () => {
    useDesktop(2, 2);
    setGpuNameForTests('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)');
    expect(getDeviceTier()).toBe('low');
  });
});

describe('weak GPU names lower the adaptive starting step', () => {
  const startingStep = () =>
    createAdaptiveQualityController({
      backend: 'webgl',
      capabilities: null,
    }).getState().qualityStep;

  test('desktop WebGL starts at full, balanced or reduced by GPU', () => {
    useDesktop(8, 8);
    setGpuNameForTests(
      'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(startingStep()).toBe(1);

    setGpuNameForTests(
      'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    expect(startingStep()).toBe(2);

    setGpuNameForTests('llvmpipe (LLVM 15.0.7, 256 bits)');
    expect(startingStep()).toBe(3);
  });
});
