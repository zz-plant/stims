/**
 * Captures the canonical design-review screenshots of the running app.
 *
 * One command produces the states reviewers and agents keep re-capturing by
 * hand: desktop home, live, browse, editor and settings in dark and light
 * themes, plus mobile home, live and browse. It starts a dev server for this
 * checkout unless `--base-url` names one, writes PNGs to the output folder,
 * and reports any page errors alongside the file paths.
 *
 * Usage:
 *   bun run ui:shots                       # screenshots/ui-shots
 *   bun run ui:shots -- --out=./scratch/ui-shots
 *   bun run ui:shots -- --base-url=http://127.0.0.1:5173
 *   bun run ui:shots -- --only=home,editor --theme=dark
 */
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { type DevServerHandle, spawnDevServer } from './dev-server.ts';
import { launchLabChromium } from './lab-browser.ts';

export type ShotsOptions = {
  outDir: string;
  baseUrl: string | null;
  only: string[] | null;
  theme: 'both' | 'dark' | 'light';
};

export const SHOT_STATES = [
  'home',
  'live',
  'browse',
  'editor',
  'settings',
] as const;

const MOBILE_STATES = new Set(['home', 'browse', 'live']);

export function parseShotsArgs(argv: string[]): ShotsOptions {
  const options: ShotsOptions = {
    outDir: './screenshots/ui-shots',
    baseUrl: null,
    only: null,
    theme: 'both',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === '--') continue;
    if (
      arg === '--out' ||
      arg === '--base-url' ||
      arg === '--only' ||
      arg === '--theme'
    ) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} needs a value.`);
      }
      if (arg === '--out') options.outDir = value;
      else if (arg === '--base-url') {
        options.baseUrl = value.replace(/\/+$/, '');
      } else if (arg === '--only') {
        options.only = value
          .split(',')
          .map((state) => state.trim())
          .filter(Boolean);
      } else {
        if (value !== 'both' && value !== 'dark' && value !== 'light') {
          throw new Error('--theme must be both, dark or light.');
        }
        options.theme = value;
      }
      index += 1;
    } else if (arg.startsWith('--out=')) {
      options.outDir = arg.slice('--out='.length);
    } else if (arg.startsWith('--base-url=')) {
      options.baseUrl = arg.slice('--base-url='.length).replace(/\/+$/, '');
    } else if (arg.startsWith('--only=')) {
      options.only = arg
        .slice('--only='.length)
        .split(',')
        .map((state) => state.trim())
        .filter(Boolean);
    } else if (arg.startsWith('--theme=')) {
      const theme = arg.slice('--theme='.length);
      if (theme !== 'both' && theme !== 'dark' && theme !== 'light') {
        throw new Error('--theme must be both, dark or light.');
      }
      options.theme = theme;
    } else {
      throw new Error(`Unknown argument "${arg}".`);
    }
  }
  if (options.only !== null) {
    const invalid = options.only.filter(
      (state) => !(SHOT_STATES as readonly string[]).includes(state),
    );
    if (options.only.length === 0 || invalid.length > 0) {
      throw new Error(
        `--only accepts comma-separated states from ${SHOT_STATES.join(', ')}.`,
      );
    }
  }
  return options;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(): Promise<DevServerHandle> {
  const port = await freePort();
  return spawnDevServer({
    port,
    cwd: process.cwd(),
    command: [
      process.execPath,
      './node_modules/vite/bin/vite.js',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
      '--bypass-lock',
    ],
  });
}

async function waitForLive(page: Page) {
  await page.waitForSelector('body[data-engine-state="live"]', {
    timeout: 30_000,
    state: 'attached',
  });
  await page.waitForTimeout(1200);
}

async function openPage(
  browser: Browser,
  baseUrl: string,
  viewport: { width: number; height: number },
  theme: 'dark' | 'light',
  mobile: boolean,
): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    colorScheme: theme,
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${baseUrl}/?agent=true`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  return { context, page, errors };
}

async function save(
  page: Page,
  outDir: string,
  name: string,
  errors: string[],
) {
  const file = join(outDir, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`${name}: ${file}`);
  for (const error of errors.splice(0)) {
    console.log(`  page error: ${error}`);
  }
}

async function captureDesktop(
  browser: Browser,
  baseUrl: string,
  outDir: string,
  theme: 'dark' | 'light',
  only: string[] | null,
) {
  const wants = (state: string) => only === null || only.includes(state);
  if (
    !wants('home') &&
    !wants('browse') &&
    !wants('live') &&
    !wants('editor') &&
    !wants('settings')
  ) {
    return;
  }
  const { context, page, errors } = await openPage(
    browser,
    baseUrl,
    { width: 1440, height: 900 },
    theme,
    false,
  );
  try {
    if (wants('home')) {
      await save(page, outDir, `home-desktop-${theme}`, errors);
    }
    if (wants('browse')) {
      await page
        .getByRole('button', { name: /browse presets/i })
        .first()
        .click();
      await page.waitForTimeout(1200);
      await save(page, outDir, `browse-desktop-${theme}`, errors);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    const needsLive = wants('live') || wants('editor') || wants('settings');
    if (!needsLive) return;

    await page
      .getByRole('button', { name: /play demo/i })
      .first()
      .click();
    await waitForLive(page);
    if (wants('live')) {
      await save(page, outDir, `live-desktop-${theme}`, errors);
    }
    if (wants('editor')) {
      await page.keyboard.press('e');
      await page.waitForTimeout(1200);
      await save(page, outDir, `editor-desktop-${theme}`, errors);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    if (wants('settings')) {
      await page.keyboard.press('s');
      await page.waitForTimeout(1200);
      await save(page, outDir, `settings-desktop-${theme}`, errors);
    }
  } finally {
    await context.close();
  }
}

async function captureMobile(
  browser: Browser,
  baseUrl: string,
  outDir: string,
  only: string[] | null,
) {
  const wants = (state: string) =>
    MOBILE_STATES.has(state) && (only === null || only.includes(state));
  if (!wants('home') && !wants('browse') && !wants('live')) return;
  const { context, page, errors } = await openPage(
    browser,
    baseUrl,
    { width: 390, height: 844 },
    'dark',
    true,
  );
  try {
    if (wants('home')) await save(page, outDir, 'home-mobile', errors);
    if (wants('browse')) {
      await page
        .getByRole('button', { name: /browse presets/i })
        .first()
        .click();
      await page.waitForTimeout(1200);
      await save(page, outDir, 'browse-mobile', errors);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    if (wants('live')) {
      await page
        .getByRole('button', { name: /play demo/i })
        .first()
        .click();
      await waitForLive(page);
      await save(page, outDir, 'live-mobile', errors);
    }
  } finally {
    await context.close();
  }
}

async function main(argv: string[]) {
  const options = parseShotsArgs(argv);
  mkdirSync(options.outDir, { recursive: true });
  const server = options.baseUrl ? null : await startServer();
  const baseUrl = options.baseUrl ?? server?.url;
  if (!baseUrl) throw new Error('No server URL available.');
  const themes: Array<'dark' | 'light'> =
    options.theme === 'both' ? ['dark', 'light'] : [options.theme];
  let browser: Browser | undefined;
  try {
    ({ browser } = await launchLabChromium({ headless: true }));
    for (const theme of themes) {
      await captureDesktop(
        browser,
        baseUrl,
        options.outDir,
        theme,
        options.only,
      );
    }
    await captureMobile(browser, baseUrl, options.outDir, options.only);
  } finally {
    await browser?.close();
    await server?.stop();
  }
}

if (import.meta.main) await main(process.argv.slice(2));
