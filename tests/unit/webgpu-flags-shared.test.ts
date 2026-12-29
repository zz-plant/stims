import { describe, expect, test } from 'bun:test';
import {
  MILKDROP_WEBGPU_OPTIMIZATION_STORAGE_KEYS,
  parseOptionalBooleanFlag,
} from '../../src/js/milkdrop/webgpu-flags.ts';

describe('shared WebGPU flag helpers', () => {
  test('parses the accepted boolean spellings and rejects the rest', () => {
    for (const value of ['1', 'true', ' ON ', 'yes', 'Enabled']) {
      expect(parseOptionalBooleanFlag(value)).toBe(true);
    }
    for (const value of ['0', 'false', 'off', 'NO', 'disabled']) {
      expect(parseOptionalBooleanFlag(value)).toBe(false);
    }
    expect(parseOptionalBooleanFlag('maybe')).toBeNull();
    expect(parseOptionalBooleanFlag('')).toBeNull();
    expect(parseOptionalBooleanFlag(null)).toBeNull();
  });

  test('one storage key table covers the compute VM and render bundles', () => {
    expect(MILKDROP_WEBGPU_OPTIMIZATION_STORAGE_KEYS.gpuComputeVM).toBe(
      'stims:experiments:milkdrop-webgpu-compute-vm',
    );
    expect(MILKDROP_WEBGPU_OPTIMIZATION_STORAGE_KEYS.renderBundles).toBe(
      'stims:experiments:milkdrop-webgpu-render-bundles',
    );
  });
});
