import { describe, expect, test } from 'bun:test';
import { decideEngineBootstrap } from '../../src/js/frontend/workspace-helpers.ts';

const route = (
  overrides: Partial<Parameters<typeof decideEngineBootstrap>[0]> = {},
): Parameters<typeof decideEngineBootstrap>[0] => ({
  presetId: null,
  audioSource: null,
  previewMode: false,
  visualDriver: null,
  sceneConfig: null,
  ...overrides,
});

describe('engine bootstrap decision', () => {
  test('a visual-session link boots even with attract mode off', () => {
    // Low-power devices and reduced motion turn attract mode off; the
    // stationary preview the link asked for must still appear.
    expect(decideEngineBootstrap(route({ visualDriver: 'still' }), false)).toBe(
      'immediate',
    );
    expect(
      decideEngineBootstrap(route({ visualDriver: 'autonomous' }), false),
    ).toBe('immediate');
  });

  test('a configuration link boots like a session link', () => {
    expect(decideEngineBootstrap(route({ sceneConfig: 'x1~abc' }), false)).toBe(
      'immediate',
    );
  });

  test('a visual-session link does not wait for idle like attract mode', () => {
    expect(decideEngineBootstrap(route({ visualDriver: 'touch' }), true)).toBe(
      'immediate',
    );
  });

  test('a link with a preset still waits for its launch page to paint', () => {
    expect(
      decideEngineBootstrap(
        route({ presetId: 'stims-liquid-light', visualDriver: 'autonomous' }),
        false,
      ),
    ).toBe('after-launch-paint');
  });

  test('existing routes keep their timing', () => {
    expect(decideEngineBootstrap(route(), false)).toBe('none');
    expect(decideEngineBootstrap(route(), true)).toBe('on-intent');
    expect(decideEngineBootstrap(route({ presetId: 'a' }), false)).toBe(
      'after-launch-paint',
    );
    expect(
      decideEngineBootstrap(route({ presetId: 'a', previewMode: true }), false),
    ).toBe('immediate');
    expect(
      decideEngineBootstrap(route({ audioSource: 'microphone' }), false),
    ).toBe('after-launch-paint');
  });
});
