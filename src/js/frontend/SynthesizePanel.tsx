/**
 * AI Synthesize Panel Component — provides prompt-to-preset generation, image-to-preset translation,
 * and tournament candidate evaluation with reactivity metrics and direct canvas stage updates.
 */

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import styles from '../../css/SynthesizePanel.module.css';
import { resolveOptionalApiUrl } from '../core/services/optional-api.ts';
import { readStored, writeStored } from '../core/state/browser-storage.ts';
import {
  type generatePreset,
  generatePresetFromImage,
  generatePresetTournament,
  type OnDeviceModelAvailability,
  onDeviceModelAvailability,
} from '../milkdrop/preset-generator.ts';
import { probePresetReactivity } from '../milkdrop/reactivity-probe.ts';
import { clearAiHistory, recordAiRun, useAiHistory } from './ai-history.ts';
import {
  AiContextChips,
  AiFailureCard,
  AiHistoryList,
  AiRunTrace,
  AiSuggestionChips,
  useAiSteps,
} from './ai-run-trace.tsx';
import { checkStageForNearBlack } from './generated-preset-visual-check.ts';
import { ParametricIdenticon } from './ParametricIdenticon.tsx';
import { useWorkspace } from './workspace-context.tsx';

function toFileList(milkSource: string) {
  const transfer = new DataTransfer();
  transfer.items.add(new File([milkSource], 'generated-preset.milk'));
  return transfer.files;
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the image file.'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIndex = result.indexOf(',');
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

const PALETTES = [
  { value: 'auto' as const, label: 'Auto-detect' },
  { value: 'bioluminescent' as const, label: 'Bioluminescent' },
  { value: 'cyberpunk' as const, label: 'Cyberpunk' },
  { value: 'cosmic' as const, label: 'Cosmic' },
];

const STARTER_PROMPTS = [
  'deep ocean with glowing jellyfish',
  'slow pulsing neon rings',
  'cosmic tunnel with bright stars',
  'rain on a neon window',
];

const FOLLOW_UP_PROMPTS = [
  'strong beat reaction',
  'add slow rotation',
  'more contrast',
  'warmer colors',
];

type Palette = (typeof PALETTES)[number]['value'];
type ProviderKind = 'hosted' | 'local' | 'openrouter' | 'on-device';

const viteEnv = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
const DEFAULT_PROVIDER: ProviderKind = viteEnv?.DEV ? 'local' : 'hosted';
const DEFAULT_LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';
/** Empty until Ollama answers /models; a guessed model name often is not installed. */
const DEFAULT_LOCAL_MODEL = '';
/** The old hard-coded default: migrate it to an installed model on discovery. */
const LEGACY_DEFAULT_LOCAL_MODEL = 'gemma4:e4b-32k';
const DEFAULT_OPENROUTER_MODEL = 'openai/gpt-4o-mini';
const LOCAL_MODEL_DISCOVERY_TIMEOUT_MS = 4000;

const SYNTH_SETTINGS_STORAGE_KEY = 'stims:synthesize-settings';

type StoredSynthesizeSettings = {
  palette: Palette;
  intensity: number;
  reactivity: number;
  provider: ProviderKind;
  localEndpoint: string;
  localModel: string;
  openrouterApiKey: string;
  openrouterModel: string;
};

function clampControl(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(2, Math.max(0, value))
    : fallback;
}

function storedString(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function hasStoredProviderChoice(): boolean {
  try {
    const raw = readStored(SYNTH_SETTINGS_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { provider?: unknown };
    return (
      parsed.provider === 'hosted' ||
      parsed.provider === 'local' ||
      parsed.provider === 'openrouter' ||
      parsed.provider === 'on-device'
    );
  } catch {
    return false;
  }
}

function localModelIds(payload: unknown): string[] {
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const ids: string[] = [];
  for (const entry of data) {
    const id = (entry as { id?: unknown })?.id;
    if (typeof id === 'string' && id.trim()) ids.push(id.trim());
  }
  return ids;
}

/**
 * Code-split load of the Clef Omni decision helpers. Module scope on
 * purpose: a dynamic `import()` expression inside a component makes React
 * Compiler skip that whole function, and this file's callbacks must stay
 * compilable. The chunks load exactly as lazily as before — only the import
 * expression moved.
 */
async function loadDecisionHelpers() {
  return Promise.all([
    import('./generated-preset-decision.ts'),
    import('../core/services/decision-client.ts'),
  ]);
}

function readStoredSynthesizeSettings(): StoredSynthesizeSettings {
  const defaults: StoredSynthesizeSettings = {
    palette: 'auto',
    intensity: 1.0,
    reactivity: 1.0,
    provider: DEFAULT_PROVIDER,
    localEndpoint: DEFAULT_LOCAL_ENDPOINT,
    localModel: DEFAULT_LOCAL_MODEL,
    openrouterApiKey: '',
    openrouterModel: DEFAULT_OPENROUTER_MODEL,
  };
  try {
    const raw = readStored(SYNTH_SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<StoredSynthesizeSettings>;
    return {
      palette:
        PALETTES.find((p) => p.value === parsed.palette)?.value ??
        defaults.palette,
      intensity: clampControl(parsed.intensity, defaults.intensity),
      reactivity: clampControl(parsed.reactivity, defaults.reactivity),
      provider:
        parsed.provider === 'hosted' ||
        parsed.provider === 'local' ||
        parsed.provider === 'openrouter' ||
        parsed.provider === 'on-device'
          ? parsed.provider
          : defaults.provider,
      localEndpoint: storedString(parsed.localEndpoint, defaults.localEndpoint),
      localModel: storedString(parsed.localModel, defaults.localModel),
      openrouterApiKey:
        typeof parsed.openrouterApiKey === 'string'
          ? parsed.openrouterApiKey
          : '',
      openrouterModel: storedString(
        parsed.openrouterModel,
        defaults.openrouterModel,
      ),
    };
  } catch {
    return defaults;
  }
}

/** Where a Generate press sends the description, in the words of the button's
 * outcome line. The provider sits in a collapsed section by default. */
function providerDestination(provider: ProviderKind) {
  return provider === 'local'
    ? 'Ollama on this computer'
    : provider === 'openrouter'
      ? 'OpenRouter'
      : provider === 'on-device'
        ? "Chrome's built-in model on this device"
        : "Stims's hosted AI model";
}

function providerStatus(provider: ProviderKind, offline: boolean) {
  if (provider === 'hosted' && offline) {
    return 'AI imports are paused while offline. Reconnect, or switch to local mode if Ollama is running on this device.';
  }
  return provider === 'local'
    ? 'Local mode sends this prompt directly to Ollama on your computer.'
    : provider === 'openrouter'
      ? 'Prompts and your key go to OpenRouter. The key stays in this browser and is never sent to Stims.'
      : provider === 'on-device'
        ? 'On-device mode runs Gemini Nano inside Chrome. The prompt stays on this device, and the first run downloads the model.'
        : 'Hosted mode uses the model service on the deployed Stims site.';
}

export function SynthesizePanel({ offline = false }: { offline?: boolean }) {
  const { engine, ui } = useWorkspace();
  const [stored] = useState(readStoredSynthesizeSettings);
  const [providerExplicit] = useState(hasStoredProviderChoice);
  const [providerTouched, setProviderTouched] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [palette, setPalette] = useState<Palette>(stored.palette);
  const [intensity, setIntensity] = useState(stored.intensity);
  const [reactivity, setReactivity] = useState(stored.reactivity);
  const [provider, setProvider] = useState<ProviderKind>(stored.provider);
  const [localEndpoint, setLocalEndpoint] = useState(stored.localEndpoint);
  const [localModel, setLocalModel] = useState(stored.localModel);
  const [openrouterApiKey, setOpenrouterApiKey] = useState(
    stored.openrouterApiKey,
  );
  const [openrouterModel, setOpenrouterModel] = useState(
    stored.openrouterModel,
  );
  const [generating, setGenerating] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewingVideo, setReviewingVideo] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    prompt: string;
    retry: 'generate' | 'picture' | 'video';
  } | null>(null);
  const reviewController = useRef<AbortController | null>(null);
  const generateControllerRef = useRef<AbortController | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const history = useAiHistory();
  const { steps, begin, step, end } = useAiSteps();
  const [isPending, startTransition] = useTransition();
  const isGenerating = generating || isPending || reviewing;
  /** Bumped by every generate, stop, restore and unmount, so a late answer
   * from an older run cannot touch the current one's state. */
  const generationRunRef = useRef(0);
  useEffect(
    () => () => {
      generationRunRef.current += 1;
      reviewController.current?.abort();
      reviewController.current = null;
      generateControllerRef.current?.abort();
      generateControllerRef.current = null;
    },
    [],
  );
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [canRegenerate, setCanRegenerate] = useState(false);
  const [status, setStatus] = useState(() =>
    providerStatus(stored.provider, offline),
  );
  // Null until Chrome answers; the option only appears where it can run.
  const [onDevice, setOnDevice] = useState<OnDeviceModelAvailability | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    void onDeviceModelAvailability().then((availability) => {
      if (!live) return;
      setOnDevice(availability);
      // Prefer the on-device model when the browser can run it and the
      // visitor has not chosen a provider or used a previously saved one.
      if (
        availability === 'available' &&
        !providerExplicit &&
        !providerTouched &&
        provider === stored.provider
      ) {
        setProvider('on-device');
        setStatus(providerStatus('on-device', offline));
      }
    });
    return () => {
      live = false;
    };
  }, [offline, provider, providerExplicit, providerTouched, stored.provider]);

  // Offline with no explicit provider choice: use the on-device model rather
  // than leaving the panel paused on the hosted destination.
  useEffect(() => {
    if (!offline || provider !== 'hosted') return;
    if (providerExplicit || providerTouched) return;
    if (onDevice !== 'available') return;
    setProvider('on-device');
    setStatus(providerStatus('on-device', offline));
  }, [offline, onDevice, provider, providerExplicit, providerTouched]);

  // Ask Ollama which models are installed instead of guessing a model name.
  useEffect(() => {
    if (provider !== 'local') return;
    const endpoint = localEndpoint.trim().replace(/\/+$/u, '');
    if (!endpoint) return;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => controller.abort(),
      LOCAL_MODEL_DISCOVERY_TIMEOUT_MS,
    );
    void fetch(`${endpoint}/models`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        window.clearTimeout(timer);
        if (controller.signal.aborted) return;
        const ids = localModelIds(payload);
        if (ids.length === 0) {
          if (!localModel.trim()) {
            setStatus(
              `No local model found at ${endpoint}. Start Ollama or enter a model name in Advanced.`,
            );
          }
          return;
        }
        setLocalModel((current) => {
          const trimmed = current.trim();
          if (!trimmed || trimmed === LEGACY_DEFAULT_LOCAL_MODEL) {
            return ids[0] ?? current;
          }
          return current;
        });
      })
      .catch(() => {
        window.clearTimeout(timer);
        if (controller.signal.aborted) return;
        if (!localModel.trim()) {
          setStatus(
            `Could not reach Ollama at ${endpoint}. Start it or enter a model name in Advanced.`,
          );
        }
      });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [localEndpoint, localModel, provider]);

  useEffect(() => {
    try {
      writeStored(
        SYNTH_SETTINGS_STORAGE_KEY,
        JSON.stringify({
          palette,
          intensity,
          reactivity,
          provider,
          localEndpoint,
          localModel,
          openrouterApiKey,
          openrouterModel,
        } satisfies StoredSynthesizeSettings),
      );
    } catch (err) {
      console.debug('Failed to persist synthesize settings:', err);
    }
  }, [
    palette,
    intensity,
    reactivity,
    provider,
    localEndpoint,
    localModel,
    openrouterApiKey,
    openrouterModel,
  ]);

  const handleProviderChange = useCallback(
    (next: ProviderKind) => {
      setProviderTouched(true);
      setProvider(next);
      // The image route only exists on the hosted deployment; drop a pending
      // image rather than silently ignoring it in local or OpenRouter mode.
      if (next !== 'hosted') {
        setImageFile(null);
      }
      setStatus(providerStatus(next, offline));
    },
    [offline],
  );

  const handleImageChange = useCallback((file: File | null) => {
    if (file && file.size > MAX_IMAGE_BYTES) {
      setImageFile(null);
      setStatus('Images must be 4 MB or smaller.');
      return;
    }
    setImageFile(file);
    if (file) {
      setStatus(
        'The hosted vision model will describe this image and generate a matching preset.',
      );
    }
  }, []);

  const handleGenerate = useCallback(async () => {
    const useImage = provider === 'hosted' && imageFile !== null;
    const promptText = prompt.trim();
    if (!useImage && !promptText) return;
    if (reviewing || reviewingVideo) return;
    if (provider === 'hosted' && offline) {
      setStatus(providerStatus(provider, offline));
      return;
    }
    const runId = generationRunRef.current + 1;
    generationRunRef.current = runId;
    generateControllerRef.current?.abort();
    const controller = new AbortController();
    generateControllerRef.current = controller;
    setGenerating(true);
    setCanRegenerate(false);
    setFailure(null);
    begin(
      useImage
        ? 'Describing the image with the hosted model'
        : `Writing candidate presets (${providerDestination(provider)})`,
    );
    let postLoadCheck: (() => Promise<void>) | null = null;
    setStatus(
      useImage
        ? 'Describing the image and generating with the hosted model…'
        : provider === 'local'
          ? `Generating with ${localModel.trim() || 'the local model'}…`
          : provider === 'openrouter'
            ? `Generating with ${openrouterModel.trim() || 'OpenRouter'}…`
            : provider === 'on-device'
              ? 'Generating on this device…'
              : 'Generating with the hosted model…',
    );
    try {
      // The prompt and control sliders steer both paths: as the generation
      // description for text mode, and as guidance layered onto the vision
      // model's description in image mode — attaching an image must not turn
      // the other inputs into no-ops.
      const description = [
        prompt.trim(),
        `Color palette: ${palette === 'auto' ? 'choose from the description' : palette}.`,
        `Visual intensity: ${intensity.toFixed(1)} on a 0 to 2 scale.`,
        `Beat reactivity: ${reactivity.toFixed(1)} on a 0 to 2 scale.`,
      ].join('\n');
      let compiled: Awaited<ReturnType<typeof generatePreset>>;
      if (useImage && imageFile) {
        compiled = await generatePresetFromImage(
          await fileToBase64(imageFile),
          { guidance: description, signal: controller.signal },
        );
      } else {
        // Tournament, not single-shot: several candidates are generated,
        // broken ones are salvaged or eliminated, and the most
        // audio-reactive survivor loads. One malformed model response no
        // longer surfaces as an error.
        const outcome = await generatePresetTournament(description, {
          provider:
            provider === 'local'
              ? {
                  kind: 'openai-compatible',
                  endpoint: localEndpoint.trim(),
                  model: localModel.trim(),
                }
              : provider === 'openrouter'
                ? {
                    kind: 'openrouter',
                    apiKey: openrouterApiKey.trim(),
                    model: openrouterModel.trim(),
                  }
                : provider === 'on-device'
                  ? {
                      kind: 'on-device',
                      onDownloadProgress: (fraction) => {
                        if (generationRunRef.current !== runId) return;
                        startTransition(() =>
                          setStatus(
                            `Downloading Chrome's on-device model… ${Math.round(fraction * 100)}%`,
                          ),
                        );
                      },
                    }
                  : { kind: 'hosted' },
          signal: controller.signal,
        });
        compiled = outcome.winner;
      }
      if (generationRunRef.current !== runId) return;
      if (controller.signal.aborted) {
        setStatus('Generation cancelled.');
        end('cancelled');
        setGenerating(false);
        return;
      }
      step('Loading on stage');
      // Quality gate: a generated preset that compiles but whose equations
      // ignore audio still loads, but with a visible label so the user can
      // regenerate instead of wondering why nothing moves to the beat.
      const probeResult = probePresetReactivity(compiled);
      await engine.importPresetFiles(toFileList(compiled.source.raw));
      if (generationRunRef.current !== runId) return;
      step('Checking the picture');
      recordAiRun({
        kind: 'generate',
        prompt: promptText || imageFile?.name || 'Reference image',
        provider: providerDestination(provider),
        summary: `Generated: ${compiled.title}`,
        status: 'done',
        source: compiled.source.raw,
      });
      if (probeResult.verdict === 'static') {
        end('done');
        startTransition(() => {
          setStatus(
            'Loaded, but this preset barely reacts to sound. Try generating again with wording like “strong beat reaction”.',
          );
          setCanRegenerate(true);
        });
      } else {
        // Second gate: a reactive preset can still render near-black
        // (over-driven decay, everything warped off-screen). The stage it
        // is already playing on is sampled for a couple of seconds; a
        // preset whose picture never lights up gets a low-confidence label
        // instead of silently looking broken. Run it after the generating
        // state clears so the button does not claim to be generating
        // while the preset is already playing.
        startTransition(() => {
          setStatus('Loaded. Checking the picture…');
        });
        postLoadCheck = async () => {
          const visualVerdict = await checkStageForNearBlack(
            ui.stageRef.current,
          );
          if (generationRunRef.current !== runId) return;
          end('done');
          startTransition(() => {
            if (visualVerdict === 'near-black') {
              setStatus(
                'Loaded, but the picture stays near black, so it may not have worked. Try generating again.',
              );
              setCanRegenerate(true);
            } else {
              ui.updatePanel(null);
            }
          });
        };
      }
    } catch (err) {
      if (generationRunRef.current !== runId) return;
      if (controller.signal.aborted) {
        setStatus('Generation cancelled.');
        end('cancelled');
      } else {
        const message = `Could not generate a preset: ${(err as Error).message}`;
        setStatus('');
        setFailure({ message, prompt: promptText, retry: 'generate' });
        end('failed');
        recordAiRun({
          kind: 'generate',
          prompt: promptText || imageFile?.name || 'Reference image',
          provider: providerDestination(provider),
          summary: message.slice(0, 120),
          status: 'failed',
        });
      }
    }
    // Cleanup after the catch rather than in a `finally` clause: React
    // Compiler cannot lower try/finally yet, and one unparsable function
    // skips the whole file. The catch swallows everything, so this runs on
    // both paths exactly as the finally did.
    if (generationRunRef.current !== runId) return;
    setGenerating(false);
    if (postLoadCheck) {
      void postLoadCheck();
    }
  }, [
    prompt,
    imageFile,
    intensity,
    reactivity,
    palette,
    provider,
    localEndpoint,
    localModel,
    openrouterApiKey,
    openrouterModel,
    engine,
    offline,
    ui,
    begin,
    step,
    end,
    reviewing,
    reviewingVideo,
  ]);

  const handleStop = useCallback(() => {
    const stoppedGeneration = generating;
    const stoppedCheck = reviewing || reviewingVideo;
    // Always bump: a late near-black verdict or a stop-then-retry run must
    // not write over whatever is on the stage now.
    generationRunRef.current += 1;
    generateControllerRef.current?.abort();
    reviewController.current?.abort();
    if (stoppedGeneration) {
      setGenerating(false);
      setStatus('Generation cancelled.');
      end('cancelled');
    }
    if (stoppedCheck) {
      setReviewing(false);
      setReviewingVideo(false);
      if (!stoppedGeneration) setStatus('Check cancelled.');
      end('cancelled');
    }
  }, [end, generating, reviewing, reviewingVideo]);

  const handlePictureCheck = useCallback(async () => {
    if (!prompt.trim() || offline || reviewing || reviewingVideo) return;
    reviewController.current?.abort();
    const controller = new AbortController();
    reviewController.current = controller;
    const revision = window.__stims_agent?.getPerformanceRevision();
    setFailure(null);
    setReviewing(true);
    begin('Capturing a still frame');
    setStatus('Checking a still frame against your description…');
    // The attempt runs as an inner function so its early returns end the
    // attempt instead of the handler: cleanup below must run on every path,
    // which a `finally` clause did before React Compiler made try/finally a
    // whole-file bailout. The dynamic imports stay inside the attempt —
    // the compiler skips that one function and compiles the rest of the file.
    const attempt = async () => {
      const [
        { captureDecisionImage, summarizePromptMatch },
        { requestDecision },
      ] = await loadDecisionHelpers();
      const image = await captureDecisionImage(
        ui.stageRef.current,
        controller.signal,
      );
      step('Asking the model to compare the frame');
      const result = await requestDecision(
        {
          task: 'prompt-match',
          state: { prompt: prompt.trim() },
          images: [image],
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (revision !== window.__stims_agent?.getPerformanceRevision()) {
        setStatus(
          'The visuals changed during the check. Check the frame again.',
        );
        end('cancelled');
        return;
      }
      const verdict = summarizePromptMatch(result);
      const message =
        verdict === 'match'
          ? 'The AI thinks this frame matches your description.'
          : verdict === 'mismatch'
            ? 'The frame appears to miss part of your description. Try a more specific prompt or generate again.'
            : 'The frame check was uncertain. Try a clearer description or check a later frame.';
      setStatus(message);
      setCanRegenerate(verdict !== 'match');
      end('done');
      recordAiRun({
        kind: 'review',
        prompt: prompt.trim(),
        provider: 'Clef (hosted model)',
        summary: message.slice(0, 120),
        status: 'done',
      });
    };
    try {
      await attempt();
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = `Frame check unavailable: ${error instanceof Error ? error.message : 'try again later'}`;
        setStatus('');
        setFailure({ message, prompt: prompt.trim(), retry: 'picture' });
        end('failed');
        recordAiRun({
          kind: 'review',
          prompt: prompt.trim(),
          provider: 'Clef (hosted model)',
          summary: message.slice(0, 120),
          status: 'failed',
        });
      }
    }
    if (!controller.signal.aborted) setReviewing(false);
  }, [
    begin,
    end,
    prompt,
    offline,
    reviewing,
    reviewingVideo,
    step,
    ui.stageRef,
  ]);

  const handleVideoCheck = useCallback(async () => {
    if (!prompt.trim() || offline || reviewing || reviewingVideo) return;
    reviewController.current?.abort();
    const controller = new AbortController();
    reviewController.current = controller;
    const revision = window.__stims_agent?.getPerformanceRevision();
    setFailure(null);
    setReviewingVideo(true);
    begin('Recording a short clip of the motion');
    setStatus('Recording a short clip of the motion…');
    // The attempt runs as an inner function so its early returns end the
    // attempt instead of the handler: cleanup below must run on every path,
    // which a `finally` clause did before React Compiler made try/finally a
    // whole-file bailout. The dynamic imports stay inside the attempt —
    // the compiler skips that one function and compiles the rest of the file.
    const attempt = async () => {
      const [
        { captureDecisionVideo, summarizePromptMatch },
        { requestDecision },
      ] = await loadDecisionHelpers();
      const video = await captureDecisionVideo(
        ui.stageRef.current,
        { durationMs: 1500 },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      step('Asking the model to compare the motion');
      setStatus('Checking the motion…');
      const result = await requestDecision(
        {
          task: 'prompt-match',
          state: { prompt: prompt.trim() },
          videos: [video],
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (revision !== window.__stims_agent?.getPerformanceRevision()) {
        setStatus(
          'The visuals changed during the check. Check the motion again.',
        );
        end('cancelled');
        return;
      }
      const verdict = summarizePromptMatch(result);
      const message =
        verdict === 'match'
          ? 'The AI thinks the motion matches your description.'
          : verdict === 'mismatch'
            ? 'The motion appears to miss part of your description. Try a more specific prompt or generate again.'
            : 'The motion check was uncertain. Try a clearer description or check again later.';
      setStatus(message);
      setCanRegenerate(verdict !== 'match');
      end('done');
      recordAiRun({
        kind: 'review',
        prompt: prompt.trim(),
        provider: 'Clef (hosted model)',
        summary: message.slice(0, 120),
        status: 'done',
      });
    };
    try {
      await attempt();
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = `Motion check unavailable: ${error instanceof Error ? error.message : 'try again later'}`;
        setStatus('');
        setFailure({ message, prompt: prompt.trim(), retry: 'video' });
        end('failed');
        recordAiRun({
          kind: 'review',
          prompt: prompt.trim(),
          provider: 'Clef (hosted model)',
          summary: message.slice(0, 120),
          status: 'failed',
        });
      }
    }
    if (!controller.signal.aborted) setReviewingVideo(false);
  }, [
    begin,
    end,
    prompt,
    offline,
    reviewing,
    reviewingVideo,
    step,
    ui.stageRef,
  ]);

  return (
    <section className={styles.panel}>
      {/* No heading of its own: the side panel is titled "Generate with AI". */}
      <div className={styles.header}>
        <ParametricIdenticon
          seed={prompt.trim() || 'model-generator'}
          filterPreset="liquid-warp"
          size={36}
          audioPeak={isGenerating ? 0.8 : 0.2}
          mood={palette === 'auto' ? 'psychedelic' : palette}
        />
        <p className={styles.intro}>
          Describe what you want to see. AI writes a new preset for you, and
          Stims checks that it works before it plays.
        </p>
      </div>

      <label className={styles.field}>
        <span className={styles.label}>Description</span>
        <textarea
          ref={promptRef}
          className={styles.textarea}
          placeholder="e.g., deep ocean with glowing jellyfish, slow pulsing neon rings"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (
              (e.metaKey || e.ctrlKey) &&
              e.key === 'Enter' &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void handleGenerate();
            }
          }}
          rows={3}
          disabled={isGenerating}
        />
      </label>

      {!prompt.trim() && !imageFile ? (
        <AiSuggestionChips
          label="Try"
          suggestions={STARTER_PROMPTS}
          onPick={(suggestion) => setPrompt(suggestion)}
        />
      ) : null}
      {prompt.trim() && !isGenerating ? (
        <AiSuggestionChips
          label="Follow up"
          suggestions={FOLLOW_UP_PROMPTS}
          onPick={(suggestion) =>
            setPrompt((current) =>
              current.trim() ? `${current.trim()}, ${suggestion}` : suggestion,
            )
          }
        />
      ) : null}

      {provider === 'hosted' ? (
        <label className={styles.field}>
          <span className={styles.label}>
            Reference image (optional{imageFile ? `: ${imageFile.name}` : ''})
          </span>
          <input
            className={styles.input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => handleImageChange(e.target.files?.[0] ?? null)}
            disabled={isGenerating}
          />
        </label>
      ) : null}

      <AiContextChips
        label="Sent with this request"
        items={[
          {
            id: 'provider',
            label: `Destination: ${providerDestination(provider)}`,
          },
          {
            id: 'palette',
            label: `Palette: ${
              PALETTES.find((p) => p.value === palette)?.label ?? palette
            }`,
          },
          { id: 'intensity', label: `Intensity ${intensity.toFixed(1)}` },
          {
            id: 'reactivity',
            label: `Beat reactivity ${reactivity.toFixed(1)}`,
          },
          ...(imageFile && provider === 'hosted'
            ? [
                {
                  id: 'image',
                  label: `Image: ${imageFile.name}`,
                  onRemove: () => handleImageChange(null),
                },
              ]
            : []),
        ]}
      />

      <details
        className="stims-shell__settings-advanced"
        open={provider !== 'hosted' || undefined}
      >
        <summary className="stims-shell__settings-summary">
          <span>Advanced</span>
          <span className="stims-shell__meta-copy">
            Hosted, local, or bring-your-own-key
          </span>
        </summary>
        <div className="stims-shell__settings-advanced-body">
          <fieldset className={styles.palettes} disabled={isGenerating}>
            <legend className={styles.label}>Model provider</legend>
            <div className={styles.paletteRow}>
              <label className={styles.palette}>
                <input
                  type="radio"
                  name="model-provider"
                  value="hosted"
                  checked={provider === 'hosted'}
                  onChange={() => handleProviderChange('hosted')}
                />
                <span>Hosted model</span>
              </label>
              <label className={styles.palette}>
                <input
                  type="radio"
                  name="model-provider"
                  value="local"
                  checked={provider === 'local'}
                  onChange={() => handleProviderChange('local')}
                />
                <span>Local Ollama</span>
              </label>
              <label className={styles.palette}>
                <input
                  type="radio"
                  name="model-provider"
                  value="openrouter"
                  checked={provider === 'openrouter'}
                  onChange={() => handleProviderChange('openrouter')}
                />
                <span>OpenRouter</span>
              </label>
              {(onDevice !== null && onDevice !== 'unavailable') ||
              provider === 'on-device' ? (
                <label className={styles.palette}>
                  <input
                    type="radio"
                    name="model-provider"
                    value="on-device"
                    checked={provider === 'on-device'}
                    onChange={() => handleProviderChange('on-device')}
                  />
                  <span>On this device</span>
                </label>
              ) : null}
            </div>
            <p className={styles.providerNote}>
              {provider === 'local'
                ? 'No API key is used. Direct requests are limited to loopback addresses; Ollama must allow this browser origin.'
                : provider === 'openrouter'
                  ? 'Prompts and your key go to OpenRouter. The key is sent straight from this browser to openrouter.ai and stored only in this browser.'
                  : provider === 'on-device'
                    ? 'Gemini Nano, built into desktop Chrome. Works offline once downloaded. Needs a GPU over 4 GB, or 16 GB of RAM.'
                    : 'Stims’s hosted model. If it is down, or this site has none set up, nothing is generated.'}
            </p>
          </fieldset>

          {provider === 'local' ? (
            <div className={styles.localSettings}>
              <label className={styles.field}>
                <span className={styles.label}>Local endpoint</span>
                <input
                  className={styles.input}
                  type="url"
                  value={localEndpoint}
                  onChange={(event) => setLocalEndpoint(event.target.value)}
                  disabled={isGenerating}
                  spellCheck={false}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Model</span>
                <input
                  className={styles.input}
                  type="text"
                  value={localModel}
                  onChange={(event) => setLocalModel(event.target.value)}
                  disabled={isGenerating}
                  spellCheck={false}
                />
              </label>
            </div>
          ) : null}

          {provider === 'openrouter' ? (
            <div className={styles.localSettings}>
              <label className={styles.field}>
                <span className={styles.label}>OpenRouter API key</span>
                <input
                  className={styles.input}
                  type="password"
                  value={openrouterApiKey}
                  onChange={(event) => setOpenrouterApiKey(event.target.value)}
                  disabled={isGenerating}
                  placeholder="sk-or-…"
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Model</span>
                <input
                  className={styles.input}
                  type="text"
                  value={openrouterModel}
                  onChange={(event) => setOpenrouterModel(event.target.value)}
                  disabled={isGenerating}
                  spellCheck={false}
                />
              </label>
              <p className={styles.providerNote}>
                Prompts and your key go to OpenRouter (openrouter.ai) directly
                from this browser.
              </p>
            </div>
          ) : null}
        </div>
      </details>

      <fieldset className={styles.palettes} disabled={isGenerating}>
        <legend className={styles.label}>Color palette</legend>
        <div className={styles.paletteRow}>
          {PALETTES.map((p) => (
            <label className={styles.palette} key={p.value}>
              <input
                type="radio"
                name="palette"
                value={p.value}
                checked={palette === p.value}
                onChange={() => setPalette(p.value)}
              />
              <span>{p.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className={styles.field}>
        <span className={styles.label}>Intensity: {intensity.toFixed(1)}</span>
        <input
          type="range"
          min="0"
          max="2"
          step="0.1"
          value={intensity}
          onChange={(e) => setIntensity(Number(e.target.value))}
          disabled={isGenerating}
          className={styles.slider}
        />
      </label>

      <label className={styles.field}>
        <span className={styles.label}>
          Beat reactivity: {reactivity.toFixed(1)}
        </span>
        <input
          type="range"
          min="0"
          max="2"
          step="0.1"
          value={reactivity}
          onChange={(e) => setReactivity(Number(e.target.value))}
          disabled={isGenerating}
          className={styles.slider}
        />
      </label>

      <details className="stims-shell__settings-advanced">
        <summary className="stims-shell__settings-summary">
          Check the result against your description
        </summary>
        <div className="stims-shell__settings-advanced-body">
          <p className={styles.intro}>
            Compare the stage with your description, from one still frame or a
            short clip of the motion. Either goes to a hosted AI model (Clef);
            no audio is sent.
          </p>
          <div className={styles.checkActions}>
            <button
              type="button"
              className={styles.generateButton}
              onClick={() => void handlePictureCheck()}
              disabled={
                isGenerating ||
                offline ||
                reviewingVideo ||
                !prompt.trim() ||
                !resolveOptionalApiUrl('/api/decide')
              }
            >
              {reviewing ? 'Checking frame…' : 'Check a still frame with AI'}
            </button>
            <button
              type="button"
              className={styles.generateButton}
              onClick={() => void handleVideoCheck()}
              disabled={
                isGenerating ||
                offline ||
                reviewing ||
                !prompt.trim() ||
                !resolveOptionalApiUrl('/api/decide')
              }
            >
              {reviewingVideo ? 'Checking motion…' : 'Check the motion with AI'}
            </button>
          </div>
          {!resolveOptionalApiUrl('/api/decide') ? (
            <p className={styles.intro}>
              These checks need the hosted AI service, which this site has not
              set up.
            </p>
          ) : null}
        </div>
      </details>

      <p className={styles.status} role="status" aria-live="polite">
        {status}
        {canRegenerate && !isGenerating ? (
          <>
            {' '}
            <button
              type="button"
              className={styles.regenerateButton}
              title="Generates a new preset, adds it to your library and plays it"
              onClick={() => void handleGenerate()}
            >
              Generate another
            </button>
          </>
        ) : null}
      </p>

      <AiRunTrace steps={steps} />

      {failure && !isGenerating ? (
        <AiFailureCard
          message={failure.message}
          prompt={failure.prompt}
          onRetry={() => {
            if (failure.retry === 'picture') void handlePictureCheck();
            else if (failure.retry === 'video') void handleVideoCheck();
            else void handleGenerate();
          }}
          onEdit={() => promptRef.current?.focus()}
        />
      ) : null}

      <button
        type="button"
        className={styles.generateButton}
        disabled={
          isGenerating ||
          reviewingVideo ||
          (!prompt.trim() && !(provider === 'hosted' && imageFile)) ||
          (provider === 'hosted' && offline) ||
          (provider === 'local' &&
            (!localEndpoint.trim() || !localModel.trim())) ||
          (provider === 'openrouter' &&
            (!openrouterApiKey.trim() || !openrouterModel.trim()))
        }
        onClick={() => void handleGenerate()}
      >
        {isGenerating ? 'Generating…' : 'Generate and play'}
      </button>
      {isGenerating || reviewing || reviewingVideo ? (
        <button type="button" className="stims-ai-btn" onClick={handleStop}>
          Stop
        </button>
      ) : null}
      {/* Every press adds a library entry and swaps the stage; the provider
          choice lives in a section that starts collapsed. */}
      <p className={styles.intro}>
        Sends your description to {providerDestination(provider)}. The new
        preset is added to your library and replaces the one playing.
      </p>

      <AiHistoryList
        entries={history}
        onRestore={(entry) => {
          if (!entry.source) return;
          handleStop();
          setFailure(null);
          void engine.importPresetFiles(toFileList(entry.source));
          setStatus('Restored a previous generation to the stage.');
        }}
        onClear={clearAiHistory}
      />
    </section>
  );
}
