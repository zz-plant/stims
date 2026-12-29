/**
 * Smart verification gate for agents.
 *
 * Given the changed files (git diff vs the merge base of origin/main, or
 * explicit paths), run exactly the guards and tests those changes can break,
 * and print regenerate hints. Agents get a one-command answer to "what do I
 * need to verify for this edit?" instead of reading every guard's scope.
 *
 * Usage:
 *   bun run agent:verify --changed          # diff vs origin/main (fallback: HEAD)
 *   bun run agent:verify --staged           # staged changes only
 *   bun run agent:verify <path...>          # explicit changed paths
 *
 * Rule guards are subsumed by `check:quick` when code changed, because quick
 * already runs the metadata/architecture/claim-drift guards concurrently.
 */

import { $ } from 'bun';
import { describeUntested, findUntestedChanges } from './untested-changes.ts';

type Rule = {
  match: string[];
  guards?: string[];
  tests?: string[];
  regens?: string[];
};

const RULES: Rule[] = [
  {
    match: ['README.md', 'CONTRIBUTING.md', 'AGENTS.md', '.github/', 'docs/'],
    guards: [
      'check:doc-references',
      'check:readme-claims',
      'check:guardrails-doc',
      'check:stale-paths',
    ],
  },
  {
    match: ['docs/authoring/'],
    guards: ['check:authoring-docs'],
  },
  {
    match: ['docs/learn/'],
    guards: ['check:seo'],
  },
  {
    match: [
      'packages/milkdrop-toolchain/src/expression.ts',
      'packages/milkdrop-toolchain/src/builtin-docs.ts',
    ],
    guards: ['check:authoring-docs'],
    regens: ['docs:authoring-reference'],
  },
  {
    match: ['public/milkdrop-presets/catalog.json'],
    guards: ['check:catalog-integrity', 'check:catalog-fidelity'],
  },
  {
    match: ['public/milkdrop-presets/'],
    guards: ['check:catalog-integrity'],
  },
  {
    match: ['src/js/frontend/'],
    guards: ['check:architecture'],
  },
  {
    match: ['package.json', 'wrangler.', '.github/workflows/'],
    guards: ['check:ci-config'],
  },
];

async function findBase(): Promise<string | undefined> {
  for (const base of ['origin/main', 'main']) {
    const rev = await $`git rev-parse --verify ${base}`.nothrow().quiet();
    if (rev.exitCode === 0) return base;
  }
  return undefined;
}

async function getStagedFiles(): Promise<string[]> {
  const staged =
    await $`git diff --cached --name-only --diff-filter=ACMRD`.text();
  return staged
    .split('\n')
    .map((file) => file.trim())
    .filter(Boolean);
}

async function getChangedFiles(
  explicit: string[],
  base: string | undefined,
): Promise<string[]> {
  if (explicit.length > 0) return [...new Set(explicit)];

  const files = new Set<string>();

  if (base) {
    const diff = await $`git diff --name-only ${base}...HEAD`.text();
    for (const file of diff.split('\n')) files.add(file.trim());
  }

  const workingTree = await $`git diff --name-only`.text();
  for (const file of workingTree.split('\n')) files.add(file.trim());

  const untracked = await $`git ls-files --others --exclude-standard`.text();
  for (const file of untracked.split('\n')) files.add(file.trim());

  return [...files].filter(Boolean);
}

export function collect(changed: string[]): {
  guards: string[];
  tests: string[];
  regens: string[];
} {
  const guards = new Set<string>();
  const tests = new Set<string>();
  const regens = new Set<string>();

  let codeChanged = false;
  let testsChanged = false;

  for (const file of changed) {
    if (/^(?:src|scripts|packages|functions)\//.test(file)) {
      codeChanged = true;
    }
    if (file.startsWith('tests/')) testsChanged = true;

    for (const rule of RULES) {
      if (rule.match.some((m) => file === m || file.startsWith(m))) {
        rule.guards?.forEach((g) => guards.add(g));
        rule.tests?.forEach((t) => tests.add(t));
        rule.regens?.forEach((r) => regens.add(r));
      }
    }
  }

  if (codeChanged) {
    guards.add('check:quick');
  }
  if (testsChanged || codeChanged) {
    tests.add('test:changed');
  }

  return { guards: [...guards], tests: [...tests], regens: [...regens] };
}

async function main() {
  const argv = process.argv.slice(2);
  const explicit = argv.filter((arg) => !arg.startsWith('--'));
  const staged = argv.includes('--staged');

  const base = await findBase();
  const changed = staged
    ? await getStagedFiles()
    : await getChangedFiles(explicit, base);
  const { guards, tests, regens } = collect(changed);

  console.log(`Changed ${changed.length} file(s).`);
  if (guards.length > 0) console.log(`Guards: ${guards.join(', ')}`);
  if (tests.length > 0) console.log(`Tests: ${tests.join(', ')}`);
  if (regens.length > 0) console.log(`Regenerate: ${regens.join(', ')}`);
  console.log('');

  const steps = [
    ...guards.map((g) => ({ label: g, cmd: ['bun', 'run', g] })),
    ...tests.map((t) => ({
      label: t,
      // The branch's commits as well as its uncommitted edits: without a base,
      // committed work reads as "nothing changed" and passes without a test.
      cmd: ['bun', 'run', t, ...(base ? ['--base', base] : [])],
    })),
  ];

  if (steps.length === 0) {
    console.log('✅ no applicable guards or tests for these changes');
    process.exit(0);
  }

  for (const step of steps) {
    const start = performance.now();
    const result = await $`${step.cmd}`.nothrow().quiet();
    const ms = Math.round(performance.now() - start);
    if (result.exitCode === 0) {
      console.log(`✔ ${step.label} (${ms}ms)`);
    } else {
      console.error(`✖ ${step.label} failed after ${ms}ms`);
      const stderr = result.stderr.toString().trim();
      if (stderr) console.error(stderr);
      console.error(`Re-run verbosely: ${step.cmd.join(' ')}`);
      process.exit(result.exitCode);
    }
  }

  console.log('✅ all applicable checks passed');
  const untested = describeUntested(await findUntestedChanges(changed));
  if (untested) console.log(`⚠️  ${untested}`);
  if (regens.length > 0) {
    console.log(`▶ run after: ${regens.join(', ')}`);
  }
}

if (import.meta.main) await main();
