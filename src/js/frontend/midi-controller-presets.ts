/**
 * Factory mappings for controllers common enough to be worth knowing by name.
 *
 * These shipped, were unit-tested for existence, and were imported by nothing
 * — so plugging in a nanoKONTROL2 gave you the same eight generic CC defaults
 * as any anonymous device, and its sixteen labelled controls had to be
 * MIDI-learned one at a time. {@link matchMidiProfile} is the join that was
 * missing; `midi-profile-autobind.ts` applies it on connect.
 */
import type {
  MidiBindingMap,
  MidiNoteBindingMap,
} from '../core/services/webmidi-controller.ts';
import { padActionTarget } from './midi-pad-actions.ts';

export interface MidiDeviceProfile {
  id: string;
  name: string;
  manufacturer: string;
  description: string;
  /**
   * Lowercase fragments identifying this device in the strings WebMIDI
   * reports, matched against `name + manufacturer`.
   *
   * Needed because those strings are nothing like the marketing name: a
   * nanoKONTROL2 announces itself as "nanoKONTROL2 SLIDER/KNOB" from "KORG
   * INC.", and a MiniLab 3 as "Minilab3 MIDI". Matching is done on a
   * punctuation-stripped form, so write fragments without spaces or dashes.
   */
  match?: string[];
  ccBindings: MidiBindingMap;
  noteBindings?: MidiNoteBindingMap;
}

/**
 * The live-set layout a DAW plays into Stims through a port named "Stims".
 *
 * CC 20-27 sit in the range MIDI leaves undefined, so a clip's envelopes do
 * not collide with modulation (1), volume (7) or pan (10), which a DAW may
 * send on its own. Ranges are the factory profiles' ranges for the same
 * targets, so a clip written for one controller lands the same here.
 */
export const STIMS_LIVE_SET_CC_BINDINGS: MidiBindingMap = {
  20: { target: 'zoom', min: 0.8, max: 1.3 },
  21: { target: 'warp', min: 0.0, max: 2.5 },
  22: { target: 'rot', min: -0.3, max: 0.3 },
  23: { target: 'decay', min: 0.85, max: 1.0 },
  24: { target: 'q1', min: 0.0, max: 1.0 },
  25: { target: 'q2', min: 0.0, max: 1.0 },
  26: { target: 'q3', min: 0.0, max: 1.0 },
  27: { target: 'q4', min: 0.0, max: 1.0 },
  28: { target: 'crossfade', min: 0.0, max: 1.0 },
};

/**
 * Notes 36-43 are the first eight pads of an Ableton Drum Rack (C1-G1 in
 * Live's naming), so a rack or a clip lines up with no remapping.
 *
 * Every pad runs a command once on the press. None gates or toggles a field,
 * and none blacks out the picture: a clip can fire a note on every beat, and
 * a pad that swung brightness between two ends at that rate would be a
 * strobe the performer never drew.
 */
export const STIMS_LIVE_SET_NOTE_BINDINGS: MidiNoteBindingMap = {
  36: commandPad('next-preset'),
  37: commandPad('previous-preset'),
  38: commandPad('queue-take'),
  39: commandPad('queue-add'),
  40: commandPad('wave-mode-next'),
  41: commandPad('tap-tempo'),
  42: commandPad('sensory-calm'),
  43: commandPad('sensory-reset'),
};

function commandPad(actionId: string) {
  return {
    target: padActionTarget(actionId),
    mode: 'trigger' as const,
    min: 0,
    max: 1,
  };
}

export const MIDI_CONTROLLER_PROFILES: MidiDeviceProfile[] = [
  {
    id: 'korg-nanokontrol2',
    name: 'Korg nanoKONTROL2',
    manufacturer: 'Korg',
    match: ['nanokontrol2'],
    description:
      '8 knobs mapped to zoom, warp, rot, decay, and q1–q4; 8 faders mapped to motion dx/dy and video mixers.',
    ccBindings: {
      // 8 Knobs
      16: { target: 'zoom', min: 0.8, max: 1.3 },
      17: { target: 'warp', min: 0.0, max: 2.5 },
      18: { target: 'rot', min: -0.3, max: 0.3 },
      19: { target: 'decay', min: 0.85, max: 1.0 },
      20: { target: 'q1', min: 0.0, max: 1.0 },
      21: { target: 'q2', min: 0.0, max: 1.0 },
      22: { target: 'q3', min: 0.0, max: 1.0 },
      23: { target: 'q4', min: 0.0, max: 1.0 },
      // 8 Sliders
      0: { target: 'dx', min: -0.05, max: 0.05 },
      1: { target: 'dy', min: -0.05, max: 0.05 },
      2: { target: 'cx', min: 0.3, max: 0.7 },
      3: { target: 'cy', min: 0.3, max: 0.7 },
      4: { target: 'sx', min: 0.8, max: 1.2 },
      5: { target: 'sy', min: 0.8, max: 1.2 },
      6: { target: 'wave_a', min: 0.0, max: 1.0 },
      7: { target: 'crossfade', min: 0.0, max: 1.0 },
    },
  },
  {
    id: 'novation-launch-control-xl',
    name: 'Novation Launch Control XL',
    manufacturer: 'Novation',
    // Focusrite owns Novation, and some drivers report the parent company as
    // the manufacturer, so the device name is what has to carry the match.
    match: ['launchcontrolxl'],
    description:
      '24 knobs (3 rows) and 8 faders for deep real-time parameter tweaking.',
    ccBindings: {
      // Top Knob Row
      13: { target: 'zoom', min: 0.8, max: 1.3 },
      14: { target: 'warp', min: 0.0, max: 2.5 },
      15: { target: 'rot', min: -0.3, max: 0.3 },
      16: { target: 'decay', min: 0.85, max: 1.0 },
      17: { target: 'q1', min: 0.0, max: 1.0 },
      18: { target: 'q2', min: 0.0, max: 1.0 },
      19: { target: 'q3', min: 0.0, max: 1.0 },
      20: { target: 'q4', min: 0.0, max: 1.0 },
      // 8 Main Faders
      77: { target: 'dx', min: -0.05, max: 0.05 },
      78: { target: 'dy', min: -0.05, max: 0.05 },
      79: { target: 'cx', min: 0.3, max: 0.7 },
      80: { target: 'cy', min: 0.3, max: 0.7 },
      81: { target: 'sx', min: 0.8, max: 1.2 },
      82: { target: 'sy', min: 0.8, max: 1.2 },
      83: { target: 'wave_a', min: 0.0, max: 1.0 },
      84: { target: 'crossfade', min: 0.0, max: 1.0 },
    },
  },
  {
    id: 'arturia-minilab-3',
    name: 'Arturia MiniLab 3',
    match: ['minilab3'],
    manufacturer: 'Arturia',
    description:
      '8 rotary encoders and 4 faders mapped to primary visual parameters.',
    ccBindings: {
      // 8 Encoders
      86: { target: 'zoom', min: 0.8, max: 1.3 },
      87: { target: 'warp', min: 0.0, max: 2.5 },
      89: { target: 'rot', min: -0.3, max: 0.3 },
      90: { target: 'decay', min: 0.85, max: 1.0 },
      110: { target: 'q1', min: 0.0, max: 1.0 },
      111: { target: 'q2', min: 0.0, max: 1.0 },
      116: { target: 'q3', min: 0.0, max: 1.0 },
      117: { target: 'q4', min: 0.0, max: 1.0 },
      // 4 Faders
      73: { target: 'dx', min: -0.05, max: 0.05 },
      75: { target: 'dy', min: -0.05, max: 0.05 },
      79: { target: 'wave_a', min: 0.0, max: 1.0 },
      72: { target: 'crossfade', min: 0.0, max: 1.0 },
    },
  },
  {
    id: 'stims-live-set-port',
    name: 'Stims live-set port',
    manufacturer: 'Virtual',
    // Not a device: a virtual MIDI port the performer names "Stims" (an IAC
    // bus on macOS, a loopMIDI port on Windows) so a DAW can play into it.
    // The name is the opt-in. Matching every IAC bus or loopMIDI port would
    // hand this layout to ports carrying something else entirely.
    match: ['stims'],
    description:
      'CC 20–27 drive zoom, warp, rotation, decay, and q1–q4, CC 28 the crossfader, and notes 36–43 (C1–G1) run preset and tempo commands.',
    ccBindings: STIMS_LIVE_SET_CC_BINDINGS,
    noteBindings: STIMS_LIVE_SET_NOTE_BINDINGS,
  },
  {
    id: 'generic-dj-mixer',
    name: 'Generic 8-knob DJ controller',
    manufacturer: 'Generic',
    description:
      'Standard CC 1–8 knob mapping compatible with most DJ and MIDI gear.',
    ccBindings: {
      1: { target: 'zoom', min: 0.8, max: 1.3 },
      2: { target: 'warp', min: 0.0, max: 2.5 },
      3: { target: 'rot', min: -0.3, max: 0.3 },
      4: { target: 'decay', min: 0.85, max: 1.0 },
      5: { target: 'dx', min: -0.05, max: 0.05 },
      6: { target: 'dy', min: -0.05, max: 0.05 },
      7: { target: 'q1', min: 0.0, max: 1.0 },
      8: { target: 'crossfade', min: 0.0, max: 1.0 },
    },
  },
];

export function getMidiProfileById(id: string): MidiDeviceProfile | null {
  return MIDI_CONTROLLER_PROFILES.find((p) => p.id === id) ?? null;
}

/**
 * Reduce a WebMIDI name/manufacturer to the form {@link MidiDeviceProfile.match}
 * fragments are written in: lowercase, letters and digits only.
 *
 * Drivers disagree about spacing and punctuation for the same hardware
 * ("Launch Control XL", "Launch_Control_XL", "LaunchControlXL"), and matching
 * the raw strings makes the profile depend on which OS the performer is on.
 */
function normalizeDeviceIdentity(...parts: Array<string | undefined>): string {
  return parts
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * The factory profile for a connected device, or null when it is not one we
 * ship a mapping for.
 *
 * `generic-dj-mixer` is deliberately unmatchable: it describes a CC layout
 * ("whatever sends CC 1-8"), not a device, and returning it for every unknown
 * controller would overwrite the service's own defaults with a guess.
 */
export function matchMidiProfile(
  name: string | undefined,
  manufacturer?: string,
): MidiDeviceProfile | null {
  const identity = normalizeDeviceIdentity(name, manufacturer);
  if (!identity) return null;
  return (
    MIDI_CONTROLLER_PROFILES.find((profile) =>
      profile.match?.some((fragment) => identity.includes(fragment)),
    ) ?? null
  );
}
