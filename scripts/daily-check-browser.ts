/**
 * The browser side of the daily Mac check: opens the built site in a hidden
 * Chrome of its own, tests presets on WebGPU for a picture and for flashing,
 * and times drawing and preset switches the way a visitor gets them.
 *
 * Presets are tested on a simulated clock (the agent frame pump), so the
 * result does not depend on how busy the Mac is. The canvas is swapped for a
 * texture of our own, because a WebGPU canvas can only be read in the task
 * that drew it. Timing uses the untouched page without agent mode, which
 * turns off the shader warm-up that visitors get before a switch.
 *
 * Nothing leaves the machine: pages load from a server on 127.0.0.1 that
 * serves dist/, and every other request is refused.
 */
import { join } from 'node:path';
import { classifyFlashRisk } from 'flash-guard';
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
} from 'playwright';
import { UI_PREFS_KEY } from '../src/js/milkdrop/runtime/persistence.ts';
import { isSoftwareRenderer } from './browser-launch.ts';
import {
  median,
  type PresetResult,
  type SmoothnessRow,
} from './daily-check-state.ts';
import { badFrameReason } from './frame-stats.ts';
import { launchLabChromium, READ_WEBGL_RENDERER } from './lab-browser.ts';

const ROOT = join(import.meta.dir, '..');

/**
 * For trying the check on a machine with no graphics card, where SwiftShader
 * draws WebGPU in software: fewer and smaller frames, and timings that mean
 * nothing. Never set on the Mac.
 */
export const SOFTWARE = process.env.STIMS_DAILY_SOFTWARE === '1';

/** Bright from its first frame: if this is blank on WebGPU, the machine is. */
export const CANARY = 'shifter-curlique';
/** Light, and what a test page opens on. */
const BOOT_PRESET = 'eos-glowsticks-v2-03-music';
/** Heavy script, heavy everything, and light, in this order every day. */
const SMOOTHNESS_PRESETS = [
  'shifter-glassworms-flare',
  'eos-apocalypse',
  BOOT_PRESET,
];

const FPS = 60;
interface Depth {
  /** Real time for shaders and textures to arrive, before the clock starts. */
  settleMs: number;
  warmupFrames: number;
  frames: number;
}
/** What every preset gets, and what a failure gets before it is believed. */
const QUICK: Depth = SOFTWARE
  ? { settleMs: 300, warmupFrames: 20, frames: 10 }
  : { settleMs: 300, warmupFrames: 90, frames: 180 };
const THOROUGH: Depth = SOFTWARE
  ? { settleMs: 1500, warmupFrames: 60, frames: 10 }
  : { settleMs: 1500, warmupFrames: 360, frames: 300 };
/** The flash audit's size: smaller ones lose thin bright shapes. */
const VIEWPORT = SOFTWARE
  ? { width: 320, height: 180 }
  : { width: 960, height: 540 };
const LOAD_TIMEOUT_MS = SOFTWARE ? 30_000 : 12_000;
const PUMP_TIMEOUT_MS = SOFTWARE ? 90_000 : 20_000;
/** Compiled shaders and feedback buffers pile up in a page. */
const PAGE_RECYCLE_EVERY = 20;
/** A picture is up when at least this share of the frames has one. */
const DRAWS_MIN_SHARE = 0.5;

const SOFTWARE_ARGS = [
  '--no-sandbox',
  '--use-webgpu-adapter=swiftshader',
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--use-gl=angle',
];
const ARGS = [
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  ...(SOFTWARE ? SOFTWARE_ARGS : []),
];

export interface CheckBrowser {
  browser: Browser;
  url: string;
  gpu: string;
  close: () => Promise<void>;
}

async function serveBuild() {
  const dist = join(ROOT, 'dist');
  if (!(await Bun.file(join(dist, 'index.html')).exists())) {
    throw new Error('No dist/ here. Build first: bun run build');
  }
  const bundle = await Bun.build({
    entrypoints: [join(ROOT, 'packages/flash-guard/src/frames.ts')],
    target: 'browser',
  });
  const flashModule = await (bundle.outputs[0] as Blob).text();
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === '/__daily/flash.js') {
        return new Response(flashModule, {
          headers: { 'Content-Type': 'text/javascript' },
        });
      }
      const path = join(
        dist,
        pathname === '/' ? 'index.html' : decodeURIComponent(pathname),
      );
      const file = Bun.file(path);
      if (!path.startsWith(dist) || !(await file.exists())) {
        return new Response('Not found', { status: 404 });
      }
      return new Response(file);
    },
  });
}

async function launch(): Promise<Browser> {
  const executablePath = process.env.STIMS_CHROMIUM_PATH?.trim();
  if (executablePath) {
    return chromium.launch({ headless: true, executablePath, args: ARGS });
  }
  if (SOFTWARE) {
    const lab = await launchLabChromium({ headless: true });
    await lab.browser.close();
    return chromium.launch({
      headless: true,
      executablePath: lab.executablePath,
      args: ARGS,
    });
  }
  // The Chrome that is already installed: what visitors use, and nothing to
  // download. Playwright gives it an empty profile of its own, and headless
  // means no window, no Dock icon and no change of focus.
  return chromium.launch({ headless: true, channel: 'chrome', args: ARGS });
}

/** The graphics card, or an error when there is no real one to test. */
async function readGpu(context: BrowserContext, url: string): Promise<string> {
  const page = await context.newPage();
  try {
    await page.goto(`${url}/robots.txt`);
    const webgl = await page.evaluate(READ_WEBGL_RENDERER);
    const adapter = await page.evaluate(async () => {
      const found = await (
        navigator as Navigator & {
          gpu?: {
            requestAdapter(options: object): Promise<{
              info?: { isFallbackAdapter?: boolean };
            } | null>;
          };
        }
      ).gpu?.requestAdapter({ powerPreference: 'high-performance' });
      return found
        ? { software: Boolean(found.info?.isFallbackAdapter) }
        : null;
    });
    if (!adapter) throw new Error('This Chrome offers no WebGPU.');
    if (!SOFTWARE && (adapter.software || isSoftwareRenderer(webgl))) {
      throw new Error(`Chrome is drawing in software here (${webgl}).`);
    }
    // "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max, Unspecified Version)"
    return webgl.match(/Renderer: ([^,]+)/)?.[1]?.trim() ?? webgl;
  } finally {
    await page.close();
  }
}

export async function openCheckBrowser(): Promise<CheckBrowser> {
  const server = await serveBuild();
  let browser: Browser | null = null;
  const close = async () => {
    await browser?.close().catch(() => {});
    await server.stop(true);
  };
  try {
    browser = await launch();
    const url = `http://127.0.0.1:${server.port}`;
    const context = await browser.newContext();
    const gpu = await readGpu(context, url);
    await context.close();
    return { browser, url, gpu, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function newContext(
  lab: CheckBrowser,
  viewport: { width: number; height: number },
): Promise<BrowserContext> {
  const context = await lab.browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  await context.route(
    (url) => url.origin !== lab.url && url.protocol.startsWith('http'),
    (route) => route.abort(),
  );
  return context;
}

type CanvasCapture = {
  device: GPUDevice;
  texture: GPUTexture;
  format: string;
};
type TestWindow = Window & {
  __dailyCanvas?: CanvasCapture;
  stims?: {
    agent?: {
      ready(): Promise<void>;
      selectPreset(id: string): Promise<{ applied: boolean }>;
      state(): { backend: string | null };
    };
  };
  __STIMS_AGENT_RENDER_FRAMES__?: (options: object) => unknown;
  __STIMS_AGENT_FREEZE_RENDERING__?: () => void;
};

/** Runs in the page before Stims: cuts and a fixed random seed. */
function preparePage({ prefsKey }: { prefsKey: string }) {
  // Cut between presets, so none starts out as a blend of the one before.
  localStorage.setItem(prefsKey, JSON.stringify({ transitionMode: 'cut' }));
  let seed = 1;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Runs in the page before Stims: draw to a texture this script can read. */
function swapCanvas() {
  const Context = (
    window as unknown as { GPUCanvasContext?: { prototype: object } }
  ).GPUCanvasContext;
  if (!Context) return;
  type Config = { device: GPUDevice; format: GPUTextureFormat };
  type Self = { canvas: HTMLCanvasElement };
  const configs = new WeakMap<object, Config>();
  const textures = new WeakMap<object, GPUTexture>();
  Object.assign(Context.prototype, {
    configure(this: Self, config: Config) {
      configs.set(this, config);
      textures.get(this)?.destroy();
      textures.delete(this);
    },
    unconfigure(this: Self) {
      configs.delete(this);
    },
    getConfiguration(this: Self) {
      return configs.get(this) ?? null;
    },
    getCurrentTexture(this: Self) {
      const config = configs.get(this);
      if (!config) throw new Error('canvas context is not configured');
      const { width, height } = this.canvas;
      let texture = textures.get(this);
      if (!texture || texture.width !== width || texture.height !== height) {
        texture?.destroy();
        texture = config.device.createTexture({
          size: [width, height],
          format: config.format,
          // COPY_SRC | TEXTURE_BINDING | RENDER_ATTACHMENT
          usage: 0x01 | 0x04 | 0x10,
        });
        textures.set(this, texture);
      }
      // The stage is the largest canvas; small ones draw previews.
      const stage = (window as TestWindow).__dailyCanvas?.texture;
      if (!stage || stage.width <= width) {
        (window as TestWindow).__dailyCanvas = {
          device: config.device,
          texture,
          format: config.format,
        };
      }
      return texture;
    },
  });
}

interface FrameReport {
  /** [mean, max, standard deviation] of brightness per frame, 0 to 255. */
  looks: Array<[number, number, number]>;
  peakFlashesPerSecond: number;
  peakRedFlashesPerSecond: number;
}

/** Pumps the active preset and reads every frame. Runs in the page. */
async function pumpAndRead({
  settleMs,
  warmupFrames,
  frames,
  fps,
}: Depth & { fps: number }): Promise<FrameReport> {
  const win = window as TestWindow;
  const step = win.__STIMS_AGENT_RENDER_FRAMES__;
  if (!step) throw new Error('no frame pump on this page');
  // A preset link starts the demo track, whose loop would draw in between.
  win.__STIMS_AGENT_FREEZE_RENDERING__?.();
  const timing = { deltaMs: 1000 / fps, beatPulse: true };
  for (let i = 0; i < 4; i += 1) {
    step({ frames: 1, ...timing });
    await new Promise((resolve) => setTimeout(resolve, settleMs / 4));
  }
  win.__STIMS_AGENT_FREEZE_RENDERING__?.();
  // Served by daily-check-browser.ts; a variable, so tsc leaves it be.
  const flashModule = '/__daily/flash.js';
  const { createFlashFrameCounter } = (await import(
    /* @vite-ignore */ flashModule
  )) as typeof import('../packages/flash-guard/src/frames.ts');

  const looks: FrameReport['looks'] = [];
  const COLS = 96;
  const ROWS = 54;
  let counter: ReturnType<typeof createFlashFrameCounter> | null = null;
  const take = (rgba: Uint8Array, width: number, height: number) => {
    counter ??= createFlashFrameCounter({ width, height, deltaMs: 1000 / fps });
    counter.push(rgba);
    let sum = 0;
    let sumSq = 0;
    let max = 0;
    // The size previews are judged at (frame-stats.ts), one average per cell.
    for (let row = 0; row < ROWS; row += 1) {
      const y0 = Math.floor((row * height) / ROWS);
      const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / ROWS));
      for (let col = 0; col < COLS; col += 1) {
        const x0 = Math.floor((col * width) / COLS);
        const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / COLS));
        let cell = 0;
        for (let y = y0; y < y1; y += 1) {
          for (let o = (y * width + x0) * 4; o < (y * width + x1) * 4; o += 4) {
            cell +=
              0.299 * (rgba[o] as number) +
              0.587 * (rgba[o + 1] as number) +
              0.114 * (rgba[o + 2] as number);
          }
        }
        const luma = cell / ((y1 - y0) * (x1 - x0));
        sum += luma;
        sumSq += luma * luma;
        if (luma > max) max = luma;
      }
    }
    const mean = sum / (COLS * ROWS);
    looks.push([
      mean,
      max,
      Math.sqrt(Math.max(0, sumSq / (COLS * ROWS) - mean * mean)),
    ]);
  };

  step({ frames: warmupFrames, startTime: 0, ...timing });

  if (win.stims?.agent?.state().backend !== 'webgpu') {
    const canvas = [...document.querySelectorAll('canvas')].sort(
      (a, b) => b.width * b.height - a.width * a.height,
    )[0];
    const gl = canvas?.getContext('webgl2');
    if (!gl) throw new Error('no WebGL stage on this page');
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const rgba = new Uint8Array(width * height * 4);
    for (let f = 0; f < frames; f += 1) {
      step({ frames: 1, ...timing });
      // Some presets leave a feedback buffer bound; read the screen itself.
      const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
      take(rgba, width, height);
    }
  } else {
    /** Frames on their way back from the graphics card at once. */
    const IN_FLIGHT = 8;
    let buffers: GPUBuffer[] = [];
    let bufferBytes = 0;
    for (let f = 0; f < frames; f += IN_FLIGHT) {
      const batch = Math.min(IN_FLIGHT, frames - f);
      let size = { width: 0, height: 0, rowBytes: 0, bgra: false };
      for (let i = 0; i < batch; i += 1) {
        step({ frames: 1, ...timing });
        const stage = win.__dailyCanvas;
        if (!stage) throw new Error('nothing was drawn to a WebGPU canvas');
        const { device, texture, format } = stage;
        const { width, height } = texture;
        const rowBytes = Math.ceil((width * 4) / 256) * 256;
        size = { width, height, rowBytes, bgra: format.startsWith('bgra') };
        if (bufferBytes !== rowBytes * height) {
          for (const buffer of buffers) buffer.destroy();
          bufferBytes = rowBytes * height;
          buffers = Array.from({ length: IN_FLIGHT }, () =>
            // MAP_READ | COPY_DST
            device.createBuffer({ size: bufferBytes, usage: 0x01 | 0x08 }),
          );
        }
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer(
          { texture },
          { buffer: buffers[i] as GPUBuffer, bytesPerRow: rowBytes },
          [width, height],
        );
        device.queue.submit([encoder.finish()]);
      }
      const { width, height, rowBytes, bgra } = size;
      const rgba = new Uint8Array(width * height * 4);
      for (const buffer of buffers.slice(0, batch)) {
        await buffer.mapAsync(1); // GPUMapMode.READ
        const mapped = new Uint8Array(buffer.getMappedRange());
        for (let y = 0; y < height; y += 1) {
          rgba.set(
            mapped.subarray(y * rowBytes, y * rowBytes + width * 4),
            y * width * 4,
          );
        }
        buffer.unmap();
        if (bgra) {
          for (let o = 0; o < rgba.length; o += 4) {
            const blue = rgba[o] as number;
            rgba[o] = rgba[o + 2] as number;
            rgba[o + 2] = blue;
          }
        }
        take(rgba, width, height);
      }
    }
    for (const buffer of buffers) buffer.destroy();
  }
  const flashes = (
    counter as ReturnType<typeof createFlashFrameCounter> | null
  )?.analyze();
  return {
    looks,
    peakFlashesPerSecond: flashes?.peakFlashesPerSecond ?? 0,
    peakRedFlashesPerSecond: flashes?.peakRedFlashesPerSecond ?? 0,
  };
}

/** Rejects when the page stops answering, which `evaluate` alone never does. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer from the page in ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Chrome itself is gone, which says nothing about later presets. */
class BrowserGone extends Error {
  constructor() {
    super('Chrome closed');
  }
}

/** Stims moved this preset to WebGL itself, which reloads the page. */
class MovedToWebgl extends Error {}

/**
 * Tests presets one at a time on the simulated clock. A failure is tried
 * again in a fresh page with much longer to start up, and a blank picture is
 * compared with WebGL, before the result says anything.
 */
export function createPresetTester(
  lab: CheckBrowser,
  {
    quick = QUICK,
    thorough = THOROUGH,
  }: { quick?: Depth; thorough?: Depth } = {},
) {
  let context: BrowserContext | null = null;
  let page: Page | null = null;
  let onPage = 0;

  const freshPage = async (backend: 'webgpu' | 'webgl') => {
    await context?.close().catch(() => {});
    context = await newContext(lab, VIEWPORT);
    await context.addInitScript(preparePage, { prefsKey: UI_PREFS_KEY });
    await context.addInitScript(swapCanvas);
    page = await context.newPage();
    onPage = 0;
    await page.goto(
      `${lab.url}/?preset=${BOOT_PRESET}&agent=true&renderer=${backend}&lockQualityStep=0`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () => Boolean((window as TestWindow).stims?.agent),
      undefined,
      { timeout: LOAD_TIMEOUT_MS },
    );
    await within(
      page.evaluate(() => (window as TestWindow).stims?.agent?.ready()),
      LOAD_TIMEOUT_MS,
    );
    // Stims reports WebGL until the real renderer is up.
    await page.waitForFunction(
      (wanted) =>
        (window as TestWindow).stims?.agent?.state().backend === wanted,
      backend,
      { timeout: LOAD_TIMEOUT_MS },
    );
    return page;
  };

  const measure = async (id: string, stage: Page, depth: Depth) => {
    onPage += 1;
    try {
      const applied = await within(
        stage.evaluate(
          async (presetId) =>
            (await (window as TestWindow).stims?.agent?.selectPreset(presetId))
              ?.applied,
          id,
        ),
        LOAD_TIMEOUT_MS,
      );
      if (!applied) throw new Error('Stims did not switch to it');
      const report = await within(
        stage.evaluate(pumpAndRead, { ...depth, fps: FPS }),
        PUMP_TIMEOUT_MS,
      );
      const drawn = report.looks.filter(
        ([meanLuma, maxLuma, stdLuma]) =>
          badFrameReason({
            meanLuma,
            maxLuma,
            stdLuma,
            hash: '',
            blownFraction: 0,
          }) === null,
      ).length;
      return {
        draws: drawn / report.looks.length >= DRAWS_MIN_SHARE,
        flash: classifyFlashRisk(report),
      };
    } catch (error) {
      const moved = await within(
        stage.evaluate(
          (presetId) =>
            sessionStorage
              .getItem('stims:webgl-fallback-presets')
              ?.includes(`"${presetId}"`) ?? false,
          id,
        ),
        3000,
      ).catch(() => false);
      throw moved ? new MovedToWebgl() : error;
    }
  };

  const test = async (
    id: string,
    catalogFlash: PresetResult['catalogFlash'],
  ): Promise<PresetResult> => {
    const started = performance.now();
    const result = (
      outcome: PresetResult['outcome'],
      flash: PresetResult['flash'] = 'unknown',
    ): PresetResult => ({
      id,
      outcome,
      flash,
      catalogFlash,
      ms: Math.round(performance.now() - started),
    });
    const contradictsCatalog = (flash: PresetResult['flash']) =>
      flash === 'high' && (catalogFlash === 'none' || catalogFlash === 'low');
    try {
      const stage =
        page && onPage < PAGE_RECYCLE_EVERY ? page : await freshPage('webgpu');
      const first = await measure(id, stage, quick);
      if (first.draws && !contradictsCatalog(first.flash)) {
        return result('draws', first.flash);
      }
    } catch (error) {
      page = null;
      if (error instanceof MovedToWebgl) return result('webgl-only');
      if (!lab.browser.isConnected()) throw new BrowserGone();
    }
    // Something is off. Everything below starts from an empty page.
    try {
      const again = await measure(id, await freshPage('webgpu'), thorough);
      if (again.draws) return result('draws', again.flash);
    } catch (error) {
      page = null;
      if (!lab.browser.isConnected()) throw new BrowserGone();
      if (error instanceof MovedToWebgl) return result('webgl-only');
      return {
        ...result('no-load'),
        note: (error as Error).message.split('\n')[0]?.slice(0, 200),
      };
    }
    try {
      const other = await measure(id, await freshPage('webgl'), thorough);
      return result(other.draws ? 'blank-webgpu' : 'blank-both');
    } catch {
      return result('blank-both');
    } finally {
      page = null;
    }
  };

  return {
    test,
    /** Closes the page, which goes on drawing otherwise; `test` opens another. */
    close: async () => {
      page = null;
      await context?.close().catch(() => {});
    },
  };
}

type FrameLog = Array<[start: number, work: number]>;
type TimedWindow = Window & {
  __dailyFrames: FrameLog;
  __STIMS_AGENT_TELEMETRY__?: {
    backend?: string;
    quality?: { averageFrameMs?: number | null } | null;
  };
};

/** Runs in the page before Stims: when each frame started and its script time. */
function logFrames({ prefsKey }: { prefsKey: string }) {
  localStorage.setItem(prefsKey, JSON.stringify({ transitionMode: 'blend' }));
  const log: FrameLog = [];
  (window as unknown as TimedWindow).__dailyFrames = log;
  const native = window.requestAnimationFrame.bind(window);
  let frameTime = -1;
  window.requestAnimationFrame = (callback) =>
    native((time) => {
      const start = performance.now();
      if (time !== frameTime) {
        frameTime = time;
        log.push([start, 0]);
      }
      try {
        callback(time);
      } finally {
        const frame = log.at(-1);
        if (frame) frame[1] += performance.now() - start;
      }
    });
}

/** Longest gap between consecutive frame starts, in ms. */
export function longestGap(frames: FrameLog): number {
  let longest = 0;
  for (let i = 1; i < frames.length; i += 1) {
    const gap = (frames[i]?.[0] ?? 0) - (frames[i - 1]?.[0] ?? 0);
    if (gap > longest) longest = gap;
  }
  return longest;
}

/** Up to 1.5 s of shader warm-up, then the blend and a margin. */
const SWITCH_WATCH_MS = 5000;
const STEADY_MS = SOFTWARE ? 2000 : 4000;

/**
 * Plays the demo track through three presets as a visitor would, and times
 * each switch and each preset's steady drawing.
 */
export async function timeSmoothness(
  lab: CheckBrowser,
): Promise<Pick<SmoothnessRow, 'gpu' | 'browser' | 'switches' | 'work'>> {
  const context = await newContext(lab, { width: 1280, height: 720 });
  try {
    await context.addInitScript(logFrames, { prefsKey: UI_PREFS_KEY });
    // SwiftShader loses its device on a real WebGPU canvas.
    if (SOFTWARE) await context.addInitScript(swapCanvas);
    const page = await context.newPage();
    let lostDevice = false;
    page.on('console', (message) => {
      if (/device (was )?lost/i.test(message.text())) lostDevice = true;
    });
    const [first, ...rest] = SMOOTHNESS_PRESETS as [string, ...string[]];
    // A locked quality step and no frame cap, so the numbers compare between
    // days instead of the player trading picture for speed.
    await page.goto(
      `${lab.url}/?preset=${first}&audio=demo&renderer=webgpu&lockQualityStep=2&powerSaver=off`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForSelector('body[data-engine-state="live"]', {
      timeout: LOAD_TIMEOUT_MS,
      state: 'attached',
    });
    /** Every frame of the next `ms`, starting with a preset switch if given. */
    const watch = (ms: number, switchTo?: string) =>
      page.evaluate(
        async ({ duration, presetId }) => {
          const from = performance.now();
          if (presetId) {
            window.postMessage({ type: 'toil:load_preset', presetId }, '*');
          }
          await new Promise((resolve) => setTimeout(resolve, duration));
          return (window as unknown as TimedWindow).__dailyFrames.filter(
            ([start]) => start >= from,
          );
        },
        { duration: ms, presetId: switchTo },
      );
    const onStage = (id: string) =>
      page.waitForFunction(
        (presetId) =>
          document
            .querySelector('#stims-main')
            ?.getAttribute('data-active-preset-id') === presetId,
        id,
        { timeout: LOAD_TIMEOUT_MS },
      );
    await onStage(first);
    // Boot work is not the preset's.
    await watch(STEADY_MS);

    const work: Record<string, number> = {};
    const switches: number[] = [];
    const steady = async (id: string) => {
      const frames = await watch(STEADY_MS);
      // Without this, a lost graphics device reads as wonderfully fast.
      const stage = await page.evaluate(() => {
        const { backend, quality } =
          (window as unknown as TimedWindow).__STIMS_AGENT_TELEMETRY__ ?? {};
        return { backend, drew: typeof quality?.averageFrameMs === 'number' };
      });
      if (
        lostDevice ||
        stage.backend !== 'webgpu' ||
        !stage.drew ||
        frames.length < 5
      ) {
        throw new Error(
          `${id} was not drawing on WebGPU (${JSON.stringify(stage)}, ${frames.length} frames)`,
        );
      }
      work[id] = Number(median(frames.map(([, ms]) => ms)).toFixed(2));
    };
    await steady(first);
    for (const id of [...rest, first]) {
      switches.push(Math.round(longestGap(await watch(SWITCH_WATCH_MS, id))));
      await onStage(id);
      if (id !== first) await steady(id);
    }
    return { gpu: lab.gpu, browser: lab.browser.version(), switches, work };
  } finally {
    await context.close().catch(() => {});
  }
}
