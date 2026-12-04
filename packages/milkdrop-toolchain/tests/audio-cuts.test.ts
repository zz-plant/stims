import { describe, expect, test } from 'bun:test';
import {
  AUDIO_CUT_PREFIX,
  audioCutRestingLevel,
  audioLinkTargets,
  cutAudioLinks,
} from '../src/audio-cuts.ts';
import { compileMilkdropPresetSource } from '../src/compiler.ts';
import {
  analyzePresetDataflow,
  controlAudio,
  drawnPartAudio,
} from '../src/preset-dataflow.ts';

let serial = 0;
function compile(lines: string[]) {
  const source = `[preset00]\n${lines.join('\n')}\n`;
  return compileMilkdropPresetSource(source, { id: `cuts-${serial++}` });
}

const audioOf = (
  ir: Parameters<typeof analyzePresetDataflow>[0],
  name: string,
) => controlAudio(analyzePresetDataflow(ir), name) ?? [];

describe('audio link targets', () => {
  test('lists each control with the signals reaching it, and why some cannot be cut', () => {
    const { ir } = compile([
      'per_frame_1=zoom = 1 + 0.1*bass + 0.05*treb;',
      'per_frame_2=rot = 0.02*mid;',
      'per_pixel_1=warp = warp + 0.1*vol*rad;',
      'wavecode_0_enabled=1',
      'wave_0_per_frame1=r = bass;',
    ]);
    const targets = audioLinkTargets(ir);
    const zoom = targets.find((target) => target.target === 'zoom');
    expect(zoom).toEqual({
      target: 'zoom',
      kind: 'control',
      signals: ['bass', 'treb'],
      blocked: null,
    });
    expect(targets.find((target) => target.target === 'warp')?.blocked).toBe(
      'per-pixel',
    );
    expect(targets.find((target) => target.target === 'wave_0')).toMatchObject({
      kind: 'wave',
      blocked: 'wave',
    });
  });
});

describe('cutting one link', () => {
  test('removes only that signal from that control, and leaves the rest alone', () => {
    const { ir } = compile([
      'per_frame_1=pulse = bass*0.5 + mid*0.5;',
      'per_frame_2=zoom = 1 + 0.1*pulse + 0.05*treb;',
      'per_frame_3=rot = 0.02*pulse;',
      'per_frame_4=wave_r = bass;',
    ]);
    const before = analyzePresetDataflow(ir);
    const outcome = cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]);
    expect(outcome.refused).toEqual([]);
    expect(outcome.applied).toEqual([{ control: 'zoom', signal: 'bass' }]);
    expect(outcome.ir).not.toBe(ir);

    expect(audioOf(outcome.ir, 'zoom')).toEqual(['mid', 'treb']);
    // `rot` reads the same `pulse`, and keeps its bass.
    expect(audioOf(outcome.ir, 'rot')).toEqual(
      controlAudio(before, 'rot') ?? [],
    );
    expect(audioOf(outcome.ir, 'rot')).toContain('bass');
    expect(audioOf(outcome.ir, 'wave_r')).toEqual(['bass']);
    // The source the editor shows stays the author's.
    expect(ir.programs.perFrame.statements).toHaveLength(4);
  });

  test('cuts several signals on one control, and several controls at once', () => {
    const { ir } = compile([
      'per_frame_1=zoom = 1 + 0.1*bass + 0.05*treb + 0.01*mid;',
      'per_frame_2=rot = 0.02*bass + 0.01*treb;',
    ]);
    const outcome = cutAudioLinks(ir, [
      { control: 'zoom', signal: 'bass' },
      { control: 'zoom', signal: 'treb' },
      { control: 'rot', signal: 'treb' },
    ]);
    expect(outcome.refused).toEqual([]);
    expect(audioOf(outcome.ir, 'zoom')).toEqual(['mid']);
    expect(audioOf(outcome.ir, 'rot')).toEqual(['bass']);
  });

  test('carries a persistent variable in its own shadow, seeded at init', () => {
    const { ir } = compile([
      'per_frame_1=smooth = smooth*0.9 + bass*0.1;',
      'per_frame_2=zoom = 1 + smooth;',
      'per_frame_3=rot = smooth*0.1;',
    ]);
    const outcome = cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]);
    expect(outcome.refused).toEqual([]);
    expect(outcome.seeds).toEqual([
      { shadow: `${AUDIO_CUT_PREFIX}0_smooth`, source: 'smooth' },
    ]);
    const init = outcome.ir.programs.init.statements;
    expect(init.at(-1)?.target).toBe(`${AUDIO_CUT_PREFIX}0_smooth`);
    expect(audioOf(outcome.ir, 'zoom')).toEqual([]);
    expect(audioOf(outcome.ir, 'rot')).toEqual(['bass']);
  });

  test('refuses a link that does not exist, by name', () => {
    const { ir } = compile(['per_frame_1=zoom = 1 + 0.1*bass;']);
    const outcome = cutAudioLinks(ir, [{ control: 'zoom', signal: 'treb' }]);
    expect(outcome.ir).toBe(ir);
    expect(outcome.refused).toEqual([
      { cut: { control: 'zoom', signal: 'treb' }, reason: 'not-a-link' },
    ]);
  });

  test('refuses a control the per-pixel code varies across the mesh', () => {
    const { ir } = compile([
      'per_frame_1=zoom = 1 + 0.1*bass;',
      'per_pixel_1=zoom = zoom + 0.01*rad;',
    ]);
    expect(
      cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]).refused,
    ).toEqual([
      { cut: { control: 'zoom', signal: 'bass' }, reason: 'per-pixel' },
    ]);
  });

  test('refuses when computing the control writes megabuf memory', () => {
    const { ir } = compile([
      'per_frame_1=gmegabuf(3) = bass;',
      'per_frame_2=zoom = 1 + 0.1*gmegabuf(3);',
    ]);
    expect(
      cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]).refused[0]
        ?.reason,
    ).toBe('memory');
  });

  test('refuses when a wave also writes a q register the control is computed through', () => {
    const { ir } = compile([
      'per_frame_1=q1 = bass;',
      'per_frame_2=zoom = 1 + 0.1*q1;',
      'wavecode_0_enabled=1',
      'wave_0_per_frame1=q1 = q1*2; r = q1;',
    ]);
    expect(
      cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]).refused[0]
        ?.reason,
    ).toBe('shared-register');
  });

  test('refuses when the signal still reaches the control another way', () => {
    // A rand() that runs only on loud bass makes the whole random stream
    // follow bass; holding bass in the shadow cannot undo that.
    const { ir } = compile([
      'per_frame_1=spark = if(above(bass, 1.2), rand(5), 0);',
      'per_frame_2=zoom = 1 + 0.01*rand(3) + 0.1*bass;',
    ]);
    expect(audioOf(ir, 'zoom')).toContain('bass');
    const outcome = cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]);
    expect(outcome.ir).toBe(ir);
    expect(outcome.refused[0]?.reason).toBe('leaks');
  });

  test('refuses when another drawn part reads the cut control', () => {
    const { ir } = compile([
      'per_frame_1=zoom = 1 + 0.1*bass;',
      'per_pixel_1=rot = rot + 0.1*zoom*rad;',
    ]);
    const before = drawnPartAudio(ir, analyzePresetDataflow(ir));
    expect(before.get('per_pixel')).toContain('bass');
    expect(
      cutAudioLinks(ir, [{ control: 'zoom', signal: 'bass' }]).refused[0]
        ?.reason,
    ).toBe('side-effects');
  });

  test('is the same object for the same IR and cuts', () => {
    const { ir } = compile(['per_frame_1=zoom = 1 + 0.1*bass;']);
    const cut = [{ control: 'zoom', signal: 'bass' }];
    expect(cutAudioLinks(ir, cut)).toBe(cutAudioLinks(ir, [...cut]));
  });

  test('holds each signal at its resting level', () => {
    expect(audioCutRestingLevel('bass')).toBe(1);
    expect(audioCutRestingLevel('treb_att')).toBe(1);
    expect(audioCutRestingLevel('percussive_ratio')).toBe(0.5);
    expect(audioCutRestingLevel('beat')).toBe(0);
    expect(audioCutRestingLevel('rms')).toBe(0);
  });
});
