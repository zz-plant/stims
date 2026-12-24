/**
 * Installs a headless Chromium through the npm registry, for cloud machines
 * that can't download Playwright's browser, and makes Playwright use it.
 *
 *   bun run lab:cloud-browser
 *   bun run lab:cloud-browser -- --if-missing   # no-op when one is installed
 *
 * `@sparticuz/chromium` ships a Chromium build with SwiftShader software WebGL
 * inside its npm package. This unpacks it beside Playwright's own builds and
 * links it in (setup:browsers), so the browser tests, `ctl`, `mcp`, `ui:diff`
 * and every lab capture run with no further setup. It stays out of the app's
 * dependencies, so `bun install` and deploys never fetch its ~65 MB. Then it
 * checks that Playwright launches it and that WebGL works, and prints the
 * renderer.
 *
 * Linux x64 only, which is what the package ships. To go back to Playwright's
 * own browser, delete the three directories it names and run
 * `bunx playwright install chromium`.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import {
  browsersRootOf,
  CLOUD_CHROMIUM_BINARY,
  CLOUD_CHROMIUM_VERSION,
  cloudChromiumDir,
  isCloudChromium,
} from './cloud-chromium.ts';
import { launchLabChromium, READ_WEBGL_RENDERER } from './lab-browser.ts';

function run(cmd: string[], options: { cwd?: string; env?: object } = {}) {
  const result = Bun.spawnSync(cmd, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(' ')} exited with ${result.exitCode}`);
  }
}

/** Fetches the package and unpacks its browser into `target`. */
function unpackInto(target: string) {
  const scratch = mkdtempSync(join(tmpdir(), 'stims-cloud-browser-'));
  try {
    console.log(`Fetching @sparticuz/chromium@${CLOUD_CHROMIUM_VERSION}`);
    writeFileSync(join(scratch, 'package.json'), '{"private":true}\n');
    run(
      [
        process.execPath,
        'add',
        '--exact',
        `@sparticuz/chromium@${CLOUD_CHROMIUM_VERSION}`,
      ],
      { cwd: scratch },
    );
    // The package unpacks into the temp directory, wherever that points, and
    // reuses whatever is there: a leftover copy would survive a version bump.
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    run(
      [
        process.execPath,
        '-e',
        "await (await import('@sparticuz/chromium')).default.executablePath()",
      ],
      { cwd: scratch, env: { TMPDIR: target } },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const expected = chromium.executablePath();
  if (process.argv.includes('--if-missing') && existsSync(expected)) return;
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error(
      `The cloud browser is Linux x64 only; this is ${process.platform} ${process.arch}. Use 'bunx playwright install chromium' instead.`,
    );
  }
  if (existsSync(expected) && !isCloudChromium(expected)) {
    console.log(
      `Playwright's own Chromium is installed (${expected}), so there is nothing to do.`,
    );
    return;
  }

  const target = cloudChromiumDir(browsersRootOf(expected));
  if (!existsSync(join(target, CLOUD_CHROMIUM_BINARY))) unpackInto(target);
  run([
    process.execPath,
    'run',
    join(import.meta.dir, 'link-preinstalled-browsers.ts'),
  ]);

  const { browser, executablePath } = await launchLabChromium({
    headless: true,
  });
  try {
    const page = await browser.newPage();
    const renderer = await page.evaluate(READ_WEBGL_RENDERER);
    console.log(
      `Launched Chromium ${browser.version()} from ${target} at ${executablePath}`,
    );
    console.log(`WebGL renderer: ${renderer}`);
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
