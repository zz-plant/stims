/**
 * The instruments an AI can play on a linked stage, built from oscillators
 * and noise. No samples: nothing to download, nothing to license, and it
 * plays the moment the code is used, on a phone too.
 *
 * Each voice schedules its own nodes on the audio clock and stops them, so
 * the browser frees them without bookkeeping here.
 */
import { type Instrument, midiToHz } from '../../core/stage-link/score.ts';

export interface VoiceRequest {
  instrument: Instrument;
  /** MIDI notes; empty for a drum hit. */
  notes: number[];
  /** Audio-clock seconds. */
  at: number;
  seconds: number;
  brightness: number;
}

export interface VoiceBench {
  context: BaseAudioContext;
  /** Two seconds of white noise, shared by every noisy voice. */
  noise: AudioBuffer;
}

const SILENT = 0.0001;

export function createNoise(context: BaseAudioContext): AudioBuffer {
  const buffer = context.createBuffer(
    1,
    context.sampleRate * 2,
    context.sampleRate,
  );
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** A room, as an impulse response: noise dying away, duller as it goes. */
export function createRoom(context: BaseAudioContext): AudioBuffer {
  const seconds = 2.8;
  const length = Math.floor(context.sampleRate * seconds);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    let dull = 0;
    for (let i = 0; i < length; i += 1) {
      const age = i / length;
      const smoothing = 0.35 + age * 0.55;
      dull = dull * smoothing + (Math.random() * 2 - 1) * (1 - smoothing);
      data[i] = dull * (1 - age) ** 2.6;
    }
  }
  return buffer;
}

/** A gain that rises, holds and falls. Returns when it reaches silence. */
function shape(
  gain: GainNode,
  at: number,
  {
    attack,
    peak,
    hold,
    release,
  }: { attack: number; peak: number; hold: number; release: number },
): number {
  const level = gain.gain;
  level.setValueAtTime(SILENT, at);
  level.exponentialRampToValueAtTime(peak, at + attack);
  const letGo = at + Math.max(attack, hold);
  level.setValueAtTime(peak, letGo);
  level.exponentialRampToValueAtTime(SILENT, letGo + release);
  return letGo + release;
}

function tone(
  { context }: VoiceBench,
  type: OscillatorType,
  hz: number,
  into: AudioNode,
  at: number,
  until: number,
  cents = 0,
): OscillatorNode {
  const oscillator = context.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(hz, at);
  oscillator.detune.setValueAtTime(cents, at);
  oscillator.connect(into);
  oscillator.start(at);
  oscillator.stop(until + 0.05);
  return oscillator;
}

function hiss(
  { context, noise }: VoiceBench,
  into: AudioNode,
  at: number,
  until: number,
): void {
  const source = context.createBufferSource();
  source.buffer = noise;
  source.loop = true;
  source.connect(into);
  // A different stretch each time, or every hat is the same hat.
  source.start(at, Math.random() * 1.5);
  source.stop(until + 0.05);
}

function filter(
  context: BaseAudioContext,
  type: BiquadFilterType,
  hz: number,
  q: number,
  into: AudioNode,
): BiquadFilterNode {
  const node = context.createBiquadFilter();
  node.type = type;
  node.frequency.value = hz;
  node.Q.value = q;
  node.connect(into);
  return node;
}

/** 0–1 onto a filter range the way ears hear it: by octaves. */
const cutoff = (brightness: number, low: number, high: number) =>
  low * (high / low) ** brightness;

function playDrum(bench: VoiceBench, voice: VoiceRequest, out: AudioNode) {
  const { context } = bench;
  const { at, brightness, seconds } = voice;
  const gain = context.createGain();
  gain.connect(out);

  switch (voice.instrument) {
    case 'kick': {
      const end = shape(gain, at, {
        attack: 0.003,
        peak: 0.95,
        hold: 0.03,
        release: 0.32,
      });
      const body = tone(bench, 'sine', 130, gain, at, end);
      body.frequency.exponentialRampToValueAtTime(46, at + 0.09);
      return;
    }
    case 'snare': {
      const end = shape(gain, at, {
        attack: 0.002,
        peak: 0.5,
        hold: 0.01,
        release: 0.18,
      });
      hiss(
        bench,
        filter(context, 'bandpass', cutoff(brightness, 1200, 3800), 0.7, gain),
        at,
        end,
      );
      const body = tone(bench, 'triangle', 210, gain, at, at + 0.09);
      body.frequency.exponentialRampToValueAtTime(150, at + 0.08);
      return;
    }
    case 'clap': {
      // Three quick slaps, then the tail.
      const level = gain.gain;
      level.setValueAtTime(SILENT, at);
      for (const slap of [0, 0.011, 0.022]) {
        level.setValueAtTime(0.85, at + slap);
        level.exponentialRampToValueAtTime(0.12, at + slap + 0.01);
      }
      level.setValueAtTime(0.85, at + 0.033);
      level.exponentialRampToValueAtTime(SILENT, at + 0.2);
      hiss(
        bench,
        filter(context, 'bandpass', cutoff(brightness, 900, 2400), 1.2, gain),
        at,
        at + 0.2,
      );
      return;
    }
    case 'waves': {
      // Surf: swells for the first half of its length and draws back.
      const length = Math.max(1, seconds);
      const level = gain.gain;
      level.setValueAtTime(SILENT, at);
      level.linearRampToValueAtTime(0.5, at + length * 0.45);
      level.linearRampToValueAtTime(SILENT, at + length);
      const tide = filter(
        context,
        'lowpass',
        cutoff(brightness, 180, 1200),
        0.4,
        gain,
      );
      tide.frequency.setValueAtTime(cutoff(brightness, 180, 1200), at);
      tide.frequency.linearRampToValueAtTime(
        cutoff(brightness, 420, 3200),
        at + length * 0.45,
      );
      tide.frequency.linearRampToValueAtTime(
        cutoff(brightness, 180, 1200),
        at + length,
      );
      hiss(bench, tide, at, at + length);
      return;
    }
    default: {
      const open = voice.instrument === 'openhat';
      const end = shape(gain, at, {
        attack: 0.002,
        peak: 0.2,
        hold: 0.004,
        release: open ? 0.34 : 0.05,
      });
      hiss(
        bench,
        filter(context, 'highpass', cutoff(brightness, 5200, 9800), 0.8, gain),
        at,
        end,
      );
    }
  }
}

function playNote(
  bench: VoiceBench,
  voice: VoiceRequest,
  note: number,
  share: number,
  out: AudioNode,
) {
  const { context } = bench;
  const { at, brightness, seconds } = voice;
  const hz = midiToHz(note);
  const gain = context.createGain();
  gain.connect(out);

  switch (voice.instrument) {
    case 'bass': {
      const end = shape(gain, at, {
        attack: 0.012,
        peak: 0.24 * share,
        hold: seconds * 0.9,
        release: 0.16,
      });
      const low = filter(
        context,
        'lowpass',
        cutoff(brightness, 160, 1800),
        1,
        gain,
      );
      tone(bench, 'sawtooth', hz, low, at, end);
      tone(bench, 'sine', hz, gain, at, end);
      return;
    }
    case 'pad': {
      const attack = Math.min(1.2, seconds * 0.4);
      const end = shape(gain, at, {
        attack,
        peak: 0.17 * share,
        hold: seconds,
        release: 1.4,
      });
      const soft = filter(
        context,
        'lowpass',
        cutoff(brightness, 260, 4200),
        0.6,
        gain,
      );
      for (const cents of [-9, 0, 8]) {
        tone(bench, 'sawtooth', hz, soft, at, end, cents);
      }
      return;
    }
    case 'keys': {
      const end = shape(gain, at, {
        attack: 0.006,
        peak: 0.3 * share,
        hold: 0.02,
        release: Math.max(0.5, Math.min(2.6, seconds + 0.4)),
      });
      const body = tone(bench, 'sine', hz, gain, at, end);
      // One oscillator bending another: an electric piano's bark, which dies
      // away faster than the note does.
      const bark = context.createGain();
      bark.gain.setValueAtTime(hz * (0.4 + brightness * 1.8), at);
      bark.gain.exponentialRampToValueAtTime(hz * 0.05, at + 0.35);
      bark.connect(body.frequency);
      tone(bench, 'sine', hz, bark, at, end);
      return;
    }
    case 'pluck': {
      const end = shape(gain, at, {
        attack: 0.003,
        peak: 0.3 * share,
        hold: 0.01,
        release: 0.45,
      });
      const string = filter(
        context,
        'lowpass',
        cutoff(brightness, 900, 7000),
        2,
        gain,
      );
      string.frequency.setValueAtTime(cutoff(brightness, 900, 7000), at);
      string.frequency.exponentialRampToValueAtTime(
        cutoff(brightness, 220, 1400),
        at + 0.18,
      );
      tone(bench, 'triangle', hz, string, at, end);
      tone(bench, 'sawtooth', hz, string, at, end, 4);
      return;
    }
    case 'bell': {
      const end = shape(gain, at, {
        attack: 0.003,
        peak: 0.2 * share,
        hold: 0.01,
        release: 3.2,
      });
      const body = tone(bench, 'sine', hz, gain, at, end);
      const strike = context.createGain();
      strike.gain.setValueAtTime(hz * (0.5 + brightness * 2.5), at);
      strike.gain.exponentialRampToValueAtTime(hz * 0.02, at + 1.4);
      strike.connect(body.frequency);
      tone(bench, 'sine', hz * 3.5, strike, at, end);
      return;
    }
    default: {
      const end = shape(gain, at, {
        attack: 0.03,
        peak: 0.14 * share,
        hold: seconds * 0.95,
        release: 0.22,
      });
      const singing = filter(
        context,
        'lowpass',
        cutoff(brightness, 600, 6000),
        3,
        gain,
      );
      const voices = [
        tone(bench, 'square', hz, singing, at, end),
        tone(bench, 'sawtooth', hz, singing, at, end, 6),
      ];
      // Vibrato that arrives after the note does.
      const depth = context.createGain();
      depth.gain.setValueAtTime(0, at);
      depth.gain.linearRampToValueAtTime(14, at + 0.6);
      tone(bench, 'sine', 5.2, depth, at, end);
      for (const oscillator of voices) depth.connect(oscillator.detune);
    }
  }
}

/** Sounds one step of one part. */
export function playVoice(
  bench: VoiceBench,
  voice: VoiceRequest,
  out: AudioNode,
): void {
  if (voice.notes.length === 0) {
    playDrum(bench, voice, out);
    return;
  }
  // A six-note chord is not six times as loud as one note.
  const share = 1 / Math.sqrt(voice.notes.length);
  for (const note of voice.notes) playNote(bench, voice, note, share, out);
}
