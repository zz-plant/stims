import { useSyncExternalStore } from 'react';
import { subscribeToAccessibilityPreference } from '../core/accessibility-preferences.ts';

/**
 * Whether Browse lists the presets Reduce flashing hides, while the setting,
 * and so the live dimming, stays on.
 *
 * Module scope, because picking a preset closes Browse and unmounts it, and
 * the list should not change behind someone comparing two of these presets.
 * Not saved: a new visit starts with them hidden. Turning Reduce flashing off
 * also clears it, so turning the setting back on hides them again.
 */
let shown = false;
let stopWatching: (() => void) | null = null;
const listeners = new Set<() => void>();

export function setFlashingPresetsShown(next: boolean): void {
  if (next === shown) return;
  shown = next;
  stopWatching?.();
  stopWatching = next
    ? subscribeToAccessibilityPreference((preference) => {
        if (!preference.reduceFlashing) setFlashingPresetsShown(false);
      })
    : null;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFlashingPresetsShown(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => false,
  );
}
