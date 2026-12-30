import { generateGlslFromShaderStatements } from 'milkdrop-toolchain/src/compiler/shader-analysis-glsl.ts';

// Generated GLSL per shader-program payload. Payload objects are stable for
// the lifetime of a compiled preset, so caching on identity turns the
// per-frame "did the program change?" comparison into pure string identity.
const generatedGlslCache = new WeakMap<object, string | null>();

export function getCachedGlslForShaderProgram(
  program: {
    statements: Parameters<typeof generateGlslFromShaderStatements>[0];
  },
  stage: 'warp' | 'comp',
): string | null {
  if (!generatedGlslCache.has(program)) {
    generatedGlslCache.set(
      program,
      generateGlslFromShaderStatements(program.statements, stage) ?? null,
    );
  }
  return generatedGlslCache.get(program) ?? null;
}
