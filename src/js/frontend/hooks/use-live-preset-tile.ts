// React seam for the live tile pool: catalog tiles render the actual preset,
// animated, when the `?liveTiles` prototype flag is set (same flag style as
// `?strudel`, see workspace-ui.tsx). Falls back to static artwork otherwise.
//
// The pool module pulls in the full imperative engine (compiler, renderer
// adapter, VM), so it is imported dynamically on first use — a static import
// here would drag the engine into the initial React graph and stall first
// paint.

import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  getActiveAccessibilityPreference,
  subscribeToAccessibilityPreference,
} from '../../core/accessibility-preferences.ts';
import { hiddenByFlashPreference } from '../../core/sensory-profile.ts';
import { isAgentMode, parseURLParams } from '../../core/url-params.ts';
import type {
  MilkdropLiveTileHandle,
  MilkdropLiveTilePool,
} from '../../milkdrop/live-tile-pool.ts';
import type { PresetCatalogEntry } from '../contracts.ts';
import { getAudioEnergy } from '../engine-audio-energy-store.ts';
import { getLiveTileCapacity } from '../engine-quality-store.ts';
import {
  markPresetUnrenderable,
  rememberPresetStill,
} from '../preset-still-capture.ts';

export const livePresetTilesEnabled = parseURLParams().flags.liveTiles;

// Agent-mode QA runs in panes where document.hidden stays true and rAF never
// fires (see the browser-pane telemetry-bridge notes); a timer scheduler
// keeps tiles stepping there. Production keeps rAF so background tabs pause.
const agentModeScheduler = isAgentMode();

export const MAX_PRESET_FILE_CACHE_SIZE = 500;
const presetFileById = new Map<string, string>();

export function setPresetFile(id: string, file: string) {
  if (presetFileById.has(id)) {
    presetFileById.delete(id);
  } else if (presetFileById.size >= MAX_PRESET_FILE_CACHE_SIZE) {
    const oldestKey = presetFileById.keys().next().value;
    if (oldestKey !== undefined) {
      presetFileById.delete(oldestKey);
    }
  }
  presetFileById.set(id, file);
}

export function getPresetFileCacheSize(): number {
  return presetFileById.size;
}

let poolPromise: Promise<MilkdropLiveTilePool> | null = null;

function ensurePool(): Promise<MilkdropLiveTilePool> {
  poolPromise ??= import('../../milkdrop/live-tile-pool.ts').then(
    ({ createMilkdropLiveTilePool }) =>
      createMilkdropLiveTilePool({
        loadPresetRaw: async (presetId) => {
          const file = presetFileById.get(presetId);
          if (!file) {
            return null;
          }
          const response = await fetch(file);
          return response.ok ? response.text() : null;
        },
        // The engine snapshot's audio energy scalar shapes the synthetic
        // pulse so tiles follow the room even before raw analyser data is
        // exposed to this side of the engine seam.
        energyProvider: () => 0.35 + getAudioEnergy() * 0.9,
        // Shrink the preview pool while the stage's adaptive quality is
        // degrading, so browse-grid decoration stops competing with the
        // renderer the user is actually watching.
        capacityProvider: getLiveTileCapacity,
        // Keep a real frame off tiles that are already rendering. This is the
        // only moment it can be read: the tile's context has
        // preserveDrawingBuffer: false, so a read from outside the tick that
        // drew the frame comes back cleared — a black rectangle that looks
        // like a successful capture. rememberPresetStill no-ops once a preset
        // has a still, so the steady-state cost is a Map lookup per step.
        onTileStepped: rememberPresetStill,
        ...(agentModeScheduler
          ? {
              scheduleFrame: (cb: () => void) =>
                window.setTimeout(cb, 33) as unknown as number,
              cancelFrame: (handle: number) => window.clearTimeout(handle),
            }
          : {}),
      }),
  );
  if (agentModeScheduler) {
    // Agent-mode QA introspection (same spirit as the agent debug snapshot).
    void poolPromise.then((pool) => {
      (
        window as unknown as { __stimsLiveTilePool?: MilkdropLiveTilePool }
      ).__stimsLiveTilePool = pool;
    });
  }
  return poolPromise;
}

export function canRenderLiveTile(entry: PresetCatalogEntry): boolean {
  return livePresetTilesEnabled && typeof entry.file === 'string';
}

/** Whether this entry could host a hover-audition live tile. */
export function canAuditionLiveTile(entry: PresetCatalogEntry): boolean {
  return typeof entry.file === 'string';
}

/**
 * Mounts a live tile canvas for the preset into the returned host element.
 * The canvas is owned by the pool (it survives unmounts for LRU revival), so
 * the hook only ever appends/removes it, never destroys it.
 */
export function useLivePresetTile(
  entry: PresetCatalogEntry,
  options: { audition?: boolean } = {},
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // `audition` activates one tile on demand (grid hover/focus) without the
  // global ?liveTiles flag. Deactivating unmounts the effect, which releases
  // the pool handle — so a single hovered tile is the steady-state cost.
  //
  // The flash governor reads and dims the stage only, so with Reduce flashing
  // on, a preset measured over the limit keeps its still picture instead.
  const reduceFlashing = useSyncExternalStore(
    subscribeToAccessibilityPreference,
    () => getActiveAccessibilityPreference().reduceFlashing,
    () => true,
  );
  const enabled =
    !(reduceFlashing && hiddenByFlashPreference(entry.sensoryProfile)) &&
    (canRenderLiveTile(entry) ||
      (options.audition === true && canAuditionLiveTile(entry)));

  useEffect(() => {
    if (!enabled || !entry.file) {
      return;
    }
    setPresetFile(entry.id, entry.file);
    // One object for what the async acquire hands to the cleanup: React
    // Compiler bails on locals a later callback reassigns (#1540).
    const tile: {
      cancelled: boolean;
      handle: MilkdropLiveTileHandle | null;
      canvas: HTMLCanvasElement | null;
      readyPoll: number | null;
    } = { cancelled: false, handle: null, canvas: null, readyPoll: null };
    const host = hostRef.current;
    void ensurePool().then((pool) => {
      if (tile.cancelled) {
        return;
      }
      tile.handle = pool.acquire(entry.id);
      tile.canvas = tile.handle.canvas;
      if (host && tile.canvas.parentElement !== host) {
        tile.canvas.style.width = '100%';
        tile.canvas.style.height = '100%';
        tile.canvas.style.objectFit = 'cover';
        tile.canvas.style.display = 'block';
        host.append(tile.canvas);
      }
      // The canvas element exists (and reports a nonzero size) the instant
      // it's acquired, well before the engine has compiled or painted a
      // frame — a consumer (the promote transition's snapshot) that only
      // checks canvas dimensions can grab a blank frame. Mirror the pool's
      // real status onto the DOM so consumers can gate on it.
      const syncStatus = () => {
        if (!host || !tile.handle) {
          return false;
        }
        const status = tile.handle.getStatus();
        host.dataset.liveTileReady = String(status === 'live');
        // Stills are captured by the pool's onTileStepped hook, not here: a
        // read from this poll happens between ticks, when the drawing buffer
        // has already been cleared.
        if (status === 'failed') {
          markPresetUnrenderable(entry.id);
        }
        return status === 'live' || status === 'failed';
      };
      if (!syncStatus()) {
        tile.readyPoll = window.setInterval(() => {
          if (syncStatus() && tile.readyPoll !== null) {
            window.clearInterval(tile.readyPoll);
            tile.readyPoll = null;
          }
        }, 120) as unknown as number;
      }
    });
    return () => {
      tile.cancelled = true;
      if (tile.readyPoll !== null) {
        window.clearInterval(tile.readyPoll);
      }
      tile.handle?.release();
      if (tile.canvas && tile.canvas.parentElement === host) {
        tile.canvas.remove();
      }
    };
  }, [enabled, entry.id, entry.file]);

  return { enabled, hostRef };
}
