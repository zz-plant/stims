/**
 * Audio Source Panel Component — provides user interface controls for switching live audio
 * input sources: demo tracks, microphone capture, system tab audio, local files, and YouTube streams.
 */

import type { ClipboardEvent } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { parseYouTubeVideoReference } from '../ui/youtube-controller.ts';
import {
  canOpenExternalBrowser,
  isInAppBrowser,
  isMobileDevice,
  openExternalBrowser,
} from '../utils/browser/device-detect.ts';
import { displayAudioCapture } from './display-audio-capture.ts';
import {
  AUDIO_FILE_ACCEPT,
  type FilePlaylistSnapshot,
  getActiveFileAudioName,
  getActiveFilePlaylist,
  nextFileTrack,
  playAudioFiles,
  previousFileTrack,
  subscribeFilePlaylist,
} from './file-audio.ts';
import { useTwoStepConfirm } from './hooks/use-two-step-confirm.ts';
import { UiIcon } from './UiIcon.tsx';
import {
  useWorkspace,
  type WorkspaceContextValue,
} from './workspace-context.tsx';

/** Every source the panel can offer, by the id its button starts. */
export type AudioSourceId = 'demo' | 'microphone' | 'file' | 'tab' | 'youtube';

type AudioSourcePanelProps = {
  showHelp?: boolean;
  /**
   * `cards` (default): one card per source with a line of copy, for the
   * Settings sheet and the first-visit launch page.
   * `chips`: one compact icon-and-name button per source, wrapped on one
   * line. For surfaces where a primary button is already on screen and these
   * are its alternatives — a card each with a subtitle would out-weigh it.
   * The YouTube link field, which needs typing, opens from a chip of its
   * own instead of sitting expanded above the others.
   */
  layout?: 'cards' | 'chips';
  /** Section heading; "Audio source" unless the surface ranks these as alternatives. */
  heading?: string;
  /**
   * Sources not to offer — a source the surrounding surface already starts
   * from its own button (the returning visitor's "Resume with your mic")
   * must not appear a second time a few lines down under another name.
   */
  omitSources?: readonly AudioSourceId[];
};

/**
 * One device enumeration at a time, shared by every mount of this panel.
 *
 * This panel renders twice concurrently — once in the home hero, which stays
 * mounted for the whole session, and once in Settings — so a per-instance
 * effect asked the browser for the device list twice on every Settings open.
 * enumerateDevices also prompts a permission-state check in some browsers,
 * making the duplicate more than just wasted work.
 *
 * The shared list is read again when it can have changed: the browser
 * reports a device change, or the microphone was just allowed. Until that
 * permission Chrome lists one unnamed input, so a list kept from page load
 * never offered the microphone picker or a microphone plugged in later.
 */
let audioInputsPromise: Promise<MediaDeviceInfo[]> | null = null;
const audioInputsListeners = new Set<() => void>();
let watchedMediaDevices: MediaDevices | null = null;

function listAudioInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return Promise.resolve([]);
  audioInputsPromise ??= navigator.mediaDevices
    .enumerateDevices()
    .then((devices) => devices.filter((d) => d.kind === 'audioinput'))
    .catch(() => []);
  return audioInputsPromise;
}

function refreshAudioInputs() {
  audioInputsPromise = null;
  for (const listener of audioInputsListeners) listener();
}

function subscribeAudioInputs(listener: () => void) {
  const mediaDevices = navigator.mediaDevices;
  if (
    mediaDevices &&
    mediaDevices !== watchedMediaDevices &&
    typeof mediaDevices.addEventListener === 'function'
  ) {
    watchedMediaDevices = mediaDevices;
    mediaDevices.addEventListener('devicechange', refreshAudioInputs);
  }
  audioInputsListeners.add(listener);
  return () => {
    audioInputsListeners.delete(listener);
  };
}

/** m:ss, or h:mm:ss once a video runs past an hour. */
function formatPlaybackTime(totalSeconds: number) {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`
    : `${minutes}:${paddedSeconds}`;
}

/**
 * The one note under the sources. It used to be up to four stacked lines
 * (what each chip opens, that a pick replaces the playing source, which
 * sources need Chrome, where the sound goes), and together they buried the
 * two things a visitor checks before pressing: will the browser ask, and
 * does the audio leave the page.
 *
 * Only chips name the prompt, because a card says it on its own subtitle
 * line. The file picker goes unnamed; nobody is surprised by one.
 *
 * "Never uploaded" is literal: the analyser runs in this page, and the audio
 * match sends a three-phrase description of the levels ("high motion"),
 * never the audio.
 */
function describeSourceNote(
  chips: boolean,
  offers: (source: AudioSourceId) => boolean,
  canCaptureDisplayAudio: boolean,
  displayCaptureDropsAudio: boolean,
): string {
  const sentences: string[] = [];
  const asked = [
    offers('microphone') ? 'the microphone' : null,
    canCaptureDisplayAudio && offers('tab') ? 'a tab' : null,
    canCaptureDisplayAudio && offers('youtube') ? 'YouTube' : null,
  ].filter((name): name is string => name !== null);
  if (chips && asked.length > 0) {
    const list =
      asked.length > 1
        ? `${asked.slice(0, -1).join(', ')} or ${asked[asked.length - 1]}`
        : asked[0];
    sentences.push(`Your browser asks before Stims hears ${list}.`);
  }
  if (displayCaptureDropsAudio && (offers('tab') || offers('youtube'))) {
    sentences.push('Tab, system and YouTube audio need Chrome or Edge.');
  }
  sentences.push('Sound is analysed in this browser and never uploaded.');
  return sentences.join(' ');
}

/**
 * The element the YouTube player mounts into. Its own component so the
 * workspace's ref is attached here rather than in AudioSourcePanel: a ref
 * read off the `ui` object as a JSX `ref` made React Compiler treat every
 * other `ui` field as a ref too, and skip the panel (#1540).
 */
function YouTubePreviewHost({
  id,
  host,
}: {
  id: string;
  host: WorkspaceContextValue['youtubePreviewRef'];
}) {
  return (
    <div id={id} ref={host} className="stims-shell__youtube-preview" hidden>
      <div data-youtube-player></div>
    </div>
  );
}

export function AudioSourcePanel({
  showHelp = true,
  layout = 'cards',
  heading = 'Audio source',
  omitSources = [],
}: AudioSourcePanelProps) {
  const chips = layout === 'chips';
  const offers = (source: AudioSourceId) => !omitSources.includes(source);
  const sourcePanelId = useId();
  const youtubeBlockId = `${sourcePanelId}-youtube-block`;
  const sourceHeadingId = `${sourcePanelId}-source-heading`;
  const engineStatusId = `${sourcePanelId}-engine-status`;
  const youtubeInputId = `${sourcePanelId}-youtube-url`;
  const youtubeFeedbackId = `${sourcePanelId}-youtube-feedback`;
  const youtubeContainerId = `${sourcePanelId}-youtube-player-container`;
  const disabledDescription = engineStatusId;
  const { ui, engine } = useWorkspace();
  const engineReady = engine.engineReady;
  const onAudioStart = (
    source: 'demo' | 'microphone' | 'tab' | 'youtube',
    deviceId?: string,
  ) => engine.handleAudioStart(source, deviceId);
  const onLoadRecentYouTubeVideo = (videoId: string) =>
    engine.loadRecentYouTubeVideo(videoId, () => onAudioStart('youtube'));
  const onYoutubeUrlChange = ui.setYoutubeUrl;
  const onYoutubeUrlKeyDown = engine.handleYoutubeUrlKeyDown;
  const recentYouTubeVideos = ui.recentYouTubeVideos;
  const youtubeCanLoad = ui.youtubeCanLoad;
  const youtubeFeedback = ui.youtubeFeedback;
  const youtubeInputInvalid = ui.youtubeInputInvalid;
  const youtubeLoading = ui.youtubeLoading;
  const youtubeReady = ui.youtubeReady;
  const youtubeTransport = ui.youtubeTransport;
  const youtubeTransportControls = ui.youtubeTransportControls;
  const youtubeUrl = ui.youtubeUrl;

  const clearRecentConfirm = useTwoStepConfirm(() =>
    engine.clearRecentYouTubeVideos(),
  );

  const fileCardId = `${sourcePanelId}-file-card`;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Seeded from the session, not from nothing: this panel mounts twice and
  // the Settings copy is remounted on every open, so starting empty made it
  // offer to pick a track that was already playing.
  const [fileState, setFileState] = useState<{
    name: string;
    error: string | null;
    loading: boolean;
  } | null>(() => {
    const playing = getActiveFileAudioName();
    return playing ? { name: playing, error: null, loading: false } : null;
  });
  const [playlist, setPlaylist] = useState<FilePlaylistSnapshot | null>(() =>
    getActiveFilePlaylist(),
  );
  useEffect(() => {
    return subscribeFilePlaylist(setPlaylist);
  }, []);
  const [dragActive, setDragActive] = useState(false);

  // One handle at a time: picking a second track must tear the first one's
  // graph down, or both keep playing into the analyser at once.
  const playFile = async (files: File[]) => {
    const result = await playAudioFiles(
      files,
      {
        routeState: ui.routeState,
        commitRoute: ui.commitRoute,
        startAudioSource: engine.startAudioSource,
      },
      (name) => setFileState({ name, error: null, loading: true }),
    );
    if (!result.ok) {
      setFileState({ name: result.name, error: result.error, loading: false });
      return;
    }
    setFileState({ name: result.name, error: null, loading: false });
    ui.setStatusMessage(
      result.count > 1
        ? `Playing ${result.name} (1 of ${result.count})`
        : `Playing ${result.name}`,
    );
  };

  const handOffToBrowser = async () => {
    const result = await openExternalBrowser();
    if (result === 'opened') return;
    ui.setStatusMessage(
      result === 'copied'
        ? 'Link copied. Open Safari or Chrome and paste it there.'
        : "Couldn't copy the link. Use this app's menu to open the page in your browser.",
    );
  };

  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const mobileDevice = isMobileDevice();

  useEffect(() => {
    if (mobileDevice) return;
    const unmounted = new AbortController();
    const load = () => {
      void listAudioInputs().then((inputs) => {
        if (unmounted.signal.aborted) return;
        setAudioDevices(inputs);
        // Keep the choice while its device is listed. The list read before
        // permission has no real ids, so a choice from it names nothing.
        setSelectedDeviceId((current) =>
          inputs.some((device) => device.deviceId === current)
            ? current
            : (inputs[0]?.deviceId ?? ''),
        );
      });
    };
    load();
    const unsubscribe = subscribeAudioInputs(load);
    return () => {
      unmounted.abort();
      unsubscribe();
    };
  }, [mobileDevice]);

  const { displayCaptureDropsAudio, canCaptureDisplayAudio } =
    displayAudioCapture();

  const handlePlayYouTube = () => {
    if (youtubeReady) {
      void onAudioStart('youtube');
    } else {
      // Deliberately NOT chaining capture onto the load: getDisplayMedia
      // needs transient user activation, and by the time an async load
      // finishes the Load click's activation may have expired (silent
      // failure). The button morphs to "Start capture" in place, focus is
      // still on it, so the deterministic path costs one Enter press.
      void engine.loadYouTubePreview(youtubeUrl);
    }
  };

  // A pasted link that parses is a load request — start it without waiting
  // for a Load click. Typed input still goes through the Load button. The
  // default paste action is left alone so the field updates as usual.
  const handleYoutubeUrlPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (youtubeLoading) {
      return;
    }
    const pastedText = event.clipboardData.getData('text');
    if (!pastedText.trim()) {
      return;
    }
    const input = event.currentTarget;
    const selectionStart = input.selectionStart ?? input.value.length;
    const selectionEnd = input.selectionEnd ?? input.value.length;
    const nextValue =
      input.value.slice(0, selectionStart) +
      pastedText +
      input.value.slice(selectionEnd);
    if (!parseYouTubeVideoReference(nextValue)) {
      return;
    }
    void engine.loadYouTubePreview(nextValue);
  };

  const isAppBrowser = isInAppBrowser();

  // In the chip layout the link field is closed until its chip is pressed —
  // unless a link is already in flight, which must stay visible to be
  // finished (paste-to-load, "Start capture", the transport).
  const [youtubeOpened, setYoutubeOpened] = useState(false);
  const youtubeInputRef = useRef<HTMLInputElement | null>(null);
  const offersYouTube = canCaptureDisplayAudio && offers('youtube');
  const youtubeVisible =
    offersYouTube &&
    (!chips || youtubeOpened || youtubeReady || youtubeUrl.trim() !== '');
  useEffect(() => {
    if (chips && youtubeOpened) {
      youtubeInputRef.current?.focus();
    }
  }, [chips, youtubeOpened]);
  const cardClassName = chips
    ? 'stims-shell__source-card stims-shell__source-card--chip'
    : 'stims-shell__source-card';

  const youtubeBlock = (
    <div
      id={youtubeBlockId}
      className="stims-shell__youtube stims-shell__youtube-primary"
      hidden={!youtubeVisible}
    >
      <label className="stims-shell__field-label" htmlFor={youtubeInputId}>
        YouTube link
      </label>
      <div className="stims-shell__youtube-row">
        <input
          ref={youtubeInputRef}
          id={youtubeInputId}
          className="stims-shell__input"
          type="url"
          placeholder="Paste a YouTube link…"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          inputMode="url"
          spellCheck={false}
          data-youtube-url-input="true"
          aria-describedby={
            !engineReady
              ? `${youtubeFeedbackId} ${disabledDescription}`
              : youtubeFeedbackId
          }
          aria-invalid={youtubeInputInvalid}
          value={youtubeUrl}
          onChange={(event) => onYoutubeUrlChange(event.target.value)}
          onKeyDown={(e) =>
            onYoutubeUrlKeyDown(e, () => onAudioStart('youtube'))
          }
          onPaste={handleYoutubeUrlPaste}
        />
        <button
          id={`${sourcePanelId}-load-youtube`}
          data-youtube-load-btn="true"
          className="cta-button primary"
          type="button"
          disabled={!engineReady || !youtubeCanLoad || youtubeLoading}
          aria-disabled={!engineReady || !youtubeCanLoad || youtubeLoading}
          aria-describedby={!engineReady ? disabledDescription : undefined}
          aria-busy={youtubeLoading}
          onClick={handlePlayYouTube}
        >
          {youtubeLoading ? (
            <>
              <UiIcon
                name="spinner"
                className="stims-shell__button-icon stims-icon-slot stims-icon-slot--sm"
              />
              Loading…
            </>
          ) : youtubeReady ? (
            // The second press opens the browser's screen-share picker: the
            // video plays in this tab, so its sound arrives as a share of
            // the tab. "Start capture" did not say a picker was coming.
            "Share this tab's audio"
          ) : (
            'Load'
          )}
        </button>
      </div>
      <p
        id={youtubeFeedbackId}
        className="stims-shell__youtube-feedback"
        data-state={
          youtubeInputInvalid ? 'invalid' : youtubeReady ? 'ready' : 'idle'
        }
        aria-live="polite"
        aria-atomic="true"
      >
        {youtubeFeedback}
      </p>
      {youtubeTransport ? (
        <fieldset
          className="stims-shell__youtube-transport"
          aria-label="YouTube playback"
        >
          <button
            type="button"
            className="stims-shell__transport-button"
            onClick={() => youtubeTransportControls.nudge(-10)}
            aria-label="Back 10 seconds"
          >
            −10s
          </button>
          <button
            type="button"
            className="stims-shell__transport-button"
            onClick={() =>
              youtubeTransport.paused
                ? youtubeTransportControls.play()
                : youtubeTransportControls.pause()
            }
          >
            {youtubeTransport.paused ? 'Play' : 'Pause'}
          </button>
          <button
            type="button"
            className="stims-shell__transport-button"
            onClick={() => youtubeTransportControls.nudge(10)}
            aria-label="Forward 10 seconds"
          >
            +10s
          </button>
          <input
            className="stims-shell__transport-scrubber"
            type="range"
            min={0}
            max={Math.floor(youtubeTransport.durationSeconds)}
            value={Math.floor(youtubeTransport.currentSeconds)}
            aria-label="Seek"
            aria-valuetext={formatPlaybackTime(youtubeTransport.currentSeconds)}
            onChange={(event) =>
              youtubeTransportControls.seekTo(Number(event.target.value))
            }
          />
          <span className="stims-shell__transport-time">
            {formatPlaybackTime(youtubeTransport.currentSeconds)} /{' '}
            {formatPlaybackTime(youtubeTransport.durationSeconds)}
          </span>
        </fieldset>
      ) : null}
      {recentYouTubeVideos.length > 0 ? (
        <div className="stims-shell__youtube-recent">
          <div className="stims-shell__youtube-recent-header">
            <p className="stims-shell__field-label">Recent videos</p>
            <button
              type="button"
              className="stims-shell__clear-filters stims-shell__clear-filters--compact"
              onClick={clearRecentConfirm.press}
              onBlur={clearRecentConfirm.disarm}
              data-armed={clearRecentConfirm.armed ? 'true' : undefined}
            >
              {clearRecentConfirm.armed
                ? 'Clear the list for good'
                : 'Clear recent videos'}
            </button>
          </div>
          <div className="stims-shell__chip-list">
            {recentYouTubeVideos.map((video) => (
              <button
                key={video.id}
                type="button"
                className="stims-shell__chip stims-shell__chip--media"
                aria-label={`Play ${video.title}; opens the screen-share picker`}
                title="Loads the video, then opens the screen-share picker for this tab"
                onClick={() => onLoadRecentYouTubeVideo(video.id)}
              >
                {video.thumbnail ? (
                  <img
                    className="stims-shell__chip-thumb"
                    src={video.thumbnail}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                ) : null}
                <span className="stims-shell__chip-copy">
                  <strong>{video.title}</strong>
                  {video.author ? <span>{video.author}</span> : null}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <YouTubePreviewHost id={youtubeContainerId} host={ui.youtubePreviewRef} />
    </div>
  );

  const fileCopy = fileState?.loading
    ? 'Loading…'
    : fileState?.error
      ? fileState.error
      : playlist && playlist.totalTracks > 1
        ? `Track ${playlist.currentIndex + 1} of ${playlist.totalTracks}: ${playlist.currentTrackName}`
        : fileState
          ? `Playing ${fileState.name}`
          : 'Pick a track, or drop files here';

  const sourceGrid = (
    <div
      className={
        chips
          ? 'stims-shell__source-grid stims-shell__source-grid--chips'
          : 'stims-shell__source-grid'
      }
    >
      {offers('demo') ? (
        <button
          id={`${sourcePanelId}-use-demo-audio-card`}
          data-demo-audio-btn="true"
          type="button"
          className={cardClassName}
          disabled={!engineReady}
          aria-describedby={!engineReady ? disabledDescription : undefined}
          onClick={() => onAudioStart('demo')}
        >
          <UiIcon
            name="pulse"
            className="stims-shell__source-card-icon stims-icon-slot"
          />
          <strong>Demo audio</strong>
          {chips ? null : <span>No permission needed</span>}
        </button>
      ) : null}
      {offers('microphone') ? (
        <button
          id={`${sourcePanelId}-start-audio-btn`}
          data-mic-audio-btn="true"
          type="button"
          className={cardClassName}
          disabled={!engineReady}
          aria-describedby={!engineReady ? disabledDescription : undefined}
          onClick={() =>
            void onAudioStart(
              'microphone',
              mobileDevice ? undefined : selectedDeviceId || undefined,
            ).then((outcome) => {
              // Allowing the microphone gives the inputs their names and ids.
              if (outcome.ok && !mobileDevice) refreshAudioInputs();
            })
          }
        >
          <UiIcon
            name="mic"
            className="stims-shell__source-card-icon stims-icon-slot"
          />
          <strong>Microphone</strong>
          {chips ? null : (
            <span>Asks for microphone access; hears the room</span>
          )}
        </button>
      ) : null}
      {offers('microphone') && audioDevices.length > 1 ? (
        <label className="stims-shell__device-select">
          <span className="stims-shell__field-label">Microphone</span>
          <select
            className="stims-shell__input"
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
          >
            {audioDevices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label || `Microphone ${device.deviceId.slice(0, 8)}`}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <button
        type="button"
        // No hardcoded id: this panel mounts twice at once (home + Settings),
        // so the sibling cards' fixed ids are already duplicated in the DOM.
        // The data-attribute is the automation hook here, matching
        // data-demo-audio-btn — which exists for exactly this reason.
        id={fileCardId}
        data-file-audio-btn="true"
        className={cardClassName}
        data-drag-active={dragActive || undefined}
        disabled={!engineReady || fileState?.loading}
        aria-describedby={!engineReady ? disabledDescription : undefined}
        onClick={() => fileInputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          const files = event.dataTransfer.files;
          if (files && files.length > 0) void playFile(Array.from(files));
        }}
      >
        <UiIcon
          name="music"
          className="stims-shell__source-card-icon stims-icon-slot"
        />
        <strong>Audio file</strong>
        {chips ? null : <span>{fileCopy}</span>}
      </button>
      {/* Outside the button: a file input nested in a button swallows the
            click that is meant to open the picker. */}
      <input
        ref={fileInputRef}
        type="file"
        accept={AUDIO_FILE_ACCEPT}
        multiple
        className="stims-shell__sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = event.target.files;
          if (files && files.length > 0) void playFile(Array.from(files));
          // Clear so re-picking the same file fires change again.
          event.target.value = '';
        }}
      />
      {canCaptureDisplayAudio && offers('tab') ? (
        <button
          type="button"
          id={`${sourcePanelId}-use-tab-audio`}
          data-tab-audio-btn="true"
          className={cardClassName}
          disabled={!engineReady}
          aria-describedby={!engineReady ? disabledDescription : undefined}
          onClick={() => onAudioStart('tab')}
        >
          <UiIcon
            name="video"
            className="stims-shell__source-card-icon stims-icon-slot"
          />
          <strong>{chips ? 'Tab / system' : 'Tab or system audio'}</strong>
          {chips ? null : (
            <span>
              Opens the share picker: any tab, Spotify, or system audio
            </span>
          )}
        </button>
      ) : null}
      {chips && offersYouTube ? (
        <button
          type="button"
          className={cardClassName}
          aria-expanded={youtubeVisible}
          aria-controls={youtubeBlockId}
          disabled={!engineReady}
          aria-describedby={!engineReady ? disabledDescription : undefined}
          onClick={() => setYoutubeOpened((open) => !open)}
        >
          <UiIcon
            name="link"
            className="stims-shell__source-card-icon stims-icon-slot"
          />
          <strong>YouTube</strong>
        </button>
      ) : null}
    </div>
  );

  const playlistTransport =
    playlist && playlist.totalTracks > 1 ? (
      <fieldset
        className="stims-shell__playlist-transport"
        aria-label="Playlist transport"
      >
        <button
          type="button"
          className="stims-shell__playlist-btn"
          aria-label="Previous track"
          title="Previous track"
          onClick={() => {
            void previousFileTrack();
          }}
        >
          <UiIcon
            name="arrow-left"
            className="stims-icon-slot stims-icon-slot--sm"
          />
          <span>Previous track</span>
        </button>
        <span className="stims-shell__playlist-count">
          {playlist.currentIndex + 1} / {playlist.totalTracks}
        </span>
        <button
          type="button"
          className="stims-shell__playlist-btn"
          aria-label="Next track"
          title="Next track"
          onClick={() => {
            void nextFileTrack();
          }}
        >
          <span>Next track</span>
          <UiIcon
            name="arrow-right"
            className="stims-icon-slot stims-icon-slot--sm"
          />
        </button>
      </fieldset>
    ) : null;

  const sourceNote = (
    <p className="stims-shell__source-note">
      {describeSourceNote(
        chips,
        offers,
        canCaptureDisplayAudio,
        displayCaptureDropsAudio,
      )}
    </p>
  );

  return (
    <section
      className={
        chips
          ? 'stims-shell__source-panel stims-shell__source-panel--chips'
          : 'stims-shell__source-panel'
      }
      data-layout={layout}
      aria-labelledby={sourceHeadingId}
      aria-busy={!engineReady}
    >
      <div className="stims-shell__source-heading">
        {/* This heading names the whole section — YouTube, microphone, a
            file and this tab — so labelling it "YouTube playback" whenever
            tab capture happens to be available named one of its four
            children and mis-described the other three, which is also what
            a screen reader announced on entering it. */}
        <h2 id={sourceHeadingId} className="stims-shell__section-label">
          {heading}
        </h2>
      </div>
      {isAppBrowser ? (
        <div className="stims-shell__sheet-callout stims-shell__sheet-callout--webview">
          <p className="stims-shell__meta-copy">
            In-app browsers (Instagram, TikTok, Twitter) limit live microphone
            access. Safari and Chrome don&rsquo;t.
          </p>
          <button
            type="button"
            className="cta-button"
            onClick={() => void handOffToBrowser()}
          >
            {canOpenExternalBrowser() ? 'Open in Chrome' : 'Copy link'}
          </button>
        </div>
      ) : null}
      {!engineReady ? (
        <p
          id={engineStatusId}
          className="stims-shell__meta-copy"
          aria-live="polite"
        >
          The preset list didn&rsquo;t download, so sources are off until it
          does. Check your connection, then reload.
        </p>
      ) : null}
      {/* Cards: the link field leads, the cards follow. Chips: the chips
          lead and the field opens beneath them from its own chip, below the
          note, so opening it does not push the note away from the row it
          describes. */}
      {chips ? (
        <>
          {sourceGrid}
          {playlistTransport}
          {sourceNote}
          {youtubeBlock}
        </>
      ) : (
        <>
          {youtubeBlock}
          {sourceGrid}
          {playlistTransport}
          {sourceNote}
        </>
      )}
      {chips && fileState ? (
        <p
          className="stims-shell__source-feedback"
          data-state={fileState.error ? 'error' : 'idle'}
          aria-live="polite"
        >
          {fileCopy}
        </p>
      ) : null}
      {showHelp ? (
        <details className="stims-shell__settings-advanced">
          <summary className="stims-shell__settings-summary">
            <span>Audio help</span>
            <span className="stims-shell__meta-copy">
              Microphone troubleshooting
            </span>
          </summary>
          {/* In-app browsers are left out: the callout above already names
              them, with the button that fixes it, when this is one. */}
          <div className="stims-shell__settings-advanced-body">
            <p className="stims-shell__meta-copy">
              <strong>Microphone blocked:</strong> allow it in this site&rsquo;s
              settings, then in macOS Privacy & Security or Windows privacy
              settings.
            </p>
            <p className="stims-shell__meta-copy">
              <strong>Bluetooth earbuds:</strong> their mic switches them to
              call quality. A built-in or wired mic hears music better.
            </p>
          </div>
        </details>
      ) : null}
    </section>
  );
}
