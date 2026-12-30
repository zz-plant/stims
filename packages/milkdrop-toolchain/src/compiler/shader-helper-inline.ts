/**
 * Expands a preset's own one-expression helper functions at their call sites.
 *
 * Shader text may define functions beside `shader_body` (`float3 cloud(float2
 * p) { return …; }`). WebGL compiles them with the rest of the body. The
 * statement model has assignments only, so a call to one never resolved on
 * WebGPU: the preset fell back to uniform-only controls and drew almost
 * nothing.
 *
 * Only `return <expression>;` bodies are expanded. MilkDrop's globals hold one
 * value for the whole shader invocation, so reading them at the call site
 * reads what the function would have read. A function with locals, branches or
 * several statements is left alone, and the body keeps its old fallback.
 */

const HELPER_PATTERN =
  /\b(?:float[234]?|half[234]?|int|bool|vec[234])\s+([A-Za-z_]\w*)\s*\(([^(){};]*)\)\s*\{\s*return\b([^;{}]*);\s*\}\s*;?/u;

/** Guards against helpers that call one another growing without bound. */
const MAX_INLINED_LENGTH = 32768;

function parseParameterNames(list: string): string[] | null {
  if (!list.trim()) {
    return [];
  }
  const names: string[] = [];
  for (const entry of list.split(',')) {
    // `out`/`inout` parameters write back to the caller, which an expression
    // cannot do.
    const match = entry
      .trim()
      .match(
        /^(?:(?:in|const)\s+)?(?:float[234]?|half[234]?|int|bool|vec[234])\s+([A-Za-z_]\w*)$/u,
      );
    if (!match?.[1]) {
      return null;
    }
    names.push(match[1]);
  }
  return names;
}

/** Splits `a, f(b, c)` at its top-level commas; `end` is past the `)`. */
function readCallArguments(
  source: string,
  open: number,
): { args: string[]; end: number } | null {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
      if (depth === 0) {
        const last = source.slice(start, index).trim();
        if (last || args.length > 0) {
          args.push(last);
        }
        return { args, end: index + 1 };
      }
    } else if (char === ',' && depth === 1) {
      args.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  return null;
}

function substituteParameters(
  expression: string,
  names: string[],
  args: string[],
): string {
  return expression.replace(/(?<![\w.])[A-Za-z_]\w*/gu, (identifier) => {
    const index = names.indexOf(identifier);
    return index < 0 ? identifier : `(${args[index]})`;
  });
}

function expandCalls(
  source: string,
  helper: string,
  names: string[],
  expression: string,
): string | null {
  const call = new RegExp(`(?<![\\w.])${helper}\\s*\\(`, 'gu');
  let result = source;
  let from = 0;
  while (from < result.length) {
    call.lastIndex = from;
    const match = call.exec(result);
    if (!match) {
      break;
    }
    const open = match.index + match[0].length - 1;
    const parsed = readCallArguments(result, open);
    if (!parsed || parsed.args.length !== names.length) {
      return null;
    }
    const expanded = `(${substituteParameters(expression, names, parsed.args)})`;
    result = result.slice(0, match.index) + expanded + result.slice(parsed.end);
    if (result.length > MAX_INLINED_LENGTH) {
      return null;
    }
    // Stay put: an argument may hold another call to the same helper.
    from = match.index;
  }
  return result;
}

/**
 * Returns `body` with every one-expression helper expanded, or `body` itself
 * when it defines none that can be.
 */
export function inlineShaderHelpers(body: string): string {
  // Globals keep a marker comment in front of their declaration, which the
  // statement parser would otherwise refuse as an unknown line.
  let source = body.replace(/\/\* milkdrop-global \*\/\s*/gu, '');
  for (;;) {
    const match = source.match(HELPER_PATTERN);
    if (!match || match.index === undefined) {
      return source;
    }
    const [definition, helper = '', parameters = '', expression = ''] = match;
    const names = parseParameterNames(parameters);
    if (!names || new RegExp(`\\b${helper}\\b`, 'u').test(expression)) {
      return body;
    }
    const expanded = expandCalls(
      source.slice(0, match.index) +
        source.slice(match.index + definition.length),
      helper,
      names,
      expression.trim(),
    );
    if (expanded === null) {
      return body;
    }
    source = expanded;
  }
}
