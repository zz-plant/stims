import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getActiveAccessibilityPreference,
  resetAccessibilityPreferenceState,
} from '../../src/js/core/accessibility-preferences.ts';
import {
  isRoomModeRequested,
  resetRoomModeForTests,
} from '../../src/js/core/room-mode.ts';
import {
  isSafeForStream,
  type PresetSensoryProfile,
} from '../../src/js/core/sensory-profile.ts';
import {
  isStreamModeRequested,
  resetStreamModeForTests,
} from '../../src/js/core/stream-mode.ts';
import { readSessionRouteState } from '../../src/js/frontend/url-state.ts';
import { FIRST_RUN_PRESET_ID } from '../../src/js/milkdrop/runtime/first-run-preset.ts';

const A11Y_KEY = 'stims:accessibility';
const originalMatchMedia = globalThis.window?.matchMedia;

function visit(search: string) {
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(`https://toil.fyi/${search}`);
  resetRoomModeForTests();
  resetStreamModeForTests();
  resetAccessibilityPreferenceState();
}

function profile(
  flashRiskLevel: PresetSensoryProfile['flashRiskLevel'],
): PresetSensoryProfile {
  return {
    flashRiskLevel,
    maxTransitionsPerSecondEstimate: 0,
    meanLuminance: 0.3,
    measuredAt: '2026-12-01T00:00:00.000Z',
  };
}

beforeEach(() => {
  localStorage.clear();
  globalThis.window.matchMedia = ((query: string) =>
    ({
      media: query,
      matches: false,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList) as typeof window.matchMedia;
  visit('');
});

afterAll(() => {
  visit('');
  localStorage.clear();
  globalThis.window.matchMedia = originalMatchMedia;
});

describe('stream link', () => {
  test('is a room display: no chrome, autoplay, reduce flashing on', () => {
    localStorage.setItem(A11Y_KEY, JSON.stringify({ reduceFlashing: false }));
    visit('?stream=1');
    expect(isStreamModeRequested()).toBe(true);
    expect(isRoomModeRequested()).toBe(true);
    expect(getActiveAccessibilityPreference().reduceFlashing).toBe(true);
    // For the visit only, as a room link.
    expect(JSON.parse(localStorage.getItem(A11Y_KEY) ?? '{}')).toEqual({
      reduceFlashing: false,
    });
  });

  test('a room link alone does not narrow the presets', () => {
    visit('?room=1');
    expect(isRoomModeRequested()).toBe(true);
    expect(isStreamModeRequested()).toBe(false);
    visit('?stream=0');
    expect(isStreamModeRequested()).toBe(false);
    expect(isRoomModeRequested()).toBe(false);
  });

  test('opens onto the demo track unless it names a source', () => {
    expect(
      readSessionRouteState('https://toil.fyi/?stream=1').audioSource,
    ).toBe('demo');
    expect(
      readSessionRouteState('https://toil.fyi/?stream=1&audio=microphone')
        .audioSource,
    ).toBe('microphone');
  });
});

describe('safe for stream', () => {
  test('passes only presets measured with no or occasional flashing', () => {
    expect(isSafeForStream(profile('none'))).toBe(true);
    expect(isSafeForStream(profile('low'))).toBe(true);
    expect(isSafeForStream(profile('medium'))).toBe(false);
    expect(isSafeForStream(profile('high'))).toBe(false);
  });

  test('an unmeasured preset counts as unsafe', () => {
    expect(isSafeForStream(undefined)).toBe(false);
    expect(isSafeForStream(profile('unknown'))).toBe(false);
  });

  test('the shipped catalog gives a stream something to show', () => {
    const { presets } = JSON.parse(
      readFileSync(
        join(import.meta.dir, '../../public/milkdrop-presets/catalog.json'),
        'utf8',
      ),
    ) as {
      presets: Array<{ id: string; sensoryProfile?: PresetSensoryProfile }>;
    };
    const safe = presets.filter((preset) =>
      isSafeForStream(preset.sensoryProfile),
    );
    // Autoplay over a handful of presets would repeat within minutes.
    expect(safe.length).toBeGreaterThanOrEqual(30);
    // The bundled preset is on stage before the catalog loads and the
    // filter can act, so it has to pass too.
    expect(safe.map((preset) => preset.id)).toContain(FIRST_RUN_PRESET_ID);
  });
});
