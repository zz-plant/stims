/**
 * What a custom wave reads as `value1` and `value2`: MilkDrop's own sound
 * buffers, scaled and smoothed the way its DrawCustomWaves does it. Presets
 * multiply these numbers by constants picked for that range, so a buffer in
 * any other range draws them too small, too big or off the screen.
 */

import type { MilkdropRuntimeSignals } from '../types';
import { clamp } from './shared';

/** Points in MilkDrop's waveform and spectrum buffers. */
const BUFFER_SIZE = 512;
const FFT_SIZE = BUFFER_SIZE * 2;
const WAVEFORM_SCALE = 0.004;
const SPECTRUM_SCALE = 0.15;

const EQUALIZE = Float32Array.from(
  { length: BUFFER_SIZE },
  (_, index) => -0.02 * Math.log((BUFFER_SIZE - index) / BUFFER_SIZE),
);

const BIT_REVERSED = Uint16Array.from({ length: FFT_SIZE }, (_, index) => {
  let reversed = 0;
  for (let bit = 1; bit < FFT_SIZE; bit <<= 1) {
    reversed = (reversed << 1) | (index & bit ? 1 : 0);
  }
  return reversed;
});

const real = new Float32Array(FFT_SIZE);
const imaginary = new Float32Array(FFT_SIZE);

/** Sample `index` of `size` spread over the recording, around zero. */
function signedSample(data: Uint8Array, index: number, size: number) {
  return (data[Math.floor((index * data.length) / size)] ?? 128) - 128;
}

function fillWaveform(data: Uint8Array, out: Float32Array) {
  let previous = signedSample(data, 0, FFT_SIZE);
  for (let index = 0; index < BUFFER_SIZE; index += 1) {
    out[index] = 0.5 * (signedSample(data, index * 2, FFT_SIZE) + previous);
    previous = signedSample(data, index * 2 + 1, FFT_SIZE);
  }
}

/** Magnitudes of the waveform's transform, with MilkDrop's treble lift. */
function fillSpectrum(data: Uint8Array, out: Float32Array) {
  for (let index = 0; index < FFT_SIZE; index += 1) {
    real[index] = signedSample(data, BIT_REVERSED[index] ?? 0, FFT_SIZE);
  }
  imaginary.fill(0);
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let offset = 0; offset < half; offset += 1) {
      const cos = Math.cos(step * offset);
      const sin = Math.sin(step * offset);
      for (let low = offset; low < FFT_SIZE; low += size) {
        const high = low + half;
        const highReal = real[high] as number;
        const highImaginary = imaginary[high] as number;
        const turnedReal = cos * highReal - sin * highImaginary;
        const turnedImaginary = cos * highImaginary + sin * highReal;
        real[high] = (real[low] as number) - turnedReal;
        imaginary[high] = (imaginary[low] as number) - turnedImaginary;
        real[low] = (real[low] as number) + turnedReal;
        imaginary[low] = (imaginary[low] as number) + turnedImaginary;
      }
    }
  }
  for (let index = 0; index < BUFFER_SIZE; index += 1) {
    out[index] =
      (EQUALIZE[index] as number) *
      Math.hypot(real[index] as number, imaginary[index] as number);
  }
}

type Channels = { left: Float32Array; right: Float32Array };
const createChannels = (): Channels => ({
  left: new Float32Array(BUFFER_SIZE),
  right: new Float32Array(BUFFER_SIZE),
});

/** Scratch shared by every wave of one build; no build outlives its call. */
const waveform = createChannels();
const spectrum = createChannels();

/**
 * One frame's sound for the custom waves. Each buffer is worked out the first
 * time a wave asks for it, so a preset with no spectrum wave runs no FFT.
 */
export function customWaveSound(signals: MilkdropRuntimeSignals) {
  const left = signals.waveformDataL ?? signals.waveformData;
  const right = signals.waveformDataR ?? signals.waveformData;
  const load = (
    channels: Channels,
    fill: (data: Uint8Array, out: Float32Array) => void,
  ) => {
    if (!left?.length || !right?.length) {
      channels.left.fill(0);
      channels.right.fill(0);
      return channels;
    }
    fill(left, channels.left);
    if (right === left) {
      channels.right.set(channels.left);
    } else {
      fill(right, channels.right);
    }
    return channels;
  };
  let waveformReady = false;
  let spectrumReady = false;
  return (useSpectrum: boolean): Channels => {
    if (useSpectrum) {
      if (!spectrumReady) load(spectrum, fillSpectrum);
      spectrumReady = true;
      return spectrum;
    }
    if (!waveformReady) load(waveform, fillWaveform);
    waveformReady = true;
    return waveform;
  };
}

export type CustomWaveSampleRequest = {
  /** Points MilkDrop would draw: `samples` less `sep`. */
  span: number;
  /** Points Stims draws, which a detail setting can make fewer or more. */
  count: number;
  sep: number;
  useSpectrum: boolean;
  scaling: number;
  waveScale: number;
  smoothing: number;
};

/** Fills `value1` and `value2` with `count` smoothed, scaled samples. */
export function fillCustomWaveSamples(
  { left, right }: Channels,
  request: CustomWaveSampleRequest,
  value1: Float32Array,
  value2: Float32Array,
) {
  const { count, sep, useSpectrum } = request;
  const span = Math.min(request.span, BUFFER_SIZE - sep);
  const firstLeft = useSpectrum
    ? 0
    : Math.floor((BUFFER_SIZE - span) / 2 - sep / 2);
  const firstRight = useSpectrum
    ? 0
    : Math.floor((BUFFER_SIZE - span) / 2 + sep / 2);
  const step = (useSpectrum ? BUFFER_SIZE - sep : span) / count;
  const scale =
    (useSpectrum ? SPECTRUM_SCALE : WAVEFORM_SCALE) *
    request.scaling *
    request.waveScale;
  const keep = Math.sqrt(clamp(request.smoothing, 0, 1) * 0.98);
  const take = 1 - keep;
  const last = BUFFER_SIZE - 1;

  value1[0] = left[clamp(firstLeft, 0, last)] ?? 0;
  value2[0] = right[clamp(firstRight, 0, last)] ?? 0;
  for (let point = 1; point < count; point += 1) {
    const offset = Math.floor(point * step);
    value1[point] =
      (left[clamp(offset + firstLeft, 0, last)] ?? 0) * take +
      (value1[point - 1] as number) * keep;
    value2[point] =
      (right[clamp(offset + firstRight, 0, last)] ?? 0) * take +
      (value2[point - 1] as number) * keep;
  }
  // MilkDrop smooths forwards, then backwards, then scales.
  for (let point = count - 2; point >= 0; point -= 1) {
    value1[point] =
      (value1[point] as number) * take + (value1[point + 1] as number) * keep;
    value2[point] =
      (value2[point] as number) * take + (value2[point + 1] as number) * keep;
  }
  for (let point = 0; point < count; point += 1) {
    value1[point] = (value1[point] as number) * scale;
    value2[point] = (value2[point] as number) * scale;
  }
}
