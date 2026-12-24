import { expect, test } from 'bun:test';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { createMilkdropVM } from '../../src/js/milkdrop/vm.ts';
import { makeSignals } from '../fixtures/milkdrop-renderer-adapter-fixtures.ts';

// Martin's surface-turbulence presets do this: the init code clears reg00 and
// per-frame code then passes the bass through it.
test('a wave and a shape read the reg00 that per-frame code sets each frame', () => {
  const vm = createMilkdropVM(
    compileMilkdropPresetSource(
      [
        'per_frame_1=reg00 = bass;',
        'wavecode_0_enabled=1',
        'wavecode_0_samples=2',
        'wave_0_init1=reg00 = 0;',
        'wave_0_per_point1=x = 0.1*reg00;',
        'wave_0_per_point2=y = 0.5;',
        'shapecode_0_enabled=1',
        'shape_0_init1=reg00 = 0;',
        'shape_0_per_frame1=rad = 0.1*reg00;',
      ].join('\n'),
      { id: 'shared-registers' },
    ),
  );
  const at = (frame: number, bass: number) => {
    const state = vm.step(makeSignals({ frame, bass }));
    return {
      wave: state.customWaves[0]?.positions[0],
      shape: state.shapes[0]?.radius,
    };
  };
  const quiet = at(1, 1);
  const loud = at(2, 3);
  expect(quiet.shape).toBeCloseTo(0.1);
  expect(loud.shape).toBeCloseTo(0.3);
  expect((loud.wave ?? 0) - (quiet.wave ?? 0)).toBeGreaterThan(0.1);
});
