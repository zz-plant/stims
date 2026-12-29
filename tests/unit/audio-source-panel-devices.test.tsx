import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { AudioSourcePanel } from '../../src/js/frontend/AudioSourcePanel.tsx';
import { resetDeviceDetectCache } from '../../src/js/utils/browser/device-detect.ts';
import { renderWorkspace } from '../frontend-harness.tsx';
import { flushTasks, replaceProperty } from '../test-helpers.ts';

/**
 * Before the microphone is allowed, Chrome lists a single input with no name
 * or id. The panel kept that first list for the life of the page, so the
 * microphone picker never appeared, and neither did a microphone plugged in
 * later, until a reload (#2001).
 */

const CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const restorers: Array<() => void> = [];

afterEach(() => {
  while (restorers.length > 0) restorers.pop()?.();
  resetDeviceDetectCache();
});

const input = (deviceId: string, label: string) =>
  ({ deviceId, label, kind: 'audioinput', groupId: '' }) as MediaDeviceInfo;

const UNNAMED = [input('', '')];
const NAMED = [input('default', 'Default'), input('usb-1', 'USB microphone')];

function installDevices() {
  const devices = { list: UNNAMED };
  // The DOM's own EventTarget, so it takes the DOM's Event.
  const DomEventTarget = (
    window as unknown as { EventTarget: typeof EventTarget }
  ).EventTarget;
  const mediaDevices = Object.assign(new DomEventTarget(), {
    enumerateDevices: async () => devices.list,
    getDisplayMedia: async () => {
      throw new Error('not in tests');
    },
  });
  restorers.push(
    replaceProperty(navigator, 'userAgent', CHROME),
    replaceProperty(navigator, 'mediaDevices', mediaDevices),
  );
  resetDeviceDetectCache();
  return { devices, mediaDevices };
}

const settle = () => act(() => flushTasks(3));

const pickerOptions = (container: HTMLElement) =>
  Array.from(
    container.querySelectorAll('.stims-shell__device-select option'),
  ).map((option) => option.textContent);

test('a microphone plugged in after load shows up in the picker', async () => {
  const { devices, mediaDevices } = installDevices();
  const rendered = renderWorkspace(<AudioSourcePanel showHelp={false} />);
  try {
    // A list cached by an earlier mount is fine here: the change below is
    // what has to reach the picker.
    await settle();
    devices.list = NAMED;
    mediaDevices.dispatchEvent(new Event('devicechange'));
    await settle();

    expect(pickerOptions(rendered.container)).toEqual([
      'Default',
      'USB microphone',
    ]);
  } finally {
    rendered.dispose();
  }
});

test('allowing the microphone fills in the picker without a reload', async () => {
  const { devices, mediaDevices } = installDevices();
  const rendered = renderWorkspace(<AudioSourcePanel showHelp={false} />, {
    engine: {
      handleAudioStart: async (source) => {
        // The browser names its inputs once the visitor allows one.
        devices.list = NAMED;
        return { ok: true, source };
      },
    },
  });
  try {
    // Start from the pre-permission list, whatever an earlier mount cached.
    mediaDevices.dispatchEvent(new Event('devicechange'));
    await settle();
    expect(pickerOptions(rendered.container)).toEqual([]);

    const mic = rendered.container.querySelector<HTMLButtonElement>(
      '[data-mic-audio-btn="true"]',
    );
    if (!mic) throw new Error('no microphone button');
    act(() => mic.click());
    await settle();

    expect(pickerOptions(rendered.container)).toEqual([
      'Default',
      'USB microphone',
    ]);
  } finally {
    rendered.dispose();
  }
});
