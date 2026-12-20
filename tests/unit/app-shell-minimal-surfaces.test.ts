import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { AudioSourcePanel } from '../../src/js/frontend/AudioSourcePanel.tsx';
import { BrowseSheetPanel } from '../../src/js/frontend/BrowseSheetPanel.tsx';
import { PresetArtwork } from '../../src/js/frontend/PresetArtwork.tsx';
import { SettingsSheetPanel } from '../../src/js/frontend/SettingsSheetPanel.tsx';
import { SidePanel } from '../../src/js/frontend/SidePanel.tsx';
import { StageControls } from '../../src/js/frontend/StageControls.tsx';
import { getSettingsPresetOptions } from '../../src/js/frontend/workspace-helpers.ts';
import { getDomWindow } from '../environment/dom.ts';
import { makePresetEntry, renderWorkspace } from '../frontend-harness.tsx';

describe('minimal workspace surfaces', () => {
  test('keeps browse copy and controls terse', () => {
    const rendered = renderWorkspace(
      createElement(BrowseSheetPanel, {
        onCollectionTagChange: () => {},
        onImport: () => {},
      }),
      {
        engine: {
          catalog: [makePresetEntry({ id: 'p1', title: 'Alpha' })],
        },
      },
    );

    try {
      expect(rendered.byLabel('Search presets')).not.toBeNull();
      const text = rendered.text();
      expect(text).not.toContain('Tap any card to load it on the stage.');
      expect(text).not.toContain('Find similar to current look');
      expect(text).not.toContain('Long-press cards to build');
      expect(
        rendered.container.querySelector('.stims-shell__preset-tech-badges'),
      ).toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('keeps audio source setup compact', () => {
    const rendered = renderWorkspace(createElement(AudioSourcePanel));
    try {
      const text = rendered.text();
      expect(text).toContain('Audio help');
      expect(text).toContain('Load');
      expect(text).not.toContain('Browser permission required');
      expect(text).not.toContain('Pick “This tab”');
      expect(text).not.toContain('Chrome-based browsers work best');
    } finally {
      rendered.dispose();
    }
  });

  test('keeps settings labels utilitarian across quality and device tabs', () => {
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
      const graphicsTab =
        rendered.container.querySelector<HTMLButtonElement>('#tab-graphics');
      rendered.click(graphicsTab);

      const qualityRadios = rendered.container.querySelectorAll(
        'input[type="radio"][name="quality-preset"]',
      );
      expect(qualityRadios.length).toBe(getSettingsPresetOptions().length);
      expect(rendered.container.querySelector('.ctl-readout')).not.toBeNull();

      const graphicsText = rendered.text();
      expect(graphicsText).not.toContain('Stability mode');
      expect(graphicsText).not.toContain('Choose a specific quality profile');
      expect(graphicsText).not.toContain('Force WebGPU enables WebGPU');

      const a11yTab =
        rendered.container.querySelector<HTMLButtonElement>(
          '#tab-accessibility',
        );
      rendered.click(a11yTab);

      expect(rendered.text()).toContain('Steer by tilting the device');
      expect(
        rendered.container.querySelectorAll('input[role="switch"].ctl-switch')
          .length,
      ).toBeGreaterThan(0);
    } finally {
      rendered.dispose();
      domWindow?.happyDOM.setURL(previousUrl);
    }
  });

  test('keeps live controls, preset artwork, and dialogs low chrome', () => {
    const dock = renderWorkspace(
      createElement(StageControls, {
        isFullscreen: false,
        onToggleFullscreen: () => {},
      }),
    );
    try {
      expect(dock.container.querySelector('.stims-stock')).not.toBeNull();
    } finally {
      dock.dispose();
    }

    const artwork = renderWorkspace(
      createElement(PresetArtwork, {
        entry: makePresetEntry(),
        preview: null,
      }),
    );
    try {
      expect(
        artwork.container.querySelector('.stims-shell__preset-art-caption'),
      ).toBeNull();
      expect(
        artwork.container.querySelector('.stims-shell__preset-art-status'),
      ).toBeNull();
      expect(
        artwork.container.querySelector('.stims-shell__preset-art-grid'),
      ).toBeNull();
      expect(
        artwork.container.querySelector('.stims-shell__preset-art-orbit'),
      ).toBeNull();
      expect(
        artwork.container.querySelector('.stims-shell__preset-art-core'),
      ).toBeNull();
    } finally {
      artwork.dispose();
    }

    const panel = renderWorkspace(
      createElement(
        SidePanel,
        {
          open: true,
          onClose: () => {},
          title: 'Browse',
        } as ComponentProps<typeof SidePanel>,
        createElement('p', null, 'body'),
      ),
    );
    try {
      expect(
        panel.container.querySelector('[data-shell-dialog="true"]'),
      ).not.toBeNull();
    } finally {
      panel.dispose();
    }
  });
});
