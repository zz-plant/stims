/**
 * Stimulus verify: re-renders a stimulus set and fails loudly when it no
 * longer reproduces (#1793).
 *
 * A stimulus record says what a participant saw: the scene and its source
 * revision, control values, seed, modulators, timed control inputs, audio
 * and the fixed-step clock. This command steps each record through the
 * MilkDrop VM headlessly, as `lab:replay` does, on the backend the record
 * says was used, and takes a digest of the VM's full state every frame
 * (src/js/milkdrop/trace-capture.ts). It then checks, per stimulus:
 *
 * - the bundled scene still has the source revision the record names;
 * - the per-frame digests match the ones recorded for that record earlier
 *   (`--against`), or two renders agree when there is no baseline;
 * - and, for the whole set, the readiness gate in stimulus-record.ts: flash
 *   audits, brightness ceiling, and every matched property within its
 *   tolerance, from the record's measurements.
 *
 *   bun run lab:stimulus-verify -- --set set.json --record digests.json
 *   <change the engine, the compiler or a scene>
 *   bun run lab:stimulus-verify -- --set set.json --against digests.json
 *
 * Digests live in a separate file, keyed by the set's and each record's
 * content id, so the record format stays as it is. A record that can't be
 * re-rendered here (a clip, an unreadable synthetic spec, pointer input on a
 * scene that reads it) counts as a failure, never as verified. Exits 1 on any
 * failure.
 *
 * This checks the VM state. Measuring the rendered picture again is
 * `lab:perceptual-capture`, which needs a browser.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  generateStimulusFrame,
  type StimulusSpec,
} from '../src/js/core/testing/synthetic-stimulus.ts';
import { ABSENT_AUDIO_SIGNAL } from '../src/js/core/visual-session.ts';
import { checkManifestSource } from '../src/js/milkdrop/experience-manifest.ts';
import {
  evaluateExperience,
  NO_CEILINGS,
  tightenCeilings,
} from '../src/js/milkdrop/experience-modulation.ts';
import { findReferenceExperience } from '../src/js/milkdrop/reference-experiences.ts';
import { presetReadsInteractionSignals } from '../src/js/milkdrop/runtime/interaction-response.ts';
import {
  checkStimulusSetReadiness,
  parseStimulusSet,
  type StimulusRecord,
  type StimulusSet,
  stimulusRecordId,
  stimulusSetId,
} from '../src/js/milkdrop/stimulus-record.ts';
import { captureFrame } from '../src/js/milkdrop/trace-capture.ts';
import { createMilkdropVM } from '../src/js/milkdrop/vm.ts';
import { readArg, repoRootFromScript } from './lib/cli.ts';
import { PRESET_LAB_SPECTRUM_BINS } from './preset-lab-metrics.ts';
import { createFrameSignalReader } from './preset-lab-replay.ts';

export const DIGESTS_VERSION = 1;

export interface StimulusDigests {
  version: typeof DIGESTS_VERSION;
  /** Content id of the set the digests were recorded from. */
  set: string;
  /** Per record content id: the backend it ran on and each frame's digest. */
  stimuli: Record<string, { backend: string; digests: string[] }>;
}

export type RenderResult =
  | { ok: true; digests: string[] }
  | { ok: false; reason: string };

const SYNTHETIC_TYPES = ['flat', 'ramp', 'transient', 'band'];

function parseSyntheticSpec(text: string): StimulusSpec | null {
  try {
    const spec = JSON.parse(text) as { type?: unknown };
    return typeof spec === 'object' &&
      spec !== null &&
      SYNTHETIC_TYPES.includes(spec.type as string)
      ? (spec as StimulusSpec)
      : null;
  } catch {
    return null;
  }
}

/**
 * Step one record through the VM and digest every frame. `source` is the
 * scene's bundled `.milk` text, or null when it isn't available.
 */
export function renderStimulus(
  record: StimulusRecord,
  source: string | null,
): RenderResult {
  const { manifest, timing, audio, inputs } = record;
  const revision = checkManifestSource(manifest, source);
  if (!revision.ok || source === null) {
    return {
      ok: false,
      reason: revision.ok ? 'The scene is missing.' : revision.message,
    };
  }
  const experience = findReferenceExperience(manifest.source.id);
  if (!experience) {
    return { ok: false, reason: `${manifest.source.id} isn't a known scene.` };
  }
  if (audio.kind === 'clip') {
    return {
      ok: false,
      reason: 'Its audio is a clip, which this command has no copy of.',
    };
  }
  const spec =
    audio.kind === 'synthetic' ? parseSyntheticSpec(audio.spec) : null;
  if (audio.kind === 'synthetic' && !spec) {
    return {
      ok: false,
      reason:
        'Its synthetic audio spec is not one synthetic-stimulus.ts reads.',
    };
  }
  if (
    inputs.some((input) => input.kind === 'pointer') &&
    presetReadsInteractionSignals(source)
  ) {
    return {
      ok: false,
      reason:
        'It has pointer input on a scene that reads it, which this command cannot replay yet.',
    };
  }

  const vm = createMilkdropVM(
    compileMilkdropPresetSource(source, { id: manifest.source.id }),
    undefined,
    { frameDeadlineMs: Number.POSITIVE_INFINITY },
  );
  vm.setRenderBackend(record.renderer.used);
  const readSignals = createFrameSignalReader();
  const ceilings = tightenCeilings(NO_CEILINGS, manifest.constraints);
  const parameters = { ...manifest.parameters };
  const waveformData = new Array<number>(PRESET_LAB_SPECTRUM_BINS).fill(
    ABSENT_AUDIO_SIGNAL.waveformCenter,
  );
  const silence = new Array<number>(PRESET_LAB_SPECTRUM_BINS).fill(
    ABSENT_AUDIO_SIGNAL.frequencyBin,
  );
  const digests: string[] = [];
  let next = 0;
  for (let frame = 0; frame < timing.frameCount; frame += 1) {
    const atMs = frame * timing.stepMs;
    // A control input sets that control's value from its time onwards;
    // modulators keep moving around it.
    for (; next < inputs.length; next += 1) {
      const input = inputs[next] as StimulusRecord['inputs'][number];
      if (input.atMs > atMs) break;
      if (input.kind === 'control') parameters[input.target] = input.value;
    }
    const { values } = evaluateExperience(
      experience,
      { ...manifest, parameters },
      atMs / 1000,
      ceilings,
    );
    for (const [variable, value] of Object.entries(values)) {
      vm.setField(variable, value);
    }
    const frequencyData = spec
      ? Array.from(
          generateStimulusFrame(
            spec,
            frame,
            timing.frameCount,
            PRESET_LAB_SPECTRUM_BINS,
          ),
        )
      : silence;
    const signals = readSignals({
      time: atMs / 1000,
      deltaMs: timing.stepMs,
      frequencyData,
      waveformData,
    });
    digests.push(captureFrame(vm.step(signals)).digest);
  }
  return { ok: true, digests };
}

export interface StimulusVerdict {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
}

export interface SetVerdict {
  ok: boolean;
  stimuli: StimulusVerdict[];
  /** Readiness problems, and baseline problems that aren't about one stimulus. */
  problems: string[];
  /** Fresh digests, for `--record`. */
  digests: StimulusDigests;
  readiness: ReturnType<typeof checkStimulusSetReadiness>;
}

/**
 * Re-render every record in a set and compare. Without a baseline each
 * record is rendered twice and the two runs must agree.
 */
export function verifyStimulusSet(
  set: StimulusSet,
  readSource: (sceneId: string) => string | null,
  baseline: StimulusDigests | null = null,
): SetVerdict {
  const setId = stimulusSetId(set);
  const problems: string[] = [];
  if (baseline && baseline.set !== setId) {
    problems.push(
      `The digests were recorded for ${baseline.set}, not this set (${setId}).`,
    );
  }
  const fresh: StimulusDigests = {
    version: DIGESTS_VERSION,
    set: setId,
    stimuli: {},
  };
  const stimuli = set.stimuli.map((record, index): StimulusVerdict => {
    const id = stimulusRecordId(record);
    const name = `Stimulus ${index + 1} (${record.manifest.id})`;
    const source = readSource(record.manifest.source.id);
    const first = renderStimulus(record, source);
    if (!first.ok) return { id, name, ok: false, detail: first.reason };
    const backend = record.renderer.used;
    fresh.stimuli[id] = { backend, digests: first.digests };
    const again = baseline ? null : renderStimulus(record, source);
    const expected = baseline
      ? baseline.stimuli[id]
      : again?.ok
        ? { backend, digests: again.digests }
        : undefined;
    if (!expected) {
      return {
        id,
        name,
        ok: false,
        detail: 'No digests were recorded for it.',
      };
    }
    if (expected.backend !== backend) {
      return {
        id,
        name,
        ok: false,
        detail: `Its digests were recorded on ${expected.backend}, not ${backend}.`,
      };
    }
    const frames = first.digests.length;
    if (expected.digests.length !== frames) {
      return {
        id,
        name,
        ok: false,
        detail: `It rendered ${frames} frames; ${expected.digests.length} were recorded.`,
      };
    }
    const diverged = first.digests.findIndex(
      (digest, frame) => digest !== expected.digests[frame],
    );
    if (diverged >= 0) {
      return {
        id,
        name,
        ok: false,
        detail: `The VM state first differs at frame ${diverged} of ${frames} on ${backend}.`,
      };
    }
    return {
      id,
      name,
      ok: true,
      detail: `${frames} frames match on ${backend}.`,
    };
  });
  const readiness = checkStimulusSetReadiness(set);
  problems.push(...readiness.problems);
  return {
    ok: problems.length === 0 && stimuli.every((s) => s.ok),
    stimuli,
    problems,
    digests: fresh,
    readiness,
  };
}

/** Read and check a digests file, or explain why it can't be used. */
export function parseStimulusDigests(text: string): StimulusDigests | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'The digests file is not JSON.';
  }
  const value = raw as Partial<StimulusDigests> | null;
  if (!value || value.version !== DIGESTS_VERSION) {
    return `The digests file is not format version ${DIGESTS_VERSION}.`;
  }
  if (typeof value.set !== 'string' || typeof value.stimuli !== 'object') {
    return 'The digests file has no set id or no stimuli.';
  }
  return value as StimulusDigests;
}

function formatVerdict(verdict: SetVerdict): string {
  const lines: string[] = [];
  for (const s of verdict.stimuli) {
    lines.push(`${s.ok ? 'ok  ' : 'FAIL'} ${s.name} ${s.id}: ${s.detail}`);
  }
  for (const m of verdict.readiness.matched) {
    const means = Object.entries(m.byCondition)
      .map(([condition, mean]) => `${condition}=${mean ?? 'unmeasured'}`)
      .join(' ');
    lines.push(
      `${m.withinTolerance ? 'ok  ' : 'FAIL'} matched ${m.dimension} (${m.tolerance.kind} ${m.tolerance.value}): ${means}`,
    );
  }
  for (const problem of verdict.problems) lines.push(`FAIL ${problem}`);
  lines.push(verdict.ok ? 'Verified.' : 'Not verified.');
  return lines.join('\n');
}

function main(argv: string[]): number {
  const setPath = readArg(argv, '--set');
  const recordPath = readArg(argv, '--record');
  const againstPath = readArg(argv, '--against');
  if (!setPath || (recordPath && againstPath)) {
    console.error(
      'Usage: bun run lab:stimulus-verify -- --set set.json [--record digests.json | --against digests.json]',
    );
    return 2;
  }
  const parsed = parseStimulusSet(JSON.parse(readFileSync(setPath, 'utf8')));
  if (!parsed.ok) {
    console.error(parsed.errors.join('\n'));
    return 1;
  }
  let baseline: StimulusDigests | null = null;
  if (againstPath) {
    const read = parseStimulusDigests(readFileSync(againstPath, 'utf8'));
    if (typeof read === 'string') {
      console.error(read);
      return 1;
    }
    baseline = read;
  }
  const presets = path.join(repoRootFromScript(), 'public/milkdrop-presets');
  const readSource = (id: string) => {
    try {
      return readFileSync(path.join(presets, `${id}.milk`), 'utf8');
    } catch {
      return null;
    }
  };
  const verdict = verifyStimulusSet(parsed.value, readSource, baseline);
  console.log(formatVerdict(verdict));
  if (recordPath) {
    const rendered = Object.keys(verdict.digests.stimuli).length;
    if (rendered !== parsed.value.stimuli.length) {
      console.error('Not every stimulus rendered, so no digests were written.');
      return 1;
    }
    writeFileSync(recordPath, `${JSON.stringify(verdict.digests)}\n`);
    console.log(`Wrote digests for ${rendered} stimuli to ${recordPath}.`);
  }
  return verdict.ok ? 0 : 1;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
