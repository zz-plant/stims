/**
 * E2E: a tab capture whose picture never starts playing still becomes the
 * sound source, and the next switch is not refused (#2001).
 *
 * Chrome can leave play() pending for good on the detached element that
 * feeds a captured tab's picture to the stage. The switch waited on it with
 * no limit, so the tab never took over and every later pick of a source
 * answered "Another audio source is still starting." The share picker and
 * the stuck play() are both stubbed in the page: headless Chromium has no
 * picker to answer, and the hang depends on the tab being captured.
 */
import { afterAll, beforeAll, expect } from 'bun:test';
import { type Browser, chromium, type Page } from 'playwright';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { closeQuietly, withDeadline } from './deadline.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { WEBGL_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5213;
const SERVER_URL = `http://127.0.0.1:${TEST_PORT}`;
const LAUNCH_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 180_000;

let devServer: DevServerHandle | null = null;
let browser: Browser | null = null;

beforeAll(async () => {
  if (!hasChromium) return;
  devServer = await startDevServer({ port: TEST_PORT });
  browser = await withDeadline(
    chromium.launch({ args: WEBGL_RENDERER_ARGS }),
    LAUNCH_TIMEOUT_MS,
    'launching Chromium',
  );
}, 120_000);

afterAll(async () => {
  if (browser) await closeQuietly(browser);
  browser = null;
  await devServer?.stop();
  devServer = null;
}, 30_000);

/** A share that hands back a picture and a sound track, as Chrome's does
 * once a tab is picked, and a play() that never settles for that picture. */
function stubTabShare() {
  const mediaDevices = navigator.mediaDevices as MediaDevices;
  mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    canvas.getContext('2d')?.fillRect(0, 0, 64, 64);
    const picture = canvas.captureStream(5);
    const context = new AudioContext();
    const tone = context.createOscillator();
    const sink = context.createMediaStreamDestination();
    tone.connect(sink);
    tone.start();
    return new MediaStream([
      ...picture.getVideoTracks(),
      ...sink.stream.getAudioTracks(),
    ]);
  };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    const source = this.srcObject;
    if (source instanceof MediaStream && source.getVideoTracks().length > 0) {
      return new Promise<void>(() => {});
    }
    return play.call(this);
  };
}

async function waitForSource(page: Page, source: string) {
  await page.waitForFunction(
    (expected) => window.stimState?.getState().audioSource === expected,
    source,
    { timeout: 45_000 },
  );
}

async function clickWhenEnabled(page: Page, selector: string) {
  await page.waitForFunction(
    (target) => {
      const button = document.querySelector(target) as HTMLButtonElement | null;
      return Boolean(button) && !button?.disabled;
    },
    selector,
    { timeout: 60_000 },
  );
  await page.click(selector, { timeout: 30_000 });
}

/** Switch the way a listener does once something plays: the audio menu. */
async function pickFromAudioMenu(page: Page, source: string) {
  const item = `[data-action="audio-${source}"]:visible`;
  if ((await page.locator(item).count()) === 0) {
    // The stage hides its controls while it plays; a moving pointer brings
    // them back.
    await page.mouse.move(600, 400);
    await page.mouse.move(640, 760, { steps: 5 });
    await page.click('[data-action="audio-status"]:visible', {
      timeout: 30_000,
    });
  }
  await page.click(item, { timeout: 30_000 });
}

requiredBrowserTest(
  'a tab whose picture never plays still takes over, and frees the next switch',
  async () => {
    if (!browser) throw new Error('Chromium did not launch');
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        window.localStorage.setItem('stims:onboarding-complete', 'true');
      });
      await page.addInitScript(stubTabShare);
      await page.goto(`${SERVER_URL}/?agent=true`, { timeout: 30_000 });

      await clickWhenEnabled(page, '#use-demo-audio');
      await waitForSource(page, 'demo');

      await pickFromAudioMenu(page, 'tab');
      await waitForSource(page, 'tab');

      await pickFromAudioMenu(page, 'demo');
      await waitForSource(page, 'demo');
      expect(await page.evaluate(() => window.stimState?.getState())).toEqual(
        expect.objectContaining({ audioActive: true, audioSource: 'demo' }),
      );
    } finally {
      await closeQuietly(context);
    }
  },
  { timeout: TEST_TIMEOUT_MS },
);
