import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

test('every instance of a shape starts from the authored values', () => {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(
      [
        'shapecode_0_enabled=1',
        'shapecode_0_num_inst=4',
        'shapecode_0_rad=0.5',
        'shapecode_0_a=1',
        'shape_0_per_frame1=rad = 0.5*rad;',
        'shape_0_per_frame2=a = a - 0.25*instance;',
        'shape_0_per_frame3=count = count + 1;',
        'shape_0_per_frame4=ang = count;',
      ].join('\n'),
      { id: 'shape-instances' },
    ),
  );
  const { shapes } = vm.step(makeSignals());
  expect(shapes.map((shape) => shape.radius)).toEqual([0.25, 0.25, 0.25, 0.25]);
  expect(shapes.map((shape) => shape.color.a)).toEqual([1, 0.75, 0.5, 0.25]);
  // A variable of the shape's own still carries over from one to the next.
  expect(shapes.map((shape) => shape.rotation)).toEqual([1, 2, 3, 4]);
});
