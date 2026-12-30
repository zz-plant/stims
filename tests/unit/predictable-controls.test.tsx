/**
 * Controls whose effect a visitor could not predict from the label: each test
 * renders the surface, presses the control, and checks that what happened is
 * what the label said would.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from 'bun:test';
import { act, createElement, createRef } from 'react';
import {
  getActiveAccessibilityPreference,
  resetAccessibilityPreferenceState,
  setAccessibilityPreference,
} from '../../src/js/core/accessibility-preferences.ts';
import { installWeakDeviceSkipsForTests } from '../../src/js/core/preset-cost-signal.ts';
import { saveLastSession } from '../../src/js/core/state/last-session-store.ts';
import { AudioSourcePanel } from '../../src/js/frontend/AudioSourcePanel.tsx';
import { BrowseSheetPanel } from '../../src/js/frontend/BrowseSheetPanel.tsx';
import { setFlashingPresetsShown } from '../../src/js/frontend/browse-flash-reveal.ts';
import { CreditsDialog } from '../../src/js/frontend/CreditsDialog.tsx';
import type { SessionRouteState } from '../../src/js/frontend/contracts.ts';
import { ManageSetsDialog } from '../../src/js/frontend/ManageSetsDialog.tsx';
import { NewHomePage } from '../../src/js/frontend/NewHomePage.tsx';
import { PerformanceHardwareSection } from '../../src/js/frontend/PerformanceHardwareSection.tsx';
import {
  PresetPageDetails,
  usePresetPageContent,
} from '../../src/js/frontend/PresetPageDetails.tsx';
import { saveNamedSet } from '../../src/js/frontend/preset-sets.ts';
import { ShortcutsDialog } from '../../src/js/frontend/ShortcutsDialog.tsx';
import { getCollectionTags } from '../../src/js/frontend/workspace-helpers.ts';
import { resetDeviceDetectCache } from '../../src/js/utils/browser/device-detect.ts';
import {
  makePresetEntry,
  makeUiValue,
  mouseClick,
  renderWorkspace,
} from '../frontend-harness.tsx';
import { replaceProperty } from '../test-helpers.ts';

// Browse is virtualized and mounts nothing in a viewport with no size.
const LAYOUT_KEYS = [
  'offsetWidth',
  'offsetHeight',
  'clientWidth',
  'clientHeight',
] as const;
const savedLayout = new Map<string, PropertyDescriptor | undefined>();
let savedRect: typeof HTMLElement.prototype.getBoundingClientRect;
beforeAll(() => {
  savedRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON() {},
    }) as DOMRect;
  for (const key of LAYOUT_KEYS) {
    savedLayout.set(
      key,
      Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
    );
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get: () => (key.endsWith('Width') ? 800 : 600),
    });
  }
});
afterAll(() => {
  HTMLElement.prototype.getBoundingClientRect = savedRect;
  for (const key of LAYOUT_KEYS) {
    const descriptor = savedLayout.get(key);
    if (descriptor)
      Object.defineProperty(HTMLElement.prototype, key, descriptor);
    else
      delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
});
afterEach(() => {
  localStorage.clear();
  setFlashingPresetsShown(false);
  resetAccessibilityPreferenceState();
});

function buttonByText(container: HTMLElement, text: string) {
  return (
    [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === text,
    ) ?? null
  );
}

const catalog = ['glowsticks', 'snakeskin', 'tokamak'].map((id) =>
  makePresetEntry({ id, title: id }),
);

describe('Browse', () => {
  function mountBrowse({
    audioActive,
    entries = catalog,
  }: {
    audioActive: boolean;
    entries?: typeof catalog;
  }) {
    const started: Array<{ source: string; presetId: string | null }> = [];
    const selected: string[] = [];
    const shuffled: number[] = [];
    const rendered = renderWorkspace(createElement(BrowseSheetPanel), {
      engine: {
        catalog: entries,
        filteredCatalog: entries,
        collectionTags: getCollectionTags(entries),
        audioActive,
        handleAudioStart: async (source, _device, presetId) => {
          started.push({ source, presetId: presetId ?? null });
          return { ok: true, source, message: null };
        },
        handlePresetSelection: (id) => selected.push(id),
        handleShufflePreset: () => shuffled.push(1),
      },
    });
    return { rendered, started, selected, shuffled };
  }

  test('the random button plays a preset, starting the demo when nothing is playing', () => {
    const idle = mountBrowse({ audioActive: false });
    try {
      idle.rendered.click(idle.rendered.byLabel('Play a random preset'));
      expect(idle.started).toHaveLength(1);
      expect(idle.started[0]?.source).toBe('demo');
      expect(catalog.map((entry) => entry.id)).toContain(
        idle.started[0]?.presetId ?? '',
      );
      expect(idle.shuffled).toEqual([]);
    } finally {
      idle.rendered.dispose();
    }

    const live = mountBrowse({ audioActive: true });
    try {
      live.rendered.click(live.rendered.byLabel('Play a random preset'));
      expect(live.shuffled).toEqual([1]);
      expect(live.started).toEqual([]);
    } finally {
      live.rendered.dispose();
    }
  });

  test('a card plays its preset before any audio has started', () => {
    localStorage.setItem('stims:browse-view', 'list');
    const { rendered, started, selected } = mountBrowse({
      audioActive: false,
    });
    try {
      const card = rendered.container.querySelector<HTMLAnchorElement>(
        'a[href="/?preset=snakeskin"]',
      );
      expect(card).not.toBeNull();
      card?.dispatchEvent(mouseClick());
      expect(started).toEqual([{ source: 'demo', presetId: 'snakeskin' }]);
      expect(selected).toEqual([]);
    } finally {
      rendered.dispose();
    }
  });

  const strobe = makePresetEntry({
    id: 'strobe',
    title: 'strobe',
    file: '/milkdrop-presets/strobe.milk',
    sensoryProfile: { flashRiskLevel: 'high' },
  } as Parameters<typeof makePresetEntry>[0]);
  const strobeCard = (container: HTMLElement) =>
    container.querySelector<HTMLAnchorElement>('a[href="/?preset=strobe"]');

  test('Show them lists the flashing presets and leaves Reduce flashing on', () => {
    const { rendered } = mountBrowse({
      audioActive: true,
      entries: [...catalog, strobe],
    });
    try {
      expect(rendered.text()).toContain('1 flashing preset hidden');
      expect(strobeCard(rendered.container)).toBeNull();

      rendered.click(buttonByText(rendered.container, 'Show them'));
      expect(strobeCard(rendered.container)?.textContent).toContain('Flashing');
      expect(strobeCard(rendered.container)?.getAttribute('aria-label')).toBe(
        'strobe, flashing',
      );
      expect(rendered.text()).toContain('1 flashing preset shown');
      expect(getActiveAccessibilityPreference().reduceFlashing).toBe(true);

      rendered.click(buttonByText(rendered.container, 'Hide them again'));
      expect(strobeCard(rendered.container)).toBeNull();
      expect(rendered.text()).toContain('1 flashing preset hidden');
    } finally {
      rendered.dispose();
    }
  });

  test('flashing presets stay listed after Browse closes, until Reduce flashing is switched off', () => {
    const entries = [...catalog, strobe];
    const first = mountBrowse({ audioActive: true, entries });
    first.rendered.click(buttonByText(first.rendered.container, 'Show them'));
    first.rendered.dispose();

    const second = mountBrowse({ audioActive: true, entries });
    expect(strobeCard(second.rendered.container)).not.toBeNull();
    second.rendered.dispose();

    setAccessibilityPreference({ reduceFlashing: false });
    setAccessibilityPreference({ reduceFlashing: true });
    const third = mountBrowse({ audioActive: true, entries });
    try {
      expect(strobeCard(third.rendered.container)).toBeNull();
    } finally {
      third.rendered.dispose();
    }
  });

  test('the random button never starts a flashing preset the list is showing', () => {
    const { rendered, started } = mountBrowse({
      audioActive: false,
      entries: [strobe, catalog[0] as (typeof catalog)[number]],
    });
    try {
      rendered.click(buttonByText(rendered.container, 'Show them'));
      expect(strobeCard(rendered.container)).not.toBeNull();
      for (let press = 0; press < 20; press += 1) {
        rendered.click(rendered.byLabel('Play a random preset'));
      }
      expect(new Set(started.map((start) => start.presetId))).toEqual(
        new Set(['glowsticks']),
      );
    } finally {
      rendered.dispose();
    }
  });

  test('on a weak device, Browse lists the heavy presets and the random button leaves them out', () => {
    const restoreMemory = replaceProperty(navigator, 'deviceMemory', 2);
    installWeakDeviceSkipsForTests(['snakeskin', 'tokamak']);
    const { rendered, started } = mountBrowse({ audioActive: false });
    try {
      expect(rendered.container.textContent).toContain('snakeskin');
      expect(rendered.container.textContent).toContain('tokamak');
      for (let press = 0; press < 20; press += 1) {
        rendered.click(rendered.byLabel('Play a random preset'));
      }
      expect(new Set(started.map((start) => start.presetId))).toEqual(
        new Set(['glowsticks']),
      );
    } finally {
      rendered.dispose();
      restoreMemory();
    }
  });

  test('the inline search clear button clears the query and refocuses the search field', () => {
    let query = 'glow';
    const rendered = renderWorkspace(createElement(BrowseSheetPanel), {
      ui: {
        searchQuery: query,
        setSearchQuery: (next) => {
          query = next;
        },
      },
      engine: {
        catalog,
        filteredCatalog: catalog,
        collectionTags: getCollectionTags(catalog),
      },
    });
    try {
      const searchInput =
        rendered.container.querySelector<HTMLInputElement>('#preset-search');
      expect(searchInput?.value).toBe('glow');
      const clearBtn = rendered.byLabel('Clear search');
      expect(clearBtn).not.toBeNull();
      rendered.click(clearBtn);
      expect(searchInput?.value).toBe('');
      expect(query).toBe('');
      expect(document.activeElement).toBe(searchInput);
      expect(rendered.byLabel('Clear search')).toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('choosing Random sort reveals a Reshuffle button beside the sort menu', () => {
    const { rendered } = mountBrowse({ audioActive: true });
    try {
      expect(rendered.byLabel('Reshuffle random order')).toBeNull();
      const sortSelect = rendered.byLabel(
        'Sort presets',
      ) as HTMLSelectElement | null;
      expect(sortSelect).not.toBeNull();
      act(() => {
        if (sortSelect) {
          sortSelect.value = 'random';
          sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      const reshuffle = rendered.byLabel('Reshuffle random order');
      expect(reshuffle).not.toBeNull();
      rendered.click(reshuffle);
      expect(sortSelect?.value).toBe('random');
    } finally {
      rendered.dispose();
    }
  });
});

describe('Preset sets', () => {
  function mountSets(currentQueueIds: string[]) {
    saveNamedSet('Evening', ['glowsticks', 'tokamak']);
    const loaded: string[][] = [];
    const rendered = renderWorkspace(
      createElement(ManageSetsDialog, {
        open: true,
        onClose: () => {},
        currentQueueIds,
        onLoadQueue: (ids) => loaded.push(ids),
        onNotify: () => {},
      }),
    );
    return { rendered, loaded };
  }

  test('deleting a set asks once, in place, and is told apart from closing', () => {
    const { rendered } = mountSets([]);
    try {
      const remove = rendered.byLabel('Delete Evening');
      expect(remove?.textContent).toBe('Delete');
      rendered.click(remove);
      expect(rendered.text()).toContain('Evening');
      const armed = rendered.byLabel('Delete Evening for good');
      expect(armed?.textContent).toBe('Delete for good');
      rendered.click(armed);
      expect(rendered.text()).not.toContain('Evening');
    } finally {
      rendered.dispose();
    }
  });

  test('loading names what it does to the queue, and warns when it replaces one', () => {
    const empty = mountSets([]);
    try {
      expect(
        buttonByText(empty.rendered.container, 'Load into queue'),
      ).not.toBeNull();
      expect(empty.rendered.text()).not.toContain('replaces your current');
    } finally {
      empty.rendered.dispose();
    }
    localStorage.clear();

    const full = mountSets(['snakeskin']);
    try {
      expect(full.rendered.text()).toContain(
        'Loading a set replaces your current queue (1 preset)',
      );
      full.rendered.click(
        buttonByText(full.rendered.container, 'Replace queue'),
      );
      expect(full.loaded).toEqual([['glowsticks', 'tokamak']]);
    } finally {
      full.rendered.dispose();
    }
  });

  test('opening the save-set form focuses the title field, and Escape cancels saving without closing the dialog', () => {
    let closed = 0;
    const rendered = renderWorkspace(
      createElement(ManageSetsDialog, {
        open: true,
        onClose: () => {
          closed += 1;
        },
        currentQueueIds: ['glowsticks'],
        onLoadQueue: () => {},
        onNotify: () => {},
      }),
    );
    try {
      const trigger = rendered.container.querySelector<HTMLButtonElement>(
        '[data-action="save-current-queue-as-set"]',
      );
      expect(trigger).not.toBeNull();
      rendered.click(trigger);
      const input = rendered.container.querySelector<HTMLInputElement>(
        '.stims-shell__set-form input',
      );
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);

      act(() => {
        input?.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(closed).toBe(0);
      expect(
        rendered.container.querySelector('.stims-shell__set-form'),
      ).toBeNull();
    } finally {
      rendered.dispose();
    }
  });
});

describe('Home page', () => {
  test('Edit names the preset running behind the page', () => {
    const entry = makePresetEntry({
      id: 'shifter-curlique',
      title: 'Shifter - Curlique',
      author: 'Shifter',
    });
    const rendered = renderWorkspace(createElement(NewHomePage), {
      engine: { attractPreviewLive: true, selectedPreset: entry },
    });
    try {
      const edit = rendered.container.querySelector(
        '.stims-shell__launch-actions-minimal [data-action="open-editor"]',
      );
      expect(edit?.textContent).toBe('Edit Curlique');
    } finally {
      rendered.dispose();
    }
  });

  test('Resume with your mic says the browser asks again', () => {
    const entry = makePresetEntry({ id: 'chasers', title: 'Chasers' });
    saveLastSession({
      presetId: entry.id,
      presetTitle: entry.title,
      source: 'microphone',
    });
    const rendered = renderWorkspace(createElement(NewHomePage), {
      engine: { catalog: [entry] },
    });
    try {
      const note = rendered.container.querySelector(
        '.stims-shell__launch-actions-minimal + .stims-shell__launch-note',
      );
      expect(note?.textContent).toBe(
        'Your browser asks for the microphone again.',
      );
    } finally {
      rendered.dispose();
    }
  });
});

describe('Audio sources', () => {
  test('the loaded-video button says it opens the share picker', () => {
    const rendered = renderWorkspace(createElement(AudioSourcePanel), {
      ui: {
        youtubeReady: true,
        youtubeCanLoad: true,
        youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ',
      },
    });
    try {
      expect(
        buttonByText(rendered.container, "Share this tab's audio"),
      ).not.toBeNull();
      expect(buttonByText(rendered.container, 'Start capture')).toBeNull();
    } finally {
      rendered.dispose();
    }
  });

  test('clearing recent videos asks once before it clears', () => {
    let cleared = 0;
    const rendered = renderWorkspace(createElement(AudioSourcePanel), {
      ui: {
        recentYouTubeVideos: [
          { id: 'dQw4w9WgXcQ', title: 'A video', author: '', thumbnail: '' },
        ] as never,
      },
      engine: { clearRecentYouTubeVideos: () => (cleared += 1) },
    });
    try {
      rendered.click(buttonByText(rendered.container, 'Clear recent videos'));
      expect(cleared).toBe(0);
      rendered.click(
        buttonByText(rendered.container, 'Clear the list for good'),
      );
      expect(cleared).toBe(1);
    } finally {
      rendered.dispose();
    }
  });

  test('the chip row says which chips ask the browser for something', () => {
    const rendered = renderWorkspace(
      createElement(AudioSourcePanel, { layout: 'chips' }),
    );
    try {
      expect(rendered.text()).toContain(
        'Your browser asks before Stims hears the microphone',
      );
    } finally {
      rendered.dispose();
    }
  });

  test('clicking the YouTube chip reveals and focuses the YouTube link input', () => {
    const restoreUa = replaceProperty(
      navigator,
      'userAgent',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    );
    const restoreMedia = replaceProperty(navigator, 'mediaDevices', {
      getDisplayMedia: async () => {
        throw new Error('not in tests');
      },
      enumerateDevices: async () => [],
    });
    resetDeviceDetectCache();
    const rendered = renderWorkspace(
      createElement(AudioSourcePanel, { layout: 'chips' }),
    );
    try {
      const youtubeChip = buttonByText(rendered.container, 'YouTube');
      expect(youtubeChip).not.toBeNull();
      rendered.click(youtubeChip);
      const input = rendered.container.querySelector<HTMLInputElement>(
        '[data-youtube-url-input="true"]',
      );
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);
    } finally {
      rendered.dispose();
      restoreMedia();
      restoreUa();
      resetDeviceDetectCache();
    }
  });
});

describe('long help dialogs close from their header', () => {
  // Both cards scroll; their footer Close sits below the fold, so the header
  // × has to be the first control in the card and has to close it.
  const dialogs = [
    {
      name: 'Shortcuts',
      label: 'Close shortcuts',
      render: (onClose: () => void) =>
        createElement(ShortcutsDialog, {
          open: true,
          onClose,
          shortcutsRef: createRef<HTMLDivElement>(),
        }),
    },
    {
      name: 'Credits',
      label: 'Close About Stims',
      render: (onClose: () => void) =>
        createElement(CreditsDialog, {
          open: true,
          onClose,
          creditsRef: createRef<HTMLDivElement>(),
        }),
    },
  ];
  for (const { name, label, render } of dialogs) {
    test(`${name}: the first button in the card closes it`, () => {
      let closed = 0;
      const rendered = renderWorkspace(
        render(() => {
          closed += 1;
        }),
      );
      try {
        const first = rendered.container.querySelector<HTMLButtonElement>(
          '[role="dialog"] button',
        );
        expect(first?.getAttribute('aria-label')).toBe(label);
        rendered.click(first);
        expect(closed).toBe(1);
      } finally {
        rendered.dispose();
      }
    });
  }
});

describe('Shortcuts dialog', () => {
  test('editing a shortcut focuses the input, and Escape or Cancel exits editing without closing the dialog', () => {
    let closed = 0;
    const shortcutsRef = createRef<HTMLDivElement>();
    const rendered = renderWorkspace(
      createElement(ShortcutsDialog, {
        open: true,
        onClose: () => {
          closed += 1;
        },
        shortcutsRef,
      }),
    );
    try {
      const editBtn = rendered.container.querySelector<HTMLButtonElement>(
        '[data-shortcut-edit]',
      );
      expect(editBtn).not.toBeNull();
      rendered.click(editBtn);

      const input =
        rendered.container.querySelector<HTMLInputElement>(
          'input[name="keys"]',
        );
      expect(input).not.toBeNull();
      expect(document.activeElement).toBe(input);

      act(() => {
        input?.dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(closed).toBe(0);
      expect(rendered.container.querySelector('input[name="keys"]')).toBeNull();
    } finally {
      rendered.dispose();
    }
  });
});

describe('Preset page', () => {
  function Harness() {
    const content = usePresetPageContent(
      [
        makePresetEntry({
          id: 'geiss-one',
          title: 'Geiss - One',
          author: 'Geiss',
        }),
        makePresetEntry({
          id: 'geiss-two',
          title: 'Geiss - Two',
          author: 'Geiss',
        }),
      ],
      'geiss-one',
    );
    return content
      ? createElement(PresetPageDetails, { content, onSelectPreset: () => {} })
      : null;
  }

  test("the author link opens that author's presets in place, without reloading", () => {
    let route: SessionRouteState = makeUiValue().routeState;
    const rendered = renderWorkspace(createElement(Harness), {
      ui: {
        commitRoute: (next) => {
          route = typeof next === 'function' ? next(route) : next;
        },
      },
    });
    try {
      const author = rendered.container.querySelector<HTMLAnchorElement>(
        'a[href="/author/geiss"]',
      );
      const event = mouseClick();
      author?.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(route.panel).toBe('browse');
      expect(route.discovery?.author).toBe('Geiss');
    } finally {
      rendered.dispose();
    }
  });
});

describe('Controllers section', () => {
  test('each map button names its job, and a disabled one says why', () => {
    const rendered = renderWorkspace(createElement(PerformanceHardwareSection));
    try {
      const knob = buttonByText(rendered.container, 'Map the next knob I move');
      expect(knob?.hasAttribute('disabled')).toBe(true);
      expect(rendered.text()).toContain(
        'Connect a MIDI controller to map knobs.',
      );
      expect(buttonByText(rendered.container, 'Learn')).toBeNull();
    } finally {
      rendered.dispose();
    }
  });
});
