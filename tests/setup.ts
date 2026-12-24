import { afterEach, beforeEach, jest, mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { restoreAnimationFrameAutoAdvance } from './environment/animation-frame.ts';
import './environment/install.ts';

Bun.plugin({
  name: 'stims-worker-suffix',
  setup(build) {
    build.onResolve({ filter: /\.ts\?worker$/ }, (args) => {
      return { path: args.path, namespace: 'stims-worker-suffix' };
    });
    build.onLoad({ filter: /.*/, namespace: 'stims-worker-suffix' }, () => ({
      contents: `
        const delegate = function StimsWorkerDelegate() {};
        const StimsWorker = new Proxy(delegate, {
          construct(target, args) {
            const Ctor =
              typeof globalThis !== 'undefined' ? globalThis.Worker : undefined;
            if (typeof Ctor !== 'function') {
              throw new TypeError('Worker is not available in this environment');
            }
            return Reflect.construct(Ctor, args, Ctor);
          },
        });
        export default StimsWorker;
      `,
      loader: 'js',
    }));
  },
});

// audio-handler.ts imports the AudioWorklet processor through Vite's
// `?worklet` suffix, which yields its bundled source as a string. Bun has no
// such loader, so the test preload supplies the processor's source text.
const workletSource = readFileSync(
  resolvePath(
    import.meta.dirname,
    '../packages/audio-reactive/src/frequency-analyser-processor.ts',
  ),
  'utf8',
);
mock.module('audio-reactive/worklet?worklet', () => ({
  default: workletSource,
}));

import { resetDeviceProfileCache } from '../src/js/core/device-profile.ts';
import { resetMotionPreferenceState } from '../src/js/core/motion-preferences.ts';
import { resetPerformancePanelState } from '../src/js/core/performance-panel.ts';
import { resetPresetFrameCostData } from '../src/js/core/preset-cost-signal.ts';
import { resetSettingsPanelState } from '../src/js/core/settings-panel.ts';
import { resetRenderPreferenceStore } from '../src/js/core/state/render-preference-store.ts';
import { resetThemePreferenceState } from '../src/js/core/theme-preferences.ts';
import { __setDefaultExecutionDeadlinesForTests } from '../src/js/milkdrop/execution-deadlines.ts';
import { resetDeviceDetectCache } from '../src/js/utils/browser/device-detect.ts';

// A wall-clock deadline judges the machine, not the code: under the gate's load
// it skips per-vertex calls and a correct test sees a partial frame. Tests about
// the deadline pass their own or script the clock.
__setDefaultExecutionDeadlinesForTests({
  frameDeadlineMs: Number.POSITIVE_INFINITY,
  initDeadlineMs: Number.POSITIVE_INFINITY,
});

beforeEach(() => {
  resetRenderPreferenceStore();
  resetMotionPreferenceState();
  resetSettingsPanelState();
  resetPerformancePanelState();
  resetThemePreferenceState();
  resetPresetFrameCostData();
  // isMobileDevice() memoises its answer (397e4545), so a test that swaps in a
  // mobile navigator gets the previous test's verdict unless the memo is
  // cleared. Tests that carefully build a fake navigator in their own
  // beforeEach were silently reading stale values.
  resetDeviceDetectCache();
  resetDeviceProfileCache();
});

afterEach(() => {
  jest.useRealTimers();
  restoreAnimationFrameAutoAdvance();
  resetRenderPreferenceStore();
  resetMotionPreferenceState();
  resetSettingsPanelState();
  resetPerformancePanelState();
  resetThemePreferenceState();
  resetPresetFrameCostData();
  // isMobileDevice() memoises its answer (397e4545), so a test that swaps in a
  // mobile navigator gets the previous test's verdict unless the memo is
  // cleared. Tests that carefully build a fake navigator in their own
  // beforeEach were silently reading stale values.
  resetDeviceDetectCache();
  resetDeviceProfileCache();
});

export {
  advanceAnimationFrames,
  flushAnimationFrame,
  resetAnimationFrameController,
} from './environment/animation-frame.ts';
export { getDomWindow, installDomEnvironment } from './environment/dom.ts';
export { installMockGpu, resetMockGpu } from './environment/webgpu.ts';
