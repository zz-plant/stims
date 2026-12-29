import { describe, expect, test } from 'bun:test';
import {
  type CanvasPlayerPresetMeta,
  createCanvasPlayerPresetCache,
  MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE,
} from '../../src/js/milkdrop/canvas-player-preset-cache.ts';
import type { MilkdropCompiledPreset } from '../../src/js/milkdrop/types.ts';

const meta = (id: string, title = id, author = ''): CanvasPlayerPresetMeta => ({
  id,
  title,
  author,
});

function fakeCompile(calls: string[]) {
  return (raw: string, next: CanvasPlayerPresetMeta) => {
    calls.push(next.id);
    return {
      source: { ...next, raw, origin: 'bundled' },
      diagnostics: [],
    } as unknown as MilkdropCompiledPreset;
  };
}

describe('canvas player compiled-preset cache', () => {
  test('reuses a compiled preset for identical source and metadata', () => {
    const calls: string[] = [];
    const cache = createCanvasPlayerPresetCache({
      compilePreset: fakeCompile(calls),
    });
    const raw = 'title=Cached\nzoom=1.01\n';
    const first = cache.getOrCompile(raw, meta('cached', 'Cached', 'Author'));
    const second = cache.getOrCompile(raw, meta('cached', 'Cached', 'Author'));

    expect(second).toBe(first);
    expect(calls).toEqual(['cached']);
    expect(cache.size).toBe(1);

    cache.clear();
    expect(cache.size).toBe(0);
  });

  test('different source or metadata compiles a fresh preset', () => {
    const calls: string[] = [];
    const cache = createCanvasPlayerPresetCache({
      compilePreset: fakeCompile(calls),
    });
    const raw = 'title=Cached\nzoom=1.01\n';
    const base = cache.getOrCompile(raw, meta('cached', 'Cached', 'Author'));

    const sourceChanged = cache.getOrCompile(
      'title=Cached\nzoom=1.02\n',
      meta('cached', 'Cached', 'Author'),
    );
    const titleChanged = cache.getOrCompile(
      raw,
      meta('cached', 'Renamed', 'Author'),
    );
    const authorChanged = cache.getOrCompile(
      raw,
      meta('cached', 'Cached', 'Other Author'),
    );
    const idChanged = cache.getOrCompile(
      raw,
      meta('other', 'Cached', 'Author'),
    );
    // Separator-like characters must not let two identities share a key.
    const left = cache.getOrCompile('x', meta('a:b', 'c', 'd'));
    const right = cache.getOrCompile('x', meta('a', 'b:c', 'd'));

    expect(
      new Set([
        base,
        sourceChanged,
        titleChanged,
        authorChanged,
        idChanged,
        left,
        right,
      ]).size,
    ).toBe(7);
    expect(calls).toHaveLength(7);
  });

  test('evicts the least recently used preset at the bound', () => {
    const calls: string[] = [];
    const cache = createCanvasPlayerPresetCache({
      maxEntries: 2,
      compilePreset: fakeCompile(calls),
    });
    const a = cache.getOrCompile('raw-a', meta('a'));
    const b = cache.getOrCompile('raw-b', meta('b'));
    // A hit refreshes recency, so b is now the oldest.
    expect(cache.getOrCompile('raw-a', meta('a'))).toBe(a);
    const c = cache.getOrCompile('raw-c', meta('c'));

    expect(cache.size).toBe(2);
    expect(cache.getOrCompile('raw-b', meta('b'))).not.toBe(b);
    expect(cache.getOrCompile('raw-c', meta('c'))).toBe(c);
    // Recompiling b evicted a, so a is compiled fresh too.
    expect(cache.getOrCompile('raw-a', meta('a'))).not.toBe(a);
    expect(calls).toEqual(['a', 'b', 'c', 'b', 'a']);
  });

  test('caps the default cache at 48 presets', () => {
    const calls: string[] = [];
    const cache = createCanvasPlayerPresetCache({
      compilePreset: fakeCompile(calls),
    });
    const first = cache.getOrCompile('raw-0', meta('preset-0'));
    for (let index = 1; index <= MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE; index++) {
      cache.getOrCompile(`raw-${index}`, meta(`preset-${index}`));
    }

    expect(MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE).toBe(48);
    expect(cache.size).toBe(MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE);
    expect(calls).toHaveLength(MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE + 1);
    expect(cache.getOrCompile('raw-0', meta('preset-0'))).not.toBe(first);
    expect(calls).toHaveLength(MAX_CANVAS_PLAYER_PRESET_CACHE_SIZE + 2);
  });

  test('does not cache compiles with error diagnostics', () => {
    let fail = true;
    const calls: string[] = [];
    const cache = createCanvasPlayerPresetCache({
      compilePreset: (_raw, next) => {
        calls.push(next.id);
        return {
          source: next,
          diagnostics: fail
            ? [{ severity: 'error', code: 'bad', message: 'bad preset' }]
            : [],
        } as unknown as MilkdropCompiledPreset;
      },
    });

    const failed = cache.getOrCompile('raw', meta('bad'));
    expect(failed.diagnostics[0]?.severity).toBe('error');
    expect(cache.size).toBe(0);

    fail = false;
    const valid = cache.getOrCompile('raw', meta('bad'));
    expect(valid).not.toBe(failed);
    expect(valid.diagnostics).toHaveLength(0);
    expect(cache.size).toBe(1);
    expect(calls).toEqual(['bad', 'bad']);
  });

  test('does not cache compiles that throw', () => {
    let fail = true;
    const calls: string[] = [];
    const cache = createCanvasPlayerPresetCache({
      compilePreset: (_raw, next) => {
        calls.push(next.id);
        if (fail) {
          fail = false;
          throw new Error('compile exploded');
        }
        return {
          source: next,
          diagnostics: [],
        } as unknown as MilkdropCompiledPreset;
      },
    });

    expect(() => cache.getOrCompile('raw', meta('bad'))).toThrow(
      'compile exploded',
    );
    expect(cache.size).toBe(0);
    expect(cache.getOrCompile('raw', meta('bad'))).toBeDefined();
    expect(cache.size).toBe(1);
    expect(calls).toEqual(['bad', 'bad']);
  });
});
