/**
 * The live-set MIDI file: a clip a DAW plays into Stims.
 *
 * `docs/guides/stims-live-set.mid` is this function's output, committed so a
 * performer can download it and drag it into Ableton Live (or any DAW that
 * reads Standard MIDI Files) without building anything. A test rebuilds it
 * and compares bytes, so the file cannot drift from the layout below or from
 * the `stims-live-set-port` profile it plays.
 *
 * What it plays, over 16 bars of 4/4 at 120 BPM:
 * - a random preset on bars 1 and 9, the next waveform on bars 5 and 13;
 * - zoom and warp drifting either side of neutral, and a slow sway of
 *   rotation, as controller curves a DAW can show and edit.
 *
 * Nothing here changes brightness, and nothing repeats faster than once
 * every four bars, so the clip itself cannot strobe. The live flash
 * governor still watches everything a preset does in response.
 */
import {
  STIMS_LIVE_SET_CC_BINDINGS,
  STIMS_LIVE_SET_NOTE_BINDINGS,
} from './midi-controller-presets.ts';

export const LIVE_SET_TICKS_PER_BEAT = 96;
export const LIVE_SET_BPM = 120;
export const LIVE_SET_BARS = 16;
const BEATS_PER_BAR = 4;
const TICKS_PER_BAR = LIVE_SET_TICKS_PER_BEAT * BEATS_PER_BAR;
const LENGTH_TICKS = TICKS_PER_BAR * LIVE_SET_BARS;
/** Controller curves step every sixteenth note. */
const CC_STEP_TICKS = LIVE_SET_TICKS_PER_BEAT / 4;
const PAD_LENGTH_TICKS = LIVE_SET_TICKS_PER_BEAT / 4;
const PAD_VELOCITY = 100;

const NOTE_NEXT_PRESET = 36;
const NOTE_NEXT_WAVEFORM = 40;
const CC_ZOOM = 20;
const CC_WARP = 21;
const CC_ROT = 22;

/** Note names as Ableton Live spells them (middle C is C3, so 36 is C1). */
const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
];

export function abletonNoteName(note: number): string {
  return `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 2}`;
}

type TimedEvent = { tick: number; order: number; bytes: number[] };

/** Inverse of a binding's min..max scaling, for writing curves in units. */
function ccValueFor(cc: number, value: number): number {
  const binding = STIMS_LIVE_SET_CC_BINDINGS[cc];
  const ratio = (value - binding.min) / (binding.max - binding.min);
  return Math.max(0, Math.min(127, Math.round(ratio * 127)));
}

function textMeta(type: number, text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)];
  return [0xff, type, ...variableLength(bytes.length), ...bytes];
}

function variableLength(value: number): number[] {
  const out = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return out;
}

function padLegend(): string {
  const labels: Record<string, string> = {
    'action:next-preset': 'random preset',
    'action:previous-preset': 'previous preset',
    'action:queue-take': 'play the queued preset',
    'action:queue-add': 'queue this preset',
    'action:wave-mode-next': 'next waveform',
    'action:tap-tempo': 'tap tempo',
    'action:sensory-calm': 'calm the visuals',
    'action:sensory-reset': 'reset the mood dials',
  };
  return Object.entries(STIMS_LIVE_SET_NOTE_BINDINGS)
    .map(([note, binding]) => {
      const label = labels[binding.target] ?? binding.target;
      return `${abletonNoteName(Number(note))} ${label}`;
    })
    .join(', ');
}

function dialLegend(): string {
  return Object.entries(STIMS_LIVE_SET_CC_BINDINGS)
    .map(([cc, binding]) => `CC ${cc} ${binding.target}`)
    .join(', ');
}

/** A curve sampled every sixteenth, writing only values that change. */
function curve(
  cc: number,
  valueAt: (bar: number) => number,
  order: number,
): TimedEvent[] {
  const events: TimedEvent[] = [];
  let last = -1;
  for (let tick = 0; tick < LENGTH_TICKS; tick += CC_STEP_TICKS) {
    const raw = ccValueFor(cc, valueAt(tick / TICKS_PER_BAR));
    if (raw === last) continue;
    last = raw;
    events.push({ tick, order, bytes: [0xb0, cc, raw] });
  }
  return events;
}

function pad(note: number, bar: number): TimedEvent[] {
  const tick = bar * TICKS_PER_BAR;
  return [
    { tick, order: 1, bytes: [0x90, note, PAD_VELOCITY] },
    // Note-off sorts first at a shared tick (order 0), so a pad that ends
    // where another starts is released before the next press.
    { tick: tick + PAD_LENGTH_TICKS, order: 0, bytes: [0x80, note, 0] },
  ];
}

/** Triangle wave in [0, 1] with the given period in bars. */
function triangle(bar: number, periodBars: number): number {
  const phase = (bar / periodBars) % 1;
  return phase < 0.5 ? phase * 2 : 2 - phase * 2;
}

export function buildLiveSetMidiFile(): Uint8Array {
  const microsecondsPerBeat = Math.round(60_000_000 / LIVE_SET_BPM);
  const header: TimedEvent[] = [
    { tick: 0, order: -3, bytes: textMeta(0x03, 'Stims live set') },
    { tick: 0, order: -3, bytes: textMeta(0x01, `Pads: ${padLegend()}`) },
    { tick: 0, order: -3, bytes: textMeta(0x01, `Dials: ${dialLegend()}`) },
    {
      tick: 0,
      order: -2,
      bytes: [
        0xff,
        0x51,
        0x03,
        (microsecondsPerBeat >> 16) & 0xff,
        (microsecondsPerBeat >> 8) & 0xff,
        microsecondsPerBeat & 0xff,
      ],
    },
    // 4/4, metronome every quarter, eight 32nds per quarter.
    { tick: 0, order: -2, bytes: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] },
  ];

  const events: TimedEvent[] = [
    ...header,
    ...pad(NOTE_NEXT_PRESET, 0),
    ...pad(NOTE_NEXT_WAVEFORM, 4),
    ...pad(NOTE_NEXT_PRESET, 8),
    ...pad(NOTE_NEXT_WAVEFORM, 12),
    // Zoom breathes 1.0 -> 1.06 -> 1.0 every eight bars.
    ...curve(CC_ZOOM, (bar) => 1 + 0.06 * triangle(bar, 8), 2),
    // Warp drifts 1.0 -> 1.5 -> 1.0 across the whole clip.
    ...curve(CC_WARP, (bar) => 1 + 0.5 * triangle(bar, 16), 2),
    // Rotation sways +-0.05 around still, once per clip.
    ...curve(
      CC_ROT,
      (bar) => 0.05 * Math.sin((2 * Math.PI * bar) / LIVE_SET_BARS),
      2,
    ),
  ].sort((a, b) => a.tick - b.tick || a.order - b.order);

  const track: number[] = [];
  let previousTick = 0;
  for (const event of events) {
    track.push(...variableLength(event.tick - previousTick), ...event.bytes);
    previousTick = event.tick;
  }
  track.push(...variableLength(LENGTH_TICKS - previousTick), 0xff, 0x2f, 0x00);

  const bytes = [
    // MThd: format 0 (one track), one track, ticks per quarter note.
    0x4d,
    0x54,
    0x68,
    0x64,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    (LIVE_SET_TICKS_PER_BEAT >> 8) & 0xff,
    LIVE_SET_TICKS_PER_BEAT & 0xff,
    // MTrk
    0x4d,
    0x54,
    0x72,
    0x6b,
    (track.length >>> 24) & 0xff,
    (track.length >> 16) & 0xff,
    (track.length >> 8) & 0xff,
    track.length & 0xff,
    ...track,
  ];
  return Uint8Array.from(bytes);
}
