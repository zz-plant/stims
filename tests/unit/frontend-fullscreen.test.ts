import { afterEach, describe, expect, test } from 'bun:test';
import {
  canRequestFullscreen,
  fullscreenUnavailableMessage,
  getFullscreenElement,
  subscribeToFullscreenChange,
  toggleElementFullscreen,
} from '../../src/js/frontend/fullscreen.ts';
import { replaceProperty } from '../test-helpers.ts';

const restores: Array<() => void> = [];

function trackRestore(restore: () => void) {
  restores.push(restore);
}

afterEach(() => {
  while (restores.length > 0) {
    const restore = restores.pop();
    restore?.();
  }
});

describe('frontend fullscreen helpers', () => {
  test('enters fullscreen with the standard api when available', async () => {
    const element = document.createElement('div');
    let requests = 0;

    trackRestore(replaceProperty(document, 'fullscreenElement', null));
    trackRestore(
      replaceProperty(element, 'requestFullscreen', async () => {
        requests += 1;
      }),
    );

    await expect(toggleElementFullscreen(element, document)).resolves.toBe(
      true,
    );
    expect(requests).toBe(1);
  });

  test('falls back to webkit fullscreen entry when needed', async () => {
    const element = document.createElement('div');
    let requests = 0;

    trackRestore(replaceProperty(document, 'fullscreenElement', null));
    trackRestore(replaceProperty(element, 'requestFullscreen', undefined));
    trackRestore(
      replaceProperty(element, 'webkitRequestFullscreen', async () => {
        requests += 1;
      }),
    );

    await expect(toggleElementFullscreen(element, document)).resolves.toBe(
      true,
    );
    expect(requests).toBe(1);
  });

  test('falls back to webkit fullscreen exit when standard exit is missing', async () => {
    const element = document.createElement('div');
    let exits = 0;

    trackRestore(replaceProperty(document, 'fullscreenElement', null));
    trackRestore(replaceProperty(document, 'webkitFullscreenElement', element));
    trackRestore(replaceProperty(document, 'exitFullscreen', undefined));
    trackRestore(
      replaceProperty(document, 'webkitExitFullscreen', async () => {
        exits += 1;
      }),
    );

    await expect(toggleElementFullscreen(element, document)).resolves.toBe(
      true,
    );
    expect(exits).toBe(1);
  });

  test('reports the active fullscreen element from standard or webkit state', () => {
    const element = document.createElement('div');

    trackRestore(replaceProperty(document, 'fullscreenElement', null));
    trackRestore(replaceProperty(document, 'webkitFullscreenElement', element));

    expect(getFullscreenElement(document)).toBe(element);
  });

  test('listens to both fullscreen change event variants', () => {
    let calls = 0;
    const unsubscribe = subscribeToFullscreenChange(() => {
      calls += 1;
    }, document);

    document.dispatchEvent(new Event('fullscreenchange'));
    document.dispatchEvent(new Event('webkitfullscreenchange'));
    expect(calls).toBe(2);

    unsubscribe();
    document.dispatchEvent(new Event('fullscreenchange'));
    document.dispatchEvent(new Event('webkitfullscreenchange'));
    expect(calls).toBe(2);
  });

  describe('a phone with no page full screen (Safari on iPhone)', () => {
    // Safari on iPhone only lets a <video> go full screen, so both request
    // methods are missing from every other element.
    const asIPhone = () => {
      const root = document.documentElement;
      trackRestore(replaceProperty(root, 'requestFullscreen', undefined));
      trackRestore(replaceProperty(root, 'webkitRequestFullscreen', undefined));
    };
    const windowWith = (standalone: boolean) =>
      ({
        navigator: { standalone },
        matchMedia: () => ({ matches: false }),
      }) as unknown as Window;

    test('is told apart from a browser that has either request method', () => {
      asIPhone();
      expect(canRequestFullscreen(document)).toBe(false);

      trackRestore(
        replaceProperty(
          document.documentElement,
          'webkitRequestFullscreen',
          async () => {},
        ),
      );
      expect(canRequestFullscreen(document)).toBe(true);
    });

    test('points to the Home Screen instead of only saying it failed', () => {
      asIPhone();
      expect(fullscreenUnavailableMessage(document, windowWith(false))).toBe(
        'This browser cannot go full screen. Add Stims to your Home Screen to play it without the browser bars.',
      );
    });

    test('says the screen is already whole once added to the Home Screen', () => {
      asIPhone();
      expect(fullscreenUnavailableMessage(document, windowWith(true))).toBe(
        'Stims is already using the whole screen.',
      );
    });

    test('keeps the plain message where the request exists but was refused', () => {
      // An embed whose iframe does not allow full screen has the method; the
      // Home Screen would not help there.
      trackRestore(
        replaceProperty(
          document.documentElement,
          'requestFullscreen',
          async () => {},
        ),
      );
      expect(fullscreenUnavailableMessage(document, windowWith(false))).toBe(
        'This browser cannot go full screen here.',
      );
    });
  });
});
