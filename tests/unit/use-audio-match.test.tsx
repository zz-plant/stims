/**
 * `useAudioMatch`: when a non-demo source becomes audible it runs one search
 * and reveals the named match after the title card; demo audio never searches.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  mock,
  test,
} from 'bun:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PresetCatalogEntry } from '../../src/js/frontend/contracts.ts';
import type { EngineSnapshot } from '../../src/js/frontend/engine/engine-snapshot.ts';

const AUDIO_MATCHER_PATH = '../../src/js/core/services/audio-matcher.ts';
const realAudioMatcher = { ...(await import(AUDIO_MATCHER_PATH)) };
let searchCalls = 0;

mock.module(AUDIO_MATCHER_PATH, () => ({
  ...realAudioMatcher,
  searchByAudioProfile: async () => {
    searchCalls += 1;
    return [{ presetId: 'alpha', score: 0.92 }];
  },
}));

const { QUIET_AUDIO_RMS_THRESHOLD, useAudioMatch } = await import(
  '../../src/js/frontend/hooks/use-audio-match.ts'
);

afterAll(() => {
  mock.module(AUDIO_MATCHER_PATH, () => realAudioMatcher);
});

const catalog: PresetCatalogEntry[] = [
  {
    id: 'alpha',
    title: 'Test Author - Alpha',
    author: 'Test Author',
    tags: [],
  },
];

function snapshot(overrides: Partial<EngineSnapshot> = {}): EngineSnapshot {
  return {
    audioActive: true,
    audioSource: 'file',
    audioEnergy: 0.5,
    ...overrides,
  } as EngineSnapshot;
}

let root: Root;
let host: HTMLDivElement;
let latest: ReturnType<typeof useAudioMatch>;

function Probe({
  engineSnapshot,
  aiPlays,
}: {
  engineSnapshot: EngineSnapshot | null;
  aiPlays?: boolean;
}) {
  latest = useAudioMatch({ engineSnapshot, catalog, aiPlays });
  return null;
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  jest.useFakeTimers();
  searchCalls = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  jest.useRealTimers();
});

describe('useAudioMatch', () => {
  test('reveals the named match after the title card and can be dismissed', async () => {
    await act(async () => {
      root.render(createElement(Probe, { engineSnapshot: snapshot() }));
    });
    expect(searchCalls).toBe(1);
    expect(latest.audioMatchWithName).toBeNull();

    await act(async () => {
      await Promise.resolve();
      jest.advanceTimersByTime(12_001);
    });
    expect(latest.audioMatchWithName).toEqual({
      presetId: 'alpha',
      score: 0.92,
      name: 'Alpha',
      byline: 'Test Author',
    });

    act(() => latest.dismissAudioMatch());
    expect(latest.audioMatchWithName).toBeNull();
  });

  test('does not search for demo audio or a quiet signal', async () => {
    await act(async () => {
      root.render(
        createElement(Probe, {
          engineSnapshot: snapshot({ audioSource: 'demo' }),
        }),
      );
    });
    expect(searchCalls).toBe(0);

    await act(async () => {
      root.render(
        createElement(Probe, {
          engineSnapshot: snapshot({
            audioEnergy: QUIET_AUDIO_RMS_THRESHOLD / 2,
          }),
        }),
      );
    });
    expect(searchCalls).toBe(0);
    expect(latest.audioMatchWithName).toBeNull();
  });

  test('an AI playing the stage takes the offer down and stops the search', async () => {
    const engineSnapshot = snapshot();
    await act(async () => {
      root.render(createElement(Probe, { engineSnapshot }));
    });
    await act(async () => {
      await Promise.resolve();
      jest.advanceTimersByTime(12_001);
    });
    expect(latest.audioMatchWithName).not.toBeNull();

    await act(async () => {
      root.render(createElement(Probe, { engineSnapshot, aiPlays: true }));
    });
    expect(latest.audioMatchWithName).toBeNull();
    expect(searchCalls).toBe(1);
  });
});
