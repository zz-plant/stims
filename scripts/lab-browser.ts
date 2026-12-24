/**
 * Finds a Chromium for the lab's browser captures and says which one it was.
 *
 * Order: STIMS_CHROMIUM_PATH if set, then the browser Playwright resolves.
 * That is Playwright's own build, or on a cloud machine that can't download it
 * the one `bun run lab:cloud-browser` installed in its place. The cloud
 * browser renders in software, so captures stay correct (the lab steps a fake
 * clock, not wall time) but run slower, and the results are those of
 * SwiftShader, not a graphics card.
 */

import { existsSync } from 'node:fs';
import { type Browser, chromium } from 'playwright';
import { resolveAgentChromiumArgs } from './browser-launch.ts';
import { isCloudChromium } from './cloud-chromium.ts';

export interface LabBrowser {
  browser: Browser;
  /** Which Chromium launched, for the record. */
  source: 'env' | 'playwright' | 'cloud';
  executablePath: string;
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
    const cloud = isCloudChromium(playwrightPath);
    return {
      browser: await chromium.launch(
        cloud
          ? // This build is headless only, and has no graphics card to find.
            { headless: true, args: resolveAgentChromiumArgs() }
          : { headless: options.headless },
      ),
      source: cloud ? 'cloud' : 'playwright',
      executablePath: playwrightPath,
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
