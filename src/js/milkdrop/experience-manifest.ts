/**
 * Portable experience manifests, format version 1 (#1790).
 *
 * A manifest is a session configuration: which scene, which source revision,
 * which driver and seed, the chosen control values and a few slow
 * modulators. It is a new, separate format. It never changes MilkDrop's
 * `.milk` syntax, and the scene's source stays a plain `.milk` file that any
 * engine can read.
 *
 * Four things stay apart:
 * - the source program: the bundled `.milk`, identified by id and a content
 *   hash of its text (`revision`);
 * - the experience definition: the declared controls in
 *   `reference-experiences.ts`;
 * - the session configuration: this manifest;
 * - personal ceilings: the viewer's own limits, kept on their device and never
 *   written into a manifest (see `experience-modulation.ts`).
 *
 * A manifest arrives from links and files, so it is untrusted. Parsing is
 * strict: unknown keys, unknown scenes, undeclared controls, values outside a
 * control's bounds, non-finite numbers and oversized payloads are all
 * rejected with a plain reason, and an unknown format version fails clearly
 * instead of being guessed at. Modulators name declared controls only, never
 * code, and take slow, smooth shapes only, so a link cannot add a cut, a
 * strobe or a brightness the viewer has not allowed. A manifest's constraints
 * can only tighten the viewer's own ceilings, never relax them.
 *
 * What a manifest restores is the declared initial state: the same source
 * revision, control values, seed and modulator phases at time zero. It is not
 * a captured simulation state. A feedback scene such as Living Geometry holds
 * its pattern in the frame buffer, which no manifest carries, so a restored
 * configuration starts the same way rather than resuming the same frame.
 */
import { deflateSync, strFromU8, strToU8 } from 'fflate';
import {
  type AutonomousDriver,
  isAutonomousDriver,
} from '../core/visual-session.ts';
import { boundedInflate } from '../utils/bounded-inflate.ts';
import {
  type ExperienceControl,
  findReferenceExperience,
  type ReferenceExperience,
} from './reference-experiences.ts';

export const EXPERIENCE_MANIFEST_VERSION = 1;
export const MAX_MANIFEST_MODULATORS = 8;
/**
 * Fastest modulator, in cycles per second. Far below the 3 Hz where flashing
 * becomes a hazard: a modulator here is meant to breathe, not pulse.
 */
export const MAX_MODULATOR_HZ = 0.5;
export const MIN_MODULATOR_HZ = 0.001;
export const MAX_MANIFEST_TITLE_LENGTH = 100;
/** Longest manifest JSON accepted, in bytes. */
export const MAX_MANIFEST_JSON_BYTES = 4096;
export const MANIFEST_TOKEN_PREFIX = 'x1~';

/**
 * Smooth shapes only. Saw and square jump, and a jump in a scene parameter
 * reads as a cut; a shared link must not be able to add one. `drift` is an
 * irregular but smooth seeded wave, the same for the same seed.
 */
export type ManifestLfoShape = 'sine' | 'triangle' | 'drift';
export const MANIFEST_LFO_SHAPES: readonly ManifestLfoShape[] = [
  'sine',
  'triangle',
  'drift',
];

export interface ManifestModulator {
  /** A declared control of the scene. */
  target: string;
  source: {
    kind: 'lfo';
    shape: ManifestLfoShape;
    /** Cycles per second of simulation time. */
    hz: number;
    /** Cycle position at time zero, in [0, 1). */
    phase: number;
  };
  /** Excursion from the control's value, in the control's own units. */
  depth: number;
}

export interface ManifestConstraints {
  /** Brightness ceiling in [0, 1], applied to the scene's brightness control. */
  maxBrightness?: number;
  /** Hold brightness steady: no modulator may move it. */
  reduceFlashing?: boolean;
}

export interface ExperienceManifest {
  version: 1;
  /** Configuration id: lowercase letters, digits and hyphens. */
  id: string;
  title?: string;
  renderer: 'milkdrop';
  source: { id: string; revision: string };
  driver: AutonomousDriver;
  seed: number;
  /** Declared control values. A control left out keeps its default. */
  parameters: Record<string, number>;
  modulators: ManifestModulator[];
  constraints: ManifestConstraints;
}

export type ManifestParseResult =
  | { ok: true; manifest: ExperienceManifest }
  | { ok: false; errors: string[] };

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const REVISION_PATTERN = /^fnv1a64-[0-9a-f]{16}$/u;

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/**
 * A content hash of a scene's source text. Line endings are normalised first,
 * so a checkout with CRLF endings names the same revision.
 */
export function sourceRevisionOf(source: string): string {
  const bytes = strToU8(source.replace(/\r\n?/gu, '\n'));
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return `fnv1a64-${hash.toString(16).padStart(16, '0')}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function unknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): string[] {
  return Object.keys(value).filter((key) => !allowed.includes(key));
}

/**
 * Names an untrusted value in an error message without coercing objects,
 * which can throw (an object whose toString is not callable) or run code.
 */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return `"${value.slice(0, 80)}"`;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null ||
    value === undefined
  ) {
    return String(value);
  }
  if (Array.isArray(value)) return 'a list';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

function describeNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(+value.toFixed(4));
}

function findControl(
  experience: ReferenceExperience,
  variable: string,
): ExperienceControl | undefined {
  return experience.controls.find((control) => control.variable === variable);
}

const TOP_LEVEL_KEYS = [
  'version',
  'id',
  'title',
  'renderer',
  'source',
  'driver',
  'seed',
  'parameters',
  'modulators',
  'constraints',
] as const;

function parseParameters(
  raw: unknown,
  experience: ReferenceExperience,
  errors: string[],
): Record<string, number> {
  const parameters: Record<string, number> = {};
  if (raw === undefined) return parameters;
  if (!isPlainObject(raw)) {
    errors.push('parameters must be an object of control values.');
    return parameters;
  }
  for (const [variable, value] of Object.entries(raw)) {
    const control = findControl(experience, variable);
    if (!control) {
      errors.push(`${experience.title} has no control called "${variable}".`);
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${control.label} must be a finite number.`);
      continue;
    }
    if (value < control.min || value > control.max) {
      errors.push(
        `${control.label} is ${describeNumber(value)}, outside ${describeNumber(control.min)} to ${describeNumber(control.max)}.`,
      );
      continue;
    }
    if (control.step) {
      const steps = (value - control.min) / control.step;
      if (Math.abs(steps - Math.round(steps)) > 1e-9) {
        errors.push(
          `${control.label} moves in whole steps of ${control.step}.`,
        );
        continue;
      }
    }
    parameters[variable] = value;
  }
  return parameters;
}

function parseModulator(
  raw: unknown,
  index: number,
  experience: ReferenceExperience,
  errors: string[],
): ManifestModulator | null {
  const where = `Modulator ${index + 1}`;
  if (!isPlainObject(raw)) {
    errors.push(`${where} must be an object.`);
    return null;
  }
  const extra = unknownKeys(raw, ['target', 'source', 'depth']);
  if (extra.length > 0) {
    errors.push(`${where} has unknown fields: ${extra.join(', ')}.`);
    return null;
  }
  const { target, source, depth } = raw;
  if (typeof target !== 'string') {
    errors.push(`${where} needs a target control.`);
    return null;
  }
  const control = findControl(experience, target);
  if (!control) {
    errors.push(
      `${where} targets "${target}", which ${experience.title} does not declare.`,
    );
    return null;
  }
  if (control.step) {
    errors.push(
      `${where} targets ${control.label}, which moves in whole steps and so can't be modulated smoothly.`,
    );
    return null;
  }
  if (!isPlainObject(source)) {
    errors.push(`${where} needs a source.`);
    return null;
  }
  if (source.kind === 'bio') {
    errors.push(
      `${where} follows a physiological signal. Body signals never drive a shared configuration.`,
    );
    return null;
  }
  if (source.kind !== 'lfo') {
    errors.push(
      `${where} uses ${describeValue(source.kind)} as its source kind. Format version 1 supports slow oscillators only.`,
    );
    return null;
  }
  const extraSource = unknownKeys(source, ['kind', 'shape', 'hz', 'phase']);
  if (extraSource.length > 0) {
    errors.push(
      `${where} has unknown source fields: ${extraSource.join(', ')}.`,
    );
    return null;
  }
  const shape = source.shape ?? 'sine';
  if (!MANIFEST_LFO_SHAPES.includes(shape as ManifestLfoShape)) {
    errors.push(
      `${where} uses ${describeValue(shape)} as its shape. Only smooth shapes are allowed: ${MANIFEST_LFO_SHAPES.join(', ')}.`,
    );
    return null;
  }
  const { hz } = source;
  if (
    typeof hz !== 'number' ||
    !Number.isFinite(hz) ||
    hz < MIN_MODULATOR_HZ ||
    hz > MAX_MODULATOR_HZ
  ) {
    errors.push(
      `${where} needs a rate between ${MIN_MODULATOR_HZ} and ${MAX_MODULATOR_HZ} cycles per second.`,
    );
    return null;
  }
  const phase = source.phase ?? 0;
  if (
    typeof phase !== 'number' ||
    !Number.isFinite(phase) ||
    phase < 0 ||
    phase >= 1
  ) {
    errors.push(`${where} needs a starting phase from 0 up to 1.`);
    return null;
  }
  const span = control.max - control.min;
  if (
    typeof depth !== 'number' ||
    !Number.isFinite(depth) ||
    Math.abs(depth) > span
  ) {
    errors.push(
      `${where} needs a depth no larger than ${control.label}'s range (${describeNumber(span)}).`,
    );
    return null;
  }
  return {
    target,
    source: { kind: 'lfo', shape: shape as ManifestLfoShape, hz, phase },
    depth,
  };
}

function parseConstraints(raw: unknown, errors: string[]): ManifestConstraints {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    errors.push('constraints must be an object.');
    return {};
  }
  const extra = unknownKeys(raw, ['maxBrightness', 'reduceFlashing']);
  if (extra.length > 0) {
    errors.push(`constraints has unknown fields: ${extra.join(', ')}.`);
  }
  const constraints: ManifestConstraints = {};
  if (raw.maxBrightness !== undefined) {
    const value = raw.maxBrightness;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 1
    ) {
      errors.push('maxBrightness must be above 0 and at most 1.');
    } else {
      constraints.maxBrightness = value;
    }
  }
  if (raw.reduceFlashing !== undefined) {
    if (typeof raw.reduceFlashing !== 'boolean') {
      errors.push('reduceFlashing must be true or false.');
    } else {
      constraints.reduceFlashing = raw.reduceFlashing;
    }
  }
  return constraints;
}

/** Validate an untrusted value as a version 1 manifest. */
export function parseExperienceManifest(raw: unknown): ManifestParseResult {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['A configuration must be a JSON object.'] };
  }
  if (typeof raw.version !== 'number') {
    return { ok: false, errors: ['This configuration has no format version.'] };
  }
  if (raw.version !== EXPERIENCE_MANIFEST_VERSION) {
    return {
      ok: false,
      errors: [
        `This configuration uses format version ${describeNumber(raw.version)}, which this version of Stims can't read. It reads version ${EXPERIENCE_MANIFEST_VERSION}.`,
      ],
    };
  }

  const errors: string[] = [];
  const extra = unknownKeys(raw, TOP_LEVEL_KEYS);
  if (extra.length > 0) errors.push(`Unknown fields: ${extra.join(', ')}.`);

  const { id, title, renderer, source, driver, seed } = raw;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    errors.push(
      'id must be 1 to 64 lowercase letters, digits or hyphens, starting with a letter or digit.',
    );
  }
  if (
    title !== undefined &&
    (typeof title !== 'string' ||
      Array.from(title).length > MAX_MANIFEST_TITLE_LENGTH)
  ) {
    errors.push(
      `title must be text of at most ${MAX_MANIFEST_TITLE_LENGTH} characters.`,
    );
  }
  if (renderer !== 'milkdrop') {
    errors.push('renderer must be "milkdrop".');
  }
  if (!isAutonomousDriver(driver)) {
    errors.push('driver must be autonomous, touch or still.');
  }
  if (
    typeof seed !== 'number' ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff
  ) {
    errors.push('seed must be a whole number from 0 to 4294967295.');
  }

  if (!isPlainObject(source)) {
    errors.push('source must name a scene and its revision.');
    return { ok: false, errors };
  }
  const sourceExtra = unknownKeys(source, ['id', 'revision']);
  if (sourceExtra.length > 0) {
    errors.push(`source has unknown fields: ${sourceExtra.join(', ')}.`);
  }
  if (
    typeof source.revision !== 'string' ||
    !REVISION_PATTERN.test(source.revision)
  ) {
    errors.push('source.revision must be a content hash of the scene.');
  }
  const experience =
    typeof source.id === 'string' ? findReferenceExperience(source.id) : null;
  if (!experience) {
    errors.push(`Unknown scene ${describeValue(source.id)}.`);
    return { ok: false, errors };
  }

  const parameters = parseParameters(raw.parameters, experience, errors);

  const modulators: ManifestModulator[] = [];
  if (raw.modulators !== undefined) {
    if (!Array.isArray(raw.modulators)) {
      errors.push('modulators must be a list.');
    } else if (raw.modulators.length > MAX_MANIFEST_MODULATORS) {
      errors.push(
        `A configuration can have at most ${MAX_MANIFEST_MODULATORS} modulators.`,
      );
    } else {
      raw.modulators.forEach((entry, index) => {
        const modulator = parseModulator(entry, index, experience, errors);
        if (modulator) modulators.push(modulator);
      });
    }
  }

  const constraints = parseConstraints(raw.constraints, errors);

  if (errors.length > 0) return { ok: false, errors };
  const manifest: ExperienceManifest = {
    version: 1,
    id: id as string,
    renderer: 'milkdrop',
    source: { id: experience.id, revision: source.revision as string },
    driver: driver as AutonomousDriver,
    seed: seed as number,
    parameters,
    modulators,
    constraints,
  };
  if (typeof title === 'string') manifest.title = title;
  return { ok: true, manifest };
}

/** Canonical JSON: fixed key order, so equal manifests serialise equally. */
export function serializeExperienceManifest(
  manifest: ExperienceManifest,
): string {
  const experience = findReferenceExperience(manifest.source.id);
  const order = experience?.controls.map((control) => control.variable) ?? [];
  const parameters: Record<string, number> = {};
  for (const variable of order) {
    const value = manifest.parameters[variable];
    if (value !== undefined) parameters[variable] = value;
  }
  const constraints: ManifestConstraints = {};
  if (manifest.constraints.maxBrightness !== undefined) {
    constraints.maxBrightness = manifest.constraints.maxBrightness;
  }
  if (manifest.constraints.reduceFlashing !== undefined) {
    constraints.reduceFlashing = manifest.constraints.reduceFlashing;
  }
  return JSON.stringify({
    version: manifest.version,
    id: manifest.id,
    ...(manifest.title !== undefined ? { title: manifest.title } : {}),
    renderer: manifest.renderer,
    source: { id: manifest.source.id, revision: manifest.source.revision },
    driver: manifest.driver,
    seed: manifest.seed,
    parameters,
    modulators: manifest.modulators.map((modulator) => ({
      target: modulator.target,
      source: {
        kind: 'lfo',
        shape: modulator.source.shape,
        hz: modulator.source.hz,
        phase: modulator.source.phase,
      },
      depth: modulator.depth,
    })),
    constraints,
  });
}

/** Parse manifest JSON text, bounded in size before it is read. */
export function parseExperienceManifestJson(text: string): ManifestParseResult {
  if (strToU8(text).length > MAX_MANIFEST_JSON_BYTES) {
    return {
      ok: false,
      errors: [
        `This configuration is larger than ${MAX_MANIFEST_JSON_BYTES} bytes.`,
      ],
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['This configuration is not valid JSON.'] };
  }
  return parseExperienceManifest(raw);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

function base64UrlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/u.test(text)) return null;
  const bare = text.replace(/-/gu, '+').replace(/_/gu, '/');
  try {
    const binary = atob(`${bare}${'='.repeat((4 - (bare.length % 4)) % 4)}`);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** A compact token for a link: compressed canonical JSON, URL-safe. */
export function encodeExperienceManifest(manifest: ExperienceManifest): string {
  const compressed = deflateSync(
    strToU8(serializeExperienceManifest(manifest)),
  );
  return `${MANIFEST_TOKEN_PREFIX}${base64UrlEncode(compressed)}`;
}

/**
 * Longest token body accepted. Deflate adds a few bytes of framing to input
 * it cannot shrink, and base64 adds a third.
 */
const MAX_TOKEN_BODY_LENGTH = Math.ceil(
  ((MAX_MANIFEST_JSON_BYTES + 64) * 4) / 3,
);

/** Decode a link token. Untrusted: every limit is checked before parsing. */
export function decodeExperienceManifest(token: string): ManifestParseResult {
  const trimmed = token.trim();
  if (!trimmed.startsWith(MANIFEST_TOKEN_PREFIX)) {
    return {
      ok: false,
      errors: [
        "This link's configuration is in a format this version of Stims can't read.",
      ],
    };
  }
  const body = trimmed.slice(MANIFEST_TOKEN_PREFIX.length);
  if (body.length > MAX_TOKEN_BODY_LENGTH) {
    return { ok: false, errors: ["This link's configuration is too large."] };
  }
  const bytes = base64UrlDecode(body);
  if (!bytes) {
    return { ok: false, errors: ["This link's configuration is damaged."] };
  }
  let inflated: Uint8Array | null;
  try {
    inflated = boundedInflate(bytes, {
      maxInputBytes: MAX_MANIFEST_JSON_BYTES + 64,
      maxOutputBytes: MAX_MANIFEST_JSON_BYTES,
    });
  } catch {
    return { ok: false, errors: ["This link's configuration is damaged."] };
  }
  if (inflated === null) {
    return { ok: false, errors: ["This link's configuration is too large."] };
  }
  return parseExperienceManifestJson(strFromU8(inflated));
}

export type RevisionCheck =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'revision'; message: string };

/**
 * Compare a manifest's source reference with the scene that is actually
 * available, so a configuration never silently runs on different code.
 */
export function checkManifestSource(
  manifest: ExperienceManifest,
  availableSource: string | null,
): RevisionCheck {
  const experience = findReferenceExperience(manifest.source.id);
  const title = experience?.title ?? manifest.source.id;
  if (availableSource === null) {
    return {
      ok: false,
      reason: 'missing',
      message: `${title} isn't available here, so this configuration can't be restored.`,
    };
  }
  if (sourceRevisionOf(availableSource) !== manifest.source.revision) {
    return {
      ok: false,
      reason: 'revision',
      message: `This configuration was saved for a different revision of ${title}, so it was not applied.`,
    };
  }
  return { ok: true };
}

/** Build a manifest for the scene as it is now, with the given choices. */
export function createExperienceManifest(options: {
  id: string;
  title?: string;
  experience: ReferenceExperience;
  source: string;
  driver: AutonomousDriver;
  seed: number;
  parameters?: Record<string, number>;
  modulators?: ManifestModulator[];
  constraints?: ManifestConstraints;
}): ManifestParseResult {
  return parseExperienceManifest({
    version: EXPERIENCE_MANIFEST_VERSION,
    id: options.id,
    ...(options.title !== undefined ? { title: options.title } : {}),
    renderer: 'milkdrop',
    source: {
      id: options.experience.id,
      revision: sourceRevisionOf(options.source),
    },
    driver: options.driver,
    seed: options.seed,
    parameters: options.parameters ?? {},
    modulators: options.modulators ?? [],
    constraints: options.constraints ?? {},
  });
}

export interface ParameterDifference {
  variable: string;
  label: string;
  a: number;
  b: number;
}

/**
 * The control values two configurations of the same scene disagree on,
 * defaults filled in. Empty when they start the same.
 */
export function compareManifestParameters(
  a: ExperienceManifest,
  b: ExperienceManifest,
): ParameterDifference[] {
  const experience = findReferenceExperience(a.source.id);
  if (!experience || a.source.id !== b.source.id) return [];
  const differences: ParameterDifference[] = [];
  for (const control of experience.controls) {
    const valueA = a.parameters[control.variable] ?? control.default;
    const valueB = b.parameters[control.variable] ?? control.default;
    if (valueA !== valueB) {
      differences.push({
        variable: control.variable,
        label: control.label,
        a: valueA,
        b: valueB,
      });
    }
  }
  return differences;
}
