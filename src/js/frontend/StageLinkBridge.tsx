/**
 * Glue between the AI link and this workspace. Mounted once inside the
 * workspace providers: gives the link something to play on, opens the card
 * for a `?ai=1` visit, and clears moved controls when the preset changes.
 */
import { getFieldOverwriteKind } from 'milkdrop-toolchain/src/formatter.ts';
import { useEffect, useRef } from 'react';
import { getActiveAccessibilityPreference } from '../core/accessibility-preferences.ts';
import { isPresetLocked, setShowRunning } from '../core/preset-lock.ts';
import { parseURLParams } from '../core/url-params.ts';
import { splitPresetDisplay } from '../milkdrop/preset-credit.ts';
import { isAgentControlPaused } from './agent-activity.ts';
import { getLastCommittedCore, waitForCommittedCore } from './agent-state.ts';
import {
  disposeActiveFileAudio,
  getActiveFileAudioName,
} from './file-audio.ts';
import { useLatestRef } from './hooks/use-latest-ref.ts';
import { StageLinkCard } from './StageLinkCard.tsx';
import { StageWords } from './StageWords.tsx';
import { createMusicPlayer } from './stage-link/music-player.ts';
import { StagePerformer } from './stage-link/performer.ts';
import {
  checkStageLink,
  getStageLinkState,
  noteLinkAction,
  noteLinkShow,
  offerStageLink,
  setLinkPerformer,
} from './stage-link/session.ts';
import { useEngineSnapshot, useWorkspace } from './workspace-context.tsx';

export function StageLinkBridge() {
  const { engine, ui } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  const engineRef = useLatestRef(engine);
  const uiRef = useLatestRef(ui);
  const snapshotRef = useLatestRef(engineSnapshot);
  const performerRef = useRef<StagePerformer | null>(null);

  useEffect(() => {
    const performer = new StagePerformer({
      view: () => {
        const core = getLastCommittedCore();
        return {
          presetId: snapshotRef.current?.activePresetId ?? null,
          live: core?.liveMode ?? false,
          picturePaused: core?.playbackPaused ?? false,
          reduceFlashing: getActiveAccessibilityPreference().reduceFlashing,
          visible: document.visibilityState === 'visible',
          keepsPreset: isPresetLocked(),
          hasSound: snapshotRef.current?.audioSource != null,
        };
      },
      preset: (id) =>
        engineRef.current.catalog.find((entry) => entry.id === id) ?? null,
      showPreset: (id) => void engineRef.current.handlePlayPreset(id),
      presetShown: async (id, timeoutMs) =>
        (await waitForCommittedCore(
          (core) => core.presetId === id,
          timeoutMs,
        )) !== null,
      writeField: (field, value) =>
        engineRef.current.updateFieldLive(field, value),
      readField: (field) => engineRef.current.getBaseFieldLive(field),
      setsItself: (field) => {
        const source = engineRef.current.getEditorSessionState()?.source;
        return source
          ? getFieldOverwriteKind(source, field) === 'absolute'
          : false;
      },
      listenTo: async (stream) => {
        // Two tunes at once is not a duet.
        disposeActiveFileAudio();
        const route = {
          ...uiRef.current.routeState,
          audioSource: 'file' as const,
        };
        uiRef.current.commitRoute(route);
        await engineRef.current.startAudioSource({
          source: 'file',
          stream,
          launchState: route,
        });
      },
      stillListening: () =>
        snapshotRef.current?.audioSource === 'file' &&
        getActiveFileAudioName() === null,
      createPlayer: createMusicPlayer,
      isPaused: () => getStageLinkState().paused || isAgentControlPaused(),
      announce: noteLinkAction,
      showChanged: (show) => {
        setShowRunning(show?.state === 'playing');
        noteLinkShow(show);
      },
    });
    performerRef.current = performer;
    setLinkPerformer(performer);
    // A call or a locked phone can take the sound away again; the next tap
    // anywhere brings it back.
    const wake = () => performer.wake();
    window.addEventListener('pointerdown', wake);
    const comeBack = () => {
      if (document.visibilityState === 'visible') checkStageLink();
    };
    document.addEventListener('visibilitychange', comeBack);
    return () => {
      document.removeEventListener('visibilitychange', comeBack);
      window.removeEventListener('pointerdown', wake);
      setLinkPerformer(null);
      performer.dispose();
    };
  }, []);

  const presetId = engineSnapshot?.activePresetId ?? null;
  useEffect(() => {
    performerRef.current?.presetChanged(presetId);
  }, [presetId]);

  useEffect(() => {
    if (parseURLParams().flags.offerAi) offerStageLink();
  }, []);

  const shown =
    engine.selectedPreset?.id === presetId ? engine.selectedPreset : null;
  const picture = shown
    ? splitPresetDisplay(shown.title || shown.id, shown.author)
    : null;
  return (
    <>
      <StageWords />
      <StageLinkCard picture={picture} />
    </>
  );
}
