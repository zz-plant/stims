import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildShaderProgramPayload,
  clearShaderAnalysisCaches,
  extractNativeShaderBody,
  extractShaderControls,
  finishRawGlslForWebGl,
  normalizeHlslToGlsl,
  splitShaderGlobalsAndBody,
} from '../src/compiler/shader-analysis.ts';
import { generateGlslFromShaderStatements } from '../src/compiler/shader-analysis-glsl.ts';
import { setShaderBranchDesugarEnabled } from '../src/compiler/shader-branch-desugar.ts';
import { compileMilkdropPresetSource } from '../src/compiler.ts';
import { parseMilkdropShaderStatement } from '../src/shader-ast.ts';

const legacySupportedFeedbackFixture = readFileSync(
  join(
    import.meta.dir,
    'fixtures/legacy/legacy-supported-feedback-subset.milk',
  ),
  'utf8',
);

const legacyUnsupportedShaderFixture = readFileSync(
  join(
    import.meta.dir,
    'fixtures/legacy/legacy-unsupported-full-shader-code.milk',
  ),
  'utf8',
);

const projectmNoiseVolumeFixture = readFileSync(
  join(
    import.meta.dir,
    'fixtures/projectm-upstream/261-compshader-noisevol_lq.milk',
  ),
  'utf8',
);

describe('milkdrop compiler shader analysis', () => {
  // shaderSourcePrepCache and shaderStatementCache are module-level, so a test
  // that leaves entries behind changes what later tests compile. Two tests
  // cleared them inline, which left every other test in the file dependent on
  // execution order — the tex3D lowering assertions below passed alone and
  // failed after the fixture-heavy tests ran first. Reset for all of them.
  beforeEach(() => {
    clearShaderAnalysisCaches();
  });

  test('reuses parsed statements for immutable shader source', () => {
    const source = 'rot = bass * 0.25; zoom = 1.1';

    const first = extractShaderControls(source, { bass: 0.4 });
    const second = extractShaderControls(source, { bass: 0.8 });

    expect(first.statements).toHaveLength(2);
    expect(second.statements).toHaveLength(2);
    expect(second.statements[0]).toBe(first.statements[0]);
    expect(second.statements[1]).toBe(first.statements[1]);
    expect(second.controls.rotation).not.toBe(first.controls.rotation);
  });

  test('does not let consumers corrupt a cached shader statement', () => {
    const source = 'rot = bass * 0.25';

    const first = extractShaderControls(source, { bass: 0.4 });
    const statement = first.statements[0];
    expect(statement).toBeDefined();
    if (!statement) {
      throw new Error('Expected the shader statement to parse.');
    }

    expect(Reflect.set(statement, 'target', 'corrupted')).toBe(false);
    expect(Reflect.set(statement.expression, 'type', 'literal')).toBe(false);

    const second = extractShaderControls(source, { bass: 0.8 });
    expect(second.statements[0]).toBe(statement);
    expect(second.statements[0]?.target).toBe('rot');
    expect(second.statements[0]?.expression.type).toBe('binary');
    expect(second.controls.rotation).toBeCloseTo(0.2, 6);
  });

  test('keeps shared scalar control aliases aligned across extraction paths', () => {
    const analysis = extractShaderControls(
      `
rot = 0.25
scale = 1.2
feedback_alpha = 0.35
red = 0.8
green = 0.6
blue = 0.4
texture_amount = 0.5
texture_source = noise
warp_texture_amount = 0.12
warp_texture_scale = vec2(1.1, 1.2)
    `.trim(),
    );

    expect(analysis.supported).toBe(true);
    expect(analysis.unsupportedLines).toEqual([]);
    expect(analysis.controls.rotation).toBeCloseTo(0.25, 6);
    expect(analysis.controls.zoom).toBeCloseTo(1.2, 6);
    expect(analysis.controls.mixAlpha).toBeCloseTo(0.35, 6);
    expect(analysis.controls.colorScale).toMatchObject({
      r: 0.8,
      g: 0.6,
      b: 0.4,
    });
    expect(analysis.controls.textureLayer).toMatchObject({
      source: 'noise',
      amount: 0.5,
    });
    expect(analysis.controls.warpTexture).toMatchObject({
      amount: 0.12,
      scaleX: 1.1,
      scaleY: 1.2,
    });
  });

  test('splats scalar texture transforms across both axes', () => {
    const analysis = extractShaderControls(
      `
texture_offset = 0.25
texture_scale = 1.1
warp_texture_offset += -0.1
warp_texture_scale = bass_att * 0.5
      `.trim(),
      { bass_att: 0.4 },
    );

    expect(analysis.supported).toBe(true);
    expect(analysis.unsupportedLines).toEqual([]);
    expect(analysis.controls.textureLayer).toMatchObject({
      offsetX: 0.25,
      offsetY: 0.25,
      scaleX: 1.1,
      scaleY: 1.1,
    });
    expect(analysis.controls.warpTexture).toMatchObject({
      offsetX: -0.1,
      offsetY: -0.1,
      scaleX: 0.2,
      scaleY: 0.2,
    });
  });

  test('extracts supported shader controls from the legacy feedback fixture', () => {
    const compiled = compileMilkdropPresetSource(
      legacySupportedFeedbackFixture,
      {
        id: 'legacy-supported-feedback-subset',
      },
    );

    const warpAnalysis = extractShaderControls(compiled.ir.shaderText.warp);
    const compAnalysis = extractShaderControls(compiled.ir.shaderText.comp);

    expect(warpAnalysis.supported).toBe(true);
    expect(warpAnalysis.unsupportedLines).toEqual([]);
    expect(warpAnalysis.controls.warpScale).toBeCloseTo(0.65, 6);
    expect(warpAnalysis.controls.offsetX).toBeCloseTo(0.03, 6);
    expect(warpAnalysis.controls.offsetY).toBeCloseTo(-0.02, 6);

    expect(compAnalysis.supported).toBe(true);
    expect(compAnalysis.controls.mixAlpha).toBeCloseTo(0.24, 6);
    expect(compAnalysis.controls.tint).toMatchObject({
      r: 1,
      g: 0.7,
      b: 0.5,
    });
    expect(compAnalysis.controls.saturation).toBeCloseTo(1.2, 6);
    expect(compAnalysis.controls.contrast).toBeCloseTo(1.08, 6);
  });

  test('builds direct shader payloads from parsed shader statements', () => {
    const compiled = compileMilkdropPresetSource(
      legacyUnsupportedShaderFixture,
      {
        id: 'legacy-unsupported-full-shader-code',
      },
    );

    expect(compiled.ir.shaderText.supported).toBe(true);
    expect(compiled.ir.shaderText.unsupportedLines).toEqual([]);

    const statement = parseMilkdropShaderStatement(
      'ret=tex2d(sampler_main,uv).rgb*gain',
    );
    expect(statement).not.toBeNull();
    if (!statement) {
      throw new Error('Expected direct shader statement to parse');
    }
    const payload = buildShaderProgramPayload({
      stage: 'comp',
      statements: [statement],
      normalizedLines: ['ret=tex2d(sampler_main,uv).rgb*gain'],
      requiresControlFallback: true,
      supportedBackends: ['webgl', 'webgpu'],
    });

    expect(payload.execution.kind).toBe('direct-feedback-program');
    expect(payload.execution.entryTarget).toBe('ret');
    expect(payload.execution.statementTargets).toEqual(['ret']);
    expect(payload.execution.requiresControlFallback).toBe(true);
    expect(payload.source).toBe('ret=tex2d(sampler_main,uv).rgb*gain');
  });

  test('emits known MilkDrop shader operators and signal aliases to valid GLSL', () => {
    const powStatement = parseMilkdropShaderStatement(
      'ret = tex2d(sampler_main, uv).rgb * vec3(bassAtt ^ 2.0, midAtt, trebleAtt)',
    );
    const bitwiseOrStatement = parseMilkdropShaderStatement(
      'gain = bassAtt | 2.0',
    );
    const bitwiseAndStatement = parseMilkdropShaderStatement(
      'mask = midAtt & 1.0',
    );

    expect(powStatement).not.toBeNull();
    expect(bitwiseOrStatement).not.toBeNull();
    expect(bitwiseAndStatement).not.toBeNull();
    if (!powStatement || !bitwiseOrStatement || !bitwiseAndStatement) {
      throw new Error('Expected known MilkDrop shader constructs to parse');
    }

    const glsl = generateGlslFromShaderStatements(
      [powStatement, bitwiseOrStatement, bitwiseAndStatement],
      'comp',
    );

    expect(glsl).not.toBeNull();
    expect(glsl).toContain('pow(signalBassAtt, 2.0)');
    expect(glsl).toContain('signalMidAtt');
    expect(glsl).toContain('signalTrebAtt');
    expect(glsl).toContain('float(int(signalBassAtt) | int(2.0))');
    expect(glsl).toContain('float(int(signalMidAtt) & int(1.0))');
  });

  test('emits tex3D vec3 coordinates with a real z slice in GLSL', () => {
    const twoArgStatement = parseMilkdropShaderStatement(
      'ret = tex3D(sampler_fw_noisevol_lq, vec3(uv, time / 10.0)).xyz',
    );
    const threeArgStatement = parseMilkdropShaderStatement(
      'ret = tex3D(sampler_noisevol_lq, vec3(uv.x, uv.y, time / 5.0)).xyz',
    );
    const noiseStatement = parseMilkdropShaderStatement(
      'ret = tex3D(sampler_noise_lq, vec3(uv, time / 20.0)).xyz',
    );

    expect(twoArgStatement).not.toBeNull();
    expect(threeArgStatement).not.toBeNull();
    expect(noiseStatement).not.toBeNull();
    if (!twoArgStatement || !threeArgStatement || !noiseStatement) {
      throw new Error('Expected tex3D statements to parse');
    }

    const glsl = generateGlslFromShaderStatements(
      [twoArgStatement, threeArgStatement, noiseStatement],
      'comp',
    );

    expect(glsl).not.toBeNull();
    expect(glsl).toContain('sampleUv(uv, textureWrap), (signalTime / 10.0)');
    expect(glsl).toContain(
      'sampleUv(vec2(uv.x, uv.y), textureWrap), (signalTime / 5.0)',
    );
    // `noise_lq` is projectM's generated 256x256 white noise, sampled
    // through noiseLqTex (no longer sharing the smooth `noise` PNG slot). It
    // keeps its z slice: presets do call tex3D on it, and dropping the volume
    // treatment made those shader lines read as unsupported outright.
    expect(glsl).toContain(
      'sampleAuxTextureAtlas(noiseLqTex, sampleUv(uv, textureWrap), (signalTime / 20.0))',
    );
    // `noisevol` is projectM's generated 32^3 white-noise volume, sampled
    // through noisevolTex; it used to share the `noise` slot whose asset is
    // smooth perlin.
    expect(glsl).toContain(
      'sampleAuxTextureAtlas(noisevolTex, sampleUv(uv, textureWrap), (signalTime / 10.0))',
    );
  });

  test('lowers a mix of the main sample with a scaled main sample', () => {
    const analysis = extractShaderControls(
      'ret = mix(tex2d(sampler_main, uv).rgb, tex2d(sampler_main, uv).rgb * bass_att, 0.5)',
      { bass_att: 0.4 },
    );

    expect(analysis.supported).toBe(false);
    expect(analysis.unsupportedLines).toEqual([]);
    expect(analysis.controls.colorScale).toMatchObject({
      r: 0.7,
      g: 0.7,
      b: 0.7,
    });
    expect(analysis.directProgramRequired).toBe(true);
  });

  test('keeps the volume shader payload direct across native and fallback backends', () => {
    const compiled = compileMilkdropPresetSource(projectmNoiseVolumeFixture, {
      id: '261-compshader-noisevol_lq',
    });

    expect(compiled.ir.shaderText.supported).toBe(true);
    expect(compiled.ir.shaderText.compProgram).not.toBeNull();
    expect(compiled.ir.shaderText.compProgram?.execution.kind).toBe(
      'direct-feedback-program',
    );
    expect(
      compiled.ir.shaderText.compProgram?.execution.requiresControlFallback,
    ).toBe(false);
    expect(
      compiled.ir.compatibility.featureAnalysis.shaderTextExecution,
    ).toEqual({
      webgl: 'direct',
      webgpu: 'direct',
    });
    expect(compiled.ir.compatibility.backends.webgl.status).toBe('supported');
    expect(compiled.ir.compatibility.backends.webgpu.status).toBe('supported');
    expect(compiled.ir.compatibility.featureAnalysis.featuresUsed).toContain(
      'volume-textures',
    );
    expect(compiled.ir.compatibility.gpuDescriptorPlans.webgpu.routing).toBe(
      'fallback-webgl',
    );
    expect(compiled.ir.compatibility.parity.fidelityClass).toBe('exact');
  });

  test('extracts a native shader_body block and drops trailing content after its close', () => {
    const body = extractNativeShaderBody(
      'shader_body { ret = tex2d(sampler_main, uv).rgb; } dx = 0.5;',
    );
    expect(body).toBe('ret = texture2D(currentTex, uv).rgb;');
  });

  test('extracts only the first shader_body block when presets carry several', () => {
    const body = extractNativeShaderBody(
      'shader_body { ret = tex2d(sampler_main, uv).rgb; } shader_body { ret = vec3(1.0); }',
    );
    expect(body).toBe('ret = texture2D(currentTex, uv).rgb;');
    expect(body).not.toContain('vec3(1.0)');
    expect(body).not.toContain('}');
  });

  test('keeps nested if/for braces inside a native shader_body block intact', () => {
    const body = extractNativeShaderBody(
      'shader_body { if (a > 0.5) { ret = tex2d(sampler_main, uv).rgb; } else { ret = vec3(0.0); } }\n// trailing comment',
    );
    expect(body).not.toBeNull();
    expect(body).toContain(
      'if (a > 0.5) { ret = texture2D(currentTex, uv).rgb;',
    );
    expect(body).not.toContain('// trailing comment');
    expect(body?.split('{').length).toBe(body?.split('}').length);
  });

  test('rewrites texture3D volume-noise samples to the volume helpers', () => {
    const normalized = normalizeHlslToGlsl(
      'ret = texture3D(sampler_fw_noisevol_lq, vec3(uv, 0.5)).rgb;',
    );
    expect(normalized).toContain('sampleNoiseVolumeLq( vec3(uv, 0.5)).rgb;');
    expect(normalized).not.toContain('texture3D');
    expect(normalized).not.toContain('simplexTex');
  });

  test('splits typed functions with float2/uint/const returns and nested-paren args into globals', () => {
    const glsl = [
      'float2 scaleBy(vec2 v, float s) { return v * s; }',
      'uint pick(vec2 p) { return uint(p.x); }',
      'const float two() { return 2.0; }',
      'float x = 0.5;',
      'ret = scaleBy(uv, two());',
    ].join('\n');

    const { globals, body } = splitShaderGlobalsAndBody(glsl);
    expect(globals).toContain(
      'float2 scaleBy(vec2 v, float s) { return v * s; }',
    );
    expect(globals).toContain('uint pick(vec2 p) { return uint(p.x); }');
    expect(globals).toContain('const float two() { return 2.0; }');
    expect(body).toContain('float x = 0.5;');
    expect(body).toContain('ret = scaleBy(uv, two());');
    expect(body).not.toContain('{');
  });

  test('leaves bodies without function declarations untouched', () => {
    const glsl = 'float x = 0.5;\nret = tex2d(sampler_main, uv).rgb;';
    const { globals, body } = splitShaderGlobalsAndBody(glsl);
    expect(globals).toBe('');
    expect(body).toBe(glsl);
  });
});

test('keeps native shader-body aspect as a runtime uniform', () => {
  const compiled = compileMilkdropPresetSource(
    `[preset00]\nwarp_shader=float x = aspect; shader_body { ret = tex2D(sampler_main, uv); }`,
    {},
    { aspect: 16 / 9 },
  );

  expect(
    compiled.ir.shaderText.warpProgram?.normalizedLines.join(' '),
    // `aspect` is a vec4 uniform; HLSL truncates it into a float
    // declaration, which milkdropScalar reproduces.
  ).toContain('float x = milkdropScalar(aspect)');
});

describe('branch flattening for direct shader execution', () => {
  beforeAll(() => {
    setShaderBranchDesugarEnabled(true);
  });
  afterAll(() => {
    setShaderBranchDesugarEnabled(true);
  });
  beforeEach(() => {
    clearShaderAnalysisCaches();
  });

  const nativeBody = (body: string) => `shader_body {\n${body}\n}`;

  test('turns an if/else into masked assignments the statement model can run', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        vec3 ret_2;
        ret_2 = texture(sampler_pw_main, uv).xyz;
        if ((uv.x < 0.5)) {
          ret_2 = vec3(1.0, 0.0, 0.0);
        } else {
          ret_2 = vec3(0.0, 1.0, 0.0);
        };
        ret = ret_2;
      `),
    );

    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    const targets = analysis.directProgramStatements.map(
      (statement) => statement.target,
    );
    // The bare `vec3 ret_2` declaration seeds a zero write (so a later
    // swizzle write or read never meets an undefined name), then the
    // unconditional write, then both branches survive as assignments to
    // the same variable...
    expect(targets.filter((target) => target === 'ret_2')).toHaveLength(4);
    expect(analysis.directProgramLines[0]).toBe('ret_2 = vec3(0.0)');
    // ...and the else arm is the complement of the then arm, not a second
    // unconditional write.
    const lines = analysis.directProgramLines.join('\n');
    expect(lines).toContain('1.0 - (step(0.0001, abs((uv.x < 0.5))))');
  });

  test('initializes a variable a branch writes before anything else does', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        vec3 ret_2;
        bool hit_1;
        ret_2 = texture(sampler_pw_main, uv).xyz;
        if ((uv.y < 0.5)) {
          hit_1 = (uv.x < 0.5);
        } else {
          hit_1 = bool(0);
        };
        ret = ret_2;
      `),
    );

    // Without the seed the masked assignment would read an undeclared value
    // and the whole statement would be dropped.
    expect(analysis.directProgramLines[1]).toBe('hit_1 = 0.0');
  });

  test('unrolls a bounded loop into one copy of the body per iteration', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        float acc_1;
        acc_1 = 0.0;
        for (int i_1 = 0; i_1 < 4; i_1++) {
          acc_1 = (acc_1 + float(i_1));
        };
        ret = vec3(acc_1, 0.0, 0.0);
      `),
    );

    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    const lines = analysis.directProgramLines;
    // Four copies, each with the induction variable replaced by its value.
    expect(lines.filter((line) => line.startsWith('acc_1 = (acc_1 +'))).toEqual(
      [
        'acc_1 = (acc_1 + float(0))',
        'acc_1 = (acc_1 + float(1))',
        'acc_1 = (acc_1 + float(2))',
        'acc_1 = (acc_1 + float(3))',
      ],
    );
  });

  test('resolves a loop bound held in a local assigned a literal', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        float acc_1;
        float depth_1;
        acc_1 = 0.0;
        depth_1 = 3.0;
        for (float n_1 = 0.0; n_1 < depth_1; n_1 += 1.0) {
          acc_1 = (acc_1 + n_1);
        };
        ret = vec3(acc_1, 0.0, 0.0);
      `),
    );

    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    expect(
      analysis.directProgramLines.filter((line) =>
        line.startsWith('acc_1 = (acc_1 +'),
      ),
    ).toEqual([
      'acc_1 = (acc_1 + 0.0)',
      'acc_1 = (acc_1 + 1.0)',
      'acc_1 = (acc_1 + 2.0)',
    ]);
  });

  test('composes unrolling with branch flattening inside the body', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        float acc_1;
        acc_1 = 0.0;
        for (int i_1 = 0; i_1 <= 1; i_1++) {
          if ((uv.x < 0.5)) {
            acc_1 = (acc_1 + 1.0);
          };
        };
        ret = vec3(acc_1, 0.0, 0.0);
      `),
    );

    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    expect(
      analysis.directProgramLines.filter((line) => line.includes('if(')),
    ).toHaveLength(2);
  });

  test('leaves a data-dependent loop bound for the raw-GLSL fallback', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        float acc_1;
        int iter_1;
        acc_1 = 0.0;
        iter_1 = int((q1 * 8.0));
        for (int i_1 = 0; i_1 < iter_1; i_1++) {
          acc_1 = (acc_1 + 1.0);
        };
        ret = vec3(acc_1, 0.0, 0.0);
      `),
    );

    // Refusing has to leave today's behaviour untouched: the body stays
    // unparsed and WebGL runs the raw GLSL.
    expect(analysis.nativeBodyUnparsedLines.length).toBeGreaterThan(0);
  });

  test('leaves an unbounded loop for the raw-GLSL fallback', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        float acc_1;
        acc_1 = 0.0;
        while (true) {
          acc_1 = (acc_1 + 1.0);
          break;
        };
        ret = vec3(acc_1, 0.0, 0.0);
      `),
    );

    expect(analysis.nativeBodyUnparsedLines.length).toBeGreaterThan(0);
  });

  test('keeps a mat2 element write on the WebGPU direct path', () => {
    // The desugar's assignment pattern is narrower than the statement parser's
    // — it does not match an indexed target — and dropping what it cannot
    // match corrupted the preset silently: the body still looked fully parsed,
    // so it was classified as directly executable while a matrix was declared
    // and never assigned. A corpus sweep found 49 presets losing 469 such
    // statements, several rendering black. So the write is passed through.
    //
    // For a mat2 that is also enough to run it: the WebGPU node executor packs
    // a mat2 as a vec4 of its columns and handles column and component writes
    // on it, so the statement stays on the direct program.
    const analysis = extractShaderControls(
      nativeBody(`
          mat2 basis_1;
          vec3 ret_2;
          ret_2 = texture(sampler_pw_main, uv).xyz;
          basis_1[uint(0)] = vec2(1.0, 0.0);
          if ((uv.x < 0.5)) {
            ret_2 = vec3(1.0, 0.0, 0.0);
          };
          ret = ret_2;
        `),
    );

    // The HLSL-to-GLSL normalizer rewrites `uint(0)` to `int(0)` on the way
    // through; what matters is that the matrix write survives at all.
    const matrixWrite = /^basis_1\[[^\]]+\] = vec2\(1\.0, 0\.0\)$/u;
    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    expect(
      analysis.directProgramLines.some((line) => matrixWrite.test(line)),
    ).toBe(true);
  });

  test('keeps a mat3 element write on the WebGPU direct path, seeded from its declaration', () => {
    // The node executor carries a mat3/mat4 as explicit column vectors, so a
    // component write is a swizzle on one column. What it cannot infer is the
    // matrix's size: `basis_1[int(0)].x = q20` looks the same on a mat2, a
    // mat3 and a mat4. The bare declaration is the only place the size is
    // stated, so analysis turns it into `basis_1 = mat3(0.0)` ahead of the
    // first element write. (Before matrices had a representation at all, a
    // body of nine mat3 writes compiled to a 44641-member WGSL uniform struct
    // and took the GPU process down — that is what the gate used to guard.)
    const analysis = extractShaderControls(
      nativeBody(`
          mat3 basis_1;
          vec3 ret_2;
          ret_2 = texture(sampler_pw_main, uv).xyz;
          basis_1[uint(0)].x = q20;
          ret = ret_2;
        `),
    );

    const matrixWrite = /^basis_1\[[^\]]+\]\.x = q20$/u;
    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    const seedIndex = analysis.directProgramLines.indexOf(
      'basis_1 = mat3(0.0)',
    );
    const writeIndex = analysis.directProgramLines.findIndex((line) =>
      matrixWrite.test(line),
    );
    expect(seedIndex).toBeGreaterThanOrEqual(0);
    expect(writeIndex).toBeGreaterThan(seedIndex);
  });

  test('keeps an initialized matrix declaration on the WebGPU direct path', () => {
    // `mat3 m = mat3(1.0);` is the standard GLSL form; the statement grammar
    // only knew the vec2/vec3 declarations, so the line was recorded as
    // unparsed and the whole body fell back to controls over it. The
    // four-scalar mat2 form was worse: parsed, then swallowed as if it were
    // a control, so the direct program read an `r` nothing had assigned.
    const analysis = extractShaderControls(
      nativeBody(`
          mat3 m = mat3(1.0);
          mat2 rot_1 = mat2(0.7, -0.7, 0.7, 0.7);
          vec3 ret_2;
          ret_2 = texture(sampler_pw_main, uv).xyz;
          m[uint(0)].x = q20;
          ret = vec3(uv * rot_1, 0.0) + (ret_2 * m);
        `),
    );

    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    expect(analysis.directProgramLines).toContain('mat3 m = mat3(1.0)');
    expect(analysis.directProgramLines).toContain(
      'mat2 rot_1 = mat2(0.7, -0.7, 0.7, 0.7)',
    );
    expect(
      analysis.directProgramLines.indexOf('mat3 m = mat3(1.0)'),
    ).toBeLessThan(
      analysis.directProgramLines.findIndex((line) => /^m\[/u.test(line)),
    );
  });

  test('keeps a matrix write at a runtime index off the WebGPU direct path', () => {
    // A column the executor cannot name when it builds the node graph has no
    // swizzle to write through. The line is recorded as unparsed: WebGL keeps
    // running the raw GLSL and WebGPU falls back to scalar controls, instead
    // of silently dropping the statement. Every matrix element write in the
    // bundled corpus uses a literal index; this is the shape none of them
    // has.
    const analysis = extractShaderControls(
      nativeBody(`
          mat2 basis_1;
          vec3 ret_2;
          int column_3;
          column_3 = int(uv.x * 2.0);
          ret_2 = texture(sampler_pw_main, uv).xyz;
          basis_1[column_3] = vec2(1.0, 0.0);
          ret = ret_2;
        `),
    );

    const matrixWrite = /^basis_1\[column_3\] = vec2\(1\.0, 0\.0\)$/u;
    expect(
      analysis.nativeBodyUnparsedLines.some((line) => matrixWrite.test(line)),
    ).toBe(true);
    expect(
      analysis.directProgramLines.some((line) => matrixWrite.test(line)),
    ).toBe(false);
  });

  test('masks a matrix element write inside a branch', () => {
    // `M[int(0)].x = s` is an assignment like any other to the desugar: the
    // target admits one index, and the executor reads `M[int(0)].x` back as a
    // column swizzle, so the branch flattens to a masked write. 14 bundled
    // presets put a mat2 column write under an `if`; refusing the whole body
    // for it sent them to the scalar-controls approximation.
    const analysis = extractShaderControls(
      nativeBody(`
          mat2 basis_1;
          vec3 ret_2;
          ret_2 = texture(sampler_pw_main, uv).xyz;
          if ((uv.x < 0.5)) {
            basis_1[uint(0)] = vec2(1.0, 0.0);
          };
          ret = ret_2;
        `),
    );

    expect(analysis.nativeBodyUnparsedLines).toEqual([]);
    expect(analysis.directProgramLines).toContain('basis_1 = mat2(0.0)');
    expect(
      analysis.directProgramLines.some((line) =>
        /^basis_1\[[^\]]+\] = if\(.*, \(vec2\(1\.0, 0\.0\)\), basis_1\[[^\]]+\]\)$/u.test(
          line,
        ),
      ),
    ).toBe(true);
  });

  test('refuses a body whose branch holds a statement it cannot rewrite', () => {
    // Under a mask there is no honest pass-through: emitted unchanged, the
    // statement would run unconditionally. A double-indexed target is outside
    // both the desugar's grammar and the executor's, so the whole body falls
    // back instead.
    const analysis = extractShaderControls(
      nativeBody(`
          mat2 basis_1;
          vec3 ret_2;
          ret_2 = texture(sampler_pw_main, uv).xyz;
          if ((uv.x < 0.5)) {
            basis_1[uint(0)][1] = 1.0;
          };
          ret = ret_2;
        `),
    );

    expect(analysis.nativeBodyUnparsedLines.length).toBeGreaterThan(0);
  });

  test('refuses a loop whose trip count exceeds the unroll budget', () => {
    const analysis = extractShaderControls(
      nativeBody(`
        float acc_1;
        acc_1 = 0.0;
        for (int i_1 = 0; i_1 < 4096; i_1++) {
          acc_1 = (acc_1 + 1.0);
        };
        ret = vec3(acc_1, 0.0, 0.0);
      `),
    );

    expect(analysis.nativeBodyUnparsedLines.length).toBeGreaterThan(0);
  });
});

describe('shader expression numbers', () => {
  test('parses scientific notation', () => {
    // Compiler-emitted GLSL is full of `1e-08`; stopping the scan at the `e`
    // left a bare identifier behind and failed the whole line.
    expect(parseMilkdropShaderStatement('x = (1e-08 * abs(y))')).not.toBeNull();
    expect(parseMilkdropShaderStatement('x = 2.5E+3')).not.toBeNull();
    expect(parseMilkdropShaderStatement('x = 5e')).toBeNull();
    expect(parseMilkdropShaderStatement('x = 1.2.3')).toBeNull();
  });

  test('extracts scalar components from swizzled vector constructors', () => {
    const analysis = extractShaderControls(
      'x = vec2(0.75, 1.25).x; y = vec3(0.1, 0.2, 0.3).z;',
    );
    expect(analysis).not.toBeNull();
  });
});

describe('HLSL-to-GLSL raw shader coercions and prefix helpers', () => {
  test('rewrites numeric logical-not, relational comparisons, modulo, rsqrt, and mixed-width vector ops', () => {
    const body = extractNativeShaderBody(`
      shader_body {
        float sw1 = 0.5;
        float pads = 0.2;
        float mask = 1.0;
        float3 back = float3(1.0, 0.5, 0.2);
        float noise = (tex2D(sampler_noise_lq, uv) - 0.8 >= 0);
        pads *= (pads <= -0.1) * mask;
        float k2 = (20 * uv) % 2;
        float inv = rsqrt(2.0);
        ret += !sw1 * back;
        ret = tex2D(sampler_main, uv + back * 0.01) + back * 0.1;
      }
    `);
    expect(body).not.toBeNull();
    const glsl = finishRawGlslForWebGl(body as string);
    expect(glsl).toContain('milkdropGe(');
    expect(glsl).toContain('milkdropLe(');
    expect(glsl).toContain('milkdropNot(sw1)');
    expect(glsl).toContain('mod(');
    expect(glsl).toContain('inversesqrt(');
    expect(glsl).toContain('milkdropAdd(');
    expect(glsl).toContain('milkdropMul(');
  });

  test('hoists prefix helper functions and shared static globals from above shader_body', () => {
    const body = extractNativeShaderBody(`
      #define sat saturate
      static float2 sunpos = float2(0 * sin(time / 3), 0.0);
      float3 cloud (float2 uv_in) {
        return sat(length(uv_in - sunpos));
      }
      shader_body {
        ret = cloud(uv);
      }
    `);
    expect(body).not.toBeNull();
    const { globals, body: mainBody } = splitShaderGlobalsAndBody(
      finishRawGlslForWebGl(body as string),
    );
    expect(globals).toContain('vec2 sunpos;');
    expect(globals).toContain('vec3 cloud (vec2 uv_in)');
    expect(globals).toContain('clamp(');
    expect(mainBody).toContain('sunpos =');
    expect(mainBody).not.toContain('vec2 sunpos =');
  });

  test('shadows mutated q-register uniforms, expands inline #define, and wraps single-float helper calls', () => {
    const body = extractNativeShaderBody(
      '#define sat saturate float3 lavcol (float t) { return smoothstep(0, 1, float3(t, t, t)); shader_body { q25 = (q22 >= 1) * q15; ret = lavcol(sat(ret * 2)); }',
    );
    expect(body).not.toBeNull();
    const glsl = finishRawGlslForWebGl(body as string);
    const { globals, body: mainBody } = splitShaderGlobalsAndBody(glsl);
    expect(globals).toContain('vec3 lavcol (float t)');
    expect(globals.trim().endsWith('}')).toBe(true);
    expect(mainBody).toContain('float milkdropLocal_q25 = q25;');
    expect(mainBody).toContain('lavcol(milkdropScalar(');
    expect(mainBody).toContain('clamp(');
  });
});
