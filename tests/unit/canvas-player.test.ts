import { afterAll, describe, expect, mock, test } from 'bun:test';
import type { MilkdropCompiledPreset } from '../../src/js/milkdrop/types.ts';
import { importFresh } from '../test-helpers.ts';

const baseThree = await import('three');

type FakeAdapter = {
  attach: ReturnType<typeof mock>;
  setPreset: ReturnType<typeof mock>;
  saveFeedbackFrame: ReturnType<typeof mock>;
  setTransitionBlend: ReturnType<typeof mock>;
  render: ReturnType<typeof mock>;
  resize: ReturnType<typeof mock>;
  dispose: ReturnType<typeof mock>;
  isPresetPresentable: ReturnType<typeof mock>;
};

let lastAdapter: FakeAdapter | null = null;
let initialPreset: MilkdropCompiledPreset | null = null;

class FakeWebGLRenderer {
  setPixelRatio() {}
  setSize() {}
  render() {}
  dispose() {}
}

mock.module('three', () => ({
  __esModule: true,
  ...baseThree,
  WebGLRenderer: FakeWebGLRenderer,
}));

mock.module('../../src/js/milkdrop/renderer-adapter-webgl.ts', () => ({
  createMilkdropWebGLRendererAdapter: (config: {
    preset: MilkdropCompiledPreset;
  }) => {
    initialPreset = config.preset;
    const adapter: FakeAdapter = {
      attach: mock(),
      setPreset: mock(),
      saveFeedbackFrame: mock(),
      setTransitionBlend: mock(),
      render: mock(() => true),
      resize: mock(),
      dispose: mock(),
      isPresetPresentable: mock(() => true),
    };
    lastAdapter = adapter;
    return adapter;
  },
}));

const { createMilkdropCanvasPlayer } = await importFresh<
  typeof import('../../src/js/milkdrop/canvas-player.ts')
>('../../src/js/milkdrop/canvas-player.ts');

afterAll(() => {
  mock.restore();
});

function createPlayer() {
  const canvas = {
    width: 320,
    height: 180,
    clientWidth: 320,
    clientHeight: 180,
    style: {},
    getContext: mock((kind: string) => (kind === 'webgl2' ? {} : null)),
    addEventListener: mock(),
    removeEventListener: mock(),
  } as unknown as HTMLCanvasElement;
  const player = createMilkdropCanvasPlayer({ canvas, flashGuard: false });
  if (!lastAdapter) throw new Error('adapter was not created');
  return { player, adapter: lastAdapter, initialPreset };
}

const RAW_A = 'title=Preset A\ndecay=0.5\n';
const RAW_B = 'title=Preset B\ndecay=0.6\n';
const RAW_INVALID = '[preset00]\nper_frame_1=zoom = (\n';

describe('canvas player preset loading', () => {
  test('reuses the compiled preset for repeated loads of the same source and metadata', () => {
    const { player, adapter } = createPlayer();
    const meta = { id: 'preset-a', title: 'Preset A', author: 'Author A' };

    expect(player.loadPresetSource(RAW_A, meta)).toBe(true);
    expect(player.loadPresetSource(RAW_A, meta)).toBe(true);
    expect(adapter.setPreset.mock.calls).toHaveLength(2);
    const first = adapter.setPreset.mock
      .calls[0]?.[0] as MilkdropCompiledPreset;
    const second = adapter.setPreset.mock
      .calls[1]?.[0] as MilkdropCompiledPreset;
    expect(second).toBe(first);
    expect(first.source).toEqual(
      expect.objectContaining({
        id: 'preset-a',
        title: 'Preset A',
        author: 'Author A',
        origin: 'bundled',
      }),
    );

    expect(player.loadPresetSource(RAW_A, { ...meta, title: 'Renamed' })).toBe(
      true,
    );
    expect(
      player.loadPresetSource(RAW_A, { ...meta, author: 'Author B' }),
    ).toBe(true);
    expect(player.loadPresetSource(RAW_B, meta)).toBe(true);

    const fresh = adapter.setPreset.mock.calls
      .slice(2)
      .map((call) => call[0] as MilkdropCompiledPreset);
    expect(fresh.every((compiled) => compiled !== first)).toBe(true);
    expect(fresh.map((compiled) => compiled.source.title)).toEqual([
      'Renamed',
      'Preset A',
      'Preset A',
    ]);
    expect(fresh.map((compiled) => compiled.source.author)).toEqual([
      'Author A',
      'Author B',
      'Author A',
    ]);
    player.dispose();
  });

  test('does not apply or cache an invalid compile', () => {
    const { player, adapter } = createPlayer();
    expect(player.loadPresetSource(RAW_A, { id: 'preset-a' })).toBe(true);
    const compiled = adapter.setPreset.mock.calls[0]?.[0];
    expect(adapter.setPreset).toHaveBeenCalledTimes(1);

    expect(player.loadPresetSource(RAW_INVALID, { id: 'preset-a' })).toBe(
      false,
    );
    expect(player.loadPresetSource(RAW_INVALID, { id: 'preset-a' })).toBe(
      false,
    );
    expect(adapter.setPreset).toHaveBeenCalledTimes(1);
    expect(player.getActivePresetId()).toBe('preset-a');

    // A later valid load with the same metadata still works and reuses the
    // cached valid compile rather than anything from the failed attempts.
    expect(player.loadPresetSource(RAW_A, { id: 'preset-a' })).toBe(true);
    expect(adapter.setPreset).toHaveBeenCalledTimes(2);
    expect(adapter.setPreset.mock.calls[1]?.[0]).toBe(compiled);
    player.dispose();
  });

  test('keeps cross-fade and resetHistory behavior across cached loads', () => {
    const { player, adapter } = createPlayer();
    const meta = { id: 'preset-a' };

    expect(player.loadPresetSource(RAW_A, meta)).toBe(true);
    expect(player.renderFrame({ timeSec: 1 / 60 })).toBe(true);
    expect(adapter.render).toHaveBeenCalledTimes(1);

    // Loading a preset after a frame cross-fades, even on a cache hit.
    expect(
      player.loadPresetSource(
        RAW_B,
        { id: 'preset-b' },
        { blendDurationSeconds: 0.2 },
      ),
    ).toBe(true);
    expect(adapter.saveFeedbackFrame).toHaveBeenCalledTimes(1);
    expect(adapter.setTransitionBlend).toHaveBeenLastCalledWith(1);
    const firstA = adapter.setPreset.mock.calls[0]?.[0];
    const firstB = adapter.setPreset.mock.calls[1]?.[0];

    expect(player.renderFrame({ timeSec: 2 / 60, deltaMs: 100 })).toBe(true);
    expect(adapter.setTransitionBlend).toHaveBeenLastCalledWith(0.5);
    expect(player.renderFrame({ timeSec: 3 / 60, deltaMs: 100 })).toBe(true);
    expect(adapter.setTransitionBlend).toHaveBeenLastCalledWith(0);

    expect(player.loadPresetSource(RAW_A, meta)).toBe(true);
    expect(adapter.setPreset.mock.calls[2]?.[0]).toBe(firstA);
    expect(adapter.setPreset.mock.calls[1]?.[0]).toBe(firstB);
    expect(adapter.saveFeedbackFrame).toHaveBeenCalledTimes(2);
    expect(adapter.setTransitionBlend).toHaveBeenLastCalledWith(1);

    // resetHistory skips the cross-fade and clears the next rendered frame.
    expect(
      player.loadPresetSource(
        RAW_B,
        { id: 'preset-b' },
        { resetHistory: true },
      ),
    ).toBe(true);
    expect(adapter.saveFeedbackFrame).toHaveBeenCalledTimes(2);
    expect(adapter.setTransitionBlend).toHaveBeenLastCalledWith(0);

    expect(player.renderFrame({ timeSec: 4 / 60 })).toBe(true);
    const renderCall = adapter.render.mock.calls.at(-1)?.[0] as {
      resetHistory?: boolean;
    };
    expect(renderCall.resetHistory).toBe(true);
    player.dispose();
  });

  test('disposing releases the adapter and ignores later loads', () => {
    const { player, adapter } = createPlayer();
    expect(initialPreset?.source.id).toBe('blank');
    player.dispose();
    expect(adapter.dispose).toHaveBeenCalledTimes(1);
    expect(player.isDisposed()).toBe(true);
    expect(player.loadPresetSource(RAW_A, { id: 'preset-a' })).toBe(false);
    expect(adapter.setPreset).not.toHaveBeenCalled();
  });
});

test('is not ready while the shaders of the loaded preset compile', () => {
  const { player, adapter } = createPlayer();
  player.loadPresetSource(RAW_A, { id: 'preset-a' });
  adapter.isPresetPresentable.mockReturnValue(false);
  expect(player.isReady()).toBe(false);
  adapter.isPresetPresentable.mockReturnValue(true);
  expect(player.isReady()).toBe(true);
});

describe('values from the host', () => {
  const RAW =
    '[preset00]\nper_frame_init_1=kick_in=9;\nper_frame_1=q1=kick_in; zoom=1+kick_in;\n';
  const drawn = (adapter: FakeAdapter): { variables: Record<string, number> } =>
    adapter.render.mock.calls.at(-1)?.[0].frameState;

  test('reach the per-frame code of the same frame, and stay until the next', () => {
    const { player, adapter } = createPlayer();
    player.loadPresetSource(RAW, { id: 'values' });

    player.renderFrame({ timeSec: 0 });
    expect(drawn(adapter).variables.q1).toBe(9);

    player.renderFrame({ timeSec: 0.1, values: { kick_in: 0.25 } });
    expect(drawn(adapter).variables.q1).toBe(0.25);

    player.renderFrame({ timeSec: 0.2 });
    expect(drawn(adapter).variables.q1).toBe(0.25);
  });

  test('that are not numbers are left out', () => {
    const { player, adapter } = createPlayer();
    player.loadPresetSource(RAW, { id: 'values' });
    player.renderFrame({ timeSec: 0, values: { kick_in: Number.NaN } });
    expect(drawn(adapter).variables.q1).toBe(9);
  });

  test('do not outlast the preset they were set for', () => {
    const { player, adapter } = createPlayer();
    player.loadPresetSource(RAW, { id: 'values' });
    player.renderFrame({ timeSec: 0, values: { kick_in: 0.25 } });
    player.loadPresetSource(RAW, { id: 'values' });
    player.renderFrame({ timeSec: 0.1 });
    expect(drawn(adapter).variables.q1).toBe(9);
  });
});
