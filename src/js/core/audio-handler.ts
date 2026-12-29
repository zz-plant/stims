/**
 * Turns whatever the user is playing into the per-frame signals presets react to.
 *
 * Owns audio capture and analysis end to end: source acquisition (microphone,
 * tab, file, demo), the `FrequencyAnalyser` that runs FFT work in an
 * AudioWorklet off the main thread, and the derived band levels, transients and
 * envelopes the VM reads each frame.
 *
 * Most of the size here is not DSP — it is the failure surface. Audio access is
 * the least reliable part of the product: permissions get denied, in-app
 * browsers lie about support, devices vanish mid-session, and autoplay policy
 * blocks the context until a user gesture. `classifyAudioAccessError` and the
 * registration helpers exist so those cases become explainable UI states rather
 * than a silent black canvas, and so contexts and streams are released on
 * teardown instead of leaking.
 *
 * Smoothing and timing are the tuning-sensitive part: presets inherit whatever
 * jitter this module passes through. Measure changes with
 * `bun run lab:reactivity` rather than judging by eye.
 */

import type { HarmonicPercussiveLevels } from 'audio-reactive';
import {
  type AudioEnergySnapshot,
  type AudioReactivityInterpolator,
  createAudioReactivityInterpolator,
  createWaveformAutoGain,
  extractSpectralFeatures,
  type FourBandTransientMetrics,
  getFourBandTransientMetrics,
  getFrequencyBandLevels,
  reportAudioAwaitingGesture,
  type SpectralFeatureSnapshot,
} from 'audio-reactive';
import workletSource from 'audio-reactive/worklet?worklet';
import type { Camera, Object3D } from 'three';
import { Audio, AudioListener, PositionalAudio } from 'three';
import { isInAppBrowser } from '../utils/browser/device-detect.ts';
import {
  type HostAudioFrameOutcome,
  resampleHostBands,
  setHostAudioSink,
} from './host-audio-feed.ts';
import { createLogger } from './logger.ts';
import { queryMicrophonePermissionState } from './services/microphone-permission-service.ts';
import { getMockAudioParams } from './url-params.ts';

export type WorkletBeatDetection = {
  isBeat: boolean;
  beatIntensity: number;
  beatBass: boolean;
  beatMid: boolean;
  beatTreble: boolean;
  bassBeatIntensity: number;
  midBeatIntensity: number;
  beatTrebleIntensity?: number;
  trebleBeatIntensity: number;
};

const logger = createLogger('AudioHandler');

type AudioAccessReason = 'unsupported' | 'denied' | 'unavailable' | 'timeout';

const FREQUENCY_ANALYSER_PROCESSOR = URL.createObjectURL(
  new Blob([workletSource], { type: 'application/javascript' }),
);

export type { SpectralFeatureSnapshot };

const DEFAULT_SAMPLE_RATE = 44_100;
const stylizedFrequencyBuffers = new WeakMap<object, Uint8Array>();
const frequencyFrameResults = new WeakMap<
  object,
  { data: Uint8Array; average: number }
>();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toUint8Array(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

/** Copies `source` into `target`, reallocating only when the size changes. */
function copyBytes(
  target: Uint8Array | null,
  source: ArrayBuffer | Uint8Array,
): Uint8Array {
  const bytes = toUint8Array(source);
  const out =
    target && target.length === bytes.length
      ? target
      : new Uint8Array(bytes.length);
  out.set(bytes);
  return out;
}

// Float analog of createWaveformAutoGain().apply(): scale around 0 and clamp
// to [-1, 1], writing into a reusable output buffer.
function applyFloatWaveformGain(
  input: Float32Array,
  output: Float32Array | null,
  gain: number,
): Float32Array {
  const target =
    output?.length === input.length ? output : new Float32Array(input.length);
  const effectiveGain = Math.max(gain, 1);
  for (let i = 0; i < input.length; i += 1) {
    target[i] = clamp(input[i] * effectiveGain, -1, 1);
  }
  return target;
}

/**
 * Samples between worklet messages. A message summarises every analysis
 * window since the previous one, so this sets latency, not what gets seen:
 * one message per 1024 samples (~21 ms at 48 kHz) instead of 4096 brought a
 * kick to the main thread 31 ms after its onset instead of 54 (p95 39 vs
 * 88), for about 0.1 ms of main-thread time per message in desktop Chromium.
 */
const WORKLET_MESSAGE_SAMPLES = 1024;

/** Windows per worklet message for an analyser of `fftSize`. */
function resolveWorkletMessageEvery(fftSize: number): number {
  return Math.max(1, Math.round(WORKLET_MESSAGE_SAMPLES / fftSize));
}

export function resolveAdaptiveFftSize(
  sampleRate: number,
  requestedFftSize?: number,
): number {
  if (typeof requestedFftSize === 'number' && requestedFftSize > 0) {
    return requestedFftSize;
  }
  if (sampleRate >= 176_400) return 4096;
  if (sampleRate >= 88_200) return 2048;
  return 1024;
}

export class FrequencyAnalyser {
  frequencyBinCount: number;
  private frequencyData: Uint8Array;
  private previousFrequencyData: Uint8Array | null = null;
  private waveformData: Uint8Array;
  private frequencyDataL: Uint8Array | null = null;
  private frequencyDataR: Uint8Array | null = null;
  private waveformDataL: Uint8Array | null = null;
  private waveformDataR: Uint8Array | null = null;
  private timeDomainData: Float32Array;
  private rms = 0;
  private zeroCrossingRate = 0;
  private spectralFlux = 0;
  private spectralCrest = 1;
  private stereoBalance = 0;
  private stereoWidth = 0;
  private spectralFeatures: SpectralFeatureSnapshot | null = null;
  private spectralFrameCounter = 0;
  private readonly historySize = 64;
  private energyHistory: { bass: number[]; mid: number[]; treble: number[] } = {
    bass: new Array(this.historySize).fill(0),
    mid: new Array(this.historySize).fill(0),
    treble: new Array(this.historySize).fill(0),
  };
  private historyIndex = 0;
  private historyCount = 0;
  private readonly recycledFreqBuffers: ArrayBuffer[] = [];
  private readonly recycledWaveBuffers: ArrayBuffer[] = [];
  private readonly recycledTimeBuffers: ArrayBuffer[] = [];
  private readonly recycledTransfers: ArrayBuffer[] = [];
  private readonly sourceNode: MediaStreamAudioSourceNode;
  private readonly silentGain: GainNode;
  private workletNode?: AudioWorkletNode;
  private readonly analyserNode?: AnalyserNode;
  private readonly analyserNodeL?: AnalyserNode;
  private readonly analyserNodeR?: AnalyserNode;
  private readonly sampleRate: number;
  private dataVersion = 0;
  private energyVersion = -1;
  private cachedEnergy = { bass: 0, mid: 0, treble: 0 };
  private cachedEnergyAverages: {
    bass: number;
    mid: number;
    treble: number;
  } | null = null;
  private cachedTransientMetrics: FourBandTransientMetrics | null = null;
  private cachedBeatDetection: WorkletBeatDetection | null = null;
  private beatDetectionRead = true;
  private cachedHarmonicPercussive: HarmonicPercussiveLevels | null = null;
  private readonly waveformAgc = createWaveformAutoGain();
  private readonly interpolator: AudioReactivityInterpolator =
    createAudioReactivityInterpolator();
  private readonly interpolatorSample: AudioEnergySnapshot = {
    bass: 0,
    mid: 0,
    treble: 0,
    rms: 0,
  };
  private waveformGain = 1;
  private normalizedWaveform: Uint8Array | null = null;
  private normalizedWaveformL: Uint8Array | null = null;
  private normalizedWaveformR: Uint8Array | null = null;
  private waveformFloat: Float32Array | null = null;
  private waveformFloatL: Float32Array | null = null;
  private waveformFloatR: Float32Array | null = null;
  private timeDomainDataL: Float32Array | null = null;
  private timeDomainDataR: Float32Array | null = null;
  private byteScratch: Uint8Array | null = null;

  private constructor({
    sourceNode,
    workletNode,
    analyserNode,
    analyserNodeL,
    analyserNodeR,
    fftSize,
    silentGain,
    sampleRate,
  }: {
    sourceNode: MediaStreamAudioSourceNode;
    workletNode?: AudioWorkletNode;
    analyserNode?: AnalyserNode;
    analyserNodeL?: AnalyserNode;
    analyserNodeR?: AnalyserNode;
    fftSize: number;
    silentGain: GainNode;
    sampleRate: number;
  }) {
    this.sourceNode = sourceNode;
    this.workletNode = workletNode;
    this.analyserNode = analyserNode;
    this.analyserNodeL = analyserNodeL;
    this.analyserNodeR = analyserNodeR;
    this.sampleRate = sampleRate;
    this.frequencyBinCount = fftSize / 2;
    this.frequencyData = new Uint8Array(this.frequencyBinCount);
    this.waveformData = new Uint8Array(fftSize);
    this.waveformData.fill(128);
    this.timeDomainData = new Float32Array(fftSize);
    this.silentGain = silentGain;

    if (this.workletNode) {
      this.wireWorkletMessagePort(this.workletNode);
    }
  }

  private wireWorkletMessagePort(workletNode: AudioWorkletNode) {
    workletNode.port.onmessage = (event: MessageEvent) => {
      const {
        frequencyData,
        waveformData,
        frequencyDataL,
        frequencyDataR,
        waveformDataL,
        waveformDataR,
        rms,
        zeroCrossingRate,
        spectralFlux,
        spectralCrest,
        spectralCentroid,
        spectralFlatness,
        spectralRolloff,
        stereoBalance,
        stereoWidth,
        timeDomainData,
        energy,
        energyAverages,
        beatDetection,
        transientMetrics,
        harmonicPercussive,
      } = event.data ?? {};
      if (typeof rms === 'number') this.rms = rms;
      if (typeof zeroCrossingRate === 'number')
        this.zeroCrossingRate = zeroCrossingRate;
      if (typeof spectralFlux === 'number') this.spectralFlux = spectralFlux;
      if (typeof spectralCrest === 'number') this.spectralCrest = spectralCrest;
      if (
        typeof spectralCentroid === 'number' &&
        typeof spectralFlatness === 'number' &&
        typeof spectralRolloff === 'number'
      ) {
        this.spectralFeatures = {
          rms: typeof rms === 'number' ? rms : this.rms,
          spectralCentroid,
          spectralFlatness,
          spectralRolloff,
        };
      }
      if (typeof stereoBalance === 'number') this.stereoBalance = stereoBalance;
      if (typeof stereoWidth === 'number') this.stereoWidth = stereoWidth;
      if (frequencyData) {
        const nextFreq =
          frequencyData instanceof Uint8Array
            ? frequencyData
            : new Uint8Array(frequencyData);
        if (this.frequencyData.length !== nextFreq.length) {
          this.frequencyData = new Uint8Array(nextFreq.length);
          this.frequencyBinCount = nextFreq.length;
        }
        this.frequencyData.set(nextFreq);
        this.dataVersion += 1;
        if (energy && typeof energy.bass === 'number') {
          this.cachedEnergy = energy;
          this.energyVersion = this.dataVersion;
        } else {
          this.cachedEnergy = this.calculateMultiBandEnergy(this.frequencyData);
          this.energyVersion = this.dataVersion;
        }
        this.updateEnergyHistory(this.cachedEnergy);
        this.interpolatorSample.bass = this.cachedEnergy.bass;
        this.interpolatorSample.mid = this.cachedEnergy.mid;
        this.interpolatorSample.treble = this.cachedEnergy.treble;
        this.interpolatorSample.rms = this.rms;
        this.interpolator.pushSample(
          this.interpolatorSample,
          typeof performance !== 'undefined' ? performance.now() : Date.now(),
        );
      }
      if (energyAverages && typeof energyAverages.bass === 'number') {
        this.cachedEnergyAverages = energyAverages;
      }
      if (transientMetrics && typeof transientMetrics.subBassEnv === 'number') {
        this.cachedTransientMetrics = transientMetrics;
      }
      if (beatDetection && typeof beatDetection.beatIntensity === 'number') {
        // Messages can outpace frames (one per ~21 ms against a 30 fps
        // loop). A verdict no frame has read yet hands its beats on to the
        // next one, or a beat in it would be overwritten unseen.
        const unread = this.beatDetectionRead ? null : this.cachedBeatDetection;
        if (unread) {
          beatDetection.isBeat ||= unread.isBeat;
          beatDetection.beatBass ||= unread.beatBass;
          beatDetection.beatMid ||= unread.beatMid;
          beatDetection.beatTreble ||= unread.beatTreble;
        }
        this.cachedBeatDetection = beatDetection;
        this.beatDetectionRead = false;
      }
      if (
        harmonicPercussive &&
        typeof harmonicPercussive.percussive === 'number'
      ) {
        this.cachedHarmonicPercussive = harmonicPercussive;
      }
      if (waveformData) {
        const nextWave =
          waveformData instanceof Uint8Array
            ? waveformData
            : new Uint8Array(waveformData);
        if (this.waveformData.length !== nextWave.length) {
          this.waveformData = new Uint8Array(nextWave.length);
          this.waveformData.fill(128);
        }
        this.waveformData.set(nextWave);
      }
      // Copy, never keep a view: the payload's buffers are transferred back
      // to the worklet at the end of this handler, which detaches every view
      // over them (zero length, and reading one throws).
      if (frequencyDataL && frequencyDataR) {
        this.frequencyDataL = copyBytes(this.frequencyDataL, frequencyDataL);
        this.frequencyDataR = copyBytes(this.frequencyDataR, frequencyDataR);
      } else {
        this.frequencyDataL = null;
        this.frequencyDataR = null;
      }
      if (waveformDataL && waveformDataR) {
        this.waveformDataL = copyBytes(this.waveformDataL, waveformDataL);
        this.waveformDataR = copyBytes(this.waveformDataR, waveformDataR);
      } else {
        this.waveformDataL = null;
        this.waveformDataR = null;
      }
      if (timeDomainData) {
        const nextTimeDomain =
          timeDomainData instanceof Float32Array
            ? timeDomainData
            : new Float32Array(timeDomainData);
        if (this.timeDomainData.length !== nextTimeDomain.length) {
          this.timeDomainData = new Float32Array(nextTimeDomain.length);
        }
        this.timeDomainData.set(nextTimeDomain);
        this.updateSpectralFeatures();
      }
      if (typeof rms === 'number') {
        this.rms = rms;
      }

      this.recycledFreqBuffers.length = 0;
      this.recycledWaveBuffers.length = 0;
      this.recycledTimeBuffers.length = 0;
      this.recycledTransfers.length = 0;
      const returnFreq = this.recycledFreqBuffers;
      const returnWave = this.recycledWaveBuffers;
      const returnTime = this.recycledTimeBuffers;
      const transfers = this.recycledTransfers;

      const collect = (buf: unknown, list: ArrayBuffer[]) => {
        if (buf instanceof ArrayBuffer) {
          list.push(buf);
          transfers.push(buf);
        } else if (
          ArrayBuffer.isView(buf) &&
          buf.buffer instanceof ArrayBuffer
        ) {
          list.push(buf.buffer);
          transfers.push(buf.buffer);
        }
      };

      if (frequencyData) collect(frequencyData, returnFreq);
      if (frequencyDataR) collect(frequencyDataR, returnFreq);
      if (waveformData) collect(waveformData, returnWave);
      if (waveformDataR) collect(waveformDataR, returnWave);
      if (timeDomainData) collect(timeDomainData, returnTime);

      if (transfers.length > 0 && workletNode.port) {
        try {
          workletNode.port.postMessage(
            {
              type: 'recycle-buffers',
              freq: returnFreq,
              wave: returnWave,
              timeDomain: returnTime,
            },
            transfers,
          );
        } catch {
          // Silently fall back if port or environment does not support transfer
        }
      }
    };
  }

  public get engineType(): 'worklet' | 'analyser-node' {
    return this.workletNode ? 'worklet' : 'analyser-node';
  }

  public getInterpolatedEnergy(timeMs?: number): AudioEnergySnapshot {
    const nowMs =
      timeMs ??
      (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return this.interpolator.sample(nowMs);
  }

  public async tryUpgradeToWorklet(context: AudioContext): Promise<boolean> {
    if (this.workletNode || !context.audioWorklet?.addModule) {
      return false;
    }
    try {
      if (context.state === 'suspended') {
        await context.resume();
      }
      await context.audioWorklet.addModule(FREQUENCY_ANALYSER_PROCESSOR);
      const workletNode = new AudioWorkletNode(context, 'frequency-analyser', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: {
          fftSize: this.frequencyBinCount * 2,
          sampleRate: this.sampleRate,
          messageEvery: resolveWorkletMessageEvery(this.frequencyBinCount * 2),
        },
      });
      this.sourceNode.connect(workletNode);
      workletNode.connect(this.silentGain);
      this.wireWorkletMessagePort(workletNode);
      this.workletNode = workletNode;
      return true;
    } catch {
      return false;
    }
  }

  public attachAutomaticUpgradeListener(context: AudioContext): void {
    if (typeof window === 'undefined' || this.workletNode) return;
    const handler = () => {
      window.removeEventListener('pointerdown', handler);
      window.removeEventListener('keydown', handler);
      window.removeEventListener('touchstart', handler);
      void this.tryUpgradeToWorklet(context);
    };
    window.addEventListener('pointerdown', handler, {
      once: true,
      passive: true,
    });
    window.addEventListener('keydown', handler, { once: true, passive: true });
    window.addEventListener('touchstart', handler, {
      once: true,
      passive: true,
    });
  }

  static async create(
    context: AudioContext,
    stream: MediaStream,
    fftSize?: number,
    smoothingTimeConstant?: number,
    /** Which two input channels feed the visuals on a multichannel device. */
    channelPair?: [number, number],
  ): Promise<FrequencyAnalyser> {
    const sourceNode = context.createMediaStreamSource(stream);
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    const sampleRate =
      Number.isFinite(context.sampleRate) && context.sampleRate > 0
        ? context.sampleRate
        : DEFAULT_SAMPLE_RATE;
    const effectiveFftSize = resolveAdaptiveFftSize(sampleRate, fftSize);

    let workletNode: AudioWorkletNode | undefined;
    if (context.audioWorklet?.addModule) {
      try {
        // Ensure the AudioContext is running before registering the worklet.
        // Browsers suspend it until a user gesture has been processed, and
        // addModule() or the resulting node may fail silently if suspended.
        if (context.state === 'suspended') {
          await context.resume();
        }
        await context.audioWorklet.addModule(FREQUENCY_ANALYSER_PROCESSOR);
        workletNode = new AudioWorkletNode(context, 'frequency-analyser', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: {
            fftSize: effectiveFftSize,
            sampleRate,
            messageEvery: resolveWorkletMessageEvery(effectiveFftSize),
          },
        });
        sourceNode.connect(workletNode);
      } catch (error) {
        console.warn(
          'AudioWorklet failed, falling back to AnalyserNode',
          error,
        );
      }
    }

    const trackChannelCount = Math.max(
      1,
      ...(typeof stream.getAudioTracks === 'function'
        ? stream
            .getAudioTracks()
            .map((track) => track.getSettings().channelCount ?? 1)
        : [1]),
    );
    const hasStereoTrack = trackChannelCount >= 2;
    // Clamp the requested pair to what actually arrived, so asking for the
    // cue bus on a device that only has two channels degrades to the main
    // pair instead of connecting to a channel index that does not exist.
    const [requestedLeft, requestedRight] = channelPair ?? [0, 1];
    const leftChannel = Math.min(
      Math.max(0, requestedLeft),
      trackChannelCount - 1,
    );
    const rightChannel = Math.min(
      Math.max(0, requestedRight),
      trackChannelCount - 1,
    );
    let analyserNodeL: AnalyserNode | undefined;
    let analyserNodeR: AnalyserNode | undefined;
    const analyserNode = workletNode
      ? undefined
      : (() => {
          const node = context.createAnalyser();
          node.fftSize = effectiveFftSize;
          if (typeof smoothingTimeConstant === 'number') {
            node.smoothingTimeConstant = smoothingTimeConstant;
          }
          sourceNode.connect(node);

          if (hasStereoTrack) {
            const splitter = context.createChannelSplitter(trackChannelCount);
            analyserNodeL = context.createAnalyser();
            analyserNodeR = context.createAnalyser();
            analyserNodeL.fftSize = effectiveFftSize;
            analyserNodeR.fftSize = effectiveFftSize;
            if (typeof smoothingTimeConstant === 'number') {
              analyserNodeL.smoothingTimeConstant = smoothingTimeConstant;
              analyserNodeR.smoothingTimeConstant = smoothingTimeConstant;
            }
            sourceNode.connect(splitter);
            splitter.connect(analyserNodeL, leftChannel);
            splitter.connect(analyserNodeR, rightChannel);
          }

          return node;
        })();

    const audioNode = workletNode ?? analyserNode;
    if (!audioNode) throw new Error('No audio node available');
    audioNode.connect(silentGain);
    silentGain.connect(context.destination);

    // iOS Safari re-suspends the AudioContext across the awaits above (stream
    // acquisition, worklet addModule). Resume once more now that the graph is
    // fully wired, while we may still be inside the originating user gesture —
    // otherwise the mic is granted but no samples ever flow.
    if (context.state === 'suspended') {
      try {
        await context.resume();
      } catch (error) {
        console.warn('Failed to resume AudioContext after graph setup', error);
      }
    }

    const analyser = new FrequencyAnalyser({
      sourceNode,
      workletNode,
      analyserNode,
      analyserNodeL,
      analyserNodeR,
      fftSize: effectiveFftSize,
      silentGain,
      sampleRate,
    });

    if (!workletNode) {
      analyser.attachAutomaticUpgradeListener(context);
    }

    return analyser;
  }

  getFrequencyData() {
    // With a worklet the message port already keeps frequencyData,
    // timeDomainData, and the spectral snapshot fresh; running the analyser
    // path too (possible after an automatic upgrade, which keeps the
    // AnalyserNode alive) would duplicate the full time-domain read and the
    // main-thread Meyda FFT every frame.
    if (this.workletNode) {
      return this.frequencyData;
    }
    this.updateTimeDomainData();
    if (this.frequencyData.length > 0) {
      if (
        !this.previousFrequencyData ||
        this.previousFrequencyData.length !== this.frequencyData.length
      ) {
        this.previousFrequencyData = new Uint8Array(this.frequencyData.length);
      }
      this.previousFrequencyData.set(this.frequencyData);
    }
    if (this.analyserNode) {
      this.analyserNode.getByteFrequencyData(
        this.frequencyData as Uint8Array<ArrayBuffer>,
      );
      this.dataVersion += 1;
      this.updateSpectralFeatures();
    }

    return this.frequencyData;
  }

  getTransientMetrics(
    data?: Uint8Array,
    previousData?: Uint8Array,
  ): FourBandTransientMetrics {
    if (data) {
      return getFourBandTransientMetrics(data, previousData, this.sampleRate);
    }
    if (this.workletNode && this.cachedTransientMetrics) {
      return this.cachedTransientMetrics;
    }
    const current = this.getFrequencyData();
    return getFourBandTransientMetrics(
      current,
      this.previousFrequencyData ?? undefined,
      this.sampleRate,
    );
  }

  getWorkletBeatDetection(): WorkletBeatDetection | null {
    if (!this.workletNode) {
      return null;
    }
    this.beatDetectionRead = true;
    return this.cachedBeatDetection;
  }

  getHarmonicPercussiveLevels(): HarmonicPercussiveLevels | null {
    return this.workletNode ? this.cachedHarmonicPercussive : null;
  }

  getWaveformData() {
    if (this.analyserNode) {
      if (this.waveformData.length !== this.analyserNode.fftSize) {
        this.waveformData = new Uint8Array(this.analyserNode.fftSize);
        this.waveformData.fill(128);
      }
      this.analyserNode.getByteTimeDomainData(
        this.waveformData as Uint8Array<ArrayBuffer>,
      );
    }

    // Quiet sources (the demo track, soft microphones) park every byte near
    // 128, and presets draw that as a flat line. Normalize toward full scale
    // for the visualizer; the raw buffer stays untouched so the gain never
    // compounds across calls.
    this.waveformGain = this.waveformAgc.measure(this.waveformData);
    if (this.waveformGain <= 1) {
      return this.waveformData;
    }
    if (this.normalizedWaveform?.length !== this.waveformData.length) {
      this.normalizedWaveform = new Uint8Array(this.waveformData.length);
    }
    this.waveformAgc.apply(
      this.waveformData,
      this.normalizedWaveform,
      this.waveformGain,
    );
    return this.normalizedWaveform;
  }

  getZeroCrossingRate() {
    return this.zeroCrossingRate;
  }

  getSpectralFlux() {
    return this.spectralFlux;
  }

  getSpectralCrest() {
    return this.spectralCrest;
  }

  getStereoBalance() {
    return this.stereoBalance;
  }

  getStereoWidth() {
    return this.stereoWidth;
  }

  getFrequencyDataL() {
    if (this.analyserNodeL && this.analyserNodeR) {
      if (
        this.frequencyDataL?.length !== this.analyserNodeL.frequencyBinCount
      ) {
        this.frequencyDataL = new Uint8Array(
          this.analyserNodeL.frequencyBinCount,
        );
      }
      this.analyserNodeL.getByteFrequencyData(
        this.frequencyDataL as Uint8Array<ArrayBuffer>,
      );
    }

    return this.frequencyDataL;
  }

  getFrequencyDataR() {
    if (this.analyserNodeL && this.analyserNodeR) {
      if (
        this.frequencyDataR?.length !== this.analyserNodeR.frequencyBinCount
      ) {
        this.frequencyDataR = new Uint8Array(
          this.analyserNodeR.frequencyBinCount,
        );
      }
      this.analyserNodeR.getByteFrequencyData(
        this.frequencyDataR as Uint8Array<ArrayBuffer>,
      );
    }

    return this.frequencyDataR;
  }

  getWaveformDataL() {
    if (this.analyserNodeL && this.analyserNodeR) {
      if (this.waveformDataL?.length !== this.analyserNodeL.fftSize) {
        this.waveformDataL = new Uint8Array(this.analyserNodeL.fftSize);
        this.waveformDataL.fill(128);
      }
      this.analyserNodeL.getByteTimeDomainData(
        this.waveformDataL as Uint8Array<ArrayBuffer>,
      );
    }

    if (!this.waveformDataL || this.waveformGain <= 1) {
      return this.waveformDataL;
    }
    // Reuse the mono AGC gain so both channels scale identically.
    if (this.normalizedWaveformL?.length !== this.waveformDataL.length) {
      this.normalizedWaveformL = new Uint8Array(this.waveformDataL.length);
    }
    this.waveformAgc.apply(
      this.waveformDataL,
      this.normalizedWaveformL,
      this.waveformGain,
    );
    return this.normalizedWaveformL;
  }

  getWaveformDataR() {
    if (this.analyserNodeL && this.analyserNodeR) {
      if (this.waveformDataR?.length !== this.analyserNodeR.fftSize) {
        this.waveformDataR = new Uint8Array(this.analyserNodeR.fftSize);
        this.waveformDataR.fill(128);
      }
      this.analyserNodeR.getByteTimeDomainData(
        this.waveformDataR as Uint8Array<ArrayBuffer>,
      );
    }

    if (!this.waveformDataR || this.waveformGain <= 1) {
      return this.waveformDataR;
    }
    if (this.normalizedWaveformR?.length !== this.waveformDataR.length) {
      this.normalizedWaveformR = new Uint8Array(this.waveformDataR.length);
    }
    this.waveformAgc.apply(
      this.waveformDataR,
      this.normalizedWaveformR,
      this.waveformGain,
    );
    return this.normalizedWaveformR;
  }

  // Float PCM for the wave renderer: same signal as getWaveformData() but
  // without the byte quantization (visible as staircase steps once waves
  // draw at full fWaveScale amplitude). Applies the same AGC gain as the
  // byte getters, so callers must read this after getWaveformData() in a
  // frame — the runtime signal tracker already resolves in that order.
  getWaveformFloatData(): Float32Array | null {
    this.updateTimeDomainData();
    if (this.timeDomainData.length === 0) {
      return null;
    }
    this.waveformFloat = applyFloatWaveformGain(
      this.timeDomainData,
      this.waveformFloat,
      this.waveformGain,
    );
    return this.waveformFloat;
  }

  getWaveformFloatDataL(): Float32Array | null {
    const analyser = this.analyserNodeL;
    if (!analyser || typeof analyser.getFloatTimeDomainData !== 'function') {
      return null;
    }
    if (this.timeDomainDataL?.length !== analyser.fftSize) {
      this.timeDomainDataL = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(
      this.timeDomainDataL as Float32Array<ArrayBuffer>,
    );
    this.waveformFloatL = applyFloatWaveformGain(
      this.timeDomainDataL,
      this.waveformFloatL,
      this.waveformGain,
    );
    return this.waveformFloatL;
  }

  getWaveformFloatDataR(): Float32Array | null {
    const analyser = this.analyserNodeR;
    if (!analyser || typeof analyser.getFloatTimeDomainData !== 'function') {
      return null;
    }
    if (this.timeDomainDataR?.length !== analyser.fftSize) {
      this.timeDomainDataR = new Float32Array(analyser.fftSize);
    }
    analyser.getFloatTimeDomainData(
      this.timeDomainDataR as Float32Array<ArrayBuffer>,
    );
    this.waveformFloatR = applyFloatWaveformGain(
      this.timeDomainDataR,
      this.waveformFloatR,
      this.waveformGain,
    );
    return this.waveformFloatR;
  }

  getSpectralFeatures() {
    this.updateTimeDomainData();
    this.updateSpectralFeatures();
    return this.spectralFeatures;
  }

  getSampleRate() {
    return this.sampleRate;
  }

  private updateTimeDomainData() {
    if (!this.analyserNode) {
      return;
    }

    if (this.timeDomainData.length !== this.analyserNode.fftSize) {
      this.timeDomainData = new Float32Array(this.analyserNode.fftSize);
    }

    if (typeof this.analyserNode.getFloatTimeDomainData === 'function') {
      this.analyserNode.getFloatTimeDomainData(
        this.timeDomainData as Float32Array<ArrayBuffer>,
      );
      return;
    }

    if (typeof this.analyserNode.getByteTimeDomainData === 'function') {
      if (
        !this.byteScratch ||
        this.byteScratch.length !== this.timeDomainData.length
      ) {
        this.byteScratch = new Uint8Array(this.timeDomainData.length);
      }
      this.analyserNode.getByteTimeDomainData(
        this.byteScratch as Uint8Array<ArrayBuffer>,
      );
      for (let i = 0; i < this.byteScratch.length; i += 1) {
        this.timeDomainData[i] = (this.byteScratch[i] - 128) / 128;
      }
    }
  }

  private updateSpectralFeatures() {
    if (this.timeDomainData.length === 0) {
      return;
    }

    this.spectralFrameCounter = (this.spectralFrameCounter + 1) | 0;
    // Once a snapshot exists, refreshing it every fourth frame keeps the
    // spectral signals responsive without excessive overhead.
    if (this.spectralFeatures !== null && this.spectralFrameCounter % 4 !== 0) {
      return;
    }

    try {
      this.spectralFeatures = extractSpectralFeatures(
        this.timeDomainData,
        this.frequencyData,
        this.sampleRate,
        this.frequencyBinCount * 2,
      );
    } catch {
      // Ignore feature extraction failures and keep the last usable snapshot.
    }
  }

  private calculateMultiBandEnergy(data: Uint8Array) {
    return getFrequencyBandLevels(data, this.sampleRate);
  }

  private updateEnergyHistory(energy = this.getMultiBandEnergy()) {
    const { bass, mid, treble } = energy;
    this.energyHistory.bass[this.historyIndex] = bass;
    this.energyHistory.mid[this.historyIndex] = mid;
    this.energyHistory.treble[this.historyIndex] = treble;
    this.historyIndex = (this.historyIndex + 1) % this.historySize;
    this.historyCount = Math.min(this.historyCount + 1, this.historySize);
  }

  private computeArrayAverage(arr: number[]): number {
    if (this.historyCount === 0) return 0;
    let total = 0;
    for (let i = 0; i < this.historyCount; i += 1) {
      total += arr[i] ?? 0;
    }
    return total / this.historyCount;
  }

  getMultiBandEnergy(data?: Uint8Array) {
    if (data && data !== this.frequencyData) {
      return this.calculateMultiBandEnergy(data);
    }
    const resolvedData = data ?? this.getFrequencyData();
    if (this.energyVersion !== this.dataVersion) {
      this.cachedEnergy = this.calculateMultiBandEnergy(resolvedData);
      this.energyVersion = this.dataVersion;
    }
    return this.cachedEnergy;
  }

  getEnergyAverages() {
    if (this.workletNode && this.cachedEnergyAverages) {
      return this.cachedEnergyAverages;
    }
    return {
      bass: this.computeArrayAverage(this.energyHistory.bass),
      mid: this.computeArrayAverage(this.energyHistory.mid),
      treble: this.computeArrayAverage(this.energyHistory.treble),
    };
  }

  getRmsLevel() {
    return this.spectralFeatures?.rms ?? this.rms;
  }

  disconnect() {
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
    }
    if (this.analyserNode) {
      this.analyserNode.disconnect();
    }
    if (this.analyserNodeL) {
      this.analyserNodeL.disconnect();
    }
    if (this.analyserNodeR) {
      this.analyserNodeR.disconnect();
    }
    this.sourceNode.disconnect();
    this.silentGain.disconnect();
  }
}

export async function getMicrophonePermissionState(): Promise<
  PermissionState | undefined
> {
  const state = await queryMicrophonePermissionState();
  if (state === 'unsupported' || state === 'unknown') {
    return undefined;
  }
  return state;
}

import { acquireMicrophoneStream } from './audio-constants.ts';

export {
  acquireMicrophoneStream,
  buildMicrophoneConstraints,
  DEFAULT_MICROPHONE_CONSTRAINTS,
  describeInputProcessing,
  describeInputProcessingWarning,
  EXACT_MICROPHONE_CONSTRAINTS,
  type InputProcessingFlag,
} from './audio-constants.ts';

export class AudioAccessError extends Error {
  reason: AudioAccessReason;

  constructor(reason: AudioAccessReason, message: string) {
    super(message);
    this.name = 'AudioAccessError';
    this.reason = reason;
  }
}

/**
 * Maps a raw getUserMedia rejection (a DOMException) to an AudioAccessError
 * with an actionable message. Shared by every getUserMedia call site so a
 * denied/busy/missing microphone is always classified the same way,
 * regardless of whether the stream came from initAudio or a pooled stream.
 */
export function classifyAudioAccessError(error: unknown): AudioAccessError {
  if (error instanceof AudioAccessError) {
    return error;
  }

  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    ((error as Error).name === 'NotAllowedError' ||
      (error as Error).name === 'PermissionDeniedError')
  ) {
    return new AudioAccessError(
      'denied',
      'Microphone access was denied. If site permissions are allowed, check OS Privacy Settings (macOS Privacy & Security / Windows Privacy Settings).',
    );
  }

  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as Error).name === 'NotFoundError'
  ) {
    return new AudioAccessError(
      'unavailable',
      'No microphone found. Connect one and try again.',
    );
  }

  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    ((error as Error).name === 'NotReadableError' ||
      (error as Error).name === 'TrackStartError')
  ) {
    return new AudioAccessError(
      'unavailable',
      'Microphone hardware is in use by another application (for example, Zoom, Teams, or Discord). Please close other apps and try again.',
    );
  }

  return new AudioAccessError(
    'unavailable',
    'Microphone access is unavailable. Please check your device settings.',
  );
}

export type AudioInitOptions = {
  fftSize?: number;
  deviceId?: string;
  /**
   * Which two input channels drive the visuals, on an interface that carries
   * more than two. Defaults to the first pair. A DJ mixer's cue bus is
   * commonly channels 3/4, and previously there was no way to reach it —
   * everything past the first pair was inaccessible.
   */
  channelPair?: [number, number];
  smoothingTimeConstant?: number;
  camera?: Camera;
  positional?: boolean;
  object?: Object3D;
  constraints?: MediaStreamConstraints;
  stream?: MediaStream;
  fallbackToSynthetic?: boolean;
  preferSynthetic?: boolean;
  onCleanup?: (ctx: {
    analyser: FrequencyAnalyser;
    listener: AudioListener;
    audio: Audio | PositionalAudio;
    stream?: MediaStream;
  }) => void;
  /**
   * Invoked when the underlying stream's audio track ends unexpectedly
   * (mic permission revoked, device unplugged, tab/display share or
   * YouTube capture stopped from the browser's native UI). Not called for
   * intentional teardown via `cleanup()` — `MediaStreamTrack.stop()` does
   * not fire the browser's `ended` event.
   */
  onStreamEnded?: () => void;
  stopStreamOnCleanup?: boolean;
  closeContextOnCleanup?: boolean;
  monitorInput?: boolean;
};

const activeContexts = new Set<AudioContext>();
const activeStreams = new Set<MediaStream>();
const unmuteHandlerTracks = new WeakSet<MediaStreamTrack>();
const stateChangeHandlers = new WeakMap<AudioContext, () => void>();

let resumeOnVisibleInstalled = false;

/**
 * Whether the page has ever been interacted with.
 *
 * `true` when the browser cannot tell us: a false "tap for sound" on a
 * browser without this API would be worse than staying quiet, and every
 * engine that withholds audio this way implements it.
 */
function hasHadUserActivation(): boolean {
  const activation =
    typeof navigator === 'undefined' ? undefined : navigator.userActivation;
  return activation ? activation.hasBeenActive : true;
}

/**
 * Publish "audio is set up but silent, waiting for a gesture" so the UI can
 * say so. A gesture-gated context looks exactly like a working one from the
 * outside — the session is active, the analyser just returns zeros — and the
 * deep-link path deliberately starts audio without a click, so without this
 * the visitor gets silence with no explanation. See audio-gesture-gate.ts.
 *
 * Two signals, because a suspended context is only one of the two shapes this
 * takes. Measured in Chrome 2026-09-08 on the `?audio=demo` arrival: both
 * contexts report `state: 'running'` with `currentTime` advancing, and the
 * analyser still reads exactly zero until the first real click — after which
 * it reads 0.59 with nothing else changed. A gate watching only for
 * 'suspended' therefore reported "nothing is waiting" during precisely the
 * silence it exists to explain, and `SilentAudioNotice` stayed hidden.
 *
 * The activation check is deliberately not a substitute for the state check:
 * a context can also be suspended long after the visitor has interacted (a
 * backgrounded tab on mobile), which `hasBeenActive` would call fine.
 */
function isContextHeld(context: AudioContext) {
  // Safari on iPhone and iPad reports 'interrupted' after a call, Siri or an
  // alarm took the sound, and may leave it there. It is as silent as
  // 'suspended' and answers to the same resume().
  const state: string = context.state;
  return state === 'suspended' || state === 'interrupted';
}

function publishGestureGate() {
  if (activeContexts.size === 0) {
    reportAudioAwaitingGesture(false);
    return;
  }

  for (const context of activeContexts) {
    if (isContextHeld(context)) {
      reportAudioAwaitingGesture(true);
      return;
    }
  }

  reportAudioAwaitingGesture(!hasHadUserActivation());
}

function tryResumeAllActiveContexts() {
  for (const context of activeContexts) {
    if (isContextHeld(context)) {
      context.resume().catch((err) => {
        logger.log('Failed to resume AudioContext on user interaction:', err);
      });
    }
  }
}

const handleTrackUnmute = () => {
  logger.log('Microphone track unmuted; resuming active audio contexts.');
  tryResumeAllActiveContexts();
};

/**
 * Mobile browsers (iOS Safari, Android Chrome/Samsung Internet) suspend
 * AudioContexts until an explicit user gesture or when tab visibility changes.
 * Attempt to resume every registered context on visibility change or user tap.
 */
function installResumeOnVisible() {
  if (resumeOnVisibleInstalled) return;
  if (typeof document === 'undefined' || !document.addEventListener) return;
  resumeOnVisibleInstalled = true;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    tryResumeAllActiveContexts();
  });

  const handleUserGesture = () => {
    tryResumeAllActiveContexts();
    // `navigator.userActivation` fires no event of its own, so the gate has
    // to be re-published here; a context that was never suspended produces no
    // `statechange` to ride on, and the notice would outlive the silence.
    publishGestureGate();
  };

  document.addEventListener('pointerdown', handleUserGesture, {
    capture: true,
    passive: true,
  });
  document.addEventListener('touchstart', handleUserGesture, {
    capture: true,
    passive: true,
  });
  document.addEventListener('keydown', handleUserGesture, {
    capture: true,
    passive: true,
  });
}

// ── AudioContext / stream lifecycle ──────────────────────────────────
// The ordering invariants (no leak, permission-before-mount, generation
// race) are formalised in `audio-lifecycle.ts`. See that module and
// `packages/audio-reactive/tests/audio-lifecycle.test.ts` for the contract.

export function registerAudioContext(context: AudioContext) {
  activeContexts.add(context);
  installResumeOnVisible();

  // `statechange` rather than a poll: it covers every route out of suspended
  // — our own resume, the browser resuming on its own, and the context being
  // closed — so the notice cannot outlive the silence it describes.
  if (typeof context.addEventListener === 'function') {
    const handler = () => publishGestureGate();
    stateChangeHandlers.set(context, handler);
    context.addEventListener('statechange', handler);
  }
  publishGestureGate();
}

export function unregisterAudioContext(context: AudioContext) {
  activeContexts.delete(context);

  const handler = stateChangeHandlers.get(context);
  if (handler && typeof context.removeEventListener === 'function') {
    context.removeEventListener('statechange', handler);
    stateChangeHandlers.delete(context);
  }
  publishGestureGate();
}

export function registerMediaStream(stream: MediaStream) {
  activeStreams.add(stream);

  if (typeof stream.getAudioTracks === 'function') {
    for (const track of stream.getAudioTracks()) {
      track.onunmute = handleTrackUnmute;
      unmuteHandlerTracks.add(track);
    }
  }
}

export function unregisterMediaStream(stream: MediaStream) {
  activeStreams.delete(stream);

  if (typeof stream.getAudioTracks === 'function') {
    for (const track of stream.getAudioTracks()) {
      if (
        unmuteHandlerTracks.delete(track) &&
        track.onunmute === handleTrackUnmute
      ) {
        track.onunmute = null;
      }
    }
  }
}

export function stopAllAudioForBfcache() {
  for (const stream of activeStreams) {
    try {
      stream.getTracks().forEach((track) => track.stop());
    } catch (err) {
      logger.log(
        'Failed to stop active stream track during bfcache teardown:',
        err,
      );
    }
  }
  activeStreams.clear();

  for (const context of activeContexts) {
    try {
      if (context.state !== 'closed') {
        context.close();
      }
    } catch (err) {
      logger.log(
        'Failed to close active AudioContext during bfcache teardown:',
        err,
      );
    }
  }
  activeContexts.clear();

  if (cachedDemoAudio) {
    try {
      setHostAudioSink(null);
      cachedDemoAudio.teardown();
    } catch (err) {
      logger.log(
        'Failed to teardown cached demo audio during bfcache teardown:',
        err,
      );
    }
    cachedDemoAudio = null;
    cachedDemoUsers = 0;
  }
}

export function createSyntheticAudioStream({
  frequency = 220,
  type = 'sawtooth',
  gain = 0.12,
}: {
  frequency?: number;
  type?: OscillatorType;
  gain?: number;
} = {}) {
  const context = new AudioContext();
  registerAudioContext(context);

  const oscillator = context.createOscillator();
  oscillator.frequency.value = frequency;
  oscillator.type = type;

  const gainNode = context.createGain();
  gainNode.gain.value = gain;

  const destination = context.createMediaStreamDestination();
  registerMediaStream(destination.stream);

  oscillator.connect(gainNode);
  gainNode.connect(destination);

  oscillator.start();

  const resume = async () => {
    if (context.state === 'running') {
      return;
    }
    await context.resume();
  };

  const cleanup = () => {
    try {
      oscillator.stop();
    } catch (error) {
      console.error('Error stopping synthetic oscillator', error);
    }

    oscillator.disconnect();
    gainNode.disconnect();
    unregisterMediaStream(destination.stream);
    unregisterAudioContext(context);
    context.close();
  };

  return { stream: destination.stream, cleanup, resume };
}

/** Host frames stop counting this long after the last one, and the demo
 * track comes back, so a host that stops sending doesn't leave a frozen
 * spectrum on stage. */
const HOST_FRAME_STALE_MS = 600;
const HOST_FRAME_ATTACK_SECONDS = 0.015;
const HOST_FRAME_RELEASE_SECONDS = 0.12;
/** Per-band sine level at a full band; 32 of them at once sum well under
 * clipping before the demo bus's own gain. */
const HOST_BAND_GAIN = 0.09;
const HOST_BAND_COUNT = 32;
/** Log-spaced from 40 Hz to 16 kHz, the span a host's 32-band meter covers. */
const HOST_BAND_FREQUENCIES = Array.from(
  { length: HOST_BAND_COUNT },
  (_, i) => 40 * (16_000 / 40) ** (i / (HOST_BAND_COUNT - 1)),
);

let cachedDemoAudio: {
  stream: MediaStream;
  teardown: () => Promise<void> | void;
  resume: () => Promise<void>;
  applyHostFrame: (bands: readonly number[]) => HostAudioFrameOutcome;
} | null = null;
let cachedDemoUsers = 0;

function createProceduralDemoAudio() {
  const context = new AudioContext();
  registerAudioContext(context);

  const mainGain = context.createGain();
  mainGain.gain.value = 0.12;
  const destination = context.createMediaStreamDestination();
  registerMediaStream(destination.stream);
  mainGain.connect(destination);

  // The procedural music goes through its own bus so host frames (below) can
  // take its place without tearing the graph down.
  const musicBus = context.createGain();
  musicBus.gain.value = 1;
  musicBus.connect(mainGain);

  // ── Arpeggiator ──────────────────────────────────────────────
  // Cycles through notes of a chord at 8th-note tempo.
  // Each step retunes the oscillator and shapes with a quick envelope.
  const voice = context.createOscillator();
  voice.type = 'triangle';
  voice.frequency.value = 220;

  const voiceEnv = context.createGain();
  voiceEnv.gain.value = 0;
  voice.connect(voiceEnv);
  voiceEnv.connect(musicBus);

  const chord = [220, 277.2, 329.6, 440, 554.4]; // A3, C#4, E4, A4, C#5
  const bpm = 112;
  const stepMs = (60 / bpm) * 1000 * 0.5; // 8th notes
  const attackMs = 8;
  const releaseMs = 80;
  let stepIndex = 0;

  const scheduleStep = () => {
    const now = context.currentTime;
    const hz = chord[stepIndex % chord.length];
    voice.frequency.setValueAtTime(hz, now);
    voiceEnv.gain.cancelScheduledValues(now);
    voiceEnv.gain.setValueAtTime(0, now);
    voiceEnv.gain.linearRampToValueAtTime(0.55, now + attackMs / 1000);
    voiceEnv.gain.linearRampToValueAtTime(0, now + releaseMs / 1000);
    stepIndex += 1;
  };

  // The interval is created once below, after the drum-patched step exists —
  // starting one here just to clear and replace it churned a spare timer.
  let intervalId: ReturnType<typeof setInterval> | null = null;

  // ── Drums ─────────────────────────────────────────────────────
  // Kick on beats 1 & 3. Hi-hat on every 8th note.
  // Pre-built noise buffer for hats (reused per hit).
  const noiseBuffer = (() => {
    const len = context.sampleRate * 0.1;
    const buf = context.createBuffer(1, len, context.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    return buf;
  })();

  // Patch the scheduleStep to add drums.
  const originalSchedule = scheduleStep;
  const patchedStep = () => {
    // A suspended context (hidden tab, autoplay block) plays nothing, but
    // the throttled interval would still allocate 3-5 WebAudio nodes per
    // step. Skip until it runs again.
    if (context.state !== 'running') {
      return;
    }
    const now = context.currentTime;
    const beat = stepIndex; // snapshot before arp increments it

    originalSchedule();

    // Kick: sine with fast pitch drop on 1 and 3
    if (beat % 4 === 0 || beat % 4 === 2) {
      const kick = context.createOscillator();
      kick.type = 'sine';
      kick.frequency.setValueAtTime(120, now);
      kick.frequency.exponentialRampToValueAtTime(30, now + 0.08);
      const kickGain = context.createGain();
      kickGain.gain.setValueAtTime(0.45, now);
      kickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      kick.connect(kickGain);
      kickGain.connect(musicBus);
      kick.start(now);
      kick.stop(now + 0.2);
    }

    // Hi-hat: noise burst, short decay, on every step
    const hat = context.createBufferSource();
    hat.buffer = noiseBuffer;
    const hipass = context.createBiquadFilter();
    hipass.type = 'highpass';
    hipass.frequency.value = 8000;
    const hatGain = context.createGain();
    hatGain.gain.setValueAtTime(0.1, now);
    hatGain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    hat.connect(hipass);
    hipass.connect(hatGain);
    hatGain.connect(musicBus);
    hat.start(now);
    hat.stop(now + 0.08);
  };

  intervalId = setInterval(patchedStep, stepMs);

  // ── Sub drone ────────────────────────────────────────────────
  // A quiet 55 Hz sine anchors the low end so the visualizer's
  // bass band always has signal, even between arpeggiator notes.
  const sub = context.createOscillator();
  sub.type = 'sine';
  sub.frequency.value = 55;
  const subGain = context.createGain();
  subGain.gain.value = 0.18;
  sub.connect(subGain);
  subGain.connect(musicBus);

  voice.start();
  sub.start();

  // ── Host frames ──────────────────────────────────────────────
  // An embedding page that plays its own music can't hand that audio across
  // origins, but it can send its spectrum. Each band drives a sine at the
  // band's centre, so the analyser below measures the host's music rather
  // than the demo track, and every preset reacts the way it would to sound.
  let hostBank: { oscillator: OscillatorNode; gain: GainNode }[] | null = null;
  let hostStaleTimer: ReturnType<typeof setTimeout> | null = null;
  const releaseHostFrames = () => {
    hostStaleTimer = null;
    if (stopped) return;
    const now = context.currentTime;
    for (const band of hostBank ?? []) {
      band.gain.gain.setTargetAtTime(0, now, HOST_FRAME_RELEASE_SECONDS);
    }
    musicBus.gain.setTargetAtTime(1, now, HOST_FRAME_RELEASE_SECONDS);
  };
  const applyHostFrame = (bands: readonly number[]): HostAudioFrameOutcome => {
    if (stopped) return 'stopped';
    if (context.state !== 'running') {
      void context.resume().catch(() => {});
      return 'suspended';
    }
    if (!hostBank) {
      hostBank = HOST_BAND_FREQUENCIES.map((hz) => {
        const oscillator = context.createOscillator();
        oscillator.type = 'sine';
        oscillator.frequency.value = hz;
        const gain = context.createGain();
        gain.gain.value = 0;
        oscillator.connect(gain);
        gain.connect(mainGain);
        oscillator.start();
        return { oscillator, gain };
      });
    }
    const now = context.currentTime;
    musicBus.gain.setTargetAtTime(0, now, HOST_FRAME_ATTACK_SECONDS);
    const levels = resampleHostBands(bands, hostBank.length);
    for (let i = 0; i < hostBank.length; i += 1) {
      hostBank[i].gain.gain.setTargetAtTime(
        levels[i] * HOST_BAND_GAIN,
        now,
        HOST_FRAME_ATTACK_SECONDS,
      );
    }
    if (hostStaleTimer !== null) clearTimeout(hostStaleTimer);
    hostStaleTimer = setTimeout(releaseHostFrames, HOST_FRAME_STALE_MS);
    return 'fed';
  };

  // ── Teardown ─────────────────────────────────────────────────
  const resume = async () => {
    if (context.state === 'running') return;
    await context.resume();
  };

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (hostStaleTimer !== null) {
      clearTimeout(hostStaleTimer);
      hostStaleTimer = null;
    }
    try {
      voice.stop();
      sub.stop();
      for (const band of hostBank ?? []) band.oscillator.stop();
    } catch (err) {
      logger.log('Failed to stop demo audio oscillators:', err);
    }
  };

  const disconnect = async () => {
    stop();
    voice.disconnect();
    voiceEnv.disconnect();
    sub.disconnect();
    subGain.disconnect();
    for (const band of hostBank ?? []) {
      band.oscillator.disconnect();
      band.gain.disconnect();
    }
    hostBank = null;
    musicBus.disconnect();
    mainGain.disconnect();
    unregisterMediaStream(destination.stream);
    unregisterAudioContext(context);
    try {
      await context.close();
    } catch (err) {
      logger.log('Failed to close demo audio context during disconnect:', err);
    }
  };

  return {
    stream: destination.stream,
    teardown: disconnect,
    resume,
    applyHostFrame,
  };
}

export function getCachedDemoAudioStream() {
  if (!cachedDemoAudio) {
    cachedDemoAudio = createProceduralDemoAudio();
    setHostAudioSink(cachedDemoAudio.applyHostFrame);
  }

  cachedDemoUsers += 1;
  let released = false;

  return {
    stream: cachedDemoAudio.stream,
    resume: () => cachedDemoAudio?.resume() ?? Promise.resolve(),
    cleanup: async () => {
      if (released) return;
      released = true;
      cachedDemoUsers = Math.max(0, cachedDemoUsers - 1);
      if (cachedDemoUsers === 0 && cachedDemoAudio) {
        // Let go of the cache before the async close. A demo started again
        // while it closed was handed this stopped stream, then lost its own
        // cache entry when the close finished.
        const instance = cachedDemoAudio;
        cachedDemoAudio = null;
        setHostAudioSink(null);
        await instance.teardown();
      }
    },
  };
}

export async function initAudio(options: AudioInitOptions = {}) {
  const {
    fftSize = 1024,
    smoothingTimeConstant,
    camera,
    positional = false,
    object,
    constraints,
    stream,
    onCleanup,
    onStreamEnded,
    stopStreamOnCleanup = true,
    closeContextOnCleanup = true,
    monitorInput = false,
  } = options;

  const mockParams = getMockAudioParams();
  const mockAudioType = mockParams.type;
  let mockCleanup: (() => void | Promise<void>) | undefined;

  let listener: AudioListener | null = null;
  let resolvedStream: MediaStream | null = null;
  let ownsStream = false;
  let permissionState: PermissionState | undefined;

  if (!mockAudioType || stream) {
    if (typeof navigator === 'undefined') {
      throw new AudioAccessError(
        'unsupported',
        'Audio capture is not available in this environment.',
      );
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      const isHttpInsecure =
        typeof window !== 'undefined' && window.isSecureContext === false;
      const isAppBrowser = isInAppBrowser();
      const reasonMsg = isHttpInsecure
        ? 'Microphone access requires HTTPS or localhost. Non-secure HTTP addresses (for example, LAN IPs) block audio capture.'
        : isAppBrowser
          ? "In-app browsers (Instagram, TikTok, Twitter) may block microphone capture. Tap '…' and select 'Open in Safari/Chrome'."
          : 'This browser does not support microphone capture.';
      throw new AudioAccessError('unsupported', reasonMsg);
    }
  }

  try {
    const activeListener = new AudioListener();
    listener = activeListener;
    registerAudioContext(activeListener.context);
    if (activeListener.context.state === 'suspended') {
      await activeListener.context.resume();
    }
    if (camera) {
      camera.add(activeListener);
    }

    if (stream) {
      resolvedStream = stream;
    } else if (mockAudioType) {
      if (mockAudioType === 'demo') {
        const demo = getCachedDemoAudioStream();
        resolvedStream = demo.stream;
        mockCleanup = demo.cleanup;
        await demo.resume();
      } else {
        const type = ['sine', 'square', 'sawtooth', 'triangle'].includes(
          mockAudioType,
        )
          ? mockAudioType
          : 'sawtooth';
        const frequency = mockParams.frequency ?? 220;
        const synth = createSyntheticAudioStream({
          frequency,
          type: type as OscillatorType,
        });
        resolvedStream = synth.stream;
        mockCleanup = synth.cleanup;
        await synth.resume();
      }
      ownsStream = true;
      permissionState = 'granted';
    } else if (options.preferSynthetic) {
      // Use the procedural demo track (arpeggio + kick + sub drone), not a
      // bare oscillator: a constant sawtooth has a frozen spectrum, so every
      // band level and beat detector flatlines and presets stop reacting.
      const demo = getCachedDemoAudioStream();
      resolvedStream = demo.stream;
      mockCleanup = demo.cleanup;
      await demo.resume();
      ownsStream = true;
      permissionState = 'granted';
    } else {
      permissionState = await getMicrophonePermissionState();

      if (permissionState === 'denied') {
        if (options.fallbackToSynthetic) {
          const demo = getCachedDemoAudioStream();
          resolvedStream = demo.stream;
          mockCleanup = demo.cleanup;
          await demo.resume();
          ownsStream = true;
          permissionState = 'granted';
        } else {
          throw new AudioAccessError(
            'denied',
            'Microphone access is blocked. Allow microphone access in site settings and OS Privacy Settings (macOS Privacy & Security / Windows Privacy Settings).',
          );
        }
      } else {
        try {
          // A caller-supplied constraint set is taken literally; the default
          // path escalates the processing flags to `exact` and falls back.
          resolvedStream = constraints
            ? await navigator.mediaDevices.getUserMedia(constraints)
            : await acquireMicrophoneStream({ deviceId: options.deviceId });
          ownsStream = true;
          permissionState = permissionState ?? 'granted';
        } catch (error) {
          if (options.fallbackToSynthetic) {
            const demo = getCachedDemoAudioStream();
            resolvedStream = demo.stream;
            mockCleanup = demo.cleanup;
            await demo.resume();
            ownsStream = true;
            permissionState = 'granted';
          } else {
            throw error;
          }
        }
      }
    }

    const streamSource = resolvedStream;
    if (!streamSource) {
      throw new AudioAccessError(
        'unavailable',
        'Microphone access is unavailable. Please check your device settings.',
      );
    }
    registerMediaStream(streamSource);

    // Detect the stream dying out from under us (mic permission revoked,
    // device unplugged, tab/display share or YouTube capture stopped from
    // the browser's native chrome) so callers can recover instead of
    // silently animating on frozen/zero audio data forever. `stop()` does
    // not fire `ended`, so this only fires for unexpected termination.
    let cleanedUp = false;
    let streamEndedNotified = false;
    const audioTracks = streamSource.getAudioTracks?.() ?? [];
    const handleStreamTrackEnded = () => {
      if (cleanedUp || streamEndedNotified) return;
      streamEndedNotified = true;
      onStreamEnded?.();
    };
    for (const track of audioTracks) {
      track.addEventListener('ended', handleStreamTrackEnded);
    }

    const audio = positional
      ? new PositionalAudio(activeListener)
      : new Audio(activeListener);
    audio.setMediaStreamSource(streamSource);
    if (!monitorInput && 'setVolume' in audio) {
      (audio as Audio).setVolume(0);
    }
    if (positional && object) {
      object.add(audio);
    }
    const analyser = await FrequencyAnalyser.create(
      activeListener.context,
      streamSource,
      fftSize,
      smoothingTimeConstant,
      options.channelPair,
    );

    const cleanup = async () => {
      if (cleanedUp) return;
      cleanedUp = true;

      if (audio && 'stop' in audio && typeof audio.stop === 'function') {
        audio.stop();
      }

      if (
        audio &&
        'disconnect' in audio &&
        typeof audio.disconnect === 'function'
      ) {
        audio.disconnect();
      }

      analyser?.disconnect();

      if (streamSource) {
        for (const track of audioTracks) {
          track.removeEventListener('ended', handleStreamTrackEnded);
        }
        unregisterMediaStream(streamSource);
        if (stopStreamOnCleanup) {
          streamSource.getTracks().forEach((track) => track.stop());
        }
      }

      if (mockCleanup) {
        try {
          await mockCleanup();
        } catch (err) {
          logger.log('Failed to execute mockCleanup:', err);
        }
      }

      if (camera && 'remove' in camera && listener) {
        (camera as Camera & { remove?: (obj: Object3D) => void }).remove(
          listener,
        );
      }

      if (listener?.context) {
        unregisterAudioContext(listener.context);
        if (closeContextOnCleanup && listener.context.close) {
          listener.context.close();
        }
      }

      if (positional && object && 'remove' in object) {
        (object as Object3D & { remove?: (obj: Object3D) => void }).remove?.(
          audio,
        );
      }

      onCleanup?.({
        analyser,
        listener: activeListener,
        audio,
        stream: streamSource,
      });
    };

    const effectivePermissionState =
      permissionState ??
      (streamSource ? ('granted' as PermissionState) : undefined);

    return {
      analyser,
      listener: activeListener,
      audio,
      stream: streamSource,
      cleanup: cleanup as () => void | Promise<void>,
      permissionState: effectivePermissionState,
    };
  } catch (error) {
    console.error('Error accessing audio:', error);

    if (mockCleanup) {
      try {
        await mockCleanup();
      } catch (err) {
        logger.log(
          'Failed to execute mockCleanup during setup error handling:',
          err,
        );
      }
    }

    if (resolvedStream) {
      unregisterMediaStream(resolvedStream);
      if (ownsStream) {
        resolvedStream.getTracks().forEach((track) => track.stop());
      }
    }

    if (listener?.context) {
      unregisterAudioContext(listener.context);
      if (closeContextOnCleanup && listener.context.close) {
        listener.context.close();
      }
    }

    if (camera && 'remove' in camera && listener) {
      (camera as Camera & { remove?: (obj: Object3D) => void }).remove(
        listener,
      );
    }

    throw classifyAudioAccessError(error);
  }
}

export function getFrequencyData(analyser: FrequencyAnalyser) {
  return getFrequencyFrame(analyser).data;
}

/**
 * One fused pass over the analyser spectrum: copy the raw bins into a reused
 * per-analyser buffer while accumulating peak and sum, then stylize in place.
 * Returns the stylized data together with its mean so per-frame callers
 * (animation-loop) don't re-walk the array to compute the average again.
 */
export function getFrequencyFrame(analyser: FrequencyAnalyser): {
  data: Uint8Array;
  average: number;
} {
  const rawFrequencyData = analyser.getFrequencyData();
  const key = analyser as unknown as object;
  let stylized = stylizedFrequencyBuffers.get(key);
  if (!stylized || stylized.length !== rawFrequencyData.length) {
    stylized = new Uint8Array(rawFrequencyData.length);
    stylizedFrequencyBuffers.set(key, stylized);
  }

  let peak = 0;
  let sum = 0;
  for (let i = 0; i < rawFrequencyData.length; i += 1) {
    const value = rawFrequencyData[i] ?? 0;
    stylized[i] = value;
    if (value > peak) peak = value;
    sum += value;
  }

  const average = stylizeFrequencyDataInPlace(stylized, peak, sum);
  let result = frequencyFrameResults.get(key);
  if (!result) {
    result = { data: stylized, average };
    frequencyFrameResults.set(key, result);
  } else {
    result.data = stylized;
    result.average = average;
  }
  return result;
}

/**
 * Shape live frequency data into a more presentation-friendly curve.
 * This keeps subtle bins visible, gives bass-led tracks more body, and
 * preserves enough treble sparkle that most toys feel more musical.
 */
export function stylizeFrequencyData(data: Uint8Array): Uint8Array {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    const value = data[i] ?? 0;
    if (value > peak) peak = value;
    sum += value;
  }
  stylizeFrequencyDataInPlace(data, peak, sum);
  return data;
}

/**
 * Core of stylizeFrequencyData with the input peak/sum precomputed by the
 * caller (so getFrequencyFrame can fuse them into its copy loop). Mutates
 * `data` and returns the mean of the stylized output.
 */
function stylizeFrequencyDataInPlace(
  data: Uint8Array,
  peak: number,
  rawSum: number,
): number {
  const len = data.length;
  if (len === 0) return 0;

  if (peak === 0) {
    return 0;
  }

  const average = rawSum / len;
  const averageNormalized = average / 255;
  const activity = clamp((averageNormalized - 0.045) / 0.22, 0, 1);

  if (activity === 0 && peak < 26) {
    let outSum = 0;
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.max(0, Math.round((data[i] ?? 0) * 0.55));
      outSum += data[i];
    }
    return outSum / len;
  }

  const peakNormalization = clamp(160 / Math.max(72, peak), 0.96, 1.38);
  const lowLift = 1 + activity * (0.22 + (1 - averageNormalized) * 0.08);
  const midLift = 1 + activity * (0.12 + (1 - averageNormalized) * 0.05);
  const highLift = 1 + activity * (0.12 + averageNormalized * 0.08);

  let previousValue = data[0] ?? 0;
  let outSum = 0;
  for (let i = 0; i < len; i += 1) {
    const raw = (data[i] ?? 0) / 255;
    const ratio = len > 1 ? i / (len - 1) : 0;
    const curve = raw ** (0.96 - activity * 0.16);
    const bucketLift =
      ratio < 0.12
        ? lowLift + activity * (1 - ratio / 0.12) * 0.12
        : ratio < 0.56
          ? midLift
          : highLift + activity * Math.max(0, ratio - 0.72) * 0.24;
    const transientLift =
      i === 0
        ? 0
        : clamp(
            (raw - previousValue / 255) * (0.22 + activity * 0.33),
            0,
            0.12,
          );
    const shaped = clamp(
      curve * (1 + (peakNormalization - 1) * activity) * bucketLift,
      0,
      1,
    );
    const blendAmount = 0.12 + activity * 0.54;
    const blended =
      raw * (1 - blendAmount) + shaped * blendAmount + transientLift;

    data[i] = Math.round(clamp(blended, 0, 1) * 255);
    previousValue = data[i];
    outSum += previousValue;
  }

  return outSum / len;
}
