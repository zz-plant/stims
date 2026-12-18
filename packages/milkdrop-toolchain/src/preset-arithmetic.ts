/**
 * Symbolic preset arithmetic and namespace-safe register remapping (#1678).
 *
 * Blends a base preset (geometry, motion, warp) with a style preset (palette,
 * waves, shapes, composite mood) and optional subtraction preset without
 * letting overlapping `q1`–`q32`, `t1`–`t8`, or custom user variables corrupt
 * each other's equations. Preserves multi-parent lineage via `remix_of_N_*`.
 */

import {
  MILKDROP_BUILTIN_DOCS,
  MILKDROP_INTRINSIC_FUNCTION_NAMES,
  MILKDROP_INTRINSIC_IDENTIFIER_NAMES,
  MILKDROP_Q_REGISTER_COUNT,
  MILKDROP_T_REGISTER_COUNT,
} from './builtin-docs.ts';
import {
  DEFAULT_MILKDROP_STATE,
  MAX_CUSTOM_SHAPES,
  MAX_CUSTOM_WAVES,
} from './compiler/default-state.ts';
import { compileMilkdropPresetSource } from './compiler.ts';
import { formatMilkdropPreset } from './formatter.ts';
import {
  embedLineageFields,
  lineageFromFields,
} from './preset-lineage-fields.ts';
import type {
  MilkdropCompiledPreset,
  MilkdropDiagnostic,
  MilkdropPresetLineageRef,
  MilkdropProgramBlock,
  MilkdropShapeDefinition,
  MilkdropWaveDefinition,
} from './types.ts';

const Q_REG_PATTERN = /^q([1-9]|[12]\d|3[0-2])$/u;
const T_REG_PATTERN = /^t([1-8])$/u;
const GLOBAL_REG_PATTERN = /^reg\d{2}$/u;
const IDENT_SCAN = /\b([a-zA-Z_][a-zA-Z0-9_]*)\b/gu;

const BUILTIN_IDENTIFIERS = new Set<string>([
  ...MILKDROP_BUILTIN_DOCS.map((entry) => entry.name.toLowerCase()),
  ...Object.keys(DEFAULT_MILKDROP_STATE).map((name) => name.toLowerCase()),
  ...Array.from(MILKDROP_INTRINSIC_IDENTIFIER_NAMES, (name) =>
    name.toLowerCase(),
  ),
  ...Array.from(MILKDROP_INTRINSIC_FUNCTION_NAMES, (name) =>
    name.toLowerCase(),
  ),
  'monitor',
  'enabled',
  'samples',
  'sep',
  'scaling',
  'smoothing',
  'spectrum',
  'usedots',
  'thick',
  'sample',
  'value1',
  'value2',
  'x',
  'y',
  'r',
  'g',
  'b',
  'a',
  'r2',
  'g2',
  'b2',
  'a2',
  'border_r',
  'border_g',
  'border_b',
  'border_a',
  'rad',
  'ang',
  'sides',
  'textured',
  'tex_zoom',
  'tex_ang',
  'additive',
  'thickoutline',
  'instance',
  'num_inst',
  'gmegabuf',
  'megabuf',
  'reg00',
  'reg01',
  'reg02',
  'reg03',
  'reg04',
  'reg05',
  'reg06',
  'reg07',
  'reg08',
  'reg09',
]);

const PALETTE_MAIN_WAVE_FIELDS = [
  'wave_r',
  'wave_g',
  'wave_b',
  'wave_a',
] as const;
const PALETTE_BORDER_FIELDS = [
  'ob_r',
  'ob_g',
  'ob_b',
  'ob_a',
  'ib_r',
  'ib_g',
  'ib_b',
  'ib_a',
] as const;
const PALETTE_GLOBAL_FIELDS = [
  'bg_r',
  'bg_g',
  'bg_b',
  'mesh_r',
  'mesh_g',
  'mesh_b',
] as const;

export interface PresetRegisterUsage {
  qRegisters: Set<number>;
  shaderQRegisters: Set<number>;
  tRegisters: Set<number>;
  userVariables: Set<string>;
}

export interface RegisterRemapPlan {
  /** Maps lowercase source identifier -> target identifier (e.g. `q1` -> `q5`). */
  mapping: Record<string, string>;
  /** Conflicting `q` registers that could not fit in `q1..q32` and spilled to user vars. */
  spilledQRegisters: string[];
}

export interface ArithmeticPresetInput {
  id: string;
  title?: string;
  author?: string;
  source: string;
}

export interface PresetArithmeticExpression {
  baseId: string;
  styleId: string;
  subtractId?: string;
}

export interface PresetArithmeticOptions {
  base: ArithmeticPresetInput;
  style: ArithmeticPresetInput;
  subtract?: ArithmeticPresetInput;
  title?: string;
  /** Prefer style preset's composite shader when base has none (default true). */
  adoptStyleCompShader?: boolean;
}

export interface PresetArithmeticResult {
  source: string;
  title: string;
  parents: MilkdropPresetLineageRef[];
  remapping: RegisterRemapPlan;
  compiled: MilkdropCompiledPreset;
  diagnostics: MilkdropDiagnostic[];
}

function stripLineComment(line: string): string {
  const slash = line.indexOf('//');
  const hash = line.indexOf('#');
  let cut = line.length;
  if (slash >= 0 && slash < cut) cut = slash;
  if (hash >= 0 && hash < cut) cut = hash;
  return line.slice(0, cut);
}

function collectProgramIdentifiers(
  lines: readonly string[],
  out: PresetRegisterUsage,
) {
  for (const rawLine of lines) {
    const code = stripLineComment(rawLine);
    IDENT_SCAN.lastIndex = 0;
    for (
      let match = IDENT_SCAN.exec(code);
      match !== null;
      match = IDENT_SCAN.exec(code)
    ) {
      const ident = (match[1] ?? '').toLowerCase();
      const qMatch = Q_REG_PATTERN.exec(ident);
      if (qMatch) {
        out.qRegisters.add(Number(qMatch[1]));
        continue;
      }
      const tMatch = T_REG_PATTERN.exec(ident);
      if (tMatch) {
        out.tRegisters.add(Number(tMatch[1]));
        continue;
      }
      if (!BUILTIN_IDENTIFIERS.has(ident) && !GLOBAL_REG_PATTERN.test(ident)) {
        out.userVariables.add(ident);
      }
    }
  }
}

function collectShaderQRegisters(
  shaderText: string | null | undefined,
  out: PresetRegisterUsage,
) {
  if (!shaderText) return;
  for (const rawLine of shaderText.split(/\r?\n/u)) {
    const code = stripLineComment(rawLine);
    IDENT_SCAN.lastIndex = 0;
    for (
      let match = IDENT_SCAN.exec(code);
      match !== null;
      match = IDENT_SCAN.exec(code)
    ) {
      const ident = (match[1] ?? '').toLowerCase();
      const qMatch = Q_REG_PATTERN.exec(ident);
      if (qMatch) {
        const reg = Number(qMatch[1]);
        out.qRegisters.add(reg);
        out.shaderQRegisters.add(reg);
      }
    }
  }
}

/**
 * Collects all `q1..q32`, `t1..t8`, and custom user variable names referenced
 * across a compiled preset's equation blocks and shaders.
 */
export function analyzePresetRegisterUsage(
  compiled: MilkdropCompiledPreset,
): PresetRegisterUsage {
  const usage: PresetRegisterUsage = {
    qRegisters: new Set<number>(),
    shaderQRegisters: new Set<number>(),
    tRegisters: new Set<number>(),
    userVariables: new Set<string>(),
  };
  const { ir } = compiled;
  collectProgramIdentifiers(ir.programs.init.sourceLines, usage);
  collectProgramIdentifiers(ir.programs.perFrame.sourceLines, usage);
  collectProgramIdentifiers(ir.programs.perPixel.sourceLines, usage);

  for (const wave of ir.customWaves) {
    collectProgramIdentifiers(wave.programs.init.sourceLines, usage);
    collectProgramIdentifiers(wave.programs.perFrame.sourceLines, usage);
    collectProgramIdentifiers(wave.programs.perPoint.sourceLines, usage);
  }
  for (const shape of ir.customShapes) {
    collectProgramIdentifiers(shape.programs.init.sourceLines, usage);
    collectProgramIdentifiers(shape.programs.perFrame.sourceLines, usage);
  }

  collectShaderQRegisters(ir.shaderSource?.warp ?? ir.shaderText.warp, usage);
  collectShaderQRegisters(ir.shaderSource?.comp ?? ir.shaderText.comp, usage);
  return usage;
}

/**
 * Computes a collision-free identifier remapping for `donor` relative to
 * `base`. Overlapping `q1..q32` and `t1..t8` registers are reassigned to
 * unused slots (giving shader-referenced `q` registers priority for `q` slots);
 * overlapping custom user variables receive a deterministic `_mix_` prefix.
 */
export function planRegisterRemapping(
  baseUsage: PresetRegisterUsage,
  donorUsage: PresetRegisterUsage,
): RegisterRemapPlan {
  const mapping: Record<string, string> = {};
  const spilledQRegisters: string[] = [];

  const occupiedQ = new Set<number>([
    ...baseUsage.qRegisters,
    ...donorUsage.qRegisters,
  ]);
  const occupiedT = new Set<number>([
    ...baseUsage.tRegisters,
    ...donorUsage.tRegisters,
  ]);
  const occupiedUsers = new Set<string>([
    ...baseUsage.userVariables,
    ...donorUsage.userVariables,
  ]);

  const collidingQ = [...donorUsage.qRegisters]
    .filter((reg) => baseUsage.qRegisters.has(reg))
    .sort((a, b) => {
      const aShader = donorUsage.shaderQRegisters.has(a) ? 0 : 1;
      const bShader = donorUsage.shaderQRegisters.has(b) ? 0 : 1;
      return aShader !== bShader ? aShader - bShader : a - b;
    });

  const allocateFreeQ = (): number | null => {
    for (let slot = 1; slot <= MILKDROP_Q_REGISTER_COUNT; slot += 1) {
      if (!occupiedQ.has(slot)) {
        occupiedQ.add(slot);
        return slot;
      }
    }
    return null;
  };

  const allocateUserName = (preferred: string): string => {
    let candidate = preferred;
    let suffix = 2;
    while (occupiedUsers.has(candidate) || BUILTIN_IDENTIFIERS.has(candidate)) {
      candidate = `${preferred}_${suffix}`;
      suffix += 1;
    }
    occupiedUsers.add(candidate);
    return candidate;
  };

  for (const reg of collidingQ) {
    const freeSlot = allocateFreeQ();
    if (freeSlot !== null) {
      mapping[`q${reg}`] = `q${freeSlot}`;
    } else {
      const spilled = allocateUserName(`_mix_q${reg}`);
      mapping[`q${reg}`] = spilled;
      spilledQRegisters.push(`q${reg}`);
    }
  }

  const collidingT = [...donorUsage.tRegisters]
    .filter((reg) => baseUsage.tRegisters.has(reg))
    .sort((a, b) => a - b);

  for (const reg of collidingT) {
    let freeSlot: number | null = null;
    for (let slot = 1; slot <= MILKDROP_T_REGISTER_COUNT; slot += 1) {
      if (!occupiedT.has(slot)) {
        occupiedT.add(slot);
        freeSlot = slot;
        break;
      }
    }
    mapping[`t${reg}`] =
      freeSlot !== null ? `t${freeSlot}` : allocateUserName(`_mix_t${reg}`);
  }

  const collidingUsers = [...donorUsage.userVariables]
    .filter((name) => baseUsage.userVariables.has(name))
    .sort((a, b) => a.localeCompare(b));

  for (const name of collidingUsers) {
    mapping[name] = allocateUserName(`_mix_${name}`);
  }

  return { mapping, spilledQRegisters };
}

/**
 * Rewrites identifiers in a single EEL or shader line according to `mapping`,
 * leaving comments untouched and respecting word boundaries so `q1` never
 * corrupts `q10` or `eq1`.
 */
export function rewriteIdentifiersInLine(
  line: string,
  mapping: Readonly<Record<string, string>>,
): string {
  if (Object.keys(mapping).length === 0) return line;
  const code = stripLineComment(line);
  const comment = line.slice(code.length);
  const rewritten = code.replace(IDENT_SCAN, (token) => {
    const replacement = mapping[token.toLowerCase()];
    return replacement ?? token;
  });
  return `${rewritten}${comment}`;
}

function remapProgramBlock(
  block: MilkdropProgramBlock,
  mapping: Readonly<Record<string, string>>,
): MilkdropProgramBlock {
  return {
    ...block,
    sourceLines: block.sourceLines.map((line) =>
      rewriteIdentifiersInLine(line, mapping),
    ),
  };
}

const BASE_OWNED_MOTION_TARGETS = new Set([
  'zoom',
  'rot',
  'warp',
  'cx',
  'cy',
  'dx',
  'dy',
  'sx',
  'sy',
  'decay',
]);

function keepStylePerFrameStatements(lines: readonly string[]): string[] {
  const kept: string[] = [];
  for (const line of lines) {
    const code = stripLineComment(line);
    const statements = code
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const filtered = statements.filter((stmt) => {
      const assign = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=(?!=)/u.exec(stmt);
      if (!assign) return true;
      return !BASE_OWNED_MOTION_TARGETS.has((assign[1] ?? '').toLowerCase());
    });
    if (filtered.length > 0) {
      kept.push(`${filtered.join('; ')};`);
    }
  }
  return kept;
}

function mergeProgramBlocks(
  baseBlock: MilkdropProgramBlock,
  donorLines: readonly string[],
): MilkdropProgramBlock {
  return {
    ...baseBlock,
    sourceLines: [...baseBlock.sourceLines, ...donorLines],
  };
}

function mergeCustomWaves(
  baseWaves: readonly MilkdropWaveDefinition[],
  styleWaves: readonly MilkdropWaveDefinition[],
  mapping: Readonly<Record<string, string>>,
): MilkdropWaveDefinition[] {
  const merged: MilkdropWaveDefinition[] = baseWaves.map((w) => ({
    ...w,
    fields: { ...w.fields },
    programs: {
      init: {
        ...w.programs.init,
        sourceLines: [...w.programs.init.sourceLines],
      },
      perFrame: {
        ...w.programs.perFrame,
        sourceLines: [...w.programs.perFrame.sourceLines],
      },
      perPoint: {
        ...w.programs.perPoint,
        sourceLines: [...w.programs.perPoint.sourceLines],
      },
    },
  }));

  const usedSlots = new Set(merged.map((w) => w.index));
  for (const wave of styleWaves) {
    if (merged.length >= MAX_CUSTOM_WAVES) break;
    if ((wave.fields.enabled ?? 0) <= 0) continue;
    let nextSlot = 1;
    while (usedSlots.has(nextSlot) && nextSlot <= MAX_CUSTOM_WAVES) {
      nextSlot += 1;
    }
    if (nextSlot > MAX_CUSTOM_WAVES) break;
    usedSlots.add(nextSlot);
    merged.push({
      ...wave,
      index: nextSlot,
      fields: { ...wave.fields },
      programs: {
        init: remapProgramBlock(wave.programs.init, mapping),
        perFrame: remapProgramBlock(wave.programs.perFrame, mapping),
        perPoint: remapProgramBlock(wave.programs.perPoint, mapping),
      },
    });
  }
  return merged;
}

function mergeCustomShapes(
  baseShapes: readonly MilkdropShapeDefinition[],
  styleShapes: readonly MilkdropShapeDefinition[],
  mapping: Readonly<Record<string, string>>,
): MilkdropShapeDefinition[] {
  const merged: MilkdropShapeDefinition[] = baseShapes.map((s) => ({
    ...s,
    fields: { ...s.fields },
    programs: {
      init: {
        ...s.programs.init,
        sourceLines: [...s.programs.init.sourceLines],
      },
      perFrame: {
        ...s.programs.perFrame,
        sourceLines: [...s.programs.perFrame.sourceLines],
      },
    },
  }));

  const usedSlots = new Set(merged.map((s) => s.index));
  for (const shape of styleShapes) {
    if (merged.length >= MAX_CUSTOM_SHAPES) break;
    if ((shape.fields.enabled ?? 0) <= 0) continue;
    let nextSlot = 1;
    while (usedSlots.has(nextSlot) && nextSlot <= MAX_CUSTOM_SHAPES) {
      nextSlot += 1;
    }
    if (nextSlot > MAX_CUSTOM_SHAPES) break;
    usedSlots.add(nextSlot);
    merged.push({
      ...shape,
      index: nextSlot,
      fields: { ...shape.fields },
      programs: {
        init: remapProgramBlock(shape.programs.init, mapping),
        perFrame: remapProgramBlock(shape.programs.perFrame, mapping),
      },
    });
  }
  return merged;
}

/**
 * Parses an algebraic preset expression of the form `base + style` or
 * `base + style - subtract`.
 */
export function parsePresetArithmeticExpression(
  expression: string,
): PresetArithmeticExpression {
  const trimmed = expression.trim();
  const match = /^([^\s+]+)\s*\+\s*([^\s+]+)(?:\s+-\s+([^\s+]+))?$/u.exec(
    trimmed,
  );
  if (!match) {
    throw new Error(
      `Invalid arithmetic expression "${expression}". Expected "<base> + <style>" or "<base> + <style> - <subtract>".`,
    );
  }
  const baseId = match[1];
  const styleId = match[2];
  const subtractId = match[3];
  if (!baseId || !styleId) {
    throw new Error(
      `Invalid arithmetic expression "${expression}". Expected "<base> + <style>" or "<base> + <style> - <subtract>".`,
    );
  }
  return subtractId ? { baseId, styleId, subtractId } : { baseId, styleId };
}

function buildParentRef(
  input: ArithmeticPresetInput,
  compiled: MilkdropCompiledPreset,
): MilkdropPresetLineageRef {
  const title = input.title?.trim() || compiled.ir.title || input.id;
  const author = input.author?.trim() || compiled.ir.author || undefined;
  return author ? { id: input.id, title, author } : { id: input.id, title };
}

/**
 * Blends `base` (geometry/motion) with `style` (palette/waves/shapes) and an
 * optional `subtract` preset (dampening strobe/energy), resolving register
 * collisions deterministically and embedding complete multi-parent lineage.
 */
export function blendPresetsArithmetic(
  options: PresetArithmeticOptions,
): PresetArithmeticResult {
  const baseCompiled = compileMilkdropPresetSource(options.base.source, {
    id: options.base.id,
    title: options.base.title,
    author: options.base.author,
  });
  const styleCompiled = compileMilkdropPresetSource(options.style.source, {
    id: options.style.id,
    title: options.style.title,
    author: options.style.author,
  });
  const subtractCompiled = options.subtract
    ? compileMilkdropPresetSource(options.subtract.source, {
        id: options.subtract.id,
        title: options.subtract.title,
        author: options.subtract.author,
      })
    : null;

  const baseUsage = analyzePresetRegisterUsage(baseCompiled);
  const styleUsage = analyzePresetRegisterUsage(styleCompiled);
  const remapping = planRegisterRemapping(baseUsage, styleUsage);

  const globals = { ...baseCompiled.ir.globals };
  for (const key of PALETTE_GLOBAL_FIELDS) {
    if (typeof styleCompiled.ir.globals[key] === 'number') {
      globals[key] = styleCompiled.ir.globals[key] as number;
    }
  }

  const mainWave = { ...baseCompiled.ir.mainWave };
  for (const key of PALETTE_MAIN_WAVE_FIELDS) {
    if (typeof styleCompiled.ir.mainWave[key] === 'number') {
      mainWave[key] = styleCompiled.ir.mainWave[key] as number;
    }
  }

  const numericFields = { ...baseCompiled.ir.numericFields };
  for (const key of PALETTE_BORDER_FIELDS) {
    if (typeof styleCompiled.ir.numericFields[key] === 'number') {
      numericFields[key] = styleCompiled.ir.numericFields[key] as number;
    }
  }
  if (typeof styleCompiled.ir.numericFields.gammaadj === 'number') {
    numericFields.gammaadj = styleCompiled.ir.numericFields.gammaadj;
  }

  const remappedStyleInit = remapProgramBlock(
    styleCompiled.ir.programs.init,
    remapping.mapping,
  );
  const remappedStylePerFrame = remapProgramBlock(
    styleCompiled.ir.programs.perFrame,
    remapping.mapping,
  );
  const stylePerFrameKept = keepStylePerFrameStatements(
    remappedStylePerFrame.sourceLines,
  );

  const subtractPerFrameLines: string[] = [];
  if (subtractCompiled) {
    const subDecay = subtractCompiled.ir.globals.decay;
    if (typeof globals.decay === 'number' && typeof subDecay === 'number') {
      globals.decay = Math.min(0.99, Math.max(0.92, globals.decay));
    }
    numericFields.brighten = 0;
    numericFields.invert = 0;
    numericFields.solarize = 0;
    subtractPerFrameLines.push('rot = rot * 0.65;', 'warp = warp * 0.7;');
  }

  const adoptComp =
    (options.adoptStyleCompShader ?? true) &&
    !baseCompiled.ir.shaderText.comp &&
    Boolean(styleCompiled.ir.shaderText.comp) &&
    remapping.spilledQRegisters.length === 0;

  const styleCompSource =
    styleCompiled.ir.shaderSource?.comp ?? styleCompiled.ir.shaderText.comp;
  const remappedStyleComp =
    adoptComp && styleCompSource
      ? styleCompSource
          .split(/\r?\n/u)
          .map((line) => rewriteIdentifiersInLine(line, remapping.mapping))
          .join('\n')
      : null;

  const baseParent = buildParentRef(options.base, baseCompiled);
  const styleParent = buildParentRef(options.style, styleCompiled);
  const existingBaseParents =
    lineageFromFields(baseCompiled.ir.preservedFields) ?? [];
  const existingStyleParents =
    lineageFromFields(styleCompiled.ir.preservedFields) ?? [];
  const parentsMap = new Map<string, MilkdropPresetLineageRef>();
  for (const ref of [
    baseParent,
    styleParent,
    ...(subtractCompiled && options.subtract
      ? [buildParentRef(options.subtract, subtractCompiled)]
      : []),
    ...existingBaseParents,
    ...existingStyleParents,
  ]) {
    if (!parentsMap.has(ref.id)) {
      parentsMap.set(ref.id, ref);
    }
  }
  const parents = [...parentsMap.values()];

  const title =
    options.title?.trim() ||
    (options.subtract && subtractCompiled
      ? `${baseParent.title} + ${styleParent.title} - ${buildParentRef(options.subtract, subtractCompiled).title}`
      : `${baseParent.title} + ${styleParent.title}`);

  const mergedAuthors = [
    ...new Set(
      parents.map((p) => p.author).filter((a): a is string => Boolean(a)),
    ),
  ].join(' + ');

  const mergedCompiledDraft: MilkdropCompiledPreset = {
    ...baseCompiled,
    title,
    ir: {
      ...baseCompiled.ir,
      title,
      author: mergedAuthors || baseCompiled.ir.author,
      globals,
      mainWave,
      numericFields,
      customWaves: mergeCustomWaves(
        baseCompiled.ir.customWaves,
        styleCompiled.ir.customWaves,
        remapping.mapping,
      ),
      customShapes: mergeCustomShapes(
        baseCompiled.ir.customShapes,
        styleCompiled.ir.customShapes,
        remapping.mapping,
      ),
      programs: {
        init: mergeProgramBlocks(
          baseCompiled.ir.programs.init,
          remappedStyleInit.sourceLines,
        ),
        perFrame: mergeProgramBlocks(baseCompiled.ir.programs.perFrame, [
          ...stylePerFrameKept,
          ...subtractPerFrameLines,
        ]),
        perPixel: baseCompiled.ir.programs.perPixel,
      },
      shaderText: {
        ...baseCompiled.ir.shaderText,
        warp: baseCompiled.ir.shaderText.warp,
        comp: remappedStyleComp ?? baseCompiled.ir.shaderText.comp,
      },
      shaderSource: {
        warp:
          baseCompiled.ir.shaderSource?.warp ?? baseCompiled.ir.shaderText.warp,
        comp:
          remappedStyleComp ??
          baseCompiled.ir.shaderSource?.comp ??
          baseCompiled.ir.shaderText.comp,
      },
    },
  };

  const formatted = formatMilkdropPreset(mergedCompiledDraft);
  const source = embedLineageFields(formatted, parents);
  const compiled = compileMilkdropPresetSource(source, {
    id: `${options.base.id}__plus__${options.style.id}`,
    title,
    author: mergedAuthors || undefined,
  });

  return {
    source,
    title,
    parents,
    remapping,
    compiled,
    diagnostics: compiled.diagnostics,
  };
}
