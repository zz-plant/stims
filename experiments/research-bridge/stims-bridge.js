/**
 * Stims research bridge: a small client for the toil.fyi embed's postMessage
 * protocol, for experiment software (jsPsych, PsychoJS) that shows a Stims
 * scene for a set time and logs what happened.
 *
 * No dependencies and no build step: load it as an ES module in any current
 * browser. It talks only to the embed it creates, checks the origin of every
 * reply, and sends nothing anywhere else.
 */

export const BRIDGE_VERSION = '0.1.0';
export const DEFAULT_ORIGIN = 'https://toil.fyi';
/** Longest exposure a trial may ask for. Longer viewing is a different study. */
export const MAX_EXPOSURE_MS = 120000;
/** Flash ratings the gate accepts by default: measured, and no flash found. */
export const SAFE_FLASH_RATINGS = Object.freeze(['none']);

const REPLY_TYPES = ['toil:status', 'toil:telemetry'];
const CONFIG_PREFIX = 'x1~';
const CONFIG_PATTERN = /^x1~[A-Za-z0-9_-]+$/u;
const MAX_CONFIG_LENGTH = 6000;

function isUnit(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * The embed address for a study. Comfort settings ride on the URL because the
 * app only lets a link lower brightness and motion, and only turn reduce
 * flashing on, never off: a study can make the stage calmer, never harsher.
 * No preset goes in the URL; the bridge loads it while the stage is hidden.
 */
export function buildEmbedUrl({
  origin = DEFAULT_ORIGIN,
  brightness,
  motion,
  reduceFlashing = true,
  config,
} = {}) {
  const url = new URL('/', origin);
  url.searchParams.set('embed', 'true');
  if (brightness !== undefined && brightness !== null) {
    if (!isUnit(brightness)) throw new RangeError('brightness must be a number from 0 to 1.');
    url.searchParams.set('brightness', String(brightness));
  }
  if (motion !== undefined && motion !== null) {
    if (!isUnit(motion)) throw new RangeError('motion must be a number from 0 to 1.');
    url.searchParams.set('motion', String(motion));
  }
  if (reduceFlashing) url.searchParams.set('reduceFlashing', '1');
  if (config !== undefined && config !== null) {
    if (!isConfigToken(config)) {
      throw new TypeError('config must be an experience configuration token starting "x1~".');
    }
    url.searchParams.set('config', config);
  }
  return url.toString();
}

export function isConfigToken(value) {
  return (
    typeof value === 'string' &&
    value.length <= MAX_CONFIG_LENGTH &&
    CONFIG_PATTERN.test(value)
  );
}

/**
 * Reads an experience configuration token (the `x1~…` in a Stims link) back
 * into its manifest, so a trial can log exactly which scene and dial values it
 * showed. Tokens are raw DEFLATE of the manifest JSON in URL-safe base64.
 * Returns null when the browser can't inflate or the token is damaged.
 */
export async function decodeConfigToken(token) {
  if (!isConfigToken(token) || typeof DecompressionStream !== 'function') return null;
  try {
    const bare = token.slice(CONFIG_PREFIX.length).replace(/-/gu, '+').replace(/_/gu, '/');
    const padded = `${bare}${'='.repeat((4 - (bare.length % 4)) % 4)}`;
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const text = await new Response(stream).text();
    if (text.length > 4096) return null;
    const manifest = JSON.parse(text);
    return manifest && typeof manifest === 'object' ? manifest : null;
  } catch {
    return null;
  }
}

/**
 * Flash gate. `ratings` maps preset id to its measured flash risk (a snapshot
 * made with fetch-flash-ratings.mjs, or any object of the same shape). An id
 * that is missing or unmeasured fails: unmeasured is never assumed calm.
 */
export function checkFlashRating(presetId, ratings, accepted = SAFE_FLASH_RATINGS) {
  const id = String(presetId ?? '').trim().toLowerCase();
  // Accept the snapshot file as written ({ source, fetchedAt, ratings }) or
  // its bare ratings map.
  const map = ratings && typeof ratings === 'object' && ratings.ratings ? ratings.ratings : ratings;
  const entry = map && typeof map === 'object' && Object.hasOwn(map, id) ? map[id] : undefined;
  const level = typeof entry === 'string' ? entry : entry?.flashRiskLevel ?? null;
  if (!level) {
    return { ok: false, level: null, reason: `No flash measurement for "${id}", so it isn't shown.` };
  }
  if (!accepted.includes(level)) {
    return { ok: false, level, reason: `"${id}" is rated ${level} for flashing, so it isn't shown.` };
  }
  return { ok: true, level, reason: null };
}

/** Mean and minimum frame rate, the backend seen most, and every preset seen. */
export function summarizeTelemetry(samples) {
  const fps = samples.map((sample) => sample.fps).filter((value) => Number.isFinite(value));
  const backends = new Map();
  const presets = [];
  for (const sample of samples) {
    if (sample.backend) backends.set(sample.backend, (backends.get(sample.backend) ?? 0) + 1);
    if (sample.presetId && !presets.includes(sample.presetId)) presets.push(sample.presetId);
  }
  let backend = null;
  let most = 0;
  for (const [name, count] of backends) {
    if (count > most) {
      backend = name;
      most = count;
    }
  }
  return {
    samples: samples.length,
    fps_mean: fps.length ? Math.round((fps.reduce((a, b) => a + b, 0) / fps.length) * 10) / 10 : null,
    fps_min: fps.length ? Math.min(...fps) : null,
    backend,
    preset_ids: presets,
  };
}

/**
 * One embedded stage, kept for the whole session. The iframe sits in a fixed,
 * full-window host above the experiment page and is hidden between trials:
 * moving an iframe in the DOM reloads it, and a fresh boot per trial would
 * cost seconds. Pointer events are off so the participant's keys stay with the
 * experiment page, and so nothing inside the stage can be clicked.
 */
export class StimsEmbed {
  constructor({
    origin = DEFAULT_ORIGIN,
    brightness,
    motion,
    reduceFlashing = true,
    config,
    parent,
    timeoutMs = 30000,
    background = '#000',
  } = {}) {
    this.origin = new URL(origin).origin;
    this.url = buildEmbedUrl({ origin: this.origin, brightness, motion, reduceFlashing, config });
    this.comfort = {
      brightness: brightness ?? null,
      motion: motion ?? null,
      reduce_flashing: Boolean(reduceFlashing),
    };
    this.config = config ?? null;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.nextId = 0;
    this.readyPromise = null;
    this.destroyed = false;
    /** Set once the stage has been told to switch presets without a blend. */
    this.cutTransitions = false;

    const host = document.createElement('div');
    host.className = 'stims-bridge-host';
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483000',
      background,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      visibility: 'hidden',
    });

    const iframe = document.createElement('iframe');
    iframe.src = this.url;
    iframe.title = 'Stims stimulus';
    iframe.tabIndex = -1;
    // No microphone or screen capture: a study stage plays silence or the
    // demo track, never the room.
    iframe.allow = 'autoplay';
    Object.assign(iframe.style, {
      border: '0',
      width: '100%',
      flex: '1 1 auto',
      pointerEvents: 'none',
      background,
    });

    host.appendChild(iframe);
    (parent ?? document.body).appendChild(host);
    this.host = host;
    this.iframe = iframe;

    this.onMessage = (event) => this.handleMessage(event);
    window.addEventListener('message', this.onMessage);
  }

  handleMessage(event) {
    if (event.source !== this.iframe.contentWindow) return;
    if (event.origin !== this.origin) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || !REPLY_TYPES.includes(data.type)) return;
    const entry = this.pending.get(data.requestId);
    if (!entry) return;
    this.pending.delete(data.requestId);
    clearTimeout(entry.timer);
    entry.resolve(data);
  }

  /** Posts one command and resolves with its reply. Rejects on timeout. */
  send(message, { timeoutMs = this.timeoutMs } = {}) {
    if (this.destroyed) return Promise.reject(new Error('The stage was closed.'));
    const target = this.iframe.contentWindow;
    if (!target) return Promise.reject(new Error('The stage has not loaded.'));
    this.nextId += 1;
    const requestId = `stims-bridge-${this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`No reply to ${message.type} within ${timeoutMs} ms.`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      target.postMessage({ ...message, requestId }, this.origin);
    });
  }

  /** Resolves once the embed answers at all, retrying while it boots. */
  ready({ timeoutMs = this.timeoutMs, pollMs = 750 } = {}) {
    if (!this.readyPromise) {
      const started = Date.now();
      const attempt = async () => {
        while (!this.destroyed) {
          try {
            return await this.send({ type: 'toil:request_telemetry' }, { timeoutMs: pollMs });
          } catch {
            if (Date.now() - started > timeoutMs) {
              throw new Error(`The stage at ${this.origin} did not answer within ${timeoutMs} ms.`);
            }
          }
        }
        throw new Error('The stage was closed.');
      };
      this.readyPromise = attempt();
      // A failed boot can be retried by calling ready() again.
      this.readyPromise.catch(() => {
        this.readyPromise = null;
      });
    }
    return this.readyPromise;
  }

  loadPreset(presetId) {
    return this.send({ type: 'toil:load_preset', presetId });
  }

  setFields(fields) {
    return this.send({ type: 'toil:set_fields', fields });
  }

  setAudio(source) {
    return this.send({ type: 'toil:set_audio', source });
  }

  run(id, params) {
    return this.send(params ? { type: 'toil:run', id, params } : { type: 'toil:run', id });
  }

  telemetry(options) {
    return this.send({ type: 'toil:request_telemetry' }, options);
  }

  /**
   * Polls telemetry every `intervalMs` until stopped. A poll still waiting
   * when the next is due is skipped and counted, rather than piling up.
   * `t` is milliseconds since `zero` (a performance.now() reading).
   */
  sampleTelemetry({ intervalMs = 500, zero = performance.now() } = {}) {
    const samples = [];
    let missed = 0;
    let inFlight = false;
    const tick = () => {
      if (inFlight) {
        missed += 1;
        return;
      }
      inFlight = true;
      const asked = performance.now();
      this.telemetry({ timeoutMs: Math.max(intervalMs * 4, 1000) })
        .then((reply) => {
          samples.push({
            t: Math.round(asked - zero),
            fps: Number.isFinite(reply.fps) ? reply.fps : null,
            backend: reply.backend ?? null,
            audioEnergy: Number.isFinite(reply.audioEnergy) ? reply.audioEnergy : null,
            presetId: reply.currentPresetId ?? null,
          });
        })
        .catch(() => {
          missed += 1;
        })
        .finally(() => {
          inFlight = false;
        });
    };
    tick();
    const timer = setInterval(tick, intervalMs);
    return {
      stop: () => {
        clearInterval(timer);
        return { samples: samples.slice(), missed };
      },
    };
  }

  /** Shows the stage and resolves with the performance.now() of the first
   * frame painted after it became visible. */
  show() {
    this.host.style.visibility = 'visible';
    this.host.removeAttribute('aria-hidden');
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())));
    });
  }

  hide() {
    this.host.style.visibility = 'hidden';
    this.host.setAttribute('aria-hidden', 'true');
  }

  /** The area under the stage, for a prompt or a stop button. */
  get overlay() {
    return this.host;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('message', this.onMessage);
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('The stage was closed.'));
    }
    this.pending.clear();
    this.host.remove();
  }
}

let sharedStage = null;

function stageMatches(stage, options) {
  return (
    stage &&
    !stage.destroyed &&
    stage.origin === new URL(options.origin ?? DEFAULT_ORIGIN).origin &&
    stage.comfort.brightness === (options.brightness ?? null) &&
    stage.comfort.motion === (options.motion ?? null) &&
    stage.comfort.reduce_flashing === (options.reduceFlashing !== false) &&
    stage.config === (options.config ?? null)
  );
}

/**
 * The session's one stage, made on first use and reused while the origin,
 * comfort settings and configuration stay the same. Asking with different
 * ones closes the old stage and boots a new one. Starts booting at once.
 */
export function getSharedStage(options = {}) {
  if (!stageMatches(sharedStage, options)) {
    sharedStage?.destroy();
    sharedStage = new StimsEmbed(options);
  }
  sharedStage.ready().catch(() => {});
  return sharedStage;
}

/** Closes the shared stage. Call it when the study ends. */
export function closeSharedStage() {
  sharedStage?.destroy();
  sharedStage = null;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One presentation, from flash gate to offset, for any experiment tool.
 *
 * Returns at once with:
 * - `result`: resolves with the trial's data (it never rejects; a problem is
 *   `status: 'not_shown'` with a `reason`);
 * - `onset`: resolves with the performance.now() of the first painted frame,
 *   or null when nothing was shown;
 * - `record(key)`: logs a response against onset (ignored outside the
 *   stimulus);
 * - `stop()`: ends the trial at once and marks it stopped, before or after
 *   onset;
 * - `data` and `ended`: the same data object and whether the trial is over,
 *   for tools that poll each frame rather than await.
 *
 * Give exactly one of `preset` (a catalog id, optionally with `fields`) or
 * `config` (an `x1~` experience configuration token).
 *
 * During the stimulus a strip under the stage shows `prompt` (HTML) and a
 * button labelled `stopLabel` that calls `stop()`. An empty `stopLabel` hides
 * the button; keep a stop key in that case. Keys are left to the caller, so
 * each experiment tool can use its own keyboard handling and clock.
 */
export function runStimsTrial({
  preset = null,
  config = null,
  fields = null,
  exposureMs = 10000,
  settleMs = 750,
  flashRatings = null,
  acceptedFlashRatings = SAFE_FLASH_RATINGS,
  skipFlashCheck = false,
  telemetryIntervalMs = 500,
  origin = DEFAULT_ORIGIN,
  brightness = null,
  motion = null,
  reduceFlashing = true,
  responseEndsTrial = false,
  prompt = null,
  stopLabel = 'Stop',
} = {}) {
  const startedAt = performance.now();
  const data = {
    bridge_version: BRIDGE_VERSION,
    status: 'not_shown',
    reason: null,
    preset: typeof preset === 'string' ? preset.trim() : null,
    config: config ?? null,
    config_manifest: null,
    fields: fields ?? null,
    fields_applied: null,
    flash_check: null,
    flash_rating: null,
    comfort: { brightness, motion, reduce_flashing: reduceFlashing !== false },
    exposure_ms: null,
    onset_ms: null,
    shown_ms: null,
    stopped: false,
    responses: [],
    response: null,
    rt: null,
    telemetry: [],
    telemetry_missed: 0,
    fps_mean: null,
    fps_min: null,
    backend: null,
    preset_drifted: null,
  };

  let stage = null;
  let footer = null;
  let onsetAt = null;
  let sampler = null;
  let timer = null;
  let ended = false;
  let resolveResult;
  let resolveOnset;
  const result = new Promise((resolve) => {
    resolveResult = resolve;
  });
  const onset = new Promise((resolve) => {
    resolveOnset = resolve;
  });

  const end = (status, reason = null) => {
    if (ended) return;
    ended = true;
    const offset = performance.now();
    clearTimeout(timer);
    stage?.hide();
    footer?.remove();
    const telemetry = sampler ? sampler.stop() : { samples: [], missed: 0 };
    const summary = summarizeTelemetry(telemetry.samples);
    data.status = status;
    if (reason) data.reason = reason;
    data.stopped = status === 'stopped';
    data.shown_ms = onsetAt === null ? 0 : Math.round(offset - onsetAt);
    data.telemetry = telemetry.samples;
    data.telemetry_missed = telemetry.missed;
    data.fps_mean = summary.fps_mean;
    data.fps_min = summary.fps_min;
    data.backend = summary.backend;
    data.preset_drifted =
      data.preset && summary.preset_ids.length > 0
        ? summary.preset_ids.some((id) => id !== data.preset)
        : null;
    data.response = data.responses[0]?.key ?? null;
    data.rt = data.responses[0]?.rt ?? null;
    if (onsetAt === null) resolveOnset(null);
    resolveResult(data);
  };

  const prepare = async () => {
    const hasPreset = Boolean(data.preset);
    const hasConfig = config !== null && config !== undefined;
    if (hasPreset === hasConfig) return 'Give exactly one of preset or config.';
    if (hasConfig && !isConfigToken(config)) {
      return 'config must be an experience configuration token starting "x1~".';
    }
    if (hasConfig && fields) {
      return 'fields apply to presets; a configuration carries its own dial values.';
    }
    const ms = Number(exposureMs);
    if (!Number.isFinite(ms) || ms < 100) return 'exposureMs must be at least 100.';
    data.exposure_ms = Math.min(Math.round(ms), MAX_EXPOSURE_MS);

    let sceneId = hasPreset ? data.preset.toLowerCase() : null;
    if (hasConfig) {
      data.config_manifest = await decodeConfigToken(config);
      sceneId = data.config_manifest?.source?.id ?? null;
    }

    if (skipFlashCheck) {
      data.flash_check = 'skipped';
    } else {
      if (!sceneId) return "This browser couldn't read the configuration, so its scene can't be checked.";
      const gate = checkFlashRating(sceneId, flashRatings, acceptedFlashRatings);
      data.flash_rating = gate.level;
      if (!gate.ok) {
        data.flash_check = 'failed';
        return flashRatings ? gate.reason : `${gate.reason} Pass flash ratings from fetch-flash-ratings.mjs.`;
      }
      data.flash_check = 'passed';
    }
    if (ended) return null;

    stage = getSharedStage({ origin, brightness, motion, reduceFlashing, config });
    await stage.ready();
    // A stopped trial sends nothing more, so it can't race the next one.
    if (ended) return null;

    if (hasPreset) {
      if (!stage.cutTransitions) {
        // Instant switches: a blend would show the previous trial's scene.
        const cut = await stage.run('transition-cut');
        if (!cut.success) return `The stage refused instant transitions: ${cut.reason ?? 'no reason given'}.`;
        stage.cutTransitions = true;
      }
      if (ended) return null;
      const loaded = await stage.loadPreset(data.preset);
      if (ended) return null;
      if (!loaded.success) return loaded.reason ?? 'The stage refused the preset.';
      if (typeof loaded.presetId === 'string') data.preset = loaded.presetId;
      if (fields && Object.keys(fields).length > 0) {
        const applied = await stage.setFields(fields);
        data.fields_applied = Boolean(applied.success);
        if (!applied.success) return applied.reason ?? 'The stage refused the fields.';
      }
    } else if (!(await waitForFrames(stage))) {
      return 'The configuration never started rendering.';
    }

    await wait(Math.max(0, Number(settleMs) || 0));
    return null;
  };

  prepare()
    .then(async (problem) => {
      if (ended) return;
      if (problem) {
        end('not_shown', problem);
        return;
      }
      footer = buildFooter(prompt, stopLabel, () => end('stopped'));
      if (footer) stage.overlay.appendChild(footer);
      const painted = await stage.show();
      if (ended) {
        stage.hide();
        footer?.remove();
        return;
      }
      onsetAt = painted;
      data.onset_ms = Math.round(onsetAt - startedAt);
      sampler = stage.sampleTelemetry({
        intervalMs: Math.max(100, Number(telemetryIntervalMs) || 500),
        zero: onsetAt,
      });
      timer = setTimeout(() => end('completed'), data.exposure_ms);
      resolveOnset(onsetAt);
    })
    .catch((error) => end('not_shown', error instanceof Error ? error.message : String(error)));

  return {
    result,
    onset,
    /** The trial's data object; complete once `result` has resolved (which
     * happens synchronously inside `stop()`). */
    data,
    /** True once the trial has ended. */
    get ended() {
      return ended;
    },
    record(key) {
      if (ended || onsetAt === null) return false;
      data.responses.push({ key, rt: Math.round(performance.now() - onsetAt) });
      if (responseEndsTrial) end('completed');
      return true;
    },
    stop() {
      end('stopped');
    },
  };
}

function buildFooter(prompt, stopLabel, onStop) {
  if (!prompt && !stopLabel) return null;
  const footer = document.createElement('div');
  footer.className = 'stims-bridge-footer';
  Object.assign(footer.style, {
    display: 'flex',
    gap: '1rem',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '0.75rem 1rem',
    color: '#ddd',
    font: '16px/1.4 system-ui, sans-serif',
    width: '100%',
    boxSizing: 'border-box',
  });
  if (prompt) {
    const text = document.createElement('div');
    text.innerHTML = prompt;
    footer.appendChild(text);
  }
  if (stopLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = stopLabel;
    Object.assign(button.style, { font: 'inherit', padding: '0.4rem 1rem' });
    button.addEventListener('click', onStop);
    footer.appendChild(button);
  }
  return footer;
}

/** A configuration starts on boot rather than by command, so wait until the
 * stage reports frames. */
async function waitForFrames(stage, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const reply = await stage.telemetry({ timeoutMs: 2000 });
      if (Number.isFinite(reply.fps) && reply.fps > 0) return true;
    } catch {
      // Still booting; ask again.
    }
    await wait(250);
  }
  return false;
}
