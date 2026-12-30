/**
 * E2E: the page a release catches in the middle.
 *
 * Until 2026-12-30 a missing file under /assets/ was served with a year of
 * caching, so a browser that asked during a release kept the 404 and stayed
 * on "Still loading" on every later visit. How long a browser keeps an answer,
 * and what its reload reuses, is the browser's own behaviour, so this runs the
 * shipped boot script (`#stims-boot-watch` in index.html) in real ones,
 * against a server that plays the asset layer. The bundle is a stand-in: one
 * entry module importing one other.
 */
import { afterAll, afterEach, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  type Browser,
  type BrowserContext,
  type BrowserType,
  chromium,
  firefox,
  webkit,
} from 'playwright';
import { requiredBrowserTestOn } from './browser-availability.ts';
import { closeQuietly } from './deadline.ts';

const LAUNCH_TIMEOUT_MS = 60_000;
const BOOT_TIMEOUT_MS = 25_000;
const TEST_TIMEOUT_MS = 90_000;

const YEAR = 'public, max-age=31536000, immutable';

const bootWatch = (() => {
  const script = readFileSync('index.html', 'utf8').match(
    /<script id="stims-boot-watch">[\s\S]*?<\/script>/,
  )?.[0];
  if (!script) throw new Error('boot watch not found in index.html');
  return script;
})();

const page = (release: string, head = bootWatch) => `<!doctype html>
${head}
<link rel="stylesheet" href="/assets/app-${release}.css">
<script type="module" src="/assets/app-${release}.js"></script>
<div id="stims-loading"><div class="stims-loading__text">Loading</div></div>`;

const asset = (release: string): Record<string, string> => ({
  [`/assets/app-${release}.css`]: 'body{color:rgb(1,2,3)}',
  [`/assets/app-${release}.js`]: `import '/assets/vendor.js';
    document.body.insertAdjacentHTML('beforeend', '<main id="stims-main">${release}</main>');
    document.getElementById('stims-loading').remove();
    dispatchEvent(new CustomEvent('stims:load-status', { detail: { phase: 'shell-rendered' } }));
    window.openPanel = () => import('/assets/panel-${release}.js');`,
  [`/assets/panel-${release}.js`]: 'export {};',
  '/assets/vendor.js': '',
});

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const browsers = new Map<BrowserType, Promise<Browser>>();
afterAll(async () => {
  for (const browser of browsers.values()) await closeQuietly(await browser);
}, 30_000);

async function openSite(type: BrowserType) {
  const site = {
    html: 'a',
    head: bootWatch,
    files: asset('a'),
    /** What a missing file says about keeping it; the old site said a year. */
    missing: 'no-store',
    documents: 0,
    url: '',
  };
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/') {
        site.documents += 1;
        return new Response(page(site.html, site.head), {
          headers: {
            'content-type': 'text/html',
            'cache-control': 'public, max-age=0, must-revalidate',
          },
        });
      }
      const body = site.files[pathname];
      if (body === undefined) {
        return new Response('missing', {
          status: 404,
          headers: { 'cache-control': site.missing },
        });
      }
      return new Response(body, {
        headers: {
          'content-type': pathname.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
          'cache-control': YEAR,
        },
      });
    },
  });
  cleanups.push(() => server.stop(true));
  site.url = `http://localhost:${server.port}/`;

  let launched = browsers.get(type);
  if (!launched) {
    launched = type.launch({ timeout: LAUNCH_TIMEOUT_MS });
    browsers.set(type, launched);
  }
  const context: BrowserContext = await (await launched).newContext();
  cleanups.push(() => context.close());
  return { site, context };
}

const omit = (files: Record<string, string>, path: string) =>
  Object.fromEntries(Object.entries(files).filter(([key]) => key !== path));

for (const type of [chromium, firefox, webkit]) {
  const browserTest = (title: string, body: () => Promise<void>) =>
    requiredBrowserTestOn(
      type,
      `${type.name()}: ${title}`,
      body,
      TEST_TIMEOUT_MS,
    );

  browserTest(
    'a visitor whose browser kept a 404 gets in on the next visit',
    async () => {
      const { site, context } = await openSite(type);
      site.missing = YEAR;
      site.files = omit(asset('a'), '/assets/vendor.js');
      // The page as it was then, with nothing to recover it.
      site.head = '';
      const during = await context.newPage();
      await during.goto(site.url, { waitUntil: 'networkidle' });
      expect(await during.locator('#stims-main').count()).toBe(0);
      await during.close();
      site.head = bootWatch;

      site.files = asset('a');
      const later = await context.newPage();
      await later.goto(site.url);
      await later.locator('#stims-main').waitFor({ timeout: BOOT_TIMEOUT_MS });
    },
  );

  browserTest(
    'a page whose files a release removes loads the new release',
    async () => {
      const { site, context } = await openSite(type);
      site.files = asset('b');
      const tab = await context.newPage();
      // The old page, then the new one from the next request on.
      const opened = tab.waitForResponse(site.url);
      const going = tab.goto(site.url);
      await opened;
      site.html = 'b';
      await going;
      const main = tab.locator('#stims-main');
      await main.waitFor({ timeout: BOOT_TIMEOUT_MS });
      expect(await main.textContent()).toBe('b');
    },
  );

  browserTest(
    'a file that stays missing ends in a message, not a reload loop',
    async () => {
      const { site, context } = await openSite(type);
      site.files = omit(asset('a'), '/assets/vendor.js');
      const tab = await context.newPage();
      await tab.goto(site.url);
      await tab
        .getByText('Give it a minute, then reload.')
        .waitFor({ timeout: 45_000 });
      expect(site.documents).toBe(4);
      await tab.waitForTimeout(2000);
      expect(site.documents).toBe(4);
    },
  );

  browserTest(
    'an open page is not reloaded under the person using it',
    async () => {
      const { site, context } = await openSite(type);
      const tab = await context.newPage();
      await tab.goto(site.url);
      await tab.locator('#stims-main').click({ timeout: BOOT_TIMEOUT_MS });
      site.html = 'b';
      site.files = asset('b');
      const failure = await tab.evaluate(() =>
        (window as unknown as { openPanel: () => Promise<unknown> })
          .openPanel()
          .then(
            () => null,
            (error: Error) => {
              const event = new Event('vite:preloadError');
              dispatchEvent(event);
              return error.message;
            },
          ),
      );
      // The words PanelLoadBoundary.tsx recognises a missing file by.
      expect(failure).toMatch(
        /dynamically imported module|importing a module script failed/i,
      );
      await tab.waitForTimeout(3000);
      expect(site.documents).toBe(1);
      expect(await tab.locator('#stims-main').textContent()).toBe('a');
    },
  );
}
