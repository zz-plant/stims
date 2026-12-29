/**
 * What `tests/setup.ts` gives `bun test`, for tests that `tear test` runs in
 * a process of their own: DOM globals and Vite's `?worker` and `?worklet`
 * imports. Import it first, and load the app after it with `await import`.
 */
import '../environment/install.ts';

/** The preset a fake renderer was last told to draw, and its warm-up time. */
export const fakeStage = {
  drawing: null as { source: { id: string; raw: string } } | null,
  warmupMs: 30,
};

const fakeAdapter = () =>
  new Proxy({} as Record<string, unknown>, {
    get(_target, name) {
      if (name === 'then') return undefined;
      if (name === 'warmupPreset') {
        return () =>
          new Promise<void>((resolve) =>
            setTimeout(resolve, fakeStage.warmupMs),
          );
      }
      if (name === 'setPreset') {
        return (compiled: typeof fakeStage.drawing) => {
          fakeStage.drawing = compiled;
        };
      }
      return () => undefined;
    },
  });

Bun.plugin({
  name: 'stims-tear-env',
  setup(build) {
    build.module('audio-reactive/worklet?worklet', () => ({
      contents: 'export default ""',
      loader: 'js',
    }));
    build.onResolve({ filter: /\.ts\?worker$/ }, ({ path }) => ({
      path,
      namespace: 'stims-tear-worker',
    }));
    build.onLoad({ filter: /.*/, namespace: 'stims-tear-worker' }, () => ({
      contents: `export default new Proxy(function () {}, {
        construct: (_target, args) => new globalThis.Worker(...args),
      });`,
      loader: 'js',
    }));
    build.onLoad({ filter: /renderer-adapter-factory\.ts$/ }, () => ({
      exports: { createMilkdropRendererAdapter: fakeAdapter },
      loader: 'object',
    }));
  },
});
