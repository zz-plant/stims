#!/usr/bin/env bun
/**
 * Reports unit-test coverage density, file-size distribution, and source-grep
 * debt across tests/unit/ and src/js/.
 *
 * Keeps the suite in the balanced sweet spot: prevents giant multi-thousand-line
 * unit test monoliths from returning (>1,500 LOC), tracks micro-file
 * fragmentation (<35 LOC), compares test LOC density per src/js/ domain, and
 * guards against new `DEBT:` source-text grep entries in
 * agent-ergonomics.config.ts.
 *
 * Usage:
 *   bun run test:density           # print human-readable density report
 *   bun run test:density -- --json # print machine-readable JSON report
 *   bun run test:density -- --check # exit 1 on monoliths (>1500 LOC) or DEBT entries
 */
import { Glob } from 'bun';
import config from '../agent-ergonomics.config.ts';

const MONOLITH_LOC_LIMIT = 1500;
const MICRO_LOC_THRESHOLD = 35;

type FileStat = {
  path: string;
  lines: number;
  domain: string;
};

type DensityBuckets = {
  micro: number;
  compact: number;
  balanced: number;
  large: number;
  monolith: number;
};

async function countLines(filePath: string): Promise<number> {
  const content = await Bun.file(filePath).text();
  const trimmed = content.trimEnd();
  return trimmed === '' ? 0 : trimmed.split('\n').length;
}

function classifyTestDomain(relPath: string): string {
  const base = relPath.toLowerCase();
  if (
    base.includes('milkdrop') ||
    base.includes('shader') ||
    base.includes('preset')
  ) {
    return 'milkdrop';
  }
  if (base.includes('audio') || base.includes('mic') || base.includes('beat')) {
    return 'audio';
  }
  if (
    base.includes('frontend') ||
    base.includes('app-shell') ||
    base.includes('stage') ||
    base.includes('editor') ||
    base.includes('perform') ||
    base.includes('midi') ||
    base.endsWith('.tsx')
  ) {
    return 'frontend';
  }
  if (base.startsWith('utils/') || base.includes('util')) {
    return 'utils';
  }
  return 'core-and-scripts';
}

function classifySourceDomain(relPath: string): string {
  const first = relPath.split('/')[0] ?? 'other';
  if (
    first === 'milkdrop' ||
    first === 'frontend' ||
    first === 'audio' ||
    first === 'utils'
  ) {
    return first;
  }
  return 'core-and-scripts';
}

async function scanUnitTests(): Promise<FileStat[]> {
  const results: FileStat[] = [];
  for (const ext of ['ts', 'tsx']) {
    const glob = new Glob(`**/*.test.${ext}`);
    for await (const file of glob.scan({
      cwd: 'tests/unit',
      absolute: false,
    })) {
      const fullPath = `tests/unit/${file}`;
      const lines = await countLines(fullPath);
      results.push({
        path: fullPath,
        lines,
        domain: classifyTestDomain(file),
      });
    }
  }
  return results.sort((a, b) => b.lines - a.lines);
}

async function scanSourceDomains(): Promise<
  Record<string, { files: number; lines: number }>
> {
  const totals: Record<string, { files: number; lines: number }> = {};
  for (const ext of ['ts', 'tsx']) {
    const glob = new Glob(`**/*.${ext}`);
    for await (const file of glob.scan({ cwd: 'src/js', absolute: false })) {
      const domain = classifySourceDomain(file);
      const lines = await countLines(`src/js/${file}`);
      const bucket = totals[domain] ?? { files: 0, lines: 0 };
      bucket.files += 1;
      bucket.lines += lines;
      totals[domain] = bucket;
    }
  }
  return totals;
}

function countDebtEntries(): number {
  const allowed = config.testSourceGreps?.allowed ?? {};
  return Object.values(allowed).filter(
    (reason) =>
      typeof reason === 'string' && reason.trimStart().startsWith('DEBT:'),
  ).length;
}

function bucketStats(tests: FileStat[]): DensityBuckets {
  const buckets: DensityBuckets = {
    micro: 0,
    compact: 0,
    balanced: 0,
    large: 0,
    monolith: 0,
  };
  for (const file of tests) {
    if (file.lines < MICRO_LOC_THRESHOLD) {
      buckets.micro += 1;
    } else if (file.lines <= 100) {
      buckets.compact += 1;
    } else if (file.lines <= 600) {
      buckets.balanced += 1;
    } else if (file.lines <= MONOLITH_LOC_LIMIT) {
      buckets.large += 1;
    } else {
      buckets.monolith += 1;
    }
  }
  return buckets;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const asJson = args.has('--json');
  const checkMode = args.has('--check');

  const [unitTests, sourceDomains] = await Promise.all([
    scanUnitTests(),
    scanSourceDomains(),
  ]);

  const totalTestFiles = unitTests.length;
  const totalTestLines = unitTests.reduce((sum, f) => sum + f.lines, 0);
  const buckets = bucketStats(unitTests);
  const monoliths = unitTests.filter((f) => f.lines > MONOLITH_LOC_LIMIT);
  const debtEntries = countDebtEntries();

  const domainSummary = Object.entries(sourceDomains)
    .map(([domain, src]) => {
      const domainTests = unitTests.filter((t) => t.domain === domain);
      const testLines = domainTests.reduce((sum, t) => sum + t.lines, 0);
      return {
        domain,
        sourceFiles: src.files,
        sourceLines: src.lines,
        testFiles: domainTests.length,
        testLines,
        testToSourceRatio:
          src.lines > 0 ? Number((testLines / src.lines).toFixed(2)) : 0,
      };
    })
    .sort((a, b) => b.sourceLines - a.sourceLines);

  const report = {
    totalTestFiles,
    totalTestLines,
    medianTestLines:
      totalTestFiles > 0
        ? (unitTests[Math.floor(totalTestFiles / 2)]?.lines ?? 0)
        : 0,
    largestTestFile: unitTests[0] ?? null,
    monolithLimit: MONOLITH_LOC_LIMIT,
    buckets,
    debtSourceGrepEntries: debtEntries,
    monoliths,
    domains: domainSummary,
    topLargest: unitTests.slice(0, 10),
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Unit test density: ${totalTestFiles} files, ${totalTestLines.toLocaleString()} LOC (median ${report.medianTestLines} LOC, max ${report.largestTestFile?.lines ?? 0} LOC)`,
    );
    console.log(
      `Size distribution: micro (<${MICRO_LOC_THRESHOLD})=${buckets.micro}, compact (35-100)=${buckets.compact}, balanced (101-600)=${buckets.balanced}, large (601-${MONOLITH_LOC_LIMIT})=${buckets.large}, monolith (>${MONOLITH_LOC_LIMIT})=${buckets.monolith}`,
    );
    console.log(`Source-grep DEBT entries: ${debtEntries}`);
    console.log('\nDomain density (test LOC / src/js LOC):');
    for (const row of domainSummary) {
      console.log(
        `  ${row.domain.padEnd(18)} src=${String(row.sourceLines).padStart(6)} LOC (${String(row.sourceFiles).padStart(3)} files)  test=${String(row.testLines).padStart(6)} LOC (${String(row.testFiles).padStart(3)} files)  ratio=${row.testToSourceRatio.toFixed(2)}x`,
      );
    }
    console.log('\nTop 5 largest unit test files:');
    for (const entry of unitTests.slice(0, 5)) {
      console.log(`  ${String(entry.lines).padStart(5)} LOC  ${entry.path}`);
    }
  }

  if (checkMode) {
    const failures: string[] = [];
    if (monoliths.length > 0) {
      failures.push(
        `${monoliths.length} unit test file(s) exceed ${MONOLITH_LOC_LIMIT} LOC: ${monoliths.map((m) => `${m.path} (${m.lines})`).join(', ')}`,
      );
    }
    if (debtEntries > 0) {
      failures.push(
        `${debtEntries} source-grep DEBT entry(ies) remain in agent-ergonomics.config.ts`,
      );
    }
    if (failures.length > 0) {
      for (const failure of failures) {
        console.error(`[FAIL] ${failure}`);
      }
      process.exit(1);
    }
  }
}

await main();
