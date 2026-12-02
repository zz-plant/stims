import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PanelState } from '../../src/js/frontend/contracts.ts';
import {
  resetServedDocumentTitleForTests,
  useDocumentTitle,
} from '../../src/js/frontend/hooks/useDocumentTitle.ts';

/**
 * The edge writes a page's own <title> (a preset's name, a hub's collection,
 * the landing's). The shell used to replace it with a bare "Stims" as soon as
 * it booted, so every client-rendered page shared one title.
 */

type TitleState = {
  loadingPreset: boolean;
  selectedPresetTitle: string | null;
  panel: PanelState;
  liveMode: boolean;
  engineReady: boolean;
};

const idle: TitleState = {
  loadingPreset: false,
  selectedPresetTitle: null,
  panel: null,
  liveMode: false,
  engineReady: true,
};

function Title(props: TitleState) {
  useDocumentTitle(props);
  return null;
}

let root: Root | null = null;
let container: HTMLElement | null = null;
const startUrl = window.location.href;

function setUrl(url: string) {
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);
}

function render(state: TitleState) {
  if (!container) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  }
  act(() => root?.render(<Title {...state} />));
}

beforeEach(() => {
  (
    globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  resetServedDocumentTitleForTests();
  setUrl('https://toil.fyi/?preset=geiss-starfield');
  document.title = 'Starfield by Geiss — MilkDrop Preset on Stims';
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  setUrl(startUrl);
});

describe('useDocumentTitle', () => {
  test('keeps the title the edge served while the stage is idle', () => {
    render(idle);
    expect(document.title).toBe(
      'Starfield by Geiss — MilkDrop Preset on Stims',
    );
  });

  test('names what is playing, then returns to the served title', () => {
    render({ ...idle, selectedPresetTitle: 'Starfield', liveMode: true });
    expect(document.title).toBe('Starfield · Stims');

    render(idle);
    expect(document.title).toBe(
      'Starfield by Geiss — MilkDrop Preset on Stims',
    );
  });

  test('returns to the served title when a panel closes', () => {
    render(idle);
    setUrl('https://toil.fyi/?tool=browse&preset=geiss-starfield');
    render({ ...idle, panel: 'browse' });
    expect(document.title).toBe('Browse presets · Stims');

    // The panel state clears before the URL drops ?tool=browse.
    render(idle);
    expect(document.title).toBe(
      'Starfield by Geiss — MilkDrop Preset on Stims',
    );
  });

  test('drops the served title once the address changes', () => {
    render(idle);
    setUrl('https://toil.fyi/?preset=another-preset');
    render({ ...idle, engineReady: false });
    expect(document.title).toBe('Loading… · Stims');

    render(idle);
    expect(document.title).toBe('Stims');
  });
});
