/**
 * Perceptual capture: renders scenes in Chromium and measures them into
 * perceptual-lab evidence records (#1791).
 *
 * The lab's metrics (src/js/core/perceptual-metrics.ts) take RGBA frames.
 * This command produces those frames from the real renderer, on the same
 * deterministic timeline as the flash audit (scripts/analyze-preset-flash.ts):
 * the agent render hook steps the engine a fixed time per frame, starting
 * from a reset clock and reset feedback buffers, so the same scene captures
 * the same way every run.
 *
 * Each scene is captured twice, at the same seed and duration: once driven by
 * the engine's synthetic preview signal (with `--beat-pulse`, a 2 Hz beat
 * over it) and once in digital silence. The pair gives the record its audio
 * dependence. Each frame is read back from WebGL and reduced in the page
 * (src/js/core/perceptual-capture.ts) before it leaves, because full-size
 * frames are too large to carry out at this rate; the record says so.
 *
 *   bun run lab:perceptual-capture
 *   bun run lab:perceptual-capture -- --ids=stims-liquid-light --out=lab.json
 *   bun run lab:perceptual-capture -- --fps=30 --seconds=10 --beat-pulse
 *
 * Defaults: the three reference scenes, 60 fps, 5 s after 1.5 s of warm-up,
 * a 960x540 viewport reduced 4x to 240x135. Writes JSON with one record per
 * scene, after every scene, so an interrupted run keeps what it measured.
 * Exits 1 when any scene fails to capture.
 *
 * Needs Chromium for Playwright (`bunx playwright install chromium`).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import {
  type CharacterizeOptions,
  characterizeCapture,
  type PerceptualEvidenceRecord,
  parsePerceptualEvidence,
} from '../src/js/core/perceptual-evidence.ts';
import type { PerceptualCapture } from '../src/js/core/perceptual-metrics.ts';
import { sourceRevisionOf } from '../src/js/milkdrop/experience-manifest.ts';
import { REFERENCE_EXPERIENCES } from '../src/js/milkdrop/reference-experiences.ts';
import { ensureDevServer } from './dev-server.ts';

const DEFAULT_PORT = 5199;
const DEFAULT_OUT = 'perceptual-capture.json';
const DEFAULT_FPS = 60;
const DEFAULT_SECONDS = 5;
const DEFAULT_WARMUP_SECONDS = 1.5;
const DEFAULT_SCALE = 4;
const VIEWPORT = { width: 960, height: 540 };
const BOOT_TIMEOUT_MS = 45000;
const SWAP_TIMEOUT_MS = 90000;

export interface CaptureArgs {
  ids: string[];
  fps: number;
  deltaMs: number;
  seconds: number;
  warmupSeconds: number;
  captureFrames: number;
  warmupFrames: number;
  /** Each kept pixel averages a scale x scale block of the rendered frame. */
  scale: number;
  beatPulse: boolean;
  port: number;
  out: string;
  headless: boolean;
}

export function parseArgs(argv: string[]): CaptureArgs {
  const get = (flag: string) =>
    argv
      .find((a) => a.startsWith(`--${flag}=`))
      ?.split('=')
      .slice(1)
      .join('=');
  const number = (flag: string, fallback: number) => {
    const raw = get(flag);
    return raw === undefined ? fallback : Number(raw);
  };

  const fps = number('fps', DEFAULT_FPS);
  if (!(fps > 0)) throw new Error('--fps expects a positive rate');
  const seconds = number('seconds', DEFAULT_SECONDS);
  if (!(seconds > 0)) throw new Error('--seconds expects a positive duration');
  const warmupSeconds = number('warmup', DEFAULT_WARMUP_SECONDS);
  if (!(warmupSeconds >= 0)) {
    throw new Error('--warmup expects seconds, 0 or more');
  }
  const scale = number('scale', DEFAULT_SCALE);
  if (!Number.isInteger(scale) || scale < 1) {
    throw new Error('--scale expects a whole number, 1 or more');
  }
  const captureFrames = Math.round(seconds * fps);
  // Split-half uncertainty needs at least two frames in each half.
  if (captureFrames < 4) {
    throw new Error('--seconds and --fps give fewer than 4 frames');
  }
  const ids =
    get('ids')
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? REFERENCE_EXPERIENCES.map((e) => e.id);
  if (ids.length === 0) throw new Error('--ids names no scene');

  return {
    ids,
    fps,
    deltaMs: 1000 / fps,
    seconds,
    warmupSeconds,
    captureFrames,
    warmupFrames: Math.round(warmupSeconds * fps),
    scale,
    beatPulse: argv.includes('--beat-pulse'),
    port: number('port', DEFAULT_PORT),
    out: get('out') ?? DEFAULT_OUT,
    headless: !argv.includes('--no-headless'),
  };
}

/** What `characterizeCapture` needs for one scene's pair of captures. */
export function toCharacterizeOptions(input: {
  presetId: string;
  /** The scene's bundled .milk text. */
  source: string;
  capture: PerceptualCapture;
  silentCapture: PerceptualCapture;
  args: CaptureArgs;
  measuredAt: string;
}): CharacterizeOptions {
  const { args, capture } = input;
  const limitations: string[] = [];
  if (args.scale > 1) {
    limitations.push(
      `Rendered at ${VIEWPORT.width}x${VIEWPORT.height} and reduced ${args.scale}x in linear light to ${capture.width}x${capture.height} before measuring. The flash result is a screening at that size; lab:flash-audit, which reads full-size frames, is the flash authority.`,
    );
  }
  return {
    capture,
    silentCapture: input.silentCapture,
    subject: {
      presetId: input.presetId,
      sourceRevision: sourceRevisionOf(input.source),
    },
    scenario: {
      driver: 'audio',
      seed: 0,
      audio: args.beatPulse ? 'synthetic-beats' : 'synthetic',
    },
    renderer: 'webgl',
    warmupSeconds: args.warmupSeconds,
    governor: 'off',
    measuredAt: input.measuredAt,
    limitations,
  };
}

interface CatalogEntry {
  id: string;
  file?: string;
}

type PassResult =
  | { width: number; height: number; frames: string[] }
  | { error: string };

function decodeCapture(
  pass: { width: number; height: number; frames: string[] },
  deltaMs: number,
): PerceptualCapture {
  return {
    width: pass.width,
    height: pass.height,
    deltaMs,
    frames: pass.frames.map(
      (b64) => new Uint8ClampedArray(Buffer.from(b64, 'base64')),
    ),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = join(import.meta.dir, '..');
  const catalogRaw = JSON.parse(
    readFileSync(
      join(repoRoot, 'public/milkdrop-presets/catalog.json'),
      'utf8',
    ),
  ) as { presets?: CatalogEntry[] } | CatalogEntry[];
  const catalog = Array.isArray(catalogRaw)
    ? catalogRaw
    : (catalogRaw.presets ?? []);

  console.log(
    `Capturing ${args.ids.length} scene(s): ${args.captureFrames} frames @ ` +
      `${args.deltaMs.toFixed(2)}ms after ${args.warmupFrames} warm-up, ` +
      `reduced ${args.scale}x, audio ${args.beatPulse ? 'synthetic-beats' : 'synthetic'} + silent`,
  );

  const generatedAt = new Date().toISOString();
  const records: PerceptualEvidenceRecord[] = [];
  const failures: Array<{ presetId: string; error: string }> = [];
  const flush = () => {
    writeFileSync(
      args.out,
      `${JSON.stringify({ generatedAt, records, failures }, null, 2)}\n`,
    );
  };

  const devServer = await ensureDevServer(args.port);
  const browser = await chromium.launch({ headless: args.headless });
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  const page = await ctx.newPage();

  try {
    const bootId = args.ids[0];
    await page.goto(
      `http://127.0.0.1:${args.port}/?preset=${bootId}&agent=true&renderer=webgl&lockQualityStep=0`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () => typeof window.__STIMS_AGENT_RENDER_FRAMES__ === 'function',
      undefined,
      { timeout: BOOT_TIMEOUT_MS },
    );

    for (const [index, presetId] of args.ids.entries()) {
      const label = `[${index + 1}/${args.ids.length}] ${presetId}`;
      try {
        const entry = catalog.find((p) => p.id === presetId);
        if (!entry?.file) throw new Error('not in the bundled catalog');
        const source = readFileSync(
          join(repoRoot, 'public', entry.file),
          'utf8',
        );

        await page.evaluate((id) => {
          window.postMessage({ type: 'toil:load_preset', presetId: id }, '*');
        }, presetId);
        await page.waitForFunction(
          ({ id, minCanvasWidth }) => {
            const main = document.querySelector('#stims-main');
            if (main?.getAttribute('data-active-preset-id') !== id) {
              return false;
            }
            return [...document.querySelectorAll('canvas')].some(
              (c) => c.width >= minCanvasWidth,
            );
          },
          { id: presetId, minCanvasWidth: Math.floor(VIEWPORT.width * 0.4) },
          { timeout: SWAP_TIMEOUT_MS },
        );

        const runPass = (silent: boolean) =>
          page.evaluate(
            async ({
              frames,
              warmup,
              deltaMs,
              beatPulse,
              silent,
              factor,
              minCanvasWidth,
            }): Promise<PassResult> => {
              const step = window.__STIMS_AGENT_RENDER_FRAMES__;
              if (typeof step !== 'function') {
                return { error: 'render hook missing' };
              }
              const canvas = [...document.querySelectorAll('canvas')].sort(
                (a, b) => b.width * b.height - a.width * a.height,
              )[0] as HTMLCanvasElement | undefined;
              if (!canvas || canvas.width < minCanvasWidth) {
                return { error: 'stage canvas not available' };
              }
              const gl =
                (canvas.getContext(
                  'webgl2',
                ) as WebGL2RenderingContext | null) ??
                (canvas.getContext('webgl') as WebGLRenderingContext | null);
              if (!gl) return { error: 'no WebGL context' };

              // Served by the dev server; through a variable so tsc leaves
              // the URL alone.
              const captureModule = '/src/js/core/perceptual-capture.ts';
              const { reduceFrame } = (await import(
                /* @vite-ignore */ captureModule
              )) as typeof import('../src/js/core/perceptual-capture.ts');

              // Silence must be asked for on every call: a call without it
              // refills the synthetic signal.
              const audio = silent
                ? { referenceAudio: 'silence' as const }
                : { beatPulse };
              // startTime resets the clock, the VM and the feedback buffers,
              // so both passes start from the same state.
              step({ frames: warmup, deltaMs, startTime: 0, ...audio });

              const w = gl.drawingBufferWidth;
              const h = gl.drawingBufferHeight;
              const px = new Uint8Array(w * h * 4);
              const out: string[] = [];
              let width = 0;
              let height = 0;
              for (let f = 0; f < frames; f += 1) {
                step({ frames: 1, deltaMs, ...audio });
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
                const reduced = reduceFrame(px, w, h, {
                  factor,
                  bottomUp: true,
                });
                width = reduced.width;
                height = reduced.height;
                let binary = '';
                for (let i = 0; i < reduced.rgba.length; i += 0x8000) {
                  binary += String.fromCharCode.apply(
                    null,
                    Array.from(reduced.rgba.subarray(i, i + 0x8000)),
                  );
                }
                out.push(btoa(binary));
              }
              return { width, height, frames: out };
            },
            {
              frames: args.captureFrames,
              warmup: args.warmupFrames,
              deltaMs: args.deltaMs,
              beatPulse: args.beatPulse,
              silent,
              factor: args.scale,
              minCanvasWidth: Math.floor(VIEWPORT.width * 0.4),
            },
          );

        const audioPass = await runPass(false);
        if ('error' in audioPass) throw new Error(audioPass.error);
        const silentPass = await runPass(true);
        if ('error' in silentPass) throw new Error(silentPass.error);

        const record = characterizeCapture(
          toCharacterizeOptions({
            presetId,
            source,
            capture: decodeCapture(audioPass, args.deltaMs),
            silentCapture: decodeCapture(silentPass, args.deltaMs),
            args,
            measuredAt: new Date().toISOString(),
          }),
        );
        // The same check a stimulus record applies when it carries this.
        const parsed = parsePerceptualEvidence(
          JSON.parse(JSON.stringify(record)),
        );
        if (!parsed.ok) {
          throw new Error(`record failed its own check: ${parsed.errors[0]}`);
        }
        records.push(parsed.record);
        console.log(
          `${label}: flash ${record.flash.riskLevel}, ` +
            `${record.capture.frameCount} frames at ` +
            `${record.capture.viewport.width}x${record.capture.viewport.height}`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push({ presetId, error: message });
        console.error(`${label}: ${message}`);
      }
      flush();
    }
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
    devServer.close();
  }

  flush();
  console.log(
    `Wrote ${records.length} record(s) to ${args.out}` +
      (failures.length > 0 ? `; ${failures.length} failed` : ''),
  );
  if (failures.length > 0) process.exitCode = 1;
}

// Import-safe: the tests exercise the helpers above directly.
if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
