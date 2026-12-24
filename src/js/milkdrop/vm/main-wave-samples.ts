/**
 * What the main wave reads as sound: MilkDrop's 512-point waveform for each
 * channel, smoothed along its length by fWaveSmoothing. Every wave mode draws
 * from these two buffers, each from its own part of them. Values are around
 * zero, -1 to 1, before fWaveScale.
 */

import type { MilkdropRuntimeSignals } from '../types';

const BUFFER_SIZE = 512;
const SOURCE_SIZE = BUFFER_SIZE * 2;
/** The left channel runs this far ahead of the right in modes 1, 2, 3 and 5. */
const LEAD = 32;
/** The same lead in mode 4, on the right channel. */
const LINE_LEAD = 25;
/** The circle of mode 0: its points, and where they start in the buffer. */
const CIRCLE_POINTS = 256;
const CIRCLE_START = 127;
/** Modes 1, 6 and 7 draw half the buffer; 6 and 7 draw its middle. */
const HALF_POINTS = BUFFER_SIZE / 2;
const MIDDLE_START = BUFFER_SIZE / 4;

type Source = Uint8Array | Float32Array;
type Channels = { left: Float32Array; right: Float32Array };

/** Scratch shared by every main wave; no build outlives its call. */
const buffers: Channels = {
  left: new Float32Array(BUFFER_SIZE),
  right: new Float32Array(BUFFER_SIZE),
};

function readSource(data: Source, index: number) {
  const value = data[Math.floor((index * data.length) / SOURCE_SIZE)] ?? 0;
  return data instanceof Float32Array ? value : (value - 128) / 128;
}

function fillChannel(data: Source, smoothing: number, out: Float32Array) {
  let previous = readSource(data, 0);
  for (let index = 0; index < BUFFER_SIZE; index += 1) {
    const raw = 0.5 * (readSource(data, index * 2) + previous);
    previous = readSource(data, index * 2 + 1);
    out[index] =
      index === 0
        ? raw
        : raw * (1 - smoothing) + (out[index - 1] as number) * smoothing;
  }
}

function pickSources(signals: MilkdropRuntimeSignals): [Source, Source] | null {
  const pairs: Array<[Source | null | undefined, Source | null | undefined]> = [
    [signals.waveformFloatDataL, signals.waveformFloatDataR],
    [signals.waveformFloatData, signals.waveformFloatData],
    [signals.waveformDataL, signals.waveformDataR],
    [signals.waveformData, signals.waveformData],
    [signals.frequencyData, signals.frequencyData],
  ];
  for (const [left, right] of pairs) {
    if (left?.length && right?.length) return [left, right];
  }
  return null;
}

/** The value `position` points into a buffer, which wraps at its end. */
function at(buffer: Float32Array, position: number) {
  const whole = Math.floor(position);
  const low = buffer[whole % BUFFER_SIZE] as number;
  const high = buffer[(whole + 1) % BUFFER_SIZE] as number;
  return low + (high - low) * (position - whole);
}

/**
 * MilkDrop's circle has no seam: its first tenth fades over from the samples
 * that follow its last point.
 */
function circleSample(right: Float32Array, t: number) {
  const point = t * CIRCLE_POINTS;
  const seam = (CIRCLE_POINTS + 1) / 10;
  const own = at(right, CIRCLE_START + point);
  const next = CIRCLE_START + CIRCLE_POINTS + 1;
  if (point >= CIRCLE_POINTS) return at(right, next);
  if (point >= seam) return own;
  const fade = 0.5 - 0.5 * Math.cos((point / seam) * Math.PI);
  return at(right, next + point) * (1 - fade) + own * fade;
}

export type MainWaveSamples = {
  /** The value a mode is mostly made of, at `t` (0 to 1) along the wave. */
  primary: (t: number) => number;
  /** The other value a mode uses at `t`; mode 0 and mode 6 have none. */
  secondary: (t: number) => number;
  /** Mode 5 multiplies four values: these are its other two. */
  leftHere: (t: number) => number;
  rightAhead: (t: number) => number;
};

export function readMainWaveSamples(
  signals: MilkdropRuntimeSignals,
  mode: number,
  smoothing: number,
): MainWaveSamples {
  const { left, right } = buffers;
  const sources = pickSources(signals);
  if (sources) {
    fillChannel(sources[0], smoothing, left);
    if (sources[0] === sources[1]) {
      right.set(left);
    } else {
      fillChannel(sources[1], smoothing, right);
    }
  } else {
    left.fill(0);
    right.fill(0);
  }
  const whole = BUFFER_SIZE - 1;
  const half = HALF_POINTS - 1;
  const none = () => 0;
  const leftHere = (t: number) => at(left, t * whole);
  const rightAhead = (t: number) => at(right, t * whole + LEAD);
  const pick = (
    primary: (t: number) => number,
    secondary: (t: number) => number = none,
  ) => ({ primary, secondary, leftHere, rightAhead });
  switch (mode) {
    case 0:
      return pick((t) => circleSample(right, t));
    case 1:
      return pick(
        (t) => at(right, t * half),
        (t) => at(left, t * half + LEAD),
      );
    case 4:
      return pick(leftHere, (t) => at(right, t * whole + LINE_LEAD));
    case 6:
      return pick((t) => at(left, MIDDLE_START + t * half));
    case 7:
      return pick(
        (t) => at(left, MIDDLE_START + t * half),
        (t) => at(right, MIDDLE_START + t * half),
      );
    default:
      return pick(
        (t) => at(right, t * whole),
        (t) => at(left, t * whole + LEAD),
      );
  }
}
