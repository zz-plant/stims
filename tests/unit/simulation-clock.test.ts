import { describe, expect, test } from 'bun:test';
import { createSimulationClock } from '../../src/js/core/simulation-clock.ts';

/**
 * The autonomous-session clock (issue #1788): pause freezes, resume never
 * jumps or catches up, and a fixed step makes replay exact whatever the
 * display's frame rate.
 */
describe('simulation clock', () => {
  test('the first tick anchors and advances by zero', () => {
    const clock = createSimulationClock();
    expect(clock.tick(1000)).toMatchObject({ time: 0, deltaMs: 0, frame: 0 });
    expect(clock.tick(1016)).toMatchObject({ deltaMs: 16, frame: 1 });
    expect(clock.snapshot().time).toBeCloseTo(0.016, 9);
  });

  test('pause freezes time and resume continues without the gap', () => {
    const clock = createSimulationClock();
    clock.tick(0);
    clock.tick(50);
    const before = clock.snapshot().time;

    clock.pause();
    expect(clock.isPaused()).toBe(true);
    for (const now of [100, 5_000, 60_000]) {
      expect(clock.tick(now).deltaMs).toBe(0);
    }
    expect(clock.snapshot().time).toBe(before);

    clock.resume();
    // Ten minutes later: the first tick re-anchors, nothing is replayed.
    expect(clock.tick(600_000).deltaMs).toBe(0);
    expect(clock.tick(600_020).deltaMs).toBe(20);
    expect(clock.snapshot().time).toBeCloseTo(before + 0.02, 9);
  });

  test('a discontinuity (a hidden tab returning) re-anchors instead of catching up', () => {
    const clock = createSimulationClock();
    clock.tick(0);
    clock.tick(16);
    clock.noteDiscontinuity();
    expect(clock.tick(90_000).deltaMs).toBe(0);
    expect(clock.snapshot().time).toBeCloseTo(0.016, 9);
  });

  test('a long stall moves the scene by at most the clamp', () => {
    const clock = createSimulationClock({ maxDeltaMs: 100 });
    clock.tick(0);
    expect(clock.tick(2_000).deltaMs).toBe(100);
  });

  test('30 fps and 60 fps displays reach exactly the same time with a fixed step', () => {
    const step = 1000 / 60;
    const at30 = createSimulationClock({ fixedStepMs: step });
    const at60 = createSimulationClock({ fixedStepMs: step });
    at30.tick(0);
    at60.tick(0);
    for (let frame = 1; frame <= 60; frame += 1) {
      at60.tick(frame * (1000 / 60));
      if (frame % 2 === 0) at30.tick(frame * (1000 / 60));
    }
    expect(at30.snapshot().time).toBe(at60.snapshot().time);
    expect(at60.snapshot().time).toBeCloseTo(1, 9);
  });

  test('the same seed replays the same random stream; another seed differs', () => {
    const draw = (seed: number) => {
      const clock = createSimulationClock({ seed });
      return Array.from({ length: 8 }, () => clock.random());
    };
    expect(draw(42)).toEqual(draw(42));
    expect(draw(42)).not.toEqual(draw(43));
    for (const value of draw(7)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  test('step advances by exactly one step even while paused', () => {
    const clock = createSimulationClock({ fixedStepMs: 20 });
    clock.pause();
    expect(clock.step()).toMatchObject({ deltaMs: 20, frame: 1 });
    expect(clock.snapshot().time).toBeCloseTo(0.02, 9);
  });

  test('reset returns to zero and can reseed', () => {
    const clock = createSimulationClock({ seed: 3 });
    clock.tick(0);
    clock.tick(40);
    const first = clock.random();
    clock.reset();
    expect(clock.snapshot()).toMatchObject({ time: 0, frame: 0, seed: 3 });
    expect(clock.random()).toBe(first);
    clock.reset(9);
    expect(clock.seed).toBe(9);
  });
});
