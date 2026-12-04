/**
 * The dock and command palette's door to the two stage overlays: the canvas
 * inspector (canvas-inspector.ts) and the variable watch HUD
 * (watcher-hud.ts). Each module loads on its first toggle.
 *
 * The inspector compiles the playing preset for its dataflow, so a static
 * import put the whole compiler and shader analysis on every visitor's boot
 * path, ahead of the landing, for a tool few people open. An overlay cannot be
 * on before its module has loaded, so the `is…Active` reads answer false
 * without importing anything.
 */
import type { CanvasInspectorHooks } from './canvas-inspector.ts';

type InspectorModule = typeof import('./canvas-inspector.ts');
type WatcherModule = typeof import('./watcher-hud.ts');

let inspectorModule: InspectorModule | null = null;
let watcherModule: WatcherModule | null = null;

export function isCanvasInspectorActive(): boolean {
  return inspectorModule?.isCanvasInspectorActive() ?? false;
}

/** Resolves with whether the inspector is on after the toggle. */
export async function toggleCanvasInspectorForSource(
  stage: HTMLElement | null,
  source: string | null | undefined,
  presetId: string | null | undefined,
  hooks: CanvasInspectorHooks = {},
): Promise<boolean> {
  inspectorModule ??= await import('./canvas-inspector.ts');
  return inspectorModule.toggleCanvasInspectorForSource(
    stage,
    source,
    presetId,
    hooks,
  );
}

export function isWatchHudActive(): boolean {
  return watcherModule?.isWatchHudActive() ?? false;
}

/** Resolves with whether the HUD is on after the toggle. */
export async function toggleWatcherHud(
  stage: HTMLElement | null,
): Promise<boolean> {
  watcherModule ??= await import('./watcher-hud.ts');
  return watcherModule.toggleWatcherHud(stage);
}
