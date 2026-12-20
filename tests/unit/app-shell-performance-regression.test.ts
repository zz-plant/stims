import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  clearMilkdropCapturedVideoStream,
  resolveCapturedVideoLimits,
  setMilkdropCapturedVideoStream,
} from '../../src/js/core/services/captured-video-texture.ts';
import { cloneBlendState } from '../../src/js/milkdrop/runtime/session.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-vm-fixtures.ts';

type ServiceWorkerHandler = (event: {
  request?: { method: string; mode: string; url: string };
  respondWith?: (response: Promise<Response>) => void;
  waitUntil?: (work: Promise<unknown>) => void;
}) => void;

function loadServiceWorker(options: {
  add?: (asset: string) => Promise<unknown>;
  fetch?: (request: unknown) => Promise<Response>;
  put?: (request: unknown, response: Response) => Promise<unknown>;
}) {
  const source = readFileSync(
    join(import.meta.dir, '..', '..', 'public', 'service-worker.js'),
    'utf8',
  );
  const handlers = new Map<string, ServiceWorkerHandler>();
  const cache = {
    add: options.add ?? (() => Promise.resolve()),
    async addAll(assets: string[]) {
      await Promise.all(assets.map((asset) => this.add(asset)));
    },
    put: options.put ?? (() => Promise.resolve()),
  };
  let skipWaitingCalls = 0;
  runInNewContext(source, {
    URL,
    Response,
    caches: {
      delete: () => Promise.resolve(true),
      keys: () => Promise.resolve([]),
      match: () => Promise.resolve(undefined),
      open: () => Promise.resolve(cache),
    },
    clients: { claim: () => Promise.resolve() },
    fetch:
      options.fetch ??
      (() => Promise.resolve(new Response('fresh', { status: 200 }))),
    self: {
      addEventListener: (name: string, handler: ServiceWorkerHandler) => {
        handlers.set(name, handler);
      },
      skipWaiting: () => {
        skipWaitingCalls += 1;
      },
      location: {
        origin: 'https://toil.fyi',
      },
    },
  });
  return {
    handlers,
    get skipWaitingCalls() {
      return skipWaitingCalls;
    },
  };
}

describe('Workspace performance regressions', () => {
  test('scales captured video limits down on mobile devices', () => {
    const desktop = resolveCapturedVideoLimits(false);
    const mobile = resolveCapturedVideoLimits(true);

    expect(mobile.maxWidth).toBeLessThan(desktop.maxWidth);
    expect(mobile.maxHeight).toBeLessThan(desktop.maxHeight);
    expect(mobile.fallbackFrameIntervalMs).toBeGreaterThan(
      desktop.fallbackFrameIntervalMs,
    );
  });

  test('uses requestVideoFrameCallback when the video element supports it and cancels on clear', async () => {
    const origCreateElement = document.createElement.bind(document);
    let requested = 0;
    let cancelled = 0;

    document.createElement = ((
      tag: string,
      options?: ElementCreationOptions,
    ) => {
      const el = origCreateElement(tag, options);
      if (tag === 'video') {
        const video = el as HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: (now: number) => void) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        };
        Object.defineProperty(video, 'readyState', {
          value: 2,
          configurable: true,
        });
        Object.defineProperty(video, 'srcObject', {
          value: null,
          writable: true,
          configurable: true,
        });
        video.play = () => Promise.resolve();
        video.pause = () => {};
        video.requestVideoFrameCallback = () => {
          requested += 1;
          return 42;
        };
        video.cancelVideoFrameCallback = (handle: number) => {
          if (handle === 42) cancelled += 1;
        };
      }
      return el;
    }) as typeof document.createElement;

    const fakeTrack = {
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as MediaStreamTrack;
    const fakeStream = {
      getVideoTracks: () => [fakeTrack],
    } as unknown as MediaStream;

    try {
      await setMilkdropCapturedVideoStream(fakeStream);
      clearMilkdropCapturedVideoStream();
      expect(requested).toBeGreaterThanOrEqual(1);
      expect(cancelled).toBeGreaterThanOrEqual(1);
    } finally {
      document.createElement = origCreateElement;
    }
  });

  test('preserves blend frames when reusable custom-wave and motion-vector buffers are enabled', () => {
    const frameState = {
      mainWave: {
        positions: [0, 0, 0, 0.5, 0.5, 0],
        color: { r: 1, g: 1, b: 1, a: 1 },
        alpha: 0.9,
        thickness: 1,
        drawMode: 'line',
        additive: false,
        pointSize: 1,
      },
      customWaves: [
        {
          positions: [0, 0, 0, 1, 1, 0],
          color: { r: 1, g: 0.5, b: 0.25, a: 1 },
          alpha: 0.8,
          thickness: 2,
          drawMode: 'line',
          additive: false,
          pointSize: 4,
          spectrum: false,
        },
      ],
      motionVectors: [
        {
          positions: [0, 0, 0.18, 0.4, 0.5, 0.18],
          color: { r: 0.3, g: 0.6, b: 0.9, a: 1 },
          alpha: 0.5,
          thickness: 2,
          additive: false,
        },
      ],
      gpuGeometry: {
        customWaves: [
          {
            samples: [0.1, 0.2, 0.3],
            sampleValues2: [0.2, 0.3, 0.4],
            spectrum: true,
            centerX: 0,
            centerY: 0,
            scaling: 1,
            mystery: 0,
            time: 0,
            sampleCount: 3,
            signals: {
              time: 0,
              frame: 0,
              fps: 60,
              bass: 0,
              mid: 0,
              mids: 0,
              treble: 0,
              bassAtt: 0,
              midAtt: 0,
              midsAtt: 0,
              trebleAtt: 0,
              beat: 0,
              beatPulse: 0,
              rms: 0,
              vol: 0,
              music: 0,
              weightedEnergy: 0,
            },
            fieldProgram: null,
            color: { r: 1, g: 1, b: 1, a: 1 },
            alpha: 0.7,
            additive: false,
            thickness: 2,
          },
        ],
      },
    };

    const blendState = cloneBlendState(frameState as never);
    if (blendState?.mode !== 'gpu') {
      throw new Error('Expected a GPU blend state.');
    }

    frameState.mainWave.positions[0] = 66;
    const [customWave] = frameState.customWaves;
    const [motionVector] = frameState.motionVectors;
    const [proceduralWave] = frameState.gpuGeometry.customWaves;
    if (!customWave || !motionVector || !proceduralWave) {
      throw new Error('Expected test frame payloads to exist.');
    }
    customWave.positions[0] = 99;
    motionVector.positions[0] = 88;
    proceduralWave.samples[0] = 77;

    expect(blendState.previousFrame.mainWave.positions[0]).toBe(0);
    expect(blendState.previousFrame.customWaves[0]?.positions[0]).toBe(0);
    expect(blendState.previousFrame.motionVectors[0]?.positions[0]).toBe(0);
    expect(
      blendState.previousFrame.gpuGeometry.customWaves[0]?.samples[0],
    ).toBe(0.1);
  });

  test('MilkdropVM updates per-frame variables cleanly across consecutive frames', () => {
    const compiled = compileMilkdropPresetSource(
      ['[preset00]', 'per_frame_1=zoom=1+frame*0.01;'].join('\n'),
      { id: 'vm-frame-step' },
    );
    const vm = createMilkdropVM(compiled);
    const baseSignals = makeSignals({ time: 0, frame: 1 });

    const frame1 = vm.step(baseSignals);
    const zoomAfterFrame1 = frame1.variables.zoom;
    const frame2 = vm.step(makeSignals({ time: 0.01667, frame: 2 }));

    expect(zoomAfterFrame1).toBeCloseTo(1.01, 5);
    expect(frame2.variables.zoom).toBeCloseTo(1.02, 5);
    // Reuses the same variables proxy across frames instead of reallocating per frame.
    expect(frame1.variables).toBe(frame2.variables);
  });

  test('keeps deferred payloads out of shell precache in public/service-worker.js', () => {
    const precached: string[] = [];
    const worker = loadServiceWorker({
      add: (asset) => {
        precached.push(asset);
        return Promise.resolve();
      },
    });
    const install = worker.handlers.get('install');
    expect(install).toBeDefined();
    install?.({ waitUntil: () => {} });
    expect(precached).not.toContain('/milkdrop-presets/catalog.json');
  });

  test('does not mark mutable human-named public assets immutable', () => {
    const headersSource = readFileSync(
      join(import.meta.dir, '..', '..', 'public', '_headers'),
      'utf8',
    );

    expect(headersSource).toContain(
      'Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
    );
    expect(headersSource.match(/\bimmutable\b/gu)).toHaveLength(1);
  });
});

describe('Service worker caching behavior', () => {
  test('does not activate an incomplete core shell', async () => {
    const worker = loadServiceWorker({
      add: (asset) =>
        asset === '/index.html'
          ? Promise.reject(new Error('missing core shell'))
          : Promise.resolve(),
    });
    const install = worker.handlers.get('install');
    expect(install).toBeDefined();
    if (!install) {
      throw new Error('Expected an install handler.');
    }
    let installWork: Promise<unknown> | undefined;
    install({
      waitUntil(work) {
        installWork = work;
      },
    });

    await expect(installWork).rejects.toThrow('missing core shell');
    expect(worker.skipWaitingCalls).toBe(0);
  });

  test('allows an optional preview miss without blocking activation', async () => {
    const worker = loadServiceWorker({
      add: (asset) =>
        asset.includes('/previews/')
          ? Promise.reject(new Error('missing optional preview'))
          : Promise.resolve(),
    });
    const install = worker.handlers.get('install');
    expect(install).toBeDefined();
    if (!install) {
      throw new Error('Expected an install handler.');
    }
    let installWork: Promise<unknown> | undefined;
    install({
      waitUntil(work) {
        installWork = work;
      },
    });

    await expect(installWork).resolves.toBeUndefined();
    expect(worker.skipWaitingCalls).toBe(1);
  });

  test('resolves the network response without blocking on the cache write, holding the write on waitUntil', async () => {
    let finishPut: (() => void) | undefined;
    const putWork = new Promise<void>((resolve) => {
      finishPut = resolve;
    });
    const worker = loadServiceWorker({
      fetch: () =>
        Promise.resolve(
          new Response('catalog', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      put: () => putWork,
    });
    const fetchHandler = worker.handlers.get('fetch');
    expect(fetchHandler).toBeDefined();
    if (!fetchHandler) {
      throw new Error('Expected a fetch handler.');
    }
    let responseWork: Promise<Response> | undefined;
    const extensions: Promise<unknown>[] = [];
    fetchHandler({
      request: {
        method: 'GET',
        mode: 'cors',
        url: 'https://toil.fyi/milkdrop-presets/catalog.json',
      },
      respondWith(response) {
        responseWork = response;
      },
      waitUntil(work) {
        extensions.push(work);
      },
    });

    await expect(responseWork).resolves.toBeInstanceOf(Response);
    expect(extensions.length).toBeGreaterThan(0);

    finishPut?.();
    await Promise.all(extensions);
  });

  test('returns a successful network response when an optional runtime write fails', async () => {
    const worker = loadServiceWorker({
      fetch: () =>
        Promise.resolve(
          new Response('catalog', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      put: () => Promise.reject(new Error('cache quota exceeded')),
    });
    const fetchHandler = worker.handlers.get('fetch');
    expect(fetchHandler).toBeDefined();
    if (!fetchHandler) {
      throw new Error('Expected a fetch handler.');
    }
    let responseWork: Promise<Response> | undefined;
    fetchHandler({
      request: {
        method: 'GET',
        mode: 'cors',
        url: 'https://toil.fyi/milkdrop-presets/catalog.json',
      },
      respondWith(response) {
        responseWork = response;
      },
    });

    const response = await responseWork;
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe('catalog');
  });
});
