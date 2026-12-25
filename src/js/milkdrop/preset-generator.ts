/**
 * Preset Generator Service — orchestrates text-prompt-to-preset compilation, image-guided synthesis,
 * tournament candidate evaluation, and offline algorithmic template generation.
 */

import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { buildGeneratePrompt } from './preset-prompt.ts';
import {
  probePresetReactivityIsolated,
  type ReactivityProbeResult,
  type ReactivityProbeTiming,
} from './reactivity-probe.ts';
import {
  countEquationLines,
  type SalvagedLine,
  salvageCompileMilkdropPreset,
} from './salvage-compile.ts';
import type { MilkdropCompiledPreset } from './types.ts';

export type PresetGenerationProvider =
  | {
      kind: 'hosted';
      endpoint?: string;
      model?: string;
    }
  | {
      kind: 'openai-compatible';
      endpoint: string;
      model: string;
    }
  | {
      kind: 'openrouter';
      apiKey: string;
      model: string;
    }
  | {
      /** Chrome's built-in Gemini Nano: the prompt never leaves the device. */
      kind: 'on-device';
      /** The first run downloads the model; reports 0–1 while it does. */
      onDownloadProgress?: (fraction: number) => void;
    };

export type GeneratePresetOptions = {
  complexity?: 'simple' | 'moderate' | 'complex';
  apiEndpoint?: string;
  model?: string;
  provider?: PresetGenerationProvider;
  fallbackToTemplate?: boolean;
  /** Aborts the in-flight provider requests when the person presses Stop. */
  signal?: AbortSignal;
};

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Cancelled');
  error.name = 'AbortError';
  throw error;
}

type HostedGenerationResponse = {
  milkSource?: string;
  title?: string;
};

type OpenAiGenerationResponse = {
  choices?: Array<{ message?: { content?: string } }>;
};

function extractMilkSource(content: string) {
  const cleaned = content.replace(/```(?:milkdrop|ini|text)?\s*/giu, '').trim();
  const presetStart = cleaned.indexOf('[preset00]');
  if (presetStart < 0) {
    throw new Error('The model response did not contain a [preset00] section.');
  }
  return cleaned.slice(presetStart).trim();
}

function getLoopbackChatEndpoint(endpoint: string) {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('The local model endpoint must be a valid URL.');
  }

  const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
  if (!loopbackHosts.has(url.hostname)) {
    throw new Error(
      'Direct model requests are restricted to a loopback endpoint so prompts and credentials cannot be sent to an arbitrary host.',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The local model endpoint must use HTTP or HTTPS.');
  }

  url.pathname = `${url.pathname.replace(/\/$/u, '')}/chat/completions`;
  return url.href;
}

/**
 * Named remote chat providers a user can explicitly opt into. This allowlist
 * is deliberately separate from the loopback rule above: the generic
 * `openai-compatible` kind stays restricted to loopback hosts so prompts and
 * credentials can never be sent to an arbitrary host, while each entry here
 * is a specific service the user consents to by name. The browser sends the
 * API key straight to the named host in the Authorization header — it must
 * never transit a Stims Worker endpoint.
 */
const REMOTE_CHAT_COMPLETIONS_ALLOWLIST = {
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
} as const;

/** The system and user turns every chat provider is sent. */
function generationMessages(
  description: string,
  options: GeneratePresetOptions,
): [{ role: 'system'; content: string }, { role: 'user'; content: string }] {
  return [
    {
      role: 'system',
      content: buildGeneratePrompt(
        description,
        options.complexity || 'moderate',
      ),
    },
    {
      role: 'user',
      content: `Generate a MilkDrop preset that: ${description}`,
    },
  ];
}

async function responseError(response: Response) {
  const body = await response.text();
  try {
    const parsed = JSON.parse(body) as { error?: string };
    return parsed.error || body;
  } catch {
    return body;
  }
}

async function requestHostedPreset(
  description: string,
  options: GeneratePresetOptions,
  provider: Extract<PresetGenerationProvider, { kind: 'hosted' }>,
) {
  const endpoint =
    provider.endpoint || options.apiEndpoint || '/api/generate-preset';
  let response: Response;
  throwIfAborted(options.signal);
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description,
        complexity: options.complexity || 'moderate',
        model: provider.model || options.model,
      }),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error(
      'The hosted model could not be reached. Try again later or select Local Ollama.',
    );
  }

  if (!response.ok) {
    const detail = await responseError(response);
    // 404/501/503 usually mean this deployment's preset-generation endpoint
    // or AI binding was never set up, not that the model is temporarily
    // down — self-hosters get a generic "unavailable" otherwise and have no
    // way to tell a deploy-time config gap from a real outage.
    const configHint =
      response.status === 404
        ? ' This deployment may not have the preset-generation endpoint configured.'
        : response.status === 501 || response.status === 503
          ? ' This deployment may be missing its AI model configuration.'
          : '';
    throw new Error(
      `Hosted model unavailable (${response.status})${detail ? `: ${detail}` : '.'}${configHint}`,
    );
  }

  const data = (await response.json()) as HostedGenerationResponse;
  if (!data.milkSource) {
    throw new Error('The hosted model returned no preset source.');
  }
  return extractMilkSource(data.milkSource);
}

async function requestOpenAiCompatiblePreset(
  description: string,
  options: GeneratePresetOptions,
  provider: Extract<PresetGenerationProvider, { kind: 'openai-compatible' }>,
) {
  const endpoint = getLoopbackChatEndpoint(provider.endpoint);
  let response: Response;
  throwIfAborted(options.signal);
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: provider.model,
        messages: generationMessages(description, options),
        stream: false,
      }),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error(
      `Could not reach the local model at ${endpoint}. Start Ollama and allow this browser origin with OLLAMA_ORIGINS.`,
    );
  }

  if (!response.ok) {
    const detail = await responseError(response);
    throw new Error(
      `Local model unavailable (${response.status})${detail ? `: ${detail}` : '.'}`,
    );
  }

  const data = (await response.json()) as OpenAiGenerationResponse;
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('The local model returned no preset source.');
  }
  return extractMilkSource(content);
}

async function requestOpenRouterPreset(
  description: string,
  options: GeneratePresetOptions,
  provider: Extract<PresetGenerationProvider, { kind: 'openrouter' }>,
) {
  const endpoint = REMOTE_CHAT_COMPLETIONS_ALLOWLIST.openrouter;
  let response: Response;
  throwIfAborted(options.signal);
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.model,
        messages: generationMessages(description, options),
        stream: false,
      }),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error(
      'OpenRouter could not be reached. Check your connection and try again.',
    );
  }

  if (!response.ok) {
    const detail = await responseError(response);
    // 401/403 from OpenRouter mean the key, not the network; a bare status
    // leaves the user guessing which of the two to fix.
    const keyHint =
      response.status === 401 || response.status === 403
        ? ' Check the OpenRouter API key in the panel.'
        : '';
    throw new Error(
      `OpenRouter request failed (${response.status})${detail ? `: ${detail}` : '.'}${keyHint}`,
    );
  }

  const data = (await response.json()) as OpenAiGenerationResponse;
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('OpenRouter returned no preset source.');
  }
  return extractMilkSource(content);
}

/**
 * Chrome's Prompt API (`LanguageModel`, on the web since Chrome 148, desktop
 * only). Typed here because the DOM typings do not declare it yet.
 */
export type OnDeviceModelAvailability =
  | 'unavailable'
  | 'downloadable'
  | 'downloading'
  | 'available';
type OnDeviceSession = {
  prompt(input: string): Promise<string>;
  destroy(): void;
};
type OnDeviceModelApi = {
  availability(
    options: typeof ON_DEVICE_IO,
  ): Promise<OnDeviceModelAvailability>;
  create(
    options: typeof ON_DEVICE_IO & {
      initialPrompts: Array<{ role: 'system'; content: string }>;
      monitor?: (monitor: EventTarget) => void;
    },
  ): Promise<OnDeviceSession>;
};
/** Passed to both calls, as the API requires: English text in and out. */
const ON_DEVICE_IO = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
} as const;

function onDeviceModelApi(): OnDeviceModelApi | null {
  const api = (globalThis as { LanguageModel?: Partial<OnDeviceModelApi> })
    .LanguageModel;
  return typeof api?.availability === 'function' &&
    typeof api.create === 'function'
    ? (api as OnDeviceModelApi)
    : null;
}

/**
 * Whether this browser can generate on the device. Asking never starts the
 * model download; only a generation does.
 */
export async function onDeviceModelAvailability(): Promise<OnDeviceModelAvailability> {
  const api = onDeviceModelApi();
  if (!api) return 'unavailable';
  try {
    return await api.availability(ON_DEVICE_IO);
  } catch {
    return 'unavailable';
  }
}

async function requestOnDevicePreset(
  description: string,
  options: GeneratePresetOptions,
  provider: Extract<PresetGenerationProvider, { kind: 'on-device' }>,
) {
  throwIfAborted(options.signal);
  const api = onDeviceModelApi();
  if (!api || (await onDeviceModelAvailability()) === 'unavailable') {
    throw new Error(
      "This browser can't run Chrome's on-device model. It needs desktop Chrome 148 or later with a GPU over 4 GB, or 16 GB of RAM.",
    );
  }
  throwIfAborted(options.signal);
  const [system, user] = generationMessages(description, options);
  const session = await api.create({
    ...ON_DEVICE_IO,
    initialPrompts: [system],
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', (event) => {
        const loaded = (event as Event & { loaded?: unknown }).loaded;
        if (typeof loaded === 'number') provider.onDownloadProgress?.(loaded);
      });
    },
  });
  try {
    const content = (await session.prompt(user.content)).trim();
    throwIfAborted(options.signal);
    if (!content) {
      throw new Error('The on-device model returned no preset source.');
    }
    return extractMilkSource(content);
  } finally {
    session.destroy();
  }
}

/**
 * Request raw `.milk` source for one prompt from any provider, without
 * compiling it. The Generate flow compiles inside `generatePreset`; the
 * generation bench needs the raw source so it can score the model's actual
 * output against the real compiler.
 */
export async function requestPresetFromProvider(
  description: string,
  options: GeneratePresetOptions,
  provider: PresetGenerationProvider,
) {
  switch (provider.kind) {
    case 'openai-compatible':
      return requestOpenAiCompatiblePreset(description, options, provider);
    case 'openrouter':
      return requestOpenRouterPreset(description, options, provider);
    case 'on-device':
      return requestOnDevicePreset(description, options, provider);
    default:
      return requestHostedPreset(description, options, provider);
  }
}

export async function generatePreset(
  description: string,
  options: GeneratePresetOptions = {},
): Promise<MilkdropCompiledPreset> {
  const provider = options.provider ?? {
    kind: 'hosted' as const,
    endpoint: options.apiEndpoint,
    model: options.model,
  };
  let milkSource: string;
  let usedFallback = false;
  try {
    milkSource = await requestPresetFromProvider(
      description,
      options,
      provider,
    );
  } catch (error) {
    if (options.fallbackToTemplate) {
      const { synthesizeEELPreset, synthesizedPresetToMilkSource } =
        await import('./ai-preset-synthesizer.ts');
      const synthesized = synthesizeEELPreset({ prompt: description });
      milkSource = synthesizedPresetToMilkSource(synthesized);
      usedFallback = true;
    } else {
      throw error;
    }
  }

  const salvaged = salvageCompileMilkdropPreset(milkSource, {
    id: usedFallback ? `ai-fallback-${Date.now()}` : `ai-${Date.now()}`,
    title: usedFallback
      ? `AI (fallback): ${description}`
      : `AI: ${description}`,
    origin: 'generated',
  });

  if (!salvaged) {
    if (options.fallbackToTemplate) {
      const { synthesizeEELPreset, synthesizedPresetToMilkSource } =
        await import('./ai-preset-synthesizer.ts');
      const synthesized = synthesizeEELPreset({ prompt: description });
      const fallbackSource = synthesizedPresetToMilkSource(synthesized);
      return compileMilkdropPresetSource(fallbackSource, {
        id: `ai-fallback-${Date.now()}`,
        title: `AI (fallback): ${description}`,
        origin: 'generated',
      });
    }
    throw new Error(
      `Generated preset has compilation errors: ${describeCompileFailure(milkSource)}`,
    );
  }

  logSalvage(salvaged.dropped);
  return salvaged.compiled;
}

/** Re-compile just to render an error message; only called when salvage has
 * already given up, so the diagnostics are known to be non-empty. */
function describeCompileFailure(milkSource: string): string {
  const compiled = compileMilkdropPresetSource(milkSource, {
    id: 'ai-rejected',
    title: 'rejected generation',
    origin: 'generated',
  });
  return compiled.diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => d.message)
    .join('; ');
}

function logSalvage(dropped: SalvagedLine[]): void {
  if (dropped.length === 0) return;
  console.debug(
    `[stims] generated preset salvaged: dropped ${dropped.length} equation line(s)`,
    dropped,
  );
}

type ImageGenerationResponse = {
  description?: string;
  milkSource?: string;
};

export async function generatePresetFromImage(
  imageBase64: string,
  options: {
    apiEndpoint?: string;
    guidance?: string;
    signal?: AbortSignal;
  } = {},
): Promise<MilkdropCompiledPreset> {
  const endpoint = options.apiEndpoint || '/api/image-to-preset';
  const guidance = options.guidance?.trim();
  let response: Response;
  throwIfAborted(options.signal);
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        guidance ? { image: imageBase64, guidance } : { image: imageBase64 },
      ),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error(
      'The hosted model could not be reached. Try again later or generate from a text description.',
    );
  }

  if (!response.ok) {
    const detail = await responseError(response);
    const configHint =
      response.status === 404
        ? ' This deployment may not have the image-to-preset endpoint configured.'
        : response.status === 501 || response.status === 503
          ? ' This deployment may be missing its AI model configuration.'
          : '';
    throw new Error(
      `Hosted model unavailable (${response.status})${detail ? `: ${detail}` : '.'}${configHint}`,
    );
  }

  throwIfAborted(options.signal);
  const data = (await response.json()) as ImageGenerationResponse;
  throwIfAborted(options.signal);
  if (!data.milkSource) {
    throw new Error('The hosted model returned no preset source.');
  }
  const milkSource = extractMilkSource(data.milkSource);
  const summary = data.description?.trim().slice(0, 80);

  const salvaged = salvageCompileMilkdropPreset(milkSource, {
    id: `ai-image-${Date.now()}`,
    title: summary ? `AI (image): ${summary}` : 'AI (image)',
    origin: 'generated',
  });
  if (!salvaged) {
    throw new Error(
      `Generated preset has compilation errors: ${describeCompileFailure(milkSource)}`,
    );
  }

  logSalvage(salvaged.dropped);
  return salvaged.compiled;
}

export type TournamentCandidate = {
  compiled: MilkdropCompiledPreset;
  probe: ReactivityProbeResult;
  dropped: SalvagedLine[];
  score: number;
};

export type TournamentOutcome = {
  winner: MilkdropCompiledPreset;
  probe: ReactivityProbeResult;
  /** Candidates requested from the model. */
  attempted: number;
  /** Candidates that survived salvage compilation. */
  survivors: number;
  usedFallback: boolean;
};

const VERDICT_WEIGHT: Record<ReactivityProbeResult['verdict'], number> = {
  reactive: 200,
  // A probe that couldn't verify either way (e.g. VM step failed) is scored
  // above a confirmed static preset but below a confirmed reactive one —
  // "unproven" should not outrank "disproven audio response".
  unknown: 80,
  static: 0,
};

/**
 * Rank a generation candidate. Audio reactivity dominates (a static preset
 * never beats a reactive one on richness), probe strength and equation
 * count refine within a verdict tier, and every salvaged line costs a
 * little — a candidate that needed heavy repair should lose ties to one
 * that compiled clean.
 */
export function scoreGenerationCandidate(
  compiled: MilkdropCompiledPreset,
  probe: ReactivityProbeResult,
  droppedCount: number,
): number {
  return (
    VERDICT_WEIGHT[probe.verdict] +
    Math.min(Math.max(probe.score, 0), 1) * 50 +
    Math.min(countEquationLines(compiled.source.raw), 40) -
    droppedCount * 5
  );
}

function stashTournament(entries: Array<Record<string, unknown>>): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      'stims:generation-tournament',
      JSON.stringify(entries),
    );
  } catch {
    // Stash is diagnostics-only; storage being full or denied is fine.
  }
}

/**
 * Generation as selection instead of a single graded attempt: request
 * several candidates concurrently, salvage-compile each, score the
 * survivors on audio reactivity and richness, and load the winner. Broken
 * or static candidates lose the tournament instead of surfacing errors.
 * Every candidate (including losers and rejects) is stashed in
 * sessionStorage under `stims:generation-tournament` for diagnosis.
 */
export async function generatePresetTournament(
  description: string,
  options: GeneratePresetOptions & {
    candidateCount?: number;
    probeTiming?: ReactivityProbeTiming;
  } = {},
): Promise<TournamentOutcome> {
  const provider = options.provider ?? {
    kind: 'hosted' as const,
    endpoint: options.apiEndpoint,
    model: options.model,
  };
  // Local models process requests serially, so extra candidates cost the
  // user linear wall-clock time; remote endpoints fan out.
  const attempted =
    options.candidateCount ??
    (provider.kind === 'openai-compatible' || provider.kind === 'on-device'
      ? 2
      : 3);

  throwIfAborted(options.signal);
  const requests = Array.from({ length: attempted }, () =>
    requestPresetFromProvider(description, options, provider),
  );
  const settled = await Promise.allSettled(requests);
  throwIfAborted(options.signal);

  const stash: Array<Record<string, unknown>> = [];
  const candidates: TournamentCandidate[] = [];
  const failures: string[] = [];
  for (const [index, result] of settled.entries()) {
    throwIfAborted(options.signal);
    if (result.status === 'rejected') {
      const message = String(
        result.reason instanceof Error ? result.reason.message : result.reason,
      );
      failures.push(message);
      stash.push({ index, status: 'request-failed', error: message });
      continue;
    }
    const milkSource = result.value;
    const salvaged = salvageCompileMilkdropPreset(milkSource, {
      id: `ai-${Date.now()}-${index}`,
      title: `AI: ${description}`,
      origin: 'generated',
    });
    if (!salvaged) {
      const error = describeCompileFailure(milkSource);
      failures.push(error);
      stash.push({ index, status: 'unsalvageable', error, source: milkSource });
      continue;
    }
    const probe = await probePresetReactivityIsolated(salvaged.compiled, {
      verify: true,
      ...options.probeTiming,
    });
    throwIfAborted(options.signal);
    const score = scoreGenerationCandidate(
      salvaged.compiled,
      probe,
      salvaged.dropped.length,
    );
    candidates.push({
      compiled: salvaged.compiled,
      probe,
      score,
      dropped: salvaged.dropped,
    });
    stash.push({
      index,
      status: 'candidate',
      score,
      verdict: probe.verdict,
      droppedLines: salvaged.dropped.length,
      source: salvaged.compiled.source.raw,
    });
  }
  stashTournament(stash);

  if (candidates.length === 0) {
    if (options.fallbackToTemplate) {
      const { synthesizeEELPreset, synthesizedPresetToMilkSource } =
        await import('./ai-preset-synthesizer.ts');
      const synthesized = synthesizeEELPreset({ prompt: description });
      const winner = compileMilkdropPresetSource(
        synthesizedPresetToMilkSource(synthesized),
        {
          id: `ai-fallback-${Date.now()}`,
          title: `AI (fallback): ${description}`,
          origin: 'generated',
        },
      );
      return {
        winner,
        probe: await probePresetReactivityIsolated(winner, {
          verify: true,
          ...options.probeTiming,
        }),
        attempted,
        survivors: 0,
        usedFallback: true,
      };
    }
    throw new Error(
      `All ${attempted} generation attempts failed: ${failures.join(' | ')}`,
    );
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0] as TournamentCandidate;
  logSalvage(best.dropped);
  console.debug(
    `[stims] generation tournament: ${candidates.length}/${attempted} candidates survived, ` +
      `winner ${best.probe.verdict} (score ${best.score.toFixed(1)})`,
  );
  return {
    winner: best.compiled,
    probe: best.probe,
    attempted,
    survivors: candidates.length,
    usedFallback: false,
  };
}
