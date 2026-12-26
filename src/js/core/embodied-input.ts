/**
 * Pure embodied-input normalization (DOM- and MIDI-independent).
 *
 * Candidate interface for a shared `embodied-input` package once a second
 * consumer validates the same normalized-value, timestamp, and reset-event
 * contract.
 *
 * Key invariants:
 * - Contact area (`width * height`) is kept strictly distinct from force
 *   (`pressure`).
 * - Constant browser fallback values (`1x1` contact size, mouse `0.5`
 *   pressure, constant `0.5` non-varying pressure, constant `0/0` tilt) are
 *   ignored rather than emitted as real measurements.
 * - Device tilt supports neutral calibration, dead zone, exponential
 *   smoothing, recenter, and stale-value reset without touching the DOM.
 */

export type EmbodiedChannel =
  | 'penPressure'
  | 'touchArea'
  | 'penTiltX'
  | 'penTiltY'
  | 'deviceTiltX'
  | 'deviceTiltY';

export type EmbodiedResetReason =
  | 'cancel'
  | 'release'
  | 'visibility-hidden'
  | 'disable'
  | 'stale'
  | 'recenter';

export interface EmbodiedSample {
  channel: EmbodiedChannel;
  /** Normalized value: [0, 1] for pressure/area, [-1, 1] for tilt axes. */
  value: number;
  timestamp: number;
}

export interface EmbodiedValueEvent {
  kind: 'value';
  sample: EmbodiedSample;
}

export interface EmbodiedResetEvent {
  kind: 'reset';
  channels: EmbodiedChannel[];
  reason: EmbodiedResetReason;
  timestamp: number;
}

export type EmbodiedInputEvent = EmbodiedValueEvent | EmbodiedResetEvent;

export interface RawPointerContact {
  pointerId: number;
  pointerType: string;
  width?: number;
  height?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
  isPressed: boolean;
  timestamp: number;
}

export interface NormalizedPointerContact {
  contactWidth?: number;
  contactHeight?: number;
  contactArea?: number;
  normalizedTouchArea?: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
}

export interface PointerContactNormalizerOptions {
  /** Minimum meaningful touch area in CSS px^2 (below/at 1x1 is fallback). */
  minTouchAreaPx2?: number;
  /** Reference maximum touch area in CSS px^2 mapped to 1.0. */
  maxTouchAreaPx2?: number;
  /** Maximum pen tilt angle in degrees mapped to +/-1.0. */
  maxPenTiltDeg?: number;
}

const DEFAULT_MIN_TOUCH_AREA_PX2 = 64;
const DEFAULT_MAX_TOUCH_AREA_PX2 = 2500;
const DEFAULT_MAX_PEN_TILT_DEG = 60;
const FALLBACK_PRESSURE_EPSILON = 1e-4;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

interface PointerHistory {
  pressureVaried: boolean;
  tiltVaried: boolean;
}

/**
 * Stateful per-pointer contact normalizer that filters constant browser
 * fallback values while keeping contact area distinct from force.
 */
export function createPointerContactNormalizer(
  options: PointerContactNormalizerOptions = {},
) {
  const minTouchArea = options.minTouchAreaPx2 ?? DEFAULT_MIN_TOUCH_AREA_PX2;
  const maxTouchArea = Math.max(
    minTouchArea + 1,
    options.maxTouchAreaPx2 ?? DEFAULT_MAX_TOUCH_AREA_PX2,
  );
  const maxPenTiltDeg = Math.max(
    1,
    options.maxPenTiltDeg ?? DEFAULT_MAX_PEN_TILT_DEG,
  );
  const history = new Map<number, PointerHistory>();

  const getHistory = (pointerId: number): PointerHistory => {
    let entry = history.get(pointerId);
    if (!entry) {
      entry = { pressureVaried: false, tiltVaried: false };
      history.set(pointerId, entry);
    }
    return entry;
  };

  const normalize = (raw: RawPointerContact): NormalizedPointerContact => {
    const out: NormalizedPointerContact = {};
    const entry = getHistory(raw.pointerId);
    const pointerType = raw.pointerType || 'mouse';

    // Contact width/height: browsers report 1x1 as a constant fallback for
    // mice and for touch/pen hardware that does not measure contact geometry.
    if (
      pointerType !== 'mouse' &&
      isFinitePositive(raw.width) &&
      isFinitePositive(raw.height)
    ) {
      const isFallbackSize = raw.width <= 1 && raw.height <= 1;
      if (!isFallbackSize) {
        const area = raw.width * raw.height;
        out.contactWidth = raw.width;
        out.contactHeight = raw.height;
        out.contactArea = area;
        if (pointerType === 'touch') {
          out.normalizedTouchArea = clamp(
            (area - minTouchArea) / (maxTouchArea - minTouchArea),
            0,
            1,
          );
        }
      }
    }

    // Force / pressure: strictly distinct from contact area. Mice emit
    // constant 0.5 while pressed (0 when hovering); many touch screens emit
    // constant 0 or 0.5 fallback. Ignore constant fallback values.
    if (
      pointerType === 'pen' &&
      raw.isPressed &&
      isFiniteNumber(raw.pressure)
    ) {
      const clamped = clamp(raw.pressure, 0, 1);
      const isConstantFallback =
        clamped <= FALLBACK_PRESSURE_EPSILON ||
        Math.abs(clamped - 0.5) <= FALLBACK_PRESSURE_EPSILON;
      if (!isConstantFallback) {
        entry.pressureVaried = true;
      }
      if (entry.pressureVaried) {
        out.pressure = clamped;
      }
    }

    // Pen tilt: degrees in [-90, 90]. Ignore constant (0, 0) fallback until
    // a non-zero tilt reading arrives for this pointer.
    if (
      pointerType === 'pen' &&
      (isFiniteNumber(raw.tiltX) || isFiniteNumber(raw.tiltY))
    ) {
      const tx = isFiniteNumber(raw.tiltX) ? raw.tiltX : 0;
      const ty = isFiniteNumber(raw.tiltY) ? raw.tiltY : 0;
      if (Math.abs(tx) > 0 || Math.abs(ty) > 0) {
        entry.tiltVaried = true;
      }
      if (entry.tiltVaried) {
        out.tiltX = clamp(tx / maxPenTiltDeg, -1, 1);
        out.tiltY = clamp(ty / maxPenTiltDeg, -1, 1);
      }
    }

    return out;
  };

  const toEvents = (
    raw: RawPointerContact,
  ): { contact: NormalizedPointerContact; events: EmbodiedInputEvent[] } => {
    const contact = normalize(raw);
    const events: EmbodiedInputEvent[] = [];
    if (contact.pressure !== undefined) {
      events.push({
        kind: 'value',
        sample: {
          channel: 'penPressure',
          value: contact.pressure,
          timestamp: raw.timestamp,
        },
      });
    }
    if (contact.normalizedTouchArea !== undefined) {
      events.push({
        kind: 'value',
        sample: {
          channel: 'touchArea',
          value: contact.normalizedTouchArea,
          timestamp: raw.timestamp,
        },
      });
    }
    if (contact.tiltX !== undefined) {
      events.push({
        kind: 'value',
        sample: {
          channel: 'penTiltX',
          value: contact.tiltX,
          timestamp: raw.timestamp,
        },
      });
    }
    if (contact.tiltY !== undefined) {
      events.push({
        kind: 'value',
        sample: {
          channel: 'penTiltY',
          value: contact.tiltY,
          timestamp: raw.timestamp,
        },
      });
    }
    return { contact, events };
  };

  const releasePointer = (
    pointerId: number,
    reason: EmbodiedResetReason,
    timestamp: number,
  ): EmbodiedResetEvent => {
    history.delete(pointerId);
    return {
      kind: 'reset',
      channels: ['penPressure', 'touchArea', 'penTiltX', 'penTiltY'],
      reason,
      timestamp,
    };
  };

  const resetAll = (
    reason: EmbodiedResetReason,
    timestamp: number,
  ): EmbodiedResetEvent => {
    history.clear();
    return {
      kind: 'reset',
      channels: ['penPressure', 'touchArea', 'penTiltX', 'penTiltY'],
      reason,
      timestamp,
    };
  };

  return { normalize, toEvents, releasePointer, resetAll };
}

export interface RawDeviceTilt {
  /** Front-to-back tilt in degrees (DeviceOrientationEvent.beta). */
  beta: number | null;
  /** Left-to-right tilt in degrees (DeviceOrientationEvent.gamma). */
  gamma: number | null;
  timestamp: number;
}

export interface DeviceTiltNormalizerOptions {
  /** Angles within +/-deadZoneDeg of neutral map to 0. */
  deadZoneDeg?: number;
  /** Angle away from neutral mapped to +/-1.0. */
  maxAngleDeg?: number;
  /** Exponential moving average factor in (0, 1]. Higher = more responsive. */
  smoothingAlpha?: number;
  /** Reset to neutral if no valid reading arrives within this duration. */
  staleTimeoutMs?: number;
}

const DEFAULT_TILT_DEAD_ZONE_DEG = 3;
const DEFAULT_TILT_MAX_ANGLE_DEG = 35;
const DEFAULT_TILT_SMOOTHING_ALPHA = 0.25;
const DEFAULT_TILT_STALE_TIMEOUT_MS = 1500;

function applyTiltCurve(
  deltaDeg: number,
  deadZoneDeg: number,
  maxAngleDeg: number,
): number {
  const magnitude = Math.abs(deltaDeg);
  if (magnitude <= deadZoneDeg) return 0;
  const effectiveSpan = Math.max(1, maxAngleDeg - deadZoneDeg);
  const scaled = clamp((magnitude - deadZoneDeg) / effectiveSpan, 0, 1);
  return deltaDeg < 0 ? -scaled : scaled;
}

/**
 * Pure device-tilt normalizer with neutral calibration, dead zone,
 * exponential smoothing, recenter, and stale-value reset.
 */
export function createDeviceTiltNormalizer(
  options: DeviceTiltNormalizerOptions = {},
) {
  const deadZoneDeg = Math.max(
    0,
    options.deadZoneDeg ?? DEFAULT_TILT_DEAD_ZONE_DEG,
  );
  const maxAngleDeg = Math.max(
    deadZoneDeg + 1,
    options.maxAngleDeg ?? DEFAULT_TILT_MAX_ANGLE_DEG,
  );
  const smoothingAlpha = clamp(
    options.smoothingAlpha ?? DEFAULT_TILT_SMOOTHING_ALPHA,
    0.01,
    1,
  );
  const staleTimeoutMs = Math.max(
    100,
    options.staleTimeoutMs ?? DEFAULT_TILT_STALE_TIMEOUT_MS,
  );

  let neutralBeta: number | null = null;
  let neutralGamma: number | null = null;
  let smoothedX = 0;
  let smoothedY = 0;
  let lastTimestamp: number | null = null;

  const update = (raw: RawDeviceTilt): EmbodiedInputEvent[] => {
    if (!isFiniteNumber(raw.beta) || !isFiniteNumber(raw.gamma)) {
      return [];
    }

    // Calibrate neutral orientation from the first valid reading after enable
    // or recenter.
    if (neutralBeta === null || neutralGamma === null) {
      neutralBeta = raw.beta;
      neutralGamma = raw.gamma;
      smoothedX = 0;
      smoothedY = 0;
      lastTimestamp = raw.timestamp;
      return [
        {
          kind: 'value',
          sample: {
            channel: 'deviceTiltX',
            value: 0,
            timestamp: raw.timestamp,
          },
        },
        {
          kind: 'value',
          sample: {
            channel: 'deviceTiltY',
            value: 0,
            timestamp: raw.timestamp,
          },
        },
      ];
    }

    const targetX = applyTiltCurve(
      raw.gamma - neutralGamma,
      deadZoneDeg,
      maxAngleDeg,
    );
    const targetY = applyTiltCurve(
      raw.beta - neutralBeta,
      deadZoneDeg,
      maxAngleDeg,
    );

    smoothedX += (targetX - smoothedX) * smoothingAlpha;
    smoothedY += (targetY - smoothedY) * smoothingAlpha;
    if (Math.abs(smoothedX) < 1e-4) smoothedX = 0;
    if (Math.abs(smoothedY) < 1e-4) smoothedY = 0;
    lastTimestamp = raw.timestamp;

    return [
      {
        kind: 'value',
        sample: {
          channel: 'deviceTiltX',
          value: smoothedX,
          timestamp: raw.timestamp,
        },
      },
      {
        kind: 'value',
        sample: {
          channel: 'deviceTiltY',
          value: smoothedY,
          timestamp: raw.timestamp,
        },
      },
    ];
  };

  const recenter = (timestamp: number): EmbodiedResetEvent => {
    neutralBeta = null;
    neutralGamma = null;
    smoothedX = 0;
    smoothedY = 0;
    lastTimestamp = null;
    return {
      kind: 'reset',
      channels: ['deviceTiltX', 'deviceTiltY'],
      reason: 'recenter',
      timestamp,
    };
  };

  const checkStale = (now: number): EmbodiedResetEvent | null => {
    if (lastTimestamp === null) return null;
    if (now - lastTimestamp < staleTimeoutMs) return null;
    smoothedX = 0;
    smoothedY = 0;
    lastTimestamp = null;
    return {
      kind: 'reset',
      channels: ['deviceTiltX', 'deviceTiltY'],
      reason: 'stale',
      timestamp: now,
    };
  };

  const reset = (
    reason: EmbodiedResetReason,
    timestamp: number,
  ): EmbodiedResetEvent => {
    neutralBeta = null;
    neutralGamma = null;
    smoothedX = 0;
    smoothedY = 0;
    lastTimestamp = null;
    return {
      kind: 'reset',
      channels: ['deviceTiltX', 'deviceTiltY'],
      reason,
      timestamp,
    };
  };

  const getState = () => ({
    calibrated: neutralBeta !== null && neutralGamma !== null,
    neutralBeta,
    neutralGamma,
    x: smoothedX,
    y: smoothedY,
    lastTimestamp,
  });

  return { update, recenter, checkStale, reset, getState };
}
