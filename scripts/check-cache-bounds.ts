/**
 * Detect new unbounded growth containers — the "map/set that only ever grows"
 * pattern the #1105–#1111 bounding series kept chasing (compiled-preset
 * warmup, preview caches, idle renderer pools, source-diff memory, offscreen
 * identicons all shipped unbounded and had to be bounded reactively).
 *
 * Diff-scoped, mirroring check-unused-exports.ts: only flags NEW runtime
 * `new Map(` / `new Set(` / `new WeakMap(` constructions added in the current
 * uncommitted change. A new container must share its file with an explicit
 * bound mechanism (a MAX_* / *_LIMIT / capacity / maxSize constant or an
 * evict/clear call) or the check flags it for review.
 *
 * Limitations (by design): a new unbounded container in a file that already
 * contains some other bound signal passes, and `Map`/`Set` used as pure types
 * are ignored. It is an advisory tripwire, not proof of boundedness — the
 * author either adds a bound or allowlists the container with a reason.
 *
 * Advisory by default; pass `--strict` to fail the gate. Run via
 * `bun run check:cache-bounds`.
 */
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const STRICT = process.argv.includes('--strict');

// Only application code is scanned; tooling keeps its own bounds. The
// workspace packages' sources ship in the app bundle, so they count.
const SCANNED = /^(?:src\/|packages\/[^/]+\/src\/)/;
const CONTAINER_RE = /\bnew\s+(?:Map|Set|WeakMap)\s*\(/;
// Bound evidence shared with the file that declares a new container.
const BOUND_RE = /MAX_[A-Z0-9_]+|_LIMIT\b|maxSize|capacity|evict\(|\.clear\(/i;
const COMMENT_START_RE = /^\s*(?:\/\/|\*|\/\*)/;

// Allowlist entries: `path: reason`. A container listed here is presumed
// bounded for a documented reason and never flagged.
const ALLOWED: Record<string, string> = {
  'packages/milkdrop-toolchain/src/compiler/eel-function-table.ts':
    'GPU_FIELD_FUNCTION_NAMES is derived once from the fixed, finite EEL_FUNCTIONS table at module load — it never grows at runtime.',
  'src/js/frontend/perform-pins.ts':
    'PINNABLE_BY_TARGET is a lookup index over the fixed PINNABLE_FIELDS literal, built once at module load — it is a table, not a cache.',
  'src/js/frontend/PerformSurface.tsx':
    'The only container is a Set derived inside a render/poll callback to de-duplicate the current modulator targets; it is rebuilt from scratch each time and never accumulates.',
  'src/js/milkdrop/feedback-manager-webgpu-composite-nodes.ts':
    'Copy of one shader env, built once per node graph and dropped with it.',
  'src/js/milkdrop/feedback-manager-webgpu-shader-expressions.ts':
    'RENDER_TARGET_SHADER_SOURCES is a fixed list of names, never added to.',
  'src/js/milkdrop/warp-sample-transform.ts':
    'WARP_TRANSFORM_TARGETS is a five-element literal of MilkDrop variable names (cx/cy/sx/sy/zoomexp) fixed at module load — a lookup table for the per-pixel gate, not a cache.',
  'src/js/milkdrop/preset-knobs.ts':
    'RESERVED is the fixed set of built-in field and input names, built once at module load from builtin-docs and the default state table; the per-call maps in findPresetKnobs are bounded by the source being scanned.',
  'src/js/milkdrop/preset-lineage.ts':
    'buildForkTree builds per-call Maps/Sets over one family (bounded by its members) and discards them on return; familiesCache is a WeakMap keyed by the catalog array.',
  'packages/milkdrop-toolchain/src/milkdrop2-export.ts':
    'MILKDROP2_STIMS_KEYS is a fixed set built once at module load from the MilkDrop 2 field table, and `known` is a per-call Set over one slot-order table — lookup tables, not caches.',
  'packages/milkdrop-toolchain/src/preset-dataflow.ts':
    'AUDIO/CLOCK/POINTER are fixed name literals built at module load; every other Map/Set is a per-call dependency set inside analyzePresetDataflow, bounded by the variables and inputs of the one preset being analysed and discarded on return.',
  'packages/milkdrop-toolchain/src/perceptual-channels.ts':
    'NOT_A_CONTROL is a fixed literal and CONTROL_CHANNELS is built once from the fixed CLAIMS table at module load; the Sets in writtenControls, channelProfile and couplingTokens are per-call, bounded by one preset’s controls and the four channels, and discarded on return.',
  'src/js/milkdrop/overlay/editor-pane-tune.ts':
    'Both Sets are per call and discarded on return: the audio signals that reach one control, and the fields of the one custom wave or shape shown.',
  'src/js/milkdrop/overlay/editor-pane-outline.ts':
    'Every Set is per repaint over one preset: the parts already tagged or given Solo/Mute, and one part’s signal names. Each is rebuilt from the buffer on every paint and discarded, so it is bounded by the outline it describes; expandedShaderStages holds at most the two shader stages.',
  'packages/milkdrop-toolchain/src/compiler/shader-analysis-glsl.ts':
    'TEMPLATE_OWNED_TARGETS is a two-element literal fixed at module load, and declaredLocals is a per-call Set scoped to one shader program — both are bounded by the source they read, not by runtime accumulation.',
  'src/js/milkdrop/overlay/editor-codemirror.ts':
    'MILKDROP_DOC_LOOKUP and the completion arrays derive once at module load from the constant builtin-docs table; they are fixed lookup tables, not growth containers.',
  'src/js/milkdrop/overlay/editor-language.ts':
    'The SHADER_* word sets are fixed vocabulary literals built once at module load (the GLSL/HLSL keywords, types, stage variables, and intrinsics the highlighter recognises) — lookup tables derived from the shader translation layer, never grown at runtime.',
  'packages/gamepad-navigation/src/keys.ts':
    'BACK_KEYS, ENTER_KEYS and the two legacy key-code sets are fixed literals of remote key names and codes, built once at module load — lookup tables, never written to.',
  'src/js/core/services/stage-utilities.ts':
    'The only container is the subscription set for useSyncExternalStore: one entry per mounted StageUtilitiesOverlay, removed by the unsubscribe the hook returns on unmount — bounded by the component lifecycle, not accumulation.',
};

type DiffLine = { kind: 'file' | 'hunk' | 'added' | 'other'; text: string };

function parseDiff(output: string): DiffLine[] {
  return output
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line): DiffLine => {
      if (line.startsWith('+++')) {
        return { kind: 'file', text: line };
      }
      if (line.startsWith('@@')) {
        return { kind: 'hunk', text: line };
      }
      if (line.startsWith('+')) {
        return { kind: 'added', text: line.slice(1) };
      }
      return { kind: 'other', text: line };
    });
}

function getDiff(): DiffLine[] {
  let output = '';
  try {
    output = execSync('git diff --no-color --unified=0', { encoding: 'utf8' });
  } catch {}
  try {
    output +=
      '\n' +
      execSync('git diff --cached --no-color --unified=0', {
        encoding: 'utf8',
      });
  } catch {}
  return parseDiff(output);
}

function fileHasBoundEvidence(absPath: string): boolean {
  try {
    return BOUND_RE.test(readFileSync(absPath, 'utf8'));
  } catch {
    return false;
  }
}

const flags: string[] = [];
let currentFile: string | null = null;

for (const line of getDiff()) {
  if (line.kind === 'file') {
    const match = line.text.match(/^\+{3}\s+b\/(.+)$/);
    currentFile = match ? match[1].trim() : null;
    continue;
  }
  if (line.kind !== 'added' || currentFile === null) continue;
  if (!SCANNED.test(currentFile)) continue;
  if (!/\.(?:ts|tsx|js|jsx)$/.test(currentFile)) continue;
  if (COMMENT_START_RE.test(line.text)) continue;
  if (!CONTAINER_RE.test(line.text)) continue;

  if (ALLOWED[currentFile]) continue;

  const absPath = `${process.cwd()}/${currentFile}`;
  if (fileHasBoundEvidence(absPath)) continue;

  flags.push(
    `  ${currentFile}: ${line.text.trim()}\n` +
      `    New growth container without a bound in the same file. Add a ` +
      `MAX_* / *_LIMIT / capacity / maxSize constant with eviction, or an ` +
      `allowlist entry with a reason in scripts/check-cache-bounds.ts.`,
  );
}

if (flags.length === 0) {
  console.log('✔ No new unbounded growth containers in the current diff');
  process.exit(0);
}

console.error(
  `✖ ${flags.length} new growth container(s) without a visible bound:\n`,
);
for (const flag of flags) console.error(`${flag}\n`);
console.error(
  '  Bounding rule: every cache/pool gets a key, an eviction path, and a ' +
    'limit at write time — see the #1105–#1111 bounding series.',
);
if (STRICT) process.exit(1);
process.exit(0);
