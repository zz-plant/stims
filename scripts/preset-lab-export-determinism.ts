/**
 * Preset lab — deterministic export harness: pumps fixed-clock frames through `renderFrames`, captures each stepped frame, encodes with WebCodecs, decodes the stream back, and checks frame count, timestamps, codec support and pixel agreement against the stepped source frames.
 *
 *   bun run lab:export-determinism -- --preset royal-mashup-220
 *   bun run lab:export-determinism -- --preset eos-apocalypse --frames 12 --width 1080 --height 1920
 *   bun run lab:export-determinism -- --preset eos-apocalypse --renderer webgl
 *
 * This is the first slice of the deterministic export frontier: it proves the
 * frame-stepped capture path can feed a WebCodecs encoder at 9:16 1080p and
 * that the encoded stream decodes back to the same stepped frames. Audio
 * muxing and the product Record panel are not wired here yet.
 *
 * Frames are captured with a clipped browser screenshot because a presented
 * WebGPU/WebGL canvas reads back transparent through `drawImage` once the task
 * yields; overlays are hidden first so only the stage canvas is in the clip.
 */
import { chromium } from 'playwright';
import { hardwareAngleArgs } from './browser-launch.ts';
import { ensureDevServer } from './dev-server.ts';

const PORT = 5409;

type Args = {
  preset: string;
  frames: number;
  fps: number;
  width: number;
  height: number;
  renderer: 'webgpu' | 'webgl';
  json: boolean;
};

function parseArgs(argv: string[]): Args {
  const value = (flag: string, fallback: string) => {
    const index = argv.indexOf(`--${flag}`);
    return index >= 0 && argv[index + 1] ? String(argv[index + 1]) : fallback;
  };
  return {
    preset: value('preset', 'eos-apocalypse'),
    frames: Math.max(1, Number(value('frames', '30'))),
    fps: Math.max(1, Number(value('fps', '60'))),
    width: Math.max(2, Number(value('width', '1080'))),
    height: Math.max(2, Number(value('height', '1920'))),
    renderer: value('renderer', 'webgpu') === 'webgl' ? 'webgl' : 'webgpu',
    json: argv.includes('--json'),
  };
}

type ProbeResult = {
  codec: string | null;
  supportedCodecs: string[];
  sourceFrames: number;
  encodedChunks: number;
  decodedFrames: number;
  decodedWidth: number | null;
  decodedHeight: number | null;
  maxTimestampErrorMs: number;
  signatureMeanDiff: number;
  signatureMaxDiff: number;
  sourceMean: number;
  decodedMean: number;
  encodedBytes: number;
  encodeMs: number;
  decodeMs: number;
  stageSize: { width: number; height: number };
};

type HarnessState = {
  outputCanvas: HTMLCanvasElement;
  outputContext: CanvasRenderingContext2D;
  sigCanvas: HTMLCanvasElement;
  sigContext: CanvasRenderingContext2D;
  encoder: VideoEncoder;
  decoder: VideoDecoder;
  chunks: Array<{
    type: EncodedVideoChunkType;
    timestamp: number;
    duration: number;
    data: Uint8Array;
  }>;
  sourceSignatures: number[][];
  decodedSignatures: number[][];
  decodedTimestamps: number[];
  decodedWidth: number | null;
  decodedHeight: number | null;
  decoderConfig: VideoDecoderConfig | undefined;
  codec: string;
  width: number;
  height: number;
  fps: number;
  encoderError: Error | null;
  decoderError: Error | null;
  encodeStart: number;
  decodeStart: number;
};

declare global {
  interface Window {
    __EXPORT_HARNESS__?: HarnessState;
  }
}

async function runProbe(args: Args): Promise<ProbeResult> {
  const server = await ensureDevServer(PORT);
  const browser = await chromium.launch({
    args: [
      ...hardwareAngleArgs(process.platform),
      '--ignore-gpu-blocklist',
      '--enable-webcodecs',
    ],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: 540, height: 960 },
    });
    const page = await context.newPage();
    await page.goto(
      `http://127.0.0.1:${PORT}/?agent=true&preset=${encodeURIComponent(args.preset)}&renderer=${args.renderer}&lockQualityStep=0`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () => window.__stims_agent?.getState().engineState === 'live',
      undefined,
      { timeout: 45000 },
    );

    const setup = await page.evaluate(
      async ({
        width,
        height,
        fps,
      }: {
        width: number;
        height: number;
        fps: number;
      }) => {
        const freeze = (
          window as unknown as { __STIMS_AGENT_FREEZE_RENDERING__?: () => void }
        ).__STIMS_AGENT_FREEZE_RENDERING__;
        freeze?.();
        // Hide every overlay except the stage canvas so a clipped screenshot
        // holds only the preset's pixels.
        const style = document.createElement('style');
        style.id = 'stims-export-hide-overlays';
        style.textContent = `
          body *:not(#stims-visualizer):not(#stims-visualizer *) { visibility: hidden !important; }
          #stims-visualizer, #stims-visualizer * { visibility: visible !important; }
        `;
        document.head.append(style);

        // Prefer H.264/MP4 for sharing compatibility, then AV1, then VP9/VP8.
        const codecCandidates = [
          'avc1.4d0028',
          'avc1.640028',
          'av01.0.04M.08',
          'vp09.00.10.08',
          'vp09.00.31.08',
          'vp8',
        ];
        const supported: string[] = [];
        let codec: string | null = null;
        for (const candidate of codecCandidates) {
          try {
            const support = await VideoEncoder.isConfigSupported({
              codec: candidate,
              width,
              height,
              bitrate: 8_000_000,
              framerate: fps,
            });
            if (support.supported) {
              supported.push(candidate);
              if (!codec) codec = candidate;
            }
          } catch {
            // Try the next codec.
          }
        }
        if (!codec) {
          throw new Error(
            `no supported WebCodecs encoder among ${codecCandidates.join(', ')}`,
          );
        }

        const outputCanvas = document.createElement('canvas');
        outputCanvas.width = width;
        outputCanvas.height = height;
        const outputContext = outputCanvas.getContext('2d');
        if (!outputContext) throw new Error('2D output context unavailable');
        const sigCanvas = document.createElement('canvas');
        sigCanvas.width = 16;
        sigCanvas.height = 16;
        const sigContext = sigCanvas.getContext('2d');
        if (!sigContext) throw new Error('signature context unavailable');

        let state: HarnessState;
        const encoder = new VideoEncoder({
          output: (chunk, metadata) => {
            const copy = new Uint8Array(chunk.byteLength);
            chunk.copyTo(copy);
            state.chunks.push({
              type: chunk.type,
              timestamp: chunk.timestamp,
              duration: chunk.duration ?? 0,
              data: copy,
            });
            if (metadata?.decoderConfig) {
              state.decoderConfig = metadata.decoderConfig;
            }
          },
          error: (error) => {
            state.encoderError =
              error instanceof Error ? error : new Error(String(error));
          },
        });
        encoder.configure({
          codec,
          width,
          height,
          bitrate: 8_000_000,
          framerate: fps,
        });

        const decoder = new VideoDecoder({
          output: (frame) => {
            state.decodedTimestamps.push(frame.timestamp);
            state.decodedWidth = frame.displayWidth;
            state.decodedHeight = frame.displayHeight;
            const frameCanvas = document.createElement('canvas');
            frameCanvas.width = 16;
            frameCanvas.height = 16;
            const context = frameCanvas.getContext('2d');
            if (context) {
              context.drawImage(frame, 0, 0, 16, 16);
              const data = context.getImageData(0, 0, 16, 16).data;
              const values: number[] = [];
              for (let i = 0; i < data.length; i += 4) {
                values.push(
                  (data[i] ?? 0) * 0.299 +
                    (data[i + 1] ?? 0) * 0.587 +
                    (data[i + 2] ?? 0) * 0.114,
                );
              }
              state.decodedSignatures.push(values);
            }
            frame.close();
          },
          error: (error) => {
            state.decoderError =
              error instanceof Error ? error : new Error(String(error));
          },
        });

        state = {
          outputCanvas,
          outputContext,
          sigCanvas,
          sigContext,
          encoder,
          decoder,
          chunks: [],
          sourceSignatures: [],
          decodedSignatures: [],
          decodedTimestamps: [],
          decodedWidth: null,
          decodedHeight: null,
          decoderConfig: undefined,
          codec,
          width,
          height,
          fps,
          encoderError: null,
          decoderError: null,
          encodeStart: performance.now(),
          decodeStart: 0,
        };
        window.__EXPORT_HARNESS__ = state;
        return { codec, supported };
      },
      { width: args.width, height: args.height, fps: args.fps },
    );

    const stageBox = await page
      .locator('#stims-visualizer canvas')
      .boundingBox();
    if (!stageBox) throw new Error('stage canvas bounding box not found');

    for (let index = 0; index < args.frames; index += 1) {
      const pump = await page.evaluate(
        ({ index, fps }: { index: number; fps: number }) => {
          const renderFrames = (
            window as unknown as {
              __STIMS_AGENT_RENDER_FRAMES__?: (options: {
                frames: number;
                deltaMs: number;
                startTime?: number;
                holdAfterPump?: boolean;
                referenceAudio?: 'silence' | 'tones';
              }) => { rendered: number } | null;
            }
          ).__STIMS_AGENT_RENDER_FRAMES__;
          if (!renderFrames) {
            throw new Error('deterministic frame pump unavailable');
          }
          return renderFrames({
            frames: 1,
            deltaMs: 1000 / fps,
            ...(index === 0 ? { startTime: 0 } : {}),
            holdAfterPump: true,
            referenceAudio: 'silence',
          });
        },
        { index, fps: args.fps },
      );
      if (!pump || pump.rendered < 1) {
        throw new Error('frame pump refused (audio active?)');
      }
      const screenshot = await page.screenshot({
        clip: stageBox,
        type: 'png',
      });
      await page.evaluate(
        async ({
          pngBase64,
          index,
          fps,
        }: {
          pngBase64: string;
          index: number;
          fps: number;
        }) => {
          const harness = window.__EXPORT_HARNESS__;
          if (!harness) throw new Error('export harness missing');
          const response = await fetch(`data:image/png;base64,${pngBase64}`);
          const bitmap = await createImageBitmap(await response.blob());
          const { outputContext, outputCanvas, width, height } = harness;
          const scale = Math.max(width / bitmap.width, height / bitmap.height);
          const drawWidth = bitmap.width * scale;
          const drawHeight = bitmap.height * scale;
          outputContext.drawImage(
            bitmap,
            (width - drawWidth) / 2,
            (height - drawHeight) / 2,
            drawWidth,
            drawHeight,
          );
          bitmap.close();
          harness.sigContext.drawImage(outputCanvas, 0, 0, 16, 16);
          const data = harness.sigContext.getImageData(0, 0, 16, 16).data;
          const signature: number[] = [];
          for (let i = 0; i < data.length; i += 4) {
            signature.push(
              (data[i] ?? 0) * 0.299 +
                (data[i + 1] ?? 0) * 0.587 +
                (data[i + 2] ?? 0) * 0.114,
            );
          }
          harness.sourceSignatures.push(signature);
          const videoFrame = new VideoFrame(outputCanvas, {
            timestamp: Math.round((index * 1_000_000) / fps),
            duration: Math.round(1_000_000 / fps),
          });
          harness.encoder.encode(videoFrame, { keyFrame: index % 30 === 0 });
          videoFrame.close();
        },
        {
          pngBase64: screenshot.toString('base64'),
          index,
          fps: args.fps,
        },
      );
    }

    const result = await page.evaluate(async () => {
      const harness = window.__EXPORT_HARNESS__;
      if (!harness) throw new Error('export harness missing');
      await harness.encoder.flush();
      harness.encoder.close();
      if (harness.encoderError) throw harness.encoderError;
      const encodeMs = performance.now() - harness.encodeStart;

      const decodeConfig: VideoDecoderConfig = {
        codec: harness.codec,
        ...(harness.decoderConfig?.description
          ? { description: harness.decoderConfig.description }
          : {}),
        codedWidth: harness.width,
        codedHeight: harness.height,
      };
      harness.decoder.configure(decodeConfig);
      harness.decodeStart = performance.now();
      for (const chunk of harness.chunks) {
        harness.decoder.decode(
          new EncodedVideoChunk({
            type: chunk.type,
            timestamp: chunk.timestamp,
            duration: chunk.duration,
            data: chunk.data,
          }),
        );
      }
      await harness.decoder.flush();
      const decodeMs = performance.now() - harness.decodeStart;
      harness.decoder.close();
      if (harness.decoderError) throw harness.decoderError;

      const timestampErrors = harness.decodedTimestamps.map(
        (timestamp, index) =>
          Math.abs(timestamp - Math.round((index * 1_000_000) / harness.fps)),
      );
      let signatureSum = 0;
      let signatureCount = 0;
      let signatureMax = 0;
      for (let i = 0; i < harness.sourceSignatures.length; i += 1) {
        const source = harness.sourceSignatures[i];
        const decoded = harness.decodedSignatures[i];
        if (!source || !decoded) continue;
        for (let j = 0; j < Math.min(source.length, decoded.length); j += 1) {
          const diff = Math.abs((source[j] ?? 0) - (decoded[j] ?? 0));
          signatureSum += diff;
          signatureCount += 1;
          if (diff > signatureMax) signatureMax = diff;
        }
      }
      const flatSource = harness.sourceSignatures.flat();
      const flatDecoded = harness.decodedSignatures.flat();
      const stage = document.querySelector<HTMLCanvasElement>(
        '#stims-visualizer canvas',
      );
      return {
        codec: harness.codec,
        sourceFrames: harness.sourceSignatures.length,
        encodedChunks: harness.chunks.length,
        decodedFrames: harness.decodedSignatures.length,
        decodedWidth: harness.decodedWidth,
        decodedHeight: harness.decodedHeight,
        maxTimestampErrorMs:
          timestampErrors.length > 0
            ? Math.max(...timestampErrors) / 1000
            : Number.POSITIVE_INFINITY,
        signatureMeanDiff:
          signatureCount > 0 ? signatureSum / signatureCount : Number.NaN,
        signatureMaxDiff: signatureMax,
        sourceMean:
          flatSource.reduce((sum, value) => sum + value, 0) /
          Math.max(1, flatSource.length),
        decodedMean:
          flatDecoded.reduce((sum, value) => sum + value, 0) /
          Math.max(1, flatDecoded.length),
        encodedBytes: harness.chunks.reduce(
          (sum, chunk) => sum + chunk.data.length,
          0,
        ),
        encodeMs,
        decodeMs,
        stageSize: {
          width: stage?.width ?? 0,
          height: stage?.height ?? 0,
        },
      };
    });

    return {
      ...(result as Omit<ProbeResult, 'supportedCodecs'>),
      supportedCodecs: setup.supported,
    };
  } finally {
    await browser.close();
    await server.close();
  }
}

function main(argv: string[]) {
  const args = parseArgs(argv);
  runProbe(args)
    .then((result) => {
      if (args.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log('Deterministic export probe');
      console.log(
        `  preset: ${args.preset} (${args.width}x${args.height} @ ${args.fps} fps, ${args.frames} frames)`,
      );
      console.log(
        `  stage canvas: ${result.stageSize.width}x${result.stageSize.height}`,
      );
      console.log(
        `  codec: ${result.codec} (supported: ${result.supportedCodecs.join(', ')})`,
      );
      console.log(
        `  frames: source ${result.sourceFrames}, chunks ${result.encodedChunks}, decoded ${result.decodedFrames}`,
      );
      console.log(
        `  decoded size: ${result.decodedWidth}x${result.decodedHeight}`,
      );
      console.log(
        `  max timestamp error: ${result.maxTimestampErrorMs.toFixed(3)} ms`,
      );
      console.log(
        `  signature diff: mean ${result.signatureMeanDiff.toFixed(2)}, max ${result.signatureMaxDiff.toFixed(2)} (0-255); source mean ${result.sourceMean.toFixed(1)}, decoded mean ${result.decodedMean.toFixed(1)}`,
      );
      console.log(
        `  bytes: ${result.encodedBytes}, encode ${result.encodeMs.toFixed(1)} ms, decode ${result.decodeMs.toFixed(1)} ms`,
      );
      const failures: string[] = [];
      if (result.decodedFrames !== result.sourceFrames) {
        failures.push('decoded frame count differs');
      }
      if (result.encodedChunks !== result.sourceFrames) {
        failures.push('encoded chunk count differs');
      }
      if (
        result.decodedWidth !== args.width ||
        result.decodedHeight !== args.height
      ) {
        failures.push('decoded size differs');
      }
      if (result.maxTimestampErrorMs > 1) {
        failures.push('timestamp drift over 1 ms');
      }
      if (result.signatureMeanDiff > 12) {
        failures.push('decoded picture differs from stepped source');
      }
      if (result.sourceMean < 1) {
        failures.push('captured source frames are blank');
      }
      if (failures.length > 0) {
        console.error(`FAIL: ${failures.join('; ')}`);
        process.exitCode = 1;
      } else {
        console.log(
          'PASS: frame-stepped capture, WebCodecs encode and decode agree.',
        );
      }
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}

main(process.argv.slice(2));
