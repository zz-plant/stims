import {
  AI_CALL,
  allowedModelOrNull,
  enforceAiRateLimit,
  extractMilkSource,
  generatedText,
} from './_ai-guard.ts';
import { json, methodGuard } from './_http.ts';

interface Env {
  AI?: WorkersAI;
  AI_RATE_LIMITER?: RateLimiter;
}

const DEFAULT_REFINE_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
const EXPLAIN_MODEL = '@cf/ibm-granite/granite-4.0-h-micro';

export async function onRequest(context: { request: Request; env: Env }) {
  const { request, env } = context;

  const rejected = methodGuard(request, 'POST');
  if (rejected) return rejected;

  const limited = await enforceAiRateLimit(request, env.AI_RATE_LIMITER);
  if (limited) return limited;

  try {
    const { currentSource, instruction, history, model } =
      (await request.json()) as {
        currentSource: string;
        instruction: string;
        history?: Array<{ role: string; content: string }>;
        model?: string;
      };

    if (!currentSource || !instruction) {
      return json({ error: 'Missing currentSource or instruction' }, 400);
    }

    if (
      instruction.toLowerCase().startsWith('explain') ||
      instruction.toLowerCase().startsWith('describe')
    ) {
      const explainPrompt = `Explain this MilkDrop preset in 2-3 sentences, focusing on visual look, audio reactivity, and notable features. Preset source:\n${currentSource}`;

      if (env.AI) {
        const result = await env.AI.run(
          EXPLAIN_MODEL,
          {
            messages: [{ role: 'user', content: explainPrompt }],
          },
          AI_CALL,
        );
        return json({
          explanation: generatedText(result) ?? '',
          milkSource: currentSource,
        });
      }
    }

    const selectedModel = allowedModelOrNull(model) || DEFAULT_REFINE_MODEL;

    const systemPrompt = `You are a MilkDrop preset editor. Given an existing preset and a refinement instruction, modify ONLY the requested aspects while keeping everything else unchanged.

Rules:
1. Return ONLY the complete [preset00] section
2. Only change what the instruction asks for
3. Keep all unchanged fields identical
4. Preserve the original structure and formatting
5. Do NOT add new wave/shape definitions unless asked
6. Do NOT include explanations or markdown
${history ? `Previous refinements:\n${history.map((h) => `${h.role}: ${h.content}`).join('\n')}` : ''}`;

    const userPrompt = `Existing preset (active features: wave rendering, audio-reactive zoom, per-frame expressions):
${currentSource}

Instruction: ${instruction}

Return the complete modified preset. Keep all unchanged fields identical.`;

    let milkSource = '';

    if (env.AI) {
      const result = await env.AI.run(
        selectedModel,
        {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        },
        AI_CALL,
      );
      const rawResponse = generatedText(result);
      if (!rawResponse) {
        return json({ error: 'Model returned no output.' }, 502);
      }
      milkSource = extractMilkSource(rawResponse, {
        addHeaderWhenMissing: false,
      });
    } else {
      return json({ error: 'AI binding not available' }, 500);
    }

    return json({ milkSource });
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : 'Refinement failed' },
      500,
    );
  }
}
