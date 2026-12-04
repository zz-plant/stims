import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import type { MilkdropRuntimeSignals } from '../../src/js/milkdrop/types.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';

/**
 * Switching one audio link off in a running preset: the cut control plays as
 * if its cut signal sat at rest, and everything else plays exactly as before.
 */
const SOURCE = [
  'title=Cuts',
  'per_frame_init_1=glow = 0;',
  'per_frame_1=glow = glow*0.5 + bass*0.5;',
  'per_frame_2=zoom = 1 + 0.1*glow + 0.05*treb;',
  'per_frame_3=rot = 0.02*glow;',
  'per_frame_4=q1 = bass*2;',
  '',
].join('\n');

const signals = (frame: number, bass: number, treb = 1.5) =>
  ({
    time: frame / 60,
    deltaMs: 16.7,
    frame,
    fps: 60,
    aspect: 1,
    bass,
    mid: 1,
    mids: 1,
    treb,
    treble: treb,
    bassAtt: 1,
    midAtt: 1,
    midsAtt: 1,
    trebleAtt: 1,
    bass_att: 1,
    mid_att: 1,
    mids_att: 1,
    treb_att: 1,
    treble_att: 1,
    rms: 0.5,
    vol: 0.5,
    music: 0.5,
    beat: 0,
    beatPulse: 0,
    beat_pulse: 0,
    transient: 0,
    spectralFlux: 0,
    bandFlux: 0,
    frequencyData: new Uint8Array(64),
    waveformData: new Float32Array(512),
  }) as unknown as MilkdropRuntimeSignals;

const BASS = [1.8, 0.4, 2.2, 1.1, 0.7];

function run(
  configure: (vm: ReturnType<typeof createMilkdropVM>) => void,
  bassFor: (frame: number) => number = (frame) =>
    BASS[frame % BASS.length] ?? 1,
) {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(SOURCE, { id: 'cuts' }),
  );
  configure(vm);
  const frames: Array<{ zoom: number; rot: number; q1: number }> = [];
  for (let frame = 1; frame <= 8; frame += 1) {
    const { variables } = vm.step(signals(frame, bassFor(frame)));
    frames.push({
      zoom: variables.zoom as number,
      rot: variables.rot as number,
      q1: variables.q1 as number,
    });
  }
  return { vm, frames };
}

describe('audio cuts in the VM', () => {
  test('the cut control plays as if bass sat at rest; the rest plays as before', () => {
    const uncut = run(() => {});
    const restingBass = run(
      () => {},
      () => 1,
    );
    const cut = run((vm) => {
      expect(vm.setAudioCuts([{ control: 'zoom', signal: 'bass' }])).toEqual({
        applied: [{ control: 'zoom', signal: 'bass' }],
        refused: [],
      });
    });
    cut.frames.forEach((frame, index) => {
      expect(frame.zoom).toBeCloseTo(restingBass.frames[index]?.zoom ?? 0, 12);
      expect(frame.rot).toBe(uncut.frames[index]?.rot ?? Number.NaN);
      expect(frame.q1).toBe(uncut.frames[index]?.q1 ?? Number.NaN);
    });
    // And the cut did change something: zoom no longer follows bass.
    expect(cut.frames.map((frame) => frame.zoom)).not.toEqual(
      uncut.frames.map((frame) => frame.zoom),
    );
  });

  test('switching the link back on restores the uncut preset', () => {
    const uncut = run(() => {});
    const toggled = run((vm) => {
      vm.setAudioCuts([{ control: 'zoom', signal: 'bass' }]);
      vm.setAudioCuts([]);
    });
    expect(toggled.frames).toEqual(uncut.frames);
  });

  test('a cut swapped in mid-flight starts its copies from the live values', () => {
    const vm = createMilkdropVM(
      compileMilkdropPresetSource(SOURCE, { id: 'cuts' }),
    );
    for (let frame = 1; frame <= 4; frame += 1) vm.step(signals(frame, 2));
    const glow = vm.getInspectableVariables().glow ?? 0;
    expect(glow).toBeGreaterThan(1.5);
    vm.setAudioCuts([{ control: 'zoom', signal: 'bass' }]);
    // The shadow glow starts at the live glow and decays toward rest (1).
    const zoom = vm.step(signals(5, 2)).variables.zoom as number;
    expect(zoom).toBeCloseTo(1 + 0.1 * (glow * 0.5 + 0.5) + 0.05 * 1.5, 12);
  });

  test('cuts survive a recompile of the same preset and clear for another', () => {
    const vm = createMilkdropVM(
      compileMilkdropPresetSource(SOURCE, { id: 'cuts' }),
    );
    vm.setAudioCuts([{ control: 'zoom', signal: 'bass' }]);
    vm.setPreset(compileMilkdropPresetSource(SOURCE, { id: 'cuts' }));
    const kept = vm.step(signals(1, 2)).variables.zoom as number;
    expect(kept).toBeCloseTo(1 + 0.1 * 0.5 + 0.05 * 1.5, 12);

    vm.setPreset(compileMilkdropPresetSource(SOURCE, { id: 'other' }));
    const cleared = vm.step(signals(1, 2)).variables.zoom as number;
    expect(cleared).toBeCloseTo(1 + 0.1 * 1 + 0.05 * 1.5, 12);
  });

  test('inspect still lists only the author’s variables', () => {
    const vm = createMilkdropVM(
      compileMilkdropPresetSource(SOURCE, { id: 'cuts' }),
    );
    vm.setAudioCuts([{ control: 'zoom', signal: 'bass' }]);
    vm.step(signals(1, 2));
    expect(
      Object.keys(vm.getInspectableVariables()).filter((name) =>
        name.startsWith('stimscut'),
      ),
    ).toEqual([]);
  });

  test('reports a refusal and leaves the preset running as written', () => {
    const uncut = run(() => {});
    const refused = run((vm) => {
      expect(
        vm.setAudioCuts([{ control: 'zoom', signal: 'mid' }]).refused,
      ).toEqual([
        { cut: { control: 'zoom', signal: 'mid' }, reason: 'not-a-link' },
      ]);
    });
    expect(refused.frames).toEqual(uncut.frames);
  });
});
