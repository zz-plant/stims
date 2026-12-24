/**
 * A test that stops the shared animation clock must not leave it stopped: the
 * next file in the same process would wait for a paint that never comes.
 */
import { expect, test } from 'bun:test';
import { installAnimationFrameController } from '../environment/animation-frame.ts';

test('a test can stop the clock', () => {
  installAnimationFrameController({ autoAdvance: false });
});

test('the next test gets a clock that runs by itself', async () => {
  const frame = await new Promise<number>((resolve) =>
    requestAnimationFrame(resolve),
  );
  expect(frame).toBeGreaterThan(0);
});
