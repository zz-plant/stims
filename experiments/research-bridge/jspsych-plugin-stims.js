/**
 * jsPsych plugin: show a Stims scene at set dials for a set time, record the
 * participant's key presses against stimulus onset, and log the stage's
 * telemetry alongside them.
 *
 * Works with jsPsych 7.1 or later, including 8. Load it as an ES module:
 *
 *   import StimsPlugin, { preloadStims } from './jspsych-plugin-stims.js';
 *
 * Nothing is shown unless it passes the flash gate (see README.md), and the
 * participant can stop any trial at once with the stop key or the Stop button.
 */

import {
  BRIDGE_VERSION,
  closeSharedStage,
  DEFAULT_ORIGIN,
  getSharedStage,
  runStimsTrial,
  SAFE_FLASH_RATINGS,
} from './stims-bridge.js';

// jsPsych's ParameterType values. They are the same numbers in 7 and 8, so the
// plugin needs no import from jsPsych itself.
const BOOL = 0;
const STRING = 1;
const INT = 2;
const FLOAT = 3;
const KEY = 5;
const KEYS = 6;
const HTML_STRING = 8;
const OBJECT = 12;

const info = {
  name: 'stims',
  version: BRIDGE_VERSION,
  parameters: {
    /** Catalog id of the preset to show. Give this or `config`. */
    preset: { type: STRING, default: null },
    /** An experience configuration token (`x1~…` from a Stims link): one of
     * the reference scenes with its dial values. Give this or `preset`. */
    config: { type: STRING, default: null },
    /** Preset fields to set before onset, such as `{ zoom: 1.02 }`. */
    fields: { type: OBJECT, default: null },
    /** How long the scene stays up, in milliseconds (at most 120000). */
    exposure_ms: { type: INT, default: 10000 },
    /** Hidden time after the scene loads and before onset, so the first
     * frames the participant sees are settled. */
    settle_ms: { type: INT, default: 750 },
    /** Keys recorded during the stimulus. `NO_KEYS` records none. */
    choices: { type: KEYS, default: 'NO_KEYS' },
    /** End the trial on the first recorded key. */
    response_ends_trial: { type: BOOL, default: false },
    /** Ends the trial at once and marks it stopped. */
    stop_key: { type: KEY, default: 'escape' },
    /** Label of the always-visible stop button; empty hides it. */
    stop_label: { type: STRING, default: 'Stop' },
    /** Shown under the stage during the stimulus. */
    prompt: { type: HTML_STRING, default: null },
    /** Shown on the experiment page while the scene loads. */
    loading_message: { type: HTML_STRING, default: '<p>Loading…</p>' },
    /** Map of preset id to flash rating, from fetch-flash-ratings.mjs. */
    flash_ratings: { type: OBJECT, default: null },
    /** Ratings the flash gate accepts. Default: only "none". */
    accepted_flash_ratings: { type: STRING, array: true, default: SAFE_FLASH_RATINGS.slice() },
    /** Turn the flash gate off. Recorded in the data as skipped. Only for
     * stimuli the researcher has measured some other way. */
    skip_flash_check: { type: BOOL, default: false },
    /** Stage comfort: brightness ceiling and motion scale (0 to 1, lower is
     * calmer), and the live flash governor. These can only make the stage
     * calmer than the app's defaults. */
    brightness: { type: FLOAT, default: null },
    motion: { type: FLOAT, default: null },
    reduce_flashing: { type: BOOL, default: true },
    /** Poll the stage's telemetry this often, in milliseconds. */
    telemetry_interval_ms: { type: INT, default: 500 },
    /** Where the stage comes from. */
    origin: { type: STRING, default: DEFAULT_ORIGIN },
  },
};

/**
 * Starts the stage early (on a consent or instructions screen, say) so the
 * first trial doesn't wait for the app to boot. Takes the same comfort and
 * origin options as a trial; a trial with different ones starts a new stage.
 */
export function preloadStims(options = {}) {
  return getSharedStage({
    origin: options.origin,
    brightness: options.brightness,
    motion: options.motion,
    reduceFlashing: options.reduce_flashing ?? options.reduceFlashing,
    config: options.config,
  });
}

/** Removes the stage. Call it when the study ends. */
export function closeStims() {
  closeSharedStage();
}

class StimsPlugin {
  static info = info;

  constructor(jsPsych) {
    this.jsPsych = jsPsych;
  }

  trial(display_element, trial) {
    display_element.innerHTML = trial.loading_message ?? '';
    const api = this.jsPsych.pluginAPI;

    const run = runStimsTrial({
      preset: trial.preset,
      config: trial.config,
      fields: trial.fields,
      exposureMs: trial.exposure_ms,
      settleMs: trial.settle_ms,
      flashRatings: trial.flash_ratings,
      acceptedFlashRatings: trial.accepted_flash_ratings,
      skipFlashCheck: trial.skip_flash_check,
      telemetryIntervalMs: trial.telemetry_interval_ms,
      origin: trial.origin ?? DEFAULT_ORIGIN,
      brightness: trial.brightness,
      motion: trial.motion,
      reduceFlashing: trial.reduce_flashing,
      responseEndsTrial: trial.response_ends_trial,
      prompt: trial.prompt,
      stopLabel: trial.stop_label,
    });

    const choices = trial.choices;
    const recordAll = choices === 'ALL_KEYS';
    const allowed = Array.isArray(choices) ? choices : [];
    // Listen from the start so the stop key also works while the scene loads.
    const listener = api.getKeyboardResponse({
      callback_function: ({ key }) => {
        if (trial.stop_key && api.compareKeys(key, trial.stop_key)) {
          run.stop();
          return;
        }
        if (recordAll || allowed.some((choice) => api.compareKeys(key, choice))) {
          run.record(key);
        }
      },
      valid_responses: 'ALL_KEYS',
      rt_method: 'performance',
      persist: true,
      allow_held_key: false,
    });

    run.result.then((data) => {
      api.cancelKeyboardResponse(listener);
      display_element.innerHTML = '';
      this.jsPsych.finishTrial(data);
    });
  }
}

export default StimsPlugin;
