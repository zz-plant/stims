import { describe, expect, test } from 'bun:test';
import {
  betweenFrames,
  drawFrame,
  notifyFrameDrawn,
  readAfterNextFrameDrawn,
  subscribeToFrameDrawn,
} from '../../src/js/core/frame-drawn.ts';

describe('frame-drawn notifications', () => {
  test('every subscriber hears each drawn frame until it unsubscribes', () => {
    const heard: number[] = [];
    const stop = subscribeToFrameDrawn((now) => heard.push(now));
    notifyFrameDrawn(16);
    notifyFrameDrawn(32);
    stop();
    notifyFrameDrawn(48);
    expect(heard).toEqual([16, 32]);
  });

  test('one failing observer does not stop the others', () => {
    const heard: string[] = [];
    const stopBad = subscribeToFrameDrawn(() => {
      throw new Error('boom');
    });
    const stopGood = subscribeToFrameDrawn(() => heard.push('good'));
    const warn = console.warn;
    console.warn = () => {};
    try {
      notifyFrameDrawn(0);
    } finally {
      console.warn = warn;
      stopBad();
      stopGood();
    }
    expect(heard).toEqual(['good']);
  });

  test('a read runs inside the next drawn frame, synchronously', async () => {
    let inside = false;
    const pending = readAfterNextFrameDrawn(() => inside, 1000);
    inside = true;
    notifyFrameDrawn(0);
    inside = false;
    expect(await pending).toBe(true);
  });

  test('with no frame drawn the read gives up and resolves null', async () => {
    expect(await readAfterNextFrameDrawn(() => 'read', 0)).toBeNull();
  });

  test('a change asked for while drawing waits for the next frame', () => {
    const order: string[] = [];
    const stop = subscribeToFrameDrawn(() => order.push('seen'));
    drawFrame(0, () => {
      order.push('draw 1');
      // What adaptive quality does at the end of a frame. Applied at once it
      // clears the canvas that is about to be shown.
      betweenFrames(() => order.push('resize'));
    });
    expect(order).toEqual(['draw 1', 'seen']);
    drawFrame(16, () => order.push('draw 2'));
    stop();
    expect(order).toEqual(['draw 1', 'seen', 'resize', 'draw 2', 'seen']);
  });

  test('a change asked for between frames, or after one failed, runs now', () => {
    const order: string[] = [];
    expect(() =>
      drawFrame(0, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    betweenFrames(() => order.push('resize'));
    expect(order).toEqual(['resize']);
  });
});
