/**
 * A silent visual session at phone size (#1788), end to end.
 *
 * The unit suites cover the session's state machine, the clock and the
 * audio handover. What only a real page shows is that a `?driver=` link,
 * on a 390x844 touch viewport, opens a stationary preview, moves only after
 * Start, freezes on Pause, carries on after Resume and returns to the start
 * page on Exit, all without creating an audio context or asking for a
 * microphone. With reduced motion requested, the same link opens on a still
 * picture and waits for Allow motion.
 */
import { afterAll, beforeAll, expect } from 'bun:test';
import { type Browser, chromium, type Page } from 'playwright';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { closeQuietly } from './deadline.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { HEADLESS, SOFTWARE_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5312;
const SERVER_URL = `http://127.0.0.1:${TEST_PORT}`;
const SCENE = 'stims-harmonic-garden';
const STAGE_CANVAS = '.stims-shell__stage-frame canvas';
// The first seconds after the stage mounts still change pixels (sizing and
// the first quality step), with the scene's clock stopped. Measured at
// about 2 s in the cloud browser.
const SETTLE_MS = 4000;
const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
};
let devServer: DevServerHandle | null = null;

beforeAll(
  async () => {
    if (!hasChromium) return;
    devServer = await startDevServer({ port: TEST_PORT });
  },
  { timeout: 60000 },
);

afterAll(async () => {
  const server = devServer;
  devServer = null;
  await server?.stop();
});

/** Counts audio contexts and microphone or camera requests the page makes. */
const COUNT_AUDIO_AND_CAPTURE = () => {
  const counts = { audioContexts: 0, captureRequests: 0 };
  (window as unknown as { __audioProbe: typeof counts }).__audioProbe = counts;
  for (const name of ['AudioContext', 'webkitAudioContext'] as const) {
    const Original = (window as unknown as Record<string, unknown>)[name] as
      | (new (
          ...args: unknown[]
        ) => object)
      | undefined;
    if (!Original) continue;
    (window as unknown as Record<string, unknown>)[name] = class extends (
      Original
    ) {
      constructor(...args: unknown[]) {
        super(...args);
        counts.audioContexts += 1;
      }
    };
  }
  const media = navigator.mediaDevices;
  if (media?.getUserMedia) {
    const original = media.getUserMedia.bind(media);
    media.getUserMedia = (constraints) => {
      counts.captureRequests += 1;
      return original(constraints);
    };
  }
};

const readProbe = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __audioProbe: { audioContexts: number; captureRequests: number };
        }
      ).__audioProbe,
  );

/**
 * Whether the stage changes over `ms`, from two screenshots of the band of
 * the stage above the session controls and notices, so only the picture is
 * compared.
 */
async function stageMoves(page: Page, ms = 1500): Promise<boolean> {
  const clip = { x: 0, y: 120, width: PHONE.viewport.width, height: 360 };
  const before = await page.screenshot({ clip });
  await page.waitForTimeout(ms);
  const after = await page.screenshot({ clip });
  return !before.equals(after);
}

async function openSession(browser: Browser, reducedMotion: boolean) {
  const context = await browser.newContext({
    ...PHONE,
    reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
  });
  await context.addInitScript(COUNT_AUDIO_AND_CAPTURE);
  const page = await context.newPage();
  await page.goto(
    `${SERVER_URL}/?renderer=webgl&preset=${SCENE}&driver=autonomous`,
    { waitUntil: 'domcontentloaded' },
  );
  await page.waitForSelector(STAGE_CANVAS, { timeout: 30000 });
  const controls = page.getByRole('region', { name: 'Visual session' });
  await controls.waitFor({ timeout: 30000 });
  return { page, controls };
}

requiredBrowserTest(
  'a silent session opens still, starts, pauses, resumes and exits without audio',
  async () => {
    const browser = await chromium.launch({
      headless: HEADLESS,
      args: SOFTWARE_RENDERER_ARGS,
    });
    try {
      const { page, controls } = await openSession(browser, false);
      const button = (name: string) =>
        controls.getByRole('button', { name, exact: true });

      // A link chooses the driver but cannot start motion.
      await button('Start').waitFor({ timeout: 30000 });
      await page.waitForTimeout(SETTLE_MS);
      expect(await stageMoves(page)).toBe(false);

      await button('Start').tap();
      await button('Pause').waitFor({ timeout: 10000 });
      expect(await stageMoves(page)).toBe(true);

      await button('Pause').tap();
      await button('Resume').waitFor({ timeout: 10000 });
      await page.waitForTimeout(500);
      expect(await stageMoves(page)).toBe(false);

      await button('Resume').tap();
      await button('Pause').waitFor({ timeout: 10000 });
      expect(await stageMoves(page)).toBe(true);

      expect(await readProbe(page)).toEqual({
        audioContexts: 0,
        captureRequests: 0,
      });

      await button('Exit').tap();
      await controls.waitFor({ state: 'detached', timeout: 10000 });
      expect(await readProbe(page)).toEqual({
        audioContexts: 0,
        captureRequests: 0,
      });
    } finally {
      await closeQuietly(browser);
    }
  },
  { timeout: 120000 },
);

requiredBrowserTest(
  'with reduced motion requested, the same link opens on a still picture',
  async () => {
    const browser = await chromium.launch({
      headless: HEADLESS,
      args: SOFTWARE_RENDERER_ARGS,
    });
    try {
      const { page, controls } = await openSession(browser, true);
      await controls
        .getByRole('button', { name: 'Allow motion', exact: true })
        .waitFor({ timeout: 30000 });
      await expect(
        controls.getByRole('status').textContent(),
      ).resolves.toContain('reduced motion');
      await page.waitForTimeout(SETTLE_MS);
      expect(await stageMoves(page)).toBe(false);
      expect(await readProbe(page)).toEqual({
        audioContexts: 0,
        captureRequests: 0,
      });
    } finally {
      await closeQuietly(browser);
    }
  },
  { timeout: 120000 },
);
