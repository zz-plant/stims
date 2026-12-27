/**
 * Parse EEL program lines into a MilkdropProgramBlock for differential
 * harnesses. Fresh parse per call because compileMilkdropProgram memoises by
 * block object.
 */
import type {
  MilkdropCompiledStatement,
  MilkdropProgramBlock,
} from 'milkdrop-toolchain/src/common-types.ts';
import { parseMilkdropStatement } from 'milkdrop-toolchain/src/expression.ts';

/** Returns null when a line fails to parse or reports an error. */
export function parseProgram(
  lines: readonly string[],
): MilkdropProgramBlock | null {
  const statements: MilkdropCompiledStatement[] = [];
  for (const [index, line] of lines.entries()) {
    const parsed = parseMilkdropStatement(line, index + 1);
    if (!parsed.value) return null;
    if (parsed.diagnostics.some((d) => d.severity === 'error')) return null;
    statements.push(parsed.value);
  }
  return { statements, sourceLines: [...lines] };
}
