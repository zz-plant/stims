import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import StimsPlugin from '../../experiments/research-bridge/jspsych-plugin-stims.js';
import {
  buildEmbedUrl,
  checkFlashRating,
  closeSharedStage,
  getSharedStage,
  runStimsTrial,
  summarizeTelemetry,
} from '../../experiments/research-bridge/stims-bridge.js';

// A small fake page: enough DOM for the bridge's host, iframe and stop button,
// and a fake stage behind the iframe that answers the embed protocol.

const ORIGIN = 'https://toil.fyi';

type Listener = (event: unknown) => void;

class FakeElement {
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, Listener[]>();
  innerHTML = '';
  textContent = '';
  className = '';
  constructor(readonly tagName: string) {}
  get childElementCount() {
    return this.children.length;
  }
  appendChild(child: FakeElement) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  click() {
    for (const listener of this.listeners.get('click') ?? []) listener({});
  }
  find(predicate: (el: FakeElement) => boolean): FakeElement | null {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const deep = child.find(predicate);
      if (deep) return deep;
    }
    return null;
  }
}

type StageMessage = { type: string; requestId: string; [key: string]: unknown };

interface FakeStage {
  sent: StageMessage[];
  presetId: string | null;
  refuse: Set<string>;
}

function installFakePage() {
  const windowListeners: Listener[] = [];
  const stage: FakeStage = { sent: [], presetId: null, refuse: new Set() };
  const body = new FakeElement('body');

  const fakeWindow = {
    addEventListener: (type: string, listener: Listener) => {
      if (type === 'message') windowListeners.push(listener);
    },
    removeEventListener: (type: string, listener: Listener) => {
      const index = windowListeners.indexOf(listener);
      if (type === 'message' && index >= 0) windowListeners.splice(index, 1);
    },
  };

  const fakeDocument = {
    body,
    createElement(tag: string) {
      const element = new FakeElement(tag) as FakeElement & {
        contentWindow?: unknown;
      };
      if (tag === 'iframe') {
        const contentWindow = {
          postMessage(message: StageMessage, targetOrigin: string) {
            expect(targetOrigin).toBe(ORIGIN);
            stage.sent.push(message);
            const reply = answer(stage, message);
            setTimeout(() => {
              for (const listener of [...windowListeners]) {
                listener({
                  source: contentWindow,
                  origin: ORIGIN,
                  data: reply,
                });
              }
            }, 1);
          },
        };
        element.contentWindow = contentWindow;
      }
      return element;
    },
  };

  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };
  Object.assign(globalThis, {
    window: fakeWindow,
    document: fakeDocument,
    requestAnimationFrame: (callback: (time: number) => void) =>
      setTimeout(() => callback(performance.now()), 1),
  });
  return {
    stage,
    body,
    restore() {
      Object.assign(globalThis, saved);
    },
  };
}

function answer(stage: FakeStage, message: StageMessage) {
  const base = { requestId: message.requestId };
  if (message.type === 'toil:request_telemetry') {
    return {
      ...base,
      type: 'toil:telemetry',
      fps: 60,
      backend: 'webgl',
      audioEnergy: 0,
      currentPresetId: stage.presetId,
      quality: 'balanced',
      timestamp: Date.now(),
    };
  }
  if (stage.refuse.has(message.type)) {
    return { ...base, type: 'toil:status', success: false, reason: 'Refused.' };
  }
  if (message.type === 'toil:load_preset') {
    stage.presetId = String(message.presetId);
    return {
      ...base,
      type: 'toil:status',
      success: true,
      presetId: stage.presetId,
    };
  }
  return { ...base, type: 'toil:status', success: true };
}

const RATINGS = {
  source: 'test',
  fetchedAt: null,
  ratings: {
    'calm-preset': { flashRiskLevel: 'none' },
    'busy-preset': { flashRiskLevel: 'high' },
    'unmeasured-preset': { flashRiskLevel: null },
  },
};

function until(condition: () => boolean) {
  return new Promise<void>((resolve) => {
    const check = () => (condition() ? resolve() : setTimeout(check, 5));
    check();
  });
}

let page: ReturnType<typeof installFakePage>;

beforeEach(() => {
  page = installFakePage();
});

afterEach(() => {
  closeSharedStage();
  page.restore();
});

describe('flash gate', () => {
  test('shows only presets measured as calm', () => {
    expect(checkFlashRating('calm-preset', RATINGS).ok).toBe(true);
    expect(checkFlashRating('CALM-PRESET', RATINGS.ratings).ok).toBe(true);
    expect(checkFlashRating('busy-preset', RATINGS)).toMatchObject({
      ok: false,
      level: 'high',
    });
    expect(checkFlashRating('unmeasured-preset', RATINGS).ok).toBe(false);
    expect(checkFlashRating('missing-preset', RATINGS).ok).toBe(false);
    expect(checkFlashRating('calm-preset', null).ok).toBe(false);
  });

  test('takes a wider set of ratings only when asked', () => {
    expect(checkFlashRating('busy-preset', RATINGS, ['none', 'high']).ok).toBe(
      true,
    );
  });

  test('ignores keys inherited from Object.prototype', () => {
    expect(checkFlashRating('constructor', {}).ok).toBe(false);
  });
});

describe('embed URL', () => {
  test('carries comfort settings and never a preset', () => {
    const url = new URL(
      buildEmbedUrl({ origin: ORIGIN, brightness: 0.8, reduceFlashing: true }),
    );
    expect(url.searchParams.get('embed')).toBe('true');
    expect(url.searchParams.get('brightness')).toBe('0.8');
    expect(url.searchParams.get('reduceFlashing')).toBe('1');
    expect(url.searchParams.has('preset')).toBe(false);
  });

  test('refuses comfort values outside 0 to 1', () => {
    expect(() => buildEmbedUrl({ origin: ORIGIN, brightness: 2 })).toThrow();
  });
});

describe('runStimsTrial', () => {
  test('refuses an unrated preset without building a stage', async () => {
    const run = runStimsTrial({ preset: 'busy-preset', flashRatings: RATINGS });
    const data = await run.result;
    expect(data.status).toBe('not_shown');
    expect(data.flash_check).toBe('failed');
    expect(data.reason).toContain('high');
    expect(page.body.children).toHaveLength(0);
    expect(await run.onset).toBeNull();
  });

  test('loads, shows and times a calm preset', async () => {
    const run = runStimsTrial({
      preset: 'calm-preset',
      flashRatings: RATINGS,
      exposureMs: 150,
      settleMs: 0,
      telemetryIntervalMs: 100,
      brightness: 0.8,
      prompt: 'Press space',
    });
    const onset = await run.onset;
    expect(typeof onset).toBe('number');
    expect(run.record(' ')).toBe(true);
    const data = await run.result;

    expect(data.status).toBe('completed');
    expect(data.flash_check).toBe('passed');
    expect(data.flash_rating).toBe('none');
    expect(data.exposure_ms).toBe(150);
    expect(data.shown_ms).toBeGreaterThanOrEqual(140);
    expect(data.responses).toHaveLength(1);
    expect(data.response).toBe(' ');
    expect(data.rt).toBeGreaterThanOrEqual(0);
    expect(data.telemetry.length).toBeGreaterThan(0);
    expect(data.backend).toBe('webgl');
    expect(data.preset_drifted).toBe(false);
    expect(data.comfort.brightness).toBe(0.8);

    // Instant transitions go after the first load, once the engine exists.
    const types = page.stage.sent.map((message) => message.type);
    const cut = types.indexOf('toil:run');
    const load = types.indexOf('toil:load_preset');
    expect(load).toBeGreaterThan(-1);
    expect(cut).toBeGreaterThan(load);
    expect(page.stage.sent[cut]?.id).toBe('transition-cut');

    const host = page.body.children[0];
    expect(host?.style.visibility).toBe('hidden');
    expect(
      host?.find((el) => el.className === 'stims-bridge-footer'),
    ).toBeNull();
    expect(run.record(' ')).toBe(false);
  });

  test('the stop button ends the trial at once', async () => {
    const run = runStimsTrial({
      preset: 'calm-preset',
      flashRatings: RATINGS,
      exposureMs: 60000,
      settleMs: 0,
    });
    await run.onset;
    const button = page.body.find((el) => el.tagName === 'button');
    expect(button?.textContent).toBe('Stop');
    button?.click();
    const data = await run.result;
    expect(data.status).toBe('stopped');
    expect(data.stopped).toBe(true);
    expect(data.shown_ms).toBeLessThan(1000);
    expect(page.body.children[0]?.style.visibility).toBe('hidden');
  });

  test('stopping before onset shows nothing and sends no preset', async () => {
    const run = runStimsTrial({
      preset: 'calm-preset',
      flashRatings: RATINGS,
      exposureMs: 1000,
    });
    run.stop();
    const data = await run.result;
    expect(data.status).toBe('stopped');
    expect(data.shown_ms).toBe(0);
    expect(await run.onset).toBeNull();
    // The trial was waiting on the stage's boot when it was stopped. Once that
    // settles (its continuation runs before ours), it must send nothing more.
    await getSharedStage().ready();
    expect(page.stage.sent.some((m) => m.type === 'toil:load_preset')).toBe(
      false,
    );
    expect(page.body.children[0]?.style.visibility).toBe('hidden');
  });

  test('reports a preset the stage refuses', async () => {
    page.stage.refuse.add('toil:load_preset');
    const data = await runStimsTrial({
      preset: 'calm-preset',
      flashRatings: RATINGS,
      settleMs: 0,
    }).result;
    expect(data.status).toBe('not_shown');
    expect(data.reason).toBe('Refused.');
  });

  test('asks for a preset', async () => {
    const data = await runStimsTrial({ flashRatings: RATINGS }).result;
    expect(data.status).toBe('not_shown');
    expect(data.reason).toBe('Give a preset id.');
  });
});

describe('summarizeTelemetry', () => {
  test('averages frame rate and lists every preset seen', () => {
    const summary = summarizeTelemetry([
      { t: 0, fps: 60, backend: 'webgpu', audioEnergy: 0, presetId: 'a' },
      { t: 500, fps: 30, backend: 'webgpu', audioEnergy: 0, presetId: 'b' },
      { t: 1000, fps: null, backend: 'webgl', audioEnergy: 0, presetId: 'a' },
    ]);
    expect(summary).toMatchObject({
      samples: 3,
      fps_mean: 45,
      fps_min: 30,
      backend: 'webgpu',
      preset_ids: ['a', 'b'],
    });
  });
});

describe('jsPsych plugin', () => {
  function fakeJsPsych() {
    const finished: Record<string, unknown>[] = [];
    let keyCallback:
      | ((info: { key: string; rt: number | null }) => void)
      | null = null;
    let cancelled = false;
    const jsPsych = {
      finishTrial: (data?: Record<string, unknown>) => {
        finished.push(data ?? {});
      },
      pluginAPI: {
        getKeyboardResponse: (options: {
          callback_function: (info: { key: string; rt: number | null }) => void;
        }) => {
          keyCallback = options.callback_function;
          return 'listener';
        },
        cancelKeyboardResponse: () => {
          cancelled = true;
        },
        compareKeys: (a: string | null, b: string | null) =>
          String(a).toLowerCase() === String(b).toLowerCase(),
      },
    };
    return {
      jsPsych,
      finished,
      press: (key: string) => keyCallback?.({ key, rt: null }),
      get cancelled() {
        return cancelled;
      },
    };
  }

  // Telemetry sampling starts only once onset is set, so a telemetry request
  // after the preset load means the stimulus is up and recording keys.
  function onsetReached() {
    return until(() => {
      const types = page.stage.sent.map((message) => message.type);
      const load = types.lastIndexOf('toil:load_preset');
      return load >= 0 && types.indexOf('toil:request_telemetry', load) > load;
    });
  }

  const defaults = Object.fromEntries(
    Object.entries(StimsPlugin.info.parameters).map(([name, spec]) => [
      name,
      spec.default,
    ]),
  );

  test('records chosen keys, ignores others, and stops on Escape', async () => {
    const fake = fakeJsPsych();
    const display = new FakeElement('div') as unknown as HTMLElement;
    new StimsPlugin(fake.jsPsych).trial(display, {
      ...defaults,
      preset: 'calm-preset',
      flash_ratings: RATINGS,
      choices: [' '],
      settle_ms: 0,
      exposure_ms: 60000,
    });
    await onsetReached();
    fake.press(' ');
    fake.press('x');
    fake.press('Escape');
    await until(() => fake.finished.length > 0);

    expect(fake.finished).toHaveLength(1);
    const data = fake.finished[0] as Record<string, unknown>;
    expect(data.status).toBe('stopped');
    expect(data.responses).toHaveLength(1);
    expect(data.response).toBe(' ');
    expect(fake.cancelled).toBe(true);
  });

  test('shares one stage across trials and cuts transitions once', async () => {
    for (let i = 0; i < 2; i += 1) {
      const fake = fakeJsPsych();
      const display = new FakeElement('div') as unknown as HTMLElement;
      new StimsPlugin(fake.jsPsych).trial(display, {
        ...defaults,
        preset: 'calm-preset',
        flash_ratings: RATINGS,
        settle_ms: 0,
        exposure_ms: 100,
      });
      await until(() => fake.finished.length > 0);
      expect(fake.finished[0]?.status).toBe('completed');
    }
    expect(page.body.children).toHaveLength(1);
    expect(page.stage.sent.filter((m) => m.type === 'toil:run')).toHaveLength(
      1,
    );
    expect(
      page.stage.sent.filter((m) => m.type === 'toil:load_preset'),
    ).toHaveLength(2);
  });
});
