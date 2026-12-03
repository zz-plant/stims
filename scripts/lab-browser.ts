/**
 * Finds a Chromium for the lab's browser captures, including on a cloud
 * machine that can't download Playwright's own.
 *
 * The flash audit and the perceptual capture need a real browser with WebGL.
 * Playwright's Chromium is the first choice, but `playwright install` fetches
 * it from a CDN that sandboxed cloud machines often can't reach, while the
 * npm registry usually works. `@sparticuz/chromium` ships a headless
 * Chromium, with SwiftShader for software WebGL, inside its npm package, so
 * `bun run lab:cloud-browser` can fetch it through the registry into
 * .cache/cloud-browser/ and this helper picks it up.
 *
 * Order: STIMS_CHROMIUM_PATH if set, then Playwright's Chromium if it is
 * installed, then the cloud browser. The cloud browser renders in software,
 * so captures stay correct (the lab steps a fake clock, not wall time) but
 * run slower, and the results are those of SwiftShader, not a graphics card.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Browser, chromium } from 'playwright';

/** Where `lab:cloud-browser` installs the serverless Chromium package. */
export const CLOUD_BROWSER_DIR = join(
  import.meta.dir,
  '..',
  '.cache',
  'cloud-browser',
);

export interface LabBrowser {
  browser: Browser;
  /** Which Chromium launched, for the record. */
  source: 'env' | 'playwright' | 'cloud';
  executablePath: string;
}

function cloudBrowserEntry(dir: string): string | null {
  const entry = join(
    dir,
    'node_modules',
    '@sparticuz',
    'chromium',
    'build',
    'index.js',
  );
  return existsSync(entry) ? entry : null;
}

/** Launch the first Chromium available, in the order the module doc gives. */
export async function launchLabChromium(options: {
  headless: boolean;
}): Promise<LabBrowser> {
  const envPath = process.env.STIMS_CHROMIUM_PATH?.trim();
  if (envPath) {
    return {
      browser: await chromium.launch({
        headless: options.headless,
        executablePath: envPath,
      }),
      source: 'env',
      executablePath: envPath,
    };
  }

  const playwrightPath = chromium.executablePath();
  if (existsSync(playwrightPath)) {
    return {
      browser: await chromium.launch({ headless: options.headless }),
      source: 'playwright',
      executablePath: playwrightPath,
    };
  }

  const entry = cloudBrowserEntry(CLOUD_BROWSER_DIR);
  if (entry) {
    const mod = (await import(pathToFileURL(entry).href)) as {
      default: { executablePath: () => Promise<string>; args: string[] };
    };
    // Unpacks the binary and its libraries on first use and points the
    // process's library path at them, so it must run in this process.
    const executablePath = await mod.default.executablePath();
    return {
      browser: await chromium.launch({
        // This build is headless only; its own args select the shell mode.
        headless: true,
        executablePath,
        args: mod.default.args,
      }),
      source: 'cloud',
      executablePath,
    };
  }

  throw new Error(
    `No Chromium found. Playwright's is not installed (${playwrightPath}).\n` +
      "Run 'bunx playwright install chromium', or on a machine that can reach " +
      "the npm registry but not Playwright's download server, " +
      "'bun run lab:cloud-browser'. Or set STIMS_CHROMIUM_PATH.",
  );
}

/** The WebGL renderer a page reports, e.g. a GPU name or SwiftShader. */
export const READ_WEBGL_RENDERER = () => {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return 'no WebGL';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(
    info
      ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER),
  );
};
