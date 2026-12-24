/**
 * Home & Launch Page Component — implements the flagship launch landing page with session resumption,
 * curated starter presets, audio source selectors, and quick-start actions.
 */

import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type SemanticDiscoveryRoute,
  semanticRouteHeading,
} from '../../../functions/discover-slugs.ts';
import { isRoomModeRequested } from '../core/room-mode.ts';
import { noteGrowthEvent } from '../core/services/preset-telemetry.ts';
import type { ResumableAudioSource } from '../core/state/last-session-store.ts';
import { getLastSession } from '../core/state/last-session-store.ts';
import { splitPresetDisplay } from '../milkdrop/preset-credit.ts';
import { resolvePresetCatalogEntry } from '../milkdrop/preset-id-resolution.ts';
import { scheduleAfterPaint } from '../utils/browser/idle-task.ts';
import { AudioSourcePanel } from './AudioSourcePanel.tsx';
import {
  getArrivalAudioSource,
  getArrivalPresetId,
  isArrivalRendererFallbackReload,
  isArrivalVisualSession,
} from './arrival-url.ts';
import { CuttlefishMascot } from './CuttlefishMascot.tsx';
import type { PresetCatalogEntry } from './contracts.ts';
import { reportLoadStatus } from './load-status.ts';
import { PresetArtwork } from './PresetArtwork.tsx';
import { SwatchGraph, SwatchNumber, useStageBandReads } from './Swatch.tsx';
import {
  resolveRendererFallbackArrival,
  resolveSharedArrival,
} from './shared-arrival.ts';
import { UiIcon } from './UiIcon.tsx';
import { useWorkspace } from './workspace-context.tsx';
import { describePresetMood, STIMS_REPO_URL } from './workspace-helpers.ts';

const RESUME_SOURCE_LABEL: Record<ResumableAudioSource, string> = {
  demo: 'demo audio',
  microphone: 'your mic',
  tab: 'tab or system audio',
  youtube: 'YouTube audio',
};

/**
 * The automation hook (`core/agent-api.ts`, `scripts/play-toy.ts`) for the
 * source a button starts. The resume CTA used to carry `data-demo-audio-btn`
 * whatever it resumed with, so `enableDemoAudio()` on a returning visitor's
 * page asked for their microphone.
 */
/**
 * What pressing Resume asks of the browser. "Resume" reads as carrying on,
 * but a microphone or a screen share is granted per visit, so the button
 * starts the permission prompt or the share picker again.
 */
const RESUME_SOURCE_NOTE: Record<ResumableAudioSource, string | null> = {
  // The demo track asks for nothing, so there is nothing to warn about.
  demo: null,
  microphone: 'Your browser asks for the microphone again.',
  tab: 'Your browser opens its screen-share picker again; tick Share audio.',
  youtube:
    'Your browser opens its screen-share picker for this tab, to hear the video.',
};

const RESUME_SOURCE_HOOK: Partial<Record<ResumableAudioSource, string>> = {
  demo: 'data-demo-audio-btn',
  microphone: 'data-mic-audio-btn',
  tab: 'data-tab-audio-btn',
};

type LaunchArrival = {
  presetId: string | null;
  audio: string | null;
  rendererFallbackReload: boolean;
  /** `?driver=` or `?config=`: a session without sound (#1788). */
  visualSession?: boolean;
};

const readLaunchArrival = (): LaunchArrival => ({
  presetId: getArrivalPresetId(),
  audio: getArrivalAudioSource(),
  rendererFallbackReload: isArrivalRendererFallbackReload(),
  visualSession: isArrivalVisualSession(),
});

/**
 * Home page with minimal launch interface.
 * Displays title, tagline, action buttons, and audio source selection.
 * Responsive layout scales from mobile (375px) to desktop (1920px+).
 *
 * Returning visitors with a resumable last session (see
 * `core/state/last-session-store.ts`) see a "Welcome back" variant that
 * pre-selects their last preset and offers a one-click resume with the
 * source they used last time.
 */
export function NewHomePage({
  // Injectable for tests: the snapshot is taken once per document, so a
  // test cannot arrive twice.
  arrival = readLaunchArrival(),
}: {
  arrival?: LaunchArrival;
} = {}) {
  const { ui, engine } = useWorkspace();
  // A room display (core/room-mode.ts) opens onto its own visuals: a past
  // visit on the room's computer must not turn it into a "Welcome back"
  // page waiting for someone to press Resume.
  const [lastSession] = useState(() =>
    isRoomModeRequested() ? null : getLastSession(),
  );
  const appliedResumeRef = useRef(false);
  const autoStartedRef = useRef(false);
  // The engine mount for a deep link waits on this (workspace-hooks.ts), so
  // the page naming the preset paints before the engine's chunks claim the
  // connection.
  useEffect(() => {
    reportLoadStatus('launch-rendered');
  }, []);

  // Set once a live session has ended, or a deep link's auto-start failed:
  // from then on a `?preset=` arrival's header gives way (see `deepLink`).
  const [deepLinkReleased, setDeepLinkReleased] = useState(false);
  const wentLiveRef = useRef(false);
  useEffect(() => {
    if (engine.audioActive) {
      wentLiveRef.current = true;
    } else if (wentLiveRef.current) {
      setDeepLinkReleased(true);
    }
  }, [engine.audioActive]);

  // The URL the visitor actually arrived on — captured at document load by
  // `arrival-url.ts`, not at component mount and not at this chunk's eval.
  // Route state is written to by the app itself (the resume effect below, and
  // preset navigation once a session is running), and reading it here made
  // those writes indistinguishable from a real `?preset=` arrival: a bare "/"
  // visit could auto-start demo audio with no click.
  //
  // Stims's own reload into WebGL carries the same `?preset=&audio=` a
  // copied link does, and is not one: it gets its own arrival below.
  const [fallbackArrival] = useState(() =>
    arrival.presetId && arrival.rendererFallbackReload
      ? resolveRendererFallbackArrival(arrival.presetId, arrival.audio)
      : null,
  );
  const [deepLinkPresetId] = useState(() =>
    fallbackArrival ? null : arrival.presetId,
  );
  // The source the link was copied from (see shared-arrival.ts). Only read
  // alongside a preset: a bare `?audio=` is the app's own route state.
  const [sharedArrival] = useState(() =>
    deepLinkPresetId
      ? resolveSharedArrival(arrival.audio)
      : resolveSharedArrival(null),
  );

  // Memoized: resolution of an id the catalog does NOT contain costs two
  // full catalog scans, and this component re-renders with workspace state.
  const resumeEntry = useMemo(
    () =>
      lastSession
        ? resolvePresetCatalogEntry(engine.catalog, lastSession.presetId)
        : null,
    [engine.catalog, lastSession],
  );

  // Pre-select the resumed preset so the existing source buttons (demo,
  // mic, tab, YouTube) start it directly — no bespoke resume plumbing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: ui.commitRoute/ui.routeState identity churns every render; the ref guard makes this idempotent.
  useEffect(() => {
    if (appliedResumeRef.current) return;
    if (ui.routeState.presetId) {
      appliedResumeRef.current = true;
      return;
    }
    if (!lastSession || !resumeEntry) return;
    appliedResumeRef.current = true;
    ui.commitRoute((current) => ({ ...current, presetId: resumeEntry.id }));
  }, [resumeEntry, lastSession]);

  // A `?preset=` link is a request to watch that preset, not to configure an
  // audio source. Social cards advertise one specific preset by name, so
  // landing those clicks on the setup form threw the arrival away. Start demo
  // audio directly instead.
  //
  // Autoplay policy may leave the AudioContext suspended because this runs
  // outside a user gesture. That is handled: `core/audio-handler.ts` installs
  // capture-phase pointerdown/touchstart/keydown listeners that resume every
  // registered context, so the visitor's first interaction unblocks sound
  // while the visuals have been running from the start.
  // Waiting for the catalog to actually contain the requested preset is the
  // point of `deepLinkEntry`, not just a readiness nicety. `handleAudioStart`
  // "heals" a request it believes is missing by substituting the featured
  // preset — and until the catalog lands, every id looks missing. Starting on
  // `engineReady` alone therefore raced the catalog and silently played a
  // different preset than the link named, which is the exact failure this
  // whole path exists to prevent.
  const deepLinkEntry = useMemo(
    () =>
      deepLinkPresetId
        ? resolvePresetCatalogEntry(engine.catalog, deepLinkPresetId)
        : null,
    [engine.catalog, deepLinkPresetId],
  );

  const fallbackEntry = useMemo(
    () =>
      fallbackArrival
        ? resolvePresetCatalogEntry(engine.catalog, fallbackArrival.presetId)
        : null,
    [engine.catalog, fallbackArrival],
  );

  // The reload stopped their audio and changed nothing visible; say why, once.
  const announceFallbackReload = useEffectEvent((notice: string) => {
    ui.setStatusMessage(notice);
  });
  useEffect(() => {
    if (fallbackArrival) announceFallbackReload(fallbackArrival.notice);
  }, [fallbackArrival]);

  const startDeepLinkSession = useEffectEvent(() => {
    void engine.handleAudioStart('demo').then((outcome) => {
      if (!outcome.ok) setDeepLinkReleased(true);
    });
    if (sharedArrival.kind !== 'offer' && sharedArrival.notice) {
      ui.setStatusMessage(sharedArrival.notice);
    }
  });

  useEffect(() => {
    if (autoStartedRef.current) return;
    if (!deepLinkPresetId) return;
    // A scene link with `?driver=` or `?config=` opens a silent session that
    // waits for Start; starting the demo track here gave it sound and two
    // audio contexts before the visitor chose either (#1788).
    if (arrival.visualSession) return;
    if (!engine.engineReady) return;
    // A resolved entry starts the named preset. A link whose id the settled
    // catalog does NOT contain must still start — handleAudioStart heals the
    // route to the featured preset and says so in a status message. Without
    // this branch a stale or renamed id (old share links, indexed search
    // results) stranded the arrival on the generic launch form with no
    // feedback at all.
    if (!deepLinkEntry && !engine.missingRequestedPreset) return;
    // A link copied from a mic, tab or YouTube session is offered as the
    // launch button instead (see `resume` below): those sources need the
    // recipient's gesture, and starting the demo over them said nothing.
    if (sharedArrival.kind === 'offer') return;
    autoStartedRef.current = true;
    // The starter catalog usually resolves the preset in this page's first
    // commit, so starting here pulled the engine's chunks in before the
    // header naming the preset had painted. Not cancelled on cleanup: once
    // decided, the start must happen even if a dependency changes first.
    scheduleAfterPaint(startDeepLinkSession);
  }, [
    deepLinkPresetId,
    arrival.visualSession,
    deepLinkEntry,
    engine.engineReady,
    engine.missingRequestedPreset,
    sharedArrival,
  ]);

  // Without attract mode (mobile, low-power) the engine only boots when this
  // is pressed, which takes seconds on a phone. A CTA that just sits there
  // reads as broken and invites rage-taps; show the in-flight state.
  const [audioStarting, setAudioStarting] = useState(false);
  const startWithFeedback = (
    source: ResumableAudioSource,
    presetId?: string,
  ) => {
    // The CTAs stay focusable while this runs (see `aria-disabled` below), so
    // a second Enter can land before the first start resolves.
    if (audioStarting) return;
    setAudioStarting(true);
    void Promise.resolve(
      engine.handleAudioStart(source, undefined, presetId ?? null),
    ).finally(() => setAudioStarting(false));
  };
  const handlePlayDemo = () => {
    noteGrowthEvent('demo-started');
    startWithFeedback('demo');
  };
  const handleBrowsePresets = () => ui.updatePanel('browse');
  const handleEditVisual = () => ui.updatePanel('editor');

  // A shared source outranks the visitor's own last session: they followed
  // a link to this preset with this source, and the sender's preset is what
  // the card should show. The entry can still be null while the catalog
  // loads (or for a stale id); the card then carries the prettified slug
  // and no artwork rather than reverting to the generic pitch.
  //
  // Any other `?preset=` link also outranks the last session. It starts the
  // preset it names, so a "Welcome back" card would describe a different
  // preset from the one starting behind it, and Resume would play the link's.
  const resume: ResumeState =
    sharedArrival.kind === 'offer' && deepLinkPresetId
      ? {
          session: { source: sharedArrival.source },
          entry: deepLinkEntry,
          title: deepLinkEntry?.title ?? prettifyPresetSlug(deepLinkPresetId),
          origin: 'shared',
        }
      : fallbackArrival
        ? fallbackArrival.resumeSource
          ? {
              session: { source: fallbackArrival.resumeSource },
              entry: fallbackEntry,
              title:
                fallbackEntry?.title ??
                prettifyPresetSlug(fallbackArrival.presetId),
              origin: 'renderer-fallback',
            }
          : null
        : lastSession && resumeEntry && !deepLinkPresetId
          ? {
              session: lastSession,
              entry: resumeEntry,
              title: resumeEntry.title,
              origin: 'last-session',
            }
          : null;
  const handleResume = () => {
    if (!resume) return;
    startWithFeedback(resume.session.source);
  };

  // A `?preset=` arrival came for one specific preset; while the engine and
  // catalog get ready (up to a few seconds on mid devices), name it instead
  // of showing the generic pitch — otherwise the page reads as "configure
  // me" and then replaces itself without explanation when demo audio
  // auto-starts. The catalog title wins once it lands; before that, the slug
  // is prettified so the wait is still acknowledged.
  //
  // The header holds until the session the arrival led to has ended, or the
  // auto-start failed. It used to drop on the first render after auto-start,
  // so the generic pitch painted in during the engine boot and again under
  // the stage's fade-in. That late paint was the page's largest contentful
  // paint, several seconds after the preset's name was already on screen.
  const deepLink =
    !resume && deepLinkPresetId && !deepLinkReleased
      ? {
          title: deepLinkEntry?.title ?? prettifyPresetSlug(deepLinkPresetId),
          entry: deepLinkEntry,
          artworkPending: !deepLinkEntry && !engine.missingRequestedPreset,
        }
      : null;

  // The preset running behind the page, named on the Edit button so it is
  // clear what "edit" opens.
  const attractTitle =
    engine.attractPreviewLive && engine.selectedPreset?.title
      ? splitPresetDisplay(
          engine.selectedPreset.title,
          engine.selectedPreset.author,
        ).title
      : null;
  const resumeNote = resume ? RESUME_SOURCE_NOTE[resume.session.source] : null;
  return (
    <section
      className="stims-shell__launch stims-shell__launch--minimal"
      data-audio-controls
      data-telemetry-surface="landing"
      aria-labelledby="stims-launch-title"
    >
      {/* A returning visitor's page is one sheet: the preset, the way in, the
          other sources and the footer, on the same card. The first visit
          keeps its cover, with the starter strips as strips of their own; on
          an upright phone it too prints as one sheet (shell-launch.css). */}
      <div
        className={
          resume
            ? 'stims-shell__launch-center stims-stock'
            : 'stims-shell__launch-center'
        }
        data-on-stage={resume ? 'true' : undefined}
        data-variant={resume ? 'resume' : deepLink ? 'deep-link' : 'launch'}
      >
        {/* The cover of the swatchbook: one sheet of black card, riveted at
            its corner, holding the promise and the way in. */}
        <div
          className={
            resume
              ? 'stims-shell__launch-cover'
              : 'stims-shell__launch-cover stims-stock'
          }
          data-on-stage={resume ? undefined : 'true'}
        >
          <Header
            resume={resume}
            deepLink={deepLink}
            discovery={ui.routeState.discovery ?? null}
            live={engine.audioActive}
          />
          <Actions
            resume={resume}
            onPlayDemo={handlePlayDemo}
            onResume={handleResume}
            isEngineReady={engine.engineReady}
            isStarting={audioStarting}
            onBrowsePresets={handleBrowsePresets}
            onEditVisual={handleEditVisual}
            showEditVisual={engine.attractPreviewLive}
            editTitle={attractTitle}
          />
          {resumeNote ? (
            <p className="stims-shell__launch-note">{resumeNote}</p>
          ) : null}
        </div>
        <AudioSources resume={resume} />
        {resume || deepLink ? null : (
          <>
            <LaunchStarterShowcase
              catalog={engine.catalog}
              onSelectPreset={(presetId) => {
                noteGrowthEvent('demo-started', presetId);
                ui.commitRoute((current) => ({ ...current, presetId }));
                if (!engine.audioActive) {
                  // The route commit above only schedules a state update; this
                  // starts from the pre-click route state, so the selected id
                  // rides along explicitly or the demo would start the
                  // previous/default preset instead.
                  startWithFeedback('demo', presetId);
                }
              }}
            />
            <LaunchSoundflowPreview
              showEditVisual={engine.attractPreviewLive}
              onEditVisual={handleEditVisual}
            />
          </>
        )}
        <ProjectMeta />
      </div>
    </section>
  );
}

type ResumeState = {
  session: { source: ResumableAudioSource };
  entry: PresetCatalogEntry | null;
  title: string;
  /**
   * `shared`: a link that carried its sender's source. `last-session`: the
   * visitor's own last session. `renderer-fallback`: the session Stims just
   * reloaded into WebGL.
   */
  origin: 'shared' | 'last-session' | 'renderer-fallback';
} | null;

type DeepLinkState = {
  title: string;
  entry: PresetCatalogEntry | null;
  /** The catalog may still resolve the preset, so its artwork may still arrive. */
  artworkPending: boolean;
} | null;

const RESUME_HEADING: Record<NonNullable<ResumeState>['origin'], string> = {
  shared: 'Shared with you',
  'last-session': 'Welcome back',
  'renderer-fallback': 'Ready to resume',
};

/** "aderrasi-potion-of-spirits" → "Aderrasi Potion Of Spirits". */
function prettifyPresetSlug(slug: string) {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The cover's transmission graph: bass, mid and treble live, lit where the
 * preset running behind the page reads them. At rest before any sound, it
 * prints as three empty columns, which is what a graph of silence is.
 */
function LaunchGraph() {
  const reads = useStageBandReads();
  return <SwatchGraph reads={reads} className="stims-shell__launch-graph" />;
}

function Header({
  resume,
  deepLink,
  discovery,
  live,
}: {
  resume: ResumeState;
  deepLink: DeepLinkState;
  /** The curated `/discover/` or `/author/` page the visitor arrived on. */
  discovery: SemanticDiscoveryRoute | null;
  /**
   * The visualizer is live. This page stays mounted behind the stage (faded
   * and inert) and the playing preset's name below the stage is the page's
   * h1, so the launch title stops being one.
   */
  live: boolean;
}) {
  const Title = live ? 'p' : 'h1';
  if (deepLink) {
    return (
      <>
        <Title id="stims-launch-title" className="stims-shell__launch-title">
          {deepLink.title}
        </Title>
        <p className="stims-shell__launch-tagline" aria-live="polite">
          Starting visualizer…
        </p>
        {/* The artwork's box is held while the catalog resolves the
            preset. Inserted on arrival, it pushed the buttons, the note and
            the source list down by its height: a layout shift of 0.05-0.15
            on every ?preset= load. */}
        {deepLink.entry ? (
          <div className="stims-shell__launch-resume-art">
            <PresetArtwork entry={deepLink.entry} compact />
          </div>
        ) : deepLink.artworkPending ? (
          <div className="stims-shell__launch-resume-art">
            <div
              className="stims-shell__preset-art"
              data-compact="true"
              aria-hidden="true"
            />
          </div>
        ) : null}
      </>
    );
  }
  if (resume) {
    // The preset itself is running in the window beside or above this card,
    // so the card prints what a picture cannot: its name, its number and its
    // maker. It used to carry a stored still as well, a frame from another
    // moment that rarely looked like the preset running next to it.
    //
    // The name is the loudest line. "Welcome back" says why this preset is
    // the one offered and leads it in small print; a curated hub page keeps
    // its collection's name at display size, as its page title does.
    const { entry } = resume;
    const display = splitPresetDisplay(resume.title, entry?.author);
    return (
      <>
        <Title
          id="stims-launch-title"
          className={
            discovery
              ? 'stims-shell__launch-title'
              : 'stims-shell__launch-title stims-shell__launch-title--lead'
          }
        >
          {discovery
            ? semanticRouteHeading(discovery)
            : RESUME_HEADING[resume.origin]}
        </Title>
        <div className="stims-shell__launch-resume-card">
          <p className="stims-shell__launch-resume-card-title">
            {display.title}
          </p>
          {entry ? (
            <p className="stims-shell__launch-resume-card-meta">
              <SwatchNumber value={entry.catalogNumber} />
              <span>
                {/* The credits in the title name every hand; the catalog's
                    author field often names only the first. */}
                {display.byline
                  ? `by ${display.byline}`
                  : describePresetMood(entry)}
              </span>
            </p>
          ) : null}
        </div>
      </>
    );
  }

  // The name is a nameplate and the headline is the promise. With the
  // wordmark as the h1 the loudest thing on the page was a word a first-time
  // visitor has never heard, and the line explaining it assumed they already
  // knew what MilkDrop was.
  //
  // A curated hub page is about its collection, which Browse shows open
  // beside this column; the heading names it, as the page title does.
  return (
    <>
      <p className="stims-shell__launch-nameplate">
        Stims
        <CuttlefishMascot active={false} placement="nameplate" />
      </p>
      <Title id="stims-launch-title" className="stims-shell__launch-title">
        {discovery
          ? semanticRouteHeading(discovery)
          : 'A music visualizer you can open up'}
      </Title>
      <LaunchGraph />
      <p className="stims-shell__launch-tagline">
        {discovery
          ? discovery.description
          : 'Play music, see how it shapes a MilkDrop preset, and edit the code live.'}
      </p>
    </>
  );
}

interface ActionsProps {
  resume: ResumeState;
  onPlayDemo: () => void;
  onResume: () => void;
  isEngineReady: boolean;
  isStarting: boolean;
  onBrowsePresets: () => void;
  onEditVisual: () => void;
  showEditVisual: boolean;
  /** The running preset's display title, when one is known. */
  editTitle: string | null;
}

function Actions({
  resume,
  onPlayDemo,
  onResume,
  isEngineReady,
  isStarting,
  onBrowsePresets,
  onEditVisual,
  showEditVisual,
  editTitle,
}: ActionsProps) {
  const engineStatusId = useId();
  const ctaRef = useRef<HTMLButtonElement>(null);
  // The CTA is disabled until the engine reports ready, so a plain autoFocus
  // would focus a button that can't yet be activated. Move focus the moment
  // it becomes enabled instead — but only if nothing has claimed focus since
  // mount (no Tab press, no click elsewhere), so a keyboard user landing here
  // needs exactly one Enter, without ever stealing focus from someone who's
  // already interacting with the page.
  const focusClaimedRef = useRef(false);
  useEffect(() => {
    const claim = () => {
      focusClaimedRef.current = true;
    };
    document.addEventListener('focusin', claim);
    document.addEventListener('pointerdown', claim);
    document.addEventListener('keydown', claim);
    return () => {
      document.removeEventListener('focusin', claim);
      document.removeEventListener('pointerdown', claim);
      document.removeEventListener('keydown', claim);
    };
  }, []);
  // Focus placed by the page, not by the visitor, carries no ring until a
  // key is pressed. Chrome treats load-time programmatic focus as
  // :focus-visible, so the ring was in every first impression of the page
  // and read as a pressed state; the first keystroke brings it back.
  const [quietFocus, setQuietFocus] = useState(false);
  useEffect(() => {
    if (isEngineReady && !focusClaimedRef.current) {
      // preventScroll matters on a phone held sideways: the hero is taller
      // than the viewport there, so a plain focus() scrolled it 161px and the
      // page opened mid-headline, with the wordmark unreachable above. Focus
      // is still where a keyboard visitor needs it; the scroll is not.
      ctaRef.current?.focus({ preventScroll: true });
      setQuietFocus(true);
    }
  }, [isEngineReady]);
  useEffect(() => {
    if (!quietFocus) return;
    const reveal = () => setQuietFocus(false);
    document.addEventListener('keydown', reveal, true);
    return () => document.removeEventListener('keydown', reveal, true);
  }, [quietFocus]);
  const ctaFocusProps = {
    'data-quiet-focus': quietFocus ? 'true' : undefined,
    onBlur: () => setQuietFocus(false),
  };
  const resumeHook = resume ? RESUME_SOURCE_HOOK[resume.session.source] : null;
  return (
    <div className="stims-shell__launch-actions-minimal">
      {resume ? (
        <button
          ref={ctaRef}
          id="use-demo-audio"
          {...(resumeHook ? { [resumeHook]: 'true' } : {})}
          type="button"
          className="stims-shell__launch-cta"
          // Disabled only *before* it can be used. Going `disabled` on press
          // instead — which is what "Starting…" used to do — makes the
          // browser blur the button the user just activated: focus drops to
          // `<body>`, the "Starting…"/busy state is never announced because
          // nothing is focused to announce it, and the next Tab restarts at
          // the top of the document. `aria-disabled` states the same thing
          // without taking focus away; `startWithFeedback` ignores the
          // repeat press that leaves possible.
          disabled={!isEngineReady}
          aria-disabled={isStarting || undefined}
          aria-busy={isStarting}
          aria-describedby={!isEngineReady ? engineStatusId : undefined}
          onClick={onResume}
          {...ctaFocusProps}
        >
          {isStarting
            ? 'Starting…'
            : `${resume.origin === 'shared' ? 'Start' : 'Resume'} with ${RESUME_SOURCE_LABEL[resume.session.source]}`}
        </button>
      ) : (
        <button
          ref={ctaRef}
          id="use-demo-audio"
          data-demo-audio-btn="true"
          type="button"
          className="stims-shell__launch-cta"
          // Disabled only *before* it can be used. Going `disabled` on press
          // instead — which is what "Starting…" used to do — makes the
          // browser blur the button the user just activated: focus drops to
          // `<body>`, the "Starting…"/busy state is never announced because
          // nothing is focused to announce it, and the next Tab restarts at
          // the top of the document. `aria-disabled` states the same thing
          // without taking focus away; `startWithFeedback` ignores the
          // repeat press that leaves possible.
          disabled={!isEngineReady}
          aria-disabled={isStarting || undefined}
          aria-busy={isStarting}
          aria-describedby={!isEngineReady ? engineStatusId : undefined}
          onClick={onPlayDemo}
          {...ctaFocusProps}
        >
          {isStarting ? 'Starting…' : 'Play demo'}
        </button>
      )}
      {/* Buttons above go disabled when the preset catalog failed to
          download (engineReady in workspace-shell-hooks.ts is exactly "no
          catalog error"). This used to promise "Audio engine is starting.
          This will unlock in a moment." — true only if the background
          full-catalog load later succeeds, and a wait forever when it does
          not. Say what failed and give the one thing that can fix it; the
          buttons still unlock on their own if the retry lands. */}
      {!isEngineReady ? (
        <p
          id={engineStatusId}
          className="stims-shell__launch-status"
          aria-live="polite"
        >
          The preset list didn&rsquo;t download. Check your connection, then{' '}
          <button
            type="button"
            className="stims-shell__launch-status-action"
            onClick={() => window.location.reload()}
          >
            reload
          </button>
          .
        </p>
      ) : null}
      {/* The same pair on every variant of this page. The returning visitor
          used to get Browse as an underlined text link under the sources
          while first-time visitors got it as a button beside Play, so one
          action had two ranks and two looks depending on history. */}
      <button
        type="button"
        className="stims-shell__launch-secondary"
        onClick={onBrowsePresets}
      >
        Browse presets
      </button>
      {/* The promise above ("Open one to see which sounds drive it, then
          change its code while it runs") had no control on this page that
          kept it: the only ways into the editor were the E key and a dock
          button that appears after audio starts. Offer the promise's own
          action here, by pointer. Only while the attract preview is actually
          running — on low-power devices and phones nothing is on stage to
          open up yet, and an Edit button with nothing behind it is a dead
          end (the phone editor also covers the whole stage; see
          docs/PRODUCT_MOMENTS.md). */}
      {showEditVisual ? (
        <button
          type="button"
          className="stims-shell__launch-secondary"
          data-action="open-editor"
          onClick={onEditVisual}
        >
          {/* The card above already names a returning visitor's preset. */}
          {resume
            ? 'Edit this preset'
            : editTitle
              ? `Edit ${editTitle}`
              : 'Edit the preset behind this page'}
        </button>
      ) : null}
      {/* Demo audio is not the visitor's own audio, so it does not belong
          among "use a different source". For someone resuming with a real
          source it is the no-permission escape hatch, and lives here as a
          small action under the pair. */}
      {resume && resume.session.source !== 'demo' ? (
        <button
          type="button"
          className="stims-shell__launch-demo-link"
          data-demo-audio-btn="true"
          disabled={!isEngineReady}
          aria-disabled={isStarting || undefined}
          aria-busy={isStarting}
          onClick={onPlayDemo}
        >
          Play demo audio instead (no permission needed)
        </button>
      ) : null}
    </div>
  );
}

/**
 * The alternatives to the primary CTA, as a row of compact chips on every
 * variant of the page.
 *
 * The pitch is "press one button and it plays", so the alternatives are
 * ranked by size alone: a chip each, under the buttons. They used to be a
 * flat stack of cards (six ways to start, none ranked), then a disclosure on
 * the first visit. The disclosure hid them behind a 6px triangle, grew the
 * page by a full card grid when opened (which re-centred the column and
 * moved everything the visitor was reading), and its summary promised a
 * Spotify option that was really the tab-audio card.
 *
 * Demo audio is never a chip: on a first visit it is the primary button, and
 * for a returning visitor it is the small no-permission action under Resume
 * (see `Actions`). Their usual source is the primary button too, so it is
 * not offered again here under another name.
 */
function AudioSources({ resume }: { resume: ResumeState }) {
  return (
    <div className="stims-shell__launch-sources-inline">
      <AudioSourcePanel
        showHelp={false}
        layout="chips"
        heading={resume ? 'Use a different source' : 'Connect your audio'}
        omitSources={resume ? ['demo', resume.session.source] : ['demo']}
      />
    </div>
  );
}

// The first presets a new visitor is offered, so none may be rated over the
// flash limit (workspace-first-fold-actions.test.tsx checks the catalog).
export const STARTER_SHOWCASE_PRESETS: readonly {
  id: string;
  vibe: string;
}[] = [
  { id: 'shifter-curlique', vibe: 'Cosmic swirl' },
  { id: 'eos-glowsticks-v2-03-music', vibe: 'Neon trails' },
  { id: 'eos-phat-dark-heart', vibe: 'Mirrored petals' },
  { id: 'eos-starburst-05-phasing', vibe: 'Streaking light' },
];

function LaunchStarterShowcase({
  catalog,
  onSelectPreset,
}: {
  catalog: readonly PresetCatalogEntry[];
  onSelectPreset: (presetId: string) => void;
}) {
  return (
    <section
      className="stims-shell__launch-showcase"
      aria-labelledby="starter-showcase-heading"
    >
      <h2 id="starter-showcase-heading" className="stims-shell__section-label">
        Start from a classic
      </h2>
      <div className="stims-shell__launch-showcase-grid">
        {STARTER_SHOWCASE_PRESETS.map((item) => {
          const entry = resolvePresetCatalogEntry(catalog, item.id);
          const rawTitle = entry?.title ?? prettifyPresetSlug(item.id);
          const display = splitPresetDisplay(rawTitle, entry?.author);
          return (
            <button
              key={item.id}
              type="button"
              className="stims-shell__launch-starter-card stims-stock"
              data-on-stage="true"
              aria-label={`Play ${display.title} (${item.vibe})`}
              onClick={() => onSelectPreset(item.id)}
            >
              <span className="stims-shell__launch-starter-spec">
                <SwatchNumber value={entry?.catalogNumber} />
                <span className="stims-shell__launch-starter-vibe">
                  {item.vibe}
                </span>
              </span>
              <div className="stims-shell__launch-starter-thumb">
                {entry ? (
                  <PresetArtwork entry={entry} compact />
                ) : (
                  <div
                    className="stims-shell__preset-art"
                    data-compact="true"
                    aria-hidden="true"
                  />
                )}
                <span
                  className="stims-shell__launch-starter-play"
                  aria-hidden="true"
                >
                  <UiIcon
                    name="play"
                    className="stims-icon-slot stims-icon-slot--sm"
                  />
                </span>
              </div>
              <div className="stims-shell__launch-starter-info">
                <span className="stims-shell__launch-starter-title">
                  {display.title}
                </span>
                {display.byline ? (
                  <span className="stims-shell__launch-starter-byline">
                    {display.byline}
                  </span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function LaunchSoundflowPreview({
  showEditVisual,
  onEditVisual,
}: {
  showEditVisual: boolean;
  onEditVisual: () => void;
}) {
  return (
    <section
      className="stims-shell__launch-soundflow"
      aria-labelledby="soundflow-preview-heading"
    >
      <div className="stims-shell__launch-soundflow-header">
        <h2
          id="soundflow-preview-heading"
          className="stims-shell__section-label"
        >
          How sound drives a preset
        </h2>
        {showEditVisual ? (
          <button
            type="button"
            className="stims-shell__launch-soundflow-edit"
            data-action="open-editor"
            onClick={onEditVisual}
          >
            <UiIcon
              name="pencil"
              className="stims-icon-slot stims-icon-slot--sm"
            />
            Open the editor
          </button>
        ) : null}
      </div>
      {/* These three lines are illustrations, not the preset running
          behind the page. The heading used to say "Live", and the button
          beside it opened an editor holding entirely different code. */}
      <p className="stims-shell__launch-soundflow-note">
        {showEditVisual
          ? 'These are simplified examples. The editor shows the real equations behind this page.'
          : 'These are simplified examples. The editor shows any preset’s real equations.'}
      </p>
      <div className="stims-shell__launch-soundflow-cards">
        <div className="stims-shell__launch-soundflow-card">
          <div className="stims-shell__launch-soundflow-band" data-band="bass">
            Bass
          </div>
          <div className="stims-shell__launch-soundflow-detail">
            <code className="stims-shell__launch-soundflow-code">
              zoom = 1.0 + 0.08 * bass_att
            </code>
            <span className="stims-shell__launch-soundflow-effect">
              Zooms the picture
            </span>
          </div>
        </div>
        <div className="stims-shell__launch-soundflow-card">
          <div className="stims-shell__launch-soundflow-band" data-band="mid">
            Mid
          </div>
          <div className="stims-shell__launch-soundflow-detail">
            <code className="stims-shell__launch-soundflow-code">
              warp = 0.02 * mid_att
            </code>
            <span className="stims-shell__launch-soundflow-effect">
              Bends the picture
            </span>
          </div>
        </div>
        <div className="stims-shell__launch-soundflow-card">
          <div
            className="stims-shell__launch-soundflow-band"
            data-band="treble"
          >
            Treble
          </div>
          <div className="stims-shell__launch-soundflow-detail">
            <code className="stims-shell__launch-soundflow-code">
              rot = 0.01 * sin(treb)
            </code>
            <span className="stims-shell__launch-soundflow-effect">
              Turns the picture
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Closes the launch column with the project's provenance. Deliberately muted —
 * the repository is a fact about Stims, not a competing call to action.
 */
function ProjectMeta() {
  return (
    <footer className="stims-shell__launch-footer">
      <p className="stims-shell__launch-meta">
        <a
          className="stims-shell__launch-meta-link"
          href="/whats-new/"
          target="_blank"
          rel="noopener noreferrer"
        >
          <UiIcon name="megaphone" className="stims-shell__launch-meta-icon" />
          What's new
        </a>
        <a
          className="stims-shell__launch-meta-link"
          href={STIMS_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => noteGrowthEvent('github-clicked')}
        >
          <UiIcon name="github" className="stims-shell__launch-meta-icon" />
          Open source on GitHub
        </a>
      </p>
      {/* Same register as the GitHub line: a fact about the product, stated
          once, so the beacons described in docs/PRODUCT_MOMENTS.md are not a
          secret. */}
      <p className="stims-shell__launch-meta stims-shell__launch-meta-note">
        Stims counts anonymous usage events, with no account attached.
      </p>
    </footer>
  );
}
