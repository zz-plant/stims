import { afterEach, describe, expect, test } from 'bun:test';
import { OrthographicCamera, Scene, type Vector2 } from 'three';
import { setGpuNameForTests } from '../../src/js/core/gpu-name.ts';
import { createMilkdropRendererAdapterCore } from '../../src/js/milkdrop/renderer-adapter.ts';
import type { MilkdropFeedbackManager } from '../../src/js/milkdrop/renderer-types.ts';

// A live crossfade renders two feedback chains; afterwards the outgoing one
// is kept as a spare for the next crossfade. Autoplay switches inside the
// spare's 30s expiry, so on devices that keep a spare a second chain stays
// allocated all session. keepSpareDeck: false frees it as the blend ends.
function createAdapter(keepSpareDeck?: boolean) {
  const decks: Array<{ disposed: boolean }> = [];
  const adapter = createMilkdropRendererAdapterCore({
    scene: new Scene(),
    camera: new OrthographicCamera(-1, 1, 1, -1, 0, 10),
    renderer: {
      getSize: (target: Vector2) => target.set(320, 180),
      render() {},
      setRenderTarget() {},
    },
    backend: 'webgl',
    keepSpareDeck,
    createFeedbackManager: () => {
      const deck = { disposed: false };
      decks.push(deck);
      return {
        resize() {},
        setTransitionSource() {},
        dispose() {
          deck.disposed = true;
        },
      } as unknown as MilkdropFeedbackManager;
    },
  });
  return { adapter, decks };
}

const originalNavigator = globalThis.navigator;

function useDesktop(cores: number, memory: number) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...originalNavigator,
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      hardwareConcurrency: cores,
      deviceMemory: memory,
    },
  });
}

afterEach(() => {
  setGpuNameForTests(undefined);
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  });
});

describe('milkdrop live crossfade spare deck', () => {
  test('keeps the retired deck for reuse by default', () => {
    const { adapter, decks } = createAdapter(true);
    expect(adapter.beginLiveBlend?.()).toBe(true);
    adapter.endLiveBlend?.();
    expect(decks.map((deck) => deck.disposed)).toEqual([false, false]);
    expect(adapter.beginLiveBlend?.()).toBe(true);
    expect(decks).toHaveLength(2);
  });

  test('frees the retired deck when the blend ends without a spare', () => {
    const { adapter, decks } = createAdapter(false);
    expect(adapter.beginLiveBlend?.()).toBe(true);
    adapter.endLiveBlend?.();
    expect(decks.map((deck) => deck.disposed)).toEqual([true, false]);
    // The next crossfade builds a fresh deck rather than reviving a freed one.
    expect(adapter.beginLiveBlend?.()).toBe(true);
    expect(decks).toHaveLength(3);
    expect(decks[2]?.disposed).toBe(false);
  });

  test('a weak-GPU laptop keeps no spare unless told to', () => {
    useDesktop(4, 8);
    setGpuNameForTests(null);
    const capable = createAdapter();
    capable.adapter.beginLiveBlend?.();
    capable.adapter.endLiveBlend?.();
    expect(capable.decks[0]?.disposed).toBe(false);

    setGpuNameForTests(
      'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    );
    const weak = createAdapter();
    weak.adapter.beginLiveBlend?.();
    weak.adapter.endLiveBlend?.();
    expect(weak.decks[0]?.disposed).toBe(true);
  });
});
