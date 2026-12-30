/**
 * The instruments an AI can play on a linked stage, built from oscillators
 * and noise. No samples: nothing to download, nothing to license, and it
 * plays the moment the code is used, on a phone too.
 *
 * Each voice schedules its own nodes on the audio clock and stops them, so
 * the browser frees them without bookkeeping here.
 */
import { type Instrument, midiToHz } from '../../core/stage-link/score.ts';

/** `riser` and `boom` are how a show leads into a drop. They are not in the
 * list an AI writes parts with, because they only work placed on a bar. */
export type VoiceName = Instrument | 'riser' | 'boom';

export interface VoiceRequest {
  instrument: VoiceName;
  /** MIDI notes; empty for a drum hit. */
  notes: number[];
  /** Audio-clock seconds. */
  at: number;
  seconds: number;
  brightness: number;
  /** How hard it is struck; 1 is plain. */
  weight: number;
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
    case 'shaker': {
      const end = shape(gain, at, {
        attack: 0.018,
        peak: 0.16,
        hold: 0.02,
        release: 0.07,
      });
      hiss(
        bench,
        filter(context, 'bandpass', cutoff(brightness, 4200, 9000), 0.9, gain),
        at,
        end,
      );
      return;
    }
    case 'rim': {
      const end = shape(gain, at, {
        attack: 0.001,
        peak: 0.34,
        hold: 0.004,
        release: 0.045,
      });
      tone(bench, 'triangle', cutoff(brightness, 1100, 2400), gain, at, end);
      tone(bench, 'triangle', cutoff(brightness, 340, 700), gain, at, end);
      return;
    }
    case 'tom': {
      const end = shape(gain, at, {
        attack: 0.003,
        peak: 0.6,
        hold: 0.03,
        release: 0.34,
      });
      // Brightness is the size of the drum.
      const hz = cutoff(brightness, 70, 210);
      const skin = tone(bench, 'sine', hz * 1.6, gain, at, end);
      skin.frequency.exponentialRampToValueAtTime(hz, at + 0.11);
      const stick = context.createGain();
      stick.connect(gain);
      stick.gain.setValueAtTime(0.25, at);
      stick.gain.exponentialRampToValueAtTime(SILENT, at + 0.05);
      hiss(bench, filter(context, 'bandpass', 1800, 0.7, stick), at, at + 0.05);
      return;
    }
    case 'crash': {
      const end = shape(gain, at, {
        attack: 0.002,
        peak: 0.22,
        hold: 0.02,
        release: 2.6,
      });
      const air = filter(
        context,
        'highpass',
        cutoff(brightness, 2600, 6200),
        0.5,
        gain,
      );
      hiss(bench, air, at, end);
      // Clashing partials, or it is only a long hat.
      for (const hz of [3170, 4210, 5390]) {
        const ring = context.createGain();
        ring.connect(gain);
        ring.gain.setValueAtTime(0.05, at);
        ring.gain.exponentialRampToValueAtTime(SILENT, at + 0.9);
        tone(bench, 'square', hz, ring, at, at + 0.9);
      }
      return;
    }
    case 'riser': {
      // Everything climbs, and stops dead where the drop is.
      const end = at + seconds;
      gain.gain.setValueAtTime(SILENT, at);
      gain.gain.exponentialRampToValueAtTime(0.32, end);
      const wind = filter(context, 'bandpass', 300, 1.1, gain);
      wind.frequency.setValueAtTime(300, at);
      wind.frequency.exponentialRampToValueAtTime(8000, end);
      hiss(bench, wind, at, end);
      const climb = context.createGain();
      climb.gain.value = 0.16;
      climb.connect(gain);
      for (const cents of [-12, 0, 11]) {
        const siren = tone(bench, 'sawtooth', 110, climb, at, end, cents);
        siren.frequency.exponentialRampToValueAtTime(440, end);
      }
      return;
    }
    case 'boom': {
      const end = shape(gain, at, {
        attack: 0.004,
        peak: 0.8,
        hold: 0.05,
        release: 1.7,
      });
      const sub = tone(bench, 'sine', 96, gain, at, end);
      sub.frequency.exponentialRampToValueAtTime(33, at + 0.5);
      hiss(bench, filter(context, 'lowpass', 320, 0.5, gain), at, at + 0.4);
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
    case 'sub': {
      const end = shape(gain, at, {
        attack: 0.014,
        peak: 0.42 * share,
        hold: seconds * 0.92,
        release: 0.12,
      });
      tone(bench, 'sine', hz, gain, at, end);
      // A phone's speaker plays nothing this low, so a little an octave up.
      const upper = context.createGain();
      upper.gain.value = 0.08 + brightness * 0.3;
      upper.connect(gain);
      tone(bench, 'triangle', hz * 2, upper, at, end);
      return;
    }
    case 'acid': {
      const end = shape(gain, at, {
        attack: 0.004,
        peak: 0.13 * share,
        hold: seconds * 0.7,
        release: 0.08,
      });
      const squelch = filter(context, 'lowpass', 400, 11, gain);
      const top = cutoff(brightness, 500, 5200) * voice.weight;
      squelch.frequency.setValueAtTime(top, at);
      squelch.frequency.exponentialRampToValueAtTime(
        Math.max(120, top * 0.16),
        at + Math.min(0.32, Math.max(0.08, seconds)),
      );
      tone(bench, 'sawtooth', hz, squelch, at, end);
      return;
    }
    case 'strings': {
      const end = shape(gain, at, {
        attack: Math.min(0.35, seconds * 0.35),
        peak: 0.13 * share,
        hold: seconds,
        release: 0.7,
      });
      const bow = filter(
        context,
        'lowpass',
        cutoff(brightness, 700, 6500),
        0.5,
        gain,
      );
      const players = [-11, -4, 5, 12].map((cents) =>
        tone(bench, 'sawtooth', hz, bow, at, end, cents),
      );
      const sway = context.createGain();
      sway.gain.setValueAtTime(0, at);
      sway.gain.linearRampToValueAtTime(7, at + 0.5);
      tone(bench, 'sine', 4.7, sway, at, end);
      for (const player of players) sway.connect(player.detune);
      return;
    }
    case 'choir': {
      const end = shape(gain, at, {
        attack: Math.min(0.5, seconds * 0.4),
        peak: 0.34 * share,
        hold: seconds,
        release: 0.9,
      });
      // The three resonances that make a buzz into an "ah".
      const mouths = (
        [
          [680, 1],
          [1130, 0.6],
          [2700, 0.12 + brightness * 0.3],
        ] as const
      ).map(([formant, amount]) => {
        const mouth = context.createGain();
        mouth.gain.value = amount;
        mouth.connect(gain);
        return filter(context, 'bandpass', formant, 7, mouth);
      });
      const chest = filter(context, 'lowpass', 420, 0.5, gain);
      const breath = context.createGain();
      breath.gain.value = 0.35;
      breath.connect(chest);
      for (const cents of [-9, 1, 10]) {
        const singer = tone(bench, 'sawtooth', hz, breath, at, end, cents);
        for (const mouth of mouths) singer.connect(mouth);
      }
      return;
    }
    case 'organ': {
      const end = shape(gain, at, {
        attack: 0.012,
        peak: 0.2 * share,
        hold: seconds * 0.96,
        release: 0.09,
      });
      // Drawbars: brightness pulls out the upper ones.
      for (const [ratio, amount] of [
        [1, 0.6],
        [2, 0.35],
        [3, 0.1 + brightness * 0.3],
        [6, brightness * 0.18],
      ] as const) {
        const bar = context.createGain();
        bar.gain.value = amount;
        bar.connect(gain);
        tone(bench, 'sine', hz * ratio, bar, at, end);
      }
      return;
    }
    case 'marimba': {
      const end = shape(gain, at, {
        attack: 0.002,
        peak: 0.42 * share,
        hold: 0.01,
        release: 0.62,
      });
      tone(bench, 'sine', hz, gain, at, end);
      const wood = context.createGain();
      wood.connect(gain);
      wood.gain.setValueAtTime(0.15 + brightness * 0.5, at);
      wood.gain.exponentialRampToValueAtTime(SILENT, at + 0.09);
      tone(bench, 'sine', hz * 3.93, wood, at, at + 0.1);
      return;
    }
    case 'brass': {
      const end = shape(gain, at, {
        attack: 0.045,
        peak: 0.17 * share,
        hold: seconds * 0.9,
        release: 0.16,
      });
      const bell = filter(context, 'lowpass', 500, 1.2, gain);
      // The blare: brass gets brighter as it gets louder, then eases.
      bell.frequency.setValueAtTime(cutoff(brightness, 260, 900), at);
      bell.frequency.exponentialRampToValueAtTime(
        cutoff(brightness, 1200, 6500),
        at + 0.07,
      );
      bell.frequency.exponentialRampToValueAtTime(
        cutoff(brightness, 700, 3600),
        at + 0.07 + Math.max(0.15, seconds * 0.6),
      );
      for (const cents of [-7, 0, 8]) {
        tone(bench, 'sawtooth', hz, bell, at, end, cents);
      }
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
  into: AudioNode,
): void {
  let out = into;
  if (voice.weight !== 1) {
    const struck = bench.context.createGain();
    struck.gain.value = voice.weight;
    struck.connect(into);
    out = struck;
  }
  if (voice.notes.length === 0) {
    playDrum(bench, voice, out);
    return;
  }
  // A six-note chord is not six times as loud as one note.
  const share = 1 / Math.sqrt(voice.notes.length);
  for (const note of voice.notes) playNote(bench, voice, note, share, out);
}
