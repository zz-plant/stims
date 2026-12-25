/**
 * Photosensitive-risk audit across the preset corpus.
 *
 * Renders each preset on a deterministic simulated timeline (the engine's
 * agent hook, not wall clock), reads the GL drawing buffer per frame,
 * reduces it to a tile grid of WCAG relative luminance, and runs the
 * flash-threshold analysis in flash-analysis.ts.
 *
 * Determinism matters twice over here: the frame delta is exact, so
 * "flashes per second" is a real rate rather than an artifact of machine
 * load, and the audio signal is the engine's synthetic preview waveform
 * (optionally with beat pulses), so every preset is measured under an
 * identical stimulus instead of whatever song happened to be playing.
 *
 * This flags presets for review. It is not a medical determination, and a
 * preset under threshold here is not thereby certified safe for anyone.
 *
 * FIXED (was KNOWN): repeated captures of the same preset used to disagree
 * -- `peak=7/s (runs 5/8/7)`, one preset at 13, 8 and 10 flashes/s on three
 * identical invocations, krash at 0, 48 and 0 -- with heavy-feedback
 * presets varying most. Two causes, both "the capture did not start from a
 * clean state":
 *
 *   1. The warm-up pump passed no `startTime`, so nothing was reset: each
 *      capture began wherever the page's own animation loop had left the
 *      clock, the VM and the feedback buffers since the preset loaded.
 *   2. Even with `startTime`, the reset covered the VM and the feedback
 *      chain but not the audio signal tracker, whose attenuated bands and
 *      beat history are smoothed over seconds; and the tracker's own
 *      reset() restored its attenuated bands to 1 where a fresh tracker
 *      starts them at 0. The same synthetic audio produced different
 *      bass_att/treb_att and beats on every pump after the first.
 *
 * With both fixed, repeated reset pumps of the same preset render
 * identical frames (checked frame by frame on several presets), and krash
 * measures 0/0/0. `--repeat=N` still captures each preset N times and
 * reports the median and spread (`repeatPeaks`, `repeatRedPeaks`); a spread
 * now means something is nondeterministic again, not that it is expected.
 *
 * ALSO KNOWN: measuring at a smaller viewport is not a valid shortcut. The
 * per-frame `gl.readPixels` dominates runtime, so 320x180 with stride 1 --
 * the same 57,600 samples as the 960x540 default at stride 3 -- looks like a
 * free 9x. It is not: mig-056 reports 6/s at full size and 0/s at 320x180,
 * a clean-versus-failing disagreement, because the renderer rasterises thin
 * bright structures out of existence at that size. It was also only ~1.8x
 * faster in practice. The viewport is configurable for experiments; do not
 * sweep the corpus with it.
 *
 * Usage:
 *   bun run scripts/analyze-preset-flash.ts                 # 50-preset sample
 *   bun run scripts/analyze-preset-flash.ts --count=200
 *   bun run scripts/analyze-preset-flash.ts --all
 *   bun run scripts/analyze-preset-flash.ts --ids=a,b,c
 *   bun run scripts/analyze-preset-flash.ts --beat-pulse    # with kick transients
 *   bun run scripts/analyze-preset-flash.ts --fps=30        # power-saving rate
 *   bun run scripts/analyze-preset-flash.ts --warmup=10     # slow feedback build
 *   bun run scripts/analyze-preset-flash.ts --out=report.json
 *   bun run scripts/analyze-preset-flash.ts --governor       # with/without
 *   bun run scripts/analyze-preset-flash.ts --all --shard=1/4 # one of 4 runs
 *
 * `--shard=k/n` takes every nth preset starting at k-1, so n processes cover
 * the corpus with no overlap. The measurement is wall-clock independent --
 * frames are stepped through the agent hook, not sampled in real time -- so
 * running shards concurrently is safe: it changes throughput and nothing
 * else. Each shard writes its own file, `flash-audit.shard-k-of-n.json`,
 * unless `--out` names one: the report is rewritten after every preset, so
 * shards sharing a file would overwrite each other's results. Merge each
 * shard's file with `merge-flash-audit.ts`; merging is additive.
 *
 * It changes throughput less than you would hope. Measured on an M-series
 * laptop: one shard alone managed 0.73 presets/min, and four concurrent
 * shards managed 0.8/min BETWEEN them -- about 1.1x, not 4x. The bottleneck
 * is not CPU but the per-frame `gl.readPixels` of a 960x540 buffer, 390
 * times per preset, which the GPU serialises no matter how many browsers ask
 * at once. So shard across MACHINES, not across cores; on one box, two
 * shards is already past the point of return.
 *
 * That put a full pass at about 40 hours on that laptop. A 4-core cloud
 * machine with no graphics card did the whole catalog at both rates in about
 * 7 hours on 2026-12-24: Mesa's lavapipe (`STIMS_LAVAPIPE=1`, see
 * browser-launch.ts) draws about four times faster than SwiftShader, and
 * four processes at once keep its cores busy. Reading a downscaled buffer
 * would be cheaper still, and wrong: the analysis thresholds per pixel BEFORE
 * any spatial averaging, because averaging first scales sparse
 * bright-on-black flashes below the threshold entirely.
 *
 * `--governor` measures each preset TWICE from one render pass: the raw
 * timeline, and the timeline as the runtime flash governor
 * (packages/flash-guard/src/governor.ts) would have presented it. That is
 * the only honest way to check the governor against real content -- its unit
 * tests use synthetic full-field strobes, which have none of the texture,
 * localized flicker, or motion that real presets do. It also reports what the
 * governor itself counts on the raw frames (`governor counts N/s`), which
 * should equal this audit's peak: both apply the same rule to the same
 * frames. This track used to hand the governor tile means while the live
 * sampler read one point per tile, so it could not show that the live
 * governor counted 12 flashes on a preset this audit reads at 0. It now
 * reads the live sampler's field, pixel for pixel, red-flash field included,
 * and scores both channels of the governed timeline.
 *
 * The governed timeline is each frame's pixels through the stage's CSS
 * brightness() as Chromium applies it, to sRGB bytes, at the scale in force
 * when the frame was drawn. It used to multiply linear luminance by the
 * scale, the same mistake the governor made about its own filter, so the two
 * agreed with each other and not with the screen; and it applied each
 * decision to the frame that made it, one frame sooner than the live
 * governor's off-thread readback can. The report carries the scale too
 * (`governedMeanScale`, `governedMinScale`): a governed peak under the
 * limit says nothing about how dark the governor held the stage to get it.
 */

import { writeFileSync } from 'node:fs';
import { analyzeFlashEvents, type FlashAnalysis } from 'flash-guard';
import { UI_PREFS_KEY } from '../src/js/milkdrop/runtime/persistence.ts';
import { ensureDevServer } from './dev-server.ts';
import { launchLabChromium, READ_WEBGL_RENDERER } from './lab-browser.ts';

const DEFAULT_COUNT = 50;
const DEFAULT_PORT = 5199;
const DEFAULT_OUT = 'flash-audit.json';
// 5 seconds of simulated timeline. Long enough for a 1s sliding window to
// have somewhere to slide; short enough to audit at scale.
const CAPTURE_SECONDS = 5;
// Feedback presets accumulate structure over time; measuring from frame 0
// would score the warm-up ramp rather than the preset's steady behavior.
// `--warmup=<seconds>` gives slow ones longer. Some stay black under the
// synthetic signal however long they run (eos-heater-core-c, even after
// 15 s), and catalog:merge-flash refuses such a blank capture.
const DEFAULT_WARMUP_SECONDS = 1.5;
// The live loop steps the VM once per drawn frame, with that frame's delta,
// so a display rate is a frame delta here. 60 is what most visitors get;
// power saving caps the stage at 30 (core/power-state.ts). Per-frame motion
// (zoom, rot, the warp mesh) is the same at either rate, but anything driven
// by `time` moves twice as far per frame at 30, so a preset can be calm at
// 60 and flash at 30 (geiss-beat-dots-2: 0/s and 3/s); catalog:merge-flash
// keeps the worse of the two. A README clip is neither rate: it captures
// every second 60 Hz step, which doubles the per-frame motion as well. That
// is how geiss-casino reads 17/s as a clip and 0/s at both rates here.
const DEFAULT_FPS = 60;
const TILE_COLS = 32;
const TILE_ROWS = 18;
// Pixel stride when averaging within a tile. 3 keeps ~1/9 of pixels —
// enough to catch sparse bright structures a centre sample misses,
// without making a 300-frame capture quadratically expensive.
const SAMPLE_STRIDE = 3;
const DEFAULT_VIEWPORT = { width: 960, height: 540 };
const BOOT_TIMEOUT_MS = 45000;
const SWAP_TIMEOUT_MS = 90000;
/** Real time between loading a preset and measuring it. */
const SETTLE_MS = 800;

// Each preset compiles shaders and allocates feedback targets; hundreds of
// swaps in one context eventually exhausts GPU resources and kills the
// page. generate-thumbnails.ts hits the same wall and recycles every 100 —
// this pass reads back 300 full framebuffers per preset, so it recycles
// far more aggressively.
const PAGE_RECYCLE_EVERY = 20;

interface PresetEntry {
  id: string;
  title?: string;
  author?: string;
}

type CapturedFrames = {
  rising: number[][];
  falling: number[][];
  /** Per transition, `flashSwing` of the brightening and darkening samples. */
  risingSwing: number[];
  fallingSwing: number[];
  redRising: number[][];
  redFalling: number[][];
  govRising: number[][];
  govFalling: number[][];
  govRedRising: number[][];
  govRedFalling: number[][];
  governorRawPeak: number;
  /** The governor's brightness() factor on each captured frame. */
  govScales: number[];
  tilePixels: number;
  frameMeanLuminance: number[];
  frameMeanDelta: number[];
};

export interface PresetFlashReport extends FlashAnalysis {
  /** Spread across --repeat captures of the same preset, when > 1. */
  repeatPeaks?: number[];
  repeatRedPeaks?: number[];
  /** Peak flashes/s the runtime governor would have presented (--governor). */
  governedPeakFlashesPerSecond?: number;
  /** Peak red flashes/s the runtime governor would have presented. */
  governedPeakRedFlashesPerSecond?: number;
  /**
   * Peak flashes/s the governor itself counts on the same unmitigated frames
   * (--governor). It applies the same WCAG rule, so it should match
   * `peakFlashesPerSecond`; a gap means the two instruments disagree.
   */
  governorRawPeakFlashesPerSecond?: number;
  governedExceedsThreshold?: boolean;
  governedExceedsRedThreshold?: boolean;
  /** The governor's brightness() factor over the capture (--governor). */
  governedMeanScale?: number;
  governedMinScale?: number;
  presetId: string;
  title: string;
  author: string;
  error?: string;
}

/**
 * The report file: `--out` when given, else one per shard, so concurrent
 * shards never share a file. A single unsharded run keeps the old name.
 */
function defaultOutPath(shardIndex: number, shardCount: number) {
  return shardCount > 1
    ? `flash-audit.shard-${shardIndex + 1}-of-${shardCount}.json`
    : DEFAULT_OUT;
}

/**
 * With `--repeat`, the run each channel reports: the median by that
 * channel's own peak. The catalog marks a preset high when either channel
 * is over the limit, so red figures borrowed from the general channel's
 * median run could come from the run with the lowest red peak and hide a
 * red-flash warning. Returns the general median (its capture also feeds the
 * `--governor` track) and its analysis with the red figures replaced by the
 * red median's.
 */
export function medianRun<T extends { analysis: FlashAnalysis }>(
  attempts: readonly T[],
): { run: T; analysis: FlashAnalysis } {
  const medianBy = (key: 'peakFlashesPerSecond' | 'peakRedFlashesPerSecond') =>
    [...attempts].sort((a, b) => a.analysis[key] - b.analysis[key])[
      Math.floor(attempts.length / 2)
    ] as T;
  const run = medianBy('peakFlashesPerSecond');
  const red = medianBy('peakRedFlashesPerSecond').analysis;
  return {
    run,
    analysis: {
      ...run.analysis,
      peakRedFlashesPerSecond: red.peakRedFlashesPerSecond,
      totalRedFlashes: red.totalRedFlashes,
      exceedsRedThreshold: red.exceedsRedThreshold,
    },
  };
}

export function parseArgs(argv: string[]) {
  const governor = argv.includes('--governor');
  const repeatArg = argv.find((a) => a.startsWith('--repeat='))?.split('=')[1];
  const repeat = repeatArg ? Math.max(1, Number(repeatArg)) : 1;
  const viewportArg = argv
    .find((a) => a.startsWith('--viewport='))
    ?.split('=')[1];
  const viewport = viewportArg
    ? {
        width: Number(viewportArg.split('x')[0]),
        height: Number(viewportArg.split('x')[1]),
      }
    : DEFAULT_VIEWPORT;
  const strideArg = argv.find((a) => a.startsWith('--stride='))?.split('=')[1];
  const stride = strideArg ? Number(strideArg) : SAMPLE_STRIDE;
  const shardArg = argv.find((a) => a.startsWith('--shard='))?.split('=')[1];
  let shardIndex = 0;
  let shardCount = 1;
  if (shardArg) {
    const [k, n] = shardArg.split('/').map(Number);
    if (!Number.isFinite(k) || !Number.isFinite(n) || k < 1 || n < 1 || k > n) {
      throw new Error(
        `--shard expects k/n with 1 <= k <= n, got "${shardArg}"`,
      );
    }
    shardIndex = k - 1;
    shardCount = n;
  }
  const fps = Number(
    argv.find((a) => a.startsWith('--fps='))?.split('=')[1] ?? DEFAULT_FPS,
  );
  if (!(fps > 0)) throw new Error('--fps expects a positive rate');
  const warmupSeconds = Number(
    argv.find((a) => a.startsWith('--warmup='))?.split('=')[1] ??
      DEFAULT_WARMUP_SECONDS,
  );
  if (!(warmupSeconds >= 0)) {
    throw new Error('--warmup expects seconds, 0 or more');
  }
  const swapTimeoutArg = argv
    .find((a) => a.startsWith('--swap-timeout='))
    ?.split('=')[1];
  const get = (flag: string) =>
    argv
      .find((a) => a.startsWith(`--${flag}=`))
      ?.split('=')
      .slice(1)
      .join('=');
  return {
    count: Number(get('count') ?? DEFAULT_COUNT),
    all: argv.includes('--all'),
    ids:
      get('ids')
        ?.split(',')
        .map((s) => s.trim())
        .filter(Boolean) ?? null,
    beatPulse: argv.includes('--beat-pulse'),
    port: Number(get('port') ?? DEFAULT_PORT),
    out: get('out') ?? defaultOutPath(shardIndex, shardCount),
    headless: !argv.includes('--no-headless'),
    governor,
    shardIndex,
    shardCount,
    swapTimeoutMs: swapTimeoutArg ? Number(swapTimeoutArg) : SWAP_TIMEOUT_MS,
    viewport,
    stride,
    repeat,
    fps,
    deltaMs: 1000 / fps,
    captureFrames: Math.round(CAPTURE_SECONDS * fps),
    warmupFrames: Math.round(warmupSeconds * fps),
  };
}

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
}

/**
 * Evenly-spaced sample across the catalog rather than the first N: the
 * catalog is grouped by author/collection, so a head slice would measure
 * one artist's style and call it a corpus.
 */
function sampleEvenly<T>(items: T[], count: number): T[] {
  if (count >= items.length) return [...items];
  const stride = items.length / count;
  return Array.from({ length: count }, (_, i) => items[Math.floor(i * stride)]);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const catalogUrl = new URL(
    '../public/milkdrop-presets/catalog.json',
    import.meta.url,
  );
  const raw = JSON.parse(await Bun.file(catalogUrl).text()) as
    | { presets?: PresetEntry[] }
    | PresetEntry[];
  const allPresets: PresetEntry[] = Array.isArray(raw)
    ? raw
    : (raw.presets ?? []);

  const selected = args.ids
    ? allPresets.filter((p) => args.ids?.includes(p.id))
    : args.all
      ? allPresets
      : sampleEvenly(allPresets, args.count);
  // Stride rather than block: consecutive catalog entries tend to come from
  // the same pack, so a block split would give one shard all the heavy
  // presets from one library and skew both runtime and what each shard sees.
  const targets =
    args.shardCount > 1
      ? selected.filter((_, i) => i % args.shardCount === args.shardIndex)
      : selected;

  console.log(
    (args.shardCount > 1
      ? `[shard ${args.shardIndex + 1}/${args.shardCount}] `
      : '') +
      `Auditing ${targets.length} of ${allPresets.length} presets ` +
      `(${args.captureFrames} frames @ ${args.deltaMs.toFixed(2)}ms, ` +
      `beatPulse=${args.beatPulse})`,
  );

  const devServer = await ensureDevServer(args.port);
  const launched = await launchLabChromium({ headless: args.headless });
  const { browser } = launched;
  const ctx = await browser.newContext({ viewport: args.viewport });
  // Cut between presets. The default blend lasts 2.5 s and the warm-up 1.5,
  // so the first second of a capture still held the preset before it.
  await ctx.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({ transitionMode: 'cut' }));
  }, UI_PREFS_KEY);
  // Which browser and WebGL renderer measured these frames: a SwiftShader
  // run on a cloud machine is not a graphics card, and the file says so.
  const browserInfo = {
    source: launched.source,
    version: browser.version(),
    webglRenderer: await ctx
      .newPage()
      .then(async (probe) => {
        const renderer = await probe.evaluate(READ_WEBGL_RENDERER);
        await probe.close();
        return renderer;
      })
      .catch(() => 'unknown'),
  };
  console.log(
    `Browser: ${browserInfo.source} Chromium ${browserInfo.version}, WebGL ${browserInfo.webglRenderer}`,
  );

  const reports: PresetFlashReport[] = [];
  // catalog:merge-flash stamps each profile's measuredAt with this, so the
  // catalog records when the frames were read rather than when they merged.
  const generatedAt = new Date().toISOString();

  /**
   * Persist after every preset, not just at the end.
   *
   * A full-corpus audit is hours of work, and writing only on completion
   * means an interrupted run -- a timeout, a GPU reset, a closed laptop --
   * yields nothing at all. That made the instrument unusable for the one job
   * it is most needed for. Partial output is still valid: the merge step is
   * additive and treats absent presets as unmeasured, so a half-finished run
   * contributes exactly what it measured.
   */
  const flush = () => {
    try {
      writeFileSync(
        args.out,
        `${JSON.stringify({ generatedAt, fps: args.fps, browser: browserInfo, summary: { partial: true, analysed: reports.length }, reports }, null, 2)}\n`,
      );
    } catch {
      // A failed intermediate write must not abort the run; the final write
      // reports the real error.
    }
  };

  let page = await ctx.newPage();

  const bootPage = async (avoidId: string) => {
    const bootId = allPresets.find((p) => p.id !== avoidId)?.id;
    await page.goto(
      `http://127.0.0.1:${args.port}/?preset=${bootId}&agent=true&renderer=webgl&lockQualityStep=0`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () => typeof window.__STIMS_AGENT_RENDER_FRAMES__ === 'function',
      undefined,
      { timeout: BOOT_TIMEOUT_MS },
    );
  };

  const recyclePage = async (avoidId: string) => {
    await page.close().catch(() => {});
    page = await ctx.newPage();
    await bootPage(avoidId);
  };

  try {
    await bootPage(targets[0]?.id ?? '');

    for (const [index, preset] of targets.entries()) {
      const label = `[${index + 1}/${targets.length}] ${preset.id}`;
      if (index > 0 && index % PAGE_RECYCLE_EVERY === 0) {
        await recyclePage(preset.id);
      }
      try {
        await page.evaluate((presetId) => {
          window.postMessage({ type: 'toil:load_preset', presetId }, '*');
        }, preset.id);

        await page.waitForFunction(
          ({ presetId, minCanvasWidth }) => {
            const main = document.querySelector('#stims-main');
            if (main?.getAttribute('data-active-preset-id') !== presetId) {
              return false;
            }
            return [...document.querySelectorAll('canvas')].some(
              (c) => c.width >= minCanvasWidth,
            );
          },
          // Relative to the viewport, not a fixed 400: the constant silently
          // made every preset time out at any viewport narrower than 400,
          // which is exactly the configuration a cheaper corpus sweep wants.
          {
            presetId: preset.id,
            minCanvasWidth: Math.floor(args.viewport.width * 0.4),
          },
          { timeout: args.swapTimeoutMs },
        );

        // Shaders and textures finish loading after the preset is active, and
        // some only once a frame has asked for them. Without the wait the
        // start of a capture is missing them.
        await page.evaluate(async (settleMs) => {
          for (let i = 0; i < 4; i += 1) {
            window.__STIMS_AGENT_RENDER_FRAMES__?.({ frames: 1 });
            await new Promise((resolve) => setTimeout(resolve, settleMs / 4));
          }
        }, SETTLE_MS);

        const attempts: Array<{
          cap: CapturedFrames;
          analysis: FlashAnalysis;
        }> = [];
        for (let attempt = 0; attempt < args.repeat; attempt += 1) {
          const captured = await page.evaluate(
            async ({
              frames,
              deltaMs,
              warmup,
              cols,
              rows,
              beatPulse,
              SAMPLE_STRIDE,
              useGovernor,
              governorGrid,
              minCanvasWidth,
            }) => {
              const step = window.__STIMS_AGENT_RENDER_FRAMES__;
              if (typeof step !== 'function') {
                return { error: 'render hook missing' };
              }
              const canvas = [...document.querySelectorAll('canvas')].sort(
                (a, b) => b.width * b.height - a.width * a.height,
              )[0] as HTMLCanvasElement | undefined;
              // Same reason as the swap predicate: a fixed 400 rejects every
              // frame at any viewport narrower than that, so the threshold
              // follows the viewport instead of a constant.
              if (!canvas || canvas.width < minCanvasWidth) {
                return { error: 'stage canvas not available' };
              }
              const gl =
                (canvas.getContext(
                  'webgl2',
                ) as WebGL2RenderingContext | null) ??
                (canvas.getContext('webgl') as WebGLRenderingContext | null);
              if (!gl) return { error: 'no WebGL context' };

              // sRGB -> linear, WCAG relative luminance weights. Only 256
              // possible byte values, so the transfer function is tabulated
              // once instead of running ~72M pow() calls per preset — that
              // cost, not the GPU readback, is what made per-tile averaging
              // slow enough to be unusable.
              const LUT = new Float64Array(256);
              for (let i = 0; i < 256; i += 1) {
                const c = i / 255;
                LUT[i] =
                  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
              }

              const w = gl.drawingBufferWidth;
              const h = gl.drawingBufferHeight;
              const px = new Uint8Array(w * h * 4);
              const tileW = Math.max(1, Math.floor(w / cols));
              const tileH = Math.max(1, Math.floor(h / rows));

              // Sampled-pixel grid, fixed across frames so pixel N in one
              // frame is the same screen location in the next.
              const sampleXs: number[] = [];
              const sampleYs: number[] = [];
              const sampleTile: number[] = [];
              for (let ty = 0; ty < rows; ty += 1) {
                for (let tx = 0; tx < cols; tx += 1) {
                  const x1 = Math.min(w, tx * tileW + tileW);
                  const y1 = Math.min(h, ty * tileH + tileH);
                  for (let y = ty * tileH; y < y1; y += SAMPLE_STRIDE) {
                    for (let x = tx * tileW; x < x1; x += SAMPLE_STRIDE) {
                      sampleXs.push(x);
                      sampleYs.push(y);
                      sampleTile.push(ty * cols + tx);
                    }
                  }
                }
              }
              const sampleCount = sampleXs.length;
              const tileCount = cols * rows;
              // Even sampling means every tile gets the same denominator.
              const tilePixels = Math.max(
                1,
                Math.floor(sampleCount / tileCount),
              );

              // Vite serves the package source from the dev server, as for
              // the governor below; through a variable, so tsc leaves it be.
              const analysisModule = '/packages/flash-guard/src/analysis.ts';
              const { flashSwing } = (await import(
                /* @vite-ignore */ analysisModule
              )) as {
                flashSwing: (
                  swings: Float64Array,
                  tileOf: number[],
                  rising: boolean,
                  tilePixels: number,
                  cols: number,
                  rows: number,
                ) => number;
              };

              // Warm up so feedback presets are measured at steady state,
              // from a reset: startTime pins the clock and re-initialises the
              // VM and the feedback buffers. Without it the capture began
              // wherever the page's own animation loop had left them since
              // the preset loaded -- a wall-clock-dependent state, so the
              // same preset measured differently on every capture.
              step({ frames: warmup, deltaMs, beatPulse, startTime: 0 });

              // Governed track: the same frames as the viewer would have seen
              // with the runtime governor engaged. Computed alongside the raw
              // track from ONE render pass, so both are measured against
              // identical pixels.
              type Governor = {
                sample: (
                  t: number,
                  samples: Float32Array,
                  c: number,
                  r: number,
                  options: {
                    density: number;
                    viewScale: number;
                    red?: { values: Float32Array; saturated: Uint8Array };
                  },
                ) => { luminanceScale: number; flashesInWindow: number };
              };
              let governor: Governor | null = null;
              // A second governor, never mitigated: its own flash count on
              // the raw frames, to set beside this audit's.
              let rawGovernor: Governor | null = null;
              let governorRawPeak = 0;
              let governorDensity = 1;
              if (useGovernor) {
                // Vite serves this from the dev server; the specifier is a URL
                // rather than a path tsc can resolve, so it goes through a
                // variable to keep the module graph out of the typecheck.
                const governorModule = '/packages/flash-guard/src/governor.ts';
                const mod = (await import(
                  /* @vite-ignore */ governorModule
                )) as {
                  createFlashGovernor: () => Governor;
                  RECOMMENDED_GRID: number;
                  RECOMMENDED_SAMPLE_DENSITY: number;
                };
                governor = mod.createFlashGovernor();
                rawGovernor = mod.createFlashGovernor();
                governorGrid = mod.RECOMMENDED_GRID;
                governorDensity = mod.RECOMMENDED_SAMPLE_DENSITY;
              }
              // The field the live sampler reads: one pixel per sample,
              // nearest the centre of each cell of a (grid * density)-square
              // lattice over the frame. readPixels rows run bottom-up, which
              // flips the field and changes nothing the governor measures.
              const govEdge = governorGrid * governorDensity;
              const govOffsets = new Uint32Array(govEdge * govEdge);
              for (let gy = 0; gy < govEdge; gy += 1) {
                const y = Math.min(
                  h - 1,
                  Math.floor(((gy + 0.5) * h) / govEdge),
                );
                for (let gx = 0; gx < govEdge; gx += 1) {
                  const x = Math.min(
                    w - 1,
                    Math.floor(((gx + 0.5) * w) / govEdge),
                  );
                  govOffsets[gy * govEdge + gx] = (y * w + x) * 4;
                }
              }
              const govField = new Float32Array(govEdge * govEdge);
              const govRed = {
                values: new Float32Array(govEdge * govEdge),
                saturated: new Uint8Array(govEdge * govEdge),
              };
              let govScale = 1;
              const govScales: number[] = [];
              // brightness() scales sRGB-encoded values, not linear light, so
              // the governed frame is each pixel's bytes scaled and then
              // linearized: brightness(0.5) leaves about a fifth of the
              // luminance, not half. Tabulated per scale, which moves at most
              // once a frame.
              const govLut = new Float64Array(256);
              let govLutScale = Number.NaN;
              let prevGovLum: Float64Array | null = null;
              const curGovLum = new Float64Array(sampleCount);
              // The governed red-flash values. A CSS brightness filter scales
              // the sRGB channels, so it scales max(0, R-G-B) by the same
              // factor and leaves R/(R+G+B), the saturation test, unchanged.
              let prevGovRed: Float64Array | null = null;
              const curGovRed = new Float64Array(sampleCount);
              const govRising: number[][] = [];
              const govFalling: number[][] = [];
              const govRedRising: number[][] = [];
              const govRedFalling: number[][] = [];

              let prevLum: Float64Array | null = null;
              const curLum = new Float64Array(sampleCount);
              // Red-flash channel per PEAT/Harding: value = max(0, R-G-B)*320
              // on 0..1 channels, and a transition only qualifies when it
              // moves to or from a saturated red (R/(R+G+B) >= 0.8).
              let prevRed: Float64Array | null = null;
              let prevRedSat: Uint8Array | null = null;
              const curRed = new Float64Array(sampleCount);
              const curRedSat = new Uint8Array(sampleCount);
              const rising: number[][] = [];
              const falling: number[][] = [];
              // The swing each transition carried over the area rule, for
              // the profile's maxLuminanceDelta (see flashSwing).
              const swings = new Float64Array(sampleCount);
              const risingSwing: number[] = [];
              const fallingSwing: number[] = [];
              const redRising: number[][] = [];
              const redFalling: number[][] = [];
              const frameMeanLuminance: number[] = [];
              const frameMeanDelta: number[] = [];

              for (let f = 0; f < frames; f += 1) {
                step({ frames: 1, deltaMs, beatPulse });
                // readPixels reads whatever buffer is bound. From August to
                // December 2026 that was a blur buffer on every preset that
                // samples blur, and presets that flash were rated calm.
                if (gl.getParameter(gl.FRAMEBUFFER_BINDING)) {
                  return { error: 'frame did not end on the screen' };
                }
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
                // On a lost context readPixels leaves `px` as it was, so the
                // rest of the capture would hold still and rate as calm. The
                // word "crash" makes the catch below open a fresh page.
                if (gl.isContextLost()) {
                  throw new Error('WebGL context lost, renderer crash');
                }

                let lumSum = 0;
                for (let i = 0; i < sampleCount; i += 1) {
                  const o = (sampleYs[i] * w + sampleXs[i]) * 4;
                  const r = px[o];
                  const g = px[o + 1];
                  const b = px[o + 2];
                  const l = 0.2126 * LUT[r] + 0.7152 * LUT[g] + 0.0722 * LUT[b];
                  curLum[i] = l;
                  lumSum += l;
                  curRed[i] = Math.max(0, (r - g - b) / 255) * 320;
                  const rgbSum = r + g + b;
                  curRedSat[i] = rgbSum > 0 && r / rgbSum >= 0.8 ? 1 : 0;
                }
                frameMeanLuminance.push(lumSum / sampleCount);

                if (governor) {
                  for (let gi = 0; gi < govField.length; gi += 1) {
                    const o = govOffsets[gi];
                    const r = px[o];
                    const g = px[o + 1];
                    const b = px[o + 2];
                    govField[gi] =
                      0.2126 * LUT[r] + 0.7152 * LUT[g] + 0.0722 * LUT[b];
                    govRed.values[gi] = Math.max(0, (r - g - b) / 255) * 320;
                    const rgbSum = r + g + b;
                    govRed.saturated[gi] =
                      rgbSum > 0 && r / rgbSum >= 0.8 ? 1 : 0;
                  }
                  // Shown through the mitigation in force when it was drawn.
                  // The live decision lands after its frame (the readback is
                  // off-thread), so it governs the frames after it.
                  if (govLutScale !== govScale) {
                    for (let b = 0; b < 256; b += 1) {
                      const c = (b / 255) * govScale;
                      govLut[b] =
                        c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
                    }
                    govLutScale = govScale;
                  }
                  for (let i = 0; i < sampleCount; i += 1) {
                    const o = (sampleYs[i] * w + sampleXs[i]) * 4;
                    curGovLum[i] =
                      0.2126 * govLut[px[o]] +
                      0.7152 * govLut[px[o + 1]] +
                      0.0722 * govLut[px[o + 2]];
                    curGovRed[i] = curRed[i] * govScale;
                  }
                  govScales.push(govScale);
                  // Judged through the mitigation already in force: the
                  // governor must observe what the viewer sees, not the raw
                  // frame, or it never registers its own effect.
                  govScale = governor.sample(
                    f * deltaMs,
                    govField,
                    governorGrid,
                    governorGrid,
                    {
                      density: governorDensity,
                      viewScale: govScale,
                      red: govRed,
                    },
                  ).luminanceScale;
                  if (rawGovernor) {
                    governorRawPeak = Math.max(
                      governorRawPeak,
                      rawGovernor.sample(
                        f * deltaMs,
                        govField,
                        governorGrid,
                        governorGrid,
                        { density: governorDensity, viewScale: 1 },
                      ).flashesInWindow,
                    );
                  }
                }

                if (prevLum && prevRed && prevRedSat) {
                  // Magnitude is decided per pixel, against the full-scale
                  // WCAG threshold, BEFORE any spatial aggregation. Averaging
                  // luminance over a tile first would scale each swing down
                  // by the flashing region's coverage — on sparse
                  // bright-on-black presets that pushed genuine flashes two
                  // orders of magnitude under the threshold and reported
                  // zero flashes corpus-wide.
                  const up = new Array(tileCount).fill(0);
                  const down = new Array(tileCount).fill(0);
                  const redUp = new Array(tileCount).fill(0);
                  const redDown = new Array(tileCount).fill(0);
                  let deltaSum = 0;
                  for (let i = 0; i < sampleCount; i += 1) {
                    const before = prevLum[i];
                    const after = curLum[i];
                    deltaSum += Math.abs(after - before);
                    swings[i] = 0;
                    if (
                      Math.abs(after - before) >= 0.1 &&
                      Math.min(before, after) < 0.8
                    ) {
                      swings[i] = after - before;
                      if (after > before) up[sampleTile[i]] += 1;
                      else down[sampleTile[i]] += 1;
                    }
                    const redBefore = prevRed[i];
                    const redAfter = curRed[i];
                    if (
                      (prevRedSat[i] === 1 || curRedSat[i] === 1) &&
                      Math.abs(redAfter - redBefore) > 20
                    ) {
                      if (redAfter > redBefore) redUp[sampleTile[i]] += 1;
                      else redDown[sampleTile[i]] += 1;
                    }
                  }
                  if (governor && prevGovLum && prevGovRed) {
                    const gUp = new Array(tileCount).fill(0);
                    const gDown = new Array(tileCount).fill(0);
                    const gRedUp = new Array(tileCount).fill(0);
                    const gRedDown = new Array(tileCount).fill(0);
                    for (let i = 0; i < sampleCount; i += 1) {
                      const before = prevGovLum[i];
                      const after = curGovLum[i];
                      if (
                        Math.abs(after - before) >= 0.1 &&
                        Math.min(before, after) < 0.8
                      ) {
                        if (after > before) gUp[sampleTile[i]] += 1;
                        else gDown[sampleTile[i]] += 1;
                      }
                      const redBefore = prevGovRed[i];
                      const redAfter = curGovRed[i];
                      if (
                        (prevRedSat[i] === 1 || curRedSat[i] === 1) &&
                        Math.abs(redAfter - redBefore) > 20
                      ) {
                        if (redAfter > redBefore) gRedUp[sampleTile[i]] += 1;
                        else gRedDown[sampleTile[i]] += 1;
                      }
                    }
                    govRising.push(gUp);
                    govFalling.push(gDown);
                    govRedRising.push(gRedUp);
                    govRedFalling.push(gRedDown);
                  }
                  rising.push(up);
                  falling.push(down);
                  risingSwing.push(
                    flashSwing(
                      swings,
                      sampleTile,
                      true,
                      tilePixels,
                      cols,
                      rows,
                    ),
                  );
                  fallingSwing.push(
                    flashSwing(
                      swings,
                      sampleTile,
                      false,
                      tilePixels,
                      cols,
                      rows,
                    ),
                  );
                  redRising.push(redUp);
                  redFalling.push(redDown);
                  frameMeanDelta.push(deltaSum / sampleCount);
                }
                if (governor) {
                  prevGovLum = prevGovLum
                    ? prevGovLum
                    : new Float64Array(sampleCount);
                  prevGovLum.set(curGovLum);
                  prevGovRed = prevGovRed
                    ? prevGovRed
                    : new Float64Array(sampleCount);
                  prevGovRed.set(curGovRed);
                }
                prevLum = prevLum ? prevLum : new Float64Array(sampleCount);
                prevLum.set(curLum);
                prevRed = prevRed ? prevRed : new Float64Array(sampleCount);
                prevRed.set(curRed);
                prevRedSat = prevRedSat
                  ? prevRedSat
                  : new Uint8Array(sampleCount);
                prevRedSat.set(curRedSat);
              }

              return {
                rising,
                falling,
                risingSwing,
                fallingSwing,
                redRising,
                redFalling,
                govRising,
                govFalling,
                govRedRising,
                govRedFalling,
                governorRawPeak,
                govScales,
                tilePixels,
                frameMeanLuminance,
                frameMeanDelta,
              };
            },
            {
              frames: args.captureFrames,
              deltaMs: args.deltaMs,
              warmup: args.warmupFrames,
              cols: TILE_COLS,
              rows: TILE_ROWS,
              beatPulse: args.beatPulse,
              SAMPLE_STRIDE: args.stride,
              minCanvasWidth: Math.floor(args.viewport.width * 0.4),
              useGovernor: args.governor,
              governorGrid: 16,
            },
          );

          if ('error' in captured && captured.error) {
            console.log(`${label} — SKIP (${captured.error})`);
            reports.push({
              presetId: preset.id,
              title: preset.title ?? preset.id,
              author: preset.author ?? '',
              error: captured.error,
              peakFlashesPerSecond: 0,
              totalFlashes: 0,
              exceedsThreshold: false,
              peakRedFlashesPerSecond: 0,
              totalRedFlashes: 0,
              exceedsRedThreshold: false,
              motionEnergy: 0,
              luminanceVolatility: 0,
              maxFlashLuminanceDelta: 0,
              meanLuminance: 0,
              frameCount: 0,
            });
            continue;
          }

          const cap = captured as CapturedFrames & {
            rising: number[][];
            falling: number[][];
            risingSwing: number[];
            fallingSwing: number[];
            redRising: number[][];
            redFalling: number[][];
            govRising: number[][];
            govFalling: number[][];
            govRedRising: number[][];
            govRedFalling: number[][];
            governorRawPeak: number;
            govScales: number[];
            tilePixels: number;
            frameMeanLuminance: number[];
            frameMeanDelta: number[];
          };
          const analysisOnce = analyzeFlashEvents({
            rising: cap.rising,
            falling: cap.falling,
            risingSwing: cap.risingSwing,
            fallingSwing: cap.fallingSwing,
            redRising: cap.redRising,
            redFalling: cap.redFalling,
            tilePixels: cap.tilePixels,
            // Grid shape drives WCAG's "25% of any 10 degree visual field"
            // window; without it the area test degrades to whole-screen and
            // silently misses flashes confined to one region.
            cols: TILE_COLS,
            rows: TILE_ROWS,
            deltaMs: args.deltaMs,
            frameMeanLuminance: cap.frameMeanLuminance,
            frameMeanDelta: cap.frameMeanDelta,
          });
          attempts.push({ cap, analysis: analysisOnce });
        }

        if (attempts.length === 0) continue;
        // Identical captures of the same preset do NOT always agree — see the
        // module docblock. Reporting one number would hide that, so with
        // --repeat the MEDIAN run is reported, per channel, and the spread
        // travels with it.
        const { run: chosen, analysis } = medianRun(attempts);
        const cap = chosen.cap;
        const repeatPeaks = attempts.map(
          (a) => a.analysis.peakFlashesPerSecond,
        );
        const repeatRedPeaks = attempts.map(
          (a) => a.analysis.peakRedFlashesPerSecond,
        );
        // Same render pass, scored again as the governor would have shown
        // it, on both channels: the governor counts red flashes too, and its
        // brightness scale is what brings either kind under the limit.
        const governed =
          args.governor && cap.govRising.length > 0
            ? analyzeFlashEvents({
                rising: cap.govRising,
                falling: cap.govFalling,
                redRising: cap.govRedRising,
                redFalling: cap.govRedFalling,
                tilePixels: cap.tilePixels,
                cols: TILE_COLS,
                rows: TILE_ROWS,
                deltaMs: args.deltaMs,
                frameMeanLuminance: cap.frameMeanLuminance,
                frameMeanDelta: cap.frameMeanDelta,
              })
            : null;

        reports.push({
          presetId: preset.id,
          title: preset.title ?? preset.id,
          author: preset.author ?? '',
          ...analysis,
          ...(args.repeat > 1 ? { repeatPeaks, repeatRedPeaks } : {}),
          ...(governed
            ? {
                governedPeakFlashesPerSecond: governed.peakFlashesPerSecond,
                governedExceedsThreshold: governed.exceedsThreshold,
                governedPeakRedFlashesPerSecond:
                  governed.peakRedFlashesPerSecond,
                governedExceedsRedThreshold: governed.exceedsRedThreshold,
                governorRawPeakFlashesPerSecond: cap.governorRawPeak,
                governedMeanScale: mean(cap.govScales),
                governedMinScale: Math.min(...cap.govScales),
              }
            : {}),
        });
        flush();
        console.log(
          `${label} — peak=${analysis.peakFlashesPerSecond}/s ` +
            (args.repeat > 1
              ? `(runs ${repeatPeaks.join('/')}, red ${repeatRedPeaks.join('/')}) `
              : '') +
            (governed
              ? `governor counts ${cap.governorRawPeak}/s, ` +
                `governed=${governed.peakFlashesPerSecond}/s ` +
                `(red ${governed.peakRedFlashesPerSecond}/s) ` +
                `at brightness mean ${mean(cap.govScales).toFixed(3)} ` +
                `min ${Math.min(...cap.govScales).toFixed(3)} `
              : '') +
            `red=${analysis.peakRedFlashesPerSecond}/s ` +
            `motion=${analysis.motionEnergy.toFixed(4)} ` +
            `vol=${analysis.luminanceVolatility.toFixed(4)} ` +
            `swing=${analysis.maxFlashLuminanceDelta.toFixed(3)}` +
            (analysis.exceedsThreshold || analysis.exceedsRedThreshold
              ? '  ** OVER THRESHOLD **'
              : ''),
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.log(`${label} — FAIL (${reason.slice(0, 80)})`);
        // A killed page would otherwise fail every remaining preset in
        // the run; bring a fresh one up before continuing.
        if (page.isClosed() || /closed|crash/i.test(reason)) {
          await recyclePage(preset.id).catch(() => {});
        }
        reports.push({
          presetId: preset.id,
          title: preset.title ?? preset.id,
          author: preset.author ?? '',
          error: reason.slice(0, 200),
          peakFlashesPerSecond: 0,
          totalFlashes: 0,
          exceedsThreshold: false,
          peakRedFlashesPerSecond: 0,
          totalRedFlashes: 0,
          exceedsRedThreshold: false,
          motionEnergy: 0,
          luminanceVolatility: 0,
          maxFlashLuminanceDelta: 0,
          meanLuminance: 0,
          frameCount: 0,
        });
      }
    }
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
    devServer.close();
  }

  const ok = reports.filter((r) => !r.error);
  const over = ok.filter((r) => r.exceedsThreshold || r.exceedsRedThreshold);
  const overRed = ok.filter((r) => r.exceedsRedThreshold);
  const peaks = ok.map((r) => r.peakFlashesPerSecond).sort((a, b) => a - b);
  const pct = (p: number) => peaks[Math.floor((peaks.length - 1) * p)] ?? 0;

  const summary = {
    generatedFrom: `${ok.length} analysed / ${reports.length} attempted`,
    beatPulse: args.beatPulse,
    framesPerPreset: args.captureFrames,
    overThresholdCount: over.length,
    overThresholdShare: ok.length ? over.length / ok.length : 0,
    overRedThresholdCount: overRed.length,
    peakFlashesPerSecond: {
      median: pct(0.5),
      p90: pct(0.9),
      p99: pct(0.99),
      max: peaks[peaks.length - 1] ?? 0,
    },
  };

  writeFileSync(
    args.out,
    `${JSON.stringify({ generatedAt, fps: args.fps, browser: browserInfo, summary, reports }, null, 2)}\n`,
  );

  console.log('\n─── summary ───');
  console.log(JSON.stringify(summary, null, 2));
  console.log(
    `\nOver threshold (${over.length}):\n` +
      (over
        .sort((a, b) => b.peakFlashesPerSecond - a.peakFlashesPerSecond)
        .map((r) => `  ${r.peakFlashesPerSecond}/s  ${r.presetId}`)
        .join('\n') || '  (none)'),
  );
  console.log(`\nWrote ${args.out}`);
}

// Import-safe: the tests exercise the helpers above directly.
if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
