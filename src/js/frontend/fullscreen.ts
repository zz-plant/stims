type FullscreenDocument = Document & {
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenElement?: Element | null;
};

type FullscreenHostElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type StandaloneNavigator = Navigator & { standalone?: boolean };

const FULLSCREEN_CHANGE_EVENTS = [
  'fullscreenchange',
  'webkitfullscreenchange',
] as const;

export function getFullscreenElement(doc: Document = document): Element | null {
  const fullscreenDocument = doc as FullscreenDocument;
  return (
    fullscreenDocument.fullscreenElement ??
    fullscreenDocument.webkitFullscreenElement ??
    null
  );
}

export function subscribeToFullscreenChange(
  listener: () => void,
  doc: Document = document,
) {
  FULLSCREEN_CHANGE_EVENTS.forEach((eventName) => {
    doc.addEventListener(eventName, listener);
  });

  return () => {
    FULLSCREEN_CHANGE_EVENTS.forEach((eventName) => {
      doc.removeEventListener(eventName, listener);
    });
  };
}

export async function toggleElementFullscreen(
  element: HTMLElement,
  doc: Document = document,
) {
  const fullscreenDocument = doc as FullscreenDocument;
  const fullscreenElement = element as FullscreenHostElement;

  if (getFullscreenElement(doc)) {
    if (typeof fullscreenDocument.exitFullscreen === 'function') {
      await fullscreenDocument.exitFullscreen();
      return true;
    }

    if (typeof fullscreenDocument.webkitExitFullscreen === 'function') {
      await fullscreenDocument.webkitExitFullscreen();
      return true;
    }

    return false;
  }

  if (typeof fullscreenElement.requestFullscreen === 'function') {
    await fullscreenElement.requestFullscreen();
    return true;
  }

  if (typeof fullscreenElement.webkitRequestFullscreen === 'function') {
    await fullscreenElement.webkitRequestFullscreen();
    return true;
  }

  return false;
}

/**
 * Whether this browser can put a page element in full screen at all.
 *
 * Safari on iPhone has no element full screen: only a `<video>` can go full
 * screen there, so `requestFullscreen` and its webkit twin are both missing.
 * That is different from an embed whose iframe lacks `allow="fullscreen"`,
 * where the method exists but the request is refused; this asks only the
 * first question, so the copy can stop promising what the device cannot do.
 */
export function canRequestFullscreen(doc: Document = document) {
  const root = doc.documentElement as FullscreenHostElement;
  return (
    typeof root.requestFullscreen === 'function' ||
    typeof root.webkitRequestFullscreen === 'function'
  );
}

/** Whether the page runs as an app added to the Home Screen. */
export function isStandaloneDisplay(win: Window = window) {
  return (
    (win.navigator as StandaloneNavigator).standalone === true ||
    win.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

/**
 * What to say when a full screen request did nothing. On a phone with no
 * element full screen the one way to lose the browser bars is to add Stims
 * to the Home Screen (the manifest asks for standalone display), so say
 * that, or that it is already done. Anywhere else, such as an embed that
 * does not allow full screen, the plain message stands.
 */
export function fullscreenUnavailableMessage(
  doc: Document = document,
  win: Window = window,
) {
  if (canRequestFullscreen(doc)) {
    return 'This browser cannot go full screen here.';
  }
  return isStandaloneDisplay(win)
    ? 'Stims is already using the whole screen.'
    : 'This browser cannot go full screen. Add Stims to your Home Screen to play it without the browser bars.';
}
