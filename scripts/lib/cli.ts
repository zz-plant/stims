/**
 * Shared CLI, path and JSONL helpers for repository scripts.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root, from a module under `scripts/`. */
export function repoRootFromScript(): string {
  return path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
}

/**
 * Read a CLI option given as either `--name value` or `--name=value`.
 * Returns `fallback` when absent, or undefined when no fallback was supplied.
 */
export function readArg(
  argv: readonly string[],
  name: string,
  fallback: string,
): string;
export function readArg(
  argv: readonly string[],
  name: string,
): string | undefined;
export function readArg(
  argv: readonly string[],
  name: string,
  fallback?: string,
): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === name) {
      return argv[index + 1] ?? fallback;
    }
    if (arg?.startsWith(`${name}=`)) {
      return arg.slice(name.length + 1);
    }
  }
  return fallback;
}

/** Read a JSON-lines file, ignoring blank lines. */
export function readJsonl<T>(file: string): T[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as T);
}

/** Race `work` against a timeout error built by `onTimeout`, clearing the timer. */
export async function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(onTimeout()), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
