import { describe, expect, test } from 'bun:test';
import { createMilkdropEngineAdapter } from '../../src/js/frontend/engine/milkdrop-engine-session.ts';
import { createPresetLoadTrace } from '../../src/js/milkdrop/runtime/preset-load-trace.ts';
import { resolvePresetPerformanceOverride } from '../../src/js/milkdrop/runtime/preset-performance-overrides.ts';

describe('MilkDrop engine preset import', () => {
  test('rejects with a retry action instead of silently succeeding before mount', async () => {
    const adapter = createMilkdropEngineAdapter();
    const file = new File(['[preset00]\nfRating=3'], 'example.milk', {
      type: 'text/plain',
    });

    await expect(adapter.importPreset([file])).rejects.toThrow(
      'Failed to import the preset because the visualizer is still loading. Wait a moment, then try importing the file again.',
    );

    adapter.dispose();
  });
});

describe('preset load trace', () => {
  test('records diagnostics and computes category breakdowns', () => {
    const trace = createPresetLoadTrace('test-preset');

    trace.recordDiagnostics([
      {
        severity: 'warning',
        category: 'parse',
        code: 'preset_line_ignored',
        message: 'Ignored line without an assignment',
        line: 10,
      },
      {
        severity: 'error',
        category: 'eel-compile',
        code: 'expr_unexpected_character',
        message: 'Unexpected character @',
        line: 25,
      },
      {
        severity: 'warning',
        category: 'backend-compat',
        code: 'unsupported_feature',
        message: 'Custom waves not supported',
      },
    ]);

    const result = trace.done('loaded with issues');

    expect(result.presetId).toBe('test-preset');
    expect(result.diagnostics).toHaveLength(3);
    expect(result.categoryBreakdown).toEqual({
      parse: { errors: 0, warnings: 1, info: 0 },
      'eel-compile': { errors: 1, warnings: 0, info: 0 },
      'backend-compat': { errors: 0, warnings: 1, info: 0 },
    });
  });
});

describe('preset performance overrides', () => {
  test('does not shortcut parity certification fixtures through performance overrides', () => {
    expect(
      resolvePresetPerformanceOverride('parity-legacy-wave-01'),
    ).toBeNull();
    expect(
      resolvePresetPerformanceOverride('parity-legacy-shape-01'),
    ).toBeNull();
  });

  test('returns null for presets without an override', () => {
    expect(resolvePresetPerformanceOverride('signal-bloom')).toBeNull();
    expect(resolvePresetPerformanceOverride('')).toBeNull();
  });

  test('resolves the S22-measured overrides for presets that stayed over budget at max adaptive degradation', () => {
    expect(
      resolvePresetPerformanceOverride('martin-the-forge-of-isengard'),
    ).toEqual({
      qualityPresetId: 'performance',
      disableBlendTransitions: true,
    });
    expect(
      resolvePresetPerformanceOverride(
        'geiss-color-pox-acid-impression-mix-color-saturation-remix',
      ),
    ).toEqual({ qualityPresetId: 'performance' });
    expect(resolvePresetPerformanceOverride('zylot-heaven-bloom-nz')).toEqual({
      qualityPresetId: 'performance',
    });
    expect(
      resolvePresetPerformanceOverride('shifter-glassworms-flare'),
    ).toEqual({
      qualityPresetId: 'performance',
      disableBlendTransitions: true,
    });
  });
});
