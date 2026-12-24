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

test('a shape with a negative size draws turned half way round', () => {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(
      [
        'shapecode_0_enabled=1',
        'shapecode_0_rad=0.25',
        'shapecode_0_ang=0.5',
        'shape_0_per_frame1=rad = rad - 0.4 + 0.05*bass;',
      ].join('\n'),
      { id: 'negative-size-shape' },
    ),
  );
  const [quiet] = vm.step(makeSignals({ bass: 1 })).shapes;
  expect(quiet?.radius).toBeCloseTo(0.1);
  expect(quiet?.rotation).toBeCloseTo(0.5 + Math.PI);
  const [loud] = vm.step(makeSignals({ frame: 2, bass: 5 })).shapes;
  expect(loud?.radius).toBeCloseTo(0.1);
  expect(loud?.rotation).toBeCloseTo(0.5);
});
