import { describe, expect, test } from 'bun:test';
import { midiCcToUnit } from '../../src/js/frontend/hooks/use-compass-midi.ts';
import {
  getMidiProfileById,
  MIDI_CONTROLLER_PROFILES,
} from '../../src/js/frontend/midi-controller-presets.ts';

describe('compass MIDI mapping', () => {
  test('0 -> -1, 127 -> 1, 64 -> near 0', () => {
    expect(midiCcToUnit(0)).toBe(-1);
    expect(midiCcToUnit(127)).toBe(1);
    expect(midiCcToUnit(64)).toBeCloseTo(0.0079, 3);
  });

  test('clamps out-of-range', () => {
    expect(midiCcToUnit(-5)).toBe(-1);
    expect(midiCcToUnit(200)).toBe(1);
  });
});

describe('midi controller presets', () => {
  test('defines standard controller profiles', () => {
    expect(MIDI_CONTROLLER_PROFILES.length).toBeGreaterThanOrEqual(4);
    const nano = getMidiProfileById('korg-nanokontrol2');
    expect(nano).not.toBeNull();
    expect(nano?.ccBindings[16].target).toBe('zoom');
    expect(nano?.ccBindings[17].target).toBe('warp');
  });

  test('resolves profile by ID correctly', () => {
    const launch = getMidiProfileById('novation-launch-control-xl');
    expect(launch).not.toBeNull();
    expect(launch?.manufacturer).toBe('Novation');

    const unknown = getMidiProfileById('non-existent');
    expect(unknown).toBeNull();
  });
});
