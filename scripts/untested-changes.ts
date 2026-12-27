/**
 * Lists the changed source files no test reaches, so a green run is not read
 * as evidence about them.
 *
 * `bun test --changed` runs the tests a change can reach and says nothing
 * about the files none of them import. This walks the same import graph from
 * every test file, across the app, the scripts and the workspace packages,
 * and reports what is left over. A test that starts a script by path instead
 * of importing it counts too, when it names the file.
 *
 *   bun run scripts/untested-changes.ts <changed file...>
 */
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

const SOURCE = /^(?:src|scripts|functions|packages\/[^/]+\/src)\/.*\.tsx?$/;
const CODE_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs)$/;
const TEST_GLOBS = [
  'tests/**/*.{ts,tsx}',
  'packages/*/tests/**/*.{ts,tsx,js,mjs}',
];

function importsOf(source: string, file: string): string[] {
  const loader = /x$/.test(file) ? 'tsx' : 'ts';
  try {
    return new Bun.Transpiler({ loader })
      .scanImports(source)
      .map((entry) => entry.path);
  } catch {
    return [];
  }
}

function resolveImport(specifier: string, from: string): string | null {
  // `x.ts?worker` and importFresh's cache-busting query name the same file.
  const clean = specifier.replace(/\?.*$/, '');
  try {
    const resolved = Bun.resolveSync(clean, path.dirname(from));
    return resolved.includes('/node_modules/.bun/') ? null : resolved;
  } catch {
    return null;
  }
}

/**
 * Changed app, script and package sources that no test imports, directly or
 * through other modules, or names by path. Paths are relative to `root`.
 */
export async function findUntestedChanges(
  changed: string[],
  root = process.cwd(),
): Promise<string[]> {
  // On macOS `tmpdir()` is under /var, a symlink to /private/var, while
  // Bun.resolveSync returns real paths. Normalize once so the graph walk and
  // the changed-file names compare the same paths.
  const resolvedRoot = existsSync(root) ? realpathSync(root) : root;
  const wanted = new Set(
    changed.filter(
      (file) =>
        SOURCE.test(file) &&
        !file.endsWith('.d.ts') &&
        existsSync(path.join(resolvedRoot, file)),
    ),
  );
  if (wanted.size === 0) return [];

  const queue: string[] = [];
  const isTestFile = new Set<string>();
  for (const pattern of TEST_GLOBS) {
    for await (const file of new Bun.Glob(pattern).scan({
      cwd: resolvedRoot,
    })) {
      const absolute = path.join(resolvedRoot, file);
      queue.push(absolute);
      isTestFile.add(absolute);
    }
  }

  const seen = new Set(queue);
  while (queue.length > 0 && wanted.size > 0) {
    const file = queue.pop() as string;
    wanted.delete(path.relative(resolvedRoot, file));
    const source = await Bun.file(file)
      .text()
      .catch(() => '');
    if (isTestFile.has(file)) {
      for (const candidate of wanted) {
        if (source.includes(path.basename(candidate))) wanted.delete(candidate);
      }
    }
    for (const specifier of importsOf(source, file)) {
      const resolved = resolveImport(specifier, file);
      if (!resolved || seen.has(resolved)) continue;
      if (!CODE_EXTENSION.test(resolved)) continue;
      seen.add(resolved);
      queue.push(resolved);
    }
  }
  return [...wanted].sort();
}

/** What the runner and `verify` print about them, or null when all are reached. */
export function describeUntested(files: string[]): string | null {
  if (files.length === 0) return null;
  const noun = files.length === 1 ? 'file has' : 'files have';
  return [
    `${files.length} changed ${noun} no test that reaches it:`,
    ...files.map((file) => `  - ${file}`),
    'A passing run says nothing about them. Add a test, or say in the pull request how you checked.',
  ].join('\n');
}

if (import.meta.main) {
  const report = describeUntested(
    await findUntestedChanges(process.argv.slice(2)),
  );
  console.log(report ?? 'Every changed source file is reached by a test.');
}
