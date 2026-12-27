/**
 * Dev-only DialKit live tuning panel for MilkDrop performance controls.
 *
 * Mounted only in Vite dev (`import.meta.hot`) when `?dialkit=1` is present or
 * `localStorage['stims:dialkit'] === '1'`. Uses `dialkit/vanilla` so tuning
 * sliders never trigger React re-renders or React Compiler bailouts, and drives
 * `window.__stims_live` directly.
 */

import { createDialKit, createDialRoot } from 'dialkit/vanilla';
import { readStored } from '../core/state/browser-storage.ts';
import 'dialkit/vanilla/styles.css';

const DIALKIT_STORAGE_KEY = 'stims:dialkit';

export interface DialKitHotContext {
  dispose?: (cb: () => void) => void;
}

function isDialKitOptedIn(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const param = params.get('dialkit');
    if (param === '1' || param === 'true') return true;
    if (param === '0' || param === 'false') return false;
    return readStored(DIALKIT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function applyControl(target: string, value: number): void {
  window.__stims_live?.setControl(target, value);
}

export function installDialKitLive(hot?: DialKitHotContext): () => void {
  if (!isDialKitOptedIn()) {
    return () => {};
  }

  const root = createDialRoot({
    position: 'bottom-right',
    theme: 'dark',
  });

  let previous: Record<string, number> = {};

  const kit = createDialKit(
    'Live Stage',
    {
      motion: {
        zoom: [1.0, 0.9, 1.15, 0.005],
        rot: [0, -0.25, 0.25, 0.005],
        warp: [0, 0, 2, 0.02],
        decay: [0.98, 0.85, 1.0, 0.005],
      },
      center: {
        type: 'pad',
        x: [0.5, 0, 1, 0.01],
        y: [0.5, 0, 1, 0.01],
        labels: { x: 'cx', y: 'cy' },
      },
      waveColor: {
        _collapsed: true,
        wave_r: [0.5, 0, 1, 0.01],
        wave_g: [0.5, 0, 1, 0.01],
        wave_b: [0.5, 0, 1, 0.01],
      },
      prevPreset: { type: 'action', label: 'Previous Preset' },
      nextPreset: { type: 'action', label: 'Next Preset' },
      resetControls: { type: 'action', label: 'Reset Controls' },
    },
    {
      id: 'stims-live-stage',
      persist: true,
      onAction: (path) => {
        if (path === 'prevPreset') {
          window.__stims_live?.previousPreset();
        } else if (path === 'nextPreset') {
          window.__stims_live?.nextPreset();
        } else if (path === 'resetControls') {
          kit.resetValues();
        }
      },
    },
  );

  let initialized = false;
  const unsubscribe = kit.subscribe((values) => {
    const nextSnapshot: Record<string, number> = {
      zoom: values.motion.zoom,
      rot: values.motion.rot,
      warp: values.motion.warp,
      decay: values.motion.decay,
      cx: values.center.x,
      cy: values.center.y,
      wave_r: values.waveColor.wave_r,
      wave_g: values.waveColor.wave_g,
      wave_b: values.waveColor.wave_b,
    };

    if (!initialized) {
      initialized = true;
      previous = nextSnapshot;
      return;
    }

    for (const [target, val] of Object.entries(nextSnapshot)) {
      if (previous[target] !== val) {
        applyControl(target, val);
      }
    }
    previous = nextSnapshot;
  });

  const cleanup = () => {
    unsubscribe();
    kit.destroy();
    root.destroy();
  };

  hot?.dispose?.(cleanup);
  return cleanup;
}
