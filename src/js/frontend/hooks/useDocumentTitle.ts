import { useEffect } from 'react';
import type { PanelState } from '../contracts.ts';
import { getPanelTitle } from '../panel-registry.ts';

// The edge writes each page's own <title>: the landing's, a preset's name and
// author, a hub's collection. Replacing it with a bare "Stims" once the shell
// booted gave every client-rendered page the same title, in the tab and in a
// rendered search result. Keep it while the visitor is still on the page it
// was written for and nothing on the stage has a name of its own. The page is
// the path and the preset; panels and flags come and go in the query string
// without leaving it, and the URL catches up with a closed panel only after
// this effect has run.
let served: { title: string; address: string } | null = null;

const currentAddress = () =>
  `${window.location.pathname}?preset=${new URLSearchParams(window.location.search).get('preset') ?? ''}`;

function servedTitleHere(): string | null {
  if (!served) {
    served = { title: document.title.trim(), address: currentAddress() };
  }
  return served.title && served.address === currentAddress()
    ? served.title
    : null;
}

export function resetServedDocumentTitleForTests() {
  served = null;
}

export function useDocumentTitle({
  loadingPreset,
  selectedPresetTitle,
  panel,
  liveMode,
  engineReady,
}: {
  loadingPreset: boolean;
  selectedPresetTitle: string | null;
  panel: PanelState;
  liveMode: boolean;
  engineReady: boolean;
}) {
  useEffect(() => {
    // Read before any branch writes, so the first run records the edge's title.
    const servedTitle = servedTitleHere();
    let title = 'Stims';
    if (loadingPreset) {
      title = `Loading… · ${title}`;
    } else if (selectedPresetTitle && liveMode) {
      title = `${selectedPresetTitle} · ${title}`;
    } else if (panel) {
      // The panel registry is the one place panels are named. This used to be
      // a second, shorter mapping that fell through to "Inspector" for
      // anything it didn't list, which was wrong for refine/finder/synthesize/
      // capture the moment they became linkable.
      title = `${getPanelTitle(panel)} · ${title}`;
    } else if (liveMode) {
      title = `Now Playing · ${title}`;
    } else if (servedTitle) {
      title = servedTitle;
    } else if (!engineReady) {
      title = `Loading… · ${title}`;
    }
    document.title = title;
  }, [loadingPreset, selectedPresetTitle, panel, liveMode, engineReady]);
}
