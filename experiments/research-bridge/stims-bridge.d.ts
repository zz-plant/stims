export declare const BRIDGE_VERSION: string;
export declare const DEFAULT_ORIGIN: string;
export declare const MAX_EXPOSURE_MS: number;
export declare const SAFE_FLASH_RATINGS: readonly string[];

export interface ComfortOptions {
  origin?: string;
  brightness?: number | null;
  motion?: number | null;
  reduceFlashing?: boolean;
  config?: string | null;
}

export declare function buildEmbedUrl(options?: ComfortOptions): string;
export declare function isConfigToken(value: unknown): boolean;
export declare function decodeConfigToken(
  token: string,
): Promise<Record<string, unknown> | null>;

export interface FlashRatingEntry {
  flashRiskLevel: string | null;
  measuredAt?: string | null;
  maxTransitionsPerSecondEstimate?: number | null;
}
export type FlashRatings =
  | Record<string, FlashRatingEntry | string | null>
  | {
      source?: string;
      fetchedAt?: string | null;
      ratings: Record<string, FlashRatingEntry | string | null>;
    };

export interface FlashCheck {
  ok: boolean;
  level: string | null;
  reason: string | null;
}
export declare function checkFlashRating(
  presetId: string,
  ratings: FlashRatings | null | undefined,
  accepted?: readonly string[],
): FlashCheck;

export interface TelemetrySample {
  t: number;
  fps: number | null;
  backend: string | null;
  audioEnergy: number | null;
  presetId: string | null;
}
export declare function summarizeTelemetry(samples: TelemetrySample[]): {
  samples: number;
  fps_mean: number | null;
  fps_min: number | null;
  backend: string | null;
  preset_ids: string[];
};

export interface StageReply {
  type: string;
  requestId: string;
  success?: boolean;
  reason?: string;
  [key: string]: unknown;
}

export declare class StimsEmbed {
  constructor(
    options?: ComfortOptions & {
      parent?: HTMLElement;
      timeoutMs?: number;
      background?: string;
    },
  );
  readonly origin: string;
  readonly url: string;
  readonly comfort: {
    brightness: number | null;
    motion: number | null;
    reduce_flashing: boolean;
  };
  readonly config: string | null;
  readonly iframe: HTMLIFrameElement;
  readonly overlay: HTMLElement;
  destroyed: boolean;
  cutTransitions: boolean;
  send(
    message: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<StageReply>;
  ready(options?: { timeoutMs?: number; pollMs?: number }): Promise<StageReply>;
  loadPreset(presetId: string): Promise<StageReply>;
  setFields(fields: Record<string, number>): Promise<StageReply>;
  setAudio(source: 'demo' | 'microphone'): Promise<StageReply>;
  run(id: string, params?: Record<string, unknown>): Promise<StageReply>;
  telemetry(options?: { timeoutMs?: number }): Promise<StageReply>;
  sampleTelemetry(options?: { intervalMs?: number; zero?: number }): {
    stop(): { samples: TelemetrySample[]; missed: number };
  };
  show(): Promise<number>;
  hide(): void;
  destroy(): void;
}

export declare function getSharedStage(options?: ComfortOptions): StimsEmbed;
export declare function closeSharedStage(): void;

export interface StimsTrialData {
  bridge_version: string;
  status: 'completed' | 'stopped' | 'not_shown';
  reason: string | null;
  preset: string | null;
  config: string | null;
  config_manifest: Record<string, unknown> | null;
  fields: Record<string, number> | null;
  fields_applied: boolean | null;
  flash_check: 'passed' | 'failed' | 'skipped' | null;
  flash_rating: string | null;
  comfort: {
    brightness: number | null;
    motion: number | null;
    reduce_flashing: boolean;
  };
  exposure_ms: number | null;
  onset_ms: number | null;
  shown_ms: number | null;
  stopped: boolean;
  responses: { key: string; rt: number }[];
  response: string | null;
  rt: number | null;
  telemetry: TelemetrySample[];
  telemetry_missed: number;
  fps_mean: number | null;
  fps_min: number | null;
  backend: string | null;
  preset_drifted: boolean | null;
}

export interface StimsTrialOptions extends ComfortOptions {
  preset?: string | null;
  fields?: Record<string, number> | null;
  exposureMs?: number;
  settleMs?: number;
  flashRatings?: FlashRatings | null;
  acceptedFlashRatings?: readonly string[];
  skipFlashCheck?: boolean;
  telemetryIntervalMs?: number;
  responseEndsTrial?: boolean;
  prompt?: string | null;
  stopLabel?: string | null;
}

export interface StimsTrial {
  result: Promise<StimsTrialData>;
  onset: Promise<number | null>;
  data: StimsTrialData;
  readonly ended: boolean;
  record(key: string): boolean;
  stop(): void;
}

export declare function runStimsTrial(options?: StimsTrialOptions): StimsTrial;
