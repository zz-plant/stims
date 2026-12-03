import { describe, expect, test } from 'bun:test';
import {
  ABSENT_AUDIO_SIGNAL,
  createVisualSession,
  isClockRunning,
  needsAudioContext,
  resolveInitialDriver,
  resolveSceneSignal,
} from '../../src/js/core/visual-session.ts';

/**
 * Sessions without sound (issue #1788): consent before motion, reduced
 * motion starts still, and sound and modulation are separate switches.
 */
describe('visual session', () => {
  test('opens on a stationary preview with no audio at all', () => {
    const session = createVisualSession({ driver: 'autonomous', seed: 5 });
    const state = session.getState();
    expect(state).toMatchObject({
      driver: 'autonomous',
      phase: 'preview',
      seed: 5,
      audioOutput: 'none',
      audioModulation: false,
    });
    expect(isClockRunning(state)).toBe(false);
    expect(needsAudioContext(state)).toBe(false);
    expect(resolveSceneSignal(state)).toBe('absent');
  });

  test('motion starts only on an explicit start, and pause/resume hold it', () => {
    const session = createVisualSession();
    expect(isClockRunning(session.start())).toBe(true);
    expect(session.pause().phase).toBe('paused');
    expect(isClockRunning(session.getState())).toBe(false);
    expect(session.resume().phase).toBe('running');
  });

  test('reduced motion starts still, even when a link asks for motion', () => {
    expect(resolveInitialDriver('autonomous', true)).toEqual({
      driver: 'still',
      reducedMotionDefault: true,
    });
    expect(resolveInitialDriver(null, false).driver).toBe('autonomous');
    const session = createVisualSession({
      driver: 'autonomous',
      reducedMotion: true,
    });
    expect(session.getState().driver).toBe('still');
    // Start cannot move a still session; the viewer changes the driver.
    expect(session.start().phase).toBe('preview');
    expect(session.setDriver('autonomous').reducedMotionDefault).toBe(false);
    expect(session.start().phase).toBe('running');
  });

  test('switching to still while running pauses without resetting anything', () => {
    const session = createVisualSession({ seed: 11 });
    session.start();
    const state = session.setDriver('still');
    expect(state).toMatchObject({ driver: 'still', phase: 'paused', seed: 11 });
  });

  test('only the touch driver lets pointer input reach the scene', () => {
    const session = createVisualSession({ driver: 'touch' });
    expect(session.getState().touchInput).toBe(true);
    expect(session.setDriver('autonomous').touchInput).toBe(false);
  });

  test('sound heard and sound modulating are independent switches', () => {
    const session = createVisualSession();
    session.start();
    const muted = session.setAudioModulation(true);
    expect(muted).toMatchObject({ audioOutput: 'none', audioModulation: true });
    expect(resolveSceneSignal(muted)).toBe('live-audio');
    const audible = session.setAudioOutput('audible');
    session.setAudioModulation(false);
    expect(session.getState()).toMatchObject({
      audioOutput: 'audible',
      audioModulation: false,
      phase: 'running',
    });
    expect(audible.phase).toBe('running');
    expect(resolveSceneSignal(session.getState())).toBe('absent');
  });

  test('stop releases sound and nothing restarts it', () => {
    const session = createVisualSession();
    session.start();
    session.setAudioOutput('audible');
    const stopped = session.stop();
    expect(stopped).toMatchObject({
      phase: 'stopped',
      audioOutput: 'none',
      audioModulation: false,
    });
    expect(session.start().phase).toBe('stopped');
    expect(session.setAudioOutput('audible').audioOutput).toBe('none');
  });

  test('listeners hear changes only', () => {
    const session = createVisualSession();
    const seen: string[] = [];
    const unsubscribe = session.subscribe((state) => seen.push(state.phase));
    session.pause(); // not running: no change
    session.start();
    session.start(); // already running: no change
    session.pause();
    unsubscribe();
    session.resume();
    expect(seen).toEqual(['running', 'paused']);
  });

  test('the absent signal is silence, not a fake soundtrack', () => {
    expect(ABSENT_AUDIO_SIGNAL).toEqual({
      frequencyBin: 0,
      waveformCenter: 128,
    });
  });
});
