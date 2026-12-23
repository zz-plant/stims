/**
 * Paced breathing keeps to the calm set (#1625), end to end.
 *
 * The unit suites cover the scope rule and the dwell floor. What only a real
 * page shows is the path between them: the setup sheet starting the guided
 * clock, the frame loop seeing the session's first frame, and the runtime
 * moving a preset outside the calm set onto one inside it. The calm set is
 * the Slow Patterns presets the flash audit measured as calm, read from the
 * bundled catalog so the test follows the catalog instead of a copied list.
 */
import { afterAll, beforeAll, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { isInBreathingCalmSet } from '../../src/js/milkdrop/runtime/selection-scope.ts';
import { waitForAgentState } from './agent-api.ts';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { closeQuietly } from './deadline.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { HEADLESS, SOFTWARE_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5311;
const SERVER_URL = `http://127.0.0.1:${TEST_PORT}`;
// Measured flash 'none', but not in Slow Patterns.
const OUTSIDE_PRESET = 'geiss-casino';
let devServer: DevServerHandle | null = null;

const catalog = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../public/milkdrop-presets/catalog.json'),
    'utf8',
  ),
) as { presets: { id: string; tags: string[]; sensoryProfile?: never }[] };
const calmIds = new Set(
  catalog.presets.filter(isInBreathingCalmSet).map((entry) => entry.id),
);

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

requiredBrowserTest(
  'starting a breathing session moves a preset outside the calm set onto one inside it',
  async () => {
    expect(calmIds.size).toBeGreaterThan(0);
    expect(calmIds.has(OUTSIDE_PRESET)).toBe(false);
    const browser = await chromium.launch({
      headless: HEADLESS,
      args: SOFTWARE_RENDERER_ARGS,
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 720 },
      });
      await page.goto(
        `${SERVER_URL}/?agent=true&renderer=webgl&preset=${OUTSIDE_PRESET}&breathe=6`,
        { waitUntil: 'domcontentloaded' },
      );
      await page.waitForSelector('body[data-engine-state="ready"]', {
        timeout: 30000,
      });
      await waitForAgentState(
        page,
        (s) => s.presetId === OUTSIDE_PRESET,
        30000,
      );

      // `?breathe=6` opens the setup sheet; the session starts on Start.
      await page
        .getByRole('dialog', { name: /paced breathing/i })
        .getByRole('button', { name: 'Start', exact: true })
        .click({ timeout: 30000 });

      const state = await waitForAgentState(
        page,
        (s) => calmIds.has(s.presetId ?? ''),
        30000,
      );
      expect(calmIds.has(state.presetId ?? '')).toBe(true);
    } finally {
      await closeQuietly(browser);
    }
  },
  { timeout: 120000 },
);
