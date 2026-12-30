/**
 * Decides whether one MilkDrop program block can run as a GPU field program,
 * and lowers it if so.
 *
 * A per-pixel or per-point block is a scalar EEL program the CPU tier runs
 * once per mesh vertex or wave sample. The GPU tiers instead want it as a
 * shader body evaluated for every vertex in parallel, which is only sound
 * when the block reads nothing but its own inputs: this module classifies
 * every identifier the block touches as a seeded state slot, a per-frame
 * signal, a per-frame register input, or a per-invocation temporary, and
 * returns null the moment one cannot be placed. Returning null is the normal,
 * safe outcome — the caller keeps that program on the CPU path.
 *
 * It deliberately owns only the classification and the expression lowering.
 * Which state slots exist for a given call site comes from the caller
 * (gpu-descriptor-plan.ts), the WGSL text is emitted by the renderer backends
 * from the descriptor this returns, and which EEL calls have a GPU form is
 * the shared function table's business, not this module's.
 */
import type {
  MilkdropExpressionNode,
  MilkdropProgramBlock,
} from '../common-types.ts';
import type {
  MilkdropGpuFieldExpression,
  MilkdropGpuFieldProgramDescriptor,
  MilkdropGpuFieldStatement,
} from '../compiler-types.ts';
import { GPU_FIELD_FUNCTION_NAMES } from './eel-function-table.ts';

/**
 * State the per-pixel (mesh warp) function declares before the program runs:
 * the vertex's position plus MilkDrop's warp-transform outputs. Writes land in
 * those slots instead of a fresh local.
 */
export const GPU_FIELD_MESH_STATE_IDENTIFIERS: ReadonlySet<string> = new Set([
  'x',
  'y',
  'rad',
  'ang',
  'zoom',
  'zoomexp',
  'rot',
  'warp',
  'warp_scale',
  'cx',
  'cy',
  'sx',
  'sy',
  'dx',
  'dy',
]);

/**
 * State a custom wave's per-point function declares: only the point's
 * position (the caller adds sample/value/colour via
 * `additionalStateIdentifiers`). The warp-transform names above are NOT state
 * here — `dx`, `dy`, `zoom` in a per-point block are the preset's own locals.
 * When the mesh set was applied to every program, a wave writing `dx` lowered
 * to an assignment of `fieldTranslateX`, a name the point function never
 * declares, and the WGSL module failed to parse ("unresolved value
 * 'fieldTranslateX'"): 50 corpus presets (31 bundled) lost that wave's whole
 * render pipeline — measured 2026-09-15.
 */
export const GPU_FIELD_POINT_STATE_IDENTIFIERS: ReadonlySet<string> = new Set([
  'x',
  'y',
  'rad',
  'ang',
]);

const GPU_FIELD_SIGNAL_ALIAS_MAP = new Map<string, string>([
  ['time', 'time'],
  ['frame', 'frame'],
  ['fps', 'fps'],
  ['aspect', 'aspect'],
  ['bass', 'bass'],
  ['mid', 'mid'],
  ['mids', 'mids'],
  ['treb', 'treble'],
  ['treble', 'treble'],
  ['bass_att', 'bassAtt'],
  ['bassatt', 'bassAtt'],
  ['mid_att', 'midAtt'],
  ['mids_att', 'midsAtt'],
  ['midsatt', 'midsAtt'],
  ['treb_att', 'trebleAtt'],
  ['treble_att', 'trebleAtt'],
  ['trebleatt', 'trebleAtt'],
  ['beat', 'beat'],
  ['beat_pulse', 'beatPulse'],
  ['beatpulse', 'beatPulse'],
  ['rms', 'rms'],
  ['vol', 'vol'],
  ['music', 'music'],
  ['weighted_energy', 'weightedEnergy'],
  ['aspectx', 'aspectX'],
  ['aspecty', 'aspectY'],
]);

// Which calls may lower to the GPU field path is derived from the shared
// declarative table: exactly the entries with a `wgslField` renderer.
const GPU_FIELD_FUNCTIONS = GPU_FIELD_FUNCTION_NAMES;

type LowerGpuFieldProgramOptions = {
  /**
   * Names the emitted function declares as writable state before the program
   * runs. Defaults to the mesh-warp set; a custom wave passes
   * {@link GPU_FIELD_POINT_STATE_IDENTIFIERS} so warp-transform names stay
   * ordinary locals.
   */
  stateIdentifiers?: ReadonlySet<string>;
  additionalStateIdentifiers?: Iterable<string>;
  additionalAllowedIdentifiers?: Iterable<string>;
  /**
   * Per-frame register names (`q1`..`q32`) that a per-pixel program may READ as
   * frame constants. A register that is only read (never assigned inside the
   * per-pixel program) lowers to a per-frame uniform input instead of bailing;
   * a register that is assigned stays a per-vertex temporary. Excludes the
   * wave-local `t` bank, which is per-wave state and never a per-pixel input.
   */
  registerInputs?: Iterable<string>;
  /**
   * Whether a per-point block may assign a signal-named local (`vol`, …)
   * before reading it, lowering it as a temporary. Off by default: per-pixel
   * programs keep refusing to turn a signal into a local.
   */
  overwritableSignals?: boolean;
  /**
   * The names whose final values are drawn. A program is rejected when one of
   * them depends on a value carried from one invocation to the next.
   *
   * MilkDrop runs a custom wave's per-point block as a sequential loop over
   * the wave's samples and keeps the block's variables between points, so a
   * block reading a variable before assigning it reads the PREVIOUS point's
   * value. Presets unroll real loops that way: eos-matrix-cube-c steps
   * `t3 = t3 + 1` to draw one cube edge per sample, and
   * flexi-fishbrain-martin-witchery walks its line across the screen with
   * `mx = mx + 0.0002 * cos(ma)`. A vertex shader computes every point in
   * parallel with no such carry, so lowering one of these draws the wave in
   * the wrong place, or on a single spot, rather than failing.
   *
   * A carried value that reaches none of these names (a leftover `monitor`)
   * changes nothing that is drawn, so such a program still lowers. So does one
   * that reads a register it never assigns: that is the same at every point.
   */
  drawnIdentifiers?: Iterable<string>;
};

/** Capacity of the packed per-frame register uniform bank (8 vec4s). */
export const MAX_FIELD_REGISTER_INPUTS = 32;

/** Per-frame registers exposed to per-pixel programs as frame-constant
 * uniform inputs. Covers the full MilkDrop 2 `q1`..`q32` bank (measured
 * 2026-08-18: q9+ reads were the sole lowering blocker for 75 of the 203
 * still-unlowered bundled presets). The per-wave `t` bank stays excluded —
 * it is per-wave state, never a per-pixel input. */
export const PER_FRAME_FIELD_REGISTER_INPUTS = Array.from(
  { length: 32 },
  (_, index) => `q${index + 1}`,
);

/** Viewport/mesh builtins a per-pixel program may read as frame constants
 * (`pixelsx`/`pixelsy` are the render resolution, `meshx`/`meshy` the warp
 * mesh dimensions). Passed as `additionalAllowedIdentifiers` by the per-pixel
 * descriptor-plan call only — the custom-wave WGSL scope does not bind them. */
export const PER_PIXEL_VIEWPORT_BUILTIN_INPUTS = [
  'pixelsx',
  'pixelsy',
  'meshx',
  'meshy',
];

/** MilkDrop initialises `pi`/`e` as ordinary overwritable variables, and a
 * handful of presets assign them (`pi = 3.14159`, `pi = asin(1)`). Such a
 * target lowers to a temporary whose declaration is initialised to the
 * mathematical constant instead of 0, so reads before the first assignment
 * still see the builtin value. */
function isOverwritableConstant(identifier: string) {
  return identifier === 'pi' || identifier === 'e';
}

const GPU_FIELD_SIGNAL_NAMES: ReadonlySet<string> = new Set(
  [...GPU_FIELD_SIGNAL_ALIAS_MAP.values()].map(lowerGpuFieldIdentifier),
);

/**
 * A signal-named local (`vol`, `bass`, `time`, …) is safe as a per-invocation
 * temporary only when the program assigns it before reading it. A read before
 * the first assignment sees the signal (or the previous point's local in a
 * sequential per-point loop), which a zero-initialised temporary cannot match.
 */
function assignsSignalBeforeRead(
  name: string,
  statements: MilkdropProgramBlock['statements'],
  statementReads: readonly ReadonlySet<string>[],
): boolean {
  const firstAssignment = statements.findIndex(
    (statement) => lowerGpuFieldIdentifier(statement.target) === name,
  );
  if (firstAssignment < 0) return false;
  for (let index = 0; index <= firstAssignment; index += 1) {
    if (statementReads[index]?.has(name)) return false;
  }
  return true;
}

function collectGpuFieldIdentifierReads(
  expression: MilkdropExpressionNode,
): Set<string> {
  const reads = new Set<string>();
  const stack: MilkdropExpressionNode[] = [expression];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) break;
    switch (node.type) {
      case 'identifier':
        reads.add(lowerGpuFieldIdentifier(node.name));
        break;
      case 'unary':
        stack.push(node.operand);
        break;
      case 'binary':
        stack.push(node.right, node.left);
        break;
      case 'call':
        for (let i = node.args.length - 1; i >= 0; i--) {
          const arg = node.args[i];
          if (arg) stack.push(arg);
        }
        break;
      case 'literal':
        break;
    }
  }
  return reads;
}

/**
 * A per-pixel program may declare scratch locals with any name it likes —
 * `thresh`, `du`, `rd`, `snee`. They live for one vertex and never persist, so
 * anything that is not already a state slot, a signal, or a constant lowers to
 * a GPU temporary.
 *
 * WHY this is not just `/^[qt]\d+$/` (measured 2026-08-14 over the 1,870-preset
 * corpus): of the 1,139 presets with per-pixel code, 813 failed to lower, and
 * **492 of those — 60.5% — failed solely because they assigned to an
 * ordinarily-named local**. Restricting temporaries to q/t-numbered names was
 * the single largest blocker on the procedural GPU field path.
 *
 * The caller's reserved set (state slots + signals + `pi`/`e` +
 * `additionalAllowedIdentifiers`) is passed in rather than closed over so that
 * the custom-wave path, which injects `sample`/`value1`/`mystery` and friends,
 * keeps treating those as its own bindings instead of silently shadowing them
 * with a zero-initialised local.
 */
const GPU_FIELD_TEMPORARY_PATTERN = /^[a-z_][a-z0-9_]*$/u;

function isGpuFieldTemporary(
  identifier: string,
  reservedIdentifiers: ReadonlySet<string>,
) {
  return (
    GPU_FIELD_TEMPORARY_PATTERN.test(identifier) &&
    !reservedIdentifiers.has(identifier)
  );
}

function lowerGpuFieldIdentifier(identifier: string) {
  const normalized = identifier.toLowerCase();
  if (normalized === 'pi' || normalized === 'e') {
    return normalized;
  }
  if (GPU_FIELD_SIGNAL_ALIAS_MAP.has(normalized)) {
    return GPU_FIELD_SIGNAL_ALIAS_MAP.get(normalized) ?? normalized;
  }
  return normalized;
}

/**
 * The largest whole number milkdropTruncInt keeps. Presets roll their own
 * random numbers with `(sample * 321572340875) % 10000000`; on the GPU that
 * product is clamped to this, every point gets the same number, and
 * hexcollie-hairy-colors drew one line where the CPU draws 512.
 */
const GPU_FIELD_LITERAL_LIMIT = 2147483520;

function lowerGpuFieldExpression(
  expression: MilkdropExpressionNode,
  allowedIdentifiers: Set<string>,
  depth = 0,
): MilkdropGpuFieldExpression | null {
  if (depth > 200) {
    return null;
  }
  switch (expression.type) {
    case 'literal':
      return Math.abs(expression.value) < GPU_FIELD_LITERAL_LIMIT
        ? expression
        : null;
    case 'identifier': {
      const identifier = lowerGpuFieldIdentifier(expression.name);
      return allowedIdentifiers.has(identifier)
        ? { type: 'identifier', name: identifier }
        : null;
    }
    case 'unary': {
      const operand = lowerGpuFieldExpression(
        expression.operand,
        allowedIdentifiers,
        depth + 1,
      );
      return operand
        ? {
            type: 'unary',
            operator: expression.operator,
            operand,
          }
        : null;
    }
    case 'binary': {
      if (expression.operator === '=') {
        return null;
      }
      const left = lowerGpuFieldExpression(
        expression.left,
        allowedIdentifiers,
        depth + 1,
      );
      const right = lowerGpuFieldExpression(
        expression.right,
        allowedIdentifiers,
        depth + 1,
      );
      return left && right
        ? ({
            type: 'binary',
            operator: expression.operator,
            left,
            right,
          } as MilkdropGpuFieldExpression)
        : null;
    }
    case 'call': {
      const name = expression.name.toLowerCase();
      if (!GPU_FIELD_FUNCTIONS.has(name)) {
        return null;
      }
      const args = expression.args
        .map((arg) =>
          lowerGpuFieldExpression(arg, allowedIdentifiers, depth + 1),
        )
        .filter((arg): arg is MilkdropGpuFieldExpression => arg !== null);
      if (args.length !== expression.args.length) {
        return null;
      }
      return { type: 'call', name, args };
    }
    default:
      return null;
  }
}

/** Whether any of `drawn` ends up depending on a local that the program reads
 * before it assigns it: see `drawnIdentifiers`. */
function drawsCarriedValue(
  program: MilkdropProgramBlock,
  statementReads: readonly ReadonlySet<string>[],
  locals: ReadonlySet<string>,
  drawn: readonly string[],
) {
  if (drawn.length === 0) return false;
  const targets = program.statements.map((statement) =>
    lowerGpuFieldIdentifier(statement.target),
  );
  const assigned = new Set(targets);
  // Whether each name, as it stands after the statements so far, holds
  // something a previous point left behind.
  const carried = new Map<string, boolean>();
  targets.forEach((target, index) => {
    let fromPreviousPoint = false;
    for (const read of statementReads[index] ?? []) {
      fromPreviousPoint ||=
        carried.get(read) ?? (locals.has(read) && assigned.has(read));
    }
    carried.set(target, fromPreviousPoint);
  });
  return drawn.some((name) => carried.get(name) === true);
}

export function lowerGpuFieldProgram(
  program: MilkdropProgramBlock,
  {
    stateIdentifiers: baseStateIdentifiers = GPU_FIELD_MESH_STATE_IDENTIFIERS,
    additionalStateIdentifiers = [],
    additionalAllowedIdentifiers = [],
    registerInputs = [],
    overwritableSignals: allowOverwritableSignals = false,
    drawnIdentifiers = [],
  }: LowerGpuFieldProgramOptions = {},
): MilkdropGpuFieldProgramDescriptor | null {
  if (program.statements.length === 0) {
    return null;
  }

  const availableRegisters = new Set(
    Array.from(registerInputs ?? [], (name) => lowerGpuFieldIdentifier(name)),
  );
  const stateIdentifiers = new Set<string>([
    ...baseStateIdentifiers,
    ...Array.from(additionalStateIdentifiers, (identifier) =>
      lowerGpuFieldIdentifier(identifier),
    ),
  ]);
  const allowedIdentifiers = new Set<string>([
    ...stateIdentifiers,
    ...GPU_FIELD_SIGNAL_ALIAS_MAP.values(),
    ...Array.from(additionalAllowedIdentifiers, (identifier) =>
      lowerGpuFieldIdentifier(identifier),
    ),
    'pi',
    'e',
  ]);
  // Snapshot before the loop: `allowedIdentifiers` grows as targets are
  // assigned, and a name the program introduced itself must stay eligible as a
  // temporary rather than reserving itself on its second assignment.
  const reservedIdentifiers: ReadonlySet<string> = new Set(allowedIdentifiers);
  const temporaries = new Set<string>();
  const overwritableSignals = new Set<string>();
  const statements: MilkdropGpuFieldStatement[] = [];
  const statementReads = program.statements.map((statement) =>
    collectGpuFieldIdentifierReads(statement.expression),
  );

  // MilkDrop initialises every variable to 0, so reading a local before its
  // first assignment is legal and yields 0 — and the emitted code already
  // declares each temporary as `= 0.0` at the top of the per-vertex function.
  // Pre-declaring every local the program assigns therefore matches MilkDrop
  // semantics exactly, and lets those early reads lower instead of bailing.
  // (Measured: worth ~83 further presets, `thresh` alone accounting for 73.)
  for (const statement of program.statements) {
    const target = lowerGpuFieldIdentifier(statement.target);
    if (stateIdentifiers.has(target)) continue;
    if (
      isGpuFieldTemporary(target, reservedIdentifiers) ||
      isOverwritableConstant(target)
    ) {
      temporaries.add(target);
      allowedIdentifiers.add(target);
      continue;
    }
    // A per-point block may use a signal name as an ordinary local
    // (`vol = 0.2; ...; x = ox * fov / oz + 0.5`). When it assigns before any
    // read, the signal is shadowed for the whole program and a temporary is
    // exact; otherwise it stays reserved and the program keeps the CPU path.
    if (
      allowOverwritableSignals &&
      GPU_FIELD_SIGNAL_NAMES.has(target) &&
      assignsSignalBeforeRead(target, program.statements, statementReads)
    ) {
      temporaries.add(target);
      overwritableSignals.add(target);
      allowedIdentifiers.add(target);
    }
  }

  // A name in the caller's `registerInputs` set that the per-pixel program
  // only READS is a frame constant, identical across all vertices — q
  // registers and any per-frame-assigned user variable alike — so it lowers
  // to a per-frame uniform input rather than bailing. A name that is
  // ASSIGNED inside the per-pixel program was caught above as a per-vertex
  // temporary (MilkDrop per-pixel writes are vertex-local). State slots and
  // signals keep their own bindings: `allowedIdentifiers` already contains
  // them, so they never reach the register check.
  const registerInputIdentifiers = new Set<string>();
  for (let i = 0; i < program.statements.length; i += 1) {
    const reads = statementReads[i] ?? new Set<string>();
    for (const read of reads) {
      if (!allowedIdentifiers.has(read) && availableRegisters.has(read)) {
        registerInputIdentifiers.add(read);
        allowedIdentifiers.add(read);
      }
    }
  }

  // `progress` is the preset's own clock (the host keeps one per preset) and
  // has no slot in the packed signal uniforms. Unless a frame-constant register
  // above claimed it, a read would become a zero temporary: the GPU drawing
  // the preset as if it had just started while the CPU tiers read the real
  // value. Such a program stays on the CPU path instead.
  for (let i = 0; i < program.statements.length; i += 1) {
    const reads = statementReads[i] ?? new Set<string>();
    for (const read of reads) {
      if (read === 'progress' && !registerInputIdentifiers.has(read)) {
        return null;
      }
    }
  }

  // NS-EEL variables spring into existence with value 0 even when a program
  // only reads them. Treat the remaining syntactically valid names as locals
  // after known signals, caller bindings, and frame registers have claimed
  // theirs. This is not a fallback guess: it is the CPU interpreter/JIT's
  // exact lookup behavior, and it lets source such as `dy-r` (where `r` was
  // never assigned) stay on the field path with `r = 0`.
  for (let i = 0; i < program.statements.length; i += 1) {
    const reads = statementReads[i] ?? new Set<string>();
    for (const read of reads) {
      if (
        !allowedIdentifiers.has(read) &&
        isGpuFieldTemporary(read, reservedIdentifiers)
      ) {
        temporaries.add(read);
        allowedIdentifiers.add(read);
      }
    }
  }
  if (
    drawsCarriedValue(
      program,
      statementReads,
      temporaries,
      Array.from(drawnIdentifiers, lowerGpuFieldIdentifier),
    )
  ) {
    return null;
  }

  // The uniform bank holds MAX_FIELD_REGISTER_INPUTS packed scalars; a
  // program reading more frame constants than that cannot be fed and bails
  // to the CPU path.
  if (registerInputIdentifiers.size > MAX_FIELD_REGISTER_INPUTS) {
    return null;
  }

  for (const statement of program.statements) {
    const target = lowerGpuFieldIdentifier(statement.target);
    // State slots win over the temporary rule, so a caller-injected binding is
    // written in place instead of being shadowed by a fresh local.
    const targetIsState = stateIdentifiers.has(target);
    const targetIsTemporary =
      !targetIsState &&
      (isGpuFieldTemporary(target, reservedIdentifiers) ||
        isOverwritableConstant(target) ||
        overwritableSignals.has(target));
    if (!(targetIsState || targetIsTemporary)) {
      return null;
    }

    const expression = lowerGpuFieldExpression(
      statement.expression,
      allowedIdentifiers,
    );
    if (!expression) {
      return null;
    }

    statements.push({ target, expression });
    allowedIdentifiers.add(target);
    if (targetIsTemporary) {
      temporaries.add(target);
    }
  }

  const registerInputNames = [...registerInputIdentifiers].sort();
  return {
    kind: 'gpu-field-program',
    statements,
    temporaries: [...temporaries].sort(),
    registerInputs: registerInputNames,
    signature: JSON.stringify({
      temporaries: [...temporaries].sort(),
      registerInputs: registerInputNames,
      statements,
    }),
  };
}
