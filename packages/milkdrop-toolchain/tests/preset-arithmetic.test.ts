import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from '../src/compiler.ts';
import {
  analyzePresetRegisterUsage,
  blendPresetsArithmetic,
  parsePresetArithmeticExpression,
  planRegisterRemapping,
  rewriteIdentifiersInLine,
} from '../src/preset-arithmetic.ts';
import { lineageFromFields } from '../src/preset-lineage-fields.ts';

import { PRESET_A, PRESET_B } from './preset-arithmetic-fixtures.ts';

describe('preset arithmetic register remapping (#1678)', () => {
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
