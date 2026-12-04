import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  matchMidiProfile,
  STIMS_LIVE_SET_CC_BINDINGS,
  STIMS_LIVE_SET_NOTE_BINDINGS,
} from '../../src/js/frontend/midi-controller-presets.ts';
import {
  abletonNoteName,
  buildLiveSetMidiFile,
  LIVE_SET_BARS,
  LIVE_SET_BPM,
  LIVE_SET_TICKS_PER_BEAT,
} from '../../src/js/frontend/midi-live-set-file.ts';
import { padActionIdOf } from '../../src/js/frontend/midi-pad-actions.ts';

const COMMITTED_FILE = join(
  import.meta.dir,
  '../../docs/guides/stims-live-set.mid',
);

type ParsedEvent =
  | { tick: number; kind: 'cc'; cc: number; value: number }
  | { tick: number; kind: 'note'; note: number; on: boolean }
  | { tick: number; kind: 'meta'; type: number; data: Uint8Array };

/** A Standard MIDI File reader for what a DAW would read: format, timing,
 * and the event list, with running status. Independent of the writer. */
function parseMidi(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) =>
    String.fromCharCode(...bytes.subarray(at, at + 4));
  expect(tag(0)).toBe('MThd');
  expect(view.getUint32(4)).toBe(6);
  const format = view.getUint16(8);
  const tracks = view.getUint16(10);
  const division = view.getUint16(12);
  expect(tag(14)).toBe('MTrk');
  const length = view.getUint32(18);
  const end = 22 + length;
  expect(end).toBe(bytes.length);

  let at = 22;
  const readVlq = () => {
    let value = 0;
    for (;;) {
      const byte = bytes[at++];
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
  };
  const events: ParsedEvent[] = [];
  let tick = 0;
  let status = 0;
  while (at < end) {
    tick += readVlq();
    if (bytes[at] & 0x80) status = bytes[at++];
    if (status === 0xff) {
      const type = bytes[at++];
      const size = readVlq();
      events.push({
        tick,
        kind: 'meta',
        type,
        data: bytes.subarray(at, at + size),
      });
      at += size;
      continue;
    }
    const kind = status & 0xf0;
    const a = bytes[at++];
    const b = bytes[at++];
    if (kind === 0xb0) events.push({ tick, kind: 'cc', cc: a, value: b });
    else if (kind === 0x90 || kind === 0x80)
      events.push({ tick, kind: 'note', note: a, on: kind === 0x90 && b > 0 });
    else throw new Error(`unexpected status ${status.toString(16)}`);
  }
  return { format, tracks, division, events };
}

describe('live-set MIDI file', () => {
  const parsed = parseMidi(buildLiveSetMidiFile());

  test('the committed file is exactly what the builder makes', () => {
    // Regenerate with buildLiveSetMidiFile() when the layout changes.
    expect([...readFileSync(COMMITTED_FILE)]).toEqual([
      ...buildLiveSetMidiFile(),
    ]);
  });

  test('is a one-track file of 16 bars at 120 BPM', () => {
    expect(parsed.format).toBe(0);
    expect(parsed.tracks).toBe(1);
    expect(parsed.division).toBe(LIVE_SET_TICKS_PER_BEAT);

    const tempo = parsed.events.find(
      (event) => event.kind === 'meta' && event.type === 0x51,
    );
    expect(tempo?.kind).toBe('meta');
    if (tempo?.kind !== 'meta') return;
    const [high, mid, low] = tempo.data;
    const microseconds = (high << 16) | (mid << 8) | low;
    expect(Math.round(60_000_000 / microseconds)).toBe(LIVE_SET_BPM);

    const last = parsed.events.at(-1);
    expect(last?.kind === 'meta' && last.type === 0x2f).toBe(true);
    expect(last?.tick).toBe(LIVE_SET_TICKS_PER_BEAT * 4 * LIVE_SET_BARS);
  });

  test('plays only controls the live-set port binds', () => {
    for (const event of parsed.events) {
      if (event.kind === 'cc') {
        expect(STIMS_LIVE_SET_CC_BINDINGS[event.cc]).toBeDefined();
      }
      if (event.kind === 'note') {
        expect(STIMS_LIVE_SET_NOTE_BINDINGS[event.note]).toBeDefined();
      }
    }
  });

  test('fires a command no more than once a beat', () => {
    const presses = parsed.events
      .filter((event) => event.kind === 'note' && event.on)
      .map((event) => event.tick);
    expect(presses.length).toBeGreaterThan(0);
    for (let i = 1; i < presses.length; i++) {
      expect(presses[i] - presses[i - 1]).toBeGreaterThanOrEqual(
        LIVE_SET_TICKS_PER_BEAT,
      );
    }
  });

  test('starts every curve at the parameter neutral', () => {
    const first = (cc: number) =>
      parsed.events.find((event) => event.kind === 'cc' && event.cc === cc);
    const startValue = (cc: number) => {
      const event = first(cc);
      if (event?.kind !== 'cc') throw new Error(`no CC ${cc}`);
      const binding = STIMS_LIVE_SET_CC_BINDINGS[cc];
      return binding.min + (event.value / 127) * (binding.max - binding.min);
    };
    expect(startValue(20)).toBeCloseTo(1, 1); // zoom
    expect(startValue(21)).toBeCloseTo(1, 1); // warp
    expect(startValue(22)).toBeCloseTo(0, 1); // rot
  });

  test('names notes the way Ableton Live does', () => {
    expect(abletonNoteName(36)).toBe('C1');
    expect(abletonNoteName(43)).toBe('G1');
    expect(abletonNoteName(60)).toBe('C3');
  });
});

describe('live-set port profile', () => {
  test('is picked up from a port named Stims on macOS and Windows', () => {
    expect(matchMidiProfile('IAC Driver Stims', 'Apple Inc.')?.id).toBe(
      'stims-live-set-port',
    );
    expect(matchMidiProfile('Stims', 'Tobias Erichsen')?.id).toBe(
      'stims-live-set-port',
    );
  });

  test('leaves other virtual ports alone', () => {
    expect(matchMidiProfile('IAC Driver Bus 1', 'Apple Inc.')).toBeNull();
    expect(matchMidiProfile('loopMIDI Port', 'Tobias Erichsen')).toBeNull();
  });

  test('every pad runs a command once and none blacks out the picture', () => {
    for (const binding of Object.values(STIMS_LIVE_SET_NOTE_BINDINGS)) {
      expect(binding.mode).toBe('trigger');
      const actionId = padActionIdOf(binding.target);
      expect(actionId).not.toBeNull();
      expect(actionId).not.toBe('toggle-blackout');
    }
  });
});
