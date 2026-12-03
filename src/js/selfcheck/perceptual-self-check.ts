/**
 * The perceptual self-check page (selfcheck/index.html, #1791).
 *
 * `lab:perceptual-capture` can run on a cloud machine, but there the browser
 * renders in software (SwiftShader). This page measures the same scenes the
 * same way in whatever browser opens it, a phone included, so a record from
 * a real graphics card can be set beside the cloud's.
 *
 * Each scene loads in a same-origin frame kept off screen, with the agent
 * render hook on (`agent=true`). The page then renders each pass on the
 * hook's fake clock and reduces the frames with the shared code in
 * core/perceptual-capture.ts, so the timeline and the audio are the ones the
 * capture command uses, whatever the device's speed. The scene is never shown
 * on screen, so running the check doesn't flash anything at the viewer.
 *
 * The report has the capture command's output shape, with `browser` saying
 * which device and graphics renderer made it.
 */

import {
  type CaptureStep,
  captureScenePass,
  reductionFactorFor,
  sceneCharacterizeOptions,
} from '../core/perceptual-capture.ts';
import {
  characterizeCapture,
  type PerceptualEvidenceRecord,
} from '../core/perceptual-evidence.ts';
import { sourceRevisionOf } from '../milkdrop/experience-manifest.ts';
import { REFERENCE_EXPERIENCES } from '../milkdrop/reference-experiences.ts';

/** The capture command's defaults, so the two sets of records line up. */
export const SELF_CHECK_SETTINGS = {
  fps: 60,
  seconds: 5,
  warmupSeconds: 1.5,
  /** The command's 4x reduction of its 1200-pixel-wide cloud render. */
  targetWidth: 300,
  frameWidth: 960,
  frameHeight: 540,
} as const;

const BOOT_TIMEOUT_MS = 120_000;
const SWAP_TIMEOUT_MS = 60_000;

export interface SelfCheckDevice {
  source: 'selfcheck';
  userAgent: string;
  webglRenderer: string;
  devicePixelRatio: number;
}

export interface SelfCheckReport {
  generatedAt: string;
  browser: SelfCheckDevice;
  records: PerceptualEvidenceRecord[];
  failures: { presetId: string; error: string }[];
}

/** The app URL that boots a scene with the render hook and WebGL. */
export function sceneUrl(presetId: string): string {
  const params = new URLSearchParams({
    preset: presetId,
    agent: 'true',
    renderer: 'webgl',
    lockQualityStep: '0',
  });
  return `/?${params.toString()}`;
}

/**
 * Seconds per pass: the capture command's 5 unless the page's address asks
 * for a shorter or longer run with `?seconds=`, from 1 to 30.
 */
export function secondsFromQuery(search: string): number {
  const raw = new URLSearchParams(search).get('seconds');
  const seconds = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(seconds) && seconds >= 1 && seconds <= 30
    ? seconds
    : SELF_CHECK_SETTINGS.seconds;
}

/** One line per record for the page's table. */
export function summarizeRecord(record: PerceptualEvidenceRecord): {
  presetId: string;
  flash: string;
  meanLuminance: string;
  flowMagnitude: string;
  audioDependence: string;
  grid: string;
} {
  const metric = (name: keyof PerceptualEvidenceRecord['metrics']) => {
    const m = record.metrics[name];
    return m.status === 'measured' && typeof m.value === 'number'
      ? m.value.toFixed(3)
      : m.status;
  };
  return {
    presetId: record.subject.presetId,
    flash: record.flash.riskLevel,
    meanLuminance: metric('meanLuminance'),
    flowMagnitude: metric('flowMagnitude'),
    audioDependence: metric('audioDependence'),
    grid: `${record.capture.analysisGrid.width}x${record.capture.analysisGrid.height}`,
  };
}

function readWebglRenderer(): string {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return 'no WebGL';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(
    info
      ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER),
  );
}

export function describeDevice(): SelfCheckDevice {
  return {
    source: 'selfcheck',
    userAgent: navigator.userAgent,
    webglRenderer: readWebglRenderer(),
    devicePixelRatio: window.devicePixelRatio,
  };
}

function waitFor<T>(
  check: () => T | null | undefined | false,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value: T | null | undefined | false;
      try {
        value = check();
      } catch {
        value = null;
      }
      if (value) {
        resolve(value);
      } else if (performance.now() > deadline) {
        reject(new Error(`Timed out waiting for ${what}.`));
      } else {
        setTimeout(tick, 100);
      }
    };
    tick();
  });
}

/** Let the page paint the status line between long synchronous passes. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 50));

type HookWindow = Window & { __STIMS_AGENT_RENDER_FRAMES__?: CaptureStep };

function stageCanvas(doc: Document): HTMLCanvasElement | null {
  const canvases = [...doc.querySelectorAll('canvas')].sort(
    (a, b) => b.width * b.height - a.width * a.height,
  );
  const canvas = canvases[0];
  return canvas && canvas.width >= SELF_CHECK_SETTINGS.frameWidth * 0.4
    ? canvas
    : null;
}

/** Run the check on each scene in turn, in a frame inside `host`. */
export async function runSelfCheck(
  host: HTMLElement,
  presetIds: readonly string[],
  onProgress: (message: string) => void,
  seconds: number = SELF_CHECK_SETTINGS.seconds,
): Promise<SelfCheckReport> {
  const settings = SELF_CHECK_SETTINGS;
  const deltaMs = 1000 / settings.fps;
  const frames = Math.round(seconds * settings.fps);
  const warmupFrames = Math.round(settings.warmupSeconds * settings.fps);
  const records: PerceptualEvidenceRecord[] = [];
  const failures: SelfCheckReport['failures'] = [];

  const frame = document.createElement('iframe');
  frame.title = 'Scene being measured (kept off screen)';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${settings.frameWidth}px;height:${settings.frameHeight}px;border:0;`;
  host.append(frame);

  try {
    onProgress('Starting the app in a hidden frame…');
    frame.src = sceneUrl(presetIds[0]);
    const win = () => frame.contentWindow as HookWindow | null;
    await waitFor(
      () => typeof win()?.__STIMS_AGENT_RENDER_FRAMES__ === 'function',
      BOOT_TIMEOUT_MS,
      'the app to start',
    );

    for (const [index, presetId] of presetIds.entries()) {
      const label = `${index + 1} of ${presetIds.length}, ${presetId}`;
      try {
        onProgress(`Loading ${label}…`);
        const response = await fetch(`/milkdrop-presets/${presetId}.milk`);
        if (!response.ok) {
          throw new Error(`Couldn't fetch its source (${response.status}).`);
        }
        const source = await response.text();

        win()?.postMessage({ type: 'toil:load_preset', presetId }, '*');
        const canvas = await waitFor(
          () => {
            const doc = frame.contentDocument;
            if (!doc) return null;
            const active = doc
              .querySelector('#stims-main')
              ?.getAttribute('data-active-preset-id');
            return active === presetId ? stageCanvas(doc) : null;
          },
          SWAP_TIMEOUT_MS,
          `${presetId} to load`,
        );
        const gl = (canvas.getContext('webgl2') ??
          canvas.getContext('webgl')) as
          | WebGL2RenderingContext
          | WebGLRenderingContext
          | null;
        const step = win()?.__STIMS_AGENT_RENDER_FRAMES__;
        if (!gl || !step) throw new Error('No WebGL stage to read from.');
        const factor = reductionFactorFor(
          gl.drawingBufferWidth,
          settings.targetWidth,
        );
        const passOptions = {
          frames,
          warmupFrames,
          deltaMs,
          beatPulse: false,
          factor,
        };

        onProgress(`Measuring ${label} with its test audio…`);
        await breathe();
        const pass = captureScenePass(step, gl, {
          ...passOptions,
          silent: false,
        });
        onProgress(`Measuring ${label} in silence…`);
        await breathe();
        const silentPass = captureScenePass(step, gl, {
          ...passOptions,
          silent: true,
        });

        records.push(
          characterizeCapture(
            sceneCharacterizeOptions({
              presetId,
              sourceRevision: sourceRevisionOf(source),
              pass,
              silentPass,
              deltaMs,
              beatPulse: false,
              warmupSeconds: settings.warmupSeconds,
              measuredAt: new Date().toISOString(),
            }),
          ),
        );
      } catch (err) {
        failures.push({
          presetId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    frame.remove();
  }

  return {
    generatedAt: new Date().toISOString(),
    browser: describeDevice(),
    records,
    failures,
  };
}

function renderTable(report: SelfCheckReport, table: HTMLTableElement): void {
  const body = table.tBodies[0] ?? table.createTBody();
  body.replaceChildren();
  for (const record of report.records) {
    const row = body.insertRow();
    const s = summarizeRecord(record);
    for (const value of [
      s.presetId,
      s.flash,
      s.meanLuminance,
      s.flowMagnitude,
      s.audioDependence,
      s.grid,
    ]) {
      row.insertCell().textContent = value;
    }
  }
  for (const failure of report.failures) {
    const row = body.insertRow();
    row.insertCell().textContent = failure.presetId;
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.textContent = `Not measured: ${failure.error}`;
  }
  table.hidden = false;
}

/** Wire up the page's controls. */
export function mountSelfCheck(root: Document = document): void {
  const scenes = root.querySelector<HTMLFieldSetElement>('#selfcheck-scenes');
  const run = root.querySelector<HTMLButtonElement>('#selfcheck-run');
  const status = root.querySelector<HTMLElement>('#selfcheck-status');
  const device = root.querySelector<HTMLElement>('#selfcheck-device');
  const table = root.querySelector<HTMLTableElement>('#selfcheck-table');
  const output = root.querySelector<HTMLTextAreaElement>('#selfcheck-json');
  const copy = root.querySelector<HTMLButtonElement>('#selfcheck-copy');
  const download = root.querySelector<HTMLButtonElement>('#selfcheck-download');
  if (
    !scenes ||
    !run ||
    !status ||
    !device ||
    !table ||
    !output ||
    !copy ||
    !download
  ) {
    return;
  }

  const seconds = secondsFromQuery(location.search);
  const info = describeDevice();
  device.textContent = `Graphics: ${info.webglRenderer}. Pixel ratio ${info.devicePixelRatio}.`;

  for (const experience of REFERENCE_EXPERIENCES) {
    const label = root.createElement('label');
    const box = root.createElement('input');
    box.type = 'checkbox';
    box.name = 'scene';
    box.value = experience.id;
    box.checked = true;
    label.append(box, ` ${experience.title}`);
    scenes.append(label);
  }

  let json = '';
  run.addEventListener('click', async () => {
    const ids = [
      ...scenes.querySelectorAll<HTMLInputElement>('input:checked'),
    ].map((box) => box.value);
    if (ids.length === 0) {
      status.textContent = 'Pick at least one scene.';
      return;
    }
    run.disabled = true;
    copy.disabled = true;
    download.disabled = true;
    try {
      const report = await runSelfCheck(
        root.body,
        ids,
        (message) => {
          status.textContent = message;
        },
        seconds,
      );
      json = `${JSON.stringify(report, null, 2)}\n`;
      output.value = json;
      renderTable(report, table);
      status.textContent = `Done: ${report.records.length} measured, ${report.failures.length} not.`;
      copy.disabled = false;
      download.disabled = false;
    } catch (err) {
      status.textContent = `The check stopped: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      run.disabled = false;
    }
  });

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(json);
      status.textContent = 'Copied the report.';
    } catch {
      output.select();
      status.textContent = 'Select the report below and copy it.';
    }
  });

  download.addEventListener('click', () => {
    const url = URL.createObjectURL(
      new Blob([json], { type: 'application/json' }),
    );
    const link = root.createElement('a');
    link.href = url;
    link.download = `stims-selfcheck-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

if (typeof document !== 'undefined' && document.getElementById('selfcheck')) {
  mountSelfCheck();
}
