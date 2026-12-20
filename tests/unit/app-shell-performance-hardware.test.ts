import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { SettingsSheetPanel } from '../../src/js/frontend/SettingsSheetPanel.tsx';
import { getDomWindow } from '../environment/dom.ts';
import { renderWorkspace } from '../frontend-harness.tsx';

describe('settings performance hardware surface', () => {
  test('exposes the live MIDI controller connect action under Hardware and MIDI without legacy XR controls', () => {
    const domWindow = getDomWindow();
    const previousUrl = domWindow?.location.href ?? 'about:blank';
    domWindow?.happyDOM.setURL('https://toil.fyi/');
    const rendered = renderWorkspace(
      createElement(SettingsSheetPanel, {
        onCompatibilityModeChange: () => {},
        onMotionPreferenceChange: () => {},
        onOpenShortcuts: () => {},
        onOpenCredits: () => {},
      }),
    );

    try {
      const hardwareTab =
        rendered.container.querySelector<HTMLButtonElement>('#tab-hardware');
      expect(hardwareTab).not.toBeNull();
      rendered.click(hardwareTab);

      const connectButton = rendered.container.querySelector<HTMLButtonElement>(
        '[data-action="midi-connect"]',
      );
      expect(connectButton).not.toBeNull();
      expect(connectButton?.textContent).toBe('Connect MIDI controller');

      const text = rendered.text();
      expect(text).toContain('Controllers');
      expect(text).not.toContain('XrStage');
      expect(text).not.toContain('WebXR');
    } finally {
      rendered.dispose();
      domWindow?.happyDOM.setURL(previousUrl);
    }
  });
});
