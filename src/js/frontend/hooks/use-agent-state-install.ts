/**
 * The machine-readable surface for automation: `window.__stims_agent`
 * (snapshot, status log, run-palette-action-by-id) and a selector-waitable
 * `data-engine-state` attribute on <body>.
 *
 * Moved out of the app shell unchanged. Everything it reads goes through
 * latest-value refs, so the global installs exactly once; re-installing on
 * each snapshot tore the bridge's listeners down mid-session.
 */
import { type RefObject, useCallback, useEffect, useRef } from 'react';
import { resolvePresetId } from '../../milkdrop/preset-id-resolution.ts';
import { getAgentTelemetry, toAgentEditorState } from '../agent-bridge.ts';
import {
  type AgentCoreSnapshot,
  installAgentStateGlobal,
} from '../agent-state.ts';
import { appCommands } from '../app-commands.ts';
import type { CommandSystem } from '../command-registry.ts';
import type { EngineSnapshot } from '../engine/engine-snapshot.ts';
import { getAudioEnergy } from '../engine-audio-energy-store.ts';
import type { EngineContextValue } from '../engine-context.tsx';
import { pinTarget, unpinTarget } from '../perform-pins.ts';
import { registerWebMcpTools } from '../webmcp-tools.ts';
import type { WorkspaceContextValue } from '../workspace-context.tsx';
import { findActivePresetEntry } from '../workspace-helpers.ts';

/**
 * Read at call time through the ref. Naming the field in the install effect
 * would make it a dependency, and reinstalling the global on every tempo
 * change tears down the listeners an automation client is holding.
 */
function readTempoBpm(ref: RefObject<EngineSnapshot | null>): number | null {
  return ref.current?.tempoBpm ?? null;
}

export function useAgentStateInstall({
  commands = appCommands,
  engineSnapshotRef,
  engineBridgeRef,
  uiRef,
  liveMode,
  engineReady,
}: {
  /** Where the palette's commands are registered; run() dispatches here. */
  commands?: CommandSystem;
  engineSnapshotRef: RefObject<EngineSnapshot | null>;
  engineBridgeRef: RefObject<EngineContextValue>;
  uiRef: RefObject<WorkspaceContextValue>;
  liveMode: boolean;
  engineReady: boolean;
}) {
  const liveModeRef = useRef(liveMode);
  liveModeRef.current = liveMode;
  const engineReadyRef = useRef(engineReady);
  engineReadyRef.current = engineReady;
  const buildAgentCoreSnapshot = useCallback((): AgentCoreSnapshot => {
    const snap = engineSnapshotRef.current;
    const live = liveModeRef.current;
    const ready = engineReadyRef.current;
    // The entry for the preset on stage, not the route's selection: the
    // route trails the engine on a ?preset= arrival and after a Remix, and
    // reading the title from the selection named one preset next to
    // another's id.
    const activeEntry = findActivePresetEntry(snap?.activePresetId, {
      selectedPreset: engineBridgeRef.current.selectedPreset,
      catalog: engineBridgeRef.current.catalog,
      favoritePresets: engineBridgeRef.current.favoritePresets,
    });
    return {
      engineState: live ? 'live' : ready ? 'ready' : 'booting',
      engineReady: ready,
      liveMode: live,
      backend: snap?.backend ?? null,
      panel: uiRef.current.routeState.panel ?? null,
      presetId: snap?.activePresetId ?? null,
      presetTitle: activeEntry?.title ?? null,
      presetAuthor: activeEntry?.author ?? null,
      catalogSize: snap?.catalogEntries.length ?? 0,
      audioSource: snap?.audioSource ?? null,
      playbackPaused: snap?.playbackPaused ?? false,
      audioEnergy: getAudioEnergy(),
      autoplay: snap?.autoplay ?? null,
      transition: {
        mode: snap?.transitionMode ?? null,
        blendDuration: snap?.blendDuration ?? null,
      },
      shaderExecution: snap?.shaderExecution ?? null,
      appliedShaderExecution: snap?.appliedShaderExecution ?? null,
    };
  }, [
    engineSnapshotRef.current,
    uiRef.current.routeState.panel,
    engineBridgeRef.current.selectedPreset,
    engineBridgeRef.current.catalog,
    engineBridgeRef.current.favoritePresets,
  ]);

  useEffect(() => {
    return installAgentStateGlobal({
      commands,
      getSnapshot: buildAgentCoreSnapshot,
      getTelemetry: getAgentTelemetry,
      selectPreset: (presetId) =>
        engineBridgeRef.current.handlePresetSelection(presetId),
      // Same resolver and catalog the route sync uses, so the agent verb
      // accepts exactly the ids the app would (aliases, slugs) and no others.
      resolvePresetId: (candidate) =>
        resolvePresetId(
          engineSnapshotRef.current?.catalogEntries ?? [],
          candidate,
        ),
      getPresetIds: () =>
        (engineSnapshotRef.current?.catalogEntries ?? []).map(
          (entry) => entry.id,
        ),
      setField: (key, value) =>
        engineBridgeRef.current.updateFieldLive(key, value),
      getEditorSource: () =>
        engineBridgeRef.current.getEditorSessionState()?.source ?? null,
      // The awaited twin of the editor's own commit (updateEditorSource):
      // both hand the text to the editor session, whose change the runtime
      // turns into a draft save, so an agent edit is saved like a typed one.
      applyEditorSource: async (source) => {
        const state =
          await engineBridgeRef.current.applyEditorSourceAwaited(source);
        return state ? toAgentEditorState(state) : null;
      },
      setCrossfade: (position) =>
        engineBridgeRef.current.setCrossfade(position),
      pinParameter: (field) => pinTarget(field),
      unpinParameter: (field) => unpinTarget(field),
      getStageCanvas: () =>
        uiRef.current.stageRef.current?.querySelector('canvas') ?? null,
      getTempoBpm: () => readTempoBpm(engineSnapshotRef),
    });
  }, [
    buildAgentCoreSnapshot,
    engineBridgeRef.current.setCrossfade,
    commands,
    engineBridgeRef.current.updateFieldLive,
    uiRef.current.stageRef.current?.querySelector,
    engineSnapshotRef,
    engineBridgeRef.current.handlePresetSelection,
    engineBridgeRef.current.getEditorSessionState,
    engineBridgeRef.current.applyEditorSourceAwaited,
  ]);

  // WebMCP tools go up once, at mount, so an in-browser agent finds them on
  // page load. They read the agent global and the catalog when called, which
  // is why nothing here depends on the snapshot.
  useEffect(() => {
    const controller = new AbortController();
    registerWebMcpTools(
      {
        getAgent: () => window.__stims_agent,
        getCatalog: () => engineBridgeRef.current.catalog,
        presetUrl: (presetId) =>
          new URL(
            `/?preset=${encodeURIComponent(presetId)}`,
            window.location.origin,
          ).href,
      },
      controller.signal,
    );
    return () => controller.abort();
  }, [engineBridgeRef]);

  useEffect(() => {
    document.body.dataset.engineState = liveMode
      ? 'live'
      : engineReady
        ? 'ready'
        : 'booting';
  }, [liveMode, engineReady]);

  // The shell also emits a commit notification with this snapshot.
  return buildAgentCoreSnapshot;
}
