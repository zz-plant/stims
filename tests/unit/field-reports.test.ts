import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setGpuNameForTests } from '../../src/js/core/gpu-name.ts';
import {
  buildFieldReport,
  classifyFieldReportGpu,
  frameRatePercentiles,
  isFieldReportsEnabled,
  MAX_FIELD_REPORTS_PER_SESSION,
  noteFieldReportFlashDecision,
  noteFieldReportFrame,
  parseBuildCommit,
  readRendererTextures,
  resetFieldReportsForTests,
  resetFieldReportView,
  setFieldReportsEnabled,
  setFieldReportTexturesProbe,
} from '../../src/js/core/services/field-reports.ts';
import {
  notePresetFrame,
  notePresetShown,
} from '../../src/js/core/services/preset-telemetry.ts';

/**
 * Field reports are opt-in: nothing in this file may send a report unless
 * the test turned reports on first. The beacon tests stand up the same
 * location + sendBeacon pair as preset-telemetry-beacons.test.ts.
 */

type Beacon = { url: string; body: Record<string, unknown> };

const pending: Promise<void>[] = [];
const flush = async () => {
  await Promise.all(pending.splice(0, pending.length));
};

let beacons: Beacon[] = [];
let store: Map<string, string>;
const saved: Record<string, PropertyDescriptor | undefined> = {};

function stub(name: string, value: unknown) {
  saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
}

beforeEach(() => {
  beacons = [];
  store = new Map();
  stub('location', { hostname: 'toil.fyi', origin: 'https://toil.fyi' });
  stub('navigator', {
    deviceMemory: 4,
    sendBeacon: (url: string, blob: Blob) => {
      pending.push(
        blob.text().then((text) => {
          beacons.push({ url, body: JSON.parse(text) });
        }),
      );
      return true;
    },
  });
  stub('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  // No network in unit tests: the build stays unknown unless a test says so.
  stub('fetch', undefined);
  setGpuNameForTests('ANGLE (Intel, Intel(R) UHD Graphics 620, D3D11)');
  resetFieldReportsForTests();
});

afterEach(() => {
  for (const [name, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  setGpuNameForTests(undefined);
  resetFieldReportsForTests();
});

/** Shows a preset, renders `seconds` of frames `gapMs` apart, leaves it. */
async function watch(presetId: string, seconds: number, gapMs = 1000 / 60) {
  notePresetShown(presetId, 'webgl');
  const frames = Math.round((seconds * 1000) / gapMs);
  for (let frame = 0; frame < frames; frame += 1) notePresetFrame(gapMs);
  notePresetShown(`after-${presetId}`, 'webgl');
  await flush();
}

const fieldReports = () =>
  beacons.filter((beacon) => beacon.body.event === 'field-report');

describe('the field report preference', () => {
  test('is off until the visitor turns it on', () => {
    expect(isFieldReportsEnabled()).toBe(false);
    setFieldReportsEnabled(true);
    expect(isFieldReportsEnabled()).toBe(true);
    expect(store.get('stims:field-reports')).toBe('on');
  });

  test('turning it off forgets the choice', () => {
    setFieldReportsEnabled(true);
    setFieldReportsEnabled(false);
    expect(store.has('stims:field-reports')).toBe(false);
    expect(isFieldReportsEnabled()).toBe(false);
  });

  test('a saved choice is read back on the next visit', () => {
    store.set('stims:field-reports', 'on');
    expect(isFieldReportsEnabled()).toBe(true);
  });
});

describe('field report beacons', () => {
  test('sends nothing while reports are off', async () => {
    await watch('off-preset', 10);
    expect(fieldReports()).toEqual([]);
    // The ordinary anonymous dwell beacon still goes, as it did before.
    expect(beacons.some((b) => b.body.presetId === 'off-preset')).toBe(true);
  });

  test('sends one report per preset watched once turned on', async () => {
    setFieldReportsEnabled(true);
    await watch('on-preset', 10);
    const reports = fieldReports();
    expect(reports).toHaveLength(1);
    expect(reports[0]?.url).toBe('https://toil.fyi/api/telemetry');
    expect(reports[0]?.body).toMatchObject({
      event: 'field-report',
      presetId: 'on-preset',
      renderer: 'webgl2',
      fpsP5: 58.8,
      fpsP50: 58.8,
      flashes: 0,
      dimmedMs: 0,
      deviceMemoryGb: 4,
      gpuClass: 'intel-mid',
    });
    expect(reports[0]?.body.viewIndex).toBeGreaterThan(0);
  });

  test('says nothing that names the visitor or the GPU model', async () => {
    setFieldReportsEnabled(true);
    await watch('quiet-preset', 6);
    const body = fieldReports()[0]?.body ?? {};
    expect(body).not.toHaveProperty('dwellMs');
    expect(body).not.toHaveProperty('error');
    expect(JSON.stringify(body)).not.toContain('UHD');
    for (const key of Object.keys(body)) {
      expect([
        'event',
        'presetId',
        'renderer',
        'fps',
        'arrival',
        'audioSource',
        'device',
        'engine',
        'engineMajor',
        'orientation',
        'os',
        'surface',
        'fold',
        'androidWebView',
        'flashGuard',
        'flashSampler',
        'fpsP5',
        'fpsP50',
        'flashes',
        'dimmedMs',
        'viewIndex',
        'gpuClass',
        'heapMb',
        'gpuTextures',
        'deviceMemoryGb',
        'build',
      ]).toContain(key);
    }
  });

  test('skips a preset shown for under five seconds of frames', async () => {
    setFieldReportsEnabled(true);
    await watch('brief-preset', 3);
    expect(fieldReports()).toEqual([]);
  });

  test('stops after the per-visit cap', async () => {
    setFieldReportsEnabled(true);
    for (let view = 0; view < MAX_FIELD_REPORTS_PER_SESSION + 3; view += 1) {
      await watch(`capped-${view}`, 6);
    }
    expect(fieldReports()).toHaveLength(MAX_FIELD_REPORTS_PER_SESSION);
  });

  test('carries the renderer texture count when the runtime offers one', async () => {
    setFieldReportsEnabled(true);
    setFieldReportTexturesProbe(() => 12);
    await watch('textured-preset', 6);
    expect(fieldReports()[0]?.body.gpuTextures).toBe(12);
  });
});

describe('what a view measures', () => {
  test('the slow percentile follows the slowest frames, not the average', () => {
    const gaps = new Uint32Array(251);
    gaps[16] = 90;
    gaps[50] = 10;
    expect(frameRatePercentiles(gaps, 100)).toEqual({
      fpsP5: 20,
      fpsP50: 62.5,
    });
    expect(frameRatePercentiles(gaps, 0)).toEqual({});
  });

  test('counts flashes and the time the guard held the picture down', () => {
    setFieldReportsEnabled(true);
    resetFieldReportView();
    for (let frame = 0; frame < 400; frame += 1) noteFieldReportFrame(16);
    noteFieldReportFlashDecision({ flashed: true, engaged: true }, 1000);
    noteFieldReportFlashDecision({ flashed: false, engaged: true }, 1250);
    noteFieldReportFlashDecision({ flashed: true, engaged: false }, 1500);
    // A long gap is a hidden tab: counted only up to a second.
    noteFieldReportFlashDecision({ flashed: false, engaged: true }, 2000);
    noteFieldReportFlashDecision({ flashed: false, engaged: false }, 9000);
    const report = buildFieldReport({ event: 'preset-dwell', dwellMs: 7000 });
    expect(report).toMatchObject({ flashes: 2, dimmedMs: 1500 });
  });

  test('measures nothing while reports are off', () => {
    resetFieldReportView();
    for (let frame = 0; frame < 400; frame += 1) noteFieldReportFrame(16);
    noteFieldReportFlashDecision({ flashed: true, engaged: true }, 1000);
    setFieldReportsEnabled(true);
    expect(buildFieldReport({ event: 'preset-dwell' })).toBeNull();
  });
});

describe('coarse device facts', () => {
  test('a GPU name becomes only its maker and weak-GPU tier', () => {
    expect(classifyFieldReportGpu('Apple M2')).toBe('apple');
    expect(classifyFieldReportGpu('Adreno (TM) 506')).toBe('adreno-low');
    expect(classifyFieldReportGpu('Mali-G57 MC2')).toBe('mali-mid');
    expect(
      classifyFieldReportGpu('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)'),
    ).toBe('nvidia');
    expect(classifyFieldReportGpu('Google SwiftShader')).toBe('software-low');
    expect(classifyFieldReportGpu('Some New Chip 9')).toBe('other');
    expect(classifyFieldReportGpu(null)).toBe('unknown');
  });

  test('a deploy commit becomes a number the report turns back into hex', () => {
    expect(parseBuildCommit('8a97e9e1234')).toBe(0x8a97e9e);
    expect(parseBuildCommit('not-a-sha')).toBeUndefined();
    expect(parseBuildCommit(42)).toBeUndefined();
  });

  test('reads the texture count three keeps on its renderers', () => {
    expect(readRendererTextures({ info: { memory: { textures: 7 } } })).toBe(7);
    expect(readRendererTextures(null)).toBeUndefined();
  });
});
