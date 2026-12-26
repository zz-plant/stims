/**
 * Pre-emptive gate for presets the catalog measured at high or medium flash
 * risk, when Reduce flashing is on. It pauses the stage before the first
 * frame can flash and offers the protected path or a calm preset, instead of
 * starting on a pre-clamped stage that can read as black.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getActiveAccessibilityPreference,
  subscribeToAccessibilityPreference,
} from '../core/accessibility-preferences.ts';
import { isSafeForStream } from '../core/sensory-profile.ts';
import { useEngineSnapshot } from './engine-context.tsx';
import { useLatestRef } from './hooks/use-latest-ref.ts';
import { ShellDialog } from './ui/ShellDialog.tsx';
import { useWorkspace } from './workspace-context.tsx';

const acknowledged = new Set<string>();

export function FlashRiskGate() {
  const { engine, ui } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  const [acknowledgedId, setAcknowledgedId] = useState<string | null>(null);
  const pausedByGate = useRef(false);
  const playbackPausedRef = useLatestRef(
    engineSnapshot?.playbackPaused ?? false,
  );
  const reduceFlashing = useSyncExternalStore(
    subscribeToAccessibilityPreference,
    () => getActiveAccessibilityPreference().reduceFlashing,
    () => false,
  );
  const activeId =
    engineSnapshot?.activePresetId ?? ui.routeState.presetId ?? null;
  const entry = activeId
    ? engine.catalog.find((candidate) => candidate.id === activeId)
    : undefined;
  const risk = entry?.sensoryProfile?.flashRiskLevel;
  // High is the WCAG-exceeding band; medium sits below the threshold and is
  // left to the live governor so Next/autoplay never stops for a dialog.
  const gated =
    reduceFlashing &&
    !ui.routeState.agentMode &&
    activeId !== null &&
    acknowledgedId !== activeId &&
    !acknowledged.has(activeId) &&
    risk === 'high';

  useEffect(() => {
    if (!gated) return;
    if (!playbackPausedRef.current) {
      pausedByGate.current = engine.setPlaybackPaused(true);
    }
    return () => {
      if (pausedByGate.current) {
        engine.setPlaybackPaused(false);
        pausedByGate.current = false;
      }
    };
  }, [gated, engine]);

  if (!gated || !activeId) return null;

  const acknowledge = () => {
    acknowledged.add(activeId);
    setAcknowledgedId(activeId);
  };

  const pickCalm = () => {
    const calm = engine.catalog.find(
      (candidate) =>
        candidate.id !== activeId && isSafeForStream(candidate.sensoryProfile),
    );
    if (!calm) return;
    acknowledge();
    engine.handlePresetSelection(calm.id);
  };

  return (
    <ShellDialog
      open
      onClose={acknowledge}
      label="This preset is rated for flashing"
      closeLabel="Close flashing warning"
      heading={<h2>This preset is rated for flashing</h2>}
      size="compact"
    >
      <p className="stims-shell__meta-copy">
        This preset was measured above the flash threshold. Reduce flashing is
        on, so Stims will dim or calm it while it plays.
      </p>
      <div className="stims-shell__refine-actions">
        <button type="button" className="cta-button" onClick={acknowledge}>
          Play protected
        </button>
        <button type="button" className="cta-button ghost" onClick={pickCalm}>
          Pick a calm preset
        </button>
      </div>
    </ShellDialog>
  );
}
