import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain/src/compiler.ts';
import { act } from 'react';
import { resolveSemanticRoute } from '../../functions/discover-slugs.ts';
import { saveLastSession } from '../../src/js/core/state/last-session-store.ts';
import { AudioSourcePanel } from '../../src/js/frontend/AudioSourcePanel.tsx';
import { createEmptyEngineSnapshot } from '../../src/js/frontend/engine/engine-snapshot.ts';
import {
  NewHomePage,
  STARTER_SHOWCASE_PRESETS,
} from '../../src/js/frontend/NewHomePage.tsx';
import { readAppShellCss } from '../app-shell-css.ts';
import {
  makePresetEntry,
  makeUiValue,
  renderWorkspace,
} from '../frontend-harness.tsx';

const LAST_SESSION_KEY = 'stims:last-session';

/** Renders the "Welcome back" variant: a stored session whose preset the catalog resolves. */
function renderReturningVisitor(source: 'microphone' | 'demo') {
  const entry = makePresetEntry({
    id: 'eo-s-phat-chasers',
    title: 'eo.s. + phat - chasers 11',
    author: 'eo.s.',
  });
  saveLastSession({ presetId: entry.id, presetTitle: entry.title, source });
  const rendered = renderWorkspace(<NewHomePage />, {
    engine: { catalog: [entry] },
  });
  return {
    ...rendered,
    dispose: () => {
      rendered.dispose();
      localStorage.removeItem(LAST_SESSION_KEY);
    },
  };
}

describe('workspace first-fold launch hierarchy', () => {
  test('no starter card opens a preset rated over the flash limit', () => {
    const catalog = JSON.parse(
      readFileSync(
        join(import.meta.dir, '../../public/milkdrop-presets/catalog.json'),
        'utf8',
      ),
    ) as {
      presets: { id: string; sensoryProfile?: { flashRiskLevel?: string } }[];
    };
    for (const { id } of STARTER_SHOWCASE_PRESETS) {
      const risk = catalog.presets.find((preset) => preset.id === id)
        ?.sensoryProfile?.flashRiskLevel;
      // Unrated is not the same as safe, so a starter needs a rating.
      expect({ id, rated: risk !== undefined }).toEqual({ id, rated: true });
      expect({ id, over: risk === 'high' }).toEqual({ id, over: false });
    }
  });

  test('the launch page renders real audio choices without demo generation', () => {
    // Renders the real NewHomePage (which mounts AudioSourcePanel) through the
    // workspace harness instead of grepping component source. The first fold
    // must offer the user-audio choices directly and must NOT resurrect the
    // demo-audio or preset-generation CTAs the simplification removed.
    const rendered = renderWorkspace(<NewHomePage />);
    try {
      const text = rendered.text();
      expect(text).not.toContain('See visuals now');
      expect(text).not.toContain('Play with demo audio');
      expect(text).not.toContain('Start instantly with demo audio');
      expect(text).not.toContain('Create a visual preset');
      expect(text).toContain('Browse presets');
      // The audio panel is embedded in the first fold, compact (no help copy).
      // 'Audio from this browser tab' is capability-gated on getDisplayMedia
      // and cannot render here; Microphone and the file picker are
      // unconditional.
      expect(text).toContain('Microphone');
      expect(text).toContain('Audio file');
      expect(text).not.toContain('Advanced audio setup');
      expect(
        rendered.container.querySelector('[data-youtube-url-input]'),
      ).not.toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('a first visit leads with the promise, not the product name', () => {
    const rendered = renderWorkspace(<NewHomePage />);
    try {
      const { container } = rendered;
      const heading = container.querySelector('h1');
      expect(heading?.textContent).toBe('A music visualizer you can open up');
      // The name is still on the page, as a nameplate rather than the h1.
      expect(
        container.querySelector('.stims-shell__launch-nameplate')?.textContent,
      ).toBe('Stims');
      // The cuttlefish greets a visitor before anything plays: at rest, hidden
      // from assistive technology, and adding nothing to the name.
      const nameplateFish = container.querySelector(
        '.stims-shell__launch-nameplate [data-placement="nameplate"]',
      );
      expect(nameplateFish?.getAttribute('aria-hidden')).toBe('true');
      expect(nameplateFish?.getAttribute('data-active')).toBe('false');
      expect(
        container.querySelector('[data-demo-audio-btn]')?.textContent,
      ).toBe('Play demo');
    } finally {
      rendered.dispose();
    }
  });

  test('a curated hub arrival names its collection in the h1', () => {
    const discovery = resolveSemanticRoute('/author/geiss');
    const rendered = renderWorkspace(<NewHomePage />, {
      ui: {
        routeState: {
          ...makeUiValue().routeState,
          panel: 'browse',
          discovery: discovery ?? undefined,
        },
      },
    });
    try {
      const headings = rendered.container.querySelectorAll('h1');
      expect(headings.length).toBe(1);
      expect(headings[0]?.textContent).toBe('Geiss MilkDrop Presets');
      expect(
        rendered.container.querySelector('.stims-shell__launch-tagline')
          ?.textContent,
      ).toBe(discovery?.description);
    } finally {
      rendered.dispose();
    }
  });

  test('a returning visitor on a hub page still gets the collection as the h1', () => {
    const entry = makePresetEntry({
      id: 'geiss-casino',
      title: 'Geiss - Casino',
    });
    saveLastSession({
      presetId: entry.id,
      presetTitle: entry.title,
      source: 'demo',
    });
    const rendered = renderWorkspace(<NewHomePage />, {
      engine: { catalog: [entry] },
      ui: {
        routeState: {
          ...makeUiValue().routeState,
          panel: 'browse',
          discovery: resolveSemanticRoute('/author/geiss') ?? undefined,
        },
      },
    });
    try {
      const headings = rendered.container.querySelectorAll('h1');
      expect(headings.length).toBe(1);
      expect(headings[0]?.textContent).toBe('Geiss MilkDrop Presets');
      // The last session is still offered.
      expect(rendered.text()).toContain('Resume with demo audio');
    } finally {
      rendered.dispose();
      localStorage.removeItem(LAST_SESSION_KEY);
    }
  });

  test('once the visualizer is live, the launch title stops being a heading', () => {
    // The launch page stays mounted, faded and inert, behind the live stage;
    // the playing preset's name below the stage is the page's h1 then.
    const rendered = renderWorkspace(<NewHomePage />, {
      engine: { audioActive: true },
    });
    try {
      // Counted, not matched: a failing matcher prints the whole element.
      expect(rendered.container.querySelectorAll('h1').length).toBe(0);
      expect(
        rendered.container.querySelector('#stims-launch-title')?.textContent,
      ).toBe('A music visualizer you can open up');
    } finally {
      rendered.dispose();
    }
  });

  test('a first visit offers the other sources as chips, with no disclosure and no second demo', () => {
    const rendered = renderWorkspace(<NewHomePage />);
    try {
      const { container } = rendered;
      expect(container.querySelector('details')).toBeNull();
      expect(rendered.text()).toContain('Connect your audio');
      expect(
        container.querySelector('.stims-shell__source-grid--chips'),
      ).not.toBeNull();
      // Play demo is the primary button; a "Demo audio" chip under it was a
      // second way to press the same thing.
      const demoButtons = container.querySelectorAll('[data-demo-audio-btn]');
      expect(demoButtons.length).toBe(1);
      expect(demoButtons[0].className).toContain('stims-shell__launch-cta');
    } finally {
      rendered.dispose();
    }
  });

  test('Browse presets is the same button beside the primary on both variants', () => {
    const browseOf = (rendered: ReturnType<typeof renderWorkspace>) =>
      [...rendered.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Browse presets',
      );
    const first = renderWorkspace(<NewHomePage />);
    const returning = renderReturningVisitor('microphone');
    try {
      for (const rendered of [first, returning]) {
        const browse = browseOf(rendered);
        expect(browse?.className).toBe('stims-shell__launch-secondary');
        expect(browse?.parentElement?.className).toBe(
          'stims-shell__launch-actions-minimal',
        );
        expect(
          browse?.parentElement?.querySelector('.stims-shell__launch-cta'),
        ).not.toBeNull();
      }
    } finally {
      first.dispose();
      returning.dispose();
    }
  });

  test('the focus the page places itself shows no ring until a key is pressed', () => {
    const rendered = renderWorkspace(<NewHomePage />);
    try {
      const cta = rendered.container.querySelector<HTMLButtonElement>(
        '.stims-shell__launch-cta',
      );
      expect(document.activeElement).toBe(cta);
      expect(cta?.getAttribute('data-quiet-focus')).toBe('true');
      // The test DOM has no KeyboardEvent; the listener reads no key.
      act(() => {
        document.dispatchEvent(new Event('keydown', { bubbles: true }));
      });
      expect(cta?.hasAttribute('data-quiet-focus')).toBe(false);
      expect(document.activeElement).toBe(cta);
    } finally {
      rendered.dispose();
    }
  });

  test('the cover graph says in words which sounds drive the preset behind it', () => {
    const compiled = compileMilkdropPresetSource(
      ['[preset00]', 'per_frame_1=zoom=1+bass*0.1;'].join('\n'),
      { id: 'cover-graph' },
    );
    const graphLabel = (onStage: typeof compiled | null) => {
      const rendered = renderWorkspace(<NewHomePage />, {
        snapshot: {
          ...createEmptyEngineSnapshot(),
          sessionState: onStage
            ? {
                source: '',
                latestCompiled: onStage,
                activeCompiled: onStage,
                diagnostics: [],
                dirty: false,
              }
            : null,
        },
      });
      const graph = rendered.container.querySelector(
        '.stims-shell__launch-graph',
      );
      const reading = {
        label: graph?.getAttribute('aria-label') ?? null,
        legend: graph?.textContent?.includes('Driven by') ?? false,
      };
      rendered.dispose();
      return reading;
    };
    expect(graphLabel(compiled)).toEqual({
      label: 'Driven by bass',
      legend: true,
    });
    // Nothing compiled on stage yet: the graph only shows levels and makes
    // no claim about what drives anything.
    expect(graphLabel(null)).toEqual({
      label: 'Bass, mid and treble levels',
      legend: false,
    });
  });

  test('the audio panel keeps YouTube first-class and drops the demo fallback', () => {
    const rendered = renderWorkspace(<AudioSourcePanel showHelp={false} />);
    try {
      const text = rendered.text();
      // The old fallback framing ('Use demo audio instead') must not return;
      // demo audio itself is a sanctioned tile under its newer copy.
      expect(text).not.toContain('Use demo audio instead');
      expect(text).toContain('Microphone');
      expect(text).toContain('Audio file');
      expect(
        rendered.container.querySelector('.stims-shell__youtube-primary'),
      ).not.toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('a returning visitor gets one preset card, Resume, then the other sources as chips', () => {
    // The hierarchy is: Welcome back → preset → Resume → change source →
    // change preset. Not headline → sentence → art → two equal buttons →
    // a disclosure that doubles the page when opened.
    const rendered = renderReturningVisitor('microphone');
    try {
      const text = rendered.text();
      const { container } = rendered;
      expect(text).toContain('Welcome back');
      expect(text).not.toContain('Continue with');
      // The preset name is part of the card, not a tagline above it, and
      // every hand in the title is credited under it.
      expect(
        container.querySelector(
          '.stims-shell__launch-resume-card .stims-shell__launch-resume-card-title',
        )?.textContent,
      ).toBe('chasers 11');
      expect(
        container.querySelector('.stims-shell__launch-resume-card-meta')
          ?.textContent,
      ).toContain('by eo.s. + phat');
      // The preset runs in the window beside the card. A stored still of it,
      // from another moment, is not shown as well.
      expect(container.querySelector('.stims-shell__preset-art')).toBeNull();
      // The usual source is the primary button, and carries that source's
      // automation hook — not the demo one.
      const cta = container.querySelector<HTMLButtonElement>(
        '.stims-shell__launch-cta',
      );
      expect(cta?.textContent).toBe('Resume with your mic');
      expect(cta?.hasAttribute('data-mic-audio-btn')).toBe(true);
      expect(cta?.hasAttribute('data-demo-audio-btn')).toBe(false);
      // No disclosure: the other sources are chips directly under Resume …
      expect(
        container.querySelector('details.stims-shell__launch-source-minimal'),
      ).toBeNull();
      expect(text).not.toContain('Or use your own audio');
      expect(text).toContain('Use a different source');
      expect(
        container.querySelector('.stims-shell__source-grid--chips'),
      ).not.toBeNull();
      // … and the source Resume already starts is not offered again under
      // another name. The file picker still is.
      expect(
        container.querySelector(
          '.stims-shell__source-card[data-mic-audio-btn]',
        ),
      ).toBeNull();
      expect(
        container.querySelector(
          '.stims-shell__source-card[data-file-audio-btn]',
        ),
      ).not.toBeNull();
      // Demo audio is not "your own audio": it is the small no-permission
      // action under Resume, and the only demo hook on the page.
      const demoButtons = container.querySelectorAll('[data-demo-audio-btn]');
      expect(demoButtons.length).toBe(1);
      expect(demoButtons[0].className).toContain(
        'stims-shell__launch-demo-link',
      );
    } finally {
      rendered.dispose();
    }
  });

  test('a visitor who last used demo audio gets the microphone chip and no demo shortcut', () => {
    const rendered = renderReturningVisitor('demo');
    try {
      const { container } = rendered;
      const cta = container.querySelector<HTMLButtonElement>(
        '.stims-shell__launch-cta',
      );
      expect(cta?.textContent).toBe('Resume with demo audio');
      expect(cta?.hasAttribute('data-demo-audio-btn')).toBe(true);
      // The demo track asks for nothing, so no note stands under Resume.
      expect(container.querySelector('.stims-shell__launch-note')).toBeNull();
      expect(
        container.querySelector('.stims-shell__launch-demo-link'),
      ).toBeNull();
      expect(
        container.querySelector(
          '.stims-shell__source-card[data-mic-audio-btn]',
        ),
      ).not.toBeNull();
      expect(
        container.querySelector(
          '.stims-shell__source-card[data-demo-audio-btn]',
        ),
      ).toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('the resume launch CSS still styles what the page renders', () => {
    const rendered = renderReturningVisitor('microphone');
    const appShellCss = readAppShellCss();
    try {
      for (const className of [
        'stims-shell__launch-resume-card',
        'stims-shell__launch-resume-card-title',
        'stims-shell__launch-demo-link',
        'stims-shell__launch-sources-inline',
        'stims-shell__source-grid--chips',
        'stims-shell__source-card--chip',
        'stims-shell__launch-secondary',
      ]) {
        expect(
          rendered.container.querySelector(`.${className}`),
        ).not.toBeNull();
        expect(appShellCss).toContain(`.${className}`);
      }
    } finally {
      rendered.dispose();
    }
  });

  test('the launch CSS still styles what the page renders', () => {
    // The class names come from the RENDERED page; the CSS half is a source
    // read because this suite computes no styles. Deriving the selectors from
    // the live DOM is what keeps the two from drifting apart silently.
    const rendered = renderWorkspace(<NewHomePage />);
    const appShellCss = readAppShellCss();
    try {
      for (const className of [
        'stims-shell__launch-center',
        'stims-shell__launch-nameplate',
        'stims-shell__launch-sources-inline',
        'stims-shell__launch-showcase',
        'stims-shell__launch-footer',
      ]) {
        expect(
          rendered.container.querySelector(`.${className}`),
        ).not.toBeNull();
        expect(appShellCss).toContain(`.${className}`);
      }
    } finally {
      rendered.dispose();
    }
  });

  test('the landing offers the promise its own action: Edit, in the same row as Play', () => {
    const panels: Array<string | null> = [];
    const rendered = renderWorkspace(<NewHomePage />, {
      engine: { attractPreviewLive: true },
      ui: { updatePanel: (panel) => panels.push(panel) },
    });
    try {
      const edit = rendered.container.querySelector<HTMLButtonElement>(
        '.stims-shell__launch-actions-minimal [data-action="open-editor"]',
      );
      // The word it does, carrying the promise's "one", beside the ranked
      // pair — same shape as Browse presets, so the row reads as three
      // pointer-reachable choices.
      // Names what it opens: with no preset known yet, the one behind the
      // page.
      expect(edit?.textContent).toBe('Edit the preset behind this page');
      expect(edit?.className).toBe('stims-shell__launch-secondary');
      expect(
        rendered.container.querySelector('.stims-shell__launch-cta'),
      ).not.toBeNull();
      rendered.click(edit);
      expect(panels).toEqual(['editor']);
    } finally {
      rendered.dispose();
    }
  });

  test('Edit is not offered when nothing runs behind the landing', () => {
    // Low power, reduced motion, or a blank-attract pause: no preset is on
    // stage to open up, and a dead-end Edit button is worse than none.
    const rendered = renderWorkspace(<NewHomePage />, {
      engine: { attractPreviewLive: false },
    });
    try {
      expect(
        rendered.container.querySelector('[data-action="open-editor"]'),
      ).toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('the landing renders the starter showcase with 4 curated presets and soundflow preview', () => {
    const recorded: {
      preset: string | null;
      source: string | null;
      audioPreset: string | null;
    } = {
      preset: null,
      source: null,
      audioPreset: null,
    };
    const starterPresets = [
      makePresetEntry({ id: 'shifter-curlique', title: 'Shifter - Curlique' }),
      makePresetEntry({
        id: 'eos-glowsticks-v2-03-music',
        title: 'Eo.S. - Glowsticks v2.03',
      }),
      makePresetEntry({ id: 'geiss-casino', title: 'Geiss - Casino' }),
      makePresetEntry({
        id: 'eos-starburst-05-phasing',
        title: 'Eo.S. - Starburst 05 Phasing',
      }),
    ];
    const rendered = renderWorkspace(<NewHomePage />, {
      engine: {
        catalog: starterPresets,
        attractPreviewLive: true,
        handleAudioStart: (source, _deviceId, presetOverride) => {
          recorded.source = source;
          recorded.audioPreset = presetOverride ?? null;
          return Promise.resolve({ ok: true, source });
        },
      },
      ui: {
        commitRoute: (fn) => {
          const next =
            typeof fn === 'function' ? fn(makeUiValue().routeState) : fn;
          recorded.preset = next.presetId ?? null;
        },
      },
    });
    try {
      const cards = rendered.container.querySelectorAll(
        '.stims-shell__launch-starter-card',
      );
      expect(cards.length).toBe(4);
      expect(cards[0].textContent).toContain('Curlique');
      expect(cards[0].textContent).toContain('Cosmic swirl');
      expect(cards[0].getAttribute('aria-label')).toBe(
        'Play Curlique (Cosmic swirl)',
      );
      expect(
        cards[0].querySelector('.stims-shell__launch-starter-play'),
      ).not.toBeNull();
      expect(
        rendered.container.querySelector('footer.stims-shell__launch-footer'),
      ).not.toBeNull();

      // Clicking a card commits the route to that preset and starts demo audio
      rendered.click(cards[0]);
      expect(recorded.preset).toBe('shifter-curlique');
      expect(recorded.source).toBe('demo');
      // The selected preset rides into the audio start too, so the demo does
      // not launch the previous/default preset from a stale route state.
      expect(recorded.audioPreset).toBe('shifter-curlique');

      // Soundflow section renders the 3 equation cards
      const soundflow = rendered.container.querySelector(
        '.stims-shell__launch-soundflow',
      );
      expect(soundflow).not.toBeNull();
      expect(soundflow?.textContent).toContain('zoom = 1.0 + 0.08 * bass_att');
      expect(soundflow?.textContent).toContain('warp = 0.02 * mid_att');
      expect(soundflow?.textContent).toContain('rot = 0.01 * sin(treb)');
      // The equations are illustrations, so the section must say so rather
      // than present them as the running preset.
      expect(soundflow?.textContent).not.toMatch(/\blive\b/i);
      expect(soundflow?.textContent).toContain(
        'These are simplified examples. The editor shows',
      );
    } finally {
      rendered.dispose();
    }
  });

  test('a catalog that failed to download says so and offers a reload', () => {
    // engineReady is false only when the catalog failed. The landing used to
    // answer with "Audio engine is starting. This will unlock in a moment.",
    // a wait that never ended when the retry failed too.
    const rendered = renderWorkspace(<NewHomePage />, {
      engine: { engineReady: false, catalogError: 'offline' },
    });
    try {
      const status = rendered.container.querySelector(
        '.stims-shell__launch-status',
      );
      expect(status?.textContent).toContain('didn’t download');
      expect(status?.textContent).not.toContain('in a moment');
      const reload = status?.querySelector('button');
      expect(reload?.textContent).toBe('reload');
      expect(
        (
          rendered.container.querySelector(
            '#use-demo-audio',
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    } finally {
      rendered.dispose();
    }
  });
});

describe('a returning visitor who follows a preset link', () => {
  function renderLinkArrival(linkedId: string) {
    const previous = makePresetEntry({
      id: 'rovastar-parallel-universe',
      title: 'Rovastar - Parallel Universe',
      author: 'Rovastar',
    });
    const linked = makePresetEntry({
      id: 'eos-phat-cubetrace',
      title: 'Eo.S. + Phat - Cubetrace',
      author: 'Eo.S. + Phat',
    });
    saveLastSession({
      presetId: previous.id,
      presetTitle: previous.title,
      source: 'demo',
    });
    const rendered = renderWorkspace(
      <NewHomePage
        arrival={{
          presetId: linkedId,
          audio: null,
          rendererFallbackReload: false,
        }}
      />,
      { engine: { catalog: [previous, linked] } },
    );
    return {
      ...rendered,
      dispose: () => {
        rendered.dispose();
        localStorage.removeItem(LAST_SESSION_KEY);
      },
    };
  }

  test('sees the linked preset, not their last session', () => {
    const rendered = renderLinkArrival('eos-phat-cubetrace');
    try {
      const text = rendered.text();
      expect(text).not.toContain('Welcome back');
      expect(text).not.toContain('Parallel Universe');
      expect(text).toContain('Cubetrace');
      expect(
        rendered.container
          .querySelector('[data-variant]')
          ?.getAttribute('data-variant'),
      ).toBe('deep-link');
    } finally {
      rendered.dispose();
    }
  });

  test('sees the same page when the link names their last preset', () => {
    const rendered = renderLinkArrival('rovastar-parallel-universe');
    try {
      expect(rendered.text()).not.toContain('Welcome back');
      expect(
        rendered.container
          .querySelector('[data-variant]')
          ?.getAttribute('data-variant'),
      ).toBe('deep-link');
    } finally {
      rendered.dispose();
    }
  });
});

describe('launch page after the WebGL fallback reload', () => {
  // The fallback reloads the session's own URL, `?preset=…&audio=…`, which is
  // exactly what a copied link looks like. The same arrival is rendered both
  // ways so the difference is only who made it.
  function renderArrival(rendererFallbackReload: boolean) {
    const entry = makePresetEntry({
      id: 'martin-witchcraft',
      title: 'martin - witchcraft reloaded',
      author: 'martin',
    });
    const statusMessages: Array<string | null> = [];
    const audioStarts: string[] = [];
    const rendered = renderWorkspace(
      <NewHomePage
        arrival={{
          presetId: entry.id,
          audio: 'microphone',
          rendererFallbackReload,
        }}
      />,
      {
        ui: { setStatusMessage: (message) => statusMessages.push(message) },
        engine: {
          catalog: [entry],
          handleAudioStart: async (source) => {
            audioStarts.push(source);
            return { ok: true, source };
          },
        },
      },
    );
    return { rendered, statusMessages, audioStarts };
  }

  test('offers the visitor’s own source back and says why the page reloaded', () => {
    const { rendered, statusMessages, audioStarts } = renderArrival(true);
    try {
      const text = rendered.text();
      expect(text).not.toContain('Shared with you');
      expect(text).toContain('Ready to resume');
      expect(text).toContain('witchcraft reloaded');
      expect(text).toContain('by martin');
      const cta = rendered.container.querySelector<HTMLButtonElement>(
        '.stims-shell__launch-cta',
      );
      expect(cta?.textContent).toBe('Resume with your mic');
      expect(statusMessages).toEqual([
        'This preset needs the WebGL renderer, so Stims reloaded the page. Press Resume to bring your audio back.',
      ]);
      // Nothing started on its own; Resume starts the mic, not the demo.
      expect(audioStarts).toEqual([]);
      rendered.click(cta);
      expect(audioStarts).toEqual(['microphone']);
    } finally {
      rendered.dispose();
    }
  });

  test('the same URL from a link is still a shared arrival', () => {
    const { rendered, statusMessages } = renderArrival(false);
    try {
      expect(rendered.text()).toContain('Shared with you');
      expect(
        rendered.container.querySelector('.stims-shell__launch-cta')
          ?.textContent,
      ).toBe('Start with your mic');
      expect(statusMessages).toEqual([]);
    } finally {
      rendered.dispose();
    }
  });
});
