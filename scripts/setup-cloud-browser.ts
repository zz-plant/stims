/**
 * Installs a headless Chromium for the lab's captures through the npm
 * registry, for cloud machines that can't download Playwright's browser.
 *
 *   bun run lab:cloud-browser
 *
 * Puts `@sparticuz/chromium` (a Chromium build with SwiftShader software
 * WebGL, shipped inside the npm package) in .cache/cloud-browser/, outside
 * the app's dependencies so `bun install` and deploys never fetch its ~65 MB.
 * scripts/lab-browser.ts finds it there. Then checks that it launches and
 * that WebGL2 works, and prints the renderer.
 *
 * Linux x64 only, which is what the package ships.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CLOUD_BROWSER_DIR,
  launchLabChromium,
  READ_WEBGL_RENDERER,
} from './lab-browser.ts';

/** Pinned so every cloud run measures with the same browser build. */
export const CLOUD_CHROMIUM_VERSION = '158.0.0';

async function main() {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error(
      `The cloud browser is Linux x64 only; this is ${process.platform} ${process.arch}. Use 'bunx playwright install chromium' instead.`,
    );
  }
  mkdirSync(CLOUD_BROWSER_DIR, { recursive: true });
  writeFileSync(
    join(CLOUD_BROWSER_DIR, 'package.json'),
    `${JSON.stringify({ name: 'stims-cloud-browser', private: true }, null, 2)}\n`,
  );
  console.log(
    `Installing @sparticuz/chromium@${CLOUD_CHROMIUM_VERSION} into ${CLOUD_BROWSER_DIR}`,
  );
  const install = Bun.spawnSync(
    [
      process.execPath,
      'add',
      '--exact',
      `@sparticuz/chromium@${CLOUD_CHROMIUM_VERSION}`,
    ],
    { cwd: CLOUD_BROWSER_DIR, stdout: 'inherit', stderr: 'inherit' },
  );
  if (install.exitCode !== 0) {
    throw new Error(`bun add exited with ${install.exitCode}`);
  }

  // Skip Playwright's own browser even if present, to test this one.
  const previous = process.env.STIMS_CHROMIUM_PATH;
  delete process.env.STIMS_CHROMIUM_PATH;
  const { browser, source, executablePath } = await launchLabChromium({
    headless: true,
  });
  if (previous !== undefined) process.env.STIMS_CHROMIUM_PATH = previous;
  try {
    const page = await browser.newPage();
    const renderer = await page.evaluate(READ_WEBGL_RENDERER);
    console.log(
      `Launched ${source} Chromium ${browser.version()} at ${executablePath}`,
    );
    console.log(`WebGL renderer: ${renderer}`);
    if (source !== 'cloud') {
      console.log(
        "Playwright's own Chromium is installed, so the lab will keep using it. Set STIMS_CHROMIUM_PATH to choose.",
      );
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
