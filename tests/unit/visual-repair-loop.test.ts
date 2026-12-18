import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { runGenerationBench } from '../../scripts/preset-lab-generation-bench.ts';
import { decisionQuestionVersion } from '../../src/js/core/decision-model.ts';
import { MemoryEpisodeStore } from '../../src/js/core/services/learning-loop-store.ts';
import {
  evaluatePresetVisuals,
  MAX_VISUAL_REPAIR_ITERATIONS,
  runClosedLoopVisualRepair,
} from '../../src/js/milkdrop/visual-repair-loop.ts';

const CORRUPTED_BLACK_PRESET = `[preset00]
fDecay=0.0
fZoom=0.0
fWaveAlpha=0.0
per_frame_1=decay=0.0; zoom=0.0;
per_frame_2=wave_a=0.0;
`;

const UNREPAIRABLE_SYNTAX_PRESET = `[preset00]
per_frame_1=zoom = sin(time + ;;;
`;

const HEALTHY_PRESET = `[preset00]
fDecay=0.96
fWaveAlpha=0.95
per_frame_1=zoom = 1.02 + 0.03 * bass_att;
per_frame_2=rot = 0.02 * sin(time);
per_frame_3=wave_r = 0.6 + 0.35 * sin(time + bass);
per_frame_4=wave_g = 0.5 + 0.35 * cos(time * 0.9 + mid);
per_frame_5=wave_b = 0.7 + 0.25 * sin(time * 1.3 + treb);
`;

describe('closed-loop visual repair (#1674)', () => {
  test('repairs an intentionally corrupted preset (decay=0.0; zoom=0.0;) within 3 iterations', async () => {
    const initialCompiled = compileMilkdropPresetSource(
      CORRUPTED_BLACK_PRESET,
      {
        id: 'corrupted-initial',
        title: 'Corrupted',
        origin: 'generated',
      },
    );
    const initialVisuals = evaluatePresetVisuals(initialCompiled);
    expect(initialVisuals.nearBlack).toBe(true);
    expect(initialVisuals.frozen).toBe(true);
    expect(initialVisuals.visualScore).toBeLessThan(60);

    const store = new MemoryEpisodeStore();
    const result = await runClosedLoopVisualRepair({
      prompt: 'swirling ocean currents with glowing bioluminescent trails',
      source: CORRUPTED_BLACK_PRESET,
      presetId: 'test-corrupted-recovery',
      episodeStore: store,
    });

    expect(result.accepted).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.iterations).toBeLessThanOrEqual(MAX_VISUAL_REPAIR_ITERATIONS);
    expect(result.finalVisualReport.frameCount).toBe(3);
    expect(result.finalVisualReport.frameTimesSec).toEqual([1, 2, 3]);
    expect(result.finalVisualReport.nearBlack).toBe(false);
    expect(result.finalVisualReport.frozen).toBe(false);
    expect(result.finalVisualReport.luminanceMean).toBeGreaterThanOrEqual(0.05);
    expect(result.finalVisualReport.motionEstimate).toBeGreaterThanOrEqual(
      0.005,
    );
    expect(result.finalVisualReport.visualScore).toBeGreaterThanOrEqual(60);
    expect(result.finalJudgment.disposition).toBe('accepted');
    expect(result.finalJudgment.questionVersion).toBe(
      decisionQuestionVersion('capture-review'),
    );
    expect(result.diff).toContain('--- before.milk');
    expect(result.diff).toContain('+++ after.milk');

    // Episode store persistence verification
    expect(result.episodeId).not.toBeNull();
    const episodes = await store.list();
    expect(episodes).toHaveLength(1);
    const ep = episodes[0];
    expect(ep?.loop).toBe('visual-repair');
    expect(ep?.source?.beforeHash).toBeDefined();
    expect(ep?.source?.afterHash).toBeDefined();
    expect(ep?.source?.beforeHash).not.toBe(ep?.source?.afterHash);
    expect(ep?.source?.proposedDiff).toBe(result.diff);
    expect(ep?.modelReceipt?.disposition).toBe('accepted');
    expect(ep?.modelReceipt?.questionVersion).toBe(
      decisionQuestionVersion('capture-review'),
    );
    expect(ep?.outcomes).toHaveLength(1);
    expect(ep?.outcomes[0]?.kind).toBe('accepted');
    expect(ep?.intent.annotations.length).toBeGreaterThan(0);
  });

  test('aborts after 3 iterations on unrepairable syntax and falls back to ai-preset-synthesizer with rendered verification', async () => {
    const store = new MemoryEpisodeStore();
    const result = await runClosedLoopVisualRepair({
      prompt: 'neon cyberpunk grid scrolling at night',
      source: UNREPAIRABLE_SYNTAX_PRESET,
      presetId: 'test-unrepairable-fallback',
      episodeStore: store,
    });

    expect(result.iterations).toBe(MAX_VISUAL_REPAIR_ITERATIONS);
    expect(result.usedFallback).toBe(true);
    expect(result.accepted).toBe(true);
    expect(result.finalVisualReport.frameCount).toBe(3);
    expect(result.finalVisualReport.visualScore).toBeGreaterThanOrEqual(60);

    const episodes = await store.list();
    expect(episodes).toHaveLength(1);
    expect(
      episodes[0]?.intent.annotations.some((a) =>
        a.label.includes('fallback: ai-preset-synthesizer'),
      ),
    ).toBe(true);
  });

  test('routes sub-threshold presets in runGenerationBench({ visual: true }) through the repair loop', async () => {
    const store = new MemoryEpisodeStore();
    const report = await runGenerationBench({
      prompts: ['healthy glowing waves', 'corrupted black screen'],
      provider: 'test',
      model: null,
      visual: true,
      episodeStore: store,
      generate: (_prompt, index) =>
        index === 0 ? HEALTHY_PRESET : CORRUPTED_BLACK_PRESET,
    });

    expect(report.results).toHaveLength(2);
    expect(report.results[0]?.visual?.disposition).toBe('accepted');
    expect(report.results[0]?.visual?.repaired).toBe(false);

    expect(report.results[1]?.visual?.disposition).toBe('accepted');
    expect(report.results[1]?.visual?.repaired).toBe(true);
    expect(report.results[1]?.visual?.visualScore).toBeGreaterThanOrEqual(60);
    expect(report.results[1]?.visual?.episodeId).not.toBeNull();

    expect(report.aggregate.visualEvaluatedCount).toBe(2);
    expect(report.aggregate.visualAcceptedRate).toBe(1);
    expect(report.aggregate.repairedCount).toBe(1);
    expect(report.aggregate.meanVisualScore).toBeGreaterThanOrEqual(60);

    const episodes = await store.list();
    expect(episodes).toHaveLength(1);
  });

  test('fixed-clock visual evaluation is strictly deterministic across repeated runs', () => {
    const compiled = compileMilkdropPresetSource(HEALTHY_PRESET, {
      id: 'determinism-check',
      title: 'Determinism Check',
      origin: 'generated',
    });
    const first = evaluatePresetVisuals(compiled);
    const second = evaluatePresetVisuals(compiled);
    expect(second).toEqual(first);
  });
});
