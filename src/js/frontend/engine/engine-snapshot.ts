import type { MilkdropShaderExecutionMode } from 'milkdrop-toolchain/src/shader-execution-mode.ts';
import type { ToyRuntimeInstance } from '../../core/toy-runtime.ts';
import type { VisualSessionState } from '../../core/visual-session.ts';
import type {
  MilkdropAppliedShaderExecution,
  MilkdropExperienceController,
  MilkdropExperienceSnapshot,
} from '../../milkdrop/runtime-types.ts';
import type { AudioSource } from '../contracts.ts';
import type { ExperienceConfigurationStatus } from './experience-configuration-player.ts';

// Named directly rather than re-derived through
// `ReturnType<typeof createMilkdropExperience>`: the shell depends on the
// engine's declared contract, not on whatever the factory happens to infer.
type ExperienceController = MilkdropExperienceController;

export type EngineSnapshot = {
  activePresetId: string | null;
  backend: 'webgl' | 'webgpu' | null;
  status: string | null;
  adaptiveQuality: MilkdropExperienceSnapshot['adaptiveQuality'] | null;
  catalogEntries: MilkdropExperienceSnapshot['catalogEntries'];
  sessionState: MilkdropExperienceSnapshot['sessionState'] | null;
  currentSource: string;
  runtimeReady: boolean;
  audioActive: boolean;
  audioSource: AudioSource | null;
  /**
   * The stage is holding its frame at the user's request (Space, the dock's
   * pause button). Everything stays mounted — preset, history, audio
   * session — which is what separates this from stopping audio, which
   * unmounts the engine and returns to the start page.
   */
  playbackPaused: boolean;
  audioEnergy: number;
  audioBass: number;
  audioMid: number;
  audioTreble: number;
  /**
   * Timestamp (`Date.now()`) of the most recent unexpected audio stream
   * termination (mic revoked, tab/display share or YouTube capture
   * stopped from the browser's native UI, device unplugged). `null` until
   * the first occurrence. Consumers should key off changes to this value
   * (not truthiness) since it never resets back to `null`.
   */
  audioEndedAt: number | null;
  /** Whole-number tempo of the playing audio, or null when the runtime's
   * beat clock has no confident read. Null is the honest answer for ambient
   * material and must render as "no tempo", never as the last number that
   * worked. */
  tempoBpm: number | null;
  /**
   * How the active preset's shader text reaches the screen on the active
   * backend: 'direct' is as authored, 'translated'/'unsupported' mean the
   * renderer is substituting a uniform-only approximation, 'none' means the
   * preset has no shader text. Null before a preset is compiled — "not known
   * yet", never "fine". See milkdrop/shader-execution-mode.ts.
   *
   * That is the compiler's verdict for the backend, not what the renderer
   * ran: routing (a rollout flag, the safe WebGPU path) can still drop a
   * 'direct' preset to the approximation or skip the feedback pass.
   */
  shaderExecution: MilkdropShaderExecutionMode | null;
  /**
   * What the renderer ran on the last presented frame: 'direct' (the
   * authored shader text), 'controls' (the uniform-only approximation) or
   * 'off' (no feedback pass). Null after every preset load until a frame has
   * been presented, and while the preset's programs are still compiling.
   */
  appliedShaderExecution: MilkdropAppliedShaderExecution | null;
  /** The newest editor edit is not in storage yet; see
   * MilkdropExperienceSnapshot.draftUnsaved. */
  draftUnsaved: boolean;
  autoplay: boolean;
  transitionMode: 'blend' | 'cut';
  blendDuration: number;
  /**
   * The autonomous visual session (`?driver=`), or null when the stage is
   * an ordinary audio or idle session. See core/visual-session.ts.
   */
  visualSession: VisualSessionState | null;
  /**
   * The experience configuration (#1790) loaded into the autonomous session:
   * waiting for its scene, playing, or refused with a reason. Null when
   * none is loaded.
   */
  experienceConfiguration: ExperienceConfigurationStatus | null;
  /**
   * Title of the reference experience on stage while an autonomous session
   * can save or share its configuration; null otherwise.
   */
  configurableScene: string | null;
};

export function createEmptyEngineSnapshot(): EngineSnapshot {
  return {
    activePresetId: null,
    backend: null,
    status: null,
    adaptiveQuality: null,
    catalogEntries: [],
    sessionState: null,
    currentSource: '',
    runtimeReady: false,
    audioActive: false,
    audioSource: null,
    playbackPaused: false,
    audioEnergy: 0,
    audioBass: 0,
    audioMid: 0,
    audioTreble: 0,
    audioEndedAt: null,
    tempoBpm: null,
    shaderExecution: null,
    appliedShaderExecution: null,
    draftUnsaved: false,
    autoplay: false,
    transitionMode: 'blend',
    blendDuration: 0.3,
    visualSession: null,
    experienceConfiguration: null,
    configurableScene: null,
  };
}

function shallowEqual(a: EngineSnapshot, b: EngineSnapshot): boolean {
  if (a === b) return true;
  return (
    a.activePresetId === b.activePresetId &&
    a.backend === b.backend &&
    a.status === b.status &&
    a.adaptiveQuality === b.adaptiveQuality &&
    a.catalogEntries === b.catalogEntries &&
    a.sessionState === b.sessionState &&
    a.currentSource === b.currentSource &&
    a.runtimeReady === b.runtimeReady &&
    a.audioActive === b.audioActive &&
    a.audioSource === b.audioSource &&
    a.playbackPaused === b.playbackPaused &&
    a.audioEnergy === b.audioEnergy &&
    a.audioBass === b.audioBass &&
    a.audioMid === b.audioMid &&
    a.audioTreble === b.audioTreble &&
    a.audioEndedAt === b.audioEndedAt &&
    a.tempoBpm === b.tempoBpm &&
    a.shaderExecution === b.shaderExecution &&
    a.appliedShaderExecution === b.appliedShaderExecution &&
    a.draftUnsaved === b.draftUnsaved &&
    a.autoplay === b.autoplay &&
    a.transitionMode === b.transitionMode &&
    a.blendDuration === b.blendDuration &&
    a.visualSession === b.visualSession &&
    a.experienceConfiguration === b.experienceConfiguration &&
    a.configurableScene === b.configurableScene
  );
}

export function buildEngineSnapshot({
  experience,
  runtime,
  audioActive,
  audioSource,
  playbackPaused = false,
  audioEndedAt,
  visualSession = null,
  experienceConfiguration = null,
  configurableScene = null,
  previousSnapshot,
}: {
  experience: ExperienceController | null;
  runtime: ToyRuntimeInstance | null;
  audioActive: boolean;
  audioSource: AudioSource | null;
  playbackPaused?: boolean;
  audioEndedAt?: number | null;
  visualSession?: VisualSessionState | null;
  experienceConfiguration?: ExperienceConfigurationStatus | null;
  configurableScene?: string | null;
  previousSnapshot?: EngineSnapshot | null;
}): EngineSnapshot {
  const snapshot = experience?.getStateSnapshot();
  const next: EngineSnapshot = {
    activePresetId: snapshot?.activePresetId ?? null,
    backend: snapshot?.backend ?? null,
    status: snapshot?.status ?? null,
    adaptiveQuality: snapshot?.adaptiveQuality ?? null,
    catalogEntries: snapshot?.catalogEntries ?? [],
    sessionState: snapshot?.sessionState ?? null,
    currentSource: snapshot?.sessionState?.source ?? '',
    runtimeReady: Boolean(runtime),
    audioActive,
    audioSource,
    playbackPaused,
    audioEnergy: snapshot?.audioEnergy ?? 0,
    audioBass: snapshot?.audioBass ?? 0,
    audioMid: snapshot?.audioMid ?? 0,
    audioTreble: snapshot?.audioTreble ?? 0,
    audioEndedAt: audioEndedAt ?? null,
    tempoBpm: snapshot?.tempoBpm ?? null,
    shaderExecution: snapshot?.shaderExecution ?? null,
    appliedShaderExecution: snapshot?.appliedShaderExecution ?? null,
    draftUnsaved: snapshot?.draftUnsaved ?? false,
    autoplay: snapshot?.autoplay ?? false,
    transitionMode: snapshot?.transitionMode ?? 'blend',
    blendDuration: snapshot?.blendDuration ?? 0.3,
    visualSession,
    experienceConfiguration,
    configurableScene,
  };
  if (previousSnapshot && shallowEqual(next, previousSnapshot)) {
    return previousSnapshot;
  }
  return next;
}
