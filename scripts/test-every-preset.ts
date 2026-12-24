/**
 * Tests presets one by one: does it draw a picture, and does the picture change with the music? Renders each with a song and again in silence, in a real browser.
 *
 *   bun run lab:preset-test -- --ids=a,b,c
 *   bun run lab:preset-test -- --all --out=results.jsonl
 *   bun run lab:preset-test -- --all --shard=1/3      # one of 3 processes
 *   bun run lab:preset-test -- --ids=a --warmup=15    # slow starters
 *
 * Both passes start from the same reset clock, random seed and feedback
 * buffers and step the same simulated time per frame, so they are identical
 * but for the sound: whatever differs between them, the sound caused. The
 * song is synthesized (preset-test-song.ts) and goes through the live audio
 * analyser. The rules are in preset-test-metrics.ts.
 *
 * Every result is appended to --out as one JSON line when it is known, and a
 * run skips the presets already there, so it can stop and start again. With
 * --sheets=dir it also saves a picture per preset: three moments with music
 * on the top row, the same three in silence below.
 *
 * What it can't see: WebGL only, so a fault that is WebGPU's alone passes;
 * and one synthesized song, so a preset that waits for something else in the
 * music reads as not reacting. It shows that the music changes the picture,
 * not that the picture keeps the beat. By default it renders small, at the
 * player's reduced quality, from 1.5 s to 4.5 s after the start, which is
 * enough for a pass. Test what fails again with
 * --quality-step=0 --warmup=6 before believing it.
 *
 * Needs a Chromium: Playwright's, or `bun run lab:cloud-browser` on a cloud
 * machine (scripts/lab-browser.ts).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import sharp from 'sharp';
import { UI_PREFS_KEY } from '../src/js/milkdrop/runtime/persistence.ts';
import { ensureDevServer } from './dev-server.ts';
import { launchLabChromium, READ_WEBGL_RENDERER } from './lab-browser.ts';
import {
  GRID_COLS,
  GRID_ROWS,
  type GridFrame,
  judgePreset,
} from './preset-test-metrics.ts';
import { songFrames } from './preset-test-song.ts';

const DEFAULT_PORT = 5199;
const FPS = 30;
const DEFAULT_WARMUP_SECONDS = 1.5;
const DEFAULT_SECONDS = 3;
const DEFAULT_WIDTH = 480;
/** The player's own reduced setting for slow devices; 0 is full quality. */
const DEFAULT_QUALITY_STEP = 3;
/** Every second frame is read: the motion judged here is slower than that. */
const READ_EVERY = 2;
const BOOT_TIMEOUT_MS = 60_000;
const SWAP_TIMEOUT_MS = 60_000;
/** Real time between loading a preset and measuring it. */
const SETTLE_MS = 800;
/** Compiled shaders and feedback targets pile up in a page. */
const PAGE_RECYCLE_EVERY = 40;
const SHEET_TILE = { width: 320, height: 180 };

export function parseArgs(argv: string[]) {
  const get = (flag: string) =>
    argv
      .find((a) => a.startsWith(`--${flag}=`))
      ?.split('=')
      .slice(1)
      .join('=');
  const [shard = 1, shards = 1] = (get('shard') ?? '1/1')
    .split('/')
    .map(Number);
  if (!(shard >= 1 && shards >= shard)) {
    throw new Error('--shard expects k/n with 1 <= k <= n');
  }
  const warmupSeconds = Number(get('warmup') ?? DEFAULT_WARMUP_SECONDS);
  if (!(warmupSeconds >= 0)) {
    throw new Error('--warmup expects seconds, 0 or more');
  }
  const seconds = Number(get('seconds') ?? DEFAULT_SECONDS);
  if (!(seconds >= 1)) throw new Error('--seconds expects 1 or more');
  const width = Number(get('width') ?? DEFAULT_WIDTH);
  if (!(width >= 320)) throw new Error('--width expects 320 or more');
  const ids = get('ids-file')
    ? readFileSync(get('ids-file') as string, 'utf8').split('\n')
    : get('ids')?.split(',');
  if (!ids && !argv.includes('--all')) {
    throw new Error('Name presets with --ids or --ids-file, or pass --all.');
  }
  return {
    ids: ids?.map((id) => id.trim()).filter(Boolean) ?? null,
    shard,
    shards,
    warmupSeconds,
    seconds,
    width,
    qualityStep: Number(get('quality-step') ?? DEFAULT_QUALITY_STEP),
    port: Number(get('port') ?? DEFAULT_PORT),
    out: get('out') ?? 'preset-test.jsonl',
    sheets: get('sheets') ?? null,
  };
}

interface PassFrames {
  /** Reduced frames, base64 of GRID_COLS x GRID_ROWS RGB. */
  grids: string[];
  /** JPEG data URLs of a few moments. */
  stills: string[];
  /** Frames after which something other than the screen was bound. */
  offscreen: number;
}

async function renderPass(
  page: Page,
  options: { warmup: number; frames: number; silent: boolean; stills: number },
): Promise<PassFrames> {
  const result = await page.evaluate(
    ({ warmup, frames, silent, stills, readEvery, fps, cols, rows, tile }) => {
      const step = window.__STIMS_AGENT_RENDER_FRAMES__;
      const song = (
        window as unknown as {
          __presetTestSong: Array<{
            frequencyData: Uint8Array;
            waveformData: Uint8Array;
          }>;
        }
      ).__presetTestSong;
      const canvas = [...document.querySelectorAll('canvas')].sort(
        (a, b) => b.width * b.height - a.width * a.height,
      )[0];
      const gl = canvas?.getContext('webgl2') as WebGL2RenderingContext | null;
      if (!step || !canvas || !gl) return { error: 'no stage to render on' };
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      const grids: string[] = [];
      const pictures: string[] = [];
      let offscreen = 0;
      const small = document.createElement('canvas');
      small.width = tile.width;
      small.height = tile.height;
      const stillAt = new Set(
        Array.from({ length: stills }, (_, i) =>
          Math.floor(((i + 1) * (frames / readEvery)) / (stills + 1)),
        ),
      );
      for (let f = 0; f < warmup + frames; f += 1) {
        step({
          frames: 1,
          deltaMs: 1000 / fps,
          ...(f === 0 ? { startTime: 0 } : {}),
          ...(silent
            ? { referenceAudio: 'silence' as const }
            : { audioData: song[f] }),
        });
        if (f < warmup || (f - warmup) % readEvery !== 0) continue;
        // readPixels reads whatever buffer is bound. Frames end on the screen
        // since #1935, but a feedback buffer left bound would read as a blank
        // or wrong picture here, so ask for the screen, then put the binding
        // back, which the renderer still counts on.
        const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        if (bound) offscreen += 1;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
        // Read before the still: drawing the canvas elsewhere may clear it.
        if (stillAt.has(grids.length)) {
          small
            .getContext('2d')
            ?.drawImage(canvas, 0, 0, tile.width, tile.height);
          pictures.push(small.toDataURL('image/jpeg', 0.8));
        }
        let text = '';
        for (let gy = 0; gy < rows; gy += 1) {
          // readPixels gives the bottom row first.
          const y0 = h - Math.floor(((gy + 1) * h) / rows);
          const y1 = h - Math.floor((gy * h) / rows);
          for (let gx = 0; gx < cols; gx += 1) {
            const x0 = Math.floor((gx * w) / cols);
            const x1 = Math.floor(((gx + 1) * w) / cols);
            let r = 0;
            let g = 0;
            let b = 0;
            for (let y = y0; y < y1; y += 1) {
              for (let p = (y * w + x0) * 4; p < (y * w + x1) * 4; p += 4) {
                r += px[p] as number;
                g += px[p + 1] as number;
                b += px[p + 2] as number;
              }
            }
            const n = Math.max(1, (y1 - y0) * (x1 - x0));
            text += String.fromCharCode(r / n, g / n, b / n);
          }
        }
        grids.push(btoa(text));
      }
      return { grids, stills: pictures, offscreen };
    },
    {
      ...options,
      readEvery: READ_EVERY,
      fps: FPS,
      cols: GRID_COLS,
      rows: GRID_ROWS,
      tile: SHEET_TILE,
    },
  );
  if ('error' in result) throw new Error(result.error);
  return result;
}

const decode = (pass: PassFrames): GridFrame[] =>
  pass.grids.map((b64) => new Uint8Array(Buffer.from(b64, 'base64')));

async function writeSheet(path: string, passes: PassFrames[]) {
  const tiles = passes.flatMap((pass, row) =>
    pass.stills.map((url, col) => ({
      input: Buffer.from(url.split(',')[1] as string, 'base64'),
      left: col * SHEET_TILE.width,
      top: row * SHEET_TILE.height,
    })),
  );
  await sharp({
    create: {
      width: SHEET_TILE.width * (passes[0]?.stills.length ?? 1),
      height: SHEET_TILE.height * passes.length,
      channels: 3,
      background: '#000',
    },
  })
    .composite(tiles)
    .jpeg({ quality: 75 })
    .toFile(path);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const catalog = JSON.parse(
    readFileSync(
      join(import.meta.dir, '../public/milkdrop-presets/catalog.json'),
      'utf8',
    ),
  ) as { presets: Array<{ id: string }> };
  const known = catalog.presets.map((p) => p.id);
  const unknown = args.ids?.filter((id) => !known.includes(id)) ?? [];
  if (unknown.length > 0) {
    throw new Error(`Not in the catalog: ${unknown.join(', ')}`);
  }
  const done = new Set(
    existsSync(args.out)
      ? readFileSync(args.out, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line).id as string)
      : [],
  );
  const targets = (args.ids ?? known)
    .filter((_, i) => i % args.shards === args.shard - 1)
    .filter((id) => !done.has(id));
  if (args.sheets) mkdirSync(args.sheets, { recursive: true });

  const warmup = Math.round(args.warmupSeconds * FPS);
  const frames = Math.round(args.seconds * FPS);
  const song = await songFrames(warmup + frames, FPS);

  const devServer = await ensureDevServer(args.port);
  // The software GPU runs inside the browser, so a crash there takes the whole
  // browser with it: launch another rather than fail every preset after it.
  const launch = async () => {
    const { browser } = await launchLabChromium({ headless: true });
    const context = await browser.newContext({
      viewport: {
        width: args.width,
        height: Math.round((args.width * 9) / 16),
      },
    });
    // Cut between presets. A blend keeps the last one in the first seconds of
    // the music pass and not of the silent one, which reads as a reaction.
    await context.addInitScript((key) => {
      localStorage.setItem(key, JSON.stringify({ transitionMode: 'cut' }));
    }, UI_PREFS_KEY);
    return { browser, context };
  };
  let lab = await launch();
  let page: Page | null = null;
  const problems: string[] = [];
  const retried = new Set<string>();

  const openPage = async (avoidId: string) => {
    await page?.close().catch(() => {});
    if (!lab.browser.isConnected()) lab = await launch();
    page = await lab.context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(error.message));
    const bootId = known.find((id) => id !== avoidId);
    await page.goto(
      `http://127.0.0.1:${args.port}/?preset=${bootId}&agent=true&renderer=webgl&lockQualityStep=${args.qualityStep}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () => typeof window.__STIMS_AGENT_RENDER_FRAMES__ === 'function',
      undefined,
      { timeout: BOOT_TIMEOUT_MS },
    );
    await page.evaluate(
      (packed) => {
        const bytes = (b64: string) =>
          Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        (window as unknown as Record<string, unknown>).__presetTestSong =
          packed.map(([f, wave]) => ({
            frequencyData: bytes(f as string),
            waveformData: bytes(wave as string),
          }));
      },
      song.map((f) => [
        Buffer.from(f.frequencyData).toString('base64'),
        Buffer.from(f.waveformData).toString('base64'),
      ]),
    );
    return page;
  };

  try {
    console.log(
      `Testing ${targets.length} preset(s), ${done.size} already done`,
    );
    for (const [index, id] of targets.entries()) {
      const started = performance.now();
      const label = `[${index + 1}/${targets.length}] ${id}`;
      let row: Record<string, unknown> = { id };
      try {
        const stage: Page =
          index % PAGE_RECYCLE_EVERY === 0 || !page ? await openPage(id) : page;
        if (index === 0) {
          console.log(`WebGL: ${await stage.evaluate(READ_WEBGL_RENDERER)}`);
        }
        problems.length = 0;
        await stage.evaluate((presetId) => {
          window.postMessage({ type: 'toil:load_preset', presetId }, '*');
        }, id);
        await stage.waitForFunction(
          (presetId) =>
            document
              .querySelector('#stims-main')
              ?.getAttribute('data-active-preset-id') === presetId,
          id,
          { timeout: SWAP_TIMEOUT_MS },
        );
        // Shaders and textures finish loading between frames, never during a
        // pass, so draw a few and let them land before anything is measured.
        await stage.evaluate(async (settleMs) => {
          for (let i = 0; i < 4; i += 1) {
            window.__STIMS_AGENT_RENDER_FRAMES__?.({
              frames: 1,
              referenceAudio: 'silence',
            });
            await new Promise((resolve) => setTimeout(resolve, settleMs / 4));
          }
        }, SETTLE_MS);
        const pass = (silent: boolean) =>
          renderPass(stage, { warmup, frames, silent, stills: 3 });
        const music = await pass(false);
        const silence = await pass(true);
        row = {
          ...row,
          width: args.width,
          qualityStep: args.qualityStep,
          warmupSeconds: args.warmupSeconds,
          seconds: args.seconds,
          screenBound: music.offscreen === 0 && silence.offscreen === 0,
          ...judgePreset({
            music: decode(music),
            silence: decode(silence),
          }),
        };
        if (args.sheets) {
          await writeSheet(join(args.sheets, `${id}.jpg`), [music, silence]);
        }
      } catch (error) {
        await lab.browser.close().catch(() => {});
        page = null;
        if (!retried.has(id)) {
          retried.add(id);
          targets.push(id);
          console.log(
            `${label}: ${(error as Error).message.split('\n')[0]}; will try again`,
          );
          continue;
        }
        row.error = (error as Error).message.split('\n')[0]?.slice(0, 200);
      }
      if (problems.length > 0) {
        row.problems = [...new Set(problems)]
          .slice(0, 3)
          .map((p) => p.slice(0, 300));
      }
      row.ms = Math.round(performance.now() - started);
      appendFileSync(
        args.out,
        `${JSON.stringify(row, (_, v) => (typeof v === 'number' ? Number(v.toFixed(4)) : v))}\n`,
      );
      console.log(
        `${label}: ${row.error ?? `draws=${row.draws} music=${row.music} area=${Number(row.soundArea).toFixed(3)}`} ${row.ms}ms`,
      );
    }
  } finally {
    await lab.browser.close().catch(() => {});
    await devServer.close();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
