/**
 * Perceptual evidence records (#1791): what a lab capture of one scene
 * measured, under exactly which conditions, and what it could not measure.
 *
 * The record is versioned separately from the experience manifest and from
 * the catalog. It names the scene by its source revision, the scenario
 * (driver, seed, audio), the capture (renderer, viewport, frame rate,
 * warm-up, duration) and the metric algorithm, so two records can be
 * compared only when they were measured the same way.
 *
 * Every dimension is either measured, with a split-half uncertainty, or
 * `unknown` with a reason. Nothing turns unknown into 0: a flat frame has
 * no symmetry to measure, which is not the same as being asymmetric.
 *
 * Flash evidence is flash-guard's analysis and flash-guard's classification
 * (the same bands as the catalog filter and the live governor). A capture
 * taken with the live governor running records mitigated output, so it is
 * kept apart from an audit and never stands in for one.
 *
 * What a record never holds: the viewer's comfort settings, saved
 * configurations' names, viewing history or anything inferred about a
 * person. Parsing refuses unknown fields, so none can ride along.
 *
 * No record makes a claim about comfort or calm. The dimensions describe
 * the image; how a combination feels differs between people.
 */
import {
  analyzeRgbaFrames,
  classifyFlashRisk,
  type FlashRiskLevel,
} from 'flash-guard';
import {
  ANALYSIS_GRID_WIDTH,
  type AnalysisSequence,
  type MetricResult,
  measureSequence,
  PERCEPTUAL_DIMENSIONS,
  type PerceptualCapture,
  type PerceptualDimension,
  toAnalysisSequence,
} from './perceptual-metrics.ts';

export const PERCEPTUAL_EVIDENCE_VERSION = 1;
/** Bump whenever any metric's definition changes. */
export const PERCEPTUAL_ALGORITHM_VERSION = 'perceptual-metrics/1';

export type MetricEvidence =
  | {
      status: 'measured';
      value: number;
      /** Half the split-half difference; null when a half couldn't measure. */
      uncertainty: number | null;
      bound?: 'atLeast';
    }
  | { status: 'unknown'; reason: string };

export type EvidenceRenderer = 'webgl' | 'webgpu' | 'fixture';
export type EvidenceDriver = 'autonomous' | 'touch' | 'still' | 'audio';
export type EvidenceAudio = 'none' | 'synthetic' | 'synthetic-beats';

export interface FlashEvidence {
  /**
   * `off`: raw frames, an audit. `on`: frames as the live governor let them
   * through, which is mitigation and never counts as an audit.
   */
  governor: 'off' | 'on';
  riskLevel: FlashRiskLevel;
  peakFlashesPerSecond: number;
  peakRedFlashesPerSecond: number;
  totalFlashes: number;
  totalRedFlashes: number;
  maxFlashLuminanceDelta: number;
  /** The conditions the flash result holds for, and only those. */
  testedRange: {
    durationSeconds: number;
    fps: number;
    viewport: { width: number; height: number };
    audio: EvidenceAudio;
  };
}

export interface PerceptualEvidenceRecord {
  evidenceVersion: typeof PERCEPTUAL_EVIDENCE_VERSION;
  algorithmVersion: string;
  /** ISO timestamp of the capture. */
  measuredAt: string;
  subject: {
    presetId: string;
    /** Content hash of the bundled source, as experience manifests use. */
    sourceRevision: string;
    /** An experience configuration's id and its manifest token, if one ran. */
    configuration?: { id: string; token: string };
  };
  scenario: { driver: EvidenceDriver; seed: number; audio: EvidenceAudio };
  capture: {
    renderer: EvidenceRenderer;
    viewport: { width: number; height: number };
    fps: number;
    warmupSeconds: number;
    durationSeconds: number;
    frameCount: number;
    analysisGrid: { width: number; height: number };
  };
  metrics: Record<PerceptualDimension, MetricEvidence>;
  flash: FlashEvidence;
  /** Plain statements of what this record does not show. */
  limitations: string[];
}

/** Limitations every record carries, whatever the capture. */
export const STANDARD_LIMITATIONS: readonly string[] = [
  'Describes the image only. It makes no claim about comfort, calm or effect on any person.',
  'Holds for the recorded renderer, viewport, frame rate, seed and audio only.',
  `Detail finer than 1/${ANALYSIS_GRID_WIDTH} of the frame width is averaged away before measuring.`,
  'Flash results are a screening against WCAG 2.3.1 thresholds, not a medical determination.',
];

function splitHalves(
  seq: AnalysisSequence,
): [AnalysisSequence, AnalysisSequence] {
  const middle = Math.floor(seq.frames.length / 2);
  return [
    { frames: seq.frames.slice(0, middle), dt: seq.dt },
    { frames: seq.frames.slice(middle), dt: seq.dt },
  ];
}

function withUncertainty(
  full: MetricResult,
  first: MetricResult,
  second: MetricResult,
): MetricEvidence {
  if (full.status === 'unknown') return full;
  const uncertainty =
    first.status === 'measured' && second.status === 'measured'
      ? Math.abs(first.value - second.value) / 2
      : null;
  return full.bound
    ? { status: 'measured', value: full.value, uncertainty, bound: full.bound }
    : { status: 'measured', value: full.value, uncertainty };
}

export interface CharacterizeOptions {
  capture: PerceptualCapture;
  /** Same scene, seed and duration with no audio, for audio dependence. */
  silentCapture?: PerceptualCapture;
  subject: PerceptualEvidenceRecord['subject'];
  scenario: PerceptualEvidenceRecord['scenario'];
  renderer: EvidenceRenderer;
  warmupSeconds: number;
  governor: 'off' | 'on';
  measuredAt: string;
  /** Anything else this capture can't show, said plainly. */
  limitations?: string[];
}

/** Measure a capture into a record. Pure: no clock, no storage, no I/O. */
export function characterizeCapture(
  options: CharacterizeOptions,
): PerceptualEvidenceRecord {
  const { capture } = options;
  const seq = toAnalysisSequence(capture);
  const silent = options.silentCapture
    ? toAnalysisSequence(options.silentCapture)
    : null;
  const full = measureSequence(seq, silent);
  const [a, b] = splitHalves(seq);
  const [sa, sb] = silent ? splitHalves(silent) : [null, null];
  const firstHalf = measureSequence(a, sa);
  const secondHalf = measureSequence(b, sb);
  const metrics = {} as Record<PerceptualDimension, MetricEvidence>;
  for (const dimension of PERCEPTUAL_DIMENSIONS) {
    metrics[dimension] = withUncertainty(
      full[dimension],
      firstHalf[dimension],
      secondHalf[dimension],
    );
  }

  const fps = 1000 / capture.deltaMs;
  const durationSeconds = (capture.frames.length * capture.deltaMs) / 1000;
  const viewport = { width: capture.width, height: capture.height };
  const flash = analyzeRgbaFrames(capture.frames, {
    width: capture.width,
    height: capture.height,
    deltaMs: capture.deltaMs,
  });
  const grid = seq.frames[0] ?? { width: 0, height: 0 };

  const limitations = [...STANDARD_LIMITATIONS, ...(options.limitations ?? [])];
  if (options.governor === 'on') {
    limitations.push(
      'Captured with the live flash governor running: the flash result is mitigated output, not an audit of the scene.',
    );
  }
  if (!silent) {
    limitations.push(
      'Audio dependence is unknown: there was no paired silent capture.',
    );
  }

  return {
    evidenceVersion: PERCEPTUAL_EVIDENCE_VERSION,
    algorithmVersion: PERCEPTUAL_ALGORITHM_VERSION,
    measuredAt: options.measuredAt,
    subject: options.subject.configuration
      ? {
          presetId: options.subject.presetId,
          sourceRevision: options.subject.sourceRevision,
          configuration: {
            id: options.subject.configuration.id,
            token: options.subject.configuration.token,
          },
        }
      : {
          presetId: options.subject.presetId,
          sourceRevision: options.subject.sourceRevision,
        },
    scenario: {
      driver: options.scenario.driver,
      seed: options.scenario.seed,
      audio: options.scenario.audio,
    },
    capture: {
      renderer: options.renderer,
      viewport,
      fps,
      warmupSeconds: options.warmupSeconds,
      durationSeconds,
      frameCount: capture.frames.length,
      analysisGrid: { width: grid.width, height: grid.height },
    },
    metrics,
    flash: {
      governor: options.governor,
      riskLevel: classifyFlashRisk(flash),
      peakFlashesPerSecond: flash.peakFlashesPerSecond,
      peakRedFlashesPerSecond: flash.peakRedFlashesPerSecond,
      totalFlashes: flash.totalFlashes,
      totalRedFlashes: flash.totalRedFlashes,
      maxFlashLuminanceDelta: flash.maxFlashLuminanceDelta,
      testedRange: {
        durationSeconds,
        fps,
        viewport,
        audio: options.scenario.audio,
      },
    },
    limitations,
  };
}

// ---------------------------------------------------------------------------
// Strict parsing

export type EvidenceParseResult =
  | { ok: true; record: PerceptualEvidenceRecord }
  | { ok: false; errors: string[] };

const REVISION_PATTERN = /^fnv1a64-[0-9a-f]{16}$/u;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const PRESET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/u;
const MAX_LIMITATIONS = 32;
const MAX_TEXT = 400;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function onlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  errors: string[],
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      errors.push(`${where} has an unknown field "${key}".`);
  }
}

function readObject(
  value: unknown,
  where: string,
  allowed: readonly string[],
  errors: string[],
): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    errors.push(`${where} must be an object.`);
    return null;
  }
  onlyKeys(value, allowed, where, errors);
  return value;
}

function readNumber(
  value: unknown,
  where: string,
  errors: string[],
  { min = 0, max = Number.POSITIVE_INFINITY, integer = false } = {},
): number {
  if (
    !isFiniteNumber(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  ) {
    errors.push(
      `${where} must be a ${integer ? 'whole ' : ''}number from ${min} to ${max}.`,
    );
    return 0;
  }
  return value;
}

function readEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  where: string,
  errors: string[],
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    errors.push(`${where} must be one of ${allowed.join(', ')}.`);
    return allowed[0] as T;
  }
  return value as T;
}

function readText(value: unknown, where: string, errors: string[]): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_TEXT
  ) {
    errors.push(`${where} must be text of 1 to ${MAX_TEXT} characters.`);
    return '';
  }
  return value;
}

function readViewport(value: unknown, where: string, errors: string[]) {
  const v = readObject(value, where, ['width', 'height'], errors);
  return {
    width: readNumber(v?.width, `${where}.width`, errors, {
      min: 1,
      max: 16384,
      integer: true,
    }),
    height: readNumber(v?.height, `${where}.height`, errors, {
      min: 1,
      max: 16384,
      integer: true,
    }),
  };
}

function readMetric(
  value: unknown,
  where: string,
  errors: string[],
): MetricEvidence {
  if (!isPlainObject(value)) {
    errors.push(`${where} must be an object.`);
    return { status: 'unknown', reason: 'unreadable' };
  }
  if (value.status === 'unknown') {
    onlyKeys(value, ['status', 'reason'], where, errors);
    return {
      status: 'unknown',
      reason: readText(value.reason, `${where}.reason`, errors),
    };
  }
  if (value.status !== 'measured') {
    errors.push(`${where}.status must be measured or unknown.`);
    return { status: 'unknown', reason: 'unreadable' };
  }
  onlyKeys(value, ['status', 'value', 'uncertainty', 'bound'], where, errors);
  if (!isFiniteNumber(value.value))
    errors.push(`${where}.value must be a number.`);
  const uncertainty =
    value.uncertainty === null
      ? null
      : readNumber(value.uncertainty, `${where}.uncertainty`, errors);
  if (value.bound !== undefined && value.bound !== 'atLeast') {
    errors.push(`${where}.bound may only be atLeast.`);
  }
  const base = {
    status: 'measured' as const,
    value: isFiniteNumber(value.value) ? value.value : 0,
    uncertainty,
  };
  return value.bound === 'atLeast' ? { ...base, bound: 'atLeast' } : base;
}

const RENDERERS: readonly EvidenceRenderer[] = ['webgl', 'webgpu', 'fixture'];
const DRIVERS: readonly EvidenceDriver[] = [
  'autonomous',
  'touch',
  'still',
  'audio',
];
const AUDIO: readonly EvidenceAudio[] = [
  'none',
  'synthetic',
  'synthetic-beats',
];
const RISK: readonly FlashRiskLevel[] = [
  'unknown',
  'none',
  'low',
  'medium',
  'high',
];

/**
 * Parse a record from JSON data. Unknown fields anywhere are refused, not
 * dropped, so nothing about the viewer can be carried in one.
 */
export function parsePerceptualEvidence(raw: unknown): EvidenceParseResult {
  const errors: string[] = [];
  const root = readObject(
    raw,
    'The record',
    [
      'evidenceVersion',
      'algorithmVersion',
      'measuredAt',
      'subject',
      'scenario',
      'capture',
      'metrics',
      'flash',
      'limitations',
    ],
    errors,
  );
  if (!root) return { ok: false, errors };
  if (root.evidenceVersion !== PERCEPTUAL_EVIDENCE_VERSION) {
    return {
      ok: false,
      errors: [
        `Evidence version ${String(root.evidenceVersion)} is not supported; this build reads version ${PERCEPTUAL_EVIDENCE_VERSION}.`,
      ],
    };
  }
  const algorithmVersion = readText(
    root.algorithmVersion,
    'algorithmVersion',
    errors,
  );
  const measuredAt = readText(root.measuredAt, 'measuredAt', errors);
  if (measuredAt && Number.isNaN(Date.parse(measuredAt))) {
    errors.push('measuredAt must be an ISO timestamp.');
  }

  const subject = readObject(
    root.subject,
    'subject',
    ['presetId', 'sourceRevision', 'configuration'],
    errors,
  );
  const presetId =
    typeof subject?.presetId === 'string' ? subject.presetId : '';
  if (!PRESET_ID_PATTERN.test(presetId))
    errors.push('subject.presetId is not a preset id.');
  const sourceRevision =
    typeof subject?.sourceRevision === 'string' ? subject.sourceRevision : '';
  if (!REVISION_PATTERN.test(sourceRevision)) {
    errors.push('subject.sourceRevision must be a fnv1a64 content hash.');
  }
  let configuration: { id: string; token: string } | undefined;
  if (subject?.configuration !== undefined) {
    const c = readObject(
      subject.configuration,
      'subject.configuration',
      ['id', 'token'],
      errors,
    );
    const id = typeof c?.id === 'string' ? c.id : '';
    if (!ID_PATTERN.test(id))
      errors.push('subject.configuration.id is not a configuration id.');
    const token = typeof c?.token === 'string' ? c.token : '';
    if (!/^x1~[A-Za-z0-9_-]+$/u.test(token) || token.length > 6000) {
      errors.push('subject.configuration.token is not a configuration token.');
    }
    configuration = { id, token };
  }

  const scenario = readObject(
    root.scenario,
    'scenario',
    ['driver', 'seed', 'audio'],
    errors,
  );
  const capture = readObject(
    root.capture,
    'capture',
    [
      'renderer',
      'viewport',
      'fps',
      'warmupSeconds',
      'durationSeconds',
      'frameCount',
      'analysisGrid',
    ],
    errors,
  );

  const metricsRaw = readObject(
    root.metrics,
    'metrics',
    PERCEPTUAL_DIMENSIONS,
    errors,
  );
  const metrics = {} as Record<PerceptualDimension, MetricEvidence>;
  for (const dimension of PERCEPTUAL_DIMENSIONS) {
    if (metricsRaw && !(dimension in metricsRaw)) {
      errors.push(
        `metrics.${dimension} is missing; an unmeasured dimension is recorded as unknown.`,
      );
    }
    metrics[dimension] = readMetric(
      metricsRaw?.[dimension],
      `metrics.${dimension}`,
      errors,
    );
  }

  const flash = readObject(
    root.flash,
    'flash',
    [
      'governor',
      'riskLevel',
      'peakFlashesPerSecond',
      'peakRedFlashesPerSecond',
      'totalFlashes',
      'totalRedFlashes',
      'maxFlashLuminanceDelta',
      'testedRange',
    ],
    errors,
  );
  const tested = readObject(
    flash?.testedRange,
    'flash.testedRange',
    ['durationSeconds', 'fps', 'viewport', 'audio'],
    errors,
  );

  if (
    !Array.isArray(root.limitations) ||
    root.limitations.length > MAX_LIMITATIONS
  ) {
    errors.push(
      `limitations must be a list of at most ${MAX_LIMITATIONS} statements.`,
    );
  }
  const limitations = Array.isArray(root.limitations)
    ? root.limitations.map((line, i) =>
        readText(line, `limitations[${i}]`, errors),
      )
    : [];

  const record: PerceptualEvidenceRecord = {
    evidenceVersion: PERCEPTUAL_EVIDENCE_VERSION,
    algorithmVersion,
    measuredAt,
    subject: configuration
      ? { presetId, sourceRevision, configuration }
      : { presetId, sourceRevision },
    scenario: {
      driver: readEnum(scenario?.driver, DRIVERS, 'scenario.driver', errors),
      seed: readNumber(scenario?.seed, 'scenario.seed', errors, {
        max: 4294967295,
        integer: true,
      }),
      audio: readEnum(scenario?.audio, AUDIO, 'scenario.audio', errors),
    },
    capture: {
      renderer: readEnum(
        capture?.renderer,
        RENDERERS,
        'capture.renderer',
        errors,
      ),
      viewport: readViewport(capture?.viewport, 'capture.viewport', errors),
      fps: readNumber(capture?.fps, 'capture.fps', errors, {
        min: 1,
        max: 1000,
      }),
      warmupSeconds: readNumber(
        capture?.warmupSeconds,
        'capture.warmupSeconds',
        errors,
        { max: 3600 },
      ),
      durationSeconds: readNumber(
        capture?.durationSeconds,
        'capture.durationSeconds',
        errors,
        { max: 3600 },
      ),
      frameCount: readNumber(
        capture?.frameCount,
        'capture.frameCount',
        errors,
        { min: 1, max: 1_000_000, integer: true },
      ),
      analysisGrid: readViewport(
        capture?.analysisGrid,
        'capture.analysisGrid',
        errors,
      ),
    },
    metrics,
    flash: {
      governor: readEnum(
        flash?.governor,
        ['off', 'on'] as const,
        'flash.governor',
        errors,
      ),
      riskLevel: readEnum(flash?.riskLevel, RISK, 'flash.riskLevel', errors),
      peakFlashesPerSecond: readNumber(
        flash?.peakFlashesPerSecond,
        'flash.peakFlashesPerSecond',
        errors,
      ),
      peakRedFlashesPerSecond: readNumber(
        flash?.peakRedFlashesPerSecond,
        'flash.peakRedFlashesPerSecond',
        errors,
      ),
      totalFlashes: readNumber(
        flash?.totalFlashes,
        'flash.totalFlashes',
        errors,
        { integer: true },
      ),
      totalRedFlashes: readNumber(
        flash?.totalRedFlashes,
        'flash.totalRedFlashes',
        errors,
        { integer: true },
      ),
      maxFlashLuminanceDelta: readNumber(
        flash?.maxFlashLuminanceDelta,
        'flash.maxFlashLuminanceDelta',
        errors,
        { max: 1 },
      ),
      testedRange: {
        durationSeconds: readNumber(
          tested?.durationSeconds,
          'flash.testedRange.durationSeconds',
          errors,
          { max: 3600 },
        ),
        fps: readNumber(tested?.fps, 'flash.testedRange.fps', errors, {
          min: 1,
          max: 1000,
        }),
        viewport: readViewport(
          tested?.viewport,
          'flash.testedRange.viewport',
          errors,
        ),
        audio: readEnum(
          tested?.audio,
          AUDIO,
          'flash.testedRange.audio',
          errors,
        ),
      },
    },
    limitations,
  };
  return errors.length > 0 ? { ok: false, errors } : { ok: true, record };
}

// ---------------------------------------------------------------------------
// The catalog's copy, and searching it

export interface DimensionValue {
  value: number;
  uncertainty: number | null;
  bound?: 'atLeast';
}

/**
 * The compact copy a catalog entry carries. A dimension that is absent was
 * not measured: it is unknown, never 0. Flash appears only from an audit
 * (governor off); mitigated output never stands in for one.
 */
export interface PerceptualSummary {
  evidenceVersion: typeof PERCEPTUAL_EVIDENCE_VERSION;
  algorithmVersion: string;
  measuredAt: string;
  sourceRevision: string;
  dimensions: Partial<Record<PerceptualDimension, DimensionValue>>;
  flashAudit?: { riskLevel: FlashRiskLevel; peakFlashesPerSecond: number };
}

export function toPerceptualSummary(
  record: PerceptualEvidenceRecord,
): PerceptualSummary {
  const dimensions: PerceptualSummary['dimensions'] = {};
  for (const dimension of PERCEPTUAL_DIMENSIONS) {
    const metric = record.metrics[dimension];
    if (metric.status !== 'measured') continue;
    dimensions[dimension] = metric.bound
      ? {
          value: metric.value,
          uncertainty: metric.uncertainty,
          bound: metric.bound,
        }
      : { value: metric.value, uncertainty: metric.uncertainty };
  }
  const summary: PerceptualSummary = {
    evidenceVersion: record.evidenceVersion,
    algorithmVersion: record.algorithmVersion,
    measuredAt: record.measuredAt,
    sourceRevision: record.subject.sourceRevision,
    dimensions,
  };
  if (record.flash.governor === 'off') {
    summary.flashAudit = {
      riskLevel: record.flash.riskLevel,
      peakFlashesPerSecond: Math.max(
        record.flash.peakFlashesPerSecond,
        record.flash.peakRedFlashesPerSecond,
      ),
    };
  }
  return summary;
}

export interface DimensionRange {
  dimension: PerceptualDimension;
  min?: number;
  max?: number;
}

export type RangeMatch = 'inside' | 'outside' | 'unknown';

/**
 * Where a summary falls against one range. A missing dimension is
 * `unknown`, never "0, so below the max". A lower bound above `max` is
 * outside; a lower bound under `max` can't be placed.
 */
export function matchDimension(
  summary: PerceptualSummary | undefined,
  range: DimensionRange,
): RangeMatch {
  const entry = summary?.dimensions[range.dimension];
  if (!entry) return 'unknown';
  if (range.min !== undefined && entry.value < range.min && !entry.bound) {
    return 'outside';
  }
  if (range.max !== undefined && entry.value > range.max) return 'outside';
  if (entry.bound === 'atLeast') {
    if (range.max !== undefined) return 'unknown';
    if (range.min !== undefined && entry.value < range.min) return 'unknown';
  }
  return 'inside';
}

/** Every range must hold. Unknown on any range makes the whole match unknown. */
export function matchRanges(
  summary: PerceptualSummary | undefined,
  ranges: readonly DimensionRange[],
): RangeMatch {
  let result: RangeMatch = 'inside';
  for (const range of ranges) {
    const match = matchDimension(summary, range);
    if (match === 'outside') return 'outside';
    if (match === 'unknown') result = 'unknown';
  }
  return result;
}

/**
 * Filter by ranges. Entries that can't be placed are left out unless the
 * caller asks to include them; either way they are never counted as inside
 * because a missing value was read as 0.
 */
export function filterByPerceptualRanges<T>(
  entries: readonly T[],
  getSummary: (entry: T) => PerceptualSummary | undefined,
  ranges: readonly DimensionRange[],
  { unknown = 'exclude' }: { unknown?: 'exclude' | 'include' } = {},
): T[] {
  return entries.filter((entry) => {
    const match = matchRanges(getSummary(entry), ranges);
    return match === 'inside' || (match === 'unknown' && unknown === 'include');
  });
}

/**
 * Sort by one dimension. Unmeasured entries always go last, in their
 * original order, whichever direction is asked for.
 */
export function sortByDimension<T>(
  entries: readonly T[],
  getSummary: (entry: T) => PerceptualSummary | undefined,
  dimension: PerceptualDimension,
  direction: 'ascending' | 'descending' = 'ascending',
): T[] {
  const sign = direction === 'ascending' ? 1 : -1;
  return entries
    .map((entry, index) => ({
      entry,
      index,
      value: getSummary(entry)?.dimensions[dimension]?.value,
    }))
    .sort((a, b) => {
      if (a.value === undefined || b.value === undefined) {
        if (a.value === undefined && b.value === undefined)
          return a.index - b.index;
        return a.value === undefined ? 1 : -1;
      }
      return sign * (a.value - b.value) || a.index - b.index;
    })
    .map(({ entry }) => entry);
}

// ---------------------------------------------------------------------------
// Reports

/**
 * A plain report of one record: what was measured, what wasn't and why, the
 * flash result with its tested range, and the record's limitations.
 */
export function describePerceptualEvidence(
  record: PerceptualEvidenceRecord,
): string[] {
  const lines: string[] = [];
  const known = PERCEPTUAL_DIMENSIONS.filter(
    (d) => record.metrics[d].status === 'measured',
  );
  lines.push(
    `${record.subject.presetId} (${record.subject.sourceRevision}), ${record.scenario.driver} driver, seed ${record.scenario.seed}, ${record.capture.renderer} at ${record.capture.viewport.width}x${record.capture.viewport.height}, ${round(record.capture.fps)} fps, ${round(record.capture.durationSeconds)} s after ${round(record.capture.warmupSeconds)} s warm-up.`,
  );
  lines.push(
    `Measured ${known.length} of ${PERCEPTUAL_DIMENSIONS.length} dimensions.`,
  );
  for (const dimension of PERCEPTUAL_DIMENSIONS) {
    const metric = record.metrics[dimension];
    if (metric.status === 'measured') {
      const spread =
        metric.uncertainty === null
          ? 'uncertainty unknown'
          : `± ${round(metric.uncertainty)}`;
      lines.push(
        `${dimension}: ${metric.bound === 'atLeast' ? 'at least ' : ''}${round(metric.value)} (${spread})`,
      );
    } else {
      lines.push(`${dimension}: unknown. ${metric.reason}`);
    }
  }
  const f = record.flash;
  lines.push(
    `Flash (${f.governor === 'off' ? 'audit, governor off' : 'mitigated output, governor on; not an audit'}): ${f.riskLevel}, peak ${round(f.peakFlashesPerSecond)}/s general and ${round(f.peakRedFlashesPerSecond)}/s red, over ${round(f.testedRange.durationSeconds)} s at ${round(f.testedRange.fps)} fps with ${f.testedRange.audio} audio. It says nothing outside that range.`,
  );
  for (const limitation of record.limitations)
    lines.push(`Limitation: ${limitation}`);
  return lines;
}

function round(value: number): string {
  return Number(value.toPrecision(3)).toString();
}

/**
 * Repeatability across repeated records of the same scene and scenario: the
 * spread (max minus min) of each dimension measured in every run. A
 * dimension unknown in any run has no spread.
 */
export function repeatSpread(
  records: readonly PerceptualEvidenceRecord[],
): Partial<Record<PerceptualDimension, number>> {
  const spread: Partial<Record<PerceptualDimension, number>> = {};
  if (records.length < 2) return spread;
  for (const dimension of PERCEPTUAL_DIMENSIONS) {
    const values: number[] = [];
    for (const record of records) {
      const metric = record.metrics[dimension];
      if (metric.status !== 'measured') break;
      values.push(metric.value);
    }
    if (values.length === records.length) {
      spread[dimension] = Math.max(...values) - Math.min(...values);
    }
  }
  return spread;
}
