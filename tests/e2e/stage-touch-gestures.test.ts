/**
 * E2E: two-finger pinch and twirl on the stage, with real touch input.
 *
 * Spec #1683 asks that a pinch drive the preset's zoom and a twirl its
 * rotation, that the finished gesture land in the editor draft without
 * stopping the sound, and that each gesture be one Undo. Chromium's CDP
 * `Input.dispatchTouchEvent` sends the touches through the browser's own
 * input pipeline, so the stage sees the pointer events (pointerType
 * "touch") a phone would send, and any pointercancel the browser raises for
 * its own pinch-zoom ends the gesture here as it would there.
 *
 * Not in CI's integration matrix (like canvas-inspector.test.ts): run it with
 * `bun test --preload=./tests/setup.ts tests/e2e/stage-touch-gestures.test.ts`.
 */
import { afterAll, beforeAll, expect } from 'bun:test';
import { type CDPSession, chromium, type Page } from 'playwright';
import { decodePresetCodeFromHash } from '../../src/js/frontend/url-state.ts';
import {
  getAgentState,
  runAgentAction,
  waitForAgentState,
} from './agent-api.ts';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { closeQuietly } from './deadline.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { HEADLESS, WEBGL_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5253;
const ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

/**
 * The equations leave zoom and rot as they are, so the gesture is all that
 * moves them. They name both because the variable feed carries only what the
 * code references.
 */
const SOURCE = [
  '[preset00]',
  'zoom=1.000000',
  'rot=0.000000',
  'warp=0.000000',
  'per_frame_1=zoom = zoom; rot = rot;',
  'per_frame_2=wave_r = 0.5 + 0.5 * sin(time);',
  '',
].join('\n');

/** The landing and the engine are lazy chunks on a cold vite. */
const BOOT_TIMEOUT_MS = 90_000;

/** Spread a pinch's fingers apart by this factor. */
const PINCH_SCALE = 1.5;
/** Turn a twirl's fingers by this many radians. */
const TWIRL_RADIANS = 0.6;

let server: DevServerHandle | null = null;
beforeAll(
  async () => {
    if (hasChromium) server = await startDevServer({ port: TEST_PORT });
  },
  { timeout: 60000 },
);
afterAll(async () => {
  await server?.stop();
});

type Point = { x: number; y: number };

/** Two fingers on `center`, `radius` apart from it, along `angle`. */
function fingers(center: Point, radius: number, angle: number) {
  const dx = Math.cos(angle) * radius;
  const dy = Math.sin(angle) * radius;
  return [
    { id: 0, x: center.x - dx, y: center.y - dy },
    { id: 1, x: center.x + dx, y: center.y + dy },
  ];
}

/**
 * Put two fingers down, move them from `from` to `to` in steps, and, unless
 * `hold`, lift them. Returns a function that lifts them.
 */
async function twoFingerGesture(
  cdp: CDPSession,
  center: Point,
  from: { radius: number; angle: number },
  to: { radius: number; angle: number },
  options: { hold?: boolean } = {},
) {
  const send = (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    touchPoints: Array<{ id: number; x: number; y: number }>,
  ) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await send('touchStart', fingers(center, from.radius, from.angle));
  const steps = 12;
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    await send(
      'touchMove',
      fingers(
        center,
        from.radius + (to.radius - from.radius) * t,
        from.angle + (to.angle - from.angle) * t,
      ),
    );
  }
  const lift = () => send('touchEnd', []);
  if (!options.hold) await lift();
  return lift;
}

/** getVariables is async and waitForFunction does not await, so poll here. */
async function waitForVariable(
  page: Page,
  name: 'zoom' | 'rot',
  target: number,
  tolerance: number,
) {
  const deadline = Date.now() + 30000;
  let last: number | null = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(async (key) => {
      const variables = await window.__stims_agent?.getVariables(5000);
      return (variables?.[key] as number | undefined) ?? null;
    }, name);
    if (last !== null && Math.abs(last - target) < tolerance) return last;
    await page.waitForTimeout(50);
  }
  throw new Error(`${name} stayed at ${last}, expected ${target}`);
}

/** The draft the address bar carries, as the editor-drafts suite reads it. */
async function draft(page: Page): Promise<string> {
  return (
    decodePresetCodeFromHash(await page.evaluate(() => location.hash)) ?? ''
  );
}

async function waitForDraft(page: Page, check: (source: string) => boolean) {
  const deadline = Date.now() + 10000;
  let last = '';
  while (Date.now() < deadline) {
    last = await draft(page);
    if (check(last)) return last;
    await page.waitForTimeout(100);
  }
  throw new Error(`draft never matched; last was:\n${last}`);
}

requiredBrowserTest(
  'a two-finger pinch and twirl set zoom and rot, land in the draft, and undo one at a time',
  async () => {
    const browser = await chromium.launch({
      headless: HEADLESS,
      args: WEBGL_RENDERER_ARGS,
    });
    try {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        hasTouch: true,
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await page.goto(`${ORIGIN}/?agent=true&renderer=webgl`, {
        waitUntil: 'domcontentloaded',
      });
      await page
        .getByRole('button', { name: 'Play demo' })
        .click({ timeout: 45000 });
      await waitForAgentState(
        page,
        (state) =>
          state.engineState === 'live' &&
          state.audioSource === 'demo' &&
          !state.playbackPaused,
        BOOT_TIMEOUT_MS,
      );
      const edited = await runAgentAction(page, 'edit-source', {
        source: SOURCE,
      });
      expect(edited.ok, edited.error).toBe(true);
      await waitForVariable(page, 'zoom', 1, 1e-3);
      await waitForVariable(page, 'rot', 0, 1e-3);

      const stage = await page.locator('#stims-visualizer').boundingBox();
      if (!stage) throw new Error('stage has no box');
      // Left of centre, clear of the editor when it opens on the right.
      const center = {
        x: stage.x + stage.width * 0.3,
        y: stage.y + stage.height * 0.5,
      };

      // 1. Pinch out. While the fingers are down the stage zooms live.
      const liftPinch = await twoFingerGesture(
        cdp,
        center,
        { radius: 60, angle: 0 },
        { radius: 60 * PINCH_SCALE, angle: 0 },
        { hold: true },
      );
      await waitForVariable(page, 'zoom', PINCH_SCALE, 0.02);
      await liftPinch();
      // Released, the zoom holds because the draft now carries it.
      const afterPinch = await waitForDraft(page, (source) =>
        /zoom = zoom \+ 0\.5\d*;/.test(source),
      );
      await waitForVariable(page, 'zoom', PINCH_SCALE, 0.02);
      expect(afterPinch).not.toContain('rot = rot +');

      // 2. Twirl, fingers the same distance apart.
      await twoFingerGesture(
        cdp,
        center,
        { radius: 80, angle: 0 },
        { radius: 80, angle: TWIRL_RADIANS },
      );
      const afterTwirl = await waitForDraft(page, (source) =>
        /rot = rot \+ 0\.[56]\d*;/.test(source),
      );
      await waitForVariable(page, 'rot', TWIRL_RADIANS, 0.02);
      await waitForVariable(page, 'zoom', PINCH_SCALE, 0.02);
      expect(afterTwirl).toContain(afterPinch.trimEnd());

      // The sound kept playing through both.
      const state = await getAgentState(page);
      expect(state.audioSource).toBe('demo');
      expect(state.playbackPaused).toBe(false);
      expect(state.engineState).toBe('live');

      // 3. With the editor open, each gesture is one Undo. Driven over CDP a
      // gesture outlasts CodeMirror's half-second join window, so this pins
      // the wiring; two gestures closer than that are canvas-gesture-undo's.
      const opened = await runAgentAction(page, 'open-editor');
      expect(opened.ok, opened.error).toBe(true);
      const undo = page.getByRole('button', { name: 'Undo last edit' });
      // The editor is code-split, and a cold vite under load is slow to
      // serve it.
      await undo.waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
      const beforeGestures = await draft(page);
      await twoFingerGesture(
        cdp,
        center,
        { radius: 60, angle: 0 },
        { radius: 90, angle: 0 },
      );
      const oneMore = await waitForDraft(
        page,
        (source) => source !== beforeGestures,
      );
      await twoFingerGesture(
        cdp,
        center,
        { radius: 80, angle: 0 },
        { radius: 80, angle: -TWIRL_RADIANS },
      );
      await waitForDraft(page, (source) => source !== oneMore);
      await undo.click();
      await waitForDraft(page, (source) => source === oneMore);
      await undo.click();
      await waitForDraft(page, (source) => source === beforeGestures);
    } finally {
      await closeQuietly(browser);
    }
  },
  { timeout: 180000 },
);
