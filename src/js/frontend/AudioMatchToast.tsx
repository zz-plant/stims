import { useEffect, useRef, useState } from 'react';
import '../../css/shell/audio-match-toast.css';
import { UiIcon } from './UiIcon.tsx';
import { IconButton } from './ui/IconButton.tsx';

// Modest bump from an earlier, uncommented 6000: this is the passive-glance
// budget once a match has already appeared (hover/focus pauses it, so this
// only matters when the toast is ignored), not the search time behind it —
// the search itself can still take a few seconds even with the front-loaded
// polling schedule in App.tsx, so a slightly longer dwell gives a user who
// glances back after the toast finally showed up more room to catch it.
const AUTO_DISMISS_MS = 8000;

export function AudioMatchToast({
  match,
  onSelect,
  onDismiss,
}: {
  match: { presetId: string; name: string; byline?: string | null } | null;
  onSelect: (presetId: string) => void;
  onDismiss: () => void;
}) {
  // The dismiss timer pauses while the toast is hovered or holds focus — a
  // fixed 6s deadline expires before a keyboard user can Tab to the action.
  const [held, setHeld] = useState(false);
  const onDismissRef = useRef(onDismiss);
  // Updated in an effect rather than during render: React Compiler skips
  // any function that writes a ref during render, and the only reader is
  // the timer callback below, which fires seconds after commit — long
  // after this effect has synced the latest callback.
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  // Keyed on the preset, not the match object: the label is re-derived when
  // the catalog fills in, and a re-derived object must not restart the clock.
  const matchPresetId = match?.presetId ?? null;
  useEffect(() => {
    if (matchPresetId === null || held) return;
    const timer = window.setTimeout(
      () => onDismissRef.current(),
      AUTO_DISMISS_MS,
    );
    return () => window.clearTimeout(timer);
  }, [matchPresetId, held]);

  if (!match) return null;

  return (
    <div
      className="stims-shell__audio-match"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHeld(false);
        }
      }}
    >
      {/* No percentage: the score is embedding similarity between a
          three-clause description of the audio ("vibrant red-centered
          palette, dense edges, high motion") and a preset's description.
          Dozens of presets tie near 1.0 on the same clauses, so "100%
          match" claimed a precision the search does not have. */}
      <button
        type="button"
        className="stims-shell__audio-match-action"
        // The visible title can be clipped to one line; hovering shows it
        // whole.
        title={match.name}
        onClick={() => onSelect(match.presetId)}
      >
        <span className="stims-shell__audio-match-title">{match.name}</span>
        {/* Why this name appeared, said once under it rather than as a
            label over it: the maker, then the reason. */}
        <span className="stims-shell__audio-match-byline">
          {match.byline
            ? `${match.byline} · suggested for this audio`
            : 'Suggested for this audio'}
        </span>
      </button>
      {/* The timer pauses while the toast is hovered or focused, so a
          keyboard user who Tabs in to read it has no other way to send it
          off. */}
      <IconButton
        className="stims-shell__audio-match-close"
        onClick={onDismiss}
        label="Dismiss suggestion"
        hintAlign="end"
      >
        <UiIcon name="close" className="stims-icon-slot stims-icon-slot--sm" />
      </IconButton>
    </div>
  );
}
