/** Rendered checks for the home cover opening onto the real visualizer. */
import { afterAll, beforeAll, expect } from 'bun:test';
import { type Browser, chromium } from 'playwright';
import { waitForAgentState } from './agent-api.ts';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { HEADLESS, WEBGL_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5279;
let server: DevServerHandle | null = null;
let browser: Browser | null = null;

beforeAll(async () => {
  if (!hasChromium) return;
  server = await startDevServer({ port: TEST_PORT });
  browser = await chromium.launch({
    headless: HEADLESS,
    args: WEBGL_RENDERER_ARGS,
  });
}, 90000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
}, 30000);

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  requiredBrowserTest(
    `Start opens the aperture with ${reducedMotion} motion`,
    async () => {
      const page = await (browser as Browser).newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion,
      });
      try {
        await page.goto(`${server?.url}/?agent=true&renderer=webgl`);
        await waitForAgentState(page, (s) => s.engineReady, 60000);
        const stage = page.locator('.stims-shell__stage-root');
        expect(
          await stage.evaluate((el) => getComputedStyle(el).clipPath),
        ).not.toBe('none');
        // Observe the real state change so even a slow test runner records
        // whether the reveal ran, without racing its finite duration.
        const opening = page.evaluate(
          () =>
            new Promise<string[]>((resolve) => {
              const frame = document.querySelector('.stims-shell__stage-frame');
              const output = document.querySelector('.stims-shell__stage-root');
              if (!frame || !output) throw new Error('Stage did not mount');
              const observer = new MutationObserver(() => {
                if (frame.getAttribute('data-mode') !== 'live') return;
                const names = output
                  .getAnimations()
                  .map((animation) =>
                    animation instanceof CSSAnimation
                      ? animation.animationName
                      : '',
                  );
                observer.disconnect();
                resolve(names);
              });
              observer.observe(frame, {
                attributes: true,
                attributeFilter: ['data-mode'],
              });
            }),
        );
        await page.locator('#use-demo-audio').click();
        const animationNames = await opening;
        expect(animationNames.includes('stims-aperture-open')).toBe(
          reducedMotion === 'no-preference',
        );
        await waitForAgentState(page, (s) => s.liveMode, 60000);
        expect(
          await page
            .locator('.stims-shell__stage-hero')
            .evaluate((el) => (el as HTMLElement).inert),
        ).toBe(true);
        if (reducedMotion === 'reduce') {
          expect(
            await stage.evaluate((el) => getComputedStyle(el).animationName),
          ).toBe('none');
        }
        // Wait for the actual animation, not a timing assertion. In reduced
        // motion this resolves immediately because there is no animation.
        await stage.evaluate(async (el) => {
          await Promise.all(
            el.getAnimations().map((a) => a.finished.catch(() => {})),
          );
        });
        expect(
          await stage.evaluate((el) => getComputedStyle(el).clipPath),
        ).toBe('none');
        expect(
          await page
            .locator('.stims-shell__launch')
            .evaluate((el) => getComputedStyle(el).opacity),
        ).toBe('0');
      } finally {
        await page.close();
      }
    },
    90000,
  );
}

requiredBrowserTest(
  'a shared preset bypasses the aperture',
  async () => {
    const page = await (browser as Browser).newPage();
    try {
      await page.goto(
        `${server?.url}/?agent=true&renderer=webgl&preset=shifter-curlique`,
      );
      await waitForAgentState(page, (s) => s.engineReady, 60000);
      expect(
        await page
          .locator('.stims-shell__stage-root')
          .evaluate((el) => getComputedStyle(el).clipPath),
      ).toBe('none');
    } finally {
      await page.close();
    }
  },
  90000,
);

requiredBrowserTest(
  'the aperture leaves Start reachable at 320px',
  async () => {
    const page = await (browser as Browser).newPage({
      viewport: { width: 320, height: 640 },
    });
    try {
      await page.goto(`${server?.url}/?agent=true&renderer=webgl`);
      await waitForAgentState(page, (s) => s.engineReady, 60000);
      const cta = page.locator('#use-demo-audio');
      await cta.scrollIntoViewIfNeeded();
      const box = await cta.boundingBox();
      if (!box) throw new Error('Start has no rendered box');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(640);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.body.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    } finally {
      await page.close();
    }
  },
  90000,
);
