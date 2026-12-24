import { AI_CALL, enforceAiRateLimit, type RateLimiter } from './_ai-guard.ts';
import { json, methodGuard } from './_http.ts';

interface Env {
  AI: {
    run: (
      model: string,
      opts: { messages: Array<{ role: string; content: string }> },
      options?: typeof AI_CALL,
    ) => Promise<{ response: string }>;
  };
  AI_RATE_LIMITER?: RateLimiter;
}

export async function onRequest(context: { request: Request; env: Env }) {
  const { request, env } = context;

  const rejected = methodGuard(request, 'POST');
  if (rejected) return rejected;

  const limited = await enforceAiRateLimit(request, env.AI_RATE_LIMITER);
  if (limited) return limited;

  try {
    const { sourceA, sourceB, instruction } = (await request.json()) as {
      sourceA?: string;
      sourceB?: string;
      instruction?: string;
    };

    if (!sourceA || !sourceB) {
      return json({ error: 'sourceA and sourceB are required.' }, 400);
    }

    const defaultInstruction =
      instruction ||
      'blend the wave patterns and motion from preset A with the color scheme and atmosphere of preset B';

    if (env.AI) {
      const result = await env.AI.run(
        '@cf/qwen/qwen2.5-coder-32b-instruct',
        {
          messages: [
            {
              role: 'system',
              content: `You are a MilkDrop preset blender. Given two presets and an instruction, create a single unified preset.

Rules:
1. Return ONLY the complete [preset00] section
2. ${defaultInstruction}
3. Keep the combined preset coherent \u2014 don't just concatenate
4. The result should feel like a single creative vision, not two pasted together
5. No markdown, no explanations`,
            },
            {
              role: 'user',
              content: `Preset A (wave/motion source):
${sourceA}

Preset B (color/atmosphere source):
${sourceB}

Instruction: ${defaultInstruction}`,
            },
          ],
        },
        AI_CALL,
      );

      return json({ milkSource: cleanSource(result.response) });
    }

    return json({ error: 'AI binding not available' }, 500);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : 'Blend failed' },
      500,
    );
  }
}

function cleanSource(raw: string): string {
  let s = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\w]*\n?/g, '')
    .trim();
  if (!s.includes('[preset00]')) s = `[preset00]\n${s}`;
  return s;
}
