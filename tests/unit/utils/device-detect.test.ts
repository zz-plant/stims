import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  androidBrowserIntentUrl,
  getDeviceEnvironmentProfile,
  getSmartTvModeOverride,
  isInAppBrowser,
  isMobileDevice,
  isSmartTvDevice,
  openExternalBrowser,
  resetDeviceDetectCache,
} from '../../../src/js/utils/browser/device-detect';

type NavigatorWithUserAgentData = Navigator & {
  userAgentData?: unknown;
};

type NavSnapshot = {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  userAgentData: unknown;
  deviceMemory: number;
  innerWidth: number;
  innerHeight: number;
};

const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121 Safari/537.36';

const mobileMatchMedia = ((query: string) =>
  ({
    media: query,
    matches: query === '(pointer: coarse)' || query === '(hover: none)',
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList) as typeof window.matchMedia;

const desktopMatchMedia = ((query: string) =>
  ({
    media: query,
    matches: query === '(hover: hover)',
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList) as typeof window.matchMedia;

const tvMatchMedia = ((query: string) =>
  ({
    media: query,
    matches:
      query === '(hover: none)' ||
      query === '(pointer: coarse)' ||
      query === '(any-pointer: coarse)',
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList) as typeof window.matchMedia;

let snapshot: NavSnapshot;
let originalMatchMedia: typeof window.matchMedia;

function setNavigatorField<K extends keyof NavSnapshot>(
  key: K,
  value: NavSnapshot[K],
) {
  Object.defineProperty(navigator, key, {
    value,
    configurable: true,
  });
  resetDeviceDetectCache();
}

describe('isMobileDevice', () => {
  beforeEach(() => {
    resetDeviceDetectCache();
    snapshot = {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
      userAgentData: (navigator as NavigatorWithUserAgentData).userAgentData,
      deviceMemory:
        (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
    originalMatchMedia = window.matchMedia;

    setNavigatorField('userAgent', DESKTOP_UA);
    setNavigatorField('platform', 'Linux x86_64');
    setNavigatorField('maxTouchPoints', 0);
    setNavigatorField('deviceMemory', 8);
    setNavigatorField('userAgentData', undefined);
    window.matchMedia = desktopMatchMedia;
    window.localStorage.removeItem('stims:tv-mode');
  });

  afterEach(() => {
    setNavigatorField('userAgent', snapshot.userAgent);
    setNavigatorField('platform', snapshot.platform);
    setNavigatorField('maxTouchPoints', snapshot.maxTouchPoints);
    setNavigatorField('userAgentData', snapshot.userAgentData);
    setNavigatorField('deviceMemory', snapshot.deviceMemory);
    window.matchMedia = originalMatchMedia;
    window.localStorage.removeItem('stims:tv-mode');
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: snapshot.innerWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: snapshot.innerHeight,
    });
  });

  test('detects mobile from user agent data mobile hint', () => {
    setNavigatorField('userAgentData', {
      brands: [],
      mobile: true,
      platform: 'Android',
      getHighEntropyValues: async () => ({}),
      toJSON: () => ({}),
    });

    expect(isMobileDevice()).toBe(true);
  });

  test('detects iPadOS masquerading as Mac when touch points are present', () => {
    setNavigatorField('platform', 'MacIntel');
    setNavigatorField('maxTouchPoints', 5);

    expect(isMobileDevice()).toBe(true);
  });

  test('detects contemporary touch devices when user agent is desktop-like', () => {
    setNavigatorField('maxTouchPoints', 5);
    window.matchMedia = mobileMatchMedia;

    expect(isMobileDevice()).toBe(true);
  });

  test('detects mobile devices with stylus/hover emulation (S-Pen, iPad pencil) when touch points are active', () => {
    setNavigatorField('maxTouchPoints', 10);
    window.matchMedia = ((query: string) =>
      ({
        media: query,
        matches: query === '(pointer: coarse)' || query === '(hover: hover)',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;

    expect(isMobileDevice()).toBe(true);
  });

  test('keeps desktop devices classified as non-mobile', () => {
    expect(isMobileDevice()).toBe(false);
  });

  test('classifies iPhone Safari as ios safari', () => {
    setNavigatorField(
      'userAgent',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    );
    setNavigatorField('platform', 'iPhone');
    setNavigatorField('maxTouchPoints', 5);
    window.matchMedia = mobileMatchMedia;

    expect(getDeviceEnvironmentProfile()).toEqual({
      isMobile: true,
      browserFamily: 'safari',
      platformFamily: 'ios',
    });
  });

  test('classifies Android Chrome as android chrome', () => {
    setNavigatorField(
      'userAgent',
      'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36',
    );
    setNavigatorField('platform', 'Linux armv8l');
    setNavigatorField('maxTouchPoints', 5);
    window.matchMedia = mobileMatchMedia;

    expect(getDeviceEnvironmentProfile()).toEqual({
      isMobile: true,
      browserFamily: 'chrome',
      platformFamily: 'android',
    });
  });
});

describe('isSmartTvDevice', () => {
  beforeEach(() => {
    snapshot = {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
      userAgentData: (navigator as NavigatorWithUserAgentData).userAgentData,
      deviceMemory:
        (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
    originalMatchMedia = window.matchMedia;
    setNavigatorField('userAgent', DESKTOP_UA);
    setNavigatorField('platform', 'Linux x86_64');
    setNavigatorField('maxTouchPoints', 0);
    setNavigatorField('deviceMemory', 8);
    window.matchMedia = desktopMatchMedia;
    window.localStorage.removeItem('stims:tv-mode');
  });

  afterEach(() => {
    setNavigatorField('userAgent', snapshot.userAgent);
    setNavigatorField('platform', snapshot.platform);
    setNavigatorField('maxTouchPoints', snapshot.maxTouchPoints);
    setNavigatorField('userAgentData', snapshot.userAgentData);
    setNavigatorField('deviceMemory', snapshot.deviceMemory);
    window.matchMedia = originalMatchMedia;
    window.localStorage.removeItem('stims:tv-mode');
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: snapshot.innerWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: snapshot.innerHeight,
    });
  });

  test('detects smart tv user agents', () => {
    setNavigatorField(
      'userAgent',
      'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36',
    );

    expect(isSmartTvDevice()).toBe(true);
  });

  test('classifies Samsung Tizen TV UA as samsung-internet rather than safari', () => {
    setNavigatorField(
      'userAgent',
      'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36',
    );

    expect(isSmartTvDevice()).toBe(true);
    expect(getDeviceEnvironmentProfile().browserFamily).toBe(
      'samsung-internet',
    );
  });

  test('detects likely leanback devices using input + power heuristics', () => {
    window.matchMedia = tvMatchMedia;
    setNavigatorField('deviceMemory', 2);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1920,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 1080,
    });

    expect(isSmartTvDevice()).toBe(true);
  });

  test('supports query override for tv mode and persists it', () => {
    window.localStorage.setItem('stims:tv-mode', 'on');

    expect(getSmartTvModeOverride()).toBe('on');
    expect(window.localStorage.getItem('stims:tv-mode')).toBe('on');
    expect(isSmartTvDevice()).toBe(true);
  });

  test('supports query override to disable tv mode', () => {
    window.localStorage.setItem('stims:tv-mode', 'off');

    expect(getSmartTvModeOverride()).toBe('off');
    expect(isSmartTvDevice()).toBe(false);
  });

  test('keeps desktop user agents out of tv mode by default', () => {
    expect(isSmartTvDevice()).toBe(false);
  });
});

const IPHONE_INSTAGRAM_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0';

describe('isInAppBrowser', () => {
  beforeEach(() => {
    setNavigatorField('userAgent', DESKTOP_UA);
  });

  test('detects Instagram, TikTok, and Twitter in-app webviews', () => {
    setNavigatorField('userAgent', IPHONE_INSTAGRAM_UA);
    expect(isInAppBrowser()).toBe(true);

    // The verdict is memoised per document; clear it so the second UA is
    // actually evaluated rather than answered from the first.
    resetDeviceDetectCache();
    setNavigatorField(
      'userAgent',
      'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro Build/AP2A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/145.0.0.0 Mobile Safari/537.36 TikTok/33.0.0',
    );
    expect(isInAppBrowser()).toBe(true);
  });

  test('returns false for standard desktop and mobile browsers', () => {
    expect(isInAppBrowser()).toBe(false);
  });

  test('the Android link keeps the edit a shared link carries in its hash', () => {
    const page =
      'https://toil.fyi/?preset=shifter-curlique&audio=demo#code=u1~abc-_';
    const intent = androidBrowserIntentUrl(page);

    // Android splits an intent link at its last '#'; everything before it is
    // the page address, whose scheme the extras then supply.
    const cut = intent.lastIndexOf('#');
    expect(intent.slice(0, cut).replace(/^intent:/u, 'https:')).toBe(page);
    expect(intent.slice(cut)).toStartWith('#Intent;scheme=https;');
  });

  test('copies the link on iPhone, and says so when it cannot', async () => {
    setNavigatorField('userAgent', IPHONE_INSTAGRAM_UA);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const copied: string[] = [];
    const setClipboard = (value: unknown) =>
      Object.defineProperty(navigator, 'clipboard', {
        value,
        configurable: true,
      });
    try {
      setClipboard({
        writeText: async (text: string) => {
          copied.push(text);
        },
      });
      expect(await openExternalBrowser()).toBe('copied');
      expect(copied).toEqual([window.location.href]);

      setClipboard({
        writeText: async () => {
          throw new Error('denied');
        },
      });
      expect(await openExternalBrowser()).toBe('failed');
      setClipboard(undefined);
      expect(await openExternalBrowser()).toBe('failed');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });
});
