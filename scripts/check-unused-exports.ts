/**
 * Detect exported symbols with zero importers — the "remove dead code"
 * pattern that recurred 12+ times in the last 400 commits. Codex PRs
 * introduced exports that nothing imported; they survived merge and were
 * purged weeks later in bulk.
 *
 * A full-corpus grep has too many false positives (dynamic imports, runtime
 * refs, barrel re-exports), so this check is **diff-scoped**: it only flags
 * *new* named exports introduced in the current uncommitted change (via
 * `git diff`) that have no reference anywhere in the scanned source roots
 * (src, tests, scripts, functions, packages, index.html). This catches the
 * codex pattern — a new export nothing imports — without flagging the
 * existing codebase.
 *
 * Type-only exports (`export type`, `export interface`) are skipped —
 * they're often consumed indirectly and erased at compile time.
 *
 * Advisory by default; pass `--strict` to fail the gate. Run via
 * `bun run check:unused-exports`.
 */
import { execSync } from 'node:child_process';
import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const STRICT = process.argv.includes('--strict');

const SCAN_ROOTS = ['src', 'tests', 'scripts', 'functions', 'packages'];
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'public',
  'screenshots',
  'reports',
  '.cache',
  'output',
  'scratch',
]);
const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|html)$/u;

function walkFiles(root: string, relativeDir: string, files: string[]): void {
  const absoluteDir = path.join(root, relativeDir);
  if (!existsSync(absoluteDir)) return;
  let entries: Dirent[];
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `Cannot read directory ${absoluteDir}: ${(error as Error).message}`,
    );
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(root, path.join(relativeDir, entry.name), files);
    } else if (entry.isFile() && CODE_FILE.test(entry.name)) {
      files.push(path.join(relativeDir, entry.name));
    }
  }
}

/** Full reference corpus: every scanned source file's text, keyed by path. */
function readCorpus(root: string): Map<string, string> {
  const files: string[] = [];
  for (const scanRoot of SCAN_ROOTS) {
    walkFiles(root, scanRoot, files);
  }
  if (existsSync(path.join(root, 'index.html'))) {
    files.push('index.html');
  }
  const corpus = new Map<string, string>();
  for (const file of files) {
    try {
      corpus.set(file, readFileSync(path.join(root, file), 'utf8'));
    } catch (error) {
      throw new Error(`Cannot read ${file}: ${(error as Error).message}`);
    }
  }
  return corpus;
}

/** Get added lines from the uncommitted diff (staged + unstaged). */
function getAddedDiffLines(root: string): string[] {
  const runDiff = (args: string) =>
    execSync(`git diff ${args} --no-color --unified=0`, {
      cwd: root,
      encoding: 'utf8',
    });
  let diff = '';
  try {
    diff = runDiff('');
    diff += `\n${runDiff('--cached')}`;
  } catch (error) {
    throw new Error(
      `Cannot read git diff in ${root}: ${(error as Error).message}`,
    );
  }
  return diff
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++'));
}

function newExportsFromDiff(added: readonly string[]): Set<string> {
  const newExports = new Set<string>();
  for (const line of added) {
    for (const match of line.matchAll(
      /export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gu,
    )) {
      newExports.add(match[1] as string);
    }
    for (const match of line.matchAll(/export\s+\{([^}]+)\}/gu)) {
      for (const part of (match[1] as string).split(',')) {
        const pieces = part.trim().split(/\s+as\s+/u);
        const exportedName = (pieces[1] ?? pieces[0] ?? '').trim();
        if (/^[A-Za-z_$][\w$]*$/u.test(exportedName)) {
          newExports.add(exportedName);
        }
      }
    }
  }
  return newExports;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '');
}

/**
 * Count occurrences of `name` in the corpus outside its own export
 * declaration lines. A reference in the declaring file's body or in any other
 * file counts; the declaration itself does not.
 */
function referenceCount(
  corpus: ReadonlyMap<string, string>,
  name: string,
): number {
  const word = new RegExp(`\\b${name.replace(/[$]/gu, '\\$')}\\b`, 'gu');
  let references = 0;
  for (const source of corpus.values()) {
    const clean = stripComments(source);
    const total = clean.match(word)?.length ?? 0;
    if (total === 0) continue;
    let declarations = 0;
    for (const line of clean.split('\n')) {
      if (/^\s*export\b/u.test(line)) {
        declarations += line.match(word)?.length ?? 0;
      }
    }
    references += Math.max(0, total - declarations);
  }
  return references;
}

const root = process.cwd();
let added: string[];
try {
  added = getAddedDiffLines(root);
} catch (error) {
  console.error(`✖ ${(error as Error).message}`);
  process.exit(1);
}

if (added.length === 0) {
  console.log('✔ No uncommitted changes — nothing to check');
  process.exit(0);
}

const newExports = newExportsFromDiff(added);

if (newExports.size === 0) {
  console.log('✔ No new named exports in the current diff');
  process.exit(0);
}

let corpus: Map<string, string>;
try {
  corpus = readCorpus(root);
} catch (error) {
  console.error(`✖ ${(error as Error).message}`);
  process.exit(1);
}

const dead: string[] = [];
for (const name of newExports) {
  if (referenceCount(corpus, name) === 0) dead.push(name);
}

if (dead.length > 0) {
  console.error(`✖ ${dead.length} new export(s) with no reference anywhere:\n`);
  for (const name of dead) console.error(`  ${name}`);
  console.error(
    '\n  If intentional public API, add a usage or re-export from a barrel.' +
      ' Otherwise remove the export.',
  );
  if (STRICT) process.exit(1);
  process.exit(0);
}

console.log(`✔ All ${newExports.size} new export(s) are referenced`);
