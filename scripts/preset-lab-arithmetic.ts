/**
 * Preset lab — symbolic code arithmetic and register-safe blending (#1678).
 *
 * Merges a base preset (motion/geometry) with a style preset (palette/waves/
 * shapes) and an optional subtraction preset, remapping colliding q1..q32,
 * t1..t8, and custom variables, then compiles and steps the merged preset
 * through the CPU VM to verify zero compile errors and zero NaN outputs.
 *
 *   bun run lab:preset-arithmetic -- --base <id> --style <id> [--subtract <id>] [--out <path>]
 *   bun run lab:preset-arithmetic -- --expression "<base> + <style> [- <subtract>]" [--out <path>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blendPresetsArithmetic,
  parsePresetArithmeticExpression,
} from 'milkdrop-toolchain/src/preset-arithmetic.ts';
import { createMilkdropSignalTracker } from '../src/js/milkdrop/runtime-signals.ts';
import { createMilkdropVM } from '../src/js/milkdrop/vm.ts';
import {
  fillScenarioSpectrum,
  fillScenarioWaveform,
  PRESET_LAB_SPECTRUM_BINS,
} from './preset-lab-metrics.ts';
import {
  loadCatalogEntries,
  loadPresetSource,
} from './preset-lab-reactivity.ts';

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function verifyNonNanSteps(
  compiled: ReturnType<typeof blendPresetsArithmetic>['compiled'],
  warmupFrames: number,
  sampleFrames: number,
): { ok: boolean; detail: string } {
  const vm = createMilkdropVM(compiled, undefined, {
    frameDeadlineMs: Number.POSITIVE_INFINITY,
  });
  const tracker = createMilkdropSignalTracker();
  const frequencyData = new Uint8Array(PRESET_LAB_SPECTRUM_BINS);
  const waveformData = new Uint8Array(PRESET_LAB_SPECTRUM_BINS);
  const deltaMs = 1000 / 60;

  for (let frame = 0; frame < warmupFrames + sampleFrames; frame += 1) {
    const timeMs = frame * deltaMs;
    fillScenarioSpectrum(frequencyData, 'full-mix', timeMs);
    fillScenarioWaveform(waveformData, 'full-mix', timeMs);
    const signals = tracker.update({
      time: timeMs / 1000,
      deltaMs,
      analyser: null,
      frequencyData,
      waveformData,
    });
    const state = vm.step(signals);
    if (frame < warmupFrames) continue;

    for (const [key, value] of Object.entries(state.variables)) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        return {
          ok: false,
          detail: `frame ${frame}: variables.${key}=${value}`,
        };
      }
    }
    for (let i = 0; i < state.mainWave.positions.length; i += 1) {
      if (!Number.isFinite(state.mainWave.positions[i] as number)) {
        return {
          ok: false,
          detail: `frame ${frame}: mainWave.positions[${i}] non-finite`,
        };
      }
    }
  }
  return { ok: true, detail: `${warmupFrames}+${sampleFrames} frames clean` };
}

function main() {
  const args = process.argv.slice(2);
  const get = (flag: string) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };

  let baseId = get('--base');
  let styleId = get('--style');
  let subtractId = get('--subtract');
  const expression = get('--expression');
  const outPath = get('--out');
  const frames = Math.max(10, Number(get('--frames') ?? 60));

  if (expression) {
    const parsed = parsePresetArithmeticExpression(expression);
    baseId = parsed.baseId;
    styleId = parsed.styleId;
    subtractId = parsed.subtractId;
  }

  if (!baseId || !styleId) {
    throw new Error(
      'Usage: bun run lab:preset-arithmetic -- --base <id> --style <id> [--subtract <id>] [--out <file.milk>]\n' +
        '   or: bun run lab:preset-arithmetic -- --expression "<base> + <style> [- <subtract>]" [--out <file.milk>]',
    );
  }

  const catalog = loadCatalogEntries(repoRoot);
  const loadInput = (id: string) => {
    const loaded = loadPresetSource(repoRoot, { presetId: id });
    const entry = catalog.get(loaded.id);
    return {
      id: loaded.id,
      title: entry?.title,
      author: entry?.author,
      source: loaded.raw,
    };
  };

  const result = blendPresetsArithmetic({
    base: loadInput(baseId),
    style: loadInput(styleId),
    subtract: subtractId ? loadInput(subtractId) : undefined,
  });

  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    console.error('Merged preset produced compile errors:');
    for (const err of errors) {
      console.error(`  - [${err.code}] ${err.message}`);
    }
    process.exit(1);
  }

  const stepCheck = verifyNonNanSteps(result.compiled, 30, frames);
  if (!stepCheck.ok) {
    console.error(`Merged preset failed NaN step check: ${stepCheck.detail}`);
    process.exit(1);
  }

  const remaps = Object.entries(result.remapping.mapping);
  console.log(`Merged: ${result.title}`);
  console.log(
    `Parents (${result.parents.length}): ${result.parents.map((p) => `${p.id}${p.author ? ` (${p.author})` : ''}`).join(', ')}`,
  );
  console.log(
    `Register remaps (${remaps.length}): ${remaps.length > 0 ? remaps.map(([k, v]) => `${k}->${v}`).join(', ') : '(none)'}`,
  );
  console.log(`VM check: ${stepCheck.detail}`);

  if (outPath) {
    const resolved = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, result.source, 'utf8');
    console.log(`Wrote ${resolved}`);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
