/**
 * Runtime-validated contracts for the Cloudflare edge API (`functions/api/*`).
 *
 * Two directions, two different tools — deliberately:
 *
 * - **Responses we receive** are untrusted input (a stale deployment, a proxy
 *   that rewrote the body, an error page served as JSON). Those get a runtime
 *   `parse`/`safeParse` at the boundary, replacing the `as` casts that used to
 *   assert a shape nobody checked.
 * - **Payloads we send**, and responses the worker itself builds, are our own
 *   data. Those get compile-time `satisfies` against the inferred type — the
 *   drift is caught by `bun run typecheck`, with no runtime cost on an edge
 *   hot path and no new way for a request to fail.
 *
 * Lives in `core/` rather than `frontend/` because the consumers do: the
 * visual-search and telemetry callers are `src/js/core/services/*`, and the
 * dependency-cruiser boundary rules forbid `core` importing from `frontend`.
 *
 * These used to be zod schemas. zod reached the client boot bundle through
 * sync-session (edge-contracts → SyncRoomCreateResponseSchema) and pulled
 * ~350 KB of minified code into `vendor-other` to validate five small shapes.
 * The validators below expose the same `parse`/`safeParse` surface and
 * inferred types as the schemas they replace, so the client and the edge keep
 * one source of truth with no runtime dependency.
 */

type ParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: Error };

interface ContractSchema<T> {
  parse(input: unknown): T;
  safeParse(input: unknown): ParseResult<T>;
}

function contractSchema<T>(
  validate: (input: unknown) => T | null,
): ContractSchema<T> {
  return {
    parse(input) {
      const value = validate(input);
      if (value === null) {
        throw new Error('Invalid contract payload');
      }
      return value;
    },
    safeParse(input) {
      try {
        return { success: true, data: this.parse(input) };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

// --- POST /api/visual-search ---------------------------------------------

export type VisualSearchRequest = {
  description: string;
  /** Returns the raw query embedding instead of running the vector search. */
  embedOnly?: boolean;
  /**
   * How many matches to return, 1–{@link MAX_VISUAL_SEARCH_RESULTS}.
   *
   * The finder panel shows a short list and wants the default. "Nearby"
   * wants a deep one: it plays the best match that is not among the
   * recently-played, so its usable supply is the result count minus the
   * recency window — measured on the deployed index, a fixed five ran out
   * after four presses.
   */
  topK?: number;
};

/** Default result count: the size of the finder panel's list. */
export const DEFAULT_VISUAL_SEARCH_RESULTS = 5;

/**
 * Ceiling on requested matches. Vectorize charges per queried vector and the
 * endpoint is rate-limited but public, so the count is clamped server-side
 * rather than trusted from the client.
 */
export const MAX_VISUAL_SEARCH_RESULTS = 30;

/** Clamps a requested count onto the supported range. */
export function clampVisualSearchResults(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_VISUAL_SEARCH_RESULTS;
  }
  return Math.min(MAX_VISUAL_SEARCH_RESULTS, Math.max(1, Math.floor(value)));
}

export const VisualSearchRequestSchema = contractSchema<VisualSearchRequest>(
  (input) => {
    if (!isObject(input)) return null;
    if (!isString(input.description) || input.description.length < 3) {
      return null;
    }
    if (input.embedOnly !== undefined && !isBoolean(input.embedOnly)) {
      return null;
    }
    if (input.topK !== undefined && typeof input.topK !== 'number') {
      return null;
    }
    const result: VisualSearchRequest = { description: input.description };
    if (input.embedOnly !== undefined) {
      result.embedOnly = input.embedOnly;
    }
    if (input.topK !== undefined) {
      result.topK = clampVisualSearchResults(input.topK);
    }
    return result;
  },
);

export type VisualSearchMatch = {
  presetId: string;
  score: number;
};

export const VisualSearchMatchSchema = contractSchema<VisualSearchMatch>(
  (input) => {
    if (!isObject(input)) return null;
    if (!isString(input.presetId) || !isNumber(input.score)) return null;
    return { presetId: input.presetId, score: input.score };
  },
);

export type VisualSearchResponse = {
  results: VisualSearchMatch[];
  /** Present only when Vectorize served the query; absent on the D1 fallback. */
  source?: 'vectorize';
};

export const VisualSearchResponseSchema = contractSchema<VisualSearchResponse>(
  (input) => {
    if (!isObject(input)) return null;
    if (!Array.isArray(input.results)) return null;
    const results: VisualSearchMatch[] = [];
    for (const item of input.results) {
      const match = VisualSearchMatchSchema.parse(item);
      results.push(match);
    }
    let source: 'vectorize' | undefined;
    if (input.source !== undefined) {
      if (input.source !== 'vectorize') return null;
      source = 'vectorize';
    }
    return source ? { results, source } : { results };
  },
);

export type VisualSearchEmbedResponse = {
  embedding: number[];
};

export const VisualSearchEmbedResponseSchema =
  contractSchema<VisualSearchEmbedResponse>((input) => {
    if (!isObject(input)) return null;
    if (!Array.isArray(input.embedding)) return null;
    const embedding = input.embedding.filter(isNumber);
    if (embedding.length !== input.embedding.length) return null;
    return { embedding };
  });

// --- POST /api/telemetry --------------------------------------------------

export type TelemetryEvent = {
  event: string;
  renderer?: 'webgpu' | 'webgl2' | 'webgl1' | 'canvas';
  fps?: number;
  audioLatencyMs?: number;
  presetId?: string;
  /** Milliseconds a preset stayed on screen (preset-dwell / preset-skip). */
  dwellMs?: number;
  error?: string;
  /** How the screen is held when the event fires (telemetry-context.ts). */
  orientation?: (typeof TELEMETRY_ORIENTATIONS)[number];
  device?: (typeof TELEMETRY_DEVICES)[number];
  /** How a hinge divides the window; absent unless the browser reports one. */
  fold?: (typeof TELEMETRY_FOLDS)[number];
  /** The audio source that is live, or 'none'. */
  audioSource?: (typeof TELEMETRY_AUDIO_SOURCES)[number];
  /** Where this page load came from, by the referrer's host only. */
  arrival?: (typeof TELEMETRY_ARRIVALS)[number];
  /** Which control an `action:<id>` event was run from (action-telemetry.ts). */
  surface?: (typeof TELEMETRY_SURFACES)[number];
  /** The operating system's family, never its version. */
  os?: (typeof TELEMETRY_OS_FAMILIES)[number];
  /** What renders the page, whatever the browser is called. */
  engine?: (typeof TELEMETRY_ENGINES)[number];
  /** The engine's major version, and nothing finer. */
  engineMajor?: number;
  /** Set only inside an Android WebView, such as an in-app browser. */
  androidWebView?: boolean;
  /**
   * Why a preset ran at the rate it did (preset-dwell / preset-skip). Averages
   * over the rendered frames of that view, in milliseconds; a field is absent
   * when nothing measured it, such as GPU time without timestamp queries.
   */
  simulationMs?: number;
  renderMs?: number;
  gpuMs?: number;
  /** Gap between frames. Absent under a power-saver cap, which sets the gap. */
  cadenceMs?: number;
  /** The adaptive quality step and render scale when the view ended. */
  qualityStep?: (typeof TELEMETRY_QUALITY_STEPS)[number];
  renderScale?: number;
  /** Whether Reduce flashing was sampling the stage when the view ended. */
  flashGuard?: (typeof TELEMETRY_FLASH_GUARD_STATES)[number];
  /** Where it read pixels: 'main' is the slow synchronous fallback. */
  flashSampler?: (typeof TELEMETRY_FLASH_SAMPLERS)[number];
  /**
   * A Core Web Vital (`vital-lcp`, `vital-inp`, `vital-cls`; see
   * web-vitals-telemetry.ts). LCP and INP are milliseconds, CLS is unitless.
   */
  vitalValue?: number;
  /** How the page was reached; a prerender or bfcache restore starts later. */
  navigationType?: (typeof TELEMETRY_NAVIGATION_TYPES)[number];
  /** Which kind of app page the visit loaded, never its address. */
  page?: (typeof TELEMETRY_PAGES)[number];
  /*
   * The fields below ride only on a `field-report` row, sent only by a
   * visitor who turned Field reports on (core/services/field-reports.ts).
   * The endpoint drops them from every other event.
   */
  /** Frame rate at the 5th and 50th percentile of this view's frames. */
  fpsP5?: number;
  fpsP50?: number;
  /** JavaScript heap in use, in MB, where the browser says (Chromium). */
  heapMb?: number;
  /** Textures the renderer holds when the view ends. */
  gpuTextures?: number;
  /** navigator.deviceMemory: the browser's own coarse bucket, in GB. */
  deviceMemoryGb?: number;
  /** Flashes the flash guard counted during the view, and how long it dimmed. */
  flashes?: number;
  dimmedMs?: number;
  /** The deploy's commit, its first seven hex digits read as a number. */
  build?: number;
  /** Which view of this page load the report is: 1 for the first preset. */
  viewIndex?: number;
  /** The GPU's maker and how weak it is, never its name. */
  gpuClass?: (typeof TELEMETRY_GPU_CLASSES)[number];
};

/** GPU makers a field report can name; anything else is `other`. */
export const TELEMETRY_GPU_VENDORS = [
  'apple',
  'adreno',
  'mali',
  'powervr',
  'intel',
  'amd',
  'nvidia',
  'software',
  'other',
  'unknown',
] as const;

/** A vendor alone, or with the weak-GPU tier from core/gpu-name.ts. */
export const TELEMETRY_GPU_CLASSES = TELEMETRY_GPU_VENDORS.flatMap(
  (vendor) => [vendor, `${vendor}-mid`, `${vendor}-low`] as const,
);

/** The numeric field-report fields, in the order they are stored. */
export const FIELD_REPORT_NUMBER_FIELDS = [
  'fpsP5',
  'fpsP50',
  'heapMb',
  'gpuTextures',
  'deviceMemoryGb',
  'flashes',
  'dimmedMs',
  'build',
  'viewIndex',
] as const;

const RENDERER_VALUES = ['webgpu', 'webgl2', 'webgl1', 'canvas'] as const;

/** Mirrors the adaptive quality controller's steps, which are typed by it. */
export const TELEMETRY_QUALITY_STEPS = [
  'ultra',
  'full',
  'balanced',
  'reduced',
  'low',
  'minimal',
  'floor',
] as const;
export const TELEMETRY_FLASH_GUARD_STATES = ['on', 'off'] as const;
export const TELEMETRY_FLASH_SAMPLERS = ['worker', 'main'] as const;

export const TELEMETRY_ORIENTATIONS = [
  'portrait',
  'landscape',
  'square',
] as const;
export const TELEMETRY_DEVICES = ['phone', 'tablet', 'desktop'] as const;
export const TELEMETRY_FOLDS = ['book', 'laptop'] as const;
export const TELEMETRY_AUDIO_SOURCES = [
  'none',
  'demo',
  'file',
  'microphone',
  'tab',
  'youtube',
] as const;
export const TELEMETRY_ARRIVALS = [
  'search',
  'assistant',
  'social',
  'internal',
  'other',
  'none',
] as const;
/**
 * Where an action was run from. `dock` is the stage bar and its folded
 * state, `menu` its More actions list; the rest are the panels and inputs
 * that run actions by id.
 */
export const TELEMETRY_SURFACES = [
  'dock',
  'menu',
  'palette',
  'key',
  'gesture',
  'pad',
  'landing',
  'browse',
  'editor',
  'settings',
  'cue',
  'other',
] as const;
export const TELEMETRY_OS_FAMILIES = [
  'android',
  'ios',
  'windows',
  'macos',
  'linux',
  'other',
] as const;
export const TELEMETRY_ENGINES = [
  'chromium',
  'webkit',
  'gecko',
  'other',
] as const;
/** The web-vitals library's spellings, minus soft navigations (not sent). */
export const TELEMETRY_NAVIGATION_TYPES = [
  'navigate',
  'reload',
  'back-forward',
  'back-forward-cache',
  'prerender',
  'restore',
] as const;
/**
 * `preset` is a `?preset=` deep link, `hub` a curated `/discover/…` or author
 * page, `embed` any of the chromeless flags the middleware frames.
 */
export const TELEMETRY_PAGES = [
  'home',
  'preset',
  'hub',
  'embed',
  'other',
] as const;

/**
 * A whole number in a major version's range. The endpoint is public, so this
 * also keeps a finer number from being stored in the version's place.
 */
export function isTelemetryEngineMajor(input: unknown): input is number {
  return (
    typeof input === 'number' &&
    Number.isInteger(input) &&
    input >= 1 &&
    input <= 999
  );
}

function isOneOf<T extends string>(
  values: readonly T[],
  input: unknown,
): input is T {
  return (
    typeof input === 'string' && (values as readonly string[]).includes(input)
  );
}

export const TelemetryEventSchema = contractSchema<TelemetryEvent>((input) => {
  if (!isObject(input)) return null;
  if (!isString(input.event) || input.event.length < 1) return null;
  const result: TelemetryEvent = { event: input.event };
  if (input.renderer !== undefined) {
    if (
      !RENDERER_VALUES.includes(
        input.renderer as (typeof RENDERER_VALUES)[number],
      )
    ) {
      return null;
    }
    result.renderer = input.renderer as TelemetryEvent['renderer'];
  }
  if (input.fps !== undefined) {
    if (!isNumber(input.fps)) return null;
    result.fps = input.fps;
  }
  if (input.audioLatencyMs !== undefined) {
    if (!isNumber(input.audioLatencyMs)) return null;
    result.audioLatencyMs = input.audioLatencyMs;
  }
  if (input.presetId !== undefined) {
    if (!isString(input.presetId)) return null;
    result.presetId = input.presetId;
  }
  if (input.dwellMs !== undefined) {
    if (!isNumber(input.dwellMs)) return null;
    result.dwellMs = input.dwellMs;
  }
  if (input.error !== undefined) {
    if (!isString(input.error)) return null;
    result.error = input.error;
  }
  if (input.orientation !== undefined) {
    if (!isOneOf(TELEMETRY_ORIENTATIONS, input.orientation)) return null;
    result.orientation = input.orientation;
  }
  if (input.device !== undefined) {
    if (!isOneOf(TELEMETRY_DEVICES, input.device)) return null;
    result.device = input.device;
  }
  if (input.fold !== undefined) {
    if (!isOneOf(TELEMETRY_FOLDS, input.fold)) return null;
    result.fold = input.fold;
  }
  if (input.audioSource !== undefined) {
    if (!isOneOf(TELEMETRY_AUDIO_SOURCES, input.audioSource)) return null;
    result.audioSource = input.audioSource;
  }
  if (input.arrival !== undefined) {
    if (!isOneOf(TELEMETRY_ARRIVALS, input.arrival)) return null;
    result.arrival = input.arrival;
  }
  if (input.surface !== undefined) {
    if (!isOneOf(TELEMETRY_SURFACES, input.surface)) return null;
    result.surface = input.surface;
  }
  if (input.os !== undefined) {
    if (!isOneOf(TELEMETRY_OS_FAMILIES, input.os)) return null;
    result.os = input.os;
  }
  if (input.engine !== undefined) {
    if (!isOneOf(TELEMETRY_ENGINES, input.engine)) return null;
    result.engine = input.engine;
  }
  if (input.engineMajor !== undefined) {
    if (!isTelemetryEngineMajor(input.engineMajor)) return null;
    result.engineMajor = input.engineMajor;
  }
  if (input.androidWebView !== undefined) {
    if (!isBoolean(input.androidWebView)) return null;
    result.androidWebView = input.androidWebView;
  }
  for (const field of [
    'simulationMs',
    'renderMs',
    'gpuMs',
    'cadenceMs',
    'renderScale',
  ] as const) {
    if (input[field] !== undefined) {
      if (!isNumber(input[field])) return null;
      result[field] = input[field];
    }
  }
  if (input.qualityStep !== undefined) {
    if (!isOneOf(TELEMETRY_QUALITY_STEPS, input.qualityStep)) return null;
    result.qualityStep = input.qualityStep;
  }
  if (input.flashGuard !== undefined) {
    if (!isOneOf(TELEMETRY_FLASH_GUARD_STATES, input.flashGuard)) return null;
    result.flashGuard = input.flashGuard;
  }
  if (input.flashSampler !== undefined) {
    if (!isOneOf(TELEMETRY_FLASH_SAMPLERS, input.flashSampler)) return null;
    result.flashSampler = input.flashSampler;
  }
  if (input.vitalValue !== undefined) {
    if (!isNumber(input.vitalValue)) return null;
    result.vitalValue = input.vitalValue;
  }
  if (input.navigationType !== undefined) {
    if (!isOneOf(TELEMETRY_NAVIGATION_TYPES, input.navigationType)) {
      return null;
    }
    result.navigationType = input.navigationType;
  }
  if (input.page !== undefined) {
    if (!isOneOf(TELEMETRY_PAGES, input.page)) return null;
    result.page = input.page;
  }
  for (const field of FIELD_REPORT_NUMBER_FIELDS) {
    if (input[field] !== undefined) {
      if (!isNumber(input[field])) return null;
      result[field] = input[field];
    }
  }
  if (input.gpuClass !== undefined) {
    if (!isOneOf(TELEMETRY_GPU_CLASSES, input.gpuClass)) return null;
    result.gpuClass = input.gpuClass;
  }
  return result;
});

// --- POST /api/rooms (sync-room worker) -----------------------------------

export type SyncRoomCreateResponse = {
  room: string;
  hostKey: string;
};

export const SyncRoomCreateResponseSchema =
  contractSchema<SyncRoomCreateResponse>((input) => {
    if (!isObject(input)) return null;
    if (!isString(input.room) || input.room.length < 1) return null;
    if (!isString(input.hostKey) || input.hostKey.length < 1) return null;
    return { room: input.room, hostKey: input.hostKey };
  });

// --- GET /api/oembed ------------------------------------------------------

/**
 * oEmbed 1.0 `rich` response. Consumed by Notion/Discord/Slack/Reddit rather
 * than by our own frontend, so the contract's job here is to stop the worker
 * from silently dropping a field an embed consumer requires — every optional
 * marking below matches what `functions/api/oembed.ts` may legitimately omit.
 */
export type OEmbedResponse = {
  type: 'rich';
  version: '1.0';
  title: string;
  author_name: string;
  author_url: string;
  provider_name: string;
  provider_url: string;
  cache_age: number;
  thumbnail_url: string;
  thumbnail_width: number;
  thumbnail_height: number;
  html: string;
  width: number;
  height: number;
};

const OEMBED_STRING_KEYS = [
  'title',
  'author_name',
  'author_url',
  'provider_name',
  'provider_url',
  'thumbnail_url',
  'html',
] as const;
const OEMBED_NUMBER_KEYS = [
  'cache_age',
  'thumbnail_width',
  'thumbnail_height',
  'width',
  'height',
] as const;

export const OEmbedResponseSchema = contractSchema<OEmbedResponse>((input) => {
  if (!isObject(input)) return null;
  if (input.type !== 'rich' || input.version !== '1.0') return null;
  for (const key of OEMBED_STRING_KEYS) {
    if (!isString(input[key])) return null;
  }
  for (const key of OEMBED_NUMBER_KEYS) {
    if (!isNumber(input[key])) return null;
  }
  return {
    type: 'rich',
    version: '1.0',
    title: input.title as string,
    author_name: input.author_name as string,
    author_url: input.author_url as string,
    provider_name: input.provider_name as string,
    provider_url: input.provider_url as string,
    cache_age: input.cache_age as number,
    thumbnail_url: input.thumbnail_url as string,
    thumbnail_width: input.thumbnail_width as number,
    thumbnail_height: input.thumbnail_height as number,
    html: input.html as string,
    width: input.width as number,
    height: input.height as number,
  };
});
