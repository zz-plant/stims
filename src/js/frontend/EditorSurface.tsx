import { useEffect, useRef, useState } from 'react';
// Editor styles ship with this lazy chunk so visitors who never open the
// editor don't pay for them at startup.
import '../../css/editor-panel.css';
import { noteGrowthEvent } from '../core/services/preset-telemetry.ts';
import type { MilkdropEditorSessionState } from '../milkdrop/types.ts';
import { EditorDescribeChange } from './EditorDescribeChange.tsx';
import { EditorShareOffer } from './EditorShareOffer.tsx';
import { subscribeEditorReveal, takeEditorReveal } from './editor-reveal.ts';
import { useEngineSnapshot } from './engine-context.tsx';
import { FirstEditGuide } from './FirstEditGuide.tsx';
import {
  noteFirstCodeEditAppliedOnce,
  noteFirstTuneEditAppliedOnce,
} from './first-edit.ts';
import { useLatestRef } from './hooks/use-latest-ref.ts';
import { RepositorySupport } from './RepositorySupport.tsx';
import { copyRemixLinkAction } from './workspace-actions.ts';
import { useWorkspace } from './workspace-context.tsx';

/**
 * Workspace surface that hosts the MilkDrop editor overlay panel.
 *
 * The overlay's `EditorPanel` class (src/js/milkdrop/overlay/) owns the
 * CodeMirror IDE; this component is the React shell that mounts it into the
 * workspace, wires it to engine/session state, and renders the first-edit
 * guide and repository support around it. Named "surface" after
 * PerformSurface — the name EditorPanel belongs to the engine class.
 */
// Module scope: an `import()` inside the component, even in an effect, makes
// React Compiler skip the whole component (#1540).
const loadEditorPanel = () => import('../milkdrop/overlay/editor-panel.ts');

/**
 * Selects the line Edit code asked for, or says the preset never sets it
 * rather than opening on an unrelated line.
 */
function revealOrSay(
  panel: { revealControl: (control: string) => boolean },
  control: string,
  announce: (message: string) => void,
) {
  if (!panel.revealControl(control)) {
    announce(`This preset never sets ${control} in its code.`);
  }
}

export function EditorSurface() {
  const [shared, setShared] = useState(false);
  const [loadFailure, setLoadFailure] = useState<Error | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<{
    dispose: () => void;
    setSessionState: (state: MilkdropEditorSessionState) => void;
    setStageFrozen: (frozen: boolean) => void;
    revealControl: (control: string) => boolean;
    element: HTMLElement;
  } | null>(null);
  const { engine, ui } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  // Space and the dock hold the stage too; keep Inspect's Freeze truthful.
  // Declared before the mount effect, which reads it once the panel exists.
  const playbackPaused = engineSnapshot?.playbackPaused ?? false;
  const playbackPausedRef = useLatestRef(playbackPaused);

  const engineRef = useLatestRef(engine);

  const handleImportRef = useLatestRef(ui.handleImport);

  const uiRef = useLatestRef(ui);

  const sessionState = engineSnapshot?.sessionState ?? null;
  const backend = engineSnapshot?.backend ?? null;
  // Same read-through-a-ref contract as sessionStateRef: this callback is
  // handed to the panel once, on mount, and the panel re-reads it on every
  // paint, so the Textures pane's per-backend notes track backend switches.
  const backendRef = useLatestRef(backend);
  // The panel is code-split, so it appends itself a tick or two after this
  // component renders. Session state only changes identity when a compile
  // commits, so by mount time the state that opened the editor will never be
  // re-delivered — without this ref the editor opens on an empty document and
  // stays that way until the first keystroke.
  const sessionStateRef = useLatestRef(sessionState);

  // Reads the session through refs rather than closing over the render's
  // values: the panel gets this once, on mount, and a captured source would
  // freeze at whatever was on screen then.
  const copyShareLink = () => {
    const activeId = sessionStateRef.current?.activeCompiled?.source.id ?? null;
    const entry = engineRef.current.catalog.find(
      (candidate) => candidate.id === activeId,
    );
    void copyRemixLinkAction({
      source: sessionStateRef.current?.source ?? '',
      dirty: sessionStateRef.current?.dirty ?? false,
      // Bundled presets are the ones anyone can load by id.
      local: Boolean(entry && !entry.bundledFile),
      title: entry?.title,
      // A remixed draft keeps crediting the preset it came from when
      // the link is shared (see url-state.ts's lineage contract).
      derivedFrom: entry?.derivedFrom,
      announce: (message) => uiRef.current.setStatusMessage(message),
      onSuccess: () => setShared(true),
    });
  };
  const copyShareLinkRef = useLatestRef(copyShareLink);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    noteGrowthEvent('editor-opened');

    // An AbortController, not a reassigned `let`: React Compiler bails on a
    // local reassigned from a callback that runs after render (#1540).
    const unmounted = new AbortController();

    loadEditorPanel().then(({ EditorPanel }) => {
      if (unmounted.signal.aborted) return;

      const panel = new EditorPanel({
        onEditorSourceChange: (source: string) => {
          engineRef.current.updateEditorSource(source);
        },
        // The funnel's first-edit step, finer-grained than the guide's frozen
        // button event: the first code edit the visitor typed, and the first
        // Tune control they committed. Each notes itself once per page load
        // (see first-edit.ts), so this wiring only reports the moment.
        onUserCodeEditApplied: () => noteFirstCodeEditAppliedOnce(),
        onTuneControlCommit: () => noteFirstTuneEditAppliedOnce(),
        onLiveFieldChange: (key: string, value: number) => {
          engineRef.current.updateFieldLive(key, value);
        },
        // The Links pane's switches: which audio links are off in the
        // running preset. Null while no engine is mounted.
        onAudioCutsChange: (cuts) => engineRef.current.setAudioCuts(cuts),
        onSetStageFrozen: (frozen: boolean) =>
          engineRef.current.setPlaybackPaused(frozen),
        onStepFrame: () => engineRef.current.stepPlaybackFrame(),
        getOriginalSource: () =>
          Promise.resolve(engineRef.current.getOriginalPresetSource()),
        getActiveBackend: () => backendRef.current,
        onExport: () => {
          engineRef.current.exportPreset();
        },
        onDuplicatePreset: () => {
          void engineRef.current.duplicatePreset();
        },
        onDeletePreset: () => {
          void engineRef.current.deleteActivePreset();
        },
        // Was a no-op, which made the panel's Import button dead UI.
        onRequestImport: () => {
          importInputRef.current?.click();
        },
        onCopyShareLink: () => copyShareLinkRef.current(),
      });
      panelRef.current = panel;
      host.appendChild(panel.element);
      if (sessionStateRef.current) {
        panel.setSessionState(sessionStateRef.current);
      }
      panel.setStageFrozen(playbackPausedRef.current);
      // An Edit code request from the canvas inspector opened this editor.
      const control = takeEditorReveal();
      if (control) {
        revealOrSay(panel, control, (message) =>
          uiRef.current.setStatusMessage(message),
        );
      }
    }, setLoadFailure);

    return () => {
      unmounted.abort();
      panelRef.current?.dispose();
      panelRef.current = null;
    };
  }, []);

  // A request that arrives with the editor already open.
  useEffect(
    () =>
      subscribeEditorReveal(() => {
        const panel = panelRef.current;
        if (!panel) return;
        const control = takeEditorReveal();
        if (control) {
          revealOrSay(panel, control, (message) =>
            uiRef.current.setStatusMessage(message),
          );
        }
      }),
    [],
  );

  useEffect(() => {
    if (sessionState && panelRef.current) {
      panelRef.current.setSessionState(sessionState);
    }
  }, [sessionState]);

  useEffect(() => {
    panelRef.current?.setStageFrozen(playbackPaused);
  }, [playbackPaused]);

  // The surface around the editor is no use without it. PanelLoadBoundary
  // says so and offers the reload.
  if (loadFailure) throw loadFailure;

  return (
    <>
      {shared ? <RepositorySupport /> : null}
      {/* The panel appends itself after these children. The guide lives in
          the host so that, on a viewport too short for the code's minimum
          height, it scrolls away with the panel instead of staying pinned
          above it. */}
      <div
        ref={hostRef}
        className="stims-shell__editor-host"
        data-telemetry-surface="editor"
      >
        <EditorShareOffer
          session={sessionState}
          shared={shared}
          onCopyLink={copyShareLink}
        />
        <details className="ctl-disclosure">
          <summary>Try an edit</summary>
          <EditorDescribeChange
            key={`describe-${engineSnapshot?.activePresetId}`}
            source={sessionState?.source ?? ''}
            onChange={(source) => engine.updateEditorSource(source)}
          />
          <FirstEditGuide
            key={engineSnapshot?.activePresetId}
            source={sessionState?.source ?? ''}
            warpShader={sessionState?.latestCompiled?.ir.shaderText.warp}
            onChange={(source) => engine.updateEditorSource(source)}
          />
        </details>
        <input
          ref={importInputRef}
          type="file"
          accept=".milk,.zip,text/plain,application/zip"
          multiple
          hidden
          aria-label="Import preset files or a .zip pack"
          onChange={(event) => {
            void handleImportRef.current(event.target.files);
            event.target.value = '';
          }}
        />
      </div>
    </>
  );
}
