import {
  DecisionValidationError,
  parseDecisionRequest,
} from '../../src/js/core/decision-model.ts';
import { enforceAiRateLimit } from './_ai-guard.ts';
import {
  DecisionProviderError,
  readDecisionBody,
  runDecision,
} from './_decision-model.ts';
import { corsPreflight, jsonNoStore } from './_http.ts';

interface Env {
  AI?: WorkersAI;
  AI_RATE_LIMITER?: RateLimiter;
}
export async function onRequest(context: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return corsPreflight('POST');
  if (request.method !== 'POST')
    return jsonNoStore({ error: 'Method not allowed. Use POST.' }, 405);
  if (!env.AI)
    return jsonNoStore(
      { error: 'Model inference is not available on this deployment.' },
      503,
    );
  const limited = await enforceAiRateLimit(request, env.AI_RATE_LIMITER);
  if (limited) return limited;
  try {
    const input = parseDecisionRequest(await readDecisionBody(request));
    return jsonNoStore(await runDecision(env.AI, input));
  } catch (error) {
    if (
      error instanceof DecisionValidationError ||
      error instanceof DecisionProviderError
    )
      return jsonNoStore({ error: error.message }, error.status);
    return jsonNoStore({ error: 'Decision evaluation failed.' }, 502);
  }
}
