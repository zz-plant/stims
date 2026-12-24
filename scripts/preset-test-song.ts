/**
 * The song `lab:preset-test` plays: 100 BPM drums, bass, chords and a lead
 * synthesized from arithmetic, so it carries no rights and is the same on
 * every run. One bar in four drops the drums.
 */
import { buildAudioFileInputs } from './audio-file-inputs.ts';

const SAMPLE_RATE = 44100;
const BEAT = 60 / 100;
const BAR = BEAT * 4;
/** Hits in beats from the start of a bar. */
const KICKS = [0, 0.75, 2, 2.5, 3.25];
const SNARES = [1, 3];
const CHORDS = [
  [110, 220, 261.6, 329.6],
  [87.3, 174.6, 220, 261.6],
  [130.8, 196, 261.6, 329.6],
  [98, 196, 246.9, 293.7],
];
const LEAD = [659.3, 587.3, 523.3, 587.3, 784, 659.3, 587.3, 440];

/** A repeatable stand-in for noise: a xorshift sequence, -1 to 1. */
function noise() {
  let state = 0x2545f491;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x7fffffff - 1;
  };
}

export function renderSong(seconds: number): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * SAMPLE_RATE));
  const hiss = noise();
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const bar = Math.floor(t / BAR);
    const beat = (t - bar * BAR) / BEAT;
    const drums = bar % 4 !== 3;
    let v = 0;
    const white = hiss();
    if (drums) {
      for (const hit of KICKS) {
        const since = (beat - hit) * BEAT;
        if (since >= 0 && since < 0.3) {
          const phase = 50 * since + 6 * (1 - Math.exp(-since * 30));
          v += 0.8 * Math.sin(2 * Math.PI * phase) * Math.exp(-since * 12);
        }
      }
      for (const hit of SNARES) {
        const since = (beat - hit) * BEAT;
        if (since >= 0 && since < 0.2) v += 0.3 * white * Math.exp(-since * 22);
      }
      const hat = (beat * 2 - Math.floor(beat * 2)) * (BEAT / 2);
      v += 0.1 * white * Math.exp(-hat * 60);
    }
    const chord = CHORDS[bar % CHORDS.length] as number[];
    v += 0.05 * Math.sin(2 * Math.PI * (chord[0] as number) * t);
    for (const hz of chord.slice(1)) v += 0.04 * Math.sin(2 * Math.PI * hz * t);
    const step = Math.floor(beat * 2);
    const held = (beat * 2 - step) * (BEAT / 2);
    const lead = LEAD[(bar * 3 + step) % LEAD.length] as number;
    v += 0.09 * Math.sin(2 * Math.PI * lead * t) * Math.exp(-held * 5);
    out[i] = Math.max(-1, Math.min(1, v * 0.7));
  }
  return out;
}

export interface SongFrame {
  frequencyData: Uint8Array;
  waveformData: Uint8Array;
}

/** The song as the live analyser would hand it to the player, per frame. */
export async function songFrames(
  frames: number,
  fps: number,
): Promise<SongFrame[]> {
  const samples = renderSong(frames / fps + 0.5);
  const inputs = await buildAudioFileInputs(
    { sampleRate: SAMPLE_RATE, channels: [samples] },
    { fps, frames },
  );
  return inputs.map((input) => ({
    frequencyData: Uint8Array.from(input.frequencyData),
    waveformData: Uint8Array.from(input.waveformData),
  }));
}
