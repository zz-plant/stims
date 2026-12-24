/**
 * Which way is down inside a preset's own shaders.
 *
 * MilkDrop's shader coordinates run down the screen: uv.y is 0 at the top.
 * Bodies here used to get the renderer's own coordinate, which runs up. A
 * plain `tex2D(sampler_main, uv)` looks right either way, so nothing showed
 * until a body added an offset; then smoke that should rise sank, and the
 * shader pulled against the per-frame motion. The reads have to turn over
 * together with the coordinate, blur included, or the picture lands upside
 * down.
 *
 * Drives the production feedback managers through the in-page harness (see
 * feedback-continuity-harness.ts) with one bright quad as the picture.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium } from 'playwright';
import { hasChromium, requiredBrowserTest } from './browser-availability.ts';
import { closeQuietly, withDeadline } from './deadline.ts';
import { type DevServerHandle, startDevServer } from './dev-server.ts';
import type {
  FeedbackHarnessBackend,
  QuadrantLuminance,
} from './feedback-continuity-harness.ts';
import { HEADLESS_ENVIRONMENT } from './headless-environment.ts';
import { HEADLESS, WEBGL_RENDERER_ARGS } from './webgl-launch.ts';

const TEST_PORT = 5178;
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

const COPY = 'ret = tex2D(sampler_main, uv).xyz;';

function presetSource({ warp = COPY, comp = COPY }) {
  const body = (stage: string, statement: string) => [
    `${stage}_1=\`shader_body`,
    `${stage}_2=\`{`,
    `${stage}_3=\`${statement}`,
    `${stage}_4=\`}`,
  ];
  return [
    '[preset00]',
    'fDecay=1',
    'fGammaAdj=1.0',
    'fVideoEchoAlpha=0',
    'fWaveAlpha=0',
    'zoom=1',
    'warp=0',
    ...body('warp', warp),
    ...body('comp', comp),
    '',
  ].join('\n');
}

const UP_A_QUARTER = 'ret = tex2D(sampler_main, uv + float2(0, 0.25)).xyz;';

/** Every picture the tests below read, rendered in one page. */
const PRESETS = {
  warpRamp: presetSource({ warp: 'ret = float3(uv.y, uv.y, uv.y);' }),
  warpOrigRamp: presetSource({
    warp: 'ret = float3(uv_orig.y, uv_orig.y, uv_orig.y);',
  }),
  compRamp: presetSource({ comp: 'ret = float3(uv.y, uv.y, uv.y);' }),
  copy: presetSource({}),
  blur: presetSource({ comp: 'ret = texture(sampler_blur1, uv).xyz;' }),
  warpOffset: presetSource({ warp: UP_A_QUARTER }),
  compOffset: presetSource({ comp: UP_A_QUARTER }),
};

type PictureName = keyof typeof PRESETS;

async function renderPictures(backend: FeedbackHarnessBackend) {
  const browser = await chromium.launch({
    headless: HEADLESS,
    args:
      backend === 'webgpu'
        ? [...WEBGL_RENDERER_ARGS, '--enable-unsafe-webgpu']
        : WEBGL_RENDERER_ARGS,
  });
  try {
    const page = await browser.newPage();
    // Any same-origin document will do: the harness is imported into it.
    await page.goto(`${SERVER_URL}/robots.txt`, {
      waitUntil: 'domcontentloaded',
    });
    return await withDeadline(
      page.evaluate(
        async ({ harnessModule, backend, presets }) => {
          const { createFeedbackHarness } = (await import(
            harnessModule
          )) as typeof import('./feedback-continuity-harness.ts');
          const pictures: Record<string, QuadrantLuminance> = {};
          for (const [name, source] of Object.entries(presets)) {
            const harness = await createFeedbackHarness(backend);
            try {
              await harness.applyPreset(source);
              // Half-way up the frame for the offsets, top left otherwise.
              if (name.endsWith('Offset')) harness.moveQuad(-0.5, 0);
              pictures[name] = await harness.renderFrame();
              if (name === 'blur') {
                pictures[name] = await harness.renderFrame();
              }
              if (name === 'warpOffset') {
                // The next frame shows only what the warp carried over.
                harness.setScene('empty');
                pictures[name] = await harness.renderFrame();
              }
            } finally {
              harness.dispose();
            }
          }
          return pictures;
        },
        {
          harnessModule: '/tests/e2e/feedback-continuity-harness.ts',
          backend,
          presets: PRESETS,
        },
      ),
      90000,
      `rendering the ${backend} shader coordinate pictures`,
    );
  } finally {
    await closeQuietly(browser);
  }
}

for (const { backend, run } of [
  { backend: 'webgl', run: requiredBrowserTest },
  // Native WebGPU needs a real adapter; CI and cloud containers render
  // through SwiftShader, which has none.
  {
    backend: 'webgpu',
    run: hasChromium ? test.skipIf(HEADLESS_ENVIRONMENT) : test.skip,
  },
] as const) {
  describe(`preset shader coordinates (${backend})`, () => {
    run(
      'run down the screen, and pictures stay the right way up',
      async () => {
        const pictures = (await renderPictures(backend)) as Record<
          PictureName,
          QuadrantLuminance
        >;

        for (const name of ['warpRamp', 'warpOrigRamp', 'compRamp'] as const) {
          const [topLeft, , bottomLeft] = pictures[name];
          if (name === 'compRamp') {
            expect(bottomLeft - topLeft, name).toBeGreaterThan(80);
          } else {
            // The quad covers the top left; the right side is bare warp.
            const [, topRight, , bottomRight] = pictures[name];
            expect(bottomRight - topRight, name).toBeGreaterThan(80);
          }
        }

        // WebGPU's blur texture stays black in this harness with or without
        // the flip, so it can't show which way up the blur is there.
        const upright =
          backend === 'webgl'
            ? (['copy', 'blur'] as const)
            : (['copy'] as const);
        for (const name of upright) {
          const [topLeft, topRight, bottomLeft, bottomRight] = pictures[name];
          const others = Math.max(topRight, bottomLeft, bottomRight);
          expect(topLeft - others, name).toBeGreaterThan(100);
        }

        // Reading from further down brings the picture up.
        for (const name of ['warpOffset', 'compOffset'] as const) {
          const [topLeft, , bottomLeft] = pictures[name];
          expect(topLeft - bottomLeft, name).toBeGreaterThan(150);
        }
      },
      { timeout: 120000 },
    );
  });
}
