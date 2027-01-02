import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { useKeyboardShortcuts } from '../../src/js/frontend/hooks/useKeyboardShortcuts.ts';
import { resetDeviceDetectCache } from '../../src/js/utils/browser/device-detect.ts';
import { installLegacyBrowserPolyfills } from '../../src/js/utils/browser/tv-polyfills.ts';
import {
  type RenderedWorkspace,
  renderWorkspace,
} from '../frontend-harness.tsx';
import { importFresh, replaceProperty } from '../test-helpers.ts';

const SAMSUNG_TIZEN_UA =
  'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';

const counts = { previous: 0, shuffle: 0, togglePlayback: 0 };

function LiveShellShortcuts() {
  useKeyboardShortcuts({
    liveMode: true,
    engineReady: true,
    panel: null,
    updatePanel: () => {},
    handlePresetSelection: () => {},
    handleShufflePreset: () => {
      counts.shuffle += 1;
    },
    handlePreviousPreset: () => {
      counts.previous += 1;
    },
    handleTogglePlayback: () => {
      counts.togglePlayback += 1;
    },
    handleVisualSearch: async () => {},
    handleToggleFullscreen: () => {},
    setShowShortcuts: () => {},
  });
  return null;
}

function dispatchKey(key: string, keyCode = 0) {
  const event = new window.KeyboardEvent('keydown', {
    key,
    keyCode,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
}

let rendered: RenderedWorkspace | null = null;
const restorers: Array<() => void> = [];

beforeEach(() => {
  counts.previous = 0;
  counts.shuffle = 0;
  counts.togglePlayback = 0;
  restorers.push(replaceProperty(navigator, 'userAgent', SAMSUNG_TIZEN_UA));
  resetDeviceDetectCache();
  rendered = renderWorkspace(createElement(LiveShellShortcuts));
});

afterEach(() => {
  rendered?.dispose();
  rendered = null;
  while (restorers.length > 0) restorers.pop()?.();
  resetDeviceDetectCache();
});

describe('Samsung TV remote shortcuts', () => {
  test('lets D-pad arrows and Back pass through to focus navigation instead of switching presets', () => {
    expect(dispatchKey('ArrowRight').defaultPrevented).toBe(false);
    expect(dispatchKey('ArrowLeft').defaultPrevented).toBe(false);
    expect(dispatchKey('Backspace').defaultPrevented).toBe(false);
    expect(dispatchKey('Unidentified', 10009).defaultPrevented).toBe(false);

    expect(counts.shuffle).toBe(0);
    expect(counts.previous).toBe(0);
  });

  test('maps Samsung TV hardware media and channel keys in live mode', () => {
    dispatchKey('MediaPlayPause');
    dispatchKey('Unidentified', 10252);
    dispatchKey('MediaPlay');
    dispatchKey('Unidentified', 415);
    dispatchKey('MediaPause');
    dispatchKey('Unidentified', 19);
    expect(counts.togglePlayback).toBe(6);

    dispatchKey('MediaFastForward');
    dispatchKey('Unidentified', 417);
    dispatchKey('ChannelUp');
    dispatchKey('Unidentified', 427);
    expect(counts.shuffle).toBe(4);

    dispatchKey('MediaRewind');
    dispatchKey('Unidentified', 412);
    dispatchKey('ChannelDown');
    dispatchKey('Unidentified', 428);
    expect(counts.previous).toBe(4);
  });

  test('performance-revision initializes cleanly without crypto.randomUUID', async () => {
    const restoreRandomUUID = replaceProperty(
      globalThis.crypto,
      'randomUUID',
      undefined,
    );
    try {
      const mod = await importFresh<
        typeof import('../../src/js/core/performance-revision.ts')
      >('../../src/js/core/performance-revision.ts');
      const before = mod.getPerformanceRevision();
      mod.markPerformanceMutation();
      const after = mod.getPerformanceRevision();
      expect(before.length).toBeGreaterThan(2);
      expect(after).not.toBe(before);
    } finally {
      restoreRandomUUID();
    }
  });

  test('installLegacyBrowserPolyfills installs Object.hasOwn when missing and preserves existing implementations', () => {
    const fakeObject: { hasOwn?: (obj: object, prop: PropertyKey) => boolean } =
      {};
    installLegacyBrowserPolyfills(fakeObject);
    expect(typeof fakeObject.hasOwn).toBe('function');
    const sample = Object.assign(Object.create({ inherited: 1 }), { own: 2 });
    expect(fakeObject.hasOwn?.(sample, 'own')).toBe(true);
    expect(fakeObject.hasOwn?.(sample, 'inherited')).toBe(false);

    const existing = () => false;
    const withExisting = { hasOwn: existing };
    installLegacyBrowserPolyfills(withExisting);
    expect(withExisting.hasOwn).toBe(existing);
  });
});
