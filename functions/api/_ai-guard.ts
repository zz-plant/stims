import { decisionRecord } from '../../src/js/core/decision-model.ts';
import { json } from './_http.ts';

// Shared guards and output parsing for the Workers AI endpoints. The leading
// underscore keeps `wrangler pages functions build` from turning this module
// into a route.

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

// Sent with every Workers AI call, so its cost shows under Stims in the
// account's shared AI Gateway and a spending limit can be set for it. The
// gateway keeps no log of the text: it is what visitors typed.
export const AI_CALL = {
  gateway: {
    id: 'default',
    metadata: { project: 'stims' },
    collectLog: false,
  },
};

// Models the client may request by name. Anything else falls back to the
// server-side default so arbitrary Workers AI models can't be run on our
// account from the open API.
export const ALLOWED_CLIENT_MODELS = new Set([
  '@cf/qwen/qwen3-30b-a3b-fp8',
  '@cf/qwen/qwen2.5-coder-32b-instruct',
  '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
]);

export function allowedModelOrNull(model: string | undefined): string | null {
  return model && ALLOWED_CLIENT_MODELS.has(model) ? model : null;
}

// Returns an uncacheable 429 response when the caller is over the per-IP
// limit, null when the request may proceed. A missing binding (tests,
// wrangler dev without the unsafe binding) fails open.
export async function enforceAiRateLimit(
  request: Request,
  limiter: RateLimiter | undefined,
): Promise<Response | null> {
  if (!limiter) return null;

  const key = request.headers.get('cf-connecting-ip') || 'unknown';
  try {
    const { success } = await limiter.limit({ key });
    if (success) return null;
  } catch {
    // Limiter outage should not take down generation.
    return null;
  }

  return json({ error: 'Too many requests. Try again in a minute.' }, 429, {
    'Retry-After': '60',
    'Cache-Control': 'no-store',
  });
}

/**
 * Extracts a `.milk` preset from model output: drops reasoning blocks and
 * markdown fences, trims prose before `[preset00]`, and normalizes the
 * header. Pass `addHeaderWhenMissing: false` for editors that keep a
 * headerless answer as-is instead of synthesizing a `[preset00]` section.
 */
export function extractMilkSource(
  raw: string,
  options: { addHeaderWhenMissing?: boolean } = {},
): string {
  const marker = '[preset00]';
  const cleaned = raw
    .replace(/<\/?think>[\s\S]*?<\/?think>/gi, '')
    .replace(/```[\w]*\n?/g, '')
    .trim();
  const start = cleaned.indexOf(marker);
  if (start >= 0) {
    const body = cleaned.slice(start + marker.length).trim();
    return body ? `${marker}\n${body}` : marker;
  }
  if (!cleaned) return '';
  return options.addHeaderWhenMissing === false
    ? cleaned
    : `${marker}\n${cleaned}`;
}

/** Qwen's hosted chat-completion envelope differs from legacy text models. */
export function generatedText(result: unknown): string | null {
  if (!decisionRecord(result)) return null;
  if (typeof result.response === 'string' && result.response.trim())
    return result.response.trim();
  const first = Array.isArray(result.choices) ? result.choices[0] : null;
  if (
    !decisionRecord(first) ||
    !decisionRecord(first.message) ||
    typeof first.message.content !== 'string'
  )
    return null;
  return first.message.content.trim() || null;
}
