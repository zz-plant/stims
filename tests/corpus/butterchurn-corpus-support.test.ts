import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';

const BUTTERCHURN_DIR = join(
  process.cwd(),
  'public',
  'milkdrop-presets',
  'butterchurn',
);

function loadButterchurnCorpus() {
  return readdirSync(BUTTERCHURN_DIR)
    .filter((file) => file.endsWith('.milk'))
    .sort()
    .map((file) => {
      const raw = readFileSync(join(BUTTERCHURN_DIR, file), 'latin1');
      return {
        file,
        compiled: compileMilkdropPresetSource(raw, {
          id: file.replace(/\.milk$/u, ''),
          origin: 'bundled',
        }),
      };
    });
}

describe('butterchurn preset corpus support', () => {
  /**
   * Reading and compiling the full 1,700+ preset corpus is pure deterministic
   * CPU work, so this budget is a hang guard rather than a performance
   * assertion -- and it has to clear the slowest machine that runs it, not the
   * fastest.
   *
   * Measured 2026-09-10 on an M1 Max: 8.9s run alone, 38.6s inside the
   * parallel gate, where the previous 30s guard reported "timed out after
   * 30000ms" and buried whichever count had actually moved. Contention alone
   * is ~4.4x here, and a 2-core CI runner is slower again before that
   * multiplier applies, so the budget matches the 90s its sibling
   * full-corpus compile (milkdrop-loop-visual-sweep) already carries for the
   * same reason.
   */
  const CORPUS_COMPILE_TIMEOUT_MS = 90_000;

  test(
    'corpus support statuses match the measured baseline',
    () => {
      const corpus = loadButterchurnCorpus();

      expect(corpus.length).toBeGreaterThan(1700);

      // Hard floor: nothing in the bundled corpus may be flat-out
      // unsupported on either backend.
      const unsupported = corpus.filter(
        ({ compiled }) =>
          compiled.ir.compatibility.backends.webgl.status === 'unsupported' ||
          compiled.ir.compatibility.backends.webgpu.status === 'unsupported',
      );
      expect(unsupported.map(({ file }) => file)).toEqual([]);

      // Partial statuses must be explained by a known evidence code — an
      // unexplained partial means a new gap slipped in unclassified.
      const knownPartialCodes = new Set([
        'shader-text-translated',
        'unknown-function',
        'unknown-field',
      ]);
      const unexplainedPartials = corpus.filter(({ compiled }) => {
        const { webgl, webgpu } = compiled.ir.compatibility.backends;
        return [webgl, webgpu].some(
          (backend) =>
            backend.status === 'partial' &&
            !backend.evidence.every((entry) =>
              knownPartialCodes.has(entry.code),
            ),
        );
      });
      expect(unexplainedPartials.map(({ file }) => file)).toEqual([]);

      // Measured baseline (2026-12-07, with `shaderBranchDesugar` shipped on):
      // 14 presets execute shader programs directly on WebGL but fall back to
      // extracted scalar controls on WebGPU (7 `while (true)` bodies and 7
      // loops whose trip count is a runtime value), and 8 presets reference
      // EEL identifiers the expression VM evaluates to 0.
      //
      // These counts moving DOWN means gaps were closed — update the
      // baseline. Moving UP means a regression introduced new degradation.
      const translatedOnWebgpu = corpus.filter(({ compiled }) =>
        compiled.ir.compatibility.backends.webgpu.evidence.some(
          (entry) => entry.code === 'shader-text-translated',
        ),
      );
      expect(translatedOnWebgpu.length).toBe(14);

      const missingIdentifiers = corpus.filter(
        ({ compiled }) =>
          compiled.ir.compatibility.parity.missingAliasesOrFunctions.length > 0,
      );
      expect(missingIdentifiers.length).toBe(8);

      // Everything else stays fully supported on both backends (1729 with
      // `shaderBranchDesugar` enabled by default).
      const fullySupported = corpus.filter(({ compiled }) => {
        const { webgl, webgpu } = compiled.ir.compatibility.backends;
        return webgl.status === 'supported' && webgpu.status === 'supported';
      });
      expect(fullySupported.length).toBe(1729);
    },
    { timeout: CORPUS_COMPILE_TIMEOUT_MS },
  );
});
