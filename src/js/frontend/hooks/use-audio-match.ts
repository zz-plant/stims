/**
 * Audio-match suggestion: once a non-demo source is audible, sample its
 * spectrum profile, run one vector search and offer the top catalog match
 * after the opening title card. Owns the retry schedule, abort cleanup and
 * the catalog-name lookup so App.tsx only renders the toast.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildAudioProfile,
  pickAudioMatch,
  searchByAudioProfile,
} from '../../core/services/audio-matcher.ts';
import { splitPresetDisplay } from '../../milkdrop/preset-credit.ts';
import type { PresetCatalogEntry } from '../contracts.ts';
import type { EngineSnapshot } from '../engine/engine-snapshot.ts';
import { getAudioBands } from '../engine-audio-energy-store.ts';
import { useLatestRef } from './use-latest-ref.ts';

/**
 * The one "is there real audio" cutoff for getAudioEnergy()/rms readings,
 * shared by the audio-match search and the quiet-audio coaching nudge in
 * App.tsx. Matches audio-matcher.ts's internal beatIntensity gate.
 */
export const QUIET_AUDIO_RMS_THRESHOLD = 0.04;

// When a source starts, the stage introduces itself: the preset's title
// card, then the first-play hint. These are the earliest moments the next
// notice may take the screen, so nothing piles onto that introduction.
const AUDIO_MATCH_EARLIEST_MS = 12_000;

// Front-loaded schedule, not a flat interval: most sources go audible within
// a second or two, so polling fast early catches the common case while a flat
// interval makes every listener wait for the slow tail.
const AUDIO_MATCH_RETRY_SCHEDULE_MS = [400, 400, 800, 800, 1200, 1600, 2000];

export type AudioMatch = {
  presetId: string;
  score: number;
};

export type NamedAudioMatch = AudioMatch & {
  name: string;
  byline: string | null;
};

export function useAudioMatch({
  engineSnapshot,
  catalog,
  aiPlays = false,
}: {
  engineSnapshot: EngineSnapshot | null;
  catalog: PresetCatalogEntry[];
  /** The visitor's AI has the stage: it picks the presets, and the offer
   * would cover the questions it asks. */
  aiPlays?: boolean;
}): {
  audioMatchWithName: NamedAudioMatch | null;
  dismissAudioMatch: () => void;
} {
  const [audioMatch, setAudioMatch] = useState<AudioMatch | null>(null);
  const engineSnapshotRef = useLatestRef(engineSnapshot);
  const catalogRef = useLatestRef(catalog);

  // The match usually lands while only the 20 KB starter catalog is loaded,
  // so the title is resolved at render time against whatever catalog is
  // current: the toast re-labels itself when the full catalog arrives
  // instead of freezing the raw id it was born with.
  // Split like every other title surface: a raw catalog title is the whole
  // credit chain ("suksma - fiShbRaiN - white sceam firefly - …"), and as a
  // one-line suggestion it ran to two lines on a desktop and nine on a phone.
  const audioMatchWithName = useMemo(() => {
    if (!audioMatch) return null;
    const preset = catalog.find((entry) => entry.id === audioMatch.presetId);
    const display = preset
      ? splitPresetDisplay(preset.title, preset.author)
      : { title: audioMatch.presetId.replace(/-/g, ' '), byline: null };
    return {
      ...audioMatch,
      name: display.title,
      byline: display.byline,
    };
  }, [audioMatch, catalog]);

  // Eager match on source start: sampling once at t=0 almost always reads
  // silence (the stream hasn't produced audio yet), so poll until the signal
  // is audible, then run one vector search and offer the top match. One
  // search per source start keeps the Vectorize endpoint cold-path cheap.
  // Total worst case is ~8.4s, matching QUIET_AUDIO_RMS_THRESHOLD (the same
  // "is there real audio" cutoff the quiet-audio coaching nudge uses, so the
  // two features agree on what counts as silence).
  useEffect(() => {
    // Not for demo audio: "suggested for this audio" about the app's own
    // synth loop says nothing about the visitor's music, and on a first
    // visit it offered a different preset two seconds into the one they had
    // just been shown.
    if (
      aiPlays ||
      !engineSnapshot?.audioActive ||
      engineSnapshot.audioSource === 'demo'
    ) {
      setAudioMatch(null);
      return;
    }
    const controller = new AbortController();
    const startedAt = performance.now();
    let attempts = 0;
    let retryTimer: number | null = null;
    let revealTimer: number | null = null;

    const tryMatch = () => {
      if (controller.signal.aborted) return;
      const audioEnergy = engineSnapshotRef.current?.audioEnergy;
      // Real bands, not the fabricated 0.6/0.3/0.1 split of a lone scalar:
      // the store carries the engine's per-frame balance, and without it a
      // bassy track and a bright one at equal loudness matched identically.
      const bands = getAudioBands();
      const profile = buildAudioProfile({
        audioEnergy,
        fftBands: [bands.bass, bands.mid, bands.treble],
      });
      if (profile.rms < QUIET_AUDIO_RMS_THRESHOLD) {
        if (attempts < AUDIO_MATCH_RETRY_SCHEDULE_MS.length) {
          retryTimer = window.setTimeout(
            tryMatch,
            AUDIO_MATCH_RETRY_SCHEDULE_MS[attempts],
          );
        }
        attempts += 1;
        return;
      }
      void searchByAudioProfile(profile, controller.signal).then((results) => {
        if (controller.signal.aborted) return;
        const match = pickAudioMatch(
          results,
          (presetId) =>
            catalogRef.current.find((entry) => entry.id === presetId)
              ?.curatedRank,
        );
        if (!match) return;
        // The search is eager so the answer is ready; the offer waits until
        // the opening title card and first hint have had the screen.
        revealTimer = window.setTimeout(
          () => setAudioMatch({ presetId: match.presetId, score: match.score }),
          Math.max(0, startedAt + AUDIO_MATCH_EARLIEST_MS - performance.now()),
        );
      });
    };

    tryMatch();

    return () => {
      controller.abort();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (revealTimer !== null) window.clearTimeout(revealTimer);
    };
  }, [aiPlays, engineSnapshot?.audioActive, engineSnapshot?.audioSource]);

  const dismissAudioMatch = useCallback(() => setAudioMatch(null), []);

  return { audioMatchWithName, dismissAudioMatch };
}
