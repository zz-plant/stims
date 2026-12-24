/**
 * What a preset's shaders find in the blurred picture (sampler_blur1 to 3).
 *
 * MilkDrop blurs the frame between the warp and this frame's waves and
 * shapes. Blurring the finished frame instead put new geometry into the blur
 * one frame early, so a warp shader that subtracts the blur to find edges
 * wiped every wave out as soon as it was drawn, and presets built on that went
 * dark or stopped following the music.
 *
 * Drives the production WebGL feedback manager through the in-page harness
 * (see feedback-continuity-harness.ts), whose picture is one white quad in the
 * top left. WebGPU has a single blur with its own timing and isn't covered.
 */
import { afterAll, beforeAll, expect } from 'bun:test';
import { chromium } from 'playwright';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { closeQuietly, withDeadline } from './deadline.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import { HEADLESS, WEBGL_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5179;
const SERVER_URL = `http://127.0.0.1:${TEST_PORT}`;

let devServer: DevServerHandle | null = null;

beforeAll(
  async () => {
    if (!hasChromium) return;
    devServer = await startDevServer({ port: TEST_PORT });
  },
  { timeout: 60000 },
);

afterAll(async () => {
  const server = devServer;
  devServer = null;
  await server?.stop();
});

const presetSource = (decay: number, stage: 'warp' | 'comp', body: string) =>
  [
    '[preset00]',
    `fDecay=${decay}`,
    'fGammaAdj=1.0',
    'fVideoEchoAlpha=0',
    'fWaveAlpha=0',
    'zoom=1',
    'warp=0',
    `${stage}_1=\`shader_body`,
    `${stage}_2=\`{`,
    `${stage}_3=\`${body}`,
    `${stage}_4=\`}`,
    '',
  ].join('\n');

/** Draws the quad for one frame, then nothing, and reads that second frame. */
async function frameAfterQuad(source: string) {
  const browser = await chromium.launch({
    headless: HEADLESS,
    args: WEBGL_RENDERER_ARGS,
  });
  try {
    const page = await browser.newPage();
    // Any same-origin document will do: the harness is imported into it.
    await page.goto(`${SERVER_URL}/robots.txt`, {
      waitUntil: 'domcontentloaded',
    });
    return await withDeadline(
      page.evaluate(
        async ({ harnessModule, source }) => {
          const { createFeedbackHarness } = (await import(
            harnessModule
          )) as typeof import('./feedback-continuity-harness.ts');
          const harness = await createFeedbackHarness('webgl');
          try {
            await harness.applyPreset(source);
            await harness.renderFrame();
            harness.setScene('empty');
            return await harness.renderFrame();
          } finally {
            harness.dispose();
          }
        },
        { harnessModule: '/tests/e2e/feedback-continuity-harness.ts', source },
      ),
      60000,
      'rendering the blur picture',
    );
  } finally {
    await closeQuietly(browser);
  }
}

requiredBrowserTest(
  'an edge filter in the warp shader keeps what was just drawn',
  async () => {
    const [topLeft] = await frameAfterQuad(
      presetSource(
        1,
        'warp',
        'ret = tex2D(sampler_main, uv).xyz - tex2D(sampler_blur1, uv).xyz;',
      ),
    );
    expect(topLeft).toBeGreaterThan(200);
  },
  { timeout: 90000 },
);

requiredBrowserTest(
  'the blur has faded as much as the picture it came from',
  async () => {
    const [topLeft] = await frameAfterQuad(
      presetSource(0.5, 'comp', 'ret = tex2D(sampler_blur1, uv).xyz;'),
    );
    expect(topLeft).toBeGreaterThan(100);
    expect(topLeft).toBeLessThan(150);
  },
  { timeout: 90000 },
);
