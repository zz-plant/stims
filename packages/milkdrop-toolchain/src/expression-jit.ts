/**
 * Compiles parsed EEL2 program blocks into JavaScript functions.
 *
 * The per-frame and per-vertex blocks run for every frame — and per-vertex runs
 * once per mesh point — so tree-walking them is too slow at mesh resolutions
 * real presets use. This module lowers a block to a single `new Function` and
 * memoises it per block object.
 *
 * Two constraints shape the code. First, output must match the interpreter in
 * `expression.ts` exactly, including MilkDrop's non-obvious arithmetic edge
 * cases; the JIT is an optimisation, never a second dialect. Second, a strict
 * Content-Security-Policy can forbid `new Function`, so the module probes for
 * it once and degrades to an interpreter-backed path rather than failing to
 * load — deliberately slower, and covered by tests/unit/eel-csp-fallback.test.ts.
 */
import type {
  MilkdropCompiledStatement,
  MilkdropExpressionNode,
  MilkdropProgramBlock,
} from './common-types.ts';
import {
  advanceEelRng,
  EEL_BINARY_OPERATORS,
  EEL_RNG_JIT_STATE,
  EEL_UNARY_OPERATORS,
  type EelRngCell,
  emitEelCallJs,
  MILKDROP_EEL_BUFFER_INDEX_EPSILON,
  MILKDROP_EEL_CLOSE_FACTOR,
  toMilkdropBufferIndex,
} from './compiler/eel-function-table.ts';
import {
  evaluateMilkdropExpression,
  walkMilkdropExpression,
} from './expression.ts';
import { aliasMap } from './field-normalization.ts';

/**
 * Per-preset scratch buffer, matching MilkDrop's `megabuf`.
 * Set to 1M to match butterchurn and improve compatibility with presets
 * using large ring buffers and history tables.
 */
export const MILKDROP_MEGABUF_SIZE = 1_048_576;

/**
 * Buffer shared across presets, matching MilkDrop's `gmegabuf`.
 */
export const MILKDROP_GMEGABUF_SIZE = 1_048_576;

/**
 * A compiled program block.
 *
 * Whole blocks are compiled into one function rather than one function per
 * statement: per-pixel and per-point programs run for every mesh vertex and
 * every waveform sample, so per-statement dispatch and the closures it needed
 * for buffer access dominated the VM's frame cost.
 *
 * Stores are resolved at compile time to mirror the VM's routing rules:
 * `q` registers always land in the register bank, every other target lands in
 * the caller's locals when a local scope is active, and otherwise in the
 * register bank (`t` registers) or preset state.
 */
/**
 * How compiled programs draw random numbers.
 *
 * - `'closure'` (default): the `rng` argument is a `() => number` callable,
 *   invoked once per draw. This is the conformance-runner contract — the
 *   corpus pins every draw to a fixed value, which only a host-supplied
 *   callable can reproduce.
 * - `'inline'`: the `rng` argument is an `EelRngCell` sharing the VM's RNG
 *   state. The program body loads the cell once, advances the LCG in place
 *   at each `rand()`/`randint()` site (no per-draw function call), and stores
 *   the state back on exit. The sequence is bit-identical to the closure
 *   tier's; the seeded differential tests pin that equivalence.
 */
export type MilkdropProgramRngMode = 'closure' | 'inline';

export type MilkdropProgramOptions = {
  rng: MilkdropProgramRngMode;
};

/** The `rng` argument: a draw callable (closure mode) or the shared state
 * cell (inline mode). */
export type MilkdropProgramRng = (() => number) | EelRngCell;

/**
 * Loop iterations a host lets several program calls share, plus an optional
 * wall-clock ceiling for the whole step.
 *
 * The per-call cap alone bounds one call, but per-pixel and per-point
 * programs run once per mesh vertex or wave sample, so a `while(1)` there
 * costs the cap times the element count every frame: seconds of main-thread
 * work. A host passes the same cell to every call in a frame; each call runs
 * at most `remaining` iterations (and never more than the per-call cap), then
 * subtracts what it ran. Omitted, a call is bounded by the per-call cap only.
 *
 * `remaining` counts iterations, not cost: 2,097,152 passes through a large
 * body can still take seconds. `deadlineMs` is the hard half. When set, loops
 * check it periodically (more often for larger bodies) and a host checks it
 * before each call, so a step stops once wall-clock time is up even if the
 * iteration budget is not spent. The timebase is `Date.now()`.
 * `deadlineExceeded` is set when either tier stopped at the deadline, which
 * lets the host tell a truncated frame from a complete one.
 */
export type MilkdropLoopBudget = {
  remaining: number;
  deadlineMs?: number | null;
  deadlineExceeded?: boolean;
};

export type MilkdropProgramFn = (
  env: Record<string, number>,
  state: Record<string, number>,
  registers: Record<string, number>,
  locals: Record<string, number> | null,
  megabuf: Float32Array,
  gmegabuf: Float32Array,
  rng: MilkdropProgramRng,
  loopBudget?: MilkdropLoopBudget | null,
) => void;

const NO_OP: MilkdropProgramFn = () => {};

const COMPILE_DEFAULTS: MilkdropProgramOptions = { rng: 'closure' };

const REGISTER_PATTERN = /^([qt])(\d+)$/u;
/**
 * `reg00` to `reg99`: one set for the whole preset. Per-frame, per-pixel, wave
 * and shape code all read and write the same ones, so a write never stays in
 * the caller's locals. A wave whose init code zeroes `reg00` would otherwise
 * keep that zero in front of the value per-frame code sets every frame.
 */
const GLOBAL_REGISTER_PATTERN = /^reg\d\d$/u;

type CompileContext = {
  temporaries: string[];
  rngMode: MilkdropProgramRngMode;
  randomUsed: boolean;
  /**
   * Repeated-identifier-read cache for the statement being compiled, keyed by
   * read identity (see identifierReadInfo). A hit splices the temp instead of
   * re-reading, which only preserves semantics when nothing between the two
   * reads can have stored to the variable — so every store invalidates and
   * every conditionally-evaluated region (if branches, the right side of
   * &&/||) either restores a snapshot or drops the cache. Per statement the
   * cache starts empty, so reuse never crosses a store the interpreter would
   * observe.
   */
  cse: Map<string, { temp: string; readKeys: readonly string[] }>;
  /** Identities read at least twice in the current statement — only those
   * pay for the extra temp; single-read identifiers emit exactly as before. */
  cseEligible: ReadonlySet<string>;
  /** Iterations between wall-clock deadline checks (see deadlineGuard). */
  deadlineInterval: number;
  /** Env key → JS local for the variables {@link collectPromotedLocals}
   * keeps in a local for the call. Empty for the CSP fallback's consumers
   * and for blocks with nothing to promote. */
  promoted: ReadonlyMap<string, string>;
  /** Read identity → JS local for the reads {@link collectHoistedReads}
   * proved the block never writes. Initialized once at call entry. */
  hoisted: ReadonlyMap<string, string>;
};

const EMPTY_CSE_ELIGIBLE: ReadonlySet<string> = new Set();
const NO_PROMOTED_LOCALS: ReadonlyMap<string, string> = new Map();
const NO_HOISTED_READS: ReadonlyMap<string, string> = new Map();

type IdentifierReadInfo = {
  identity: string;
  read: string;
  readKeys: readonly string[];
};

const MAX_IDENTIFIER_READ_CACHE_SIZE = 2048;
const identifierReadCache = new Map<string, IdentifierReadInfo>();

/** Read identity for one identifier node: the cache key plus the env keys
 * the emitted read observes (used by store invalidation). Shared by the
 * emitter and the per-statement eligibility counter so the two cannot
 * disagree on what counts as "the same read". */
function identifierReadInfo(
  node: MilkdropExpressionNode & { type: 'identifier' },
): IdentifierReadInfo {
  const cached = identifierReadCache.get(node.name);
  if (cached) {
    return cached;
  }
  const name = node.name.toLowerCase();
  let info: IdentifierReadInfo;
  // Env-first like the interpreter: pi/e are ordinary prepopulated EEL
  // variables and preset assignments to them must stick (see expression.ts
  // identifier resolution for the rationale).
  if (name === 'pi') {
    info = { identity: 'pi', read: '(e["pi"] ?? Math.PI)', readKeys: ['pi'] };
  } else if (name === 'e') {
    info = { identity: 'e', read: '(e["e"] ?? Math.E)', readKeys: ['e'] };
  } else {
    const normalized = name.replace(/[^a-z0-9_]+/gu, '_');
    const aliased = aliasMap[normalized] || normalized;
    if (aliased !== node.name) {
      info = {
        identity: `${node.name}|${aliased}`,
        read: `(e[${JSON.stringify(node.name)}] ?? e[${JSON.stringify(aliased)}] ?? 0)`,
        readKeys: [node.name, aliased],
      };
    } else {
      info = {
        identity: node.name,
        read: `(e[${JSON.stringify(node.name)}] ?? 0)`,
        readKeys: [node.name],
      };
    }
  }
  if (identifierReadCache.size >= MAX_IDENTIFIER_READ_CACHE_SIZE) {
    identifierReadCache.clear();
  }
  identifierReadCache.set(node.name, info);
  return info;
}

/** Every env key a store to `target` could be seen through: the spelling the
 * store writes, its lowercase form, and that form's alias. */
function storeKeys(target: string): string[] {
  const normalized = target.toLowerCase();
  const aliased = aliasMap[normalized] || normalized;
  return [target, normalized, aliased];
}

type PromotedLocal = {
  key: string;
  /** Some path can read the variable before this call writes it, so the
   * local must start from the env value at call entry. */
  needsInit: boolean;
};

/** Entry value for a promoted variable that is read before its first write:
 * the same expression the interpreter's canonical read would produce. */
function promotedInitRead(key: string) {
  if (key === 'pi') return '(e["pi"] ?? Math.PI)';
  if (key === 'e') return '(e["e"] ?? Math.E)';
  return `(e[${JSON.stringify(key)}] ?? 0)`;
}

/**
 * Local promotion: the scalar variables of a block that can live in JS `let`
 * bindings for the length of one call instead of in the env object.
 *
 * Per-point and per-pixel programs run once per wave sample or mesh vertex
 * against an env object holding the frame's locals over the signal env.
 * That object is in dictionary mode, so each `e["sam"]` read and each store
 * is a hash lookup, and a preset's private temporaries are read and written
 * many times per call. The #1642 spike measured 35–38% less simulation time
 * on the two custom-wave presets it tried when those temporaries were locals.
 *
 * A variable qualifies when no call can observe the difference:
 *
 * - A statement outside any loop writes it, so the local holds a value from
 *   this call when the call ends.
 * - Every read spells it exactly as the store does. A read like `SAM`
 *   checks `e["SAM"]` before `e["sam"]`, which a local cannot reproduce.
 * - No assignment nested inside an expression writes it, under any spelling.
 *   Those store through {@link compileStoreExpression} mid-expression.
 * - It is not a buffer, which stores elsewhere.
 *
 * A variable read before its first write — a host-seeded field like `x`, a
 * persistent per-point variable like `ar`, or a register another program
 * writes — is initialized from its env value at call entry. Reads after a
 * write on every path skip the entry read. `q`/`t` registers store to the
 * register bank / local scope and are promoted too; their write-back uses the
 * same routing as a statement store.
 *
 * Each promoted local is stored back once when the call ends, with the
 * statement path's own store, so the env, locals, state and register bank
 * hold exactly what they held before promotion. Only the stores between the
 * first write and the last, and every read, stay off the env.
 *
 * Returned in the order of each variable's first write.
 */
function collectPromotedLocals(block: MilkdropProgramBlock): PromotedLocal[] {
  const unsafe = new Set<string>();
  const needsInit = new Set<string>();
  const written = new Set<string>();
  const order: string[] = [];

  const checkReads = (
    root: MilkdropExpressionNode | undefined,
    defined: ReadonlySet<string>,
  ) => {
    if (!root) return;
    const stack: MilkdropExpressionNode[] = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      switch (node.type) {
        case 'literal':
          break;
        case 'identifier': {
          const { readKeys } = identifierReadInfo(node);
          const key = readKeys[0];
          if (readKeys.length !== 1 || key === undefined) {
            for (const readKey of readKeys) unsafe.add(readKey);
          } else if (!defined.has(key)) {
            needsInit.add(key);
          }
          break;
        }
        case 'unary':
          stack.push(node.operand);
          break;
        case 'binary':
          if (node.operator === '=') {
            if (node.left.type === 'identifier') {
              for (const key of storeKeys(node.left.name)) unsafe.add(key);
            } else {
              stack.push(node.left);
            }
          } else {
            stack.push(node.left);
          }
          stack.push(node.right);
          break;
        case 'call':
          for (const arg of node.args) stack.push(arg);
          break;
      }
    }
  };

  const visit = (
    statements: readonly MilkdropCompiledStatement[],
    defined: Set<string>,
    topLevel: boolean,
  ) => {
    for (const statement of statements) {
      if (!statement) continue;
      if (statement.control) {
        checkReads(statement.expression, defined);
        checkReads(statement.control.count, defined);
        checkReads(statement.control.condition, defined);
        visit(statement.control.body, new Set(defined), false);
        continue;
      }
      checkReads(statement.expression, defined);
      checkReads(statement.targetExpression, defined);
      const target = statement.target;
      if (target === 'megabuf' || target === 'gmegabuf') {
        continue;
      }
      // A store reaches the env under the target's other spellings too
      // (see invalidateCseReads); promote only a target that is its own
      // canonical key, so the local and the env key are one variable.
      const keys = storeKeys(target);
      if (keys.some((key) => key !== target)) {
        for (const key of keys) unsafe.add(key);
        continue;
      }
      defined.add(target);
      if (topLevel && !written.has(target)) {
        written.add(target);
        order.push(target);
      }
    }
  };

  visit(block.statements, new Set(), true);
  return order
    .filter((key) => !unsafe.has(key))
    .map((key) => ({ key, needsInit: needsInit.has(key) }));
}

/**
 * Reads the block never writes, cached in a JS local at call entry.
 *
 * Per-point and per-pixel programs run hundreds to thousands of times per
 * frame against an env object whose prototype chain reaches the signal env and
 * register bank. Variables the host refreshes per call (`sample`, `x`, `y`,
 * `rad`, `ang`) and frame constants (`time`, `q`/`t` registers) are read over
 * and over inside one call but never stored by the block, so every read is a
 * prototype-chain lookup for a value that cannot change before the call
 * returns. Hoisting each such read once into a `var` at function entry leaves
 * the value identical — the host updates the env between calls, and the
 * function reads it again on entry — while turning the remaining reads into
 * local variable accesses.
 *
 * A read identity is hoisted only when:
 *
 * - the block contains no store, statement or nested in an expression, whose
 *   keys could satisfy any of that read's `readKeys` (so a write in any
 *   spelling the read observes prevents hoisting);
 * - it appears at least twice, or inside a loop where one syntactic read runs
 *   per iteration. A single top-level read is left where it is, since hoisting
 *   it would not remove a lookup.
 *
 * The interpreter reads the env at each use; on plain env objects the hoisted
 * value is identical. Returned in first-read order.
 */
function collectHoistedReads(
  block: MilkdropProgramBlock,
): IdentifierReadInfo[] {
  const written = new Set<string>();
  const reads = new Map<
    string,
    { info: IdentifierReadInfo; count: number; repeated: boolean }
  >();
  const order: string[] = [];

  const noteWrite = (name: string) => {
    for (const key of storeKeys(name)) {
      written.add(key);
    }
  };

  const scanExpression = (
    root: MilkdropExpressionNode | undefined,
    repeated: boolean,
  ) => {
    if (!root) return;
    const stack: MilkdropExpressionNode[] = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      switch (node.type) {
        case 'literal':
          break;
        case 'identifier': {
          const info = identifierReadInfo(node);
          let entry = reads.get(info.identity);
          if (!entry) {
            entry = { info, count: 0, repeated: false };
            reads.set(info.identity, entry);
            order.push(info.identity);
          }
          entry.count += 1;
          if (repeated) entry.repeated = true;
          break;
        }
        case 'unary':
          stack.push(node.operand);
          break;
        case 'binary':
          if (node.operator === '=') {
            if (node.left.type === 'identifier') {
              noteWrite(node.left.name);
            } else {
              if (node.left.type === 'call') {
                const callName = node.left.name.toLowerCase();
                if (callName === 'megabuf' || callName === 'gmegabuf') {
                  noteWrite(node.left.name);
                }
              }
              stack.push(node.left);
            }
            stack.push(node.right);
          } else {
            stack.push(node.right, node.left);
          }
          break;
        case 'call':
          for (let index = node.args.length - 1; index >= 0; index -= 1) {
            const arg = node.args[index];
            if (arg) stack.push(arg);
          }
          break;
      }
    }
  };

  const visit = (
    statements: readonly MilkdropCompiledStatement[],
    inLoop: boolean,
  ) => {
    for (const statement of statements) {
      if (!statement) continue;
      if (statement.control) {
        const { kind, count, condition, body } = statement.control;
        if (kind === 'loop') {
          // The count runs once per loop entry; the condition runs per
          // iteration. A nested loop's count is repeated with its parent.
          scanExpression(count, inLoop);
          scanExpression(condition, true);
        } else {
          scanExpression(condition, true);
        }
        if (!count && !condition) {
          scanExpression(statement.expression, inLoop);
        }
        visit(body, true);
        continue;
      }
      scanExpression(statement.expression, inLoop);
      scanExpression(statement.targetExpression, inLoop);
      noteWrite(statement.target);
    }
  };

  visit(block.statements, false);

  const hoisted: IdentifierReadInfo[] = [];
  for (const identity of order) {
    const entry = reads.get(identity);
    if (!entry) continue;
    if (entry.count < 2 && !entry.repeated) continue;
    if (entry.info.readKeys.some((key) => written.has(key))) continue;
    hoisted.push(entry.info);
  }
  return hoisted;
}

/** Drops cached reads whose value a store to `target` could have changed.
 * Conservative across spellings and aliases: an invalidated entry just
 * re-emits the read. */
function invalidateCseReads(context: CompileContext, target: string) {
  if (context.cse.size === 0) {
    return;
  }
  const normalized = target.toLowerCase();
  const aliased = aliasMap[normalized] || normalized;
  const storeKeys = new Set([target, normalized, aliased]);
  for (const [identity, entry] of context.cse) {
    if (entry.readKeys.some((key) => storeKeys.has(key))) {
      context.cse.delete(identity);
    }
  }
}

/** Counts identifier reads per statement (expression and, for buffer
 * targets, the index expression); identities read twice or more become
 * CSE-eligible for this statement. */
function collectCseEligible(
  statement: MilkdropCompiledStatement,
): ReadonlySet<string> {
  const counts = new Map<string, number>();
  const visit = (node: MilkdropExpressionNode) => {
    if (node.type === 'identifier') {
      const { identity } = identifierReadInfo(node);
      counts.set(identity, (counts.get(identity) ?? 0) + 1);
    }
  };
  if (statement.expression) {
    walkMilkdropExpression(statement.expression, visit);
  }
  if (statement.targetExpression) {
    walkMilkdropExpression(statement.targetExpression, visit);
  }
  const eligible = new Set<string>();
  for (const [identity, count] of counts) {
    if (count >= 2) {
      eligible.add(identity);
    }
  }
  return eligible;
}

function nextTemporary(context: CompileContext) {
  const name = `_i${context.temporaries.length}`;
  context.temporaries.push(name);
  return name;
}

function compileBufferRead(
  node: MilkdropExpressionNode & { type: 'call' },
  context: CompileContext,
  buffer: 'mb' | 'gb',
  size: number,
  depth = 0,
) {
  const index = nextTemporary(context);
  const argument = node.args[0]
    ? compileNode(node.args[0], context, depth + 1)
    : '0';
  return `(${index} = Math.trunc((${argument}) + ${MILKDROP_EEL_BUFFER_INDEX_EPSILON}), (${index} >= 0 && ${index} < ${size} ? ${buffer}[${index}] : 0))`;
}

function compileNode(
  node: MilkdropExpressionNode,
  context: CompileContext,
  depth = 0,
): string {
  if (depth > 200) {
    return '(0)';
  }
  switch (node.type) {
    case 'literal':
      return Object.is(node.value, -0) ? '-0.0' : String(node.value);
    case 'identifier': {
      const info = identifierReadInfo(node);
      if (context.promoted.size > 0 && info.readKeys.length === 1) {
        const local = context.promoted.get(info.readKeys[0] as string);
        if (local) {
          return local;
        }
      }
      if (context.hoisted.size > 0) {
        const local = context.hoisted.get(info.identity);
        if (local) {
          return local;
        }
      }
      if (!context.cseEligible.has(info.identity)) {
        return info.read;
      }
      const cached = context.cse.get(info.identity);
      if (cached) {
        return cached.temp;
      }
      const temp = nextTemporary(context);
      context.cse.set(info.identity, { temp, readKeys: info.readKeys });
      return `(${temp} = ${info.read}, ${temp})`;
    }
    case 'unary': {
      const x = compileNode(node.operand, context, depth + 1);
      return EEL_UNARY_OPERATORS[node.operator]?.jit?.(x) ?? '(0)';
    }
    case 'binary': {
      if (node.operator !== '=') {
        // && and || evaluate their right operand conditionally (JS
        // short-circuit), so anything cached while compiling it must not
        // survive the operator. The left operand always runs, so its cached
        // reads may be reused on the right.
        if (node.operator === '&&' || node.operator === '||') {
          const l = compileNode(node.left, context, depth + 1);
          const r = compileNode(node.right, context, depth + 1);
          context.cse.clear();
          return (
            EEL_BINARY_OPERATORS[node.operator]?.jit?.(l, r, {
              temp: () => nextTemporary(context),
            }) ?? '(0)'
          );
        }
        const l = compileNode(node.left, context, depth + 1);
        const r = compileNode(node.right, context, depth + 1);
        return (
          EEL_BINARY_OPERATORS[node.operator]?.jit?.(l, r, {
            temp: () => nextTemporary(context),
          }) ?? '(0)'
        );
      }
      const r = compileNode(node.right, context, depth + 1);
      {
        // Assignment nested inside an expression: lvalue = rvalue, and the
        // expression's value is the (finite-clamped) rvalue. This used to
        // splice the statement-form store (`if (...) { ... }`, trailing
        // semicolons, writes through the statement-level `_v`) into a comma
        // expression — a SyntaxError for register/local/megabuf targets, a
        // stale-`_v` write for the rest, and it never mirrored the value
        // into `e`, which is where every identifier read resolves. All
        // three fixed by emitting a pure expression store against a fresh
        // temporary, matching the statement path's semantics (including
        // MilkDrop's never-let-NaN-escape clamp).
        const rvalue = r;
        const tempVar = nextTemporary(context);
        const clamped = `${tempVar} = (${rvalue}), ${tempVar} = Number.isFinite(${tempVar}) ? ${tempVar} : 0`;
        if (node.left.type === 'identifier') {
          const store = compileStoreExpression(
            node.left.name,
            tempVar,
            context,
          );
          return `(${clamped}, ${store}, ${tempVar})`;
        }
        if (
          node.left.type === 'call' &&
          (node.left.name.toLowerCase() === 'megabuf' ||
            node.left.name.toLowerCase() === 'gmegabuf')
        ) {
          const buffer = node.left.name.toLowerCase();
          const size =
            buffer === 'megabuf'
              ? MILKDROP_MEGABUF_SIZE
              : MILKDROP_GMEGABUF_SIZE;
          const index = nextTemporary(context);
          const indexSource = node.left.args[0]
            ? compileNode(node.left.args[0], context, depth + 1)
            : '0';
          const bufferName = buffer === 'megabuf' ? 'mb' : 'gb';
          return `(${clamped}, ${index} = Math.trunc((${indexSource}) + ${MILKDROP_EEL_BUFFER_INDEX_EPSILON}), (${index} >= 0 && ${index} < ${size} ? ${bufferName}[${index}] = ${tempVar} : 0), ${tempVar})`;
        }
        // Invalid assignment target, just return rvalue
        return `(${rvalue})`;
      }
    }
    case 'call': {
      const name = node.name.toLowerCase();
      if (name === 'megabuf') {
        return compileBufferRead(
          node,
          context,
          'mb',
          MILKDROP_MEGABUF_SIZE,
          depth + 1,
        );
      }
      if (name === 'gmegabuf') {
        return compileBufferRead(
          node,
          context,
          'gb',
          MILKDROP_GMEGABUF_SIZE,
          depth + 1,
        );
      }
      if (name === 'if') {
        // Lazy branches: each branch is a conditionally-evaluated region for
        // the read cache. The condition always runs first, so its cached
        // reads are reusable in either branch; the else-branch compiles from
        // the post-condition snapshot so a temp first assigned in the
        // then-branch can never reach it; nothing survives the call.
        const cond = node.args[0]
          ? compileNode(node.args[0], context, depth + 1)
          : '0';
        const snapshot = new Map(context.cse);
        const thenBranch = node.args[1]
          ? compileNode(node.args[1], context, depth + 1)
          : '0';
        context.cse = snapshot;
        const elseBranch = node.args[2]
          ? compileNode(node.args[2], context, depth + 1)
          : '0';
        context.cse.clear();
        // Extra caller args are compiled (matching the eager path) and then
        // dropped by the renderer, so their cache entries must die with the
        // call's.
        const extraArgs = node.args
          .slice(3)
          .map((arg) => compileNode(arg, context, depth + 1));
        context.cse.clear();
        return (
          emitEelCallJs('if', [cond, thenBranch, elseBranch, ...extraArgs], {
            temp: () => nextTemporary(context),
            rng: context.rngMode,
            markRandomUsed: () => {
              context.randomUsed = true;
            },
          }) ?? '(0)'
        );
      }
      const args = node.args.map((arg) => compileNode(arg, context, depth + 1));
      const emitted = emitEelCallJs(name, args, {
        temp: () => nextTemporary(context),
        rng: context.rngMode,
        markRandomUsed: () => {
          context.randomUsed = true;
        },
      });
      if (emitted !== null) {
        return emitted;
      }
      // Unknown function: the value is 0, but the arguments still run. The
      // interpreter evaluates every argument before dispatch, so an
      // assignment nested in one (`a = nosuchfn(q1 = 1)`) writes q1 there;
      // dropping the compiled args here made the tiers disagree on which
      // variables exist. Keep them in a comma expression.
      return args.length > 0 ? `(${args.join(', ')}, 0)` : '(0)';
    }
  }
}

/**
 * Expression-position twin of {@link compileStore} + the statement path's
 * `e` mirror: a single comma-safe expression that stores `valueVar` into the
 * engine-facing map (locals/registers/state) and into `e`, where identifier
 * reads resolve. Must stay semantically aligned with compileStore and
 * compileStatementSource.
 */
function compileStoreExpression(
  target: string,
  valueVar: string,
  context: CompileContext,
) {
  invalidateCseReads(context, target);
  const rawKey = JSON.stringify(target);
  const normalized = target.toLowerCase();
  const registerMatch = normalized.match(REGISTER_PATTERN);
  const normalizedKey = JSON.stringify(normalized);

  if (registerMatch?.[1] === 'q') {
    return `r[${normalizedKey}] = ${valueVar}, e[${rawKey}] = ${valueVar}`;
  }
  if (GLOBAL_REGISTER_PATTERN.test(normalized)) {
    return `s[${normalizedKey}] = ${valueVar}, (e !== l ? e[${rawKey}] = ${valueVar} : ${valueVar})`;
  }
  const mirror = registerMatch
    ? `(l !== null ? l[${rawKey}] = ${valueVar} : r[${normalizedKey}] = ${valueVar})`
    : `(l !== null ? l[${rawKey}] = ${valueVar} : s[${rawKey}] = ${valueVar})`;
  // Per-point/per-pixel callers deliberately use one object for both scopes.
  // In that hot path the local store already updated the identifier source,
  // so mirroring to `e` again only repeats the same property write.
  return `${mirror}, (e !== l ? e[${rawKey}] = ${valueVar} : ${valueVar})`;
}

function compileStore(
  statement: MilkdropCompiledStatement,
  context: CompileContext,
) {
  const target = statement.target;

  if (target === 'megabuf' || target === 'gmegabuf') {
    const buffer = target === 'megabuf' ? 'mb' : 'gb';
    const size =
      target === 'megabuf' ? MILKDROP_MEGABUF_SIZE : MILKDROP_GMEGABUF_SIZE;
    const index = nextTemporary(context);
    const indexSource = statement.targetExpression
      ? compileNode(statement.targetExpression, context)
      : '0';
    return `${index} = Math.trunc((${indexSource}) + ${MILKDROP_EEL_BUFFER_INDEX_EPSILON}); if (${index} >= 0 && ${index} < ${size}) { ${buffer}[${index}] = _v; }`;
  }

  invalidateCseReads(context, target);
  const local = context.promoted.get(target);
  if (local) {
    return `${local} = _v;`;
  }
  return compileVariableStore(target, '_v');
}

/** The statement path's store of `valueVar` into `target`, without the `e`
 * mirror: the register bank for `q`, otherwise the caller's locals when a
 * local scope is active, else the register bank (`t`) or preset state. */
function compileVariableStore(target: string, valueVar: string) {
  const rawKey = JSON.stringify(target);
  const normalized = target.toLowerCase();
  const registerMatch = normalized.match(REGISTER_PATTERN);

  if (registerMatch?.[1] === 'q') {
    return `r[${JSON.stringify(normalized)}] = ${valueVar};`;
  }
  if (GLOBAL_REGISTER_PATTERN.test(normalized)) {
    return `s[${JSON.stringify(normalized)}] = ${valueVar};`;
  }
  if (registerMatch) {
    return `if (l !== null) { l[${rawKey}] = ${valueVar}; } else { r[${JSON.stringify(normalized)}] = ${valueVar}; }`;
  }
  return `if (l !== null) { l[${rawKey}] = ${valueVar}; } else { s[${rawKey}] = ${valueVar}; }`;
}

/** The `e` mirror the statement path adds after every non-buffer, non-`q`
 * store (see compileStatementSource). */
function compileEnvMirror(target: string, valueVar: string) {
  return `if (e !== l) { e[${JSON.stringify(target)}] = ${valueVar}; }`;
}

/** The env mirror for any store target: buffers and `q` registers always
 * write `e` (their value lives outside the env/locals object); every other
 * target skips it when env and locals are the same object. */
function compileVariableMirror(target: string, valueVar: string) {
  const normalized = target.toLowerCase();
  const registerMatch = normalized.match(REGISTER_PATTERN);
  if (
    target === 'megabuf' ||
    target === 'gmegabuf' ||
    registerMatch?.[1] === 'q'
  ) {
    return `e[${JSON.stringify(target)}] = ${valueVar};`;
  }
  return compileEnvMirror(target, valueVar);
}

const MILKDROP_LOOP_ITERATION_CAP = 2_097_152;

/**
 * Loop-body guard for the hard wall-clock deadline.
 *
 * `_g` counts iterations for the whole call and is already shared by nested
 * loops, so testing it against the interval costs one bitwise and per
 * iteration and reads the clock only every `interval`. `_dx` is the shared
 * stop flag: a nested loop that trips it also ends its parents. A `break`
 * alone would only leave the innermost loop running the rest of its body.
 *
 * The interval shrinks for large bodies. A fixed 1024 iterations is cheap on
 * a four-statement loop but can mean a hundred thousand statements between
 * clock reads on a generated preset, which is the stall this guard exists to
 * prevent. `deadlineCheckInterval` keeps the work between checks to roughly
 * one window of statements.
 */
function deadlineGuard(interval: number): string {
  return `if ((_g & ${interval - 1}) === 0 && _dl !== 0 && Date.now() >= _dl) { _dx = 1; break; }`;
}

const MILKDROP_DEADLINE_STATEMENT_WINDOW = 4096;
const MILKDROP_DEADLINE_MAX_INTERVAL = 1024;

/** Total statements in a block, nested control-flow bodies included. */
function countProgramStatements(block: MilkdropProgramBlock): number {
  let count = 0;
  const stack: MilkdropCompiledStatement[] = [...block.statements];
  while (stack.length > 0) {
    const statement = stack.pop();
    if (!statement) continue;
    count += 1;
    if (statement.control) {
      for (const inner of statement.control.body) {
        stack.push(inner);
      }
    }
  }
  return count;
}

/**
 * Iterations between wall-clock checks: small for tiny bodies (the clock read
 * dominates otherwise) and 1 for bodies large enough that one pass is already
 * the budget. Rounded down to a power of two so the emitted `&` is exactly
 * `guard % interval`; a non-power-of-two mask would check on the wrong passes.
 */
function deadlineCheckInterval(block: MilkdropProgramBlock): number {
  const statements = Math.max(1, countProgramStatements(block));
  const raw = Math.floor(MILKDROP_DEADLINE_STATEMENT_WINDOW / statements);
  const clamped = Math.min(MILKDROP_DEADLINE_MAX_INTERVAL, Math.max(1, raw));
  return 2 ** Math.floor(Math.log2(clamped));
}

/** True when a block contains any `loop`/`while` control statement. Any nested
 * loop is reachable only through an outer control statement, so a top-level
 * scan is sufficient and the guard counter is only declared when needed. */
function blockUsesControlFlow(block: MilkdropProgramBlock): boolean {
  return block.statements.some((statement) => Boolean(statement.control));
}

function compileStatementSource(
  statement: MilkdropCompiledStatement,
  context: CompileContext,
  body: string[],
) {
  if (statement.control) {
    // Control flow: the condition and every inner statement are re-executed
    // per iteration, and whether the body runs at all is dynamic, so read
    // caching is disabled across the whole construct (emptied before and
    // after; the condition compiles with no eligible identities).
    context.cse.clear();
    context.cseEligible = EMPTY_CSE_ELIGIBLE;
    const { kind, body: innerBody } = statement.control;

    if (kind === 'loop') {
      const count = statement.control.count
        ? compileNode(statement.control.count, context)
        : `${MILKDROP_LOOP_ITERATION_CAP}`;
      const countVar = nextTemporary(context);
      const indexVar = nextTemporary(context);
      body.push(
        `${countVar} = Math.min(${MILKDROP_LOOP_ITERATION_CAP}, Math.max(0, Math.trunc(${count}) || 0));`,
      );
      body.push(
        `for (${indexVar} = 0; ${indexVar} < ${countVar} && _g < _gl && _dx === 0; ${indexVar} += 1, _g += 1) {`,
      );
      body.push(deadlineGuard(context.deadlineInterval));
    } else {
      // The condition is boolified like every other EEL boolean context:
      // ns-eel2's repeatwhile stub compares |cond| against the close factor,
      // so a condition that decays to 1e-6 exits instead of spinning to the
      // cap (eel-conformance control-flow/while-condition-is-exact-zero).
      const cond = statement.control.condition
        ? compileNode(statement.control.condition, context)
        : '1';
      body.push(
        `while (Math.abs(${cond}) > ${MILKDROP_EEL_CLOSE_FACTOR} && _g < _gl && _dx === 0) { _g += 1;`,
      );
      body.push(deadlineGuard(context.deadlineInterval));
    }

    for (const inner of innerBody) {
      compileStatementSource(inner, context, body);
    }
    body.push('}');
    context.cse.clear();
    return;
  }

  // Straight-line statement: the cache is per-statement, and only identities
  // read twice or more within this statement pay for a hoisted temp.
  context.cse.clear();
  context.cseEligible = collectCseEligible(statement);

  // The value is evaluated before the target index, matching the order the
  // interpreter used. Non-finite results (e.g. pow(-1, 0.5), ^ with a
  // fractional exponent on a negative base) are clamped to 0 here, matching
  // MilkDrop's own behavior of never letting NaN/Infinity escape an
  // expression — state persists across frames, so an unclamped NaN would
  // otherwise poison that variable for the rest of the preset's lifetime.
  body.push(`_v = ${compileNode(statement.expression, context)};`);
  body.push('if (!Number.isFinite(_v)) { _v = 0; }');
  body.push(compileStore(statement, context));
  const target = statement.target;
  if (context.promoted.has(target)) {
    // The local is the variable until the epilogue stores it back.
    return;
  }
  body.push(compileVariableMirror(target, '_v'));
}

function compileProgramSource(
  block: MilkdropProgramBlock,
  rngMode: MilkdropProgramRngMode,
) {
  const promotedLocals = collectPromotedLocals(block);
  const promoted = new Map(
    promotedLocals.map(({ key }, index) => [key, `_p${index}`] as const),
  );
  const hoistedReads = collectHoistedReads(block);
  const hoisted = new Map(
    hoistedReads.map((info, index) => [info.identity, `_h${index}`] as const),
  );
  const context: CompileContext = {
    temporaries: [],
    rngMode,
    randomUsed: false,
    cse: new Map(),
    cseEligible: EMPTY_CSE_ELIGIBLE,
    deadlineInterval: deadlineCheckInterval(block),
    promoted: promoted.size > 0 ? promoted : NO_PROMOTED_LOCALS,
    hoisted: hoisted.size > 0 ? hoisted : NO_HOISTED_READS,
  };
  const body: string[] = [];

  for (const statement of block.statements) {
    if (!statement) {
      continue;
    }
    compileStatementSource(statement, context, body);
  }

  // Store each promoted local back exactly as its statements would have, so
  // every object the call can reach ends it holding the same values.
  const promotedEpilogue = promotedLocals
    .map(({ key }, index) => {
      const local = `_p${index}`;
      return `${compileVariableStore(key, local)} ${compileVariableMirror(key, local)}`;
    })
    .join('\n');

  const declarations = [
    '_v',
    ...context.temporaries,
    ...promotedLocals.map(({ key, needsInit }, index) => {
      const local = `_p${index}`;
      return `${local} = ${needsInit ? promotedInitRead(key) : '0'}`;
    }),
    ...hoistedReads.map((info, index) => `_h${index} = ${info.read}`),
  ];
  // `_g` counts this call's iterations across every loop in it; `_gl` is its
  // limit, the per-call cap or the shared budget's remainder if smaller.
  // `_dl` is the wall-clock deadline (0 = none) and `_dx` the shared stop flag
  // a deadline trip sets so nested loops unwind together.
  let loopEpilogue = '';
  if (blockUsesControlFlow(block)) {
    declarations.push(
      '_g = 0',
      `_gl = lb == null ? ${MILKDROP_LOOP_ITERATION_CAP} : Math.min(${MILKDROP_LOOP_ITERATION_CAP}, lb.remaining)`,
      '_dx = 0',
      '_dl = lb == null ? 0 : (lb.deadlineMs ?? 0)',
    );
    loopEpilogue =
      'if (lb != null) { lb.remaining -= _g; if (_dx !== 0) { lb.deadlineExceeded = true; } }';
  }
  // Inline RNG: one cell load on entry, one store on exit, so the whole
  // program advances the shared state without a call per draw. Programs that
  // never draw keep the zero-cost shape — no `_rs` traffic at all.
  let rngPrologue = '';
  let rngEpilogue = '';
  if (rngMode === 'inline' && context.randomUsed) {
    declarations.push(`${EEL_RNG_JIT_STATE} = 0`);
    rngPrologue = `${EEL_RNG_JIT_STATE} = rng.s;`;
    rngEpilogue = `rng.s = ${EEL_RNG_JIT_STATE};`;
  }
  return `"use strict"; var ${declarations.join(', ')}; ${rngPrologue} ${body.join('\n')} ${promotedEpilogue} ${rngEpilogue} ${loopEpilogue}`;
}

const compiledPrograms = new WeakMap<
  MilkdropProgramBlock,
  Partial<Record<MilkdropProgramRngMode, MilkdropProgramFn>>
>();

/**
 * Whether `new Function` codegen is permitted. A strict Content-Security-
 * Policy without 'unsafe-eval' (extensions, embedded iframes, some
 * enterprise deployments) makes it throw — probed once, and the whole VM
 * then runs on the interpreter-backed fallback below instead of dying.
 */
let jitAvailable: boolean | null = null;

function isJitAvailable(): boolean {
  if (jitAvailable === null) {
    try {
      new Function('');
      jitAvailable = true;
    } catch {
      jitAvailable = false;
    }
  }
  return jitAvailable;
}

/** Test seam: force (or reset with null) the CSP probe result. */
export function __setJitAvailableForTests(value: boolean | null): void {
  jitAvailable = value;
}

/**
 * Interpreter-backed MilkdropProgramFn with the JIT's exact store contract:
 * per-statement finite clamp, q registers mirrored into the register bank,
 * other targets mirrored into locals (when active) or state, megabuf
 * bounds-checked writes, and the same loop/while iteration caps. Nested
 * assignments inside expressions reach the mirrors through the env proxy —
 * the interpreter writes them to the env, and the proxy fans them out the
 * way compileStoreExpression's generated code does.
 *
 * Slower than the JIT by design; it exists so CSP environments degrade to
 * correct-but-slower instead of broken. Parity with the JIT is pinned by
 * tests/unit/eel-csp-fallback.test.ts.
 */
function buildInterpretedProgram(
  block: MilkdropProgramBlock,
  rngMode: MilkdropProgramRngMode,
): MilkdropProgramFn {
  const inlineRng = rngMode === 'inline';
  return (e, s, r, l, mb, gb, rng, lb) => {
    const mirroredEnv = new Proxy(e, {
      set(target, property, value) {
        if (typeof property === 'string') {
          const normalized = property.toLowerCase();
          const registerMatch = normalized.match(REGISTER_PATTERN);
          if (registerMatch?.[1] === 'q') {
            r[normalized] = value as number;
          } else if (GLOBAL_REGISTER_PATTERN.test(normalized)) {
            s[normalized] = value as number;
            // Locals and env are one object for waves and shapes, and a copy
            // there would hide the shared value from then on.
            if (e === l) return true;
          } else if (registerMatch) {
            if (l !== null) l[property] = value as number;
            else r[normalized] = value as number;
          } else if (l !== null) {
            l[property] = value as number;
          } else {
            s[property] = value as number;
          }
        }
        target[property as string] = value as number;
        return true;
      },
    });
    const helpers = {
      // Inline mode advances the shared cell — the same state the JIT tier
      // mutates, so the two tiers interleave correctly when both run against
      // one VM. Closure mode draws through the host callable unchanged.
      nextRandom: inlineRng
        ? () => advanceEelRng(rng as EelRngCell)
        : (rng as () => number),
      megabuf: (index: number) =>
        index >= 0 && index < MILKDROP_MEGABUF_SIZE ? (mb[index] as number) : 0,
      gmegabuf: (index: number) =>
        index >= 0 && index < MILKDROP_GMEGABUF_SIZE
          ? (gb[index] as number)
          : 0,
      megabufWrite: (index: number, value: number) => {
        if (index >= 0 && index < MILKDROP_MEGABUF_SIZE) mb[index] = value;
      },
      gmegabufWrite: (index: number, value: number) => {
        if (index >= 0 && index < MILKDROP_GMEGABUF_SIZE) gb[index] = value;
      },
    };
    let guard = 0;
    const guardLimit =
      lb == null
        ? MILKDROP_LOOP_ITERATION_CAP
        : Math.min(MILKDROP_LOOP_ITERATION_CAP, lb.remaining);
    // Same hard wall-clock contract as the JIT tier: check every interval
    // iterations, and let a nested loop's trip stop every parent.
    const deadline = lb?.deadlineMs ?? 0;
    const deadlineInterval = deadlineCheckInterval(block);
    let deadlineExceeded = false;
    const deadlineReached = () =>
      deadline !== 0 && (guard & (deadlineInterval - 1)) === 0
        ? Date.now() >= deadline
        : false;
    const run = (statements: readonly MilkdropCompiledStatement[]) => {
      for (const statement of statements) {
        if (!statement) continue;
        if (deadlineExceeded) return;
        if (statement.control) {
          const { kind, body } = statement.control;
          if (kind === 'loop') {
            const rawCount = statement.control.count
              ? evaluateMilkdropExpression(
                  statement.control.count,
                  mirroredEnv,
                  helpers,
                )
              : MILKDROP_LOOP_ITERATION_CAP;
            const count = Math.min(
              MILKDROP_LOOP_ITERATION_CAP,
              Math.max(0, Math.trunc(rawCount) || 0),
            );
            for (
              let index = 0;
              index < count && guard < guardLimit;
              index += 1, guard += 1
            ) {
              if (deadlineReached()) {
                deadlineExceeded = true;
                break;
              }
              run(body);
            }
          } else {
            while (guard < guardLimit) {
              if (deadlineReached()) {
                deadlineExceeded = true;
                break;
              }
              const condition = statement.control.condition
                ? evaluateMilkdropExpression(
                    statement.control.condition,
                    mirroredEnv,
                    helpers,
                  )
                : 1;
              // Close-factor truthiness, same as the JIT path above.
              if (!(Math.abs(condition) > MILKDROP_EEL_CLOSE_FACTOR)) break;
              guard += 1;
              run(body);
            }
          }
          continue;
        }

        let value = evaluateMilkdropExpression(
          statement.expression,
          mirroredEnv,
          helpers,
        );
        if (!Number.isFinite(value)) value = 0;

        if (statement.target === 'megabuf' || statement.target === 'gmegabuf') {
          const index = toMilkdropBufferIndex(
            statement.targetExpression
              ? evaluateMilkdropExpression(
                  statement.targetExpression,
                  mirroredEnv,
                  helpers,
                )
              : 0,
          );
          const buffer = statement.target === 'megabuf' ? mb : gb;
          const size =
            statement.target === 'megabuf'
              ? MILKDROP_MEGABUF_SIZE
              : MILKDROP_GMEGABUF_SIZE;
          if (index >= 0 && index < size) buffer[index] = value;
          e[statement.target] = value;
          continue;
        }

        mirroredEnv[statement.target] = value;
      }
    };
    run(block.statements);
    if (lb != null) {
      lb.remaining -= guard;
      if (deadlineExceeded) lb.deadlineExceeded = true;
    }
  };
}

/**
 * Compiles a program block into a single callable, memoised per block and RNG
 * mode. The default `'closure'` mode keeps the conformance contract (the
 * caller supplies a draw callable); `'inline'` compiles the LCG into the body
 * against a shared `EelRngCell`.
 */
export function compileMilkdropProgram(
  block: MilkdropProgramBlock,
  options: MilkdropProgramOptions = COMPILE_DEFAULTS,
): MilkdropProgramFn {
  const variants = compiledPrograms.get(block) ?? {};
  const cached = variants[options.rng];
  if (cached) {
    return cached;
  }

  const compiled =
    block.statements.length === 0
      ? NO_OP
      : isJitAvailable()
        ? (new Function(
            'e',
            's',
            'r',
            'l',
            'mb',
            'gb',
            'rng',
            'lb',
            compileProgramSource(block, options.rng),
          ) as MilkdropProgramFn)
        : buildInterpretedProgram(block, options.rng);

  variants[options.rng] = compiled;
  compiledPrograms.set(block, variants);
  return compiled;
}

/**
 * Pre-warms the per-block JIT cache for every program in a compiled preset,
 * yielding to the event loop between blocks.
 *
 * Without this, all `new Function` parse/compile work lands inside the first
 * rendered frame of a newly applied preset — one long task mid-blend that
 * visibly stalls playback on mobile (hundreds of ms for equation-heavy
 * presets, measured on a Galaxy S22). Compiling block-by-block ahead of the
 * swap splits that into frame-sized slices; the swap then finds every block
 * already cached.
 *
 * `shouldAbort` lets a superseded preset load stop wasting main-thread time.
 */
export async function prewarmMilkdropPrograms(
  ir: {
    programs: {
      init: MilkdropProgramBlock;
      perFrame: MilkdropProgramBlock;
      perPixel: MilkdropProgramBlock;
    };
    customWaves: Array<{
      programs: {
        init: MilkdropProgramBlock;
        perFrame: MilkdropProgramBlock;
        perPoint: MilkdropProgramBlock;
      };
    }>;
    customShapes: Array<{
      programs: {
        init: MilkdropProgramBlock;
        perFrame: MilkdropProgramBlock;
      };
    }>;
  },
  shouldAbort?: () => boolean,
): Promise<void> {
  // Best-effort warm-up: partially-shaped IR (test doubles, presets stripped
  // by a compile fallback) just skips instead of throwing mid-load.
  if (!ir?.programs) {
    return;
  }
  // Nothing to pre-warm without the JIT: buildInterpretedProgram just closes
  // over the block, so the cost this function exists to move off the first
  // frame does not exist on the CSP tier. Running anyway spent a setTimeout
  // round-trip per block — pure added startup latency for the users already
  // on the slower tier.
  if (!isJitAvailable()) {
    return;
  }
  const blocks: MilkdropProgramBlock[] = [
    ir.programs.init,
    ir.programs.perFrame,
    ir.programs.perPixel,
  ];
  for (const wave of ir.customWaves ?? []) {
    blocks.push(wave.programs.init, wave.programs.perFrame);
    blocks.push(wave.programs.perPoint);
  }
  for (const shape of ir.customShapes ?? []) {
    blocks.push(shape.programs.init, shape.programs.perFrame);
  }

  const yieldToEventLoop = () =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));

  for (const block of blocks) {
    if (shouldAbort?.()) {
      return;
    }
    if (block.statements.length === 0) {
      continue;
    }
    // Both RNG modes: production runs the inline variant, the conformance
    // and differential harnesses the closure variant. Warming one leaves the
    // other's parse/compile on the first rendered frame.
    const cached = compiledPrograms.get(block);
    if (cached?.closure && cached?.inline) {
      continue;
    }
    if (!cached?.closure) compileMilkdropProgram(block);
    if (!cached?.inline) compileMilkdropProgram(block, { rng: 'inline' });
    await yieldToEventLoop();
  }
}
