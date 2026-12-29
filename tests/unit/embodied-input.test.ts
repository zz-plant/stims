import { describe, expect, test } from 'bun:test';
import {
  createDeviceTiltNormalizer,
  createPointerContactNormalizer,
} from '../../src/js/core/embodied-input.ts';

describe('embodied-input pointer contact normalizer', () => {
  test('ignores constant browser fallback values (1x1 size, mouse 0.5 pressure, 0/0 tilt)', () => {
    const normalizer = createPointerContactNormalizer();

    const mouse = normalizer.normalize({
      pointerId: 1,
      pointerType: 'mouse',
      width: 1,
      height: 1,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      isPressed: true,
      timestamp: 10,
    });
    expect(mouse.contactWidth).toBeUndefined();
    expect(mouse.contactHeight).toBeUndefined();
    expect(mouse.contactArea).toBeUndefined();
    expect(mouse.pressure).toBeUndefined();
    expect(mouse.tiltX).toBeUndefined();
    expect(mouse.tiltY).toBeUndefined();

    // A pen reporting only constant 0.5 fallback pressure and 0/0 tilt is ignored.
    const fallbackPen = normalizer.normalize({
      pointerId: 2,
      pointerType: 'pen',
      width: 1,
      height: 1,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      isPressed: true,
      timestamp: 20,
    });
    expect(fallbackPen.pressure).toBeUndefined();
    expect(fallbackPen.tiltX).toBeUndefined();
    expect(fallbackPen.tiltY).toBeUndefined();
  });

  test('keeps touch contact area strictly distinct from force', () => {
    const normalizer = createPointerContactNormalizer();

    const { contact, events } = normalizer.toEvents({
      pointerId: 10,
      pointerType: 'touch',
      width: 30,
      height: 40,
      pressure: 0.8,
      isPressed: true,
      timestamp: 100,
    });

    expect(contact.contactWidth).toBe(30);
    expect(contact.contactHeight).toBe(40);
    expect(contact.contactArea).toBe(1200);
    expect(contact.normalizedTouchArea).toBeGreaterThan(0);
    expect(contact.normalizedTouchArea).toBeLessThan(1);
    // Touch pressure is not conflated with pen pressure.
    expect(contact.pressure).toBeUndefined();
    expect(events).toEqual([
      {
        kind: 'value',
        sample: {
          channel: 'touchArea',
          value: contact.normalizedTouchArea as number,
          timestamp: 100,
        },
      },
    ]);
  });

  test('normalizes real pen pressure and tilt with timestamps and emits reset on release', () => {
    const normalizer = createPointerContactNormalizer();

    const { contact, events } = normalizer.toEvents({
      pointerId: 7,
      pointerType: 'pen',
      width: 4,
      height: 4,
      pressure: 0.72,
      tiltX: 30,
      tiltY: -60,
      isPressed: true,
      timestamp: 250,
    });

    expect(contact.pressure).toBeCloseTo(0.72, 4);
    expect(contact.tiltX).toBeCloseTo(0.5, 4);
    expect(contact.tiltY).toBeCloseTo(-1, 4);
    expect(
      events.map((e) => (e.kind === 'value' ? e.sample.channel : null)),
    ).toEqual(['penPressure', 'penTiltX', 'penTiltY']);

    const reset = normalizer.releasePointer(7, 'cancel', 300);
    expect(reset).toEqual({
      kind: 'reset',
      channels: ['penPressure', 'touchArea', 'penTiltX', 'penTiltY'],
      reason: 'cancel',
      timestamp: 300,
    });
  });
});

describe('embodied-input device tilt normalizer', () => {
  test('calibrates neutral orientation, applies dead zone and smoothing, and recenters', () => {
    const tilt = createDeviceTiltNormalizer({
      deadZoneDeg: 4,
      maxAngleDeg: 34,
      smoothingAlpha: 0.5,
      staleTimeoutMs: 1000,
    });

    // First reading establishes neutral (beta=45, gamma=10).
    const first = tilt.update({ beta: 45, gamma: 10, timestamp: 100 });
    expect(first).toEqual([
      {
        kind: 'value',
        sample: { channel: 'deviceTiltX', value: 0, timestamp: 100 },
      },
      {
        kind: 'value',
        sample: { channel: 'deviceTiltY', value: 0, timestamp: 100 },
      },
    ]);

    // Small movement inside +/-4 deg dead zone stays at 0.
    const withinDeadZone = tilt.update({ beta: 48, gamma: 12, timestamp: 120 });
    expect(
      withinDeadZone.map((e) => (e.kind === 'value' ? e.sample.value : null)),
    ).toEqual([0, 0]);

    // +34 deg roll -> target 1.0, smoothed with alpha 0.5 -> 0.5.
    const tilted = tilt.update({ beta: 45, gamma: 44, timestamp: 140 });
    expect(
      tilted[0]?.kind === 'value' ? tilted[0].sample.value : null,
    ).toBeCloseTo(0.5, 4);

    // Recenter resets output and clears neutral calibration.
    const recenterEvent = tilt.recenter(200);
    expect(recenterEvent.reason).toBe('recenter');
    expect(tilt.getState().calibrated).toBe(false);

    // Next reading becomes the new neutral.
    const afterRecenter = tilt.update({ beta: 60, gamma: 44, timestamp: 220 });
    expect(
      afterRecenter.map((e) => (e.kind === 'value' ? e.sample.value : null)),
    ).toEqual([0, 0]);
  });

  test('emits a stale reset when sensor updates stop arriving', () => {
    const tilt = createDeviceTiltNormalizer({ staleTimeoutMs: 500 });
    tilt.update({ beta: 0, gamma: 0, timestamp: 1000 });
    tilt.update({ beta: 20, gamma: 20, timestamp: 1100 });

    expect(tilt.checkStale(1400)).toBeNull();
    const stale = tilt.checkStale(1700);
    expect(stale).toEqual({
      kind: 'reset',
      channels: ['deviceTiltX', 'deviceTiltY'],
      reason: 'stale',
      timestamp: 1700,
    });
    expect(tilt.getState().x).toBe(0);
    expect(tilt.getState().y).toBe(0);
  });
});
