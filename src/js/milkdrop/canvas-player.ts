/**
 * Canvas player: plays MilkDrop presets on a canvas that another page owns, driven by that page's
 * own audio frames. No interface, no catalog, no audio capture. channel.kanav.net is its first host.
 *
 * `scripts/build-canvas-player.ts` bundles this file into one module with no `import.meta`, so a
 * host can serve it as a plain file. The host draws frames itself with `renderFrame`, which keeps
 * the preset on the host's clock.
 *
 * The flash governor runs here by default, on every frame, because a catalog rating is measured
 * with synthetic audio and a host's music can make a calm preset flash.
 */
import {
  createFlashController,
  createFlashSampler,
  type FlashController,
} from 'flash-guard';
import { Scene, WebGLRenderer } from 'three';
import { initCamera } from '../core/camera-setup.ts';
import {
  clampPredictability,
  translateOverloadCeiling,
} from '../core/services/sensory-translation.ts';
import { createCanvasPlayerPresetCache } from './canvas-player-preset-cache.ts';
import { loadPresetPictures } from './preset-pictures.ts';
import { createMilkdropWebGLRendererAdapter } from './renderer-adapter-webgl.ts';
import type { MilkdropFrameState } from './renderer-types.ts';
import {
  applyMotionDampening,
  applyPredictabilitySmoothing,
} from './runtime/motion-dampener.ts';
import { createMilkdropSignalTracker } from './runtime-signals.ts';
import type { MilkdropRuntimeSignals } from './types.ts';
import { createMilkdropVM } from './vm.ts';

/** Source of the flash readback worker, inlined by the build script. */
declare const __STIMS_FLASH_WORKER__: string | undefined;

/** Drawn until the host loads a preset: nothing but black. */
const BLANK_PRESET = '[preset00]\nfDecay=0\nfWaveAlpha=0\n';
const BLANK_ID = 'blank';

const SPECTRUM_SILENCE = new Uint8Array(256);
const WAVEFORM_SILENCE = new Uint8Array(512).fill(128);

export type CanvasPlayerComfort = {
  /** Overall intensity, 0 to 1. Dims the picture and calms its camera motion together. */
  intensity: number;
  /** Predictability, 0 to 1. Eases sudden jumps. */
  predictability: number;
};

export type CanvasPlayerOptions = {
  canvas: HTMLCanvasElement;
  /** Where the host serves Stims' `textures/` folder from, such as `/media/stims/`. */
  assetBase?: string;
  pixelRatioCap?: number;
  preserveDrawingBuffer?: boolean;
  /** Cross-fade used when a load does not name one. */
  blendDurationSeconds?: number;
  detailScale?: number;
  /** Limits flashing while it plays. On unless set to false. */
  flashGuard?: boolean;
  /**
   * Receives the brightness to show the canvas at, 1 for untouched: the flash limiter and the
   * intensity setting combined. Defaults to a CSS brightness filter on the canvas.
   */
  applyBrightness?: (scale: number) => void;
  onContextLost?: () => void;
  onContextRestored?: () => void;
};

export type CanvasPlayerFrame = {
  timeSec: number;
  deltaMs?: number;
  /** Byte spectrum, as an AnalyserNode gives it. 256 bins is what presets expect. */
  frequencyData?: Uint8Array;
  /** Byte waveform. 512 samples is what presets expect. */
  waveformData?: Uint8Array;
  /** Holds the preset's clock still, so only the music moves it. */
  reduceMotion?: boolean;
  /**
   * Preset variables to set before this frame's `per_frame` code runs, by name: what the host knows
   * and a spectrum can't say, such as the seconds until the next kick. Give each one a resting value
   * in `per_frame_init`, so the preset also plays without them.
   */
  values?: Readonly<Record<string, number>>;
};

export type CanvasPlayerLoadOptions = {
  blendDurationSeconds?: number;
  /** Clears the picture first, for presets that grow from their own last frame. */
  resetHistory?: boolean;
};

export type CanvasPlayer = {
  readonly backend: 'webgl';
  /** False when the source does not compile; the last preset keeps playing. */
  loadPresetSource: (
    raw: string,
    meta?: { id?: string; title?: string; author?: string },
    options?: CanvasPlayerLoadOptions,
  ) => boolean;
  renderFrame: (frame: CanvasPlayerFrame) => boolean;
  resize: (width: number, height: number) => void;
  setComfort: (comfort: Partial<CanvasPlayerComfort>) => void;
  setDetailScale: (scale: number) => void;
  setPaused: (paused: boolean) => void;
  getActivePresetId: () => string;
  /**
   * False while the browser is still compiling the loaded preset's shaders or downloading a picture
   * it samples. Frames drawn before then show the preset without them. Compiling starts with the first
   * frame after the load.
   */
  isReady: () => boolean;
  /** What the flash limiter is doing: 1 when it is not dimming anything. */
  getFlashScale: () => number;
  isDisposed: () => boolean;
  dispose: () => void;
};

export function isWebGL2Supported(canvas?: HTMLCanvasElement | null): boolean {
  if (typeof document === 'undefined') return false;
  try {
    return (
      (canvas ?? document.createElement('canvas')).getContext('webgl2') !== null
    );
  } catch {
    return false;
  }
}

function createInlineFlashWorker(): Worker | null {
  if (typeof __STIMS_FLASH_WORKER__ !== 'string') return null;
  const url = URL.createObjectURL(
    new Blob([__STIMS_FLASH_WORKER__], { type: 'text/javascript' }),
  );
  try {
    return new Worker(url, { name: 'flash-guard-readback' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createMilkdropCanvasPlayer(
  options: CanvasPlayerOptions,
): CanvasPlayer {
  const {
    canvas,
    assetBase,
    pixelRatioCap = 1.5,
    preserveDrawingBuffer = false,
    blendDurationSeconds = 1.8,
    detailScale = 1,
    flashGuard = true,
    applyBrightness = (scale) => {
      canvas.style.filter = scale >= 0.999 ? '' : `brightness(${scale})`;
    },
  } = options;

  // Read by resolveTextureUrl: the build maps Vite's BASE_URL onto this name.
  if (assetBase !== undefined) {
    (globalThis as { __STIMS_ASSET_BASE__?: string }).__STIMS_ASSET_BASE__ =
      assetBase;
  }

  const attributes = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer,
  } as const;
  const context = canvas.getContext(
    'webgl2',
    attributes,
  ) as WebGL2RenderingContext | null;
  if (!context) throw new Error('WebGL2 context unavailable');

  const renderer = new WebGLRenderer({ canvas, context, ...attributes });
  const pixelRatio = () =>
    Math.min(Math.max(1, globalThis.devicePixelRatio || 1), pixelRatioCap);
  let width = Math.max(1, Math.round(canvas.clientWidth || canvas.width));
  let height = Math.max(1, Math.round(canvas.clientHeight || canvas.height));
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(width, height, false);

  const scene = new Scene();
  const camera = initCamera({ aspect: width / height });
  let activeId = BLANK_ID;
  const presetCache = createCanvasPlayerPresetCache();
  const blank = presetCache.getOrCompile(BLANK_PRESET, {
    id: BLANK_ID,
    title: BLANK_ID,
    author: '',
  });
  const adapter = createMilkdropWebGLRendererAdapter({
    scene,
    camera,
    renderer,
    preset: blank,
    fallbackCustomWaves: true,
    keepSpareDeck: false,
  });
  adapter.attach();
  const vm = createMilkdropVM(blank);
  vm.setRenderBackend('webgl');
  vm.setDetailScale(detailScale);
  const tracker = createMilkdropSignalTracker();

  let lastFrame: MilkdropFrameState | null = null;
  let blendTotal = 0;
  let blendLeft = 0;
  let resetHistory = false;
  let paused = false;
  let disposed = false;
  let contextLost = false;
  /** Set while the loaded preset's pictures are still downloading. */
  let picturesPending: Promise<void> | null = null;

  let motionScale = 1;
  let ceiling = 1;
  let predictability = 0;
  let flashScale = 1;
  let shownBrightness = 1;
  const showBrightness = () => {
    const next = flashScale * ceiling;
    if (Math.abs(next - shownBrightness) < 0.001) return;
    shownBrightness = next;
    applyBrightness(next);
  };

  const guard: FlashController | null = flashGuard
    ? createFlashController({
        canvas,
        sampler: createFlashSampler({ createWorker: createInlineFlashWorker }),
        // Ticked from renderFrame, in the same task as the draw, so the
        // drawing buffer still holds the frame.
        subscribeToFrames: () => () => {},
        applyLuminanceScale: (scale) => {
          flashScale = scale;
          showBrightness();
        },
      })
    : null;

  const handleLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    guard?.release();
    options.onContextLost?.();
  };
  const handleRestored = () => {
    contextLost = false;
    resetHistory = true;
    options.onContextRestored?.();
  };
  canvas.addEventListener('webglcontextlost', handleLost, false);
  canvas.addEventListener('webglcontextrestored', handleRestored, false);

  return {
    backend: 'webgl',
    loadPresetSource(raw, meta, load) {
      if (disposed || !raw?.trim()) return false;
      const id = meta?.id || 'custom-preset';
      let compiled: ReturnType<typeof presetCache.getOrCompile>;
      try {
        compiled = presetCache.getOrCompile(raw, {
          id,
          title: meta?.title ?? id,
          author: meta?.author ?? '',
        });
      } catch {
        return false;
      }
      if (compiled.diagnostics.some((entry) => entry.severity === 'error')) {
        return false;
      }
      const seconds = Math.max(
        0,
        load?.blendDurationSeconds ?? blendDurationSeconds,
      );
      if (seconds > 0 && lastFrame && !load?.resetHistory) {
        adapter.saveFeedbackFrame?.();
        blendTotal = seconds;
        blendLeft = seconds;
        adapter.setTransitionBlend?.(1);
      } else {
        blendTotal = 0;
        blendLeft = 0;
        adapter.setTransitionBlend?.(0);
      }
      const pictures = loadPresetPictures(compiled, 'webgl', {
        redrawRandom: id !== activeId,
      });
      activeId = id;
      picturesPending = pictures;
      void pictures?.then(() => {
        if (picturesPending === pictures) picturesPending = null;
      });
      vm.setPreset(compiled);
      adapter.setPreset(compiled);
      if (load?.resetHistory) resetHistory = true;
      return true;
    },

    renderFrame(frame) {
      if (disposed || paused || contextLost) return false;
      const deltaMs = Math.max(1, Math.min(100, frame.deltaMs || 1000 / 60));
      const signals = tracker.update({
        time: frame.timeSec,
        deltaMs,
        analyser: null,
        frequencyData: frame.frequencyData?.length
          ? frame.frequencyData
          : SPECTRUM_SILENCE,
        waveformData: frame.waveformData?.length
          ? frame.waveformData
          : WAVEFORM_SILENCE,
        relationshipLock: Boolean(frame.reduceMotion),
      }) as MilkdropRuntimeSignals;
      signals.aspect = width / height;
      signals.pixelsx = width;
      signals.pixelsy = height;

      for (const name in frame.values) {
        const value = frame.values[name];
        if (Number.isFinite(value)) vm.setField(name, value);
      }

      if (blendTotal > 0) {
        blendLeft = Math.max(0, blendLeft - deltaMs / 1000);
        adapter.setTransitionBlend?.(blendLeft / blendTotal);
        if (blendLeft === 0) blendTotal = 0;
      }

      const frameState = applyMotionDampening(
        applyPredictabilitySmoothing(vm.step(signals), predictability, deltaMs),
        motionScale,
      );
      lastFrame = frameState;
      const clear = resetHistory;
      resetHistory = false;
      if (
        !adapter.render({ frameState, blendState: null, resetHistory: clear })
      ) {
        renderer.render(scene, camera);
      }
      guard?.tick(performance.now());
      return true;
    },

    resize(nextWidth, nextHeight) {
      if (disposed) return;
      const w = Math.max(1, Math.round(nextWidth));
      const h = Math.max(1, Math.round(nextHeight));
      if (w === width && h === height) return;
      width = w;
      height = h;
      const halfWidth = Math.max(1, w / h);
      const halfHeight = Math.max(1, h / w);
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(pixelRatio());
      renderer.setSize(w, h, false);
      adapter.resize?.(w, h);
    },

    setComfort(comfort) {
      if (disposed) return;
      if (comfort.intensity !== undefined) {
        const translated = translateOverloadCeiling(comfort.intensity);
        ceiling = translated.brightnessCeiling;
        motionScale = translated.motionDampener;
        showBrightness();
      }
      if (comfort.predictability !== undefined) {
        predictability = clampPredictability(comfort.predictability);
      }
    },

    setDetailScale(scale) {
      if (!disposed) vm.setDetailScale(scale);
    },
    setPaused(next) {
      paused = next;
      // A limiter left mid-dim would greet the next preset darkened.
      if (next) guard?.release();
    },
    getActivePresetId: () => activeId,
    isReady: () =>
      picturesPending === null && (adapter.isPresetPresentable?.() ?? true),
    getFlashScale: () => flashScale,
    isDisposed: () => disposed,

    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', handleLost, false);
      canvas.removeEventListener('webglcontextrestored', handleRestored, false);
      guard?.stop();
      adapter.dispose();
      vm.dispose?.();
      renderer.dispose();
      presetCache.clear();
    },
  };
}
