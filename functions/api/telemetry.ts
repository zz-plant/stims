// Cloudflare Pages Function: Ingests client performance & engine telemetry metrics
// POST /api/telemetry

import {
  FIELD_REPORT_NUMBER_FIELDS,
  isTelemetryEngineMajor,
  TELEMETRY_ARRIVALS,
  TELEMETRY_AUDIO_SOURCES,
  TELEMETRY_DEVICES,
  TELEMETRY_ENGINES,
  TELEMETRY_FLASH_GUARD_STATES,
  TELEMETRY_FLASH_SAMPLERS,
  TELEMETRY_FOLDS,
  TELEMETRY_GPU_CLASSES,
  TELEMETRY_NAVIGATION_TYPES,
  TELEMETRY_ORIENTATIONS,
  TELEMETRY_OS_FAMILIES,
  TELEMETRY_PAGES,
  TELEMETRY_QUALITY_STEPS,
  TELEMETRY_SURFACES,
  type TelemetryEvent,
} from '../../src/js/core/edge-contracts.ts';
import { methodGuard } from './_http.ts';

interface AnalyticsEngineDataset {
  writeDataPoint(point: {
    blobs?: string[];
    doubles?: number[];
    indexes?: string[];
  }): void;
}

interface Env {
  STIMS_TELEMETRY?: AnalyticsEngineDataset;
}

// Shared with the sender (src/js/core/services/crash-telemetry.ts) so the two
// halves of this endpoint cannot drift apart silently.
type TelemetryPayload = TelemetryEvent;

/** A known value, or '' — an unknown string never becomes a column value. */
function known(values: readonly string[], input: unknown): string {
  return typeof input === 'string' && values.includes(input) ? input : '';
}

/** A measurement, or 0: a bad value must not fail the whole write. */
function measured(input: unknown): number {
  return typeof input === 'number' && Number.isFinite(input) && input > 0
    ? input
    : 0;
}

/**
 * The event a visitor's opt-in field report arrives as. Only rows under this
 * name get the columns below; every other event keeps its 19 blobs and 11
 * doubles, so a stray field on another beacon is never stored.
 */
export const FIELD_REPORT_EVENT = 'field-report';

/** Upper bounds, so a public endpoint stores readings and not arbitrary numbers. */
const FIELD_REPORT_LIMITS: Record<
  (typeof FIELD_REPORT_NUMBER_FIELDS)[number],
  number
> = {
  fpsP5: 1000,
  fpsP50: 1000,
  heapMb: 65536,
  gpuTextures: 100000,
  deviceMemoryGb: 64,
  flashes: 100000,
  dimmedMs: 86400000,
  build: 0xfffffff,
  viewIndex: 1000,
};

function fieldReportColumns(data: TelemetryPayload): {
  blobs: string[];
  doubles: number[];
} {
  return {
    blobs: [known(TELEMETRY_GPU_CLASSES, data.gpuClass)],
    doubles: FIELD_REPORT_NUMBER_FIELDS.map((field) => {
      const value = measured(data[field]);
      return value <= FIELD_REPORT_LIMITS[field] ? value : 0;
    }),
  };
}

export async function onRequest(context: { request: Request; env: Env }) {
  const { request, env } = context;

  const rejected = methodGuard(request, 'POST');
  if (rejected) return rejected;

  try {
    const data = (await request.json()) as TelemetryPayload;

    if (!data.event) {
      return new Response(
        JSON.stringify({ error: 'event parameter is required.' }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    // Write to Cloudflare Workers Analytics Engine if configured
    if (env.STIMS_TELEMETRY) {
      const fieldReport =
        data.event === FIELD_REPORT_EVENT ? fieldReportColumns(data) : null;
      env.STIMS_TELEMETRY.writeDataPoint({
        blobs: [
          data.event.slice(0, 64),
          (data.renderer || 'unknown').slice(0, 16),
          (data.presetId || '').slice(0, 64),
          // A field report never carries error text or the visitor's country.
          fieldReport ? '' : (data.error || '').slice(0, 256),
          fieldReport ? '' : request.headers.get('cf-ipcountry') || 'XX',
          // Appended, never inserted: queries address blobs by position.
          known(TELEMETRY_ORIENTATIONS, data.orientation),
          known(TELEMETRY_DEVICES, data.device),
          known(TELEMETRY_AUDIO_SOURCES, data.audioSource),
          known(TELEMETRY_ARRIVALS, data.arrival),
          known(TELEMETRY_SURFACES, data.surface),
          known(TELEMETRY_OS_FAMILIES, data.os),
          known(TELEMETRY_ENGINES, data.engine),
          data.androidWebView === true ? 'webview' : '',
          known(TELEMETRY_QUALITY_STEPS, data.qualityStep),
          known(TELEMETRY_FLASH_GUARD_STATES, data.flashGuard),
          known(TELEMETRY_FLASH_SAMPLERS, data.flashSampler),
          known(TELEMETRY_FOLDS, data.fold),
          // Analytics Engine stores at most 20 blobs a row; these two make 19
          // (a field report adds the 20th below).
          known(TELEMETRY_NAVIGATION_TYPES, data.navigationType),
          known(TELEMETRY_PAGES, data.page),
          // blob20: the GPU class, on field reports only.
          ...(fieldReport?.blobs ?? []),
        ],
        doubles: [
          data.fps || 0,
          data.audioLatencyMs || 0,
          Date.now(),
          data.dwellMs || 0,
          // A double so queries can compare and sort it: casting a blob fails
          // the whole query on one value that is not a number.
          isTelemetryEngineMajor(data.engineMajor) ? data.engineMajor : 0,
          measured(data.simulationMs),
          measured(data.renderMs),
          measured(data.gpuMs),
          measured(data.cadenceMs),
          measured(data.renderScale),
          // On a vital-* row 0 is a reading (no layout shift), not a gap.
          measured(data.vitalValue),
          // double12-20, on field reports only, in FIELD_REPORT_NUMBER_FIELDS
          // order: fpsP5, fpsP50, heapMb, gpuTextures, deviceMemoryGb,
          // flashes, dimmedMs, build, viewIndex.
          ...(fieldReport?.doubles ?? []),
        ],
        indexes: [data.event.slice(0, 32)],
      });
    }

    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error:
          error instanceof Error ? error.message : 'Telemetry logging failed',
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  }
}
