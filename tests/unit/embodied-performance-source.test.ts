import { describe, expect, test } from 'bun:test';
import {
  createEmbodiedPerformanceSource,
  EMBODIED_CC,
} from '../../src/js/core/services/embodied-performance-source.ts';
import {
  VIRTUAL_EMBODIED_DEVICE_ID,
  WebMidiControllerService,
} from '../../src/js/core/services/webmidi-controller.ts';

class SyntheticTarget implements EventTarget {
  private readonly listeners = new Map<
    string,
    Set<EventListenerOrEventListenerObject>
  >();

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (!listener) return;
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (!listener) return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    const bucket = this.listeners.get(event.type);
    if (!bucket) return true;
    for (const listener of [...bucket]) {
      if (typeof listener === 'function') {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
    return true;
  }

  listenerCount(type?: string): number {
    if (type) return this.listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const bucket of this.listeners.values()) total += bucket.size;
    return total;
  }
}

function makePointerEvent(
  type: string,
  props: Partial<PointerEvent> = {},
): Event {
  const event = new Event(type, { cancelable: true });
  Object.defineProperties(event, {
    pointerId: { value: props.pointerId ?? 1 },
    pointerType: { value: props.pointerType ?? 'pen' },
    width: { value: props.width ?? 1 },
    height: { value: props.height ?? 1 },
    pressure: { value: props.pressure ?? 0 },
    tiltX: { value: props.tiltX ?? 0 },
    tiltY: { value: props.tiltY ?? 0 },
  });
  return event;
}

function makeOrientationEvent(
  beta: number | null,
  gamma: number | null,
): Event {
  const event = new Event('deviceorientation');
  Object.defineProperties(event, {
    beta: { value: beta },
    gamma: { value: gamma },
  });
  return event;
}

describe('embodied performance source', () => {
  test('exposes pen pressure and touch area via MIDI Learn while preserving gestures outside performance mode', () => {
    const midi = new WebMidiControllerService();
    const pointerTarget = new SyntheticTarget();
    const windowTarget = new SyntheticTarget();
    const documentTarget = Object.assign(new SyntheticTarget(), {
      hidden: false,
    });
    let performanceMode = false;
    let clock = 1000;

    const source = createEmbodiedPerformanceSource(midi, {
      pointerTarget,
      windowTarget,
      documentTarget,
      isPerformanceModeActive: () => performanceMode,
      now: () => clock,
    });
    source.enable();

    const received: Array<{ cc: number; raw: number; target?: string }> = [];
    midi.onControlChange((cc, raw, target) => {
      received.push({ cc, raw, target });
    });

    // Outside performance mode (and with MIDI Learn idle), pointer events do
    // not emit CCs and are never prevented so swipe/pinch/twirl stay intact.
    const touchOutside = makePointerEvent('pointerdown', {
      pointerId: 1,
      pointerType: 'touch',
      width: 40,
      height: 40,
    });
    pointerTarget.dispatchEvent(touchOutside);
    expect(touchOutside.defaultPrevented).toBe(false);
    expect(received).toHaveLength(0);

    // Arm MIDI Learn and press with a pen -> binds CC 0 (penPressure) to warp.
    midi.beginLearn('warp');
    pointerTarget.dispatchEvent(
      makePointerEvent('pointerdown', {
        pointerId: 2,
        pointerType: 'pen',
        pressure: 0.75,
      }),
    );
    expect(
      midi.getBindings(VIRTUAL_EMBODIED_DEVICE_ID)[EMBODIED_CC.PEN_PRESSURE]
        ?.target,
    ).toBe('warp');

    // Enable explicit performance mode and send touch area -> drives CC 1.
    midi.bindCc(
      VIRTUAL_EMBODIED_DEVICE_ID,
      EMBODIED_CC.TOUCH_AREA,
      'zoom',
      0.9,
      1.1,
    );
    performanceMode = true;
    clock += 20;
    pointerTarget.dispatchEvent(
      makePointerEvent('pointerdown', {
        pointerId: 3,
        pointerType: 'touch',
        width: 50,
        height: 50,
      }),
    );
    expect(
      received.some(
        (entry) =>
          entry.cc === EMBODIED_CC.TOUCH_AREA && entry.target === 'zoom',
      ),
    ).toBe(true);

    source.disable();
  });

  test('handles cancellation, visibility loss, and stale device tilt cleanly', async () => {
    const midi = new WebMidiControllerService();
    const pointerTarget = new SyntheticTarget();
    const windowTarget = new SyntheticTarget();
    const documentTarget = Object.assign(new SyntheticTarget(), {
      hidden: false,
    });
    let clock = 5000;
    let intervalCallback: (() => void) | null = null;

    const source = createEmbodiedPerformanceSource(midi, {
      pointerTarget,
      windowTarget,
      documentTarget,
      isPerformanceModeActive: () => true,
      deviceOrientationEvent: {},
      now: () => clock,
      setIntervalFn: (fn) => {
        intervalCallback = fn;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalFn: () => {
        intervalCallback = null;
      },
      tiltOptions: {
        deadZoneDeg: 2,
        maxAngleDeg: 32,
        smoothingAlpha: 1,
        staleTimeoutMs: 500,
      },
    });
    source.enable();

    const history: Array<[number, number]> = [];
    midi.onControlChange((cc, raw) => {
      history.push([cc, raw]);
    });

    // Pen press followed by pointercancel resets CC 0 back to 0.
    pointerTarget.dispatchEvent(
      makePointerEvent('pointerdown', {
        pointerId: 4,
        pointerType: 'pen',
        pressure: 0.8,
      }),
    );
    expect(history.at(-1)?.[0]).toBe(EMBODIED_CC.PEN_PRESSURE);
    expect(history.at(-1)?.[1]).toBeGreaterThan(90);

    clock += 50;
    pointerTarget.dispatchEvent(
      makePointerEvent('pointercancel', { pointerId: 4, pointerType: 'pen' }),
    );
    expect(history.at(-1)).toEqual([EMBODIED_CC.PEN_PRESSURE, 0]);

    // Enable device tilt and tilt away from neutral.
    const tiltResult = await source.enableDeviceTilt();
    expect(tiltResult).toEqual({ ok: true, status: 'active' });

    clock += 50;
    windowTarget.dispatchEvent(makeOrientationEvent(30, 0));
    clock += 50;
    windowTarget.dispatchEvent(makeOrientationEvent(30, 32));
    expect(
      history.some(
        ([cc, raw]) => cc === EMBODIED_CC.DEVICE_TILT_X && raw === 127,
      ),
    ).toBe(true);

    // Visibility loss resets active tilt back to neutral (64).
    documentTarget.hidden = true;
    clock += 50;
    documentTarget.dispatchEvent(new Event('visibilitychange'));
    expect(
      history.some(
        ([cc, raw]) => cc === EMBODIED_CC.DEVICE_TILT_X && raw === 64,
      ),
    ).toBe(true);

    // Tilt again, then let it go stale.
    documentTarget.hidden = false;
    clock += 50;
    windowTarget.dispatchEvent(makeOrientationEvent(0, 0));
    clock += 50;
    windowTarget.dispatchEvent(makeOrientationEvent(0, 32));
    clock += 1000;
    (intervalCallback as (() => void) | null)?.();
    expect(history.at(-1)?.[1]).toBe(64);

    source.disable();
  });

  test('requests orientation permission only on enableDeviceTilt and handles denial or missing hardware', async () => {
    const midi = new WebMidiControllerService();
    const pointerTarget = new SyntheticTarget();
    const windowTarget = new SyntheticTarget();
    const documentTarget = Object.assign(new SyntheticTarget(), {
      hidden: false,
    });
    let permissionCalls = 0;

    const deniedSource = createEmbodiedPerformanceSource(midi, {
      pointerTarget,
      windowTarget,
      documentTarget,
      deviceOrientationEvent: {
        requestPermission: async () => {
          permissionCalls += 1;
          return 'denied';
        },
      },
    });
    deniedSource.enable();
    // Enabling pen/touch never requests motion permission.
    expect(permissionCalls).toBe(0);

    const denied = await deniedSource.enableDeviceTilt();
    expect(permissionCalls).toBe(1);
    expect(denied).toEqual({ ok: false, status: 'denied' });
    expect(windowTarget.listenerCount('deviceorientation')).toBe(0);
    deniedSource.disable();

    const missingSource = createEmbodiedPerformanceSource(midi, {
      pointerTarget,
      windowTarget,
      documentTarget,
      deviceOrientationEvent: null,
    });
    const missing = await missingSource.enableDeviceTilt();
    expect(missing).toEqual({ ok: false, status: 'unavailable' });
    missingSource.disable();
  });

  test('reports tilt unavailable when the API exists but no sensor reading arrives', async () => {
    const midi = new WebMidiControllerService();
    const windowTarget = new SyntheticTarget();
    let clock = 1000;
    let intervalCallback: (() => void) | null = null;
    const source = createEmbodiedPerformanceSource(midi, {
      pointerTarget: new SyntheticTarget(),
      windowTarget,
      documentTarget: Object.assign(new SyntheticTarget(), { hidden: false }),
      // Desktop Chrome: the constructor exists, the sensor does not.
      deviceOrientationEvent: {},
      now: () => clock,
      setIntervalFn: (fn) => {
        intervalCallback = fn;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalFn: () => {
        intervalCallback = null;
      },
      noReadingTimeoutMs: 2000,
    });
    const statuses: string[] = [];
    source.subscribe((snapshot) => statuses.push(snapshot.tiltStatus));

    expect(await source.enableDeviceTilt()).toEqual({
      ok: true,
      status: 'active',
    });
    // Some browsers fire one event with null angles and then nothing.
    windowTarget.dispatchEvent(makeOrientationEvent(null, null));
    clock += 1000;
    (intervalCallback as (() => void) | null)?.();
    expect(source.getSnapshot().tiltStatus).toBe('active');

    clock += 1000;
    (intervalCallback as (() => void) | null)?.();
    expect(source.getSnapshot().tiltStatus).toBe('unavailable');
    expect(statuses.at(-1)).toBe('unavailable');
    expect(windowTarget.listenerCount('deviceorientation')).toBe(0);
    expect(intervalCallback).toBeNull();
    source.disable();
  });

  test('a sensor that answers stays active past the no-reading timeout', async () => {
    const midi = new WebMidiControllerService();
    const windowTarget = new SyntheticTarget();
    let clock = 1000;
    let intervalCallback: (() => void) | null = null;
    const source = createEmbodiedPerformanceSource(midi, {
      pointerTarget: new SyntheticTarget(),
      windowTarget,
      documentTarget: Object.assign(new SyntheticTarget(), { hidden: false }),
      deviceOrientationEvent: {},
      now: () => clock,
      setIntervalFn: (fn) => {
        intervalCallback = fn;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalFn: () => {
        intervalCallback = null;
      },
      noReadingTimeoutMs: 2000,
    });
    await source.enableDeviceTilt();
    clock += 100;
    windowTarget.dispatchEvent(makeOrientationEvent(10, 5));
    clock += 3000;
    (intervalCallback as (() => void) | null)?.();
    expect(source.getSnapshot().tiltStatus).toBe('active');
    expect(windowTarget.listenerCount('deviceorientation')).toBe(1);
    source.disable();
  });

  test('remount preserves bindings while disable releases bindings and detaches all listeners', async () => {
    const midi = new WebMidiControllerService();
    const pointerTarget = new SyntheticTarget();
    const windowTarget = new SyntheticTarget();
    const documentTarget = Object.assign(new SyntheticTarget(), {
      hidden: false,
    });

    const first = createEmbodiedPerformanceSource(midi, {
      pointerTarget,
      windowTarget,
      documentTarget,
      isPerformanceModeActive: () => true,
      deviceOrientationEvent: {},
    });
    first.enable();
    await first.enableDeviceTilt();
    midi.bindCc(
      VIRTUAL_EMBODIED_DEVICE_ID,
      EMBODIED_CC.PEN_PRESSURE,
      'warp',
      0,
      2,
    );

    // Remount (dispose) detaches all listeners but keeps persisted bindings.
    first.dispose();
    expect(pointerTarget.listenerCount()).toBe(0);
    expect(windowTarget.listenerCount()).toBe(0);
    expect(documentTarget.listenerCount()).toBe(0);
    expect(
      midi.getBindings(VIRTUAL_EMBODIED_DEVICE_ID)[EMBODIED_CC.PEN_PRESSURE]
        ?.target,
    ).toBe('warp');

    const remounted = createEmbodiedPerformanceSource(midi, {
      pointerTarget,
      windowTarget,
      documentTarget,
      isPerformanceModeActive: () => true,
      deviceOrientationEvent: {},
    });
    remounted.enable();
    await remounted.enableDeviceTilt();
    expect(pointerTarget.listenerCount()).toBeGreaterThan(0);
    expect(windowTarget.listenerCount('deviceorientation')).toBe(1);

    // Explicit disable releases bindings, marks virtual device disconnected,
    // and detaches every listener.
    remounted.disable();
    expect(pointerTarget.listenerCount()).toBe(0);
    expect(windowTarget.listenerCount()).toBe(0);
    expect(documentTarget.listenerCount()).toBe(0);
    expect(midi.getBindings(VIRTUAL_EMBODIED_DEVICE_ID)).toEqual({});
    expect(
      midi.getDevices().find((d) => d.id === VIRTUAL_EMBODIED_DEVICE_ID)?.state,
    ).toBe('disconnected');
  });
});
