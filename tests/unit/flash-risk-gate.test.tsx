import { describe, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { createEmptyEngineSnapshot } from '../../src/js/frontend/engine/engine-snapshot.ts';
import { FlashRiskGate } from '../../src/js/frontend/FlashRiskGate.tsx';
import { makePresetEntry, renderWorkspace } from '../frontend-harness.tsx';

describe('flash risk gate', () => {
  test('does not stop a medium-risk preset that Next can land on', async () => {
    const paused = mock((_paused: boolean) => true);
    const medium = {
      ...makePresetEntry({ id: 'medium', title: 'Medium' }),
      sensoryProfile: {
        flashRiskLevel: 'medium' as const,
        maxTransitionsPerSecondEstimate: 2,
        meanLuminance: 0.4,
        measuredAt: '2026-12-25T00:00:00.000Z',
      },
    };
    const rendered = renderWorkspace(<FlashRiskGate />, {
      engine: { catalog: [medium], setPlaybackPaused: paused },
      snapshot: { ...createEmptyEngineSnapshot(), activePresetId: 'medium' },
    });
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.body.textContent).not.toContain(
        'This preset is rated for flashing',
      );
      expect(paused).not.toHaveBeenCalled();
    } finally {
      rendered.dispose();
    }
  });

  test('pauses a rated preset and resumes when the visitor chooses protected play', async () => {
    const paused = mock((_paused: boolean) => true);
    const risky = {
      ...makePresetEntry({ id: 'risky', title: 'Risky' }),
      sensoryProfile: {
        flashRiskLevel: 'high' as const,
        maxTransitionsPerSecondEstimate: 12,
        meanLuminance: 0.4,
        measuredAt: '2026-12-25T00:00:00.000Z',
      },
    };
    const rendered = renderWorkspace(<FlashRiskGate />, {
      engine: {
        catalog: [risky],
        setPlaybackPaused: paused,
      },
      snapshot: { ...createEmptyEngineSnapshot(), activePresetId: 'risky' },
    });
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(document.body.textContent).toContain(
        'This preset is rated for flashing',
      );
      expect(paused).toHaveBeenCalledWith(true);
      const play = [...document.body.querySelectorAll('button')].find(
        (button) => button.textContent === 'Play protected',
      );
      await act(async () => {
        play?.click();
      });
      expect(document.body.textContent).not.toContain(
        'This preset is rated for flashing',
      );
      expect(paused).toHaveBeenCalledWith(false);
    } finally {
      rendered.dispose();
    }
  });
});
