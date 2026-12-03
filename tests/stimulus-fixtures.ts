/**
 * A ready stimulus set for research tests (#1793): two Liquid Light
 * stimuli with fixture evidence at 60 and 30 fps, matched on flow.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { characterizeCapture } from '../src/js/core/perceptual-evidence.ts';
import type { PerceptualCapture } from '../src/js/core/perceptual-metrics.ts';
import {
  createExperienceManifest,
  type ExperienceManifest,
} from '../src/js/milkdrop/experience-manifest.ts';
import { findReferenceExperience } from '../src/js/milkdrop/reference-experiences.ts';
import {
  STIMULUS_RECORD_VERSION,
  type StimulusRecord,
  type StimulusSet,
  stimulusRecordId,
} from '../src/js/milkdrop/stimulus-record.ts';

const SCENE = 'stims-liquid-light';
const SIZE = 32;

function manifest(seed: number): ExperienceManifest {
  const experience = findReferenceExperience(SCENE);
  if (!experience) throw new Error('missing reference experience');
  const source = readFileSync(
    join(import.meta.dir, `../public/milkdrop-presets/${SCENE}.milk`),
    'utf8',
  );
  const made = createExperienceManifest({
    id: `trial-${seed}`,
    experience,
    source,
    driver: 'autonomous',
    seed,
    parameters: { speed: 0.5 },
    constraints: { maxBrightness: 0.6 },
  });
  if (!made.ok) throw new Error(made.errors.join('\n'));
  return made.manifest;
}

/** A smooth texture drifting right at `speed` frame widths per second. */
function drift(fps: number, speed: number): PerceptualCapture {
  const frames: Uint8ClampedArray[] = [];
  for (let f = 0; f < fps; f += 1) {
    const t = f / fps;
    const frame = new Uint8ClampedArray(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const u = x - speed * SIZE * t;
        const v = Math.round(
          255 *
            (0.5 +
              0.2 * Math.sin((2 * Math.PI * u) / 11) +
              0.2 * Math.sin((2 * Math.PI * y) / 9 + 0.7)),
        );
        const i = (y * SIZE + x) * 4;
        frame[i] = v;
        frame[i + 1] = v;
        frame[i + 2] = v;
        frame[i + 3] = 255;
      }
    }
    frames.push(frame);
  }
  return { width: SIZE, height: SIZE, deltaMs: 1000 / fps, frames };
}

/** A fully audited stimulus record for `seed`. */
export function readyStimulus(seed: number, speed = 0.1): StimulusRecord {
  const m = manifest(seed);
  const evidence = (fps: number) =>
    characterizeCapture({
      capture: drift(fps, speed),
      subject: { presetId: m.source.id, sourceRevision: m.source.revision },
      scenario: { driver: 'autonomous', seed: m.seed, audio: 'none' },
      renderer: 'fixture',
      warmupSeconds: 0,
      governor: 'off',
      measuredAt: '2026-12-03T12:00:00.000Z',
    });
  return {
    version: STIMULUS_RECORD_VERSION,
    manifest: m,
    toolchain: { engine: 'test-engine', compiler: 'test-compiler' },
    audio: { kind: 'none' },
    inputs: [
      { atMs: 0, kind: 'control', via: 'dial', target: 'speed', value: 0.5 },
    ],
    renderer: {
      requested: 'webgl',
      used: 'webgl',
      width: 1280,
      height: 720,
      devicePixelRatio: 1,
      quality: 1,
    },
    timing: { stepMs: 1000 / 60, frameCount: 60 },
    evidence: [evidence(60), evidence(30)],
  };
}

/** A two-condition set, ready unless a stimulus is swapped for a bad one. */
export function readyStimulusSet(
  stimuli: StimulusRecord[] = [readyStimulus(1), readyStimulus(2)],
): StimulusSet {
  const [a, b] = stimuli as [StimulusRecord, StimulusRecord];
  return {
    version: 1,
    id: 'drift-versus-drift',
    title: 'Two drifts',
    manipulated: 'Which seed the scene starts from',
    matched: [
      {
        dimension: 'flowMagnitude',
        tolerance: { kind: 'relative', value: 0.05 },
      },
    ],
    ceiling: { maxBrightness: 0.7 },
    stimuli,
    conditions: [
      {
        id: 'first',
        label: 'First',
        level: 'seed 1',
        stimuli: [stimulusRecordId(a)],
      },
      {
        id: 'second',
        label: 'Second',
        level: 'seed 2',
        stimuli: [stimulusRecordId(b)],
      },
    ],
  };
}

/**
 * A ready set with one condition per level, each presenting its own stimulus
 * (or, with `shared`, all presenting the same one), matched on `matched`.
 * Every stimulus drifts at the same speed, so every dimension matches.
 */
export function designedStimulusSet(
  levels: string[],
  matched: StimulusSet['matched'][number]['dimension'][],
  options: { shared?: boolean; manipulated?: string } = {},
): StimulusSet {
  const stimuli = options.shared
    ? [readyStimulus(1)]
    : levels.map((_, i) => readyStimulus(i + 1));
  return {
    version: 1,
    id: 'designed-set',
    title: 'A designed set',
    manipulated: options.manipulated ?? 'The design variable',
    matched: matched.map((dimension) => ({
      dimension,
      tolerance: { kind: 'relative', value: 0.05 },
    })),
    ceiling: { maxBrightness: 0.7 },
    stimuli,
    conditions: levels.map((level, i) => ({
      id: `c${i + 1}`,
      label: level,
      level,
      stimuli: [
        stimulusRecordId(stimuli[options.shared ? 0 : i] as StimulusRecord),
      ],
    })),
  };
}
