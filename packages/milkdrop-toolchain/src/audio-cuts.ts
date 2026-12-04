/**
 * Cutting one audio link out of a preset: `zoom` stops following `bass`,
 * and everything else the preset draws keeps following what it followed.
 *
 * The links are the dataflow analysis's own (preset-dataflow.ts): for each
 * built-in control the program decides, the audio signals that reach it.
 * A cut is a rewrite of the compiled IR, never of the author's source, so
 * the draft, its share link and the file on disk stay as they are.
 *
 * How a cut works. Holding `bass` steady for the whole frame would cut it
 * from every control, so the rewrite runs a second copy of the per-frame
 * code that computes the control, a shadow, in which the cut signals are
 * held at their resting level and every variable that copy writes is
 * renamed so the real program never sees it:
 *
 *     stimscut0_zoom = zoom;                 // prologue: the frame's base
 *     …the preset's per-frame code, untouched…
 *     stimscut0_zoom = stimscut0_zoom + 0.1*1;  // the shadow, bass held at 1
 *     zoom = stimscut0_zoom;                 // epilogue: draw the cut value
 *
 * The shadow holds only the statements the control's value can depend on
 * (a backward slice over whole top-level statements, closed over everything
 * those statements write, so a variable's write history is whole). Renamed
 * built-ins and signals are reset from their frame base in the prologue, as
 * the VM resets the real ones; renamed persistent variables (user variables,
 * q and t registers) carry their own history from frame to frame, seeded
 * from the real values after init.
 *
 * What it refuses, rather than cut wrongly:
 * - a control per-pixel code writes (the mesh varies it per vertex);
 * - a slice that writes megabuf/gmegabuf (the shadow would overwrite real
 *   memory) or a q register a wave, shape or per-pixel pass also writes
 *   (the shadow could not see those writes);
 * - any cut whose result the analysis does not confirm: re-analysed, the
 *   control must have lost exactly the cut signals and every other control
 *   and drawn part must follow exactly what it followed before. That check
 *   catches a signal that still arrives another way (the random stream,
 *   memory, a register a wave writes) and a cut value read downstream.
 *
 * A `rand()` in the shadow draws from the preset's one random stream, so
 * randomised details pick different numbers with a cut on than without:
 * still deterministic for a given set of cuts, not identical to uncut.
 */
import type {
  MilkdropCompiledStatement,
  MilkdropExpressionNode,
  MilkdropProgramBlock,
} from './common-types.ts';
// The table itself, not the compiler barrel (see preset-dataflow.ts).
import { DEFAULT_MILKDROP_STATE } from './compiler/default-state.ts';
import type { MilkdropPresetIR } from './compiler-types.ts';
import { normalizeProgramAssignmentTarget } from './field-normalization.ts';
import {
  AUDIO_SIGNALS,
  analyzePresetDataflow,
  CLOCK_SIGNALS,
  controlAudio,
  drawnPartAudio,
  frameValueName,
  POINTER_SIGNALS,
  type PresetDataflow,
} from './preset-dataflow.ts';

/** One link to cut: `control` stops following `signal`. */
export type AudioCut = { control: string; signal: string };

/** Why a link cannot be cut. */
export type AudioCutRefusal =
  /** The analysis finds no such link in this compile. */
  | 'not-a-link'
  /** Per-pixel code writes the control: it varies across the mesh. */
  | 'per-pixel'
  /** Computing the control writes megabuf/gmegabuf memory. */
  | 'memory'
  /** Computing it writes a q register a wave, shape or per-pixel pass also
   * writes. */
  | 'shared-register'
  /** Re-analysed, the signal still reaches the control another way. */
  | 'leaks'
  /** Re-analysed, the cut would change some other control or drawn part. */
  | 'side-effects';

export type AudioLinkTarget = {
  /** `zoom`, `wave_r`, …; `wave_0`, `shape_2` for a custom wave or shape. */
  target: string;
  kind: 'control' | 'wave' | 'shape';
  /** The audio signals reaching it, sorted. */
  signals: string[];
  /** Null when a cut can be tried; otherwise why it cannot. Waves and shapes
   * cannot be cut yet. A control can still be refused when tried, by the
   * re-analysis (`leaks`, `side-effects`) or the slice (`memory`,
   * `shared-register`). */
  blocked: 'per-pixel' | 'wave' | 'shape' | null;
};

export type AudioCutOutcome = {
  /** The rewritten IR, or the input itself when nothing was cut. */
  ir: MilkdropPresetIR;
  applied: AudioCut[];
  refused: Array<{ cut: AudioCut; reason: AudioCutRefusal }>;
  /**
   * Renamed persistent variables and the real variable each mirrors. The
   * rewritten init seeds them after a preset (re)starts; a host swapping
   * the cut into a running preset copies the live values instead.
   */
  seeds: Array<{ shadow: string; source: string }>;
};

/** Prefix of every variable a cut adds; nothing a preset writes uses it. */
export const AUDIO_CUT_PREFIX = 'stimscut';

const MEMORY = '__memory';
const SLOT_STATE_KEY = /^(?:custom_wave|shape|wavecode|shapecode)_/u;
const Q_REGISTER = /^q\d+$/u;
/** Calls that write megabuf/gmegabuf without an `=`. */
const MEMORY_WRITERS = new Set(['memcpy', 'memset', 'freembuf']);
/** Calls that read it: a slice through one includes every memory write. */
const MEMORY_READERS = new Set(['megabuf', 'gmegabuf', 'memcpy']);

const keyOf = (name: string) =>
  name.startsWith('__') ? name : normalizeProgramAssignmentTarget(name);

/** Resting levels: bass, mid, treble and vol sit near 1 (the track's own
 * average) in MilkDrop's relative scale; the harmonic/percussive split is
 * neutral at 1 and 0.5 (createDefaultSignalEnv); everything else, beats,
 * flux and waveform samples, rests at 0. */
const RESTING_AT_ONE = new Set([
  'bass',
  'mid',
  'med',
  'mids',
  'treb',
  'att',
  'treble',
  'bass_att',
  'mid_att',
  'med_att',
  'mids_att',
  'treb_att',
  'treble_att',
  'bassatt',
  'midatt',
  'midsatt',
  'trebleatt',
  'vol',
  'vol_att',
  'percussive',
  'harmonic',
  'percussive_low',
  'percussive_mid',
  'percussive_high',
  'percussivelow',
  'percussivemid',
  'percussivehigh',
]);
const RESTING_AT_HALF = new Set(['percussive_ratio', 'percussiveratio']);

/** The value a cut holds `signal` at. */
export function audioCutRestingLevel(signal: string): number {
  const key = keyOf(signal.toLowerCase());
  if (RESTING_AT_ONE.has(key)) return 1;
  if (RESTING_AT_HALF.has(key)) return 0.5;
  return 0;
}

/** Built-in controls the panel can list: preset-wide, not per-slot. */
function controlKeys(ir: MilkdropPresetIR): string[] {
  const keys = new Set<string>();
  for (const key of Object.keys(DEFAULT_MILKDROP_STATE)) keys.add(key);
  for (const key of Object.keys(ir.numericFields)) keys.add(keyOf(key));
  return [...keys].filter((key) => !SLOT_STATE_KEY.test(key)).sort();
}

/**
 * Every audio link the analysis finds in a compile: each control and each
 * enabled custom wave or shape the audio reaches, with its signals. Controls
 * come first, alphabetically, then waves and shapes in slot order.
 */
export function audioLinkTargets(
  ir: MilkdropPresetIR,
  dataflow: PresetDataflow = analyzePresetDataflow(ir),
): AudioLinkTarget[] {
  const targets: AudioLinkTarget[] = [];
  for (const key of controlKeys(ir)) {
    const signals = controlAudio(dataflow, key);
    if (!signals?.length) continue;
    targets.push({
      target: key,
      kind: 'control',
      signals: [...signals],
      blocked: frameValueName(dataflow, key) ? null : 'per-pixel',
    });
  }
  for (const [part, signals] of drawnPartAudio(ir, dataflow)) {
    if (part === 'per_pixel' || signals.length === 0) continue;
    const kind = part.startsWith('wave_') ? 'wave' : 'shape';
    targets.push({ target: part, kind, signals: [...signals], blocked: kind });
  }
  return targets;
}

// --- Reading and rewriting statements --------------------------------------

type Access = { reads: Set<string>; writes: Set<string> };

function collectNode(node: MilkdropExpressionNode, access: Access) {
  switch (node.type) {
    case 'literal':
      return;
    case 'identifier':
      access.reads.add(keyOf(node.name));
      return;
    case 'unary':
      collectNode(node.operand, access);
      return;
    case 'binary':
      if (node.operator === '=') {
        if (node.left.type === 'identifier') {
          access.writes.add(keyOf(node.left.name));
        } else {
          if (node.left.type === 'call') access.writes.add(MEMORY);
          collectNode(node.left, access);
        }
        collectNode(node.right, access);
        return;
      }
      collectNode(node.left, access);
      collectNode(node.right, access);
      return;
    case 'call':
      if (MEMORY_WRITERS.has(node.name.toLowerCase()))
        access.writes.add(MEMORY);
      if (MEMORY_READERS.has(node.name.toLowerCase())) access.reads.add(MEMORY);
      for (const arg of node.args) collectNode(arg, access);
  }
}

function collectStatement(
  statement: MilkdropCompiledStatement,
  access: Access,
) {
  if (statement.control) {
    const { count, condition, body } = statement.control;
    if (count) collectNode(count, access);
    if (condition) collectNode(condition, access);
    for (const inner of body) collectStatement(inner, access);
    return;
  }
  collectNode(statement.expression, access);
  if (statement.target === '__control') return;
  if (statement.targetExpression) {
    access.writes.add(MEMORY);
    collectNode(statement.targetExpression, access);
    return;
  }
  access.writes.add(keyOf(statement.target));
}

function accessOf(statement: MilkdropCompiledStatement): Access {
  const access: Access = { reads: new Set(), writes: new Set() };
  collectStatement(statement, access);
  return access;
}

function writesOf(blocks: readonly MilkdropProgramBlock[]): Set<string> {
  const writes = new Set<string>();
  for (const block of blocks) {
    for (const statement of block.statements) {
      for (const name of accessOf(statement).writes) writes.add(name);
    }
  }
  return writes;
}

type Renaming = {
  shadow: (name: string) => string;
  renamed: ReadonlySet<string>;
  held: ReadonlyMap<string, number>;
};

function renameNode(
  node: MilkdropExpressionNode,
  renaming: Renaming,
): MilkdropExpressionNode {
  switch (node.type) {
    case 'literal':
      return node;
    case 'identifier': {
      const key = keyOf(node.name);
      if (renaming.renamed.has(key)) {
        return { type: 'identifier', name: renaming.shadow(key) };
      }
      const held = renaming.held.get(key);
      return held === undefined ? node : { type: 'literal', value: held };
    }
    case 'unary':
      return { ...node, operand: renameNode(node.operand, renaming) };
    case 'binary':
      return {
        ...node,
        left: renameNode(node.left, renaming),
        right: renameNode(node.right, renaming),
      };
    case 'call':
      return {
        ...node,
        args: node.args.map((arg) => renameNode(arg, renaming)),
      };
  }
}

function renameStatement(
  statement: MilkdropCompiledStatement,
  renaming: Renaming,
): MilkdropCompiledStatement {
  const target =
    statement.target === '__control' || statement.targetExpression
      ? statement.target
      : renaming.renamed.has(keyOf(statement.target))
        ? renaming.shadow(keyOf(statement.target))
        : statement.target;
  const renamed: MilkdropCompiledStatement = {
    ...statement,
    target,
    expression: renameNode(statement.expression, renaming),
  };
  if (statement.targetExpression) {
    renamed.targetExpression = renameNode(statement.targetExpression, renaming);
  }
  if (statement.control) {
    const { count, condition, body } = statement.control;
    renamed.control = {
      ...statement.control,
      ...(count ? { count: renameNode(count, renaming) } : {}),
      ...(condition ? { condition: renameNode(condition, renaming) } : {}),
      body: body.map((inner) => renameStatement(inner, renaming)),
    };
  }
  return renamed;
}

const assign = (
  target: string,
  expression: MilkdropExpressionNode,
): MilkdropCompiledStatement => ({
  target,
  expression,
  line: 0,
  source: `${target} = ${
    expression.type === 'identifier'
      ? expression.name
      : expression.type === 'literal'
        ? expression.value
        : '…'
  }`,
});

// --- Building one control's shadow ------------------------------------------

type Shadow = {
  control: string;
  signals: string[];
  prologue: MilkdropCompiledStatement[];
  body: MilkdropCompiledStatement[];
  epilogue: MilkdropCompiledStatement[];
  init: MilkdropCompiledStatement[];
  seeds: Array<{ shadow: string; source: string }>;
};

function buildShadow(
  ir: MilkdropPresetIR,
  control: string,
  signals: readonly string[],
  slot: number,
  sharedWrites: ReadonlySet<string>,
  frameReset: ReadonlySet<string>,
): Shadow | AudioCutRefusal {
  const statements = ir.programs.perFrame.statements;
  const accesses = statements.map(accessOf);
  // The backward slice: every statement writing something the control (or
  // an included statement) reads, closed over what included statements
  // write, so each renamed variable's whole write history is in the shadow.
  const needed = new Set([control]);
  const included = new Set<number>();
  let grew = true;
  while (grew) {
    grew = false;
    accesses.forEach((access, index) => {
      if (included.has(index)) return;
      if (![...access.writes].some((name) => needed.has(name))) return;
      included.add(index);
      for (const name of access.reads) needed.add(name);
      for (const name of access.writes) needed.add(name);
      grew = true;
    });
  }
  const renamed = new Set<string>();
  for (const index of included) {
    for (const name of accesses[index]?.writes ?? []) renamed.add(name);
  }
  // Nothing at the top level of per-frame code decides it after all.
  if (!renamed.has(control)) return 'not-a-link';
  if (renamed.has(MEMORY)) return 'memory';
  for (const name of renamed) {
    if (Q_REGISTER.test(name) && sharedWrites.has(name)) {
      return 'shared-register';
    }
  }
  const prefix = `${AUDIO_CUT_PREFIX}${slot}_`;
  const held = new Map(
    signals.map((signal) => [keyOf(signal), audioCutRestingLevel(signal)]),
  );
  const renaming: Renaming = {
    shadow: (name) => `${prefix}${name}`,
    renamed,
    held,
  };
  const prologue: MilkdropCompiledStatement[] = [];
  const init: MilkdropCompiledStatement[] = [];
  const seeds: Shadow['seeds'] = [];
  for (const name of [...renamed].sort()) {
    const shadow = renaming.shadow(name);
    if (frameReset.has(name)) {
      // Reset every frame, like the real one: from the frame's base, or the
      // resting level when it is a cut signal the preset also writes.
      const level = held.get(name);
      prologue.push(
        assign(
          shadow,
          level === undefined
            ? { type: 'identifier', name }
            : { type: 'literal', value: level },
        ),
      );
    } else {
      init.push(assign(shadow, { type: 'identifier', name }));
      seeds.push({ shadow, source: name });
    }
  }
  return {
    control,
    signals: [...signals],
    prologue,
    body: [...included]
      .sort((a, b) => a - b)
      .map((index) =>
        renameStatement(
          statements[index] as MilkdropCompiledStatement,
          renaming,
        ),
      ),
    epilogue: [
      assign(control, { type: 'identifier', name: renaming.shadow(control) }),
    ],
    init,
    seeds,
  };
}

function withShadows(
  ir: MilkdropPresetIR,
  shadows: readonly Shadow[],
): MilkdropPresetIR {
  if (shadows.length === 0) return ir;
  const perFrame = ir.programs.perFrame;
  const init = ir.programs.init;
  const block = (
    original: MilkdropProgramBlock,
    statements: MilkdropCompiledStatement[],
  ): MilkdropProgramBlock => ({
    ...original,
    statements,
    // The added code, so a signature over sourceLines tells the two apart.
    sourceLines: [
      ...original.sourceLines,
      ...statements
        .slice(original.statements.length)
        .map((statement) => `// cut: ${statement.source}`),
    ],
  });
  const perFrameStatements = [
    ...shadows.flatMap((shadow) => shadow.prologue),
    ...perFrame.statements,
    ...shadows.flatMap((shadow) => shadow.body),
    ...shadows.flatMap((shadow) => shadow.epilogue),
  ];
  return {
    ...ir,
    programs: {
      ...ir.programs,
      init: block(init, [
        ...init.statements,
        ...shadows.flatMap((shadow) => shadow.init),
      ]),
      perFrame: {
        ...perFrame,
        statements: perFrameStatements,
        sourceLines: [
          ...perFrame.sourceLines,
          ...shadows.map(
            (shadow) =>
              `// cut: ${shadow.control} holds ${shadow.signals.join(', ')}`,
          ),
        ],
      },
    },
  };
}

// --- Checking a rewrite against the analysis --------------------------------

type Readings = Map<string, string>;

function readingsOf(ir: MilkdropPresetIR, keys: readonly string[]): Readings {
  const dataflow = analyzePresetDataflow(ir);
  const readings: Readings = new Map();
  for (const key of keys) {
    readings.set(`control:${key}`, (controlAudio(dataflow, key) ?? []).join());
  }
  for (const [part, signals] of drawnPartAudio(ir, dataflow)) {
    readings.set(`part:${part}`, signals.join());
  }
  return readings;
}

/** What the rewrite must read: the original, less each cut signal on its
 * control. Null when it does; otherwise which way it is off. */
function checkRewrite(
  before: Readings,
  after: Readings,
  shadows: readonly Shadow[],
): 'leaks' | 'side-effects' | null {
  const cutOn = new Map(
    shadows.map((shadow) => [`control:${shadow.control}`, shadow.signals]),
  );
  let verdict: 'leaks' | 'side-effects' | null = null;
  for (const [key, reading] of before) {
    const cut = cutOn.get(key);
    const expected = cut
      ? reading
          .split(',')
          .filter((signal) => signal && !cut.includes(signal))
          .join()
      : reading;
    const actual = after.get(key) ?? '';
    if (actual === expected) continue;
    if (cut && cut.some((signal) => actual.split(',').includes(signal))) {
      return 'leaks';
    }
    verdict = 'side-effects';
  }
  return verdict;
}

// --- The entry point ----------------------------------------------------------

const outcomes = new WeakMap<MilkdropPresetIR, Map<string, AudioCutOutcome>>();
/** Sets of cuts remembered per compile: a visitor toggling links goes back
 * and forth among a few; past this the oldest is recomputed if asked again.
 * The other Maps and Sets here are per call, bounded by the one preset. */
const MAX_CUT_SETS_PER_COMPILE = 32;

const cutKey = (cuts: readonly AudioCut[]) =>
  [
    ...new Set(
      cuts.map((cut) => `${keyOf(cut.control)}\u0000${keyOf(cut.signal)}`),
    ),
  ]
    .sort()
    .join('\u0001');

/**
 * Rewrites `ir` so each control in `cuts` stops following its cut signals,
 * refusing any cut it cannot make exactly (see the module comment). Cuts on
 * one control are made together; a refusal refuses every cut on that
 * control. Memoised per IR and set of cuts.
 */
export function cutAudioLinks(
  ir: MilkdropPresetIR,
  cuts: readonly AudioCut[],
): AudioCutOutcome {
  const key = cutKey(cuts);
  let cache = outcomes.get(ir);
  const cached = cache?.get(key);
  if (cached) return cached;
  const outcome = computeCuts(ir, cuts);
  if (!cache) {
    cache = new Map();
    outcomes.set(ir, cache);
  }
  if (cache.size >= MAX_CUT_SETS_PER_COMPILE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, outcome);
  return outcome;
}

function computeCuts(
  ir: MilkdropPresetIR,
  cuts: readonly AudioCut[],
): AudioCutOutcome {
  const none: AudioCutOutcome = { ir, applied: [], refused: [], seeds: [] };
  if (cuts.length === 0) return none;
  const dataflow = analyzePresetDataflow(ir);
  const byControl = new Map<string, AudioCut[]>();
  const refused: AudioCutOutcome['refused'] = [];
  for (const raw of cuts) {
    const cut = {
      control: keyOf(raw.control.toLowerCase()),
      signal: keyOf(raw.signal.toLowerCase()),
    };
    const group = byControl.get(cut.control) ?? [];
    if (group.some((other) => other.signal === cut.signal)) continue;
    group.push(cut);
    byControl.set(cut.control, group);
  }

  const keys = controlKeys(ir);
  const before = readingsOf(ir, keys);
  const sharedWrites = writesOf([
    ir.programs.perPixel,
    ...ir.customWaves.flatMap((wave) => [
      wave.programs.perFrame,
      wave.programs.perPoint,
    ]),
    ...ir.customShapes.map((shape) => shape.programs.perFrame),
  ]);
  const frameReset = new Set<string>([
    ...keys,
    ...Object.keys(DEFAULT_MILKDROP_STATE),
    ...AUDIO_SIGNALS,
    ...CLOCK_SIGNALS,
    ...POINTER_SIGNALS,
  ]);
  // The VM keeps `basstime` as a user accumulator despite its default.
  frameReset.delete('basstime');

  const accepted: Shadow[] = [];
  let slot = 0;
  for (const [control, group] of byControl) {
    const refuse = (reason: AudioCutRefusal, which = group) => {
      for (const cut of which) refused.push({ cut, reason });
    };
    const reaching = controlAudio(dataflow, control) ?? [];
    const real = group.filter((cut) => reaching.includes(cut.signal));
    refuse(
      'not-a-link',
      group.filter((cut) => !reaching.includes(cut.signal)),
    );
    if (real.length === 0) continue;
    if (!frameValueName(dataflow, control)) {
      refuse('per-pixel', real);
      continue;
    }
    const shadow = buildShadow(
      ir,
      control,
      real.map((cut) => cut.signal),
      slot,
      sharedWrites,
      frameReset,
    );
    if (typeof shadow === 'string') {
      refuse(shadow, real);
      continue;
    }
    const verdict = checkRewrite(
      before,
      readingsOf(withShadows(ir, [shadow]), keys),
      [shadow],
    );
    if (verdict) {
      refuse(verdict, real);
      continue;
    }
    accepted.push(shadow);
    slot += 1;
  }
  if (accepted.length === 0) return { ...none, refused };

  const rewritten = withShadows(ir, accepted);
  // Each shadow passed alone and touches only its own renamed variables
  // and its control; check the whole set too rather than assume it.
  if (accepted.length > 1) {
    const verdict = checkRewrite(before, readingsOf(rewritten, keys), accepted);
    if (verdict) {
      for (const shadow of accepted) {
        for (const signal of shadow.signals) {
          refused.push({
            cut: { control: shadow.control, signal },
            reason: verdict,
          });
        }
      }
      return { ...none, refused };
    }
  }
  return {
    ir: rewritten,
    applied: accepted.flatMap((shadow) =>
      shadow.signals.map((signal) => ({ control: shadow.control, signal })),
    ),
    refused,
    seeds: accepted.flatMap((shadow) => shadow.seeds),
  };
}
