/**
 * Pictures of a change, before and after, on a phone and a desktop.
 *
 * "Before" is the code this branch started from, checked out in a temporary
 * worktree; "after" is this checkout, uncommitted edits included. Each page is
 * opened in both, and the two pictures are saved side by side with the share
 * of pixels that changed. `ui:diff` covers single components against a saved
 * baseline; this covers whole pages and needs no baseline.
 *
 * Pages load with reduced motion, so the start page shows its still version
 * and two runs of the same code match. That leaves the moving preset out: for
 * drawing changes use `lab:visual` or `lab:perceptual`.
 *
 * Usage:
 *   bun run ui:compare                              # the start page
 *   bun run ui:compare -- "/?tool=settings" /whats-new/
 *   bun run ui:compare -- --base origin/main --output ./scratch/compare
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pixelmatch from 'pixelmatch';
import type { Browser } from 'playwright';
import sharp from 'sharp';
import { type DevServerHandle, spawnDevServer } from './dev-server.ts';
import { launchLabChromium } from './lab-browser.ts';

const SCREENS = [
  { name: 'phone', width: 390, height: 844, mobile: true },
  { name: 'desktop', width: 1440, height: 900, mobile: false },
] as const;

type Screen = (typeof SCREENS)[number];

/** Vite and the app compile on first request, which is slow on a small host. */
const PAGE_TIMEOUT_MS = 90_000;
/** Gap between the two pictures in the side-by-side image. */
const GAP = 24;

export type CompareOptions = { pages: string[]; base?: string; output: string };

export function parseCompareArgs(argv: string[]): CompareOptions {
  const options: CompareOptions = {
    pages: [],
    output: './screenshots/ui-compare',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') continue;
    if (arg === '--base' || arg === '--output') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} needs a value.`);
      }
      options[arg === '--base' ? 'base' : 'output'] = value;
      index += 1;
    } else if (arg.startsWith('/')) {
      options.pages.push(arg);
    } else {
      throw new Error(
        `Unknown argument "${arg}". Pages are paths, such as "/?tool=settings".`,
      );
    }
  }
  if (options.pages.length === 0) options.pages.push('/');
  return options;
}

/** A file name for a page path: "/?tool=settings" becomes "tool-settings". */
export function pageSlug(page: string): string {
  const slug = page.replace(/[^a-z0-9]+/giu, '-').replace(/^-|-$/gu, '');
  return slug || 'start';
}

/**
 * Share of pixels that differ, ignoring anti-aliasing. Pictures of different
 * sizes count as fully changed, since no pixel lines up.
 */
export async function changedShare(
  before: Buffer,
  after: Buffer,
): Promise<number> {
  const [a, b] = await Promise.all(
    [before, after].map((png) =>
      sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    ),
  );
  const { width, height } = a.info;
  if (width !== b.info.width || height !== b.info.height) return 1;
  const changed = pixelmatch(a.data, b.data, undefined, width, height, {
    threshold: 0.1,
    includeAA: false,
  });
  return changed / (width * height);
}

async function sideBySide(before: Buffer, after: Buffer, file: string) {
  const [a, b] = await Promise.all(
    [before, after].map((png) => sharp(png).metadata()),
  );
  await sharp({
    create: {
      width: a.width + GAP + b.width,
      height: Math.max(a.height, b.height),
      channels: 3,
      background: '#808080',
    },
  })
    .composite([
      { input: before, left: 0, top: 0 },
      { input: after, left: a.width + GAP, top: 0 },
    ])
    .png()
    .toFile(file);
}

function run(command: string, args: string[], cwd = process.cwd()): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim().slice(-800)}`,
    );
  }
  return result.stdout.trim();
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

async function serve(cwd: string): Promise<DevServerHandle> {
  const port = await freePort();
  return spawnDevServer({
    port,
    cwd,
    command: [
      process.execPath,
      './node_modules/vite/bin/vite.js',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
      // The agent may already have a dev server open in this checkout.
      '--bypass-lock',
    ],
  });
}

async function shoot(browser: Browser, url: string, screen: Screen) {
  const context = await browser.newContext({
    viewport: { width: screen.width, height: screen.height },
    isMobile: screen.mobile,
    hasTouch: screen.mobile,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  try {
    // Preset thumbnails are gitignored: this checkout may have them while the
    // temporary one never does, which would read as a change.
    await context.route('**/milkdrop-presets/previews/**', (route) =>
      route.fulfill({ status: 404 }),
    );
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url, {
      waitUntil: 'networkidle',
      timeout: PAGE_TIMEOUT_MS,
    });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1000);
    const picture = await page.screenshot({ timeout: PAGE_TIMEOUT_MS });
    return { picture, errors };
  } finally {
    await context.close();
  }
}

async function main(argv: string[]) {
  const { pages, base, output } = parseCompareArgs(argv);
  const start = base ?? run('git', ['merge-base', 'origin/main', 'HEAD']);
  const commit = run('git', ['rev-parse', '--verify', `${start}^{commit}`]);
  const parent = mkdtempSync(join(tmpdir(), 'stims-ui-compare-'));
  const beforeDir = join(parent, 'before');
  const servers: DevServerHandle[] = [];
  let browser: Browser | undefined;
  try {
    console.log(`Checking out ${commit.slice(0, 8)} for the before pictures…`);
    run('git', ['worktree', 'add', '--detach', beforeDir, commit]);
    // Its own install: a link to this checkout's node_modules would also link
    // this checkout's packages/, so "before" would run code from "after".
    run(process.execPath, ['install', '--frozen-lockfile'], beforeDir);
    servers.push(await serve(beforeDir), await serve(process.cwd()));
    ({ browser } = await launchLabChromium({ headless: true }));
    mkdirSync(output, { recursive: true });

    for (const page of pages) {
      for (const screen of SCREENS) {
        const before = await shoot(browser, servers[0].url + page, screen);
        const after = await shoot(browser, servers[1].url + page, screen);
        const file = join(output, `${pageSlug(page)}-${screen.name}.png`);
        await sideBySide(before.picture, after.picture, file);
        const share = await changedShare(before.picture, after.picture);
        console.log(
          `${page} on ${screen.name}: ${(share * 100).toFixed(2)}% changed, ${file}`,
        );
        for (const error of after.errors) {
          if (!before.errors.includes(error)) {
            console.log(`  new page error: ${error}`);
          }
        }
      }
    }
    console.log(
      'Each picture shows before on the left and after on the right.',
    );
  } finally {
    await browser?.close();
    await Promise.all(servers.map((server) => server.stop()));
    spawnSync('git', ['worktree', 'remove', '--force', beforeDir]);
    rmSync(parent, { recursive: true, force: true });
  }
}

if (import.meta.main) await main(process.argv.slice(2));
