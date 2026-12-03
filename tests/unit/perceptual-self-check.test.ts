/**
 * The perceptual self-check page's pure parts (#1791): the URL that boots a
 * scene with the render hook, the run length its address may ask for, the
 * reduction that keeps grids the same size across screens, and the table's
 * summary of a record.
 */
import { describe, expect, test } from 'bun:test';
import { reductionFactorFor } from '../../src/js/core/perceptual-capture.ts';
import type { PerceptualEvidenceRecord } from '../../src/js/core/perceptual-evidence.ts';
import {
  SELF_CHECK_SETTINGS,
  sceneUrl,
  secondsFromQuery,
  summarizeRecord,
} from '../../src/js/selfcheck/perceptual-self-check.ts';

describe('sceneUrl', () => {
  test('boots the scene with the render hook on WebGL', () => {
    const params = new URLSearchParams(
      sceneUrl('stims-liquid-light').split('?')[1],
    );
    expect(sceneUrl('x').startsWith('/?')).toBe(true);
    expect(params.get('preset')).toBe('stims-liquid-light');
    expect(params.get('agent')).toBe('true');
    expect(params.get('renderer')).toBe('webgl');
    expect(params.get('lockQualityStep')).toBe('0');
  });
});

describe('secondsFromQuery', () => {
  test("keeps the capture command's 5 s unless asked, within 1 to 30", () => {
    expect(SELF_CHECK_SETTINGS.seconds).toBe(5);
    expect(secondsFromQuery('')).toBe(5);
    expect(secondsFromQuery('?seconds=2')).toBe(2);
    expect(secondsFromQuery('?seconds=30')).toBe(30);
    expect(secondsFromQuery('?seconds=0.5')).toBe(5);
    expect(secondsFromQuery('?seconds=31')).toBe(5);
    expect(secondsFromQuery('?seconds=abc')).toBe(5);
  });
});

describe('reductionFactorFor', () => {
  test("matches the command's 4x on the cloud render and scales with density", () => {
    expect(reductionFactorFor(1200, SELF_CHECK_SETTINGS.targetWidth)).toBe(4);
    // A phone at 3x density draws three times the pixels across.
    expect(reductionFactorFor(3600, 300)).toBe(12);
    expect(reductionFactorFor(1299, 300)).toBe(4);
    expect(reductionFactorFor(200, 300)).toBe(1);
    expect(() => reductionFactorFor(0, 300)).toThrow();
    expect(() => reductionFactorFor(1200, 0)).toThrow();
  });
});

describe('summarizeRecord', () => {
  test('shows measured values to three places and names unknown ones', () => {
    const record = {
      subject: { presetId: 'stims-liquid-light', sourceRevision: 'r' },
      flash: { riskLevel: 'none' },
      capture: { analysisGrid: { width: 64, height: 36 } },
      metrics: {
        meanLuminance: { status: 'measured', value: 0.02541, uncertainty: 0 },
        flowMagnitude: { status: 'measured', value: 0.0083, uncertainty: 0 },
        audioDependence: { status: 'unknown', reason: 'no silent pass' },
      },
    } as unknown as PerceptualEvidenceRecord;
    expect(summarizeRecord(record)).toEqual({
      presetId: 'stims-liquid-light',
      flash: 'none',
      meanLuminance: '0.025',
      flowMagnitude: '0.008',
      audioDependence: 'unknown',
      grid: '64x36',
    });
  });
});
