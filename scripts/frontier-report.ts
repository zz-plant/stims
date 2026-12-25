/**
 * Frontier report — prints the measurable gaps behind the frontier bets and the next slice to take.
 *
 *   bun run frontier:report            # human summary
 *   bun run frontier:report -- --json  # machine-readable report
 *
 * Measures the parts of the frontier scorecard that can be derived from the
 * repository today: GPU field-lowering coverage across the bundled catalog
 * (per-pixel and enabled custom-wave per-point programs, with blocker classes),
 * and promoted parity results. The remaining frontiers (deterministic export,
 * closed-loop remix, debugger) are listed in docs/FRONTIER.md with the
 * evaluator they need; this report names the first measurable gap and the
 * command that judges it.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GPU_FIELD_POINT_STATE_IDENTIFIERS,
  lowerGpuFieldProgram,
  PER_FRAME_FIELD_REGISTER_INPUTS,
} from 'milkdrop-toolchain/src/compiler/gpu-field-planner.ts';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import type { MilkdropPresetIR } from 'milkdrop-toolchain/src/compiler-types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export type GpuFallback = {
  id: string;
  blocker: string;
};

export type GpuCoverage = {
  presetsWithPerPixel: number;
  perPixelLowered: number;
  perPixelFallbacks: GpuFallback[];
  wavesWithPerPoint: number;
  wavePerPointLowered: number;
  waveFallbacks: GpuFallback[];
  waveBlockerCounts: Record<string, number>;
};

type CatalogEntry = {
  id: string;
  title?: string;
  file?: string;
};

type ProgramBlock = MilkdropPresetIR['programs']['perPixel'];

const EXCLUDED_ASSIGNMENT_TARGET = /^(?:[qt]\d+|megabuf|gmegabuf)$/u;

function assignedTargets(block: ProgramBlock): string[] {
  const targets = new Set<string>();
  const visit = (statements: ProgramBlock['statements']) => {
    for (const statement of statements) {
      const target = statement.target.toLowerCase();
      if (!EXCLUDED_ASSIGNMENT_TARGET.test(target)) targets.add(target);
      if (statement.control?.body) {
        visit(statement.control.body as ProgramBlock['statements']);
      }
    }
  };
  visit(block.statements);
  return [...targets].sort();
}

function expressionReads(expression: unknown): Set<string> {
  const reads = new Set<string>();
  const stack: unknown[] = [expression];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const candidate = node as {
      type?: string;
      name?: string;
      operand?: unknown;
      left?: unknown;
      right?: unknown;
      args?: unknown[];
    };
    if (candidate.type === 'identifier' && typeof candidate.name === 'string') {
      reads.add(candidate.name.toLowerCase());
    }
    if (candidate.operand) stack.push(candidate.operand);
    if (candidate.left) stack.push(candidate.left);
    if (candidate.right) stack.push(candidate.right);
    if (candidate.args) stack.push(...candidate.args);
  }
  return reads;
}

/** Function names called by a program, lowercased. */
export function callNames(block: ProgramBlock): Set<string> {
  const names = new Set<string>();
  const stack: unknown[] = block.statements.map(
    (statement) => statement.expression,
  );
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const candidate = node as {
      type?: string;
      name?: string;
      operand?: unknown;
      left?: unknown;
      right?: unknown;
      args?: unknown[];
    };
    if (candidate.type === 'call' && typeof candidate.name === 'string') {
      names.add(candidate.name.toLowerCase());
    }
    if (candidate.operand) stack.push(candidate.operand);
    if (candidate.left) stack.push(candidate.left);
    if (candidate.right) stack.push(candidate.right);
    if (candidate.args) stack.push(...candidate.args);
  }
  return names;
}

/**
 * Mirrors the planner's carried-value rule: a drawn slot whose value depends
 * on a temporary read before it is assigned carries the previous point's
 * state, which a parallel vertex shader cannot reproduce.
 */
export function carriesPointState(block: ProgramBlock): boolean {
  const state = new Set([
    ...GPU_FIELD_POINT_STATE_IDENTIFIERS,
    'sample',
    'value',
    'value1',
    'value2',
    'r',
    'g',
    'b',
    'a',
    'pi',
    'e',
    'samples',
    'spectrum',
    'scaling',
    'mystery',
  ]);
  const targets = block.statements.map((statement) =>
    statement.target.toLowerCase(),
  );
  const locals = new Set(
    targets.filter(
      (target) => !state.has(target) && /^[a-z_][a-z0-9_]*$/u.test(target),
    ),
  );
  const assigned = new Set(targets);
  const carried = new Map<string, boolean>();
  for (let index = 0; index < targets.length; index += 1) {
    let fromPreviousPoint = false;
    const statement = block.statements[index];
    if (statement) {
      for (const read of expressionReads(statement.expression)) {
        fromPreviousPoint ||=
          carried.get(read) ?? (locals.has(read) && assigned.has(read));
      }
    }
    const target = targets[index];
    if (target) carried.set(target, fromPreviousPoint);
  }
  return ['x', 'y', 'r', 'g', 'b', 'a'].some(
    (name) => carried.get(name) === true,
  );
}

/** Classifies why a program did not lower, from its calls and carried state. */
export function classifyBlocker(
  names: ReadonlySet<string>,
  carried: boolean,
): string {
  if (carried) return 'carried point state';
  if (names.has('rand') || names.has('randint')) return 'random draw';
  if (names.has('gmegabuf') || names.has('megabuf')) return 'buffer read';
  if (names.has('exec2')) return 'exec2';
  if (names.has('progress')) return 'progress';
  return 'other';
}

function statementBlocker(block: ProgramBlock): string {
  return classifyBlocker(callNames(block), false);
}

/** Measures how much of the bundled catalog lowers per-pixel and per-point work to GPU field programs. */
export function measureGpuCoverage(root = ROOT): GpuCoverage {
  const catalogPath = path.join(root, 'public/milkdrop-presets/catalog.json');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
    presets?: CatalogEntry[];
  };
  const coverage: GpuCoverage = {
    presetsWithPerPixel: 0,
    perPixelLowered: 0,
    perPixelFallbacks: [],
    wavesWithPerPoint: 0,
    wavePerPointLowered: 0,
    waveFallbacks: [],
    waveBlockerCounts: {},
  };
  for (const entry of catalog.presets ?? []) {
    if (!entry.file) continue;
    const relative = entry.file.replace(/^\//u, '');
    const filePath = path.join(root, 'public', relative);
    if (!existsSync(filePath)) continue;
    const source = readFileSync(filePath, 'utf8');
    const compiled = compileMilkdropPresetSource(source, {
      id: entry.id,
      title: entry.title ?? entry.id,
    });
    const { programs, customWaves } = compiled.ir;
    const plan = compiled.ir.compatibility.gpuDescriptorPlans.webgpu;
    if (programs.perPixel.statements.length > 0) {
      coverage.presetsWithPerPixel += 1;
      if (plan.proceduralMesh?.fieldProgram) {
        coverage.perPixelLowered += 1;
      } else {
        coverage.perPixelFallbacks.push({
          id: entry.id,
          blocker: statementBlocker(programs.perPixel),
        });
      }
    }
    for (const wave of customWaves) {
      if (wave.programs.perPoint.statements.length === 0) continue;
      // Disabled waves draw nothing; counting them overstates the gap.
      if ((wave.fields.enabled ?? 0) < 0.5) continue;
      coverage.wavesWithPerPoint += 1;
      const lowered = lowerGpuFieldProgram(wave.programs.perPoint, {
        stateIdentifiers: GPU_FIELD_POINT_STATE_IDENTIFIERS,
        registerInputs: [
          ...PER_FRAME_FIELD_REGISTER_INPUTS,
          ...Array.from({ length: 8 }, (_, index) => `t${index + 1}`),
          ...assignedTargets(wave.programs.init),
          ...assignedTargets(wave.programs.perFrame),
        ],
        additionalStateIdentifiers: [
          'sample',
          'value',
          'value1',
          'value2',
          'r',
          'g',
          'b',
          'a',
        ],
        overwritableSignals: true,
        drawnIdentifiers: ['x', 'y', 'r', 'g', 'b', 'a'],
        additionalAllowedIdentifiers: [
          'samples',
          'spectrum',
          'scaling',
          'mystery',
        ],
      });
      if (lowered) {
        coverage.wavePerPointLowered += 1;
      } else {
        const blocker = classifyBlocker(
          callNames(wave.programs.perPoint),
          carriesPointState(wave.programs.perPoint),
        );
        coverage.waveBlockerCounts[blocker] =
          (coverage.waveBlockerCounts[blocker] ?? 0) + 1;
        coverage.waveFallbacks.push({
          id: `${entry.id}#wave-${wave.index}`,
          blocker,
        });
      }
    }
  }
  return coverage;
}

/** Promoted parity results from `measured-results.json`, counted by status. */
export function measurePromotedParity(root = ROOT): Record<string, number> {
  const file = path.join(
    root,
    'src/data/milkdrop-parity/measured-results.json',
  );
  if (!existsSync(file)) return {};
  const data = JSON.parse(readFileSync(file, 'utf8')) as {
    presets?: Array<{ suiteStatus?: string }>;
  };
  const counts: Record<string, number> = {};
  for (const preset of data.presets ?? []) {
    const status = preset.suiteStatus ?? 'unknown';
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
}

export type FrontierReport = {
  gpu: GpuCoverage;
  parity: Record<string, number>;
};

export function buildFrontierReport(root = ROOT): FrontierReport {
  return {
    gpu: measureGpuCoverage(root),
    parity: measurePromotedParity(root),
  };
}

function formatPercent(part: number, whole: number): string {
  if (whole === 0) return '0%';
  return `${((part / whole) * 100).toFixed(1)}%`;
}

function printSummary(report: FrontierReport) {
  const { gpu, parity } = report;
  console.log('Frontier scorecard');
  console.log('');
  console.log(
    `GPU per-pixel lowering: ${gpu.perPixelLowered}/${gpu.presetsWithPerPixel} bundled presets (${formatPercent(gpu.perPixelLowered, gpu.presetsWithPerPixel)})`,
  );
  for (const fallback of gpu.perPixelFallbacks) {
    console.log(`  CPU fallback: ${fallback.id} (${fallback.blocker})`);
  }
  console.log(
    `GPU per-point lowering: ${gpu.wavePerPointLowered}/${gpu.wavesWithPerPoint} enabled custom waves (${formatPercent(gpu.wavePerPointLowered, gpu.wavesWithPerPoint)})`,
  );
  for (const [blocker, count] of Object.entries(gpu.waveBlockerCounts).sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  blocked: ${count} (${blocker})`);
  }
  console.log('');
  console.log('Promoted parity results (measured-results.json):');
  const parityEntries = Object.entries(parity);
  if (parityEntries.length === 0) console.log('  none');
  for (const [status, count] of parityEntries) {
    console.log(`  ${status}: ${count}`);
  }
  console.log('');
  console.log('Next slices (docs/FRONTIER.md):');
  console.log(
    '  1. GPU equation runtime — decide whether carried per-point state can be executed on the GPU; keep the rest on CPU.',
  );
  console.log(
    '     Evaluator: bun run test tests/unit/gpu-field-tier-differential.test.ts',
  );
  if ((parity.fail ?? 0) > 0) {
    console.log(
      '  2. Parity floor — trace the failing promoted presets to commits (docs/MILKDROP_PROJECTM_PARITY_PLAN.md#open-work).',
    );
    console.log('     Evaluator: bun run parity:suite');
  }
  console.log(
    '  3. Deterministic export — add audio muxing and A/V offset, then 1:1 and 4K60 (bun run lab:export-determinism).',
  );
  console.log(
    '  4. Closed-loop AI remix — freeze a held-out remix family baseline.',
  );
  console.log(
    '  5. Preset debugger — finish live WGSL inspection and tier-diff.',
  );
}

function main(argv: string[]) {
  const report = buildFrontierReport();
  if (argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  printSummary(report);
}

if (import.meta.main) {
  main(process.argv.slice(2));
}
