/**
 * Queries the stims_telemetry Analytics Engine dataset via Cloudflare's SQL API
 * and prints aggregate usage reports.
 *
 * AE is otherwise write-only (see functions/api/telemetry.ts) — this is the
 * read half. `--days=<n>` sets the lookback window (default 7).
 */
// Requires CLOUDFLARE_API_TOKEN (Account Analytics:Read) and
// CLOUDFLARE_ACCOUNT_ID, the same env vars wrangler itself uses.
//
// Usage: bun run telemetry:report [--days=7] [--field]
//
// `--field` prints the opt-in field reports instead (event `field-report`,
// see src/js/core/services/field-reports.ts and docs/FIELD_REPORTS.md).

import { CLSThresholds, INPThresholds, LCPThresholds } from 'web-vitals';

const DATASET = 'stims_telemetry';

/**
 * The steps of the "Open one up" funnel (docs/PRODUCT_MOMENTS.md), in the
 * order a visitor walks them: audible start → editor opened → first edit
 * (three events since the 2026-10-09 split — the frozen guide-button
 * `growth-first-edit-applied`, plus the first typed code edit and the first
 * committed Tune control) → shared or saved. Exported so its test can pin
 * both the membership and the meaning of each step.
 */
export const OPEN_ONE_UP_FUNNEL_STEPS = [
  'growth-audio-started',
  'growth-editor-opened',
  'growth-first-code-edit-applied',
  'growth-first-tune-edit-applied',
  'growth-first-edit-applied',
  'growth-share-shared',
  'growth-share-copied',
  'growth-video-saved',
] as const;

// Falls back to the OAuth token `wrangler login` already stored, so
// `bun run telemetry:report` works out of the box for anyone who has
// authorized wrangler in this repo — no separate API token needed.
async function resolveCredentials(): Promise<{
  accountId: string;
  token: string;
} | null> {
  if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN) {
    return {
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      token: process.env.CLOUDFLARE_API_TOKEN,
    };
  }

  try {
    const configPath = `${process.env.HOME}/.wrangler/config/default.toml`;
    const toml = await Bun.file(configPath).text();
    const token = toml.match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];
    if (!token) return null;

    const whoami = await fetch(
      'https://api.cloudflare.com/client/v4/accounts',
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!whoami.ok) return null;
    const body = (await whoami.json()) as { result?: { id: string }[] };
    const accountId = body.result?.[0]?.id;
    if (!accountId) return null;

    return { accountId, token };
  } catch {
    return null;
  }
}

// blobs: [event, renderer, presetId, error, country,
//         orientation, device, audioSource,  (since 2026-10-06)
//         arrival,                           (since 2026-10-07)
//         surface,                           (since 2026-10-27)
//         os, engine, androidWebView,        (since 2026-11-03)
//         qualityStep, flashGuard, flashSampler,  (#1641)
//         fold,                              (since 2026-11-04)
//         navigationType, page,              (web-vitals)
//         gpuClass]                          (field-report rows only)
//         '' on rows and clients older than the field
// doubles: [fps, audioLatencyMs, timestamp, dwellMs,
//           engineMajor,  (since 2026-11-03; 0 when older or unknown)
//           simulationMs, renderMs, gpuMs, cadenceMs, renderScale,  (#1641;
//           0 when older or unmeasured)
//           vitalValue,
//           fpsP5, fpsP50, heapMb, gpuTextures, deviceMemoryGb, flashes,
//           dimmedMs, build, viewIndex]  (field-report rows only)
// indexes: [event]

interface Report {
  title: string;
  sql: string;
  columns: string[];
}

/**
 * UTC days whose rows are our own runs and not visitors. Automated browsers do
 * not post, but a WebView shell does not read as one: the Android capture
 * spike's runs on 2026-11-03 posted microphone starts from toil.fyi.
 */
export const EXCLUDED_DAYS = [
  { from: '2026-11-03 00:00:00', to: '2026-11-04 00:00:00' },
] as const;

/**
 * Which rows every report reads: the lookback window, less the excluded days.
 */
function reportWindow(days: number): string {
  const excluded = EXCLUDED_DAYS.map(
    ({ from, to }) =>
      `(timestamp < toDateTime('${from}') OR timestamp >= toDateTime('${to}'))`,
  );
  return [`timestamp > NOW() - INTERVAL '${days}' DAY`, ...excluded].join(
    ' AND ',
  );
}

// A preset left on screen in a hidden tab keeps counting, so one view can read
// 13 hours and the average says more about forgotten tabs than about anyone
// watching. Dwell reports lead with the median and keep the average beside it.
const DWELL_COLUMNS_SQL = `COUNT() AS views,
                   SUM(IF(blob1 = 'preset-skip', 1, 0)) AS skips,
                   quantileWeighted(0.5)(double4, 1) AS median_dwell_ms,
                   quantileWeighted(0.9)(double4, 1) AS p90_dwell_ms,
                   AVG(double4) AS avg_dwell_ms`;
const DWELL_COLUMNS = [
  'views',
  'skips',
  'median_dwell_ms',
  'p90_dwell_ms',
  'avg_dwell_ms',
];

/**
 * Rows carry no frame budget, so attribution reads them against 60 Hz, using
 * the controller's own thresholds: a cadence over 1.12x budget is slow, and
 * tracked work under 0.85x budget doesn't account for it. A 120 Hz device
 * falling to 90 fps therefore reads as on target. That's the loss this report
 * isn't for.
 */
const ATTRIBUTION_BUDGET_MS = 1000 / 60;
const SLOW_CADENCE_MS = (ATTRIBUTION_BUDGET_MS * 1.12).toFixed(2);
const TRACKED_WORK_MS = (ATTRIBUTION_BUDGET_MS * 0.85).toFixed(2);
// GPU time overlaps the CPU's render time, so the larger of the two counts.
const RENDER_SIDE_SQL = 'IF(double8 > double7, double8, double7)';
const TRACKED_WORK_SQL = `(double6 + ${RENDER_SIDE_SQL})`;
const isSlowRow = `double9 > ${SLOW_CADENCE_MS}`;
const isUnattributed = `${isSlowRow} AND ${TRACKED_WORK_SQL} < ${TRACKED_WORK_MS}`;
const isTrackedSlow = `${isSlowRow} AND ${TRACKED_WORK_SQL} >= ${TRACKED_WORK_MS}`;
const SLOW_FRAME_STATE_COLUMNS = [
  'on_target',
  'simulation_bound',
  'render_or_gpu_bound',
  'unattributed',
];

/**
 * The upper bound of "good" for each vital, taken from the library that
 * measures them so the report and the beacon cannot disagree.
 */
export const GOOD_VITAL_THRESHOLDS = {
  'vital-lcp': LCPThresholds[0],
  'vital-inp': INPThresholds[0],
  'vital-cls': CLSThresholds[0],
} as const;
const GOOD_VITAL_SQL = `IF(blob1 = 'vital-lcp', ${GOOD_VITAL_THRESHOLDS['vital-lcp']}, IF(blob1 = 'vital-inp', ${GOOD_VITAL_THRESHOLDS['vital-inp']}, ${GOOD_VITAL_THRESHOLDS['vital-cls']}))`;

/** The reports `main` prints, parameterized by the lookback window. */
export function buildReports(days: number): Report[] {
  const inWindow = reportWindow(days);
  return [
    {
      title: `Events by type (last ${days}d)`,
      sql: `SELECT blob1 AS event, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow}
            GROUP BY blob1 ORDER BY count DESC LIMIT 20`,
      columns: ['event', 'count'],
    },
    {
      title: `Presets with the most errors (last ${days}d)`,
      sql: `SELECT blob3 AS presetId, blob4 AS error, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow} AND blob1 = 'error' AND blob3 != ''
            GROUP BY blob3, blob4 ORDER BY count DESC LIMIT 20`,
      columns: ['presetId', 'error', 'count'],
    },
    {
      title: `Renderer split (last ${days}d)`,
      sql: `SELECT blob2 AS renderer, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow}
            GROUP BY blob2 ORDER BY count DESC`,
      columns: ['renderer', 'count'],
    },
    {
      title: `FPS range by renderer (last ${days}d)`,
      sql: `SELECT blob2 AS renderer,
                   COUNT() AS samples,
                   MIN(double1) AS min_fps,
                   quantileWeighted(0.5)(double1, 1) AS median_fps,
                   AVG(double1) AS avg_fps,
                   MAX(double1) AS max_fps
            FROM ${DATASET}
            WHERE ${inWindow} AND double1 > 0
            GROUP BY blob2 ORDER BY samples DESC`,
      columns: [
        'renderer',
        'samples',
        'min_fps',
        'median_fps',
        'avg_fps',
        'max_fps',
      ],
    },
    {
      // Engagement per preset: views vs quick skips and average dwell.
      // To feed curation, save these rows as JSON at
      // scratch/preset-engagement.json and re-run `bun run catalog:score`.
      title: `Preset engagement (last ${days}d)`,
      sql: `SELECT blob3 AS presetId,
                   COUNT() AS events,
                   SUM(IF(blob1 = 'preset-skip', 1, 0)) AS skips,
                   quantileWeighted(0.5)(double4, 1) AS median_dwell_ms,
                   AVG(double4) AS avg_dwell_ms
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('preset-dwell', 'preset-skip')
              AND blob3 != ''
            GROUP BY blob3 ORDER BY events DESC LIMIT 100`,
      columns: [
        'presetId',
        'events',
        'skips',
        'median_dwell_ms',
        'avg_dwell_ms',
      ],
    },
    {
      // Substitutions (noteSubstitution, preset-telemetry.ts, added 2026-08-18):
      // the app showed something other than what was asked for — a fallback
      // preset replaced a deep link, the renderer fell back to WebGL, or a
      // requested preset failed outright. These are invisible to visitors
      // (no error surfaces beyond a transient toast), so this is the only
      // signal for how often a Google-search or shared-link arrival gets a
      // different experience than the one that was promised.
      title: `Substitutions by kind (last ${days}d)`,
      sql: `SELECT blob1 AS event, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow} AND blob1 LIKE 'substitution-%'
            GROUP BY blob1 ORDER BY count DESC`,
      columns: ['event', 'count'],
    },
    {
      title: `Substitution detail, most frequent (last ${days}d)`,
      sql: `SELECT blob1 AS event, blob4 AS detail, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow} AND blob1 LIKE 'substitution-%'
            GROUP BY blob1, blob4 ORDER BY count DESC LIMIT 30`,
      columns: ['event', 'detail', 'count'],
    },
    {
      // Shader-text execution (noteShaderExecution, preset-telemetry.ts,
      // added 2026-08-22). 'direct' means the backend ran the preset's shader
      // text as authored; 'translated'/'unsupported' mean it ran a
      // uniform-only approximation instead — a plausible frame that is not
      // the preset. Only shader-bearing presets are counted, so
      // translated/(direct+translated+unsupported) is the approximation rate.
      title: `Shader-text execution by backend (last ${days}d)`,
      sql: `SELECT blob1 AS event, blob2 AS renderer, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow} AND blob1 LIKE 'shader-exec-%'
            GROUP BY blob1, blob2 ORDER BY count DESC`,
      columns: ['event', 'renderer', 'count'],
    },
    {
      // Sessions on a half-folded screen, the one state a hinge can be seen
      // in: a foldable held flat reports one segment, like any other device.
      // Sizes the audience for docs/guides/FOLDABLE_WEB.md's layouts.
      title: `Audible starts on a half-folded screen (last ${days}d)`,
      sql: `SELECT blob17 AS fold, blob7 AS device, COUNT() AS count
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 = 'growth-audio-started' AND blob17 != ''
            GROUP BY blob17, blob7 ORDER BY count DESC`,
      columns: ['fold', 'device', 'count'],
    },
    {
      // Which moment visitors are in (docs/PRODUCT_MOMENTS.md). An audible
      // start is the session proxy, so this is sessions by screen and source.
      // Rows before 2026-10-06 carry '' for all three and are left out.
      title: `Audible starts by screen and audio source (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob6 AS orientation, blob8 AS audio,
                   COUNT() AS count
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 = 'growth-audio-started' AND blob7 != ''
            GROUP BY blob7, blob6, blob8 ORDER BY count DESC`,
      columns: ['device', 'orientation', 'audio', 'count'],
    },
    {
      // How many visitors each platform build could reach (added 2026-11-03).
      // Earlier rows carry '' and are left out, so a share read from this
      // report covers only the days since the field shipped. Android microphone
      // starts are the source an APK would replace: the figure that reopens the
      // 2026-11-04 APK decision (docs/PRODUCT_MOMENTS.md).
      title: `Audible starts by OS, device and audio source (last ${days}d)`,
      sql: `SELECT blob11 AS os, blob7 AS device, blob8 AS audio,
                   COUNT() AS count
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 = 'growth-audio-started' AND blob11 != ''
            GROUP BY blob11, blob7, blob8 ORDER BY count DESC`,
      columns: ['os', 'device', 'audio', 'count'],
    },
    {
      // How far back engine support has to reach. Newest first within each
      // engine, so Chromium before 118 is the tail of the chromium rows. A
      // major of 0 means the user agent named none. `webview` marks an Android
      // WebView, which updates apart from the browser beside it.
      title: `Audible starts by engine major version (last ${days}d)`,
      sql: `SELECT blob12 AS engine, double5 AS major, blob13 AS webview,
                   COUNT() AS count
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 = 'growth-audio-started' AND blob12 != ''
            GROUP BY blob12, double5, blob13 ORDER BY engine, major DESC`,
      columns: ['engine', 'major', 'webview', 'count'],
    },
    {
      // The "Open one up" funnel (docs/PRODUCT_MOMENTS.md): audible start,
      // editor opened, first edit — three events since the 2026-10-09
      // split (the guide button's frozen `growth-first-edit-applied`, plus
      // the first code edit and the first Tune edit) — then shared or
      // saved. Grouped by device so phones and desktops are not averaged
      // together. Rows from before the context fields existed are left
      // out, as above. AE cannot type a blob no row has yet unless the
      // query filters on it, and it rejects ORDER BY on the raw blob,
      // hence the alias.
      title: `Open one up funnel by device (last ${days}d)`,
      sql: `SELECT blob1 AS step, blob7 AS device, COUNT() AS count
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN (${OPEN_ONE_UP_FUNNEL_STEPS.map((step) => `'${step}'`).join(', ')})
              AND blob7 != ''
            GROUP BY blob1, blob7 ORDER BY device, count DESC`,
      columns: ['step', 'device', 'count'],
    },
    {
      // Where visits come from and how far each kind gets: landings (one per
      // page load, split by whether a deep link named a preset), audible
      // starts, and preset views. `arrival` is a class of the referrer's host
      // (search, assistant, social, internal, other, none); rows before it
      // existed carry '' and are left out, as above.
      title: `Arrivals and how far they get (last ${days}d)`,
      sql: `SELECT blob9 AS arrival, blob1 AS step,
                   IF(blob3 != '', 'preset link', 'no preset') AS landing,
                   COUNT() AS count,
                   quantileWeighted(0.5)(double4, 1) AS median_dwell_ms,
                   AVG(double4) AS avg_dwell_ms
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('growth-landing', 'growth-audio-started',
                            'preset-dwell', 'preset-skip')
              AND blob9 != ''
            GROUP BY blob9, blob1, landing ORDER BY arrival, step`,
      columns: [
        'arrival',
        'step',
        'landing',
        'count',
        'median_dwell_ms',
        'avg_dwell_ms',
      ],
    },
    {
      // Which actions visitors run and from where (action-telemetry.ts,
      // added 2026-10-27): `action:<id>` once per action and surface per page
      // load, so a count is page loads that used that route, not presses.
      // An action that never appears is one nobody reached; one that appears
      // only from `palette` or `key` has no visible route anyone used. The
      // surface blob is filtered on so AE can type it before rows exist.
      title: `Actions by surface, page loads (last ${days}d)`,
      sql: `SELECT blob1 AS action, blob10 AS surface, blob7 AS device,
                   COUNT() AS loads
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 LIKE 'action:%' AND blob10 != ''
            GROUP BY blob1, blob10, blob7 ORDER BY loads DESC LIMIT 200`,
      columns: ['action', 'surface', 'device', 'loads'],
    },
    {
      title: `Dwell and frame rate by screen (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob6 AS orientation, blob2 AS renderer,
                   ${DWELL_COLUMNS_SQL},
                   SUM(double1) / SUM(IF(double1 > 0, 1, 0)) AS avg_fps
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('preset-dwell', 'preset-skip') AND blob7 != ''
            GROUP BY blob7, blob6, blob2 ORDER BY views DESC`,
      columns: [
        'device',
        'orientation',
        'renderer',
        ...DWELL_COLUMNS,
        'avg_fps',
      ],
    },
    {
      // A view is one preset on screen, not one visitor: a visitor flipping
      // presets sends a row per flip, so a few of them can fill a row here.
      title: `Dwell by screen and audio source (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob6 AS orientation, blob8 AS audio,
                   ${DWELL_COLUMNS_SQL}
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('preset-dwell', 'preset-skip') AND blob7 != ''
            GROUP BY blob7, blob6, blob8 ORDER BY device, orientation, views DESC`,
      columns: ['device', 'orientation', 'audio', ...DWELL_COLUMNS],
    },
    {
      // `arrival` is '' on rows from before it existed, left out as above.
      title: `Dwell by screen and arrival (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob6 AS orientation, blob9 AS arrival,
                   ${DWELL_COLUMNS_SQL}
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('preset-dwell', 'preset-skip') AND blob7 != ''
              AND blob9 != ''
            GROUP BY blob7, blob6, blob9 ORDER BY device, orientation, views DESC`,
      columns: ['device', 'orientation', 'arrival', ...DWELL_COLUMNS],
    },
    {
      // Why slow rows are slow (#1641). `unattributed` is a late frame whose
      // tracked work doesn't explain it: compositor, flash sampling, or a
      // display or browser cap. Filtering on double9 leaves out older rows and
      // power-saver caps, which report no cadence. Each share is of `rows`.
      title: `Slow-frame attribution by device and renderer (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob2 AS renderer,
                   COUNT() AS rows,
                   SUM(IF(double9 <= ${SLOW_CADENCE_MS}, 1, 0)) / COUNT() AS on_target,
                   SUM(IF(${isTrackedSlow} AND double6 >= ${RENDER_SIDE_SQL}, 1, 0)) / COUNT() AS simulation_bound,
                   SUM(IF(${isTrackedSlow} AND double6 < ${RENDER_SIDE_SQL}, 1, 0)) / COUNT() AS render_or_gpu_bound,
                   SUM(IF(${isUnattributed}, 1, 0)) / COUNT() AS unattributed
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 = 'preset-dwell' AND blob7 != '' AND double9 > 0
            GROUP BY blob7, blob2 ORDER BY device, rows DESC`,
      columns: ['device', 'renderer', 'rows', ...SLOW_FRAME_STATE_COLUMNS],
    },
    {
      // Whether the unattributed rows go with Reduce flashing or its fallback.
      title: `Slow rows by flash guard state (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob15 AS flash_guard, blob16 AS sampler,
                   COUNT() AS rows,
                   SUM(IF(${isSlowRow}, 1, 0)) / COUNT() AS slow,
                   SUM(IF(${isUnattributed}, 1, 0)) / COUNT() AS unattributed
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 = 'preset-dwell' AND blob15 != '' AND double9 > 0
            GROUP BY blob7, blob15, blob16 ORDER BY device, rows DESC`,
      columns: [
        'device',
        'flash_guard',
        'sampler',
        'rows',
        'slow',
        'unattributed',
      ],
    },
    {
      // Google's assessment: a page passes a vital when its 75th percentile
      // is within the "good" threshold. `good` is the share of rows that are.
      // `page` is the landing page class; '' is a row from before it existed.
      title: `Core Web Vitals by page and device (last ${days}d)`,
      sql: `SELECT blob1 AS metric, blob19 AS page, blob7 AS device,
                   COUNT() AS samples,
                   quantileWeighted(0.75)(double11, 1) AS p75,
                   SUM(IF(double11 <= ${GOOD_VITAL_SQL}, 1, 0)) / COUNT() AS good
            FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('vital-lcp', 'vital-inp', 'vital-cls')
            GROUP BY blob1, blob19, blob7 ORDER BY metric, page, samples DESC`,
      columns: ['metric', 'page', 'device', 'samples', 'p75', 'good'],
    },
    {
      title: `Presets most often approximated (last ${days}d)`,
      sql: `SELECT blob3 AS presetId, blob2 AS renderer, COUNT() AS count FROM ${DATASET}
            WHERE ${inWindow}
              AND blob1 IN ('shader-exec-translated', 'shader-exec-unsupported')
              AND blob3 != ''
            GROUP BY blob3, blob2 ORDER BY count DESC LIMIT 30`,
      columns: ['presetId', 'renderer', 'count'],
    },
  ];
}

/**
 * The opt-in field reports (`--field`). Percentile columns are medians across
 * reports: `p5_fps` is the typical view's slowest-5% frame rate. A build is
 * the deploy commit's first seven hex digits, stored as a number in double19;
 * `formatFieldReportRow` turns it back into hex.
 */
export function buildFieldReports(days: number): Report[] {
  const inWindow = `${reportWindow(days)} AND blob1 = 'field-report'`;
  const perfColumns = `COUNT() AS reports,
                   quantileWeighted(0.5)(double1, 1) AS median_fps,
                   quantileWeighted(0.5)(double12, 1) AS p5_fps,
                   quantileWeighted(0.5)(double14, 1) AS median_heap_mb,
                   MAX(double14) AS max_heap_mb,
                   quantileWeighted(0.5)(double15, 1) AS median_textures,
                   SUM(double17) AS flashes,
                   SUM(double18) / 1000 AS dimmed_s`;
  const perf = [
    'reports',
    'median_fps',
    'p5_fps',
    'median_heap_mb',
    'max_heap_mb',
    'median_textures',
    'flashes',
    'dimmed_s',
  ];
  return [
    {
      title: `Field reports by build (last ${days}d)`,
      sql: `SELECT double19 AS build, ${perfColumns} FROM ${DATASET}
            WHERE ${inWindow}
            GROUP BY double19 ORDER BY MAX(timestamp) DESC LIMIT 10`,
      columns: ['build', ...perf],
    },
    {
      title: `Field reports by device and GPU (last ${days}d)`,
      sql: `SELECT blob7 AS device, blob20 AS gpu, blob2 AS renderer,
                   ${perfColumns} FROM ${DATASET}
            WHERE ${inWindow}
            GROUP BY blob7, blob20, blob2 ORDER BY reports DESC LIMIT 30`,
      columns: ['device', 'gpu', 'renderer', ...perf],
    },
    {
      // Heap that keeps climbing with each preset watched is a leak; heap
      // that levels off is a cache doing its job.
      title: `Heap by presets watched in one visit (last ${days}d)`,
      sql: `SELECT IF(double20 <= 1, '1', IF(double20 <= 5, '2-5', IF(double20 <= 15, '6-15', '16+'))) AS views,
                   COUNT() AS reports,
                   quantileWeighted(0.5)(double14, 1) AS median_heap_mb,
                   quantileWeighted(0.9)(double14, 1) AS p90_heap_mb,
                   quantileWeighted(0.5)(double15, 1) AS median_textures
            FROM ${DATASET}
            WHERE ${inWindow} AND double14 > 0
            GROUP BY views ORDER BY views`,
      columns: [
        'views',
        'reports',
        'median_heap_mb',
        'p90_heap_mb',
        'median_textures',
      ],
    },
    {
      title: `Slowest presets on real devices (last ${days}d, 3+ reports)`,
      sql: `SELECT blob3 AS presetId, blob7 AS device, ${perfColumns} FROM ${DATASET}
            WHERE ${inWindow} AND blob3 != ''
            GROUP BY blob3, blob7 HAVING reports >= 3
            ORDER BY p5_fps ASC LIMIT 20`,
      columns: ['presetId', 'device', ...perf],
    },
    {
      title: `Presets that flashed through the guard (last ${days}d)`,
      sql: `SELECT blob3 AS presetId, blob15 AS flash_guard, ${perfColumns} FROM ${DATASET}
            WHERE ${inWindow} AND double17 > 0
            GROUP BY blob3, blob15 ORDER BY flashes DESC LIMIT 20`,
      columns: ['presetId', 'flash_guard', ...perf],
    },
  ];
}

/** A build number back to the seven hex digits `git log --oneline` prints. */
export function formatFieldReportRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  if (!('build' in row)) return row;
  const build = Number(row.build);
  return {
    ...row,
    build:
      Number.isFinite(build) && build > 0
        ? build.toString(16).padStart(7, '0')
        : 'unknown',
  };
}

function printTable(columns: string[], rows: Record<string, unknown>[]) {
  if (rows.length === 0) {
    console.log('  (no rows)');
    return;
  }
  const widths = columns.map((c) =>
    Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)),
  );
  const line = (cells: string[]) =>
    cells.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(`  ${line(columns)}`);
  console.log(`  ${line(widths.map((w) => '-'.repeat(w)))}`);
  for (const row of rows) {
    console.log(`  ${line(columns.map((c) => String(row[c] ?? '')))}`);
  }
}

async function runQuery(
  sql: string,
  creds: { accountId: string; token: string },
): Promise<Record<string, unknown>[]> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/analytics_engine/sql`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'text/plain',
      },
      body: sql,
    },
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`AE SQL API ${res.status}: ${body.slice(0, 500)}`);
  }

  const json = (await res.json()) as { data?: Record<string, unknown>[] };
  return json.data ?? [];
}

async function main() {
  const creds = await resolveCredentials();
  if (!creds) {
    console.error(
      'No usable Cloudflare credentials found.\n' +
        'Either run `bunx wrangler login`, or set CLOUDFLARE_ACCOUNT_ID and ' +
        'CLOUDFLARE_API_TOKEN (needs Account Analytics:Read permission).',
    );
    process.exit(1);
  }

  const daysArg = process.argv.find((a) => a.startsWith('--days='));
  const days = daysArg ? Number(daysArg.split('=')[1]) : 7;

  const field = process.argv.includes('--field');
  for (const report of field ? buildFieldReports(days) : buildReports(days)) {
    console.log(`\n${report.title}`);
    try {
      const rows = await runQuery(report.sql, creds);
      printTable(report.columns, field ? rows.map(formatFieldReportRow) : rows);
    } catch (err) {
      console.log(
        `  query failed: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

// Run when invoked as the `telemetry:report` script, not when a test imports
// the report definitions.
if (import.meta.main) {
  await main();
}
