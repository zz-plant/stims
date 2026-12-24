import { describe, expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from '../src/compiler.ts';

function shapeFields(lines: string[]) {
  const preset = compileMilkdropPresetSource(
    ['shapecode_0_enabled=1', ...lines].join('\n'),
    { id: 'tex-capture', title: 'Tex capture', origin: 'user' },
  );
  return {
    preset,
    shape: preset.ir.customShapes.find((shape) => shape.index === 1),
  };
}

describe('tex_capture', () => {
  test('does not make a plain shape textured', () => {
    const { preset, shape } = shapeFields(['shapecode_0_tex_capture=1']);
    expect(shape?.fields.textured ?? 0).toBe(0);
    expect(preset.diagnostics).toEqual([]);
  });

  test('does not make a textured shape plain, set or assigned', () => {
    const { shape } = shapeFields([
      'shapecode_0_textured=1',
      'shapecode_0_tex_capture=0',
      'shape_0_per_frame1=tex_capture = above(bass, 1);',
    ]);
    expect(shape?.fields.textured).toBe(1);
    expect(
      shape?.programs.perFrame.statements.map(({ target }) => target),
    ).not.toContain('textured');
  });
});
