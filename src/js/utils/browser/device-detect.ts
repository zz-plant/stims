import { getBrowserStorage } from '../../core/state/browser-storage.ts';
import { getSmartTvOverride } from '../../core/url-params.ts';

type NavigatorWithUserAgentData = {
  userAgentData?: {
    mobile?: boolean;
    platform?: string;
  };
  platform?: string;
  maxTouchPoints?: number;
  userAgent?: string;
  deviceMemory?: number;
};

export type BrowserFamily =
  | 'chrome'
  | 'edge'
  | 'firefox'
  | 'safari'
  | 'samsung-internet'
  | 'other';

export type PlatformFamily =
  | 'android'
  | 'ios'
  | 'linux'
  | 'macos'
  | 'windows'
  | 'other';

export type DeviceEnvironmentProfile = {
  isMobile: boolean;
  browserFamily: BrowserFamily;
  platformFamily: PlatformFamily;
};

const SMART_TV_OVERRIDE_STORAGE_KEY = 'stims:tv-mode';

const SMART_TV_UA_PATTERN =
  /(smart-tv|smarttv|hbbtv|appletv|googletv|android tv|aftb|aftt|aftm|tizen|web0s|webos|viera|netcast|roku|bravia|xbox|playstation)/i;

type SmartTvOverride = 'on' | 'off' | 'auto';

function parseSmartTvOverride(value: string | null): SmartTvOverride | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'on', 'enabled', 'tv'].includes(normalized)) {
    return 'on';
  }
  if (['0', 'false', 'off', 'disabled', 'desktop'].includes(normalized)) {
    return 'off';
  }
  if (['auto', 'default', 'system'].includes(normalized)) {
    return 'auto';
  }
  return null;
}

function persistSmartTvOverride(override: SmartTvOverride | null) {
  const storage = getBrowserStorage();
  if (!storage) return;
  if (!override || override === 'auto') {
    storage.removeItem(SMART_TV_OVERRIDE_STORAGE_KEY);
    return;
  }
  storage.setItem(SMART_TV_OVERRIDE_STORAGE_KEY, override);
}

export function getSmartTvModeOverride(): SmartTvOverride | null {
  if (typeof window !== 'undefined') {
    const tvParam = getSmartTvOverride();
    const queryOverride = parseSmartTvOverride(tvParam);
    if (queryOverride) {
      persistSmartTvOverride(queryOverride);
      return queryOverride;
    }
  }

  const storedOverride =
    getBrowserStorage()?.getItem(SMART_TV_OVERRIDE_STORAGE_KEY) ?? null;
  return parseSmartTvOverride(storedOverride);
}

const hasNoHoverPrimaryPointer = () => {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return window.matchMedia('(hover: none)').matches;
};

function hasCoarsePrimaryPointer() {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }

  return (
    window.matchMedia('(pointer: coarse)').matches ||
    window.matchMedia('(any-pointer: coarse)').matches
  );
}

let cachedIsMobile: boolean | null = null;

export function resetDeviceDetectCache(): void {
  cachedIsMobile = null;
  cachedEnvironment = null;
  cachedIsSmartTv = null;
  cachedIsInAppBrowser = null;
}

export function isMobileDevice(): boolean {
  if (cachedIsMobile !== null) {
    return cachedIsMobile;
  }
  if (typeof navigator === 'undefined') return false;

  const nav = navigator as NavigatorWithUserAgentData;
  if (nav.userAgentData?.mobile) {
    cachedIsMobile = true;
    return true;
  }

  const userAgent = nav.userAgent ?? '';
  if (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
      userAgent,
    )
  ) {
    cachedIsMobile = true;
    return true;
  }

  const platform = nav.platform ?? '';
  const maxTouchPoints = nav.maxTouchPoints ?? 0;
  if (platform === 'MacIntel' && maxTouchPoints > 1) {
    cachedIsMobile = true;
    return true;
  }

  const userAgentPlatform = nav.userAgentData?.platform ?? '';
  if (
    maxTouchPoints > 0 &&
    /android|ios|iphone|ipad|ipod/i.test(userAgentPlatform)
  ) {
    cachedIsMobile = true;
    return true;
  }

  if (maxTouchPoints > 0 && hasCoarsePrimaryPointer()) {
    cachedIsMobile = true;
    return true;
  }

  cachedIsMobile = false;
  return false;
}

/**
 * Memoised alongside `cachedIsMobile`: this derives entirely from the user
 * agent and navigator.platform, neither of which changes for the lifetime of a
 * document. It was being recomputed — several regexes plus an object
 * allocation — on every animation frame, because buildParticleFieldVisual
 * reaches it through getDevicePerformanceProfile. Cleared by
 * resetDeviceDetectCache for tests that swap the navigator.
 */
let cachedEnvironment: DeviceEnvironmentProfile | null = null;

export function getDeviceEnvironmentProfile(): DeviceEnvironmentProfile {
  if (typeof navigator === 'undefined') {
    return {
      isMobile: false,
      browserFamily: 'other',
      platformFamily: 'other',
    };
  }

  if (cachedEnvironment !== null) {
    return cachedEnvironment;
  }

  const nav = navigator as NavigatorWithUserAgentData;
  const userAgent = nav.userAgent ?? '';
  const lowerUserAgent = userAgent.toLowerCase();
  const maxTouchPoints = nav.maxTouchPoints ?? 0;
  const reportedPlatform = `${nav.platform ?? ''} ${
    nav.userAgentData?.platform ?? ''
  }`.toLowerCase();
  const isIPadDesktopMask = nav.platform === 'MacIntel' && maxTouchPoints > 1;

  const platformFamily: PlatformFamily =
    /android/.test(lowerUserAgent) || /android/.test(reportedPlatform)
      ? 'android'
      : /iphone|ipad|ipod/.test(lowerUserAgent) ||
          /ios|iphone|ipad|ipod/.test(reportedPlatform) ||
          isIPadDesktopMask
        ? 'ios'
        : /mac/.test(reportedPlatform)
          ? 'macos'
          : /win/.test(reportedPlatform)
            ? 'windows'
            : /linux|x11/.test(reportedPlatform) ||
                /linux|x11/.test(lowerUserAgent)
              ? 'linux'
              : 'other';

  const browserFamily: BrowserFamily =
    lowerUserAgent.includes('samsungbrowser/') ||
    (lowerUserAgent.includes('tizen') &&
      /smart-?tv|\btv\b/.test(lowerUserAgent))
      ? 'samsung-internet'
      : lowerUserAgent.includes('edg/') ||
          lowerUserAgent.includes('edga/') ||
          lowerUserAgent.includes('edgios/')
        ? 'edge'
        : lowerUserAgent.includes('firefox/') ||
            lowerUserAgent.includes('fxios/')
          ? 'firefox'
          : lowerUserAgent.includes('crios/') ||
              lowerUserAgent.includes('chrome/')
            ? 'chrome'
            : lowerUserAgent.includes('safari/') ||
                lowerUserAgent.includes('applewebkit/')
              ? 'safari'
              : 'other';

  cachedEnvironment = {
    isMobile: isMobileDevice(),
    browserFamily,
    platformFamily,
  };
  return cachedEnvironment;
}

/**
 * Memoised like `cachedIsMobile`: the verdict is a function of the user
 * agent, the tv-mode override and the primary pointer, none of which change
 * while a document lives. Uncached, every animation frame re-parsed the URL,
 * read localStorage, evaluated two media queries and ran four regexes on the
 * way to buildParticleFieldVisual — 2% of the frame on an RK3576 handheld.
 */
let cachedIsSmartTv: boolean | null = null;
let cachedIsInAppBrowser: boolean | null = null;

export function isSmartTvDevice() {
  if (cachedIsSmartTv !== null) {
    return cachedIsSmartTv;
  }
  cachedIsSmartTv = detectSmartTvDevice();
  return cachedIsSmartTv;
}

function detectSmartTvDevice(): boolean {
  if (typeof navigator === 'undefined') return false;

  const override = getSmartTvModeOverride();
  if (override === 'on') return true;
  if (override === 'off') return false;

  const nav = navigator as NavigatorWithUserAgentData;
  const userAgent = (nav.userAgent ?? '').toLowerCase();

  if (SMART_TV_UA_PATTERN.test(userAgent)) {
    return true;
  }

  const uaPlatform = (nav.userAgentData?.platform ?? '').toLowerCase();
  const navigatorPlatform = (nav.platform ?? '').toLowerCase();
  const hasTvPlatformHint = /tv|tizen|webos|roku|xbox|playstation/.test(
    `${uaPlatform} ${navigatorPlatform}`,
  );
  if (hasTvPlatformHint) {
    return true;
  }

  const maxTouchPoints = nav.maxTouchPoints ?? 0;
  const likelyLeanbackInput =
    maxTouchPoints === 0 &&
    (hasNoHoverPrimaryPointer() || hasCoarsePrimaryPointer());

  const viewportHint =
    typeof window !== 'undefined' &&
    Math.min(window.innerWidth, window.innerHeight) >= 540;

  const lowPowerHint = (nav.deviceMemory ?? 8) <= 4;
  return Boolean(
    likelyLeanbackInput && viewportHint && lowPowerHint && !isMobileDevice(),
  );
}

const IN_APP_BROWSER_PATTERN =
  /(instagram|fbav|fban|tiktok|musical_ly|twitter|micromessenger|line\/|slack|snapchat|gsa\/)/i;

export function isInAppBrowser(): boolean {
  if (cachedIsInAppBrowser !== null) {
    return cachedIsInAppBrowser;
  }
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as NavigatorWithUserAgentData;
  const userAgent = nav.userAgent ?? '';
  cachedIsInAppBrowser = IN_APP_BROWSER_PATTERN.test(userAgent);
  return cachedIsInAppBrowser;
}

/**
 * The Android intent link that opens the page `href` names in Chrome.
 * Android reads the intent from the last `#`, so the page's own hash stays in
 * front of it: that hash is where a shared link keeps its edit.
 */
export function androidBrowserIntentUrl(href: string): string {
  return `${href.replace(/^https?:/u, 'intent:')}#Intent;scheme=https;package=com.android.chrome;end`;
}

/** Only Android lets a page open the device's browser from inside an app. */
export function canOpenExternalBrowser(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    /android/i.test(navigator.userAgent ?? '')
  );
}

/**
 * Hands the page from an in-app browser to the device's own: opens it on
 * Android, and elsewhere copies the link. The caller has to say what
 * happened, since a copied link shows nothing by itself.
 */
export async function openExternalBrowser(): Promise<
  'opened' | 'copied' | 'failed'
> {
  if (typeof window === 'undefined') return 'failed';
  if (canOpenExternalBrowser()) {
    window.location.href = androidBrowserIntentUrl(window.location.href);
    return 'opened';
  }
  try {
    await navigator.clipboard.writeText(window.location.href);
    return 'copied';
  } catch {
    // No clipboard in this app's browser, or it refused.
    return 'failed';
  }
}
