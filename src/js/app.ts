import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installAgentDriver } from './core/agent-driver.ts';
import {
  applyDeviceTierToDocument,
  startRefreshRateSampling,
} from './core/device-profile.ts';
import { startBatteryMonitoring } from './core/power-state.ts';
// Eager, and load-bearing: this freezes the arrival URL at document load, so
// lazy consumers can tell the visitor's link apart from the app's own
// `replaceState` writes no matter when their chunk lands. See arrival-url.ts.
import './frontend/arrival-url.ts';
import { reportLoadStatus } from './frontend/load-status.ts';
import { StimsWorkspaceRouterProvider } from './frontend/workspace-router.tsx';
import { isSmartTvDevice } from './utils/browser/device-detect.ts';
import { scheduleAfterPaint } from './utils/browser/idle-task.ts';
import { installLegacyBrowserPolyfills } from './utils/browser/tv-polyfills.ts';

installLegacyBrowserPolyfills();

type StimsAppGlobals = typeof globalThis & {
  __stimsAppDispose?: () => void;
  __stimsAppReady?: Promise<void>;
  __stimsStarterCatalogPromise?: Promise<unknown>;
};

/**
 * Installs `window.stims.agent` (agent mode only) before anything renders.
 *
 * A driver cannot call `ready()` until this has run, and drivers wait on the
 * shell's DOM first (`#stims-main`), so the driver has to exist by then. It
 * used to be installed with the post-paint services below, two frames and a
 * dynamic import after React's first commit: a caller that saw `#stims-main`
 * and ran `window.stims?.agent?.ready()` got `undefined` back at once, and
 * read the bundled boot preset while the `?preset=` link was still loading.
 * The module is small and imports nothing the entry does not already load.
 */
installAgentDriver();

/**
 * Kick off the starter catalog fetch immediately, before React mounts.
 * The renderer capability probe and battery/refresh-rate sampling also start
 * here, so this fetch runs in parallel with all of them instead of waiting
 * for React hydration + useCatalogLoading to fire.
 */
const STARTER_CATALOG_URL = '/milkdrop-presets/starter-catalog.json';
(globalThis as StimsAppGlobals).__stimsStarterCatalogPromise = fetch(
  STARTER_CATALOG_URL,
)
  .then((r) => {
    if (!r.ok) throw new Error(`Starter catalog fetch failed (${r.status})`);
    return r.json();
  })
  .catch(() => null);

function ensureRootContainer() {
  const existing = document.getElementById('app');
  if (existing instanceof HTMLElement) {
    return existing;
  }

  const root = document.createElement('div');
  root.id = 'app';
  document.body.replaceChildren(root);
  return root;
}

function waitForFirstPaint() {
  return new Promise<void>((resolve) => {
    scheduleAfterPaint(resolve);
  });
}

async function startPostPaintServices() {
  await waitForFirstPaint();
  await Promise.allSettled([
    import('./core/services/crash-telemetry.ts').then(
      ({ installCrashTelemetry }) => installCrashTelemetry(),
    ),
    import('./core/renderer-telemetry.ts').then(
      ({ installRendererTelemetryPersistence }) =>
        installRendererTelemetryPersistence(),
    ),
    import('./core/services/web-vitals-telemetry.ts').then(
      ({ installWebVitalsTelemetry }) => installWebVitalsTelemetry(),
    ),
    import('./core/agent-api.ts').then(({ initAgentAPI }) => initAgentAPI()),
    import('gamepad-navigation').then(({ initGamepadNavigation }) =>
      // Keyboard-as-remote only where the keyboard *is* a remote. On a
      // desktop the shell owns the arrow keys (preset navigation) and
      // Backspace (previous preset); see the option's doc for what
      // happened when this layer handled them too.
      initGamepadNavigation({
        keyboardNavigation: isSmartTvDevice(),
        focusStorageKey: 'stims:last-focus',
      }),
    ),
    // Dev server only: vite replaces import.meta.hot with undefined in a
    // build, which drops this branch and the chunk it imports.
    import.meta.hot
      ? import('./frontend/live-channel.ts').then(({ installLiveChannel }) => {
          if (import.meta.hot) installLiveChannel(import.meta.hot);
        })
      : undefined,
    import.meta.hot
      ? import('./frontend/dialkit-live.ts').then(({ installDialKitLive }) => {
          if (import.meta.hot) installDialKitLive(import.meta.hot);
        })
      : undefined,
  ]);
}

const startApp = async () => {
  reportLoadStatus('app-module');
  // Start early: the adaptive quality controller reads the refresh rate when it
  // is constructed, and an unmeasured rate falls back to a conservative 60.
  startRefreshRateSampling();
  // Also start early: renderer setup waits on this to choose between the
  // discrete and integrated GPU, and that wait is only cheap if the probe is
  // already in flight by the time the capability probe runs.
  void startBatteryMonitoring();

  if (document.body) {
    document.body.dataset.page = 'workspace';
    document.body.classList.toggle('tv-mode', isSmartTvDevice());
    applyDeviceTierToDocument();
  }

  // Chromium before 118 drops every `@scope` block, and the shell's layout
  // lives in them. Mounting before they are back lays the shell out thousands
  // of pixels tall, a focus call can scroll that page, and the visitor lands
  // at the bottom once it collapses (1 of 5 cold starts on WebView 116).
  if (!('CSSScopeRule' in globalThis)) {
    await import('./frontend/css-scope-fallback.ts')
      .then(({ restoreScopedRules }) => restoreScopedRules(document))
      .catch(() => {
        // The shell mounts without them, as it did before the fallback.
      });
  }

  const container = ensureRootContainer();
  const root = createRoot(container);
  (globalThis as StimsAppGlobals).__stimsAppDispose = () => {
    root.unmount();
    delete (globalThis as StimsAppGlobals).__stimsAppDispose;
  };
  root.render(
    createElement(
      StrictMode,
      null,
      createElement(StimsWorkspaceRouterProvider, null),
    ),
  );
  // Telemetry, automation and gamepad navigation do not affect the first
  // frame. Start their chunks after the browser has had one paint opportunity
  // so they cannot compete with the interactive shell on a cold connection.
  await startPostPaintServices();
};

let appStarted = false;

const appReady = new Promise<void>((resolve) => {
  const startAppOnce = () => {
    if (appStarted) {
      resolve();
      return;
    }
    appStarted = true;
    void startApp().finally(resolve);
  };

  if (document.readyState === 'loading' && !document.body) {
    document.addEventListener('DOMContentLoaded', startAppOnce, { once: true });
  } else {
    startAppOnce();
  }
});

(globalThis as StimsAppGlobals).__stimsAppReady = appReady;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/service-worker.js')
    .then((reg) =>
      // A failed update check (offline, or the script fetch refused) keeps
      // the worker already installed. Unhandled, it logged a console error
      // on every load that could not reach the network.
      reg.update().catch(() => {}),
    )
    .catch(() => {
      // Registration is refused in private windows, embedded browser panes
      // and behind some content policies. Offline caching is the only thing
      // lost, and an unhandled rejection here is the first error a fresh
      // session logs, which reads as a boot failure.
    });
}

window.addEventListener('pagehide', () => {
  void import('./core/audio-handler.ts').then(({ stopAllAudioForBfcache }) => {
    stopAllAudioForBfcache();
  });
  void import('./core/services/render-service.ts')
    .then(({ resetRendererPool }) => {
      resetRendererPool({ dispose: true });
    })
    .catch(() => {});
});
