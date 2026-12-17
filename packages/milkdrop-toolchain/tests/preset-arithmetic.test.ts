import { describe, expect, test } from 'bun:test';
import { createMilkdropSignalTracker } from '../../../src/js/milkdrop/runtime-signals.ts';
import { createMilkdropVM } from '../../../src/js/milkdrop/vm.ts';
import { compileMilkdropPresetSource } from '../src/compiler.ts';
import {
  analyzePresetRegisterUsage,
  blendPresetsArithmetic,
  parsePresetArithmeticExpression,
  planRegisterRemapping,
  rewriteIdentifiersInLine,
} from '../src/preset-arithmetic.ts';
import { lineageFromFields } from '../src/preset-lineage-fields.ts';

const PRESET_A = `
title=Tunnel Base
author=Geiss
decay=0.98
zoom=1.02
rot=0.01
wave_r=0.2
wave_g=0.2
wave_b=0.2
per_frame_init_1=q1 = 1.05;
per_frame_init_2=q2 = 0.04;
per_frame_1=q3 = q1 + 0.01;
per_frame_2=q4 = q2 * 2;
per_frame_3=q10 = 7;
per_frame_4=zoom = q3;
per_frame_5=rot = q4;
`.trim();

const PRESET_B = `
title=Bioluminescent Style
author=Rovastar
decay=0.95
zoom=0.99
rot=-0.2
wave_r=0.1
wave_g=0.9
wave_b=0.8
per_frame_init_1=q1 = 0.25;
per_frame_init_2=q2 = 0.75;
per_frame_1=q3 = q1 + 0.1;
per_frame_2=q4 = q2 - 0.05;
per_frame_3=wave_r = q3;
per_frame_4=wave_g = q4;
per_frame_5=zoom = 0.5;
`.trim();

describe('preset arithmetic register remapping (#1678)', () => {
  test('remaps overlapping q1-q8 registers without semantic corruption in the VM', () => {
    const result = blendPresetsArithmetic({
      base: {
        id: 'geiss-tunnel',
        title: 'Tunnel Base',
        author: 'Geiss',
        source: PRESET_A,
      },
      style: {
        id: 'rovastar-bio',
        title: 'Bioluminescent Style',
        author: 'Rovastar',
        source: PRESET_B,
      },
    });

    for (const reg of ['q1', 'q2', 'q3', 'q4']) {
      const target = result.remapping.mapping[reg];
      expect(target).toBeDefined();
      expect(target).not.toBe(reg);
      expect(target).not.toBe('q10');
    }

    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toEqual([]);

    const vm = createMilkdropVM(result.compiled, undefined, {
      frameDeadlineMs: Number.POSITIVE_INFINITY,
    });
    const tracker = createMilkdropSignalTracker();
    const signals = tracker.update({
      time: 0.016,
      deltaMs: 16.67,
      analyser: null,
      frequencyData: new Uint8Array(64),
      waveformData: new Uint8Array(64),
    });
    const frame = vm.step(signals);

    expect(frame.variables.zoom).toBeCloseTo(1.06, 4);
    expect(frame.variables.rot).toBeCloseTo(0.08, 4);
    expect(frame.variables.q10).toBeCloseTo(7, 4);
    expect(frame.variables.wave_r).toBeCloseTo(0.35, 4);
    expect(frame.variables.wave_g).toBeCloseTo(0.7, 4);
  });

  test('word-boundary identifier rewrite does not corrupt q10 or eq1 or comments', () => {
    const line = 'q10 = q1 + eq1; // keep q1 in comment';
    const rewritten = rewriteIdentifiersInLine(line, { q1: 'q5' });
    expect(rewritten).toBe('q10 = q5 + eq1; // keep q1 in comment');
  });

  test('spills q registers cleanly when all 32 q slots are occupied', () => {
    const all32 = Array.from(
      { length: 32 },
      (_, i) => `per_frame_${i + 1}=q${i + 1} = ${i + 1};`,
    ).join('\n');
    const base = compileMilkdropPresetSource(`title=Full\n${all32}`);
    const donor = compileMilkdropPresetSource(
      'title=Donor\nper_frame_1=q1 = 2;',
    );
    const plan = planRegisterRemapping(
      analyzePresetRegisterUsage(base),
      analyzePresetRegisterUsage(donor),
    );
    expect(plan.mapping.q1).toBe('_mix_q1');
    expect(plan.spilledQRegisters).toEqual(['q1']);
  });

  test('preserves complete multi-parent lineage metadata on export and re-compile', () => {
    const result = blendPresetsArithmetic({
      base: {
        id: 'geiss-tunnel',
        title: 'Tunnel Base',
        author: 'Geiss',
        source: PRESET_A,
      },
      style: {
        id: 'rovastar-bio',
        title: 'Bioluminescent Style',
        author: 'Rovastar',
        source: PRESET_B,
      },
    });

    const roundTripped = lineageFromFields(result.compiled.ir.preservedFields);
    expect(roundTripped).toEqual([
      { id: 'geiss-tunnel', title: 'Tunnel Base', author: 'Geiss' },
      { id: 'rovastar-bio', title: 'Bioluminescent Style', author: 'Rovastar' },
    ]);
  });

  test('parses A + B and A + B - C expressions and applies subtraction dampening', () => {
    expect(parsePresetArithmeticExpression('alpha + beta')).toEqual({
      baseId: 'alpha',
      styleId: 'beta',
    });
    expect(parsePresetArithmeticExpression('alpha + beta - strobe')).toEqual({
      baseId: 'alpha',
      styleId: 'beta',
      subtractId: 'strobe',
    });

    const dampened = blendPresetsArithmetic({
      base: { id: 'a', title: 'A', author: 'Geiss', source: PRESET_A },
      style: { id: 'b', title: 'B', author: 'Rovastar', source: PRESET_B },
      subtract: {
        id: 'c',
        title: 'Strobe',
        author: 'Krash',
        source: 'title=Strobe\ndecay=0.9',
      },
    });
    expect(dampened.parents.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(dampened.source).toContain('rot = rot * 0.65;');
  });

  test('never remaps MilkDrop built-in signals or state variables and parses hyphenated IDs', () => {
    const expr = parsePresetArithmeticExpression(
      'shifter-curlique + rovastar-parallel-universe - geiss-reaction',
    );
    expect(expr).toEqual({
      baseId: 'shifter-curlique',
      styleId: 'rovastar-parallel-universe',
      subtractId: 'geiss-reaction',
    });

    const baseSource = [
      '[preset00]',
      'per_frame_1=zoom = 1.01 + 0.02 * bass;',
      'per_frame_2=dx = 0.01 * sin(time);',
      'per_frame_3=warp = 0.1 + 0.05 * treb;',
      'per_frame_4=monitor = mid;',
    ].join('\n');

    const styleSource = [
      '[preset00]',
      'per_frame_1=wave_r = 0.4 + 0.3 * bass;',
      'per_frame_2=wave_g = 0.5 + 0.2 * sin(time);',
      'per_frame_3=wave_b = 0.6 + 0.1 * treb;',
      'per_frame_4=monitor = dx + warp;',
    ].join('\n');

    const result = blendPresetsArithmetic({
      base: {
        id: 'shifter-curlique',
        title: 'Curlique',
        author: 'Shifter',
        source: baseSource,
      },
      style: {
        id: 'rovastar-parallel-universe',
        title: 'Parallel Universe',
        author: 'Rovastar',
        source: styleSource,
      },
    });

    expect(result.remapping.mapping).toEqual({});
    expect(
      result.compiled.diagnostics.filter((d) => d.severity === 'error'),
    ).toEqual([]);
    expect(result.source).not.toContain('_mix_bass');
    expect(result.source).not.toContain('_mix_time');
    expect(result.source).not.toContain('_mix_warp');
  });
});
