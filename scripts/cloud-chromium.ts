/**
 * Where the cloud browser lives and how to recognise it.
 *
 * `bun run lab:cloud-browser` unpacks a software-rendering Chromium beside
 * Playwright's own builds, and `setup:browsers` links it into the place the
 * pinned Playwright looks. Every tool and browser test then launches it as if
 * it were Playwright's. The lab's captures still need to know which browser
 * drew them, so this says whether the resolved one is the cloud build.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';

/** Pinned so every cloud run measures with the same browser build. */
export const CLOUD_CHROMIUM_VERSION = '158.0.0';

/** The binary's name inside `cloudChromiumDir`. */
export const CLOUD_CHROMIUM_BINARY = 'chromium';

const DIR_NAME = 'stims-cloud-chromium';

/** The unpacked build, shared by every worktree on the machine. */
export function cloudChromiumDir(browsersRoot: string): string {
  return path.join(browsersRoot, `${DIR_NAME}-${CLOUD_CHROMIUM_VERSION}`);
}

/** The directory that holds one folder per browser build. */
export function browsersRootOf(playwrightExecutable: string): string {
  return path.resolve(playwrightExecutable, '..', '..', '..');
}

/** Whether Playwright's executable path leads to the cloud build. */
export function isCloudChromium(playwrightExecutable: string): boolean {
  try {
    return realpathSync(playwrightExecutable).includes(
      `${path.sep}${DIR_NAME}`,
    );
  } catch {
    return false;
  }
}
