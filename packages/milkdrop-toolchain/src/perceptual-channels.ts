/**
 * Perceptual channels: what a preset's controls move, named so a dependency
 * can survive leaving the preset that has it.
 *
 * `preset-dataflow` answers "what can reach this control" and stops there. The
 * answer is `wave_r` follows `bass`, which is a fact about one preset's
 * source text. A behaviour worth collecting is coarser than that: "colour
 * follows bass" is the same behaviour whether a preset puts it on `wave_r`,
 * `ob_b`, or a custom wave's own colour fields. Channel granularity is the
 * smallest unit that is both checkable against the IR and portable between
 * presets.
 *
 * The map below is a claim, not a derivation. Nothing in the IR says `decay`
 * is luminance; someone decided that, and `CONTESTED` records where the
 * decision is least obvious. `CHANNEL_TAXONOMY_VERSION` exists so a stored
 * profile names the claim that produced it. A control the taxonomy has not
 * classified is reported as unclassified rather than forced into the nearest
 * channel, so the taxonomy's incompleteness stays measurable.
 *
 * Two blind spots, both real:
 * - Shader text is not analysed, so colour or motion a preset drives from
 *   audio inside `warp_1`/`comp_1` does not appear here.
 * - MilkDrop's per-pixel program can only write the motion controls
 *   (`PER_PIXEL_OUTPUTS`), so per-pixel audio never reaches colour.
 */
import { DEFAULT_MILKDROP_STATE } from './compiler.ts';
import type { MilkdropPresetIR } from './compiler-types.ts';
import { controlAudio, type PresetDataflow } from './preset-dataflow.ts';

/** Bump when a control changes channel or a channel is added. */
export const CHANNEL_TAXONOMY_VERSION = 1 as const;

export type PerceptualChannel = 'motion' | 'color' | 'luminance' | 'form';

export const PERCEPTUAL_CHANNELS: readonly PerceptualChannel[] = [
  'motion',
  'color',
  'luminance',
  'form',
];

/**
 * Which controls each channel claims. Motion is where the image goes and how
 * it repeats; colour is hue and saturation; luminance is brightness,
 * contrast, persistence and blur; form is the geometry and texture of the
 * drawn element rather than its placement.
 */
const CLAIMS: Readonly<Record<PerceptualChannel, readonly string[]>> = {
  motion: [
    'zoom',
    'zoomexp',
    'rot',
    'warp',
    'warp_scale',
    'warpanimspeed',
    'cx',
    'cy',
    'dx',
    'dy',
    'sx',
    'sy',
    'shader',
    'video_echo_zoom',
    'video_echo_orientation',
    'motion_vectors_x',
    'motion_vectors_y',
    'mv_dx',
    'mv_dy',
    'mv_l',
    'wave_x',
    'wave_y',
    'wave_scale',
  ],
  color: [
    'wave_r',
    'wave_g',
    'wave_b',
    'mesh_r',
    'mesh_g',
    'mesh_b',
    'bg_r',
    'bg_g',
    'bg_b',
    'ob_r',
    'ob_g',
    'ob_b',
    'ib_r',
    'ib_g',
    'ib_b',
    'mv_r',
    'mv_g',
    'mv_b',
    'red_blue_stereo',
  ],
  luminance: [
    'gammaadj',
    'decay',
    'brighten',
    'darken',
    'darken_center',
    'solarize',
    'invert',
    'blur1_min',
    'blur1_max',
    'blur2_min',
    'blur2_max',
    'blur3_min',
    'blur3_max',
    'blur1_edge_darken',
    'video_echo_alpha',
    'wave_a',
    'wave_brighten',
    'mesh_alpha',
    'ob_a',
    'ib_a',
    'mv_a',
  ],
  form: [
    'wave_mode',
    'wave_thick',
    'wave_usedots',
    'wave_additive',
    'wave_smoothing',
    'wave_mystery',
    'ob_size',
    'ib_size',
    'ob_border',
    'ib_border',
    'texture_wrap',
  ],
};

/**
 * Where the claim is least obvious, with the reading taken and the one
 * rejected. These are the entries a reviewer should argue with first.
 */
const CONTESTED: Readonly<Record<string, string>> = {
  decay:
    'trail persistence reads as luminance: it decides how much of the last frame survives',
  video_echo_alpha:
    'echo opacity reads as luminance, not colour: it changes how present the echo is, not its hue',
  shader:
    'the warp shader amount reads as motion: it scales displacement, not colour',
  wave_scale:
    'wave size reads as motion, not form: it is the same shape at a different extent',
  mesh_alpha:
    'mesh alpha reads as luminance: the mesh exists but stops being visible',
  red_blue_stereo:
    'anaglyph separation reads as colour: it changes what reaches each eye, not where anything is',
};

/** The controls whose channel is a contested reading, not an obvious one. */
export const CONTESTED_CONTROLS: readonly string[] = Object.keys(CONTESTED);

export const CONTROL_CHANNELS: ReadonlyMap<string, PerceptualChannel> = (() => {
  const map = new Map<string, PerceptualChannel>();
  for (const channel of PERCEPTUAL_CHANNELS) {
    for (const control of CLAIMS[channel]) map.set(control, channel);
  }
  return map;
})();

/** The channel a control moves, or null when the taxonomy does not classify it. */
export function channelForControl(name: string): PerceptualChannel | null {
  return CONTROL_CHANNELS.get(name.toLowerCase()) ?? null;
}

/** The controls the taxonomy claims for a channel. */
export function controlsInChannel(
  channel: PerceptualChannel,
): readonly string[] {
  return CLAIMS[channel];
}

/** One control the taxonomy classifies whose drawn value follows audio. */
export type ControlCoupling = {
  control: string;
  channel: PerceptualChannel;
  /** Audio signals reaching the drawn value, sorted. */
  signals: string[];
};

/** Audio coupling that no equation mentions. */
export type ImplicitCoupling = {
  channel: PerceptualChannel;
  signals: string[];
  /** The field that creates it, and how. */
  because: string;
};

export type ChannelProfile = {
  taxonomyVersion: number;
  /** Per channel, the union of audio signals reaching any of its controls. */
  channels: Record<PerceptualChannel, string[]>;
  /** Every classified control whose drawn value follows audio. */
  couplings: ControlCoupling[];
  /** Controls audio reaches that the taxonomy does not classify. */
  unclassified: Array<{ control: string; signals: string[] }>;
  /** Audio coupling the equations never mention. */
  implicit: ImplicitCoupling[];
};

/**
 * Coupling the renderer applies that no equation mentions. `motion_vectors`
 * and `beat_sensitivity` change how a signal is detected or drawn, not what
 * drives it, so they are not couplings.
 */
function implicitCouplings(ir: MilkdropPresetIR): ImplicitCoupling[] {
  const out: ImplicitCoupling[] = [];
  if ((ir.numericFields.bmodwavealphabyvolume ?? 0) >= 0.5) {
    out.push({
      channel: 'luminance',
      signals: ['vol'],
      because:
        'bmodwavealphabyvolume scales wave alpha by vol between ' +
        'modwavealphastart and modwavealphaend, in the renderer',
    });
  }
  return out;
}

/**
 * Built-in names that are inputs or preset scratch space, not drawn controls.
 * `basstime` is a MilkDrop convention: presets accumulate into it and the VM
 * preserves it across frames, but nothing renders it.
 */
const NOT_A_CONTROL: ReadonlySet<string> = new Set(['basstime']);

/** Every control the per-frame or per-pixel program writes. */
function writtenControls(dataflow: PresetDataflow): string[] {
  const written = new Set<string>(dataflow.variables.keys());
  for (const control of dataflow.drawnAudio.perPixelOutputs.keys()) {
    written.add(control);
  }
  return [...written].filter((name) => !NOT_A_CONTROL.has(name)).sort();
}

/**
 * What a preset's channels follow. `dataflow` must come from the same IR:
 * callers that recompile on a fader move can reuse it while
 * `dataflowSignature(ir)` is unchanged.
 */
export function channelProfile(
  ir: MilkdropPresetIR,
  dataflow: PresetDataflow,
): ChannelProfile {
  const couplings: ControlCoupling[] = [];
  const unclassified: Array<{ control: string; signals: string[] }> = [];
  const byChannel = new Map<PerceptualChannel, Set<string>>();
  for (const channel of PERCEPTUAL_CHANNELS) {
    byChannel.set(channel, new Set());
  }
  for (const control of writtenControls(dataflow)) {
    if (!Object.hasOwn(DEFAULT_MILKDROP_STATE, control)) continue;
    const audio = controlAudio(dataflow, control);
    if (!audio || audio.length === 0) continue;
    const channel = channelForControl(control);
    if (!channel) {
      unclassified.push({ control, signals: audio });
      continue;
    }
    couplings.push({ control, channel, signals: audio });
    const signals = byChannel.get(channel) as Set<string>;
    for (const signal of audio) signals.add(signal);
  }
  const channels = {} as Record<PerceptualChannel, string[]>;
  for (const channel of PERCEPTUAL_CHANNELS) {
    channels[channel] = [...(byChannel.get(channel) as Set<string>)].sort();
  }
  return {
    taxonomyVersion: CHANNEL_TAXONOMY_VERSION,
    channels,
    couplings,
    unclassified,
    implicit: implicitCouplings(ir),
  };
}

/**
 * The behaviours a preset has, at the coarsest granularity the taxonomy can
 * name: `motion:bass`, `color:treb`. Two presets sharing a token share a
 * property that survives their different sources — the unit the "collect
 * behaviours" idea needs, and one per-control dependencies cannot give.
 */
export function couplingTokens(profile: ChannelProfile): string[] {
  const tokens = new Set<string>();
  for (const channel of PERCEPTUAL_CHANNELS) {
    for (const signal of profile.channels[channel]) {
      tokens.add(`${channel}:${signal}`);
    }
  }
  for (const entry of profile.implicit) {
    for (const signal of entry.signals) {
      tokens.add(`${entry.channel}:${signal}`);
    }
  }
  return [...tokens].sort();
}

/**
 * A stable string for storing or comparing a profile: `v1 color:treb
 * motion:bass`. The version prefix means two keys only compare equal when the
 * same claim produced them.
 */
export function channelProfileKey(profile: ChannelProfile): string {
  const tokens = couplingTokens(profile);
  return tokens.length === 0
    ? `v${profile.taxonomyVersion}`
    : `v${profile.taxonomyVersion} ${tokens.join(' ')}`;
}

/** Why a channel was claimed the way it was, when the claim is contested. */
export function contestedRationale(control: string): string | null {
  return CONTESTED[control.toLowerCase()] ?? null;
}

/** The behaviours one set has that another does not. */
export type CouplingDiff = {
  /** In `to`, not in `from`. */
  added: string[];
  /** In `from`, not in `to`. */
  removed: string[];
  /** In both. */
  shared: string[];
};

/** Compare two token sets. Sorted, so equal inputs always give equal output. */
export function diffCouplings(
  from: Iterable<string>,
  to: Iterable<string>,
): CouplingDiff {
  const before = new Set(from);
  const after = new Set(to);
  const added: string[] = [];
  const removed: string[] = [];
  const shared: string[] = [];
  for (const token of after) {
    if (before.has(token)) shared.push(token);
    else added.push(token);
  }
  for (const token of before) {
    if (!after.has(token)) removed.push(token);
  }
  return {
    added: added.sort(),
    removed: removed.sort(),
    shared: shared.sort(),
  };
}

/**
 * Compare two presets' behaviours. `comparable` is false when different
 * taxonomy versions produced them: the tokens still differ, but the channels
 * they name are not the same claim.
 */
export function diffChannelProfiles(
  from: ChannelProfile,
  to: ChannelProfile,
): CouplingDiff & { comparable: boolean } {
  return {
    ...diffCouplings(couplingTokens(from), couplingTokens(to)),
    comparable: from.taxonomyVersion === to.taxonomyVersion,
  };
}
