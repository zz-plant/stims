/**
 * The perceptual capture command's pure parts (#1791): its arguments, and the
 * record options it builds from a scene's pair of captures.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseArgs,
  toCharacterizeOptions,
} from '../../scripts/lab-perceptual-capture.ts';
import {
  characterizeCapture,
  parsePerceptualEvidence,
} from '../../src/js/core/perceptual-evidence.ts';
import type { PerceptualCapture } from '../../src/js/core/perceptual-metrics.ts';
import { sourceRevisionOf } from '../../src/js/milkdrop/experience-manifest.ts';

const SCENE = 'stims-liquid-light';

function drift(frames: number, fps: number, speed: number): PerceptualCapture {
  const width = 64;
  const height = 36;
  const out: Uint8ClampedArray[] = [];
  for (let f = 0; f < frames; f += 1) {
    const frame = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      const x = i % width;
      const v = Math.round(
        127.5 +
          127.5 * Math.sin(((x + (f * speed) / fps) / width) * Math.PI * 4),
      );
      frame.set([v, v, v, 255], i * 4);
    }
    out.push(frame);
  }
  return { width, height, deltaMs: 1000 / fps, frames: out };
}

describe('parseArgs', () => {
  test('defaults to the three reference scenes at 60 fps for 5 s', () => {
    const args = parseArgs([]);
    expect(args.ids).toEqual([
      'stims-liquid-light',
      'stims-harmonic-garden',
      'stims-living-geometry',
    ]);
    expect(args.captureFrames).toBe(300);
    expect(args.warmupFrames).toBe(90);
    expect(args.scale).toBe(4);
    expect(args.beatPulse).toBe(false);
    expect(args.out).toBe('perceptual-capture.json');
  });

  test('reads its flags', () => {
    const args = parseArgs([
      '--ids=a, b',
      '--fps=30',
      '--seconds=10',
      '--warmup=0',
      '--scale=1',
      '--beat-pulse',
      '--out=lab.json',
    ]);
    expect(args.ids).toEqual(['a', 'b']);
    expect(args.captureFrames).toBe(300);
    expect(args.warmupFrames).toBe(0);
    expect(args.scale).toBe(1);
    expect(args.beatPulse).toBe(true);
    expect(args.out).toBe('lab.json');
  });

  test('refuses values it cannot capture with', () => {
    expect(() => parseArgs(['--scale=2.5'])).toThrow();
    expect(() => parseArgs(['--scale=0'])).toThrow();
    expect(() => parseArgs(['--fps=0'])).toThrow();
    expect(() => parseArgs(['--warmup=-1'])).toThrow();
    expect(() => parseArgs(['--seconds=0.01'])).toThrow();
    expect(() => parseArgs(['--ids=,'])).toThrow();
  });
});

describe('toCharacterizeOptions', () => {
  const source = readFileSync(
    join(import.meta.dir, `../../public/milkdrop-presets/${SCENE}.milk`),
    'utf8',
  );

  test('names the bundled source revision and the audio that drove it', () => {
    const options = toCharacterizeOptions({
      presetId: SCENE,
      source,
      capture: drift(40, 30, 8),
      silentCapture: drift(40, 30, 0),
      args: parseArgs(['--beat-pulse']),
      measuredAt: '2026-12-03T12:00:00.000Z',
    });
    expect(options.subject).toEqual({
      presetId: SCENE,
      sourceRevision: sourceRevisionOf(source),
    });
    expect(options.scenario).toEqual({
      driver: 'audio',
      seed: 0,
      audio: 'synthetic-beats',
    });
    expect(options.renderer).toBe('webgl');
    expect(options.governor).toBe('off');
    expect(options.warmupSeconds).toBe(1.5);
  });

  test('says when frames were reduced, and makes a record that passes its check', () => {
    const base = {
      presetId: SCENE,
      source,
      capture: drift(40, 30, 8),
      silentCapture: drift(40, 30, 0),
      measuredAt: '2026-12-03T12:00:00.000Z',
    };
    const reduced = toCharacterizeOptions({ ...base, args: parseArgs([]) });
    expect(reduced.scenario.audio).toBe('synthetic');
    expect(reduced.limitations?.join(' ')).toContain(
      'reduced 4x in linear light to 64x36',
    );
    const full = toCharacterizeOptions({
      ...base,
      args: parseArgs(['--scale=1']),
    });
    expect(full.limitations).toEqual([]);

    const record = characterizeCapture(reduced);
    expect(record.limitations.join(' ')).not.toContain(
      'Audio dependence is unknown',
    );
    expect(record.metrics.audioDependence.status).toBe('measured');
    expect(parsePerceptualEvidence(JSON.parse(JSON.stringify(record))).ok).toBe(
      true,
    );
  });
});
