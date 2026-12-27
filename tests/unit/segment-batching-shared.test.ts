import { describe, expect, test } from 'bun:test';
import {
  computeSegmentJoinExtension,
  createPolylineScratch,
  ensureCompactSegmentUploadCapacity,
  ensureFloat32Capacity,
  ensurePolylineScratchCapacity,
} from '../../src/js/milkdrop/renderer-adapter-shared.ts';

describe('shared segment batching helpers', () => {
  test('join extension clamps miter stretch and handles opposite directions', () => {
    expect(computeSegmentJoinExtension(1, 0, 1, 0)).toBeCloseTo(1, 6);
    expect(computeSegmentJoinExtension(1, 0, -1, 0)).toBe(1);
    // A sharp turn stretches the miter, capped at 2.5 half-widths.
    expect(computeSegmentJoinExtension(1, 0, 0, 1)).toBeCloseTo(
      1 / Math.max(0.35, Math.SQRT1_2),
      6,
    );
    expect(computeSegmentJoinExtension(1, 0, -0.99, 0.14)).toBeLessThanOrEqual(
      2.5,
    );
  });

  test('float32 capacity grows by doubling and preserves existing values', () => {
    const initial = new Float32Array([1, 2, 3]);
    const same = ensureFloat32Capacity(initial, 3);
    expect(same).toBe(initial);
    const grown = ensureFloat32Capacity(initial, 5);
    expect(grown.length).toBe(6);
    expect(Array.from(grown.subarray(0, 3))).toEqual([1, 2, 3]);
  });

  test('compact upload capacity grows all four arrays', () => {
    const buffers = {
      lineData: new Float32Array(0),
      styleData: new Float32Array(0),
      controlData: new Float32Array(0),
      joinData: new Float32Array(0),
    };
    ensureCompactSegmentUploadCapacity(buffers, 4);
    expect(buffers.lineData.length).toBeGreaterThanOrEqual(16);
    expect(buffers.styleData.length).toBeGreaterThanOrEqual(16);
    expect(buffers.controlData.length).toBeGreaterThanOrEqual(12);
    expect(buffers.joinData.length).toBeGreaterThanOrEqual(16);
  });

  test('polyline scratch grows all three arrays together', () => {
    const scratch = createPolylineScratch();
    expect(ensurePolylineScratchCapacity(scratch, 10).directionX.length).toBe(
      256,
    );
    const before = scratch.directionX;
    expect(ensurePolylineScratchCapacity(scratch, 10).directionX).toBe(before);
    expect(
      ensurePolylineScratchCapacity(scratch, 300).joinExtension.length,
    ).toBe(300);
  });
});
