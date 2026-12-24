/**
 * Rendered-invariant checks for the workspace chrome.
 *
 * Deliberately not pixel snapshots: baselines captured on macOS drift against
 * Linux CI on font rasterisation alone, and this repo already has enough tests
 * that fail for reasons unrelated to the defect they claim to guard.
 *
 * Instead this asserts properties of the *computed* result, which are stable
 * across platforms. Each check corresponds to a defect that actually shipped:
 *
 *   - `var(--display-font)` was undefined, so every page fell back to the UA
 *     serif. Nothing caught it.
 *   - A blanket `input { min-height: 44px }` stretched checkboxes to 18x44.
 *   - The collection chips overflowed their row and clipped at both edges.
 *   - The side panel was hard-coded dark, so light mode failed WCAG AA.
 *   - The launch hero took its ink from the page theme while the stage
 *     canvas behind it stayed dark, so light mode rendered a #0f172a
 *     wordmark on an attract frame at ~1.005:1.
 *   - The browse selects stayed 13px on a phone, so iOS Safari zoomed the
 *     page on every tap of the author or sort select.
 *   - The what's-new chart labels were 9.9px and its "Try it" links 42x19.
 *   - At 320px the Settings "Visuals and display" tab was 355px wide in a
 *     288px panel, so it scrolled sideways and cut its selects off.
 *   - On every phone held sideways (640-930px wide) the dock outgrew the
 *     screen: More actions sat off the edge or under the camera island.
 */
import { afterAll, beforeAll, expect } from 'bun:test';
import { type Browser, chromium, type Page } from 'playwright';
import { runAgentAction, waitForAgentState } from './agent-api.ts';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { openDockMenu } from './dock.ts';

const TEST_PORT = 5183;
const chromeTest = requiredBrowserTest;

let server: DevServerHandle | null = null;
let browser: Browser | null = null;

beforeAll(async () => {
  if (!hasChromium) return;
  server = await startDevServer({ port: TEST_PORT });
  browser = await chromium.launch({ headless: true });
}, 90000);

afterAll(async () => {
  await browser?.close();
  const s = server;
  server = null;
  await s?.stop();
}, 30000);

async function revealBrowseFilters(page: Page) {
  const tools = page.getByRole('button', { name: 'Tools', exact: true });
  await tools.waitFor();
  const filters = page.getByRole('button', { name: 'Filters', exact: true });
  if (await filters.isVisible()) await filters.click();
}

async function openPanel(panel: string, theme: 'dark' | 'light' = 'dark') {
  const page = await (browser as Browser).newPage({
    viewport: { width: 1280, height: 900 },
  });
  // Seed the stored preference before boot. Toggling the class afterwards is
  // not enough: the app applies its own theme on mount and overwrites it,
  // which silently turned the light-mode assertions into a second dark run.
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('stims:theme', t as string);
    } catch {}
  }, theme);
  await page.goto(`${server?.url}/?agent=true&panel=${panel}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForSelector('.ctl-section, .ctl-browse-filters', {
    timeout: 30000,
  });
  await settle(page, '[class*="_panel_"]');

  // Fail loudly if the theme did not take, rather than measuring the wrong one.
  const applied = await page.evaluate(() =>
    document.documentElement.classList.contains('light') ? 'light' : 'dark',
  );
  if (applied !== theme) {
    throw new Error(
      `Expected ${theme} theme but the document resolved to ${applied}; the contrast assertions would have measured the wrong palette.`,
    );
  }
  return page;
}

/**
 * Wait for entrance animations to settle. The panel slides up over 300ms, so
 * measuring geometry immediately after it appears reads a partially
 * transformed box and fails intermittently.
 */
async function settle(page: Page, selector: string) {
  await page.waitForFunction(
    (sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      return el.getAnimations().every((a) => a.playState !== 'running');
    },
    selector,
    { timeout: 10000 },
  );
}

chromeTest(
  'body text does not fall back to the UA serif',
  async () => {
    const page = await openPanel('settings');
    try {
      const family = await page.evaluate(
        () => getComputedStyle(document.body).fontFamily,
      );
      // The exact stack may change; falling back to a UA serif never should.
      expect(family.toLowerCase()).not.toMatch(/^(times|serif|"times)/);
      expect(family).toMatch(/Grotesk|Inter|system-ui|sans-serif/i);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'switches render as switches, not stretched bars',
  async () => {
    const page = await openPanel('settings');
    try {
      const boxes = await page.$$eval('.ctl-switch', (els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        }),
      );
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) {
        // A control forced to a 44px touch target while keeping its 18px width
        // is the exact failure this guards; a switch is wider than it is tall.
        expect(box.h).toBeLessThanOrEqual(32);
        expect(box.w).toBeGreaterThan(box.h);
      }
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'browse filter chips stay reachable rather than clipping',
  async () => {
    const page = await openPanel('browse');
    try {
      const scroller = await page.evaluate(() => {
        const el = document.querySelector('.ctl-scroller');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          overflowX: cs.overflowX,
          masked:
            cs.maskImage !== 'none' ||
            (cs as unknown as { webkitMaskImage?: string }).webkitMaskImage !==
              'none',
          overflows: el.scrollWidth > el.clientWidth,
        };
      });
      expect(scroller).not.toBeNull();
      // Content wider than the rail is expected; being unable to reach it is not.
      if (scroller?.overflows) {
        expect(scroller.overflowX).toBe('auto');
        expect(scroller.masked).toBe(true);
      }
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'mobile layout scrolls and never overflows sideways',
  async () => {
    const page = await (browser as Browser).newPage({
      viewport: { width: 375, height: 812 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-shell__stage-frame', {
        timeout: 30000,
      });

      const layout = await page.evaluate(() => {
        const doc = document.documentElement;
        const frame = document.querySelector('.stims-shell__stage-frame');
        return {
          // A horizontal scrollbar on a phone is always a layout bug. The 2px
          // slack absorbs sub-pixel rounding on fractional device ratios.
          horizontalOverflow: doc.scrollWidth - doc.clientWidth,
          // The home stage must be reachable by scrolling rather than clipped.
          verticallyScrollable: doc.scrollHeight > doc.clientHeight,
          frameWidth: frame ? frame.getBoundingClientRect().width : 0,
          viewportWidth: doc.clientWidth,
        };
      });

      expect(layout.horizontalOverflow).toBeLessThanOrEqual(2);
      // The stage must actually occupy the viewport, not collapse to a sliver.
      expect(layout.frameWidth).toBeGreaterThan(layout.viewportWidth * 0.8);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'panel becomes a full-width sheet on mobile',
  async () => {
    const page = await (browser as Browser).newPage({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true&panel=browse`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.ctl-browse-filters', { timeout: 30000 });
      await settle(page, '[class*="_panel_"]');

      const panel = await page.evaluate(() => {
        const el = document.querySelector('[class*="_panel_"]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          width: Math.round(r.width),
          viewport: document.documentElement.clientWidth,
          bottom: Math.round(r.bottom),
          viewportHeight: window.innerHeight,
        };
      });

      expect(panel).not.toBeNull();
      // Bottom sheet: spans the viewport width and is anchored to the bottom.
      expect(panel?.width).toBe(panel?.viewport as number);
      expect(
        Math.abs((panel?.bottom ?? 0) - (panel?.viewportHeight ?? 0)),
      ).toBeLessThanOrEqual(2);
    } finally {
      await page.close();
    }
  },
  60000,
);

for (const theme of ['dark', 'light'] as const) {
  chromeTest(
    `panel text meets WCAG AA in ${theme} mode`,
    async () => {
      const page = await openPanel('browse', theme);
      try {
        const results = await page.evaluate(() => {
          // Inlined rather than passed in: page.evaluate cannot serialise a
          // closure, and eval() of a stringified helper is both a lint
          // violation and needless indirection.
          const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
          const lin = (v: number) => {
            const n = v / 255;
            return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
          };
          const lum = (rgb: number[]) =>
            0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
          const contrast = (fg: string, bg: string) => {
            const f = parse(fg);
            const b = parse(bg);
            // Flatten a translucent foreground onto its backdrop first.
            const front =
              f.length > 3 && f[3] < 1
                ? [0, 1, 2].map((i) => f[3] * f[i] + (1 - f[3]) * b[i])
                : f.slice(0, 3);
            const L1 = lum(front);
            const L2 = lum(b.slice(0, 3));
            return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
          };
          const panel = document.querySelector('[class*="_panel_"]');
          if (!panel) return [];
          const bg = getComputedStyle(panel).backgroundColor;
          const targets = [
            '.ctl-preset__title',
            '.ctl-preset__meta',
            '.ctl-readout',
            '.ctl-field',
          ];
          return targets.flatMap((sel) => {
            const el = document.querySelector(sel);
            if (!el) return [];
            const cs = getComputedStyle(el);
            return [
              {
                sel,
                px: parseFloat(cs.fontSize),
                ratio: contrast(cs.color, bg),
              },
            ];
          });
        });

        expect(results.length).toBeGreaterThan(0);
        for (const r of results) {
          const needed = r.px >= 24 ? 3 : 4.5;
          if (r.ratio < needed) {
            throw new Error(
              `${r.sel} at ${r.px}px has contrast ${r.ratio.toFixed(2)}:1 in ${theme} mode, needs ${needed}:1`,
            );
          }
        }
      } finally {
        await page.close();
      }
    },
    60000,
  );
}

/**
 * Mobile viewport invariants, rendered. These used to live only as CSS-text
 * regexes in tests/unit/mobile-viewport-matrix.test.ts; each one here measures
 * the computed result at a phone viewport instead. The unit file keeps the
 * declarations a desktop Chromium cannot observe (safe-area env() resolves to
 * 0 outside a notched device).
 */
chromeTest(
  'mobile: the page never scrolls horizontally',
  async () => {
    const page = await (browser as Browser).newPage({
      viewport: { width: 375, height: 812 },
    });
    try {
      await page.goto(`${server?.url}/?agent=true`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-shell', { timeout: 30000 });
      // Overflowing rail actions were the shipped defect (5619d17a): the
      // action row refused to wrap and dragged the whole document wider than
      // the phone.
      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - window.innerWidth,
        body: document.body.scrollWidth - window.innerWidth,
      }));
      expect(overflow.doc).toBeLessThanOrEqual(0);
      expect(overflow.body).toBeLessThanOrEqual(0);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'mobile: the returning visitor sees every launch action inside the card',
  async () => {
    // The page-width check above cannot see this one: the card clips what
    // leaves it, so the document never grew. On a phone the action stack
    // wrapped "Play demo audio instead" into a second column past the
    // card's right edge (visible only as "Try s"), and left an empty band
    // under Edit where it belonged.
    const page = await (browser as Browser).newPage({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.addInitScript(() => {
        try {
          localStorage.setItem(
            'stims:last-session',
            JSON.stringify({
              presetId: 'luxxx-subtle-hiphopflake',
              presetTitle: 'LuxXx - Subtle HipHopFlake',
              source: 'microphone',
              savedAt: Date.now(),
            }),
          );
        } catch {}
      });
      await page.goto(`${server?.url}/?agent=true`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-shell__launch-demo-link', {
        timeout: 30000,
      });
      const layout = await page.evaluate(() => {
        const stack = document.querySelector(
          '.stims-shell__launch-actions-minimal',
        );
        if (!stack) return null;
        const bounds = stack.getBoundingClientRect();
        return [...stack.children].map((child) => {
          const rect = child.getBoundingClientRect();
          return {
            label: child.textContent?.trim() ?? '',
            pastLeft: Math.round(bounds.left - rect.left),
            pastRight: Math.round(rect.right - bounds.right),
          };
        });
      });
      expect(layout).not.toBeNull();
      expect(
        layout?.some((item) => item.label.startsWith('Play demo audio')),
      ).toBe(true);
      // Keyed by label, so a failure names the action that left the card.
      const stray = (layout ?? []).filter(
        (item) => item.pastLeft > 0 || item.pastRight > 0,
      );
      expect(stray).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'mobile: the preset keeps the top of the screen and one sheet the rest',
  async () => {
    // A returning visitor's phone used to show a slice of the preset round
    // the edges of the card, and the sources, their note and the footer each
    // on a slab of its own width.
    const page = await (browser as Browser).newPage({
      viewport: { width: 412, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.addInitScript(() => {
        localStorage.setItem(
          'stims:last-session',
          JSON.stringify({
            presetId: 'shifter-curlique',
            presetTitle: 'Shifter - Curlique',
            source: 'demo',
            savedAt: Date.now(),
          }),
        );
      });
      await page.goto(`${server?.url}/?agent=true&renderer=webgl`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-shell__launch-resume-card', {
        timeout: 30000,
      });
      await page.waitForSelector('.stims-shell__stage-root > canvas', {
        timeout: 30000,
      });
      const layout = await page.evaluate(() => {
        const box = (selector: string) => {
          const rect = document
            .querySelector(selector)
            ?.getBoundingClientRect();
          if (!rect) throw new Error(`${selector} did not render`);
          return rect;
        };
        const sheet = box('.stims-shell__launch-center');
        const stage = box('.stims-shell__stage-root > canvas');
        const cta = box('.stims-shell__launch-cta');
        const footer = box('.stims-shell__launch-footer');
        return {
          windowShare: sheet.top / innerHeight,
          sheetWidth: sheet.width,
          sheetReachesBottom: sheet.bottom >= innerHeight,
          footerOnSheet: footer.bottom <= sheet.bottom,
          ctaBottom: cta.bottom,
          // The middle of the picture sits in the middle of the window.
          pictureOffset: Math.abs(stage.top + stage.height / 2 - sheet.top / 2),
          stageTop: stage.top,
        };
      });
      expect(layout.windowShare).toBeGreaterThan(0.38);
      expect(layout.sheetWidth).toBe(412);
      expect(layout.sheetReachesBottom).toBe(true);
      expect(layout.footerOnSheet).toBe(true);
      expect(layout.ctaBottom).toBeLessThan(740);
      expect(layout.pictureOffset).toBeLessThanOrEqual(1);
      expect(layout.stageTop).toBeLessThanOrEqual(0);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'small upright tablet: the first-visit buttons fill the sheet',
  async () => {
    // Between a phone's width and a tablet's, the button grid shrank to its
    // labels and left the right half of the sheet empty.
    const page = await (browser as Browser).newPage({
      viewport: { width: 600, height: 900 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true&renderer=webgl`, {
        waitUntil: 'domcontentloaded',
      });
      const cta = page.locator('.stims-shell__launch-cta');
      await cta.waitFor({ timeout: 30000 });
      const cover = await page
        .locator('.stims-shell__launch-cover')
        .boundingBox();
      expect((await cta.boundingBox())?.width).toBe(cover?.width);
      expect(cover?.width).toBeGreaterThan(500);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'short landscape: the launch hero scrolls instead of clipping',
  async () => {
    // Start each input path fresh: tabbing after wheeling to the bottom
    // would only prove that the lower action can receive focus.
    for (const input of ['keyboard', 'wheel'] as const) {
      const page = await (browser as Browser).newPage({
        viewport: { width: 812, height: 375 },
      });
      try {
        await page.goto(`${server?.url}/?agent=true`, {
          waitUntil: 'domcontentloaded',
        });
        await page.waitForSelector('.stims-shell__stage-hero', {
          timeout: 30000,
        });
        await waitForAgentState(
          page,
          (state) => state.engineReady && state.catalogSize > 0,
          30000,
        );
        await page.evaluate(() => document.fonts.ready);
        // The shipped defect: at phone-landscape heights the hero was taller
        // than the viewport with no scroll path, so the launch actions below
        // the fold were unreachable.
        const hero = await page.evaluate(() => {
          const el = document.querySelector('.stims-shell__stage-hero');
          if (!el) return null;
          return {
            overflowY: getComputedStyle(el).overflowY,
            scrollable: el.scrollHeight > el.clientHeight,
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            rootScrollTop: document.scrollingElement?.scrollTop,
          };
        });
        expect(hero).not.toBeNull();
        expect(['auto', 'scroll']).toContain(hero?.overflowY ?? 'missing');
        expect(hero?.scrollable).toBe(true);

        if (input === 'keyboard') {
          const lowerAction = page
            .locator('.stims-shell__launch-meta-link')
            .first();
          for (let press = 0; press < 20; press += 1) {
            await page.keyboard.press('Tab');
            if (
              await lowerAction.evaluate((el) => el === document.activeElement)
            ) {
              break;
            }
          }
        } else {
          const tagline = await page
            .locator('.stims-shell__launch-tagline')
            .boundingBox();
          if (!tagline) throw new Error('The launch tagline did not render');
          await page.mouse.move(
            tagline.x + tagline.width / 2,
            tagline.y + tagline.height / 2,
          );
          await page.mouse.wheel(0, hero?.scrollHeight ?? 0);
        }

        await page.waitForFunction(
          (needsFocus) => {
            const el = document.querySelector('.stims-shell__launch-meta-link');
            const hero = document.querySelector('.stims-shell__stage-hero');
            if (!el || !hero || el.closest('[inert]')) return false;
            const r = el.getBoundingClientRect();
            const h = hero.getBoundingClientRect();
            const hit = document.elementFromPoint(
              r.left + r.width / 2,
              r.top + r.height / 2,
            );
            return (
              (!needsFocus || document.activeElement === el) &&
              r.top >= Math.max(0, h.top) &&
              r.bottom <= Math.min(window.innerHeight, h.bottom) &&
              r.left >= 0 &&
              r.right <= document.documentElement.clientWidth &&
              (hit === el || (hit !== null && el.contains(hit)))
            );
          },
          input === 'keyboard',
          { timeout: 10000 },
        );
        const scrolled = await page.evaluate(() => ({
          hero: document.querySelector('.stims-shell__stage-hero')?.scrollTop,
          root: document.scrollingElement?.scrollTop,
        }));
        expect(scrolled.hero).toBeGreaterThan(hero?.scrollTop ?? 0);
        expect(scrolled.root).toBe(hero?.rootScrollTop);
      } finally {
        await page.close();
      }
    }
  },
  60000,
);

chromeTest(
  'short landscape: the page opens at the top of the hero',
  async () => {
    // The CTA takes focus once the engine is ready so a keyboard visitor needs
    // one Enter. Without preventScroll that focus scrolled the hero to the
    // button, and on a 568x320 phone the page opened 161px down — mid-headline,
    // with the wordmark above the scroll origin and unreachable.
    const page = await (browser as Browser).newPage({
      viewport: { width: 568, height: 320 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-shell__launch-nameplate', {
        timeout: 30000,
      });
      await waitForAgentState(
        page,
        (state) => state.engineReady && state.catalogSize > 0,
        30000,
      );
      await page.evaluate(() => document.fonts.ready);
      const opening = await page.evaluate(() => {
        const hero = document.querySelector('.stims-shell__stage-hero');
        const nameplate = document.querySelector(
          '.stims-shell__launch-nameplate',
        );
        if (!hero || !nameplate) return null;
        return {
          heroScrollTop: hero.scrollTop,
          heroTop: hero.getBoundingClientRect().top,
          nameplateTop: nameplate.getBoundingClientRect().top,
          ctaFocused:
            document.activeElement?.classList.contains(
              'stims-shell__launch-cta',
            ) ?? false,
        };
      });
      expect(opening).not.toBeNull();
      expect(opening?.heroScrollTop).toBe(0);
      // Visible, not merely present: the nameplate must start inside the hero.
      expect(opening?.nameplateTop ?? -1).toBeGreaterThanOrEqual(
        (opening?.heroTop ?? 0) - 1,
      );
      // The focus the scroll was a side effect of still lands.
      expect(opening?.ctaFocused).toBe(true);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'browse grid: tile caption stacks the title above its byline',
  async () => {
    // PresetIdentity's base metrics lived in preset-finder.css, which only
    // loads with the lazily imported Finder panel. On the browse grid the two
    // spans therefore shared one line and the byline ran off the end of a
    // caption that clips — every tile read "Glowsticks v2 03 MusicEo.S.".
    const page = await (browser as Browser).newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true&panel=browse`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-preset-grid__item', {
        timeout: 30000,
      });
      const caption = await page.evaluate(() => {
        const item = document.querySelector('.stims-preset-grid__item');
        const identity = item?.querySelector('.stims-preset-identity');
        const title = item?.querySelector('.stims-preset-identity__title');
        const subtitle = item?.querySelector(
          '.stims-preset-identity__subtitle',
        );
        if (!identity || !title || !subtitle) return null;
        const style = getComputedStyle(identity);
        return {
          display: style.display,
          direction: style.flexDirection,
          titleBottom: title.getBoundingClientRect().bottom,
          subtitleTop: subtitle.getBoundingClientRect().top,
        };
      });
      expect(caption).not.toBeNull();
      expect(caption?.display).toBe('flex');
      expect(caption?.direction).toBe('column');
      // Stacked, not sharing a baseline.
      expect(caption?.subtitleTop ?? 0).toBeGreaterThanOrEqual(
        (caption?.titleBottom ?? 0) - 1,
      );
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'browse controls reach the 44px touch target on a phone, and stay compact with a mouse',
  async () => {
    // tokens.css sets --touch-target-min: 44px, but chips (34px), selects
    // (38px) and the applied-filter button (30px) never used it, so on a
    // phone a near-miss on a chip landed on its neighbour.
    const measure = async (touch: boolean) => {
      const page = await (browser as Browser).newPage(
        touch
          ? {
              viewport: { width: 390, height: 844 },
              isMobile: true,
              hasTouch: true,
            }
          : { viewport: { width: 1280, height: 900 } },
      );
      try {
        await page.goto(`${server?.url}/?agent=true&panel=browse`, {
          waitUntil: 'domcontentloaded',
        });
        await revealBrowseFilters(page);
        await page.getByRole('button', { name: 'Tools', exact: true }).click();
        await page.waitForSelector('.ctl-browse-filters .ctl-chip', {
          timeout: 30000,
        });
        await settle(page, '[class*="_panel_"]');
        return await page.evaluate(() => {
          const size = (selector: string) => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { h: Math.round(r.height), w: Math.round(r.width) };
          };
          return {
            chip: size('.ctl-browse-filters .ctl-chip'),
            select: size('.ctl-browse-filters .ctl-select'),
            toggle: size('.ctl-viewtoggle__btn'),
          };
        });
      } finally {
        await page.close();
      }
    };

    const phone = await measure(true);
    expect(phone.chip?.h ?? 0).toBeGreaterThanOrEqual(44);
    expect(phone.select?.h ?? 0).toBeGreaterThanOrEqual(44);
    expect(phone.toggle?.w ?? 0).toBeGreaterThanOrEqual(44);

    const desktop = await measure(false);
    expect(desktop.chip?.h ?? 99).toBeLessThan(44);
    expect(desktop.select?.h ?? 99).toBeLessThan(44);
  },
  90000,
);

chromeTest(
  'browse search and selects are 16px on a touch screen, so iOS Safari does not zoom on focus',
  async () => {
    // iOS Safari zooms the page when a field or select under 16px takes
    // focus. base.css raises bare inputs and selects on a phone, but the
    // .ctl-select class rule outranks it, so the author and sort selects
    // stayed 13px. A phone held sideways is wider than the 768px breakpoint
    // and zooms all the same, so it is measured too.
    const fontSizes = async (options: Parameters<Browser['newPage']>[0]) => {
      const page = await (browser as Browser).newPage(options);
      try {
        await page.goto(`${server?.url}/?agent=true&panel=browse`, {
          waitUntil: 'domcontentloaded',
        });
        await revealBrowseFilters(page);
        await page.waitForSelector('.ctl-browse-filters .ctl-select', {
          timeout: 30000,
        });
        return await page.$$eval(
          '.ctl-browse-filters .ctl-select, .ctl-browse-filters .ctl-field',
          (els) =>
            els.map((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
        );
      } finally {
        await page.close();
      }
    };

    const touch = { isMobile: true, hasTouch: true };
    const portrait = await fontSizes({
      viewport: { width: 390, height: 844 },
      ...touch,
    });
    const landscape = await fontSizes({
      viewport: { width: 844, height: 390 },
      ...touch,
    });
    // Two selects and the search field.
    expect(portrait.length).toBeGreaterThanOrEqual(3);
    expect(Math.min(...portrait)).toBeGreaterThanOrEqual(16);
    expect(landscape.length).toBeGreaterThanOrEqual(3);
    expect(Math.min(...landscape)).toBeGreaterThanOrEqual(16);

    const desktop = await fontSizes({ viewport: { width: 1280, height: 900 } });
    expect(desktop.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...desktop)).toBeLessThan(16);
  },
  90000,
);

chromeTest(
  'the editor has fingertip-sized buttons and 16px fields on a touch screen, so iOS Safari does not zoom on focus',
  async () => {
    // The editor was laid out for a mouse: Undo, Redo and the actions menu
    // were 30x30 on a phone, and its fields were 11 to 13px, so tapping the
    // describe box or a modulation select made iOS Safari zoom the page in.
    // The buttons' hit area grows past their 30px face rather than the face
    // itself, which kept the sheet's Tune tab on a 390x844 phone (see
    // open-one-up.test.ts); a press 6px above or below the face still lands
    // on the button. A phone held sideways is wider than 768px, so it is
    // measured too; a mouse keeps the dense sizes.
    const measure = async (options: Parameters<Browser['newPage']>[0]) => {
      const page = await (browser as Browser).newPage(options);
      try {
        await page.goto(`${server?.url}/?agent=true&panel=editor`, {
          waitUntil: 'domcontentloaded',
        });
        await page.waitForSelector('.stims-editor__btn--icon', {
          timeout: 30000,
        });
        return await page.evaluate(() => {
          const px = (el: Element | null) =>
            el ? Number.parseFloat(getComputedStyle(el).fontSize) : Number.NaN;
          const fields = [
            '.stims-editor-describe__input',
            '.stims-editor__mod-select',
            '.stims-editor__inspect-filter',
            '.stims-editor__version-name',
          ].map((selector) => px(document.querySelector(selector)));
          const icon = document.querySelector('.stims-editor__btn--icon');
          icon?.scrollIntoView({ block: 'center' });
          const box = icon?.getBoundingClientRect();
          const hits = (y: number) =>
            Boolean(
              box &&
                icon?.contains(
                  document.elementFromPoint(box.left + box.width / 2, y),
                ),
            );
          return {
            fields,
            iconW: box?.width ?? 0,
            reachAbove: box ? hits(box.top - 6) : false,
            reachBelow: box ? hits(box.bottom + 6) : false,
          };
        });
      } finally {
        await page.close();
      }
    };

    const touch = { isMobile: true, hasTouch: true };
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      const phone = await measure({ viewport, ...touch });
      expect(phone.fields.every((size) => size >= 16)).toBe(true);
      expect(phone.iconW).toBeGreaterThanOrEqual(44);
      expect(phone.reachAbove).toBe(true);
      expect(phone.reachBelow).toBe(true);
    }

    const desktop = await measure({ viewport: { width: 1280, height: 900 } });
    expect(desktop.fields.every((size) => size < 16)).toBe(true);
    expect(desktop.iconW).toBeLessThan(44);
    expect(desktop.reachAbove).toBe(false);
  },
  90000,
);

chromeTest(
  "what's new: chart labels sit on the type floor and Try it reaches 44px on a touch screen",
  async () => {
    // Static pages do not load tokens.css, and check:css-scale reads only
    // src/css, so the quarter labels drifted to .62rem (9.9px), under the
    // --text-2xs floor (11px), and each card's "Try it" was a 42x19 target.
    const measure = async (options: Parameters<Browser['newPage']>[0]) => {
      const page = await (browser as Browser).newPage(options);
      try {
        await page.goto(`${server?.url}/whats-new/index.html`, {
          waitUntil: 'domcontentloaded',
        });
        return await page.evaluate(() => ({
          labels: [...document.querySelectorAll('.wn-bar__label')].map((el) =>
            Number.parseFloat(getComputedStyle(el).fontSize),
          ),
          links: [...document.querySelectorAll('.wn-card__link')].map((el) => {
            const r = el.getBoundingClientRect();
            return { w: Math.round(r.width), h: Math.round(r.height) };
          }),
        }));
      } finally {
        await page.close();
      }
    };

    const phone = await measure({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    expect(phone.labels.length).toBeGreaterThan(0);
    expect(Math.min(...phone.labels)).toBeGreaterThanOrEqual(11);
    expect(phone.links.length).toBeGreaterThan(0);
    for (const link of phone.links) {
      expect(link.w).toBeGreaterThanOrEqual(44);
      expect(link.h).toBeGreaterThanOrEqual(44);
    }

    // With a mouse the link stays the size of its text.
    const desktop = await measure({ viewport: { width: 1280, height: 900 } });
    expect(desktop.links.length).toBeGreaterThan(0);
    for (const link of desktop.links) expect(link.h).toBeLessThan(44);
  },
  60000,
);

chromeTest(
  'no settings tab scrolls sideways on a 320px phone',
  async () => {
    // The panel is a grid, so a no-wrap row inside a section sets the
    // column's minimum width. Performance's head (its title beside "Reset
    // detail, particles and resolution") needed 355px, so at 320px every
    // section on "Visuals and display" ran 67px past the edge: the tab
    // scrolled sideways and its selects were cut off. The tab strip
    // scrolls inside itself by design and does not widen the panel.
    const page = await (browser as Browser).newPage({
      viewport: { width: 320, height: 700 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true&panel=settings`, {
        waitUntil: 'domcontentloaded',
      });
      const tabs = page.locator(
        '.stims-shell__sheet-panel--settings [role="tab"]',
      );
      await tabs.first().waitFor({ timeout: 30000 });
      const count = await tabs.count();
      expect(count).toBeGreaterThan(0);

      const overflow: Record<string, number> = {};
      for (let i = 0; i < count; i += 1) {
        const tab = tabs.nth(i);
        await tab.click();
        await page.waitForFunction(
          (index) =>
            document
              .querySelectorAll(
                '.stims-shell__sheet-panel--settings [role="tab"]',
              )
              [index]?.getAttribute('aria-selected') === 'true',
          i,
        );
        const name = (await tab.textContent())?.trim() || `tab ${i}`;
        overflow[name] = await page.evaluate(() => {
          const panel = document.querySelector(
            '.stims-shell__sheet-panel--settings',
          );
          return panel ? panel.scrollWidth - panel.clientWidth : -1;
        });
      }
      // Keyed by tab, so a failure names the tab that scrolls.
      expect(overflow).toEqual(
        Object.fromEntries(Object.keys(overflow).map((name) => [name, 0])),
      );
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'performance table fits a phone without clipping',
  async () => {
    // At 640px and below the table stacks. Its cells default to content-box,
    // so `width: 100%` plus 16px of side padding made every row 32px wider
    // than the table, which clips at its rounded border.
    const page = await (browser as Browser).newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/performance/`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-performance__table', {
        timeout: 30000,
      });
      const overflow = await page.evaluate(() => {
        const table = document.querySelector('.stims-performance__table');
        if (!table) return null;
        const tableWidth = table.getBoundingClientRect().width;
        const widths = [...table.querySelectorAll('th, td')].map(
          (cell) => cell.getBoundingClientRect().width,
        );
        return {
          table: table.scrollWidth - table.clientWidth,
          widest: Math.max(...widths),
          tableWidth,
        };
      });
      expect(overflow).not.toBeNull();
      expect(overflow?.table).toBeLessThanOrEqual(1);
      expect(overflow?.widest ?? 0).toBeLessThanOrEqual(
        (overflow?.tableWidth ?? 0) + 1,
      );
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'site index footer links meet the 24px touch minimum',
  async () => {
    // The footer is a dense index of 56 links 4px apart. At text height a
    // near-miss opens the neighbouring collection instead, which is why
    // WCAG 2.5.8 sets 24px as the floor.
    const page = await (browser as Browser).newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      await page.goto(`${server?.url}/?agent=true`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('footer[class*="_root_"] a', {
        timeout: 30000,
      });
      const heights = await page.evaluate(() =>
        [...document.querySelectorAll('footer[class*="_root_"] a')]
          .slice(0, 12)
          .map((link) => Math.round(link.getBoundingClientRect().height)),
      );
      expect(heights.length).toBeGreaterThan(0);
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(24);
    } finally {
      await page.close();
    }
  },
  60000,
);

chromeTest(
  'launch hero copy stays legible over the stage in light mode',
  async () => {
    if (!hasChromium) return;
    const page = await (browser as Browser).newPage({
      viewport: { width: 1440, height: 900 },
      colorScheme: 'light',
    });
    try {
      await page.addInitScript(() => {
        try {
          localStorage.setItem('stims:theme', 'light');
        } catch {}
      });
      await page.goto(`${server?.url}/?agent=true`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('.stims-shell__launch-title', {
        timeout: 30000,
      });

      // The hero sits on the stage canvas, not on the page background, and
      // the stage is dark in every theme. Measuring against the body colour
      // would pass the exact defect this guards: the ink flipped to the light
      // palette while the backdrop did not.
      const results = await page.evaluate(() => {
        const parse = (value: string) =>
          (value.match(/[\d.]+/g) ?? []).map(Number);
        const lin = (c: number) => {
          const v = c / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        const lum = (rgb: number[]) =>
          0.2126 * lin(rgb[0] ?? 0) +
          0.7152 * lin(rgb[1] ?? 0) +
          0.0722 * lin(rgb[2] ?? 0);
        // A MilkDrop frame is not a flat colour, so the worst realistic
        // backdrop is used rather than an average: mid grey stands in for the
        // brightest the stage gets under the copy.
        const backdrop = [96, 96, 96];
        const targets = [
          '.stims-shell__launch-nameplate',
          '.stims-shell__launch-title',
          '.stims-shell__launch-tagline',
          '.stims-shell__launch-note',
        ];
        return targets.flatMap((sel) => {
          const el = document.querySelector(sel);
          if (!el) return [];
          const cs = getComputedStyle(el as HTMLElement);
          const f = parse(cs.color);
          const front =
            f.length > 3 && (f[3] ?? 1) < 1
              ? [0, 1, 2].map(
                  (i) =>
                    (f[3] ?? 1) * (f[i] ?? 0) +
                    (1 - (f[3] ?? 1)) * (backdrop[i] ?? 0),
                )
              : f.slice(0, 3);
          const L1 = lum(front);
          const L2 = lum(backdrop);
          return [
            {
              sel,
              px: Number.parseFloat(cs.fontSize),
              ratio: (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05),
            },
          ];
        });
      });

      expect(results.length).toBeGreaterThan(0);
      for (const r of results) {
        const needed = r.px >= 24 ? 3 : 4.5;
        if (r.ratio < needed) {
          throw new Error(
            `${r.sel} at ${r.px}px has contrast ${r.ratio.toFixed(2)}:1 over the stage in light mode, needs ${needed}:1`,
          );
        }
      }
    } finally {
      await page.close();
    }
  },
  60000,
);

/**
 * The boot cover paints the first-visit header from HTML, so the largest text
 * on the page does not wait for the app bundle, then crossfades into the
 * React launch page drawing the same lines. Wherever the two disagree on a
 * line's box, the 220ms fade shows both copies offset from each other. The
 * cover's 14px/24px offsets were once stale against the launch column, and
 * base.css's scrollbar gutter narrowed the cover by 15px on desktops with
 * classic scrollbars. Then the cover dropped the gutter while the launch page,
 * which scrolls, raised a scrollbar on mount: the column slid 7.5px left at
 * 1440px and the tagline lost 15px of measure at 412px.
 *
 * Headless Chromium hides scrollbars, so the default browser only checks the
 * overlay case (phones, macOS). A second browser launched without
 * `--hide-scrollbars` lays out classic scrollbars, as Windows and Linux do.
 */
chromeTest(
  'the boot cover hands off to the launch page without moving a line',
  async () => {
    const lines: [cover: string, launch: string][] = [
      ['.stims-loading__brand', '.stims-shell__launch-nameplate'],
      ['.stims-loading__title', '.stims-shell__launch-title'],
      ['.stims-loading__tagline', '.stims-shell__launch-tagline'],
    ];
    const boxes = (page: Page, selectors: string[]) =>
      page.evaluate(async (sels) => {
        await document.fonts.ready;
        return sels.map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map(Math.round);
        });
      }, selectors);

    const classicScrollbars = await chromium.launch({
      headless: true,
      ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    try {
      for (const [scrollbars, viewport] of [
        ['overlay', { width: 412, height: 823 }],
        ['overlay', { width: 1440, height: 900 }],
        ['classic', { width: 412, height: 823 }],
        ['classic', { width: 1440, height: 900 }],
      ] as const) {
        const host =
          scrollbars === 'classic' ? classicScrollbars : (browser as Browser);
        // The cover alone: with the app entry blocked it never leaves.
        const coverPage = await host.newPage({ viewport });
        let coverBoxes: (number[] | null)[];
        try {
          await coverPage.route('**/src/js/app.ts', (route) => route.abort());
          await coverPage.goto(`${server?.url}/`, { waitUntil: 'load' });
          coverBoxes = await boxes(
            coverPage,
            lines.map(([cover]) => cover),
          );
        } finally {
          await coverPage.close();
        }

        const launchPage = await host.newPage({ viewport });
        try {
          await launchPage.goto(`${server?.url}/`, {
            waitUntil: 'domcontentloaded',
          });
          await launchPage.waitForSelector('.stims-shell__launch-tagline', {
            timeout: 30000,
          });
          await launchPage.waitForSelector('#stims-loading', {
            state: 'detached',
            timeout: 30000,
          });
          if (scrollbars === 'classic') {
            // Without a scrollbar in the layout this case would pass for the
            // overlay reason, proving nothing about the gutter.
            const scrollbarWidth = await launchPage.evaluate(
              () => window.innerWidth - document.documentElement.clientWidth,
            );
            expect(scrollbarWidth).toBeGreaterThan(0);
          }
          const launchBoxes = await boxes(
            launchPage,
            lines.map(([, launch]) => launch),
          );
          lines.forEach(([cover, launch], index) => {
            const from = coverBoxes[index];
            const to = launchBoxes[index];
            if (!from || !to) {
              throw new Error(`${from ? launch : cover} did not render`);
            }
            const drift = Math.max(...from.map((v, i) => Math.abs(v - to[i])));
            if (drift > 1) {
              throw new Error(
                `${cover} [${from}] lands ${drift}px away from ${launch} [${to}] at ${viewport.width}x${viewport.height} with ${scrollbars} scrollbars`,
              );
            }
          });
        } finally {
          await launchPage.close();
        }
      }
    } finally {
      await classicScrollbars.close();
    }
  },
  150000,
);

/**
 * The raw HTML carries crawl copy in #app (the site index footer, and on a
 * hub route its preset list) that React replaces on mount. Laid out under
 * the boot cover, it reflowed when the deferred stylesheets landed: a layout
 * shift of 0.2-0.47 on a desktop home page that nobody could see, but that
 * CLS counted all the same.
 */
chromeTest(
  'nothing shifts under the boot cover',
  async () => {
    type CoverRecord = {
      shifts: { at: number; value: number; sources: string[] }[];
      shellAt: number | null;
    };
    for (const path of ['/', '/discover/fractal']) {
      const page = await (browser as Browser).newPage({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await page.addInitScript(() => {
          const record: CoverRecord = { shifts: [], shellAt: null };
          (window as unknown as { __cover: CoverRecord }).__cover = record;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as unknown as {
              startTime: number;
              value: number;
              sources?: { node?: Node | null }[];
            }[]) {
              record.shifts.push({
                at: entry.startTime,
                value: entry.value,
                sources: (entry.sources ?? []).map(
                  (source) => source.node?.nodeName ?? '?',
                ),
              });
            }
          }).observe({ type: 'layout-shift', buffered: true });
          // React's first commit replaces the crawl copy. Shifts after it
          // belong to the app, which the cover is already fading off.
          window.addEventListener('stims:load-status', (event) => {
            const phase = (event as CustomEvent<{ phase?: string }>).detail
              ?.phase;
            if (phase === 'shell-rendered' && record.shellAt === null) {
              record.shellAt = performance.now();
            }
          });
        });
        await page.goto(`${server?.url}${path}`, { waitUntil: 'load' });
        await page.waitForSelector('#stims-loading', {
          state: 'detached',
          timeout: 30000,
        });
        const record = await page.evaluate(
          () => (window as unknown as { __cover: CoverRecord }).__cover,
        );
        expect(record.shellAt).not.toBeNull();
        const underCover = record.shifts.filter(
          (shift) => shift.value > 0 && shift.at < (record.shellAt ?? 0),
        );
        // Below 0.001, which Lighthouse reports as 0.000. The cover's own
        // text can move a fraction of a pixel when its face swaps in for a
        // fallback with other metrics (0.000002 on Linux CI); the reflow
        // this guards against scored 0.01-0.47.
        const total = underCover.reduce((sum, shift) => sum + shift.value, 0);
        if (total >= 0.001) {
          throw new Error(
            `${path} shifted ${total.toFixed(4)} under the boot cover: ${JSON.stringify(underCover)}`,
          );
        }
      } finally {
        await page.close();
      }
    }
  },
  90000,
);

/** Safe-area insets of a phone held sideways, camera on the left. */
type Insets = { left: number; right: number; top: number; bottom: number };

const SIDEWAYS_PHONES: {
  name: string;
  viewport: { width: number; height: number };
  insets: Insets;
}[] = [
  {
    name: 'iPhone SE',
    viewport: { width: 667, height: 375 },
    insets: { left: 0, right: 0, top: 0, bottom: 0 },
  },
  {
    name: 'iPhone 15',
    viewport: { width: 844, height: 390 },
    insets: { left: 59, right: 59, top: 0, bottom: 21 },
  },
  {
    name: 'iPhone 15 Pro Max',
    viewport: { width: 932, height: 430 },
    insets: { left: 59, right: 59, top: 0, bottom: 21 },
  },
];

for (const phone of SIDEWAYS_PHONES) {
  chromeTest(
    `the dock fits on ${phone.name} held sideways, clear of the camera`,
    async () => {
      // The pill had no width limit from 640px up, so its one flexible
      // element, the title, never shrank: at 667px the menu button sat at
      // x 657-701, and at 844px under the camera island. Now a short touch
      // screen gets the phone's compact bar, the four extra buttons move
      // into the menu, and the bar keeps clear of the side insets.
      const context = await (browser as Browser).newContext({
        viewport: phone.viewport,
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      try {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {
          insets: phone.insets,
        });
        await page.goto(`${server?.url}/?agent=true`, {
          waitUntil: 'domcontentloaded',
        });
        await waitForAgentState(page, (s) => s.engineReady, 60000);
        await runAgentAction(page, 'audio-demo');
        await waitForAgentState(page, (s) => s.engineState === 'live', 60000);

        // Pressable means on screen: the helper presses only a copy that is
        // the element at its own centre, and nothing is at a point off it.
        await openDockMenu(page);

        const layout = await page.evaluate(() => {
          const visible = (el: Element) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && !el.closest('[inert]');
          };
          const box = (el: Element | undefined) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, width: r.width };
          };
          const menuButton = [
            ...document.querySelectorAll(
              'button[aria-label="More actions"][aria-expanded="true"]',
            ),
          ].find(visible);
          const pill = menuButton?.closest('[class*="_pill_"]') ?? undefined;
          const title =
            pill?.querySelector('[class*="_titleBtn_"]') ?? undefined;
          return {
            viewportWidth: document.documentElement.clientWidth,
            pill: box(pill),
            title: box(title),
          };
        });

        expect(layout.pill).not.toBeNull();
        expect(layout.pill?.left ?? -1).toBeGreaterThanOrEqual(
          phone.insets.left,
        );
        expect(
          layout.pill?.right ?? Number.POSITIVE_INFINITY,
        ).toBeLessThanOrEqual(layout.viewportWidth - phone.insets.right);
        // The bar exists to name the playing preset; a few letters is not
        // a name. 120px holds about fourteen characters of the 14px title.
        expect(layout.title?.width ?? 0).toBeGreaterThanOrEqual(120);
      } finally {
        await context.close();
      }
    },
    120000,
  );
}
