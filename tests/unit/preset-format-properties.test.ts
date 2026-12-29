/**
 * Rules the preset text keeps for any input, checked by @anomaly/tear on
 * generated presets, titles and links: Format and Export never change what a
 * preset does, a title survives being saved, a knob changes only its own
 * field, and a copied link brings back the same code.
 *
 * The seed is fixed, so a release check never meets a new input. To look for
 * new ones: `STIMS_PBT_RUNS=5000 STIMS_PBT_SEED=7 bun test <this file>`.
 */
import { expect } from 'bun:test';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/bun';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import {
  readMilkdropField,
  upsertMilkdropFields,
} from 'milkdrop-toolchain/src/formatter.ts';
import { exportMilkdrop2Preset } from 'milkdrop-toolchain/src/milkdrop2-export.ts';
import {
  buildRemixShareUrl,
  decodePresetCodeFromHash,
} from '../../src/js/frontend/url-state.ts';

const options = {
  maxRuns: Number(process.env.STIMS_PBT_RUNS ?? 150),
  seed: Number(process.env.STIMS_PBT_SEED ?? 1),
  timeout: 60_000,
  failureDir: 'none',
} as const;

const statement = gen
  .array(
    gen.constantFrom(
      'zoom = zoom + 0.1',
      'q1 = 1;',
      'q2 = if(above(bass,1),',
      '2,3)',
      ';',
      '// note',
      '/* c */',
      'rot=0.1; q3 = 2;',
      'megabuf(0) = 2;',
      'loop(3, q4 = q4 + 1);',
      'x =',
      'q5 = 1 // a; q6 = 2',
      'exec2(q8=1,q9=2)',
      '(',
      ')',
      'q1 = -q2^2;',
      'a=b=3;',
    ),
    { minLength: 1, maxLength: 3 },
  )
  .map((parts) => parts.join(''));
const program = gen
  .tuple(
    gen.constantFrom(
      'per_frame_',
      'per_frame_init_',
      'per_pixel_',
      'wave_0_per_point',
      'wave_0_init',
      'shape_1_per_frame',
    ),
    gen.array(statement, { minLength: 1, maxLength: 4 }),
  )
  .map(([key, lines]) =>
    lines.map((line, index) => `${key}${index + 1}=${line}`).join('\n'),
  );
const shader = gen
  .tuple(
    gen.constantFrom('warp', 'comp'),
    gen.bool(),
    gen.array(
      gen.constantFrom(
        'shader_body',
        '{',
        '}',
        'ret = tex2D(sampler_main, uv).xyz;',
        '// c',
        '',
        '#define A 1',
        '[loop]',
        'per_frame_1=zoom=2;',
        'zoom=3',
      ),
      { maxLength: 8 },
    ),
  )
  .map(([stage, section, lines]) =>
    section
      ? [`[${stage}_shader]`, ...lines].join('\n')
      : lines
          .map((line, index) => `${stage}_${index + 1}=\`${line}`)
          .join('\n'),
  );
const preset = gen
  .tuple(gen.array(program, { maxLength: 3 }), shader)
  .map(([programs, shaderText]) =>
    [
      '[preset00]',
      'wavecode_0_enabled=1',
      'shapecode_1_enabled=1',
      ...programs,
      shaderText,
    ].join('\n'),
  );

const compile = (raw: string) =>
  compileMilkdropPresetSource(raw, { id: 'generated', title: 'Generated' });

/** Where a statement sits in the text is not what it does. */
const POSITION = new Set(['line', 'start', 'end', 'column', 'source']);
const withoutPositions = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, entry) =>
      POSITION.has(key) ? undefined : entry,
    ),
  );
const programsOf = ({ ir }: ReturnType<typeof compile>) =>
  withoutPositions([
    ir.programs.init.statements,
    ir.programs.perFrame.statements,
    ir.programs.perPixel.statements,
    ir.customWaves.map(({ programs }) => [
      programs.init.statements,
      programs.perPoint.statements,
    ]),
    ir.customShapes.map(({ programs }) => programs.perFrame.statements),
  ]);
const shadersOf = ({ ir }: ReturnType<typeof compile>) => [
  ir.shaderText.warp,
  ir.shaderText.comp,
];

propTest(
  'Format keeps what a preset does',
  options,
  property(preset, (raw) => {
    const before = compile(raw);
    const after = compile(before.formattedSource);
    expect(programsOf(after)).toEqual(programsOf(before));
    expect(shadersOf(after)).toEqual(shadersOf(before));
    expect(after.formattedSource).toBe(before.formattedSource);
  }),
);

propTest(
  'Export keeps what a preset does',
  options,
  property(preset, (raw) => {
    const before = compile(raw);
    const after = compile(exportMilkdrop2Preset(before));
    expect(programsOf(after)).toEqual(programsOf(before));
  }),
);

const words = gen.string({
  minLength: 1,
  maxLength: 24,
  charset: 'ascii_printable',
});

propTest(
  'a title survives being saved and opened',
  options,
  property(
    words.map((text) => text.trim()).filter((text) => text !== ''),
    (title) => {
      const saved = compileMilkdropPresetSource('zoom=1\n', { title });
      expect(compile(saved.formattedSource).ir.title).toBe(title);
    },
  ),
);

const KNOBS = ['zoom', 'decay', 'wave_r', 'ob_size', 'gammaadj', 'rot', 'warp'];
const settingLine = gen.oneOf(
  gen
    .tuple(
      gen.constantFrom(...KNOBS, 'fDecay', 'fOuterBorderSize', 'per_frame_1'),
      gen.constantFrom('=', ' = '),
      gen.constantFrom('1', '-2.5', '.5', '', '1 // c', 'zoom = zoom + 1;'),
    )
    .map((parts) => parts.join('')),
  gen.constantFrom('', '[preset00]', '[warp_shader]', '; note', 'junk', '=3'),
);

propTest(
  'a knob changes its own field and nothing else',
  options,
  property(
    gen.array(settingLine, { maxLength: 10 }),
    gen.constantFrom('\n', '\r\n'),
    gen.constantFrom(...KNOBS),
    gen.int({ min: 0, max: 400 }),
    (lines, newline, knob, hundredths) => {
      const before = lines.join(newline);
      const after = upsertMilkdropFields(before, { [knob]: hundredths / 100 });
      expect(readMilkdropField(after, knob)).toBe(hundredths / 100);
      for (const other of KNOBS.filter((name) => name !== knob)) {
        expect(readMilkdropField(after, other)).toBe(
          readMilkdropField(before, other),
        );
      }
      expect(shadersOf(compile(after))).toEqual(shadersOf(compile(before)));
    },
  ),
);

propTest(
  'a copied link brings back the same code',
  options,
  property(gen.string({ minLength: 1, maxLength: 400 }), (code) => {
    // A byte order mark is not code, and the link drops it.
    const text = code.replaceAll('\uFEFF', '');
    if (text === '') return;
    const url = buildRemixShareUrl('https://toil.fyi/?preset=a', text);
    expect(decodePresetCodeFromHash(new URL(url).hash)).toBe(text);
  }),
);
