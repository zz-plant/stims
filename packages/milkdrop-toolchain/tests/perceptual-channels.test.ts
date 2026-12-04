/**
 * The channel taxonomy against the IR it claims to describe, and the profile
 * that turns per-preset dependencies into tokens two presets can share.
 */
import { describe, expect, test } from 'bun:test';
import {
  compileMilkdropPresetSource,
  DEFAULT_MILKDROP_STATE,
} from '../src/compiler.ts';
import {
  CHANNEL_TAXONOMY_VERSION,
  CONTESTED_CONTROLS,
  channelForControl,
  channelProfile,
  channelProfileKey,
  contestedRationale,
  controlsInChannel,
  couplingTokens,
  diffChannelProfiles,
  diffCouplings,
  PERCEPTUAL_CHANNELS,
} from '../src/perceptual-channels.ts';
import { analyzePresetDataflow } from '../src/preset-dataflow.ts';

let serial = 0;
function profileOf(lines: string[]) {
  const source = `[preset00]\n${lines.join('\n')}\n`;
  const { ir } = compileMilkdropPresetSource(source, {
    id: `channels-${serial++}`,
  });
  return channelProfile(ir, analyzePresetDataflow(ir));
}

describe('the taxonomy', () => {
  test('claims only controls the compiler knows', () => {
    const unknown = PERCEPTUAL_CHANNELS.flatMap((channel) =>
      controlsInChannel(channel).filter(
        (control) => !Object.hasOwn(DEFAULT_MILKDROP_STATE, control),
      ),
    );
    expect(unknown).toEqual([]);
  });

  test('claims each control at most once', () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    for (const channel of PERCEPTUAL_CHANNELS) {
      for (const control of controlsInChannel(channel)) {
        const previous = seen.get(control);
        if (previous) duplicates.push(`${control}: ${previous}, ${channel}`);
        seen.set(control, channel);
      }
    }
    expect(duplicates).toEqual([]);
  });

  test('contested rationales describe claimed controls', () => {
    expect(CONTESTED_CONTROLS).not.toEqual([]);
    for (const control of CONTESTED_CONTROLS) {
      expect(channelForControl(control)).not.toBeNull();
      expect(contestedRationale(control)).not.toBeNull();
    }
  });

  test('separates motion from colour and luminance', () => {
    expect(channelForControl('zoom')).toBe('motion');
    expect(channelForControl('rot')).toBe('motion');
    expect(channelForControl('wave_r')).toBe('color');
    expect(channelForControl('ob_b')).toBe('color');
    expect(channelForControl('gammaadj')).toBe('luminance');
    expect(channelForControl('wave_mode')).toBe('form');
  });

  test('leaves structural fields unclassified', () => {
    expect(channelForControl('fRating')).toBeNull();
    expect(channelForControl('blend_duration')).toBeNull();
    expect(channelForControl('feedback_texture')).toBeNull();
    expect(channelForControl('mesh_density')).toBeNull();
  });
});

describe('channelProfile', () => {
  test('reads a per-frame dependency as the channel it moves', () => {
    const profile = profileOf(['per_frame_1=zoom = 1 + bass*0.1;']);
    expect(profile.channels.motion).toEqual(['bass']);
    expect(profile.channels.color).toEqual([]);
    expect(profile.couplings).toEqual([
      { control: 'zoom', channel: 'motion', signals: ['bass'] },
    ]);
  });

  test('keeps colour and motion apart in one preset', () => {
    const profile = profileOf([
      'per_frame_1=zoom = 1 + bass*0.1;',
      'per_frame_2=wave_r = 0.5 + treb*0.5;',
    ]);
    expect(profile.channels.motion).toEqual(['bass']);
    expect(profile.channels.color).toEqual(['treb']);
    expect(couplingTokens(profile)).toEqual(['color:treb', 'motion:bass']);
  });

  test('takes per-pixel motion over per-frame motion', () => {
    const profile = profileOf([
      'per_frame_1=zoom = 1 + bass*0.1;',
      'per_pixel_1=zoom = 1 + mid*0.1;',
    ]);
    expect(profile.channels.motion).toEqual(['mid']);
  });

  test('does not call a constant control audio-driven', () => {
    const profile = profileOf(['per_frame_1=zoom = 1.02;']);
    expect(profile.couplings).toEqual([]);
    expect(couplingTokens(profile)).toEqual([]);
    expect(channelProfileKey(profile)).toBe(`v${CHANNEL_TAXONOMY_VERSION}`);
  });

  test('reports what the taxonomy does not classify', () => {
    const profile = profileOf(['per_frame_1=feedback_texture = bass;']);
    expect(profile.unclassified).toEqual([
      { control: 'feedback_texture', signals: ['bass'] },
    ]);
    expect(couplingTokens(profile)).toEqual([]);
  });

  test('treats a preset accumulator as scratch, not as a control', () => {
    // basstime is a MilkDrop convention: presets accumulate into it, but it is
    // not drawn, so it must not appear as an unclassified channel control.
    const profile = profileOf(['per_frame_1=basstime = basstime + bass*0.03;']);
    expect(profile.unclassified).toEqual([]);
    expect(profile.couplings).toEqual([]);
  });

  test('reports coupling the equations never mention', () => {
    const profile = profileOf(['bmodwavealphabyvolume=1']);
    expect(profile.implicit).toHaveLength(1);
    expect(profile.implicit[0]?.channel).toBe('luminance');
    expect(profile.implicit[0]?.signals).toEqual(['vol']);
    expect(couplingTokens(profile)).toContain('luminance:vol');
  });

  test('does not report the volume coupling when the field is off', () => {
    const profile = profileOf(['bmodwavealphabyvolume=0']);
    expect(profile.implicit).toEqual([]);
  });
});

describe('coupling tokens', () => {
  test('two presets that couple the same channels share tokens', () => {
    const onZoom = profileOf(['per_frame_1=zoom = 1 + bass*0.1;']);
    const onRotation = profileOf(['per_frame_1=rot = 0.01 + bass*0.05;']);
    expect(couplingTokens(onZoom)).toEqual(couplingTokens(onRotation));
    expect(channelProfileKey(onZoom)).toBe(channelProfileKey(onRotation));
  });

  test('a different signal is a different behaviour', () => {
    const bass = profileOf(['per_frame_1=zoom = 1 + bass*0.1;']);
    const treble = profileOf(['per_frame_1=zoom = 1 + treb*0.1;']);
    expect(channelProfileKey(bass)).not.toBe(channelProfileKey(treble));
  });

  test('the key names the taxonomy version that produced it', () => {
    const profile = profileOf(['per_frame_1=zoom = 1 + bass*0.1;']);
    expect(channelProfileKey(profile)).toBe(
      `v${CHANNEL_TAXONOMY_VERSION} motion:bass`,
    );
  });
});

describe('diffChannelProfiles', () => {
  test('separates what carries over from what changes', () => {
    const first = profileOf([
      'per_frame_1=zoom = 1 + bass*0.1;',
      'per_frame_2=wave_r = 0.5 + treb*0.5;',
    ]);
    const second = profileOf([
      'per_frame_1=zoom = 1 + bass*0.1;',
      'per_frame_2=rot = mid*0.01;',
    ]);
    expect(diffChannelProfiles(first, second)).toEqual({
      shared: ['motion:bass'],
      removed: ['color:treb'],
      added: ['motion:mid'],
      comparable: true,
    });
  });

  test('a preset compared with itself changes nothing', () => {
    const profile = profileOf(['per_frame_1=zoom = 1 + bass*0.1;']);
    expect(diffChannelProfiles(profile, profile)).toEqual({
      added: [],
      removed: [],
      shared: ['motion:bass'],
      comparable: true,
    });
  });

  test('says so when two taxonomy versions produced the tokens', () => {
    const profile = profileOf(['per_frame_1=zoom = 1 + bass*0.1;']);
    const older = { ...profile, taxonomyVersion: profile.taxonomyVersion - 1 };
    expect(diffChannelProfiles(older, profile).comparable).toBe(false);
  });

  test('diffs a chosen set against a preset', () => {
    const preset = profileOf([
      'per_frame_1=zoom = 1 + bass*0.1;',
      'per_frame_2=wave_r = 0.5 + treb*0.5;',
    ]);
    const chosen = ['motion:bass', 'motion:mid'];
    expect(diffCouplings(chosen, couplingTokens(preset))).toEqual({
      shared: ['motion:bass'],
      added: ['color:treb'],
      removed: ['motion:mid'],
    });
  });
});
