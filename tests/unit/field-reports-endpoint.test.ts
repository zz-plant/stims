import { describe, expect, test } from 'bun:test';
import { onRequest } from '../../functions/api/telemetry.ts';
import {
  buildFieldReports,
  buildReports,
  formatFieldReportRow,
} from '../../scripts/telemetry-report.ts';
import {
  type TelemetryEvent,
  TelemetryEventSchema,
} from '../../src/js/core/edge-contracts.ts';

/**
 * Where an opt-in field report lands in the existing Analytics Engine
 * dataset, and the queries that read it back. Analytics Engine addresses
 * columns by position, so the layout here is the contract with
 * `bun run telemetry:report --field`.
 */

type DataPoint = { blobs?: string[]; doubles?: number[] };

async function post(body: Record<string, unknown>) {
  const points: DataPoint[] = [];
  await onRequest({
    request: new Request('https://toil.fyi/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-ipcountry': 'NZ' },
      body: JSON.stringify(body),
    }),
    env: { STIMS_TELEMETRY: { writeDataPoint: (point) => points.push(point) } },
  });
  return points[0];
}

const report: TelemetryEvent = {
  event: 'field-report',
  presetId: 'some-preset',
  renderer: 'webgl2',
  device: 'phone',
  fps: 55,
  fpsP5: 31.2,
  fpsP50: 58.8,
  heapMb: 182.4,
  gpuTextures: 14,
  deviceMemoryGb: 4,
  flashes: 3,
  dimmedMs: 1500,
  build: 0x8a97e9e,
  viewIndex: 6,
  gpuClass: 'adreno-mid',
};

describe('/api/telemetry for field reports', () => {
  test('appends the GPU class as blob20 and the readings as double12-20', async () => {
    const point = await post(report);
    expect(point?.blobs).toHaveLength(20);
    expect(point?.blobs?.[19]).toBe('adreno-mid');
    expect(point?.doubles).toHaveLength(20);
    expect(point?.doubles?.[0]).toBe(55);
    expect(point?.doubles?.slice(11)).toEqual([
      31.2, 58.8, 182.4, 14, 4, 3, 1500, 0x8a97e9e, 6,
    ]);
  });

  test("keeps neither the visitor's country nor any error text", async () => {
    const point = await post({ ...report, error: 'stack at file:///home/me' });
    expect(point?.blobs?.[3]).toBe('');
    expect(point?.blobs?.[4]).toBe('');
  });

  test('stores 0 for a reading out of range, and blank for an unknown GPU class', async () => {
    const point = await post({
      ...report,
      heapMb: 1e9,
      fpsP5: -3,
      viewIndex: 'six',
      gpuClass: 'NVIDIA GeForce RTX 4070',
    });
    expect(point?.blobs?.[19]).toBe('');
    expect(point?.doubles?.[11]).toBe(0);
    expect(point?.doubles?.[13]).toBe(0);
    expect(point?.doubles?.[19]).toBe(0);
  });

  test('every other event keeps its 19 blobs and 11 doubles', async () => {
    const point = await post({ ...report, event: 'preset-dwell' });
    expect(point?.blobs).toHaveLength(19);
    expect(point?.doubles).toHaveLength(11);
    expect(point?.blobs?.[4]).toBe('NZ');
  });
});

describe('the field report contract', () => {
  test('accepts the readings and only the coarse GPU classes', () => {
    expect(TelemetryEventSchema.parse(report)).toEqual(report);
    expect(() =>
      TelemetryEventSchema.parse({ event: 'x', gpuClass: 'Apple M2 Max' }),
    ).toThrow();
    expect(() =>
      TelemetryEventSchema.parse({ event: 'x', heapMb: '180' }),
    ).toThrow();
  });
});

describe('telemetry:report --field', () => {
  test('reads only field reports, from the columns the endpoint writes', () => {
    const reports = buildFieldReports(7);
    expect(reports.length).toBeGreaterThan(0);
    for (const { sql } of reports) {
      expect(sql).toContain("blob1 = 'field-report'");
    }
    const byDevice = reports.find((r) => r.title.includes('device and GPU'));
    expect(byDevice?.sql).toContain('blob20 AS gpu');
    expect(byDevice?.sql).toContain('quantileWeighted(0.5)(double12, 1)');
    const byViews = reports.find((r) => r.title.startsWith('Heap by'));
    expect(byViews?.sql).toContain('double20');
  });

  test('prints a build as the commit it came from', () => {
    expect(formatFieldReportRow({ build: 0x8a97e9e })).toEqual({
      build: '8a97e9e',
    });
    expect(formatFieldReportRow({ build: 0 })).toEqual({ build: 'unknown' });
    expect(formatFieldReportRow({ device: 'phone' })).toEqual({
      device: 'phone',
    });
  });

  test('the ordinary report reads the page from blob19, not the GPU class', () => {
    for (const { sql } of buildReports(7)) {
      expect(sql).not.toContain('blob20');
    }
  });
});
