import type { StimsEmbed } from './stims-bridge.js';

export declare function preloadStims(options?: {
  origin?: string;
  brightness?: number | null;
  motion?: number | null;
  reduce_flashing?: boolean;
  reduceFlashing?: boolean;
  config?: string | null;
}): StimsEmbed;
export declare function closeStims(): void;

interface JsPsychLike {
  finishTrial(data?: Record<string, unknown>): void;
  pluginAPI: {
    getKeyboardResponse(options: {
      callback_function: (info: { key: string; rt: number | null }) => void;
      valid_responses: unknown;
      rt_method?: string;
      persist?: boolean;
      allow_held_key?: boolean;
    }): unknown;
    cancelKeyboardResponse(listener: unknown): void;
    compareKeys(a: string | null, b: string | null): boolean;
  };
}

declare class StimsPlugin {
  static info: {
    name: string;
    version: string;
    parameters: Record<string, { type: number; default?: unknown }>;
  };
  constructor(jsPsych: JsPsychLike);
  trial(displayElement: HTMLElement, trial: Record<string, unknown>): void;
}

export default StimsPlugin;
