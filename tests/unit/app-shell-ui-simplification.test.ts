import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { AudioSourcePanel } from '../../src/js/frontend/AudioSourcePanel.tsx';
import { BrowseSheetPanel } from '../../src/js/frontend/BrowseSheetPanel.tsx';
import { NewHomePage } from '../../src/js/frontend/NewHomePage.tsx';
import { StageControls } from '../../src/js/frontend/StageControls.tsx';
import { StimsStageFrame } from '../../src/js/frontend/StimsStageFrame.tsx';
import { makePresetEntry, renderWorkspace } from '../frontend-harness.tsx';

describe('Workspace shell UI simplification regression', () => {
  test('renders lean launch, stage, audio, and browse surfaces without legacy chrome', () => {
    const home = renderWorkspace(createElement(NewHomePage));
    try {
      const homeText = home.text();
      expect(homeText).toContain('Browse presets');
      expect(homeText).not.toContain('Launch deck');
      expect(homeText).not.toContain('Single-route workspace');
      expect(
        home.container.querySelector('.top-nav.stims-shell__nav'),
      ).toBeNull();
    } finally {
      home.dispose();
    }

    const stageRef = { current: null as HTMLDivElement | null };
    const stage = renderWorkspace(
      createElement(
        StimsStageFrame,
        {
          activePresetId: 'preset-alpha',
          activePresetTitle: 'Alpha',
          liveMode: true,
          stageRef,
        } as ComponentProps<typeof StimsStageFrame>,
        null,
      ),
    );
    try {
      expect(
        stage.container.querySelector('.stims-shell__stage-frame'),
      ).not.toBeNull();
      expect(stage.text()).toContain('Now playing: Alpha');
    } finally {
      stage.dispose();
    }

    const dock = renderWorkspace(
      createElement(StageControls, {
        isFullscreen: false,
        onToggleFullscreen: () => {},
      }),
    );
    try {
      expect(dock.container.querySelector('.stims-stock')).not.toBeNull();
      const nextBtn = dock.container.querySelector<HTMLButtonElement>(
        '[data-action="next-preset"]',
      );
      expect(nextBtn?.getAttribute('data-hint')).toContain(
        'Play a random preset',
      );
    } finally {
      dock.dispose();
    }

    const audio = renderWorkspace(createElement(AudioSourcePanel));
    try {
      const audioText = audio.text();
      expect(audioText).toContain('No permission needed');
      expect(audioText).toContain('Asks for microphone access; hears the room');
      expect(audioText).not.toContain('YouTube playback');
    } finally {
      audio.dispose();
    }

    const browse = renderWorkspace(
      createElement(BrowseSheetPanel, {
        onCollectionTagChange: () => {},
        onImport: () => {},
      }),
      {
        engine: {
          catalog: [makePresetEntry({ id: 'p1', title: 'One' })],
        },
      },
    );
    try {
      expect(browse.byLabel('Play a random preset')).not.toBeNull();
      expect(browse.text()).not.toMatch(/Show \d+ more/i);
    } finally {
      browse.dispose();
    }
  });
});
