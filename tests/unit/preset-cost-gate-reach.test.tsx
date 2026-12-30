import { afterEach, describe, expect, jest, test } from 'bun:test';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { resetAccessibilityPreferenceState } from '../../src/js/core/accessibility-preferences.ts';
import {
  installWeakDeviceSkipsForTests,
  resetWeakDeviceSkips,
} from '../../src/js/core/preset-cost-signal.ts';
import type {
  PresetCatalogEntry,
  SessionRouteState,
} from '../../src/js/frontend/contracts.ts';
import { useWorkspaceShellOrchestration } from '../../src/js/frontend/workspace-shell-hooks.ts';
import { makePresetEntry } from '../frontend-harness.tsx';

/**
 * The skip list only counts if shuffle can't reach a listed preset on a
 * low-tier device, and every other device keeps the whole pool. Mirrors
 * reduce-flashing-reach.test.tsx.
 */

const route: SessionRouteState = {
  presetId: 'active',
  collectionTag: null,
  panel: null,
  audioSource: 'demo',
  agentMode: false,
};

/** Hardware facts that resolve to the `low` device tier (see device-profile.ts). */
const LOW_TIER_NAVIGATOR = {
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  hardwareConcurrency: 2,
  deviceMemory: 2,
};

/** Hardware facts that resolve to the `high` device tier. */
const HIGH_TIER_NAVIGATOR = {
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
  hardwareConcurrency: 8,
  deviceMemory: 8,
};

const originalNavigator = globalThis.navigator;

let host: HTMLElement | null = null;
let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  host?.remove();
  host = null;
  root = null;
  resetWeakDeviceSkips();
  resetAccessibilityPreferenceState();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  });
});

function shuffleTargets(times: number) {
  const commit = jest.fn();
  const catalog: PresetCatalogEntry[] = [
    makePresetEntry({ id: 'active', title: 'Active' }),
    makePresetEntry({ id: 'heavy', title: 'Heavy' }),
    makePresetEntry({ id: 'light', title: 'Light' }),
  ];
  let api: ReturnType<typeof useWorkspaceShellOrchestration> | null = null;
  function Host() {
    api = useWorkspaceShellOrchestration({
      commitRoute: commit as never,
      deferredSearch: '',
      engineSnapshot: null,
      fallbackCatalog: catalog,
      fallbackCatalogError: null,
      fallbackCatalogReady: true,
      activityCatalog: [],
      goBackPreset: async () => {},
      importPresetFiles: async () => {},
      routeState: route,
      setStatusMessage: () => {},
      setPlaybackPaused: () => false,
      startAudioSource: async () => {},
      updateEditorSource: () => {},
      stageRef: { current: null },
      youtubePreviewRef: { current: null },
    });
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  flushSync(() => root?.render(createElement(Host)));
  for (let i = 0; i < times; i += 1) {
    (
      api as ReturnType<typeof useWorkspaceShellOrchestration> | null
    )?.handleShufflePreset();
  }
  return commit.mock.calls.map((call) => {
    const next = call[0];
    return (typeof next === 'function' ? next(route) : next).presetId;
  });
}

describe('the weak-device skip list reaches shuffle', () => {
  test('shuffle skips a listed preset on a low-tier device', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: LOW_TIER_NAVIGATOR,
    });
    installWeakDeviceSkipsForTests(['heavy']);

    const picks = shuffleTargets(40);
    expect(picks.length).toBe(40);
    expect(picks).not.toContain('heavy');
  });

  test('a preset that is not listed stays in the pool', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: LOW_TIER_NAVIGATOR,
    });
    installWeakDeviceSkipsForTests(['some-other-preset']);

    expect(shuffleTargets(40)).toContain('heavy');
  });

  test('a strong device plays a listed preset', () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: HIGH_TIER_NAVIGATOR,
    });
    installWeakDeviceSkipsForTests(['heavy']);

    expect(shuffleTargets(40)).toContain('heavy');
  });
});
