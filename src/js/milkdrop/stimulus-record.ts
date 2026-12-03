/**
 * Stimulus records and stimulus sets, format version 1 (#1793).
 *
 * A stimulus record holds everything needed to re-render exactly what a
 * participant saw: the experience manifest (scene, source revision, seed,
 * control values and modulation, #1790), the toolchain revision, the audio
 * as a clip hash or a synthetic spec (never raw microphone audio), the
 * timestamped control inputs, the renderer actually used, the fixed-step
 * timing from the simulation clock (#1788) and the perceptual lab's
 * measurements of the rendered result (#1791).
 *
 * A stimulus set groups records into conditions, names the variable each
 * condition manipulates and the properties that must be held matched, each
 * with a tolerance. Records and sets are content-addressed: the id is a hash
 * of the canonical JSON, so a published set can't change without its id
 * changing.
 *
 * `checkStimulusSetReadiness` is the gate a set passes before any protocol
 * may present it. Every stimulus needs a flash audit at 60 and 30 fps with
 * the governor off, and none may be rated high. An unmeasured stimulus is
 * excluded, never assumed calm, and an unmeasured matched property is never
 * assumed matched.
 *
 * Records arrive from files, so parsing is strict: unknown fields, bad
 * values and unknown format versions are rejected with a plain reason.
 */
import {
  type MetricEvidence,
  type PerceptualEvidenceRecord,
  parsePerceptualEvidence,
} from '../core/perceptual-evidence.ts';
import {
  PERCEPTUAL_DIMENSIONS,
  type PerceptualDimension,
} from '../core/perceptual-metrics.ts';
import {
  type ExperienceManifest,
  parseExperienceManifest,
  sourceRevisionOf,
} from './experience-manifest.ts';
import { findReferenceExperience } from './reference-experiences.ts';

export const STIMULUS_RECORD_VERSION = 1;
export const STIMULUS_SET_VERSION = 1;
export const MAX_STIMULUS_INPUTS = 10_000;
export const MAX_SET_STIMULI = 256;
export const MAX_SET_CONDITIONS = 32;
export const MAX_EVIDENCE_PER_STIMULUS = 8;
/** Frame rates every stimulus must be flash-audited at: normal and power saving. */
export const REQUIRED_AUDIT_FPS: readonly number[] = [60, 30];

export type StimulusAudio =
  | { kind: 'none' }
  /** A synthetic stimulus spec, as `core/testing/synthetic-stimulus.ts` takes. */
  | { kind: 'synthetic'; spec: string }
  /** A fixed clip, named only by the content hash of its bytes. */
  | { kind: 'clip'; hash: string };

export type StimulusInput =
  | {
      atMs: number;
      kind: 'control';
      /** Where the change came from. MIDI and keys arrive as control changes. */
      via: 'dial' | 'midi' | 'key';
      /** A declared control of the scene. */
      target: string;
      value: number;
    }
  | {
      atMs: number;
      kind: 'pointer';
      /** Position as a share of the stage, 0..1 on each axis. */
      x: number;
      y: number;
      down: boolean;
    };

export type StimulusBackend = 'webgl' | 'webgpu';

export interface StimulusRecord {
  version: typeof STIMULUS_RECORD_VERSION;
  manifest: ExperienceManifest;
  toolchain: { engine: string; compiler: string };
  audio: StimulusAudio;
  inputs: StimulusInput[];
  renderer: {
    requested: StimulusBackend;
    /** What actually ran. A WebGPU request that fell back is WebGL here. */
    used: StimulusBackend;
    width: number;
    height: number;
    devicePixelRatio: number;
    quality: number;
  };
  /** Fixed-step timing from the simulation clock. */
  timing: { stepMs: number; frameCount: number };
  /** The perceptual lab's records of the rendered stimulus. */
  evidence: PerceptualEvidenceRecord[];
}

export type MatchTolerance =
  | { kind: 'absolute'; value: number }
  /** A share of the largest condition mean's size. */
  | { kind: 'relative'; value: number };

export interface StimulusCondition {
  id: string;
  label: string;
  /** What this condition sets the manipulated variable to. */
  level: string;
  /** Ids of the set's stimuli presented in this condition. */
  stimuli: string[];
}

export interface StimulusSet {
  version: typeof STIMULUS_SET_VERSION;
  id: string;
  title: string;
  /** The single variable the conditions differ in, in plain words. */
  manipulated: string;
  /** Properties every condition must share, each within its tolerance. */
  matched: Array<{ dimension: PerceptualDimension; tolerance: MatchTolerance }>;
  /** The intensity ceiling, shown in the consent text. */
  ceiling: { maxBrightness: number };
  stimuli: StimulusRecord[];
  conditions: StimulusCondition[];
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

// ---------------------------------------------------------------------------
// Canonical JSON and content ids

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = canonicalize(entry);
    }
    return out;
  }
  return value;
}

/** JSON with sorted keys, so equal content always serialises equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

const contentHash = (value: unknown) =>
  sourceRevisionOf(canonicalJson(value)).slice('fnv1a64-'.length);

/** The content id of a record: `stim-` and a hash of its canonical JSON. */
export function stimulusRecordId(record: StimulusRecord): string {
  return `stim-${contentHash(record)}`;
}

/** The content id of a set. Any change to any record changes it. */
export function stimulusSetId(set: StimulusSet): string {
  return `set-${contentHash(set)}`;
}

// ---------------------------------------------------------------------------
// Parsing

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const CLIP_HASH_PATTERN = /^fnv1a64-[0-9a-f]{16}$/u;
const MAX_TEXT = 200;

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

const isText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  Array.from(value).length <= MAX_TEXT;

function checkKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  errors: string[],
) {
  const extra = Object.keys(raw).filter((key) => !allowed.includes(key));
  if (extra.length > 0) {
    errors.push(`${where} has unknown fields: ${extra.join(', ')}.`);
  }
}

function checkVersion(
  raw: Record<string, unknown>,
  expected: number,
  what: string,
): string | null {
  if (typeof raw.version !== 'number') {
    return `This ${what} has no format version.`;
  }
  if (raw.version !== expected) {
    return `This ${what} uses format version ${raw.version}, which this version of Stims can't read. It reads version ${expected}.`;
  }
  return null;
}

function parseAudio(raw: unknown, errors: string[]): StimulusAudio {
  if (!isPlainObject(raw)) {
    errors.push('audio must say none, synthetic or clip.');
    return { kind: 'none' };
  }
  if (raw.kind === 'none') {
    checkKeys(raw, ['kind'], 'audio', errors);
    return { kind: 'none' };
  }
  if (raw.kind === 'synthetic') {
    checkKeys(raw, ['kind', 'spec'], 'audio', errors);
    if (!isText(raw.spec)) errors.push('audio.spec must be short text.');
    return { kind: 'synthetic', spec: String(raw.spec) };
  }
  if (raw.kind === 'clip') {
    checkKeys(raw, ['kind', 'hash'], 'audio', errors);
    if (typeof raw.hash !== 'string' || !CLIP_HASH_PATTERN.test(raw.hash)) {
      errors.push('audio.hash must be a content hash of the clip.');
    }
    return { kind: 'clip', hash: String(raw.hash) };
  }
  errors.push('audio.kind must be none, synthetic or clip.');
  return { kind: 'none' };
}

function parseInputs(
  raw: unknown,
  manifest: ExperienceManifest | null,
  errors: string[],
): StimulusInput[] {
  if (!Array.isArray(raw)) {
    errors.push('inputs must be a list.');
    return [];
  }
  if (raw.length > MAX_STIMULUS_INPUTS) {
    errors.push(`A record holds at most ${MAX_STIMULUS_INPUTS} inputs.`);
    return [];
  }
  const inputs: StimulusInput[] = [];
  let lastAt = 0;
  raw.forEach((entry, index) => {
    const where = `inputs[${index}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${where} must be an object.`);
      return;
    }
    const { atMs } = entry;
    if (!isFiniteNumber(atMs) || atMs < 0) {
      errors.push(`${where}.atMs must be a time from the start, in ms.`);
      return;
    }
    if (atMs < lastAt)
      errors.push(`${where} is earlier than the input before it.`);
    lastAt = atMs;
    if (entry.kind === 'control') {
      checkKeys(
        entry,
        ['atMs', 'kind', 'via', 'target', 'value'],
        where,
        errors,
      );
      if (entry.via !== 'dial' && entry.via !== 'midi' && entry.via !== 'key') {
        errors.push(`${where}.via must be dial, midi or key.`);
      }
      if (typeof entry.target !== 'string') {
        errors.push(`${where}.target must name a control.`);
      } else if (manifest && !declaredControls(manifest).has(entry.target)) {
        errors.push(
          `${where}.target "${entry.target}" isn't a declared control.`,
        );
      }
      if (!isFiniteNumber(entry.value)) {
        errors.push(`${where}.value must be a number.`);
      }
      inputs.push({
        atMs,
        kind: 'control',
        via: entry.via as 'dial' | 'midi' | 'key',
        target: String(entry.target),
        value: entry.value as number,
      });
      return;
    }
    if (entry.kind === 'pointer') {
      checkKeys(entry, ['atMs', 'kind', 'x', 'y', 'down'], where, errors);
      const inUnit = (v: unknown) => isFiniteNumber(v) && v >= 0 && v <= 1;
      if (!inUnit(entry.x) || !inUnit(entry.y)) {
        errors.push(`${where} must have x and y from 0 to 1.`);
      }
      if (typeof entry.down !== 'boolean') {
        errors.push(`${where}.down must be true or false.`);
      }
      inputs.push({
        atMs,
        kind: 'pointer',
        x: entry.x as number,
        y: entry.y as number,
        down: entry.down as boolean,
      });
      return;
    }
    errors.push(`${where}.kind must be control or pointer.`);
  });
  return inputs;
}

function declaredControls(manifest: ExperienceManifest): Set<string> {
  const experience = findReferenceExperience(manifest.source.id);
  return new Set(experience?.controls.map((c) => c.variable) ?? []);
}

const BACKENDS: readonly string[] = ['webgl', 'webgpu'];

function parseRenderer(
  raw: unknown,
  errors: string[],
): StimulusRecord['renderer'] {
  const fallback: StimulusRecord['renderer'] = {
    requested: 'webgl',
    used: 'webgl',
    width: 0,
    height: 0,
    devicePixelRatio: 1,
    quality: 1,
  };
  if (!isPlainObject(raw)) {
    errors.push('renderer must describe the backend and resolution.');
    return fallback;
  }
  checkKeys(
    raw,
    ['requested', 'used', 'width', 'height', 'devicePixelRatio', 'quality'],
    'renderer',
    errors,
  );
  if (!BACKENDS.includes(raw.requested as string)) {
    errors.push('renderer.requested must be webgl or webgpu.');
  }
  if (!BACKENDS.includes(raw.used as string)) {
    errors.push('renderer.used must be webgl or webgpu.');
  }
  const positiveInt = (v: unknown) =>
    isFiniteNumber(v) && Number.isInteger(v) && v > 0 && v <= 16384;
  if (!positiveInt(raw.width) || !positiveInt(raw.height)) {
    errors.push('renderer.width and height must be whole pixel counts.');
  }
  if (!isFiniteNumber(raw.devicePixelRatio) || raw.devicePixelRatio <= 0) {
    errors.push('renderer.devicePixelRatio must be positive.');
  }
  if (!isFiniteNumber(raw.quality) || raw.quality <= 0 || raw.quality > 1) {
    errors.push('renderer.quality must be above 0 and at most 1.');
  }
  return {
    requested: raw.requested as StimulusBackend,
    used: raw.used as StimulusBackend,
    width: raw.width as number,
    height: raw.height as number,
    devicePixelRatio: raw.devicePixelRatio as number,
    quality: raw.quality as number,
  };
}

/** Validate an untrusted value as a version 1 stimulus record. */
export function parseStimulusRecord(raw: unknown): ParseResult<StimulusRecord> {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['A stimulus record must be a JSON object.'] };
  }
  const versionError = checkVersion(
    raw,
    STIMULUS_RECORD_VERSION,
    'stimulus record',
  );
  if (versionError) return { ok: false, errors: [versionError] };

  const errors: string[] = [];
  checkKeys(
    raw,
    [
      'version',
      'manifest',
      'toolchain',
      'audio',
      'inputs',
      'renderer',
      'timing',
      'evidence',
    ],
    'The record',
    errors,
  );

  const parsedManifest = parseExperienceManifest(raw.manifest);
  const manifest = parsedManifest.ok ? parsedManifest.manifest : null;
  if (!parsedManifest.ok) {
    errors.push(...parsedManifest.errors.map((e) => `manifest: ${e}`));
  }

  let toolchain = { engine: '', compiler: '' };
  if (!isPlainObject(raw.toolchain)) {
    errors.push('toolchain must name the engine and compiler revisions.');
  } else {
    checkKeys(raw.toolchain, ['engine', 'compiler'], 'toolchain', errors);
    if (!isText(raw.toolchain.engine) || !isText(raw.toolchain.compiler)) {
      errors.push(
        'toolchain.engine and toolchain.compiler must be short text.',
      );
    }
    toolchain = {
      engine: String(raw.toolchain.engine),
      compiler: String(raw.toolchain.compiler),
    };
  }

  const audio = parseAudio(raw.audio, errors);
  const inputs = parseInputs(raw.inputs, manifest, errors);
  const renderer = parseRenderer(raw.renderer, errors);

  let timing = { stepMs: 0, frameCount: 0 };
  if (!isPlainObject(raw.timing)) {
    errors.push('timing must give the fixed step and the frame count.');
  } else {
    checkKeys(raw.timing, ['stepMs', 'frameCount'], 'timing', errors);
    const { stepMs, frameCount } = raw.timing;
    if (!isFiniteNumber(stepMs) || stepMs <= 0 || stepMs > 1000) {
      errors.push('timing.stepMs must be a positive step, in ms.');
    }
    if (
      !isFiniteNumber(frameCount) ||
      !Number.isInteger(frameCount) ||
      frameCount <= 0
    ) {
      errors.push('timing.frameCount must be a positive whole number.');
    }
    timing = { stepMs: stepMs as number, frameCount: frameCount as number };
    const lastInput = inputs.at(-1);
    if (lastInput && lastInput.atMs > timing.stepMs * timing.frameCount) {
      errors.push('An input comes after the stimulus ends.');
    }
  }

  const evidence: PerceptualEvidenceRecord[] = [];
  if (!Array.isArray(raw.evidence)) {
    errors.push('evidence must be a list (empty when unmeasured).');
  } else if (raw.evidence.length > MAX_EVIDENCE_PER_STIMULUS) {
    errors.push(
      `A record holds at most ${MAX_EVIDENCE_PER_STIMULUS} evidence records.`,
    );
  } else {
    raw.evidence.forEach((entry, index) => {
      const parsed = parsePerceptualEvidence(entry);
      if (!parsed.ok) {
        errors.push(...parsed.errors.map((e) => `evidence[${index}]: ${e}`));
        return;
      }
      const { subject, scenario } = parsed.record;
      if (
        manifest &&
        (subject.presetId !== manifest.source.id ||
          subject.sourceRevision !== manifest.source.revision ||
          scenario.seed !== manifest.seed)
      ) {
        errors.push(
          `evidence[${index}] measures a different scene, revision or seed.`,
        );
      }
      evidence.push(parsed.record);
    });
  }

  if (errors.length > 0 || !manifest) return { ok: false, errors };
  return {
    ok: true,
    value: {
      version: STIMULUS_RECORD_VERSION,
      manifest,
      toolchain,
      audio,
      inputs,
      renderer,
      timing,
      evidence,
    },
  };
}

function parseTolerance(raw: unknown, where: string, errors: string[]) {
  if (
    !isPlainObject(raw) ||
    (raw.kind !== 'absolute' && raw.kind !== 'relative') ||
    !isFiniteNumber(raw.value) ||
    raw.value < 0
  ) {
    errors.push(`${where} must be an absolute or relative non-negative value.`);
    return null;
  }
  checkKeys(raw, ['kind', 'value'], where, errors);
  if (raw.kind === 'relative' && raw.value > 1) {
    errors.push(`${where} is relative, so it must be at most 1.`);
  }
  return { kind: raw.kind, value: raw.value } as MatchTolerance;
}

/** Validate an untrusted value as a version 1 stimulus set. */
export function parseStimulusSet(raw: unknown): ParseResult<StimulusSet> {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['A stimulus set must be a JSON object.'] };
  }
  const versionError = checkVersion(raw, STIMULUS_SET_VERSION, 'stimulus set');
  if (versionError) return { ok: false, errors: [versionError] };

  const errors: string[] = [];
  checkKeys(
    raw,
    [
      'version',
      'id',
      'title',
      'manipulated',
      'matched',
      'ceiling',
      'stimuli',
      'conditions',
    ],
    'The set',
    errors,
  );
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
    errors.push('id must be 1 to 64 lowercase letters, digits or hyphens.');
  }
  if (!isText(raw.title)) errors.push('title must be short text.');
  if (!isText(raw.manipulated)) {
    errors.push(
      'manipulated must say, in short text, what the conditions vary.',
    );
  }

  const matched: StimulusSet['matched'] = [];
  if (!Array.isArray(raw.matched)) {
    errors.push('matched must be a list (empty when nothing is held matched).');
  } else {
    raw.matched.forEach((entry, index) => {
      const where = `matched[${index}]`;
      if (!isPlainObject(entry)) {
        errors.push(`${where} must be an object.`);
        return;
      }
      checkKeys(entry, ['dimension', 'tolerance'], where, errors);
      if (
        !(PERCEPTUAL_DIMENSIONS as readonly string[]).includes(
          entry.dimension as string,
        )
      ) {
        errors.push(`${where}.dimension isn't a perceptual dimension.`);
        return;
      }
      const tolerance = parseTolerance(
        entry.tolerance,
        `${where}.tolerance`,
        errors,
      );
      if (tolerance) {
        matched.push({
          dimension: entry.dimension as PerceptualDimension,
          tolerance,
        });
      }
    });
  }

  let ceiling = { maxBrightness: 0 };
  if (
    !isPlainObject(raw.ceiling) ||
    !isFiniteNumber(raw.ceiling.maxBrightness) ||
    raw.ceiling.maxBrightness <= 0 ||
    raw.ceiling.maxBrightness > 1
  ) {
    errors.push('ceiling.maxBrightness must be above 0 and at most 1.');
  } else {
    checkKeys(raw.ceiling, ['maxBrightness'], 'ceiling', errors);
    ceiling = { maxBrightness: raw.ceiling.maxBrightness };
  }

  const stimuli: StimulusRecord[] = [];
  if (!Array.isArray(raw.stimuli) || raw.stimuli.length === 0) {
    errors.push('stimuli must be a non-empty list.');
  } else if (raw.stimuli.length > MAX_SET_STIMULI) {
    errors.push(`A set holds at most ${MAX_SET_STIMULI} stimuli.`);
  } else {
    raw.stimuli.forEach((entry, index) => {
      const parsed = parseStimulusRecord(entry);
      if (parsed.ok) stimuli.push(parsed.value);
      else errors.push(...parsed.errors.map((e) => `stimuli[${index}]: ${e}`));
    });
  }
  const ids = new Set(stimuli.map(stimulusRecordId));
  if (ids.size !== stimuli.length && errors.length === 0) {
    errors.push('The same stimulus appears twice.');
  }

  const conditions: StimulusCondition[] = [];
  if (!Array.isArray(raw.conditions) || raw.conditions.length < 2) {
    errors.push('conditions must list at least two conditions to compare.');
  } else if (raw.conditions.length > MAX_SET_CONDITIONS) {
    errors.push(`A set holds at most ${MAX_SET_CONDITIONS} conditions.`);
  } else {
    const seen = new Set<string>();
    raw.conditions.forEach((entry, index) => {
      const where = `conditions[${index}]`;
      if (!isPlainObject(entry)) {
        errors.push(`${where} must be an object.`);
        return;
      }
      checkKeys(entry, ['id', 'label', 'level', 'stimuli'], where, errors);
      if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
        errors.push(
          `${where}.id must be lowercase letters, digits or hyphens.`,
        );
      } else if (seen.has(entry.id)) {
        errors.push(`${where}.id "${entry.id}" is used twice.`);
      } else {
        seen.add(entry.id);
      }
      if (!isText(entry.label) || !isText(entry.level)) {
        errors.push(`${where}.label and level must be short text.`);
      }
      const members = Array.isArray(entry.stimuli) ? entry.stimuli : null;
      if (!members || members.length === 0) {
        errors.push(`${where}.stimuli must list at least one stimulus.`);
      } else if (stimuli.length === (raw.stimuli as unknown[]).length) {
        for (const member of members) {
          if (typeof member !== 'string' || !ids.has(member)) {
            errors.push(`${where} names a stimulus the set doesn't hold.`);
          }
        }
      }
      conditions.push({
        id: String(entry.id),
        label: String(entry.label),
        level: String(entry.level),
        stimuli: (members ?? []).map(String),
      });
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      version: STIMULUS_SET_VERSION,
      id: raw.id as string,
      title: raw.title as string,
      manipulated: raw.manipulated as string,
      matched,
      ceiling,
      stimuli,
      conditions,
    },
  };
}

// ---------------------------------------------------------------------------
// Readiness

export interface MatchedMeasurement {
  dimension: PerceptualDimension;
  tolerance: MatchTolerance;
  /** Each condition's mean, or null where a stimulus left it unmeasured. */
  byCondition: Record<string, number | null>;
  /** Largest gap between condition means, in the tolerance's own terms. */
  spread: number | null;
  withinTolerance: boolean;
}

export interface SetReadiness {
  ready: boolean;
  /** Plain reasons the set isn't ready, one per problem. */
  problems: string[];
  /** The matched properties as measured, for the export and the debrief. */
  matched: MatchedMeasurement[];
}

const FPS_SLACK = 1;

function measuredValue(metric: MetricEvidence): number | null {
  // A lower bound can't be shown to match anything, so it counts as unmeasured.
  if (metric.status !== 'measured' || metric.bound) return null;
  return metric.value;
}

/** The mean of a dimension across a record's evidence, or null if any lacks it. */
function stimulusValue(
  record: StimulusRecord,
  dimension: PerceptualDimension,
): number | null {
  if (record.evidence.length === 0) return null;
  let sum = 0;
  for (const evidence of record.evidence) {
    const value = measuredValue(evidence.metrics[dimension]);
    if (value === null) return null;
    sum += value;
  }
  return sum / record.evidence.length;
}

/**
 * Whether a set may be presented. Unmeasured stimuli and unmeasured matched
 * properties make a set not ready; nothing is assumed.
 */
export function checkStimulusSetReadiness(set: StimulusSet): SetReadiness {
  const problems: string[] = [];
  const byId = new Map(set.stimuli.map((s) => [stimulusRecordId(s), s]));

  set.stimuli.forEach((record, index) => {
    const name = `Stimulus ${index + 1} (${record.manifest.id})`;
    const audits = record.evidence.filter((e) => e.flash.governor === 'off');
    if (audits.length === 0) {
      problems.push(`${name} has no flash audit, so it is excluded.`);
    }
    for (const fps of REQUIRED_AUDIT_FPS) {
      const audit = audits.find(
        (e) => Math.abs(e.flash.testedRange.fps - fps) <= FPS_SLACK,
      );
      if (audits.length > 0 && !audit) {
        problems.push(`${name} has no flash audit at ${fps} fps.`);
      }
    }
    for (const audit of audits) {
      if (audit.flash.riskLevel === 'high') {
        problems.push(
          `${name} is rated high flash risk at ${audit.flash.testedRange.fps} fps.`,
        );
      } else if (audit.flash.riskLevel === 'unknown') {
        problems.push(
          `${name} has an unknown flash rating at ${audit.flash.testedRange.fps} fps.`,
        );
      }
    }
    const brightness = record.manifest.constraints.maxBrightness;
    if (brightness === undefined) {
      problems.push(`${name} sets no brightness ceiling.`);
    } else if (brightness > set.ceiling.maxBrightness) {
      problems.push(`${name} allows more brightness than the set's ceiling.`);
    }
  });

  const used = new Set(set.conditions.flatMap((c) => c.stimuli));
  for (const id of byId.keys()) {
    if (!used.has(id)) problems.push(`Stimulus ${id} is in no condition.`);
  }

  const matched: MatchedMeasurement[] = set.matched.map(
    ({ dimension, tolerance }) => {
      const byCondition: Record<string, number | null> = {};
      for (const condition of set.conditions) {
        let sum = 0;
        let unknown = false;
        for (const id of condition.stimuli) {
          const record = byId.get(id);
          const value = record ? stimulusValue(record, dimension) : null;
          if (value === null) unknown = true;
          else sum += value;
        }
        byCondition[condition.id] = unknown
          ? null
          : sum / condition.stimuli.length;
      }
      const means = Object.values(byCondition);
      if (means.some((m) => m === null)) {
        problems.push(
          `${dimension} is held matched but isn't measured in every condition.`,
        );
        return {
          dimension,
          tolerance,
          byCondition,
          spread: null,
          withinTolerance: false,
        };
      }
      const values = means as number[];
      const gap = Math.max(...values) - Math.min(...values);
      const size = Math.max(...values.map(Math.abs));
      const spread =
        tolerance.kind === 'absolute' ? gap : size > 0 ? gap / size : 0;
      const withinTolerance = spread <= tolerance.value;
      if (!withinTolerance) {
        problems.push(
          `${dimension} differs between conditions by ${spread.toPrecision(3)}, over the tolerance of ${tolerance.value}.`,
        );
      }
      return { dimension, tolerance, byCondition, spread, withinTolerance };
    },
  );

  return { ready: problems.length === 0, problems, matched };
}
