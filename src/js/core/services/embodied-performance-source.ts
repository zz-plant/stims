/**
 * Pen, touch, and optional phone tilt as a virtual MIDI performance source.
 *
 * Follows `gamepad-performance-source.ts`: injects stable virtual CCs into
 * `WebMidiControllerService` under `virtual:embodied` so existing MIDI Learn,
 * binding persistence, and disconnect handling work without a parallel mapping
 * system.
 *
 * Layout (stable virtual CC numbers on `virtual:embodied`):
 *   CC 0  pen pressure  (0..1   -> 0..127)
 *   CC 1  touch area    (0..1   -> 0..127, distinct from pressure)
 *   CC 2  pen tilt X    (-1..1  -> 0..127, neutral 64)
 *   CC 3  pen tilt Y    (-1..1  -> 0..127, neutral 64)
 *   CC 4  device tilt X (-1..1  -> 0..127, neutral 64, opt-in)
 *   CC 5  device tilt Y (-1..1  -> 0..127, neutral 64, opt-in)
 *
 * Outside explicit performance mode (unless MIDI Learn is armed), pointer
 * events are left untouched so swipe, pinch, and twirl work normally. Raw
 * pointer and sensor readings never leave local memory.
 */

import {
  createDeviceTiltNormalizer,
  createPointerContactNormalizer,
  type DeviceTiltNormalizerOptions,
  type EmbodiedChannel,
  type EmbodiedInputEvent,
  type PointerContactNormalizerOptions,
} from '../embodied-input.ts';
import { isLivePerformanceModeActive } from '../live-performance-mode.ts';
import {
  VIRTUAL_EMBODIED_DEVICE_ID,
  type WebMidiControllerService,
  webMidiService,
} from './webmidi-controller.ts';

export const EMBODIED_CC = {
  PEN_PRESSURE: 0,
  TOUCH_AREA: 1,
  PEN_TILT_X: 2,
  PEN_TILT_Y: 3,
  DEVICE_TILT_X: 4,
  DEVICE_TILT_Y: 5,
} as const;

export const EMBODIED_CHANNEL_TO_CC: Record<EmbodiedChannel, number> = {
  penPressure: EMBODIED_CC.PEN_PRESSURE,
  touchArea: EMBODIED_CC.TOUCH_AREA,
  penTiltX: EMBODIED_CC.PEN_TILT_X,
  penTiltY: EMBODIED_CC.PEN_TILT_Y,
  deviceTiltX: EMBODIED_CC.DEVICE_TILT_X,
  deviceTiltY: EMBODIED_CC.DEVICE_TILT_Y,
};

const BIPOLAR_CHANNELS = new Set<EmbodiedChannel>([
  'penTiltX',
  'penTiltY',
  'deviceTiltX',
  'deviceTiltY',
]);

const CC_EPSILON = 1;
const DEFAULT_STALE_POLL_MS = 250;
/** Desktop Chrome exposes DeviceOrientationEvent with no sensor behind it, so
 * a tilt that never sends a usable reading counts as unavailable. */
const DEFAULT_NO_READING_TIMEOUT_MS = 2000;

export type DeviceTiltStatus = 'disabled' | 'active' | 'denied' | 'unavailable';

export interface EmbodiedSourceSnapshot {
  enabled: boolean;
  tiltStatus: DeviceTiltStatus;
  tiltCalibrated: boolean;
}

type EmbodiedMidiSink = Pick<
  WebMidiControllerService,
  | 'injectControlChange'
  | 'getLearnTarget'
  | 'getGlobalLearnState'
  | 'clearDeviceBindings'
  | 'setVirtualDeviceState'
>;

type EventTargetLike = Pick<
  EventTarget,
  'addEventListener' | 'removeEventListener'
>;

type DocumentLike = EventTargetLike & {
  hidden: boolean;
};

type DeviceOrientationCtorLike = {
  requestPermission?: () => Promise<'granted' | 'denied' | string>;
};

export interface EmbodiedPerformanceSourceOptions {
  /** Pointer event surface (defaults to window when available). */
  pointerTarget?: EventTargetLike | null;
  /** Orientation/blur event target (defaults to window when available). */
  windowTarget?: EventTargetLike | null;
  /** Visibility change target (defaults to document when available). */
  documentTarget?: DocumentLike | null;
  /** Override for explicit performance mode check. */
  isPerformanceModeActive?: () => boolean;
  /** Override for DeviceOrientationEvent constructor (for tests). */
  deviceOrientationEvent?: DeviceOrientationCtorLike | null;
  /** Clock function (defaults to performance.now / Date.now). */
  now?: () => number;
  /** Stale-check interval timer overrides (for deterministic tests). */
  setIntervalFn?: (
    fn: () => void,
    ms: number,
  ) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
  staleCheckIntervalMs?: number;
  /** Mark tilt unavailable when no usable reading arrives this soon after enable. */
  noReadingTimeoutMs?: number;
  pointerOptions?: PointerContactNormalizerOptions;
  tiltOptions?: DeviceTiltNormalizerOptions;
  /** Optional local listener for normalized embodied events (e.g. tests). */
  onEmbodiedEvent?: (event: EmbodiedInputEvent) => void;
}

export interface EmbodiedPerformanceSource {
  /** Start observing pen/touch input (does NOT enable phone tilt). */
  enable: () => void;
  /**
   * Disable embodied input, detach all listeners, reset outputs, and
   * optionally release bindings on `virtual:embodied` (default: true).
   */
  disable: (options?: { releaseBindings?: boolean }) => void;
  /** Detach listeners on unmount without wiping persisted bindings. */
  dispose: () => void;
  /**
   * Opt-in phone tilt. Requests DeviceOrientationEvent permission ONLY when
   * called from an explicit enable action. Never runs on mount.
   */
  enableDeviceTilt: () => Promise<{ ok: boolean; status: DeviceTiltStatus }>;
  /** Detach device tilt listener and reset tilt CCs to neutral. */
  disableDeviceTilt: () => void;
  /** Recenter neutral phone orientation to the next valid sensor reading. */
  recenterDeviceTilt: () => void;
  /** Manually run stale-value check (also runs periodically while tilt is active). */
  checkStale: () => void;
  getSnapshot: () => EmbodiedSourceSnapshot;
  subscribe: (
    listener: (snapshot: EmbodiedSourceSnapshot) => void,
  ) => () => void;
}

function normalizedToCc(channel: EmbodiedChannel, value: number): number {
  if (BIPOLAR_CHANNELS.has(channel)) {
    const clamped = Math.max(-1, Math.min(1, value));
    return Math.round(((clamped + 1) / 2) * 127);
  }
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 127);
}

function neutralCcFor(channel: EmbodiedChannel): number {
  return BIPOLAR_CHANNELS.has(channel) ? 64 : 0;
}

export function createEmbodiedPerformanceSource(
  midi: EmbodiedMidiSink,
  options: EmbodiedPerformanceSourceOptions = {},
): EmbodiedPerformanceSource {
  const pointerTarget =
    options.pointerTarget !== undefined
      ? options.pointerTarget
      : typeof window !== 'undefined'
        ? window
        : null;
  const windowTarget =
    options.windowTarget !== undefined
      ? options.windowTarget
      : typeof window !== 'undefined'
        ? window
        : null;
  const documentTarget =
    options.documentTarget !== undefined
      ? options.documentTarget
      : typeof document !== 'undefined'
        ? document
        : null;
  const checkPerformanceMode =
    options.isPerformanceModeActive ?? isLivePerformanceModeActive;
  const getNow =
    options.now ??
    (() =>
      typeof performance !== 'undefined' ? performance.now() : Date.now());
  const setIntervalFn =
    options.setIntervalFn ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearIntervalFn =
    options.clearIntervalFn ?? ((handle) => globalThis.clearInterval(handle));
  const staleCheckIntervalMs =
    options.staleCheckIntervalMs ?? DEFAULT_STALE_POLL_MS;
  const noReadingTimeoutMs =
    options.noReadingTimeoutMs ?? DEFAULT_NO_READING_TIMEOUT_MS;

  const pointerNormalizer = createPointerContactNormalizer(
    options.pointerOptions,
  );
  const tiltNormalizer = createDeviceTiltNormalizer(options.tiltOptions);

  const lastCc = new Map<number, number>();
  const activePointerIds = new Set<number>();
  const subscribers = new Set<(snapshot: EmbodiedSourceSnapshot) => void>();

  let enabled = false;
  let pointerListenersAttached = false;
  let tiltListenerAttached = false;
  let tiltStatus: DeviceTiltStatus = 'disabled';
  let staleTimer: ReturnType<typeof setInterval> | null = null;
  /** Set when tilt is enabled, cleared by its first usable reading. */
  let awaitingFirstTiltSince: number | null = null;

  const getSnapshot = (): EmbodiedSourceSnapshot => ({
    enabled,
    tiltStatus,
    tiltCalibrated: tiltNormalizer.getState().calibrated,
  });

  const notifySubscribers = () => {
    const snap = getSnapshot();
    for (const listener of subscribers) {
      listener(snap);
    }
  };

  const isLearnArmed = () =>
    midi.getLearnTarget() !== null ||
    midi.getGlobalLearnState().phase === 'armed';

  const canEmitPointerControls = () =>
    enabled && (checkPerformanceMode() || isLearnArmed());

  const emitCc = (cc: number, value: number, force = false) => {
    const previous = lastCc.get(cc);
    if (
      !force &&
      previous !== undefined &&
      Math.abs(previous - value) < CC_EPSILON
    ) {
      return;
    }
    lastCc.set(cc, value);
    midi.injectControlChange(VIRTUAL_EMBODIED_DEVICE_ID, cc, value);
  };

  const applyEmbodiedEvent = (event: EmbodiedInputEvent) => {
    options.onEmbodiedEvent?.(event);
    if (event.kind === 'value') {
      const cc = EMBODIED_CHANNEL_TO_CC[event.sample.channel];
      emitCc(cc, normalizedToCc(event.sample.channel, event.sample.value));
      return;
    }
    for (const channel of event.channels) {
      const cc = EMBODIED_CHANNEL_TO_CC[channel];
      if (lastCc.has(cc)) {
        emitCc(cc, neutralCcFor(channel));
      }
    }
  };

  const handlePointerDown = (rawEvent: Event) => {
    if (!enabled) return;
    const event = rawEvent as PointerEvent;
    activePointerIds.add(event.pointerId);
    if (!canEmitPointerControls()) return;
    const { events } = pointerNormalizer.toEvents({
      pointerId: event.pointerId,
      pointerType: event.pointerType || 'mouse',
      width: event.width,
      height: event.height,
      pressure: event.pressure,
      tiltX: event.tiltX,
      tiltY: event.tiltY,
      isPressed: true,
      timestamp: getNow(),
    });
    for (const item of events) {
      applyEmbodiedEvent(item);
    }
  };

  const handlePointerMove = (rawEvent: Event) => {
    if (!enabled) return;
    const event = rawEvent as PointerEvent;
    if (!activePointerIds.has(event.pointerId)) return;
    if (!canEmitPointerControls()) return;
    const { events } = pointerNormalizer.toEvents({
      pointerId: event.pointerId,
      pointerType: event.pointerType || 'mouse',
      width: event.width,
      height: event.height,
      pressure: event.pressure,
      tiltX: event.tiltX,
      tiltY: event.tiltY,
      isPressed: true,
      timestamp: getNow(),
    });
    for (const item of events) {
      applyEmbodiedEvent(item);
    }
  };

  const handlePointerEnd = (rawEvent: Event) => {
    const event = rawEvent as PointerEvent;
    const wasActive = activePointerIds.delete(event.pointerId);
    if (!wasActive) return;
    const resetEvent = pointerNormalizer.releasePointer(
      event.pointerId,
      event.type === 'pointercancel' || event.type === 'lostpointercapture'
        ? 'cancel'
        : 'release',
      getNow(),
    );
    if (enabled) {
      applyEmbodiedEvent(resetEvent);
    }
  };

  const handleDeviceOrientation = (rawEvent: Event) => {
    if (tiltStatus !== 'active') return;
    const event = rawEvent as DeviceOrientationEvent;
    const wasCalibrated = tiltNormalizer.getState().calibrated;
    const events = tiltNormalizer.update({
      beta: event.beta,
      gamma: event.gamma,
      timestamp: getNow(),
    });
    for (const item of events) {
      applyEmbodiedEvent(item);
    }
    if (!wasCalibrated && tiltNormalizer.getState().calibrated) {
      awaitingFirstTiltSince = null;
      notifySubscribers();
    }
  };

  const resetActiveInputs = (reason: 'visibility-hidden' | 'disable') => {
    const timestamp = getNow();
    activePointerIds.clear();
    applyEmbodiedEvent(pointerNormalizer.resetAll(reason, timestamp));
    if (tiltStatus === 'active') {
      applyEmbodiedEvent(tiltNormalizer.reset(reason, timestamp));
    }
  };

  const handleVisibilityChange = () => {
    if (documentTarget?.hidden) {
      resetActiveInputs('visibility-hidden');
    }
  };

  const handleWindowBlur = () => {
    resetActiveInputs('visibility-hidden');
  };

  const attachPointerListeners = () => {
    if (pointerListenersAttached) return;
    pointerListenersAttached = true;
    pointerTarget?.addEventListener('pointerdown', handlePointerDown, {
      passive: true,
    });
    pointerTarget?.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    pointerTarget?.addEventListener('pointerup', handlePointerEnd, {
      passive: true,
    });
    pointerTarget?.addEventListener('pointercancel', handlePointerEnd, {
      passive: true,
    });
    pointerTarget?.addEventListener('lostpointercapture', handlePointerEnd, {
      passive: true,
    });
    documentTarget?.addEventListener(
      'visibilitychange',
      handleVisibilityChange,
    );
    windowTarget?.addEventListener('blur', handleWindowBlur);
  };

  const detachPointerListeners = () => {
    if (!pointerListenersAttached) return;
    pointerListenersAttached = false;
    pointerTarget?.removeEventListener('pointerdown', handlePointerDown);
    pointerTarget?.removeEventListener('pointermove', handlePointerMove);
    pointerTarget?.removeEventListener('pointerup', handlePointerEnd);
    pointerTarget?.removeEventListener('pointercancel', handlePointerEnd);
    pointerTarget?.removeEventListener('lostpointercapture', handlePointerEnd);
    documentTarget?.removeEventListener(
      'visibilitychange',
      handleVisibilityChange,
    );
    windowTarget?.removeEventListener('blur', handleWindowBlur);
  };

  const stopStaleTimer = () => {
    if (staleTimer !== null) {
      clearIntervalFn(staleTimer);
      staleTimer = null;
    }
  };

  const checkStale = () => {
    if (tiltStatus !== 'active') return;
    if (
      awaitingFirstTiltSince !== null &&
      getNow() - awaitingFirstTiltSince >= noReadingTimeoutMs
    ) {
      awaitingFirstTiltSince = null;
      detachTiltListener();
      tiltStatus = 'unavailable';
      notifySubscribers();
      return;
    }
    const staleReset = tiltNormalizer.checkStale(getNow());
    if (staleReset) {
      applyEmbodiedEvent(staleReset);
    }
  };

  const detachTiltListener = () => {
    stopStaleTimer();
    if (!tiltListenerAttached) return;
    tiltListenerAttached = false;
    windowTarget?.removeEventListener(
      'deviceorientation',
      handleDeviceOrientation,
    );
  };

  const resolveOrientationCtor = (): DeviceOrientationCtorLike | null => {
    if (options.deviceOrientationEvent !== undefined) {
      return options.deviceOrientationEvent;
    }
    if (
      typeof globalThis !== 'undefined' &&
      'DeviceOrientationEvent' in globalThis
    ) {
      return (
        (
          globalThis as unknown as {
            DeviceOrientationEvent?: DeviceOrientationCtorLike;
          }
        ).DeviceOrientationEvent ?? null
      );
    }
    return null;
  };

  const enable = () => {
    if (enabled) return;
    enabled = true;
    attachPointerListeners();
    midi.setVirtualDeviceState(VIRTUAL_EMBODIED_DEVICE_ID, 'connected');
    notifySubscribers();
  };

  const disableDeviceTilt = () => {
    detachTiltListener();
    const resetEvent = tiltNormalizer.reset('disable', getNow());
    applyEmbodiedEvent(resetEvent);
    tiltStatus = 'disabled';
    notifySubscribers();
  };

  const disable = ({ releaseBindings = true } = {}) => {
    resetActiveInputs('disable');
    detachPointerListeners();
    detachTiltListener();
    enabled = false;
    tiltStatus = 'disabled';
    lastCc.clear();
    midi.setVirtualDeviceState(VIRTUAL_EMBODIED_DEVICE_ID, 'disconnected');
    if (releaseBindings) {
      midi.clearDeviceBindings(VIRTUAL_EMBODIED_DEVICE_ID);
    }
    notifySubscribers();
  };

  const dispose = () => {
    // Unmount/remount cleanup: detach all listeners and clear volatile state
    // without wiping persisted MIDI Learn bindings.
    disable({ releaseBindings: false });
  };

  const enableDeviceTilt = async (): Promise<{
    ok: boolean;
    status: DeviceTiltStatus;
  }> => {
    const orientationCtor = resolveOrientationCtor();
    if (!orientationCtor || !windowTarget) {
      tiltStatus = 'unavailable';
      notifySubscribers();
      return { ok: false, status: 'unavailable' };
    }

    if (typeof orientationCtor.requestPermission === 'function') {
      try {
        const result = await orientationCtor.requestPermission();
        if (result !== 'granted') {
          tiltStatus = 'denied';
          notifySubscribers();
          return { ok: false, status: 'denied' };
        }
      } catch {
        tiltStatus = 'denied';
        notifySubscribers();
        return { ok: false, status: 'denied' };
      }
    }

    if (!enabled) {
      enable();
    }
    tiltNormalizer.recenter(getNow());
    if (!tiltListenerAttached) {
      tiltListenerAttached = true;
      windowTarget.addEventListener(
        'deviceorientation',
        handleDeviceOrientation,
        { passive: true },
      );
    }
    stopStaleTimer();
    staleTimer = setIntervalFn(checkStale, staleCheckIntervalMs);
    awaitingFirstTiltSince = getNow();
    tiltStatus = 'active';
    notifySubscribers();
    return { ok: true, status: 'active' };
  };

  const recenterDeviceTilt = () => {
    if (tiltStatus !== 'active') return;
    const resetEvent = tiltNormalizer.recenter(getNow());
    applyEmbodiedEvent(resetEvent);
    notifySubscribers();
  };

  const subscribe = (listener: (snapshot: EmbodiedSourceSnapshot) => void) => {
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  };

  return {
    enable,
    disable,
    dispose,
    enableDeviceTilt,
    disableDeviceTilt,
    recenterDeviceTilt,
    checkStale,
    getSnapshot,
    subscribe,
  };
}

export const embodiedPerformanceSource =
  createEmbodiedPerformanceSource(webMidiService);
