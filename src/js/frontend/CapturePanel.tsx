import {
  type CanvasVideoExporter,
  type CanvasVideoExporterSupport,
  EXPORT_PRESETS,
  type ExportPresetTarget,
} from 'canvas-video-exporter';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import styles from '../../css/CapturePanel.module.css';
import {
  getActiveAccessibilityPreference,
  subscribeToAccessibilityPreference,
} from '../core/accessibility-preferences.ts';
import { noteGrowthEvent } from '../core/services/preset-telemetry.ts';
import {
  readSessionStored,
  readStored,
  removeSessionStored,
  writeStored,
} from '../core/state/browser-storage.ts';
import {
  CAPTURE_AUTOSTART_STORAGE_KEY,
  CAPTURE_FORMAT_STORAGE_KEY,
} from './capture-storage.ts';
import { createStageVideoExporter } from './engine/stage-video-exporter.ts';
import { useLatestRef } from './hooks/use-latest-ref.ts';
import { RepositorySupport } from './RepositorySupport.tsx';
import { useWorkspace } from './workspace-context.tsx';

const CAPTURE_FORMATS = [
  'hd-landscape',
  '4k-landscape',
  'square-post',
  'spotify-canvas',
  'tiktok-shorts',
  'youtube-shorts',
] as const;

function initialCaptureFormat(): (typeof CAPTURE_FORMATS)[number] {
  const stored = readStored(CAPTURE_FORMAT_STORAGE_KEY);
  const match = CAPTURE_FORMATS.find((format) => format === stored);
  return match ?? 'spotify-canvas';
}

function getFilename(preset: ExportPresetTarget, mimeType: string) {
  const extension = mimeType.includes('mp4') ? 'mp4' : 'webm';
  return `stims-${preset}-${new Date().toISOString().slice(0, 10)}.${extension}`;
}

export function CapturePanel() {
  const { engine, ui } = useWorkspace();
  const exporterRef = useRef<CanvasVideoExporter | null>(null);
  const [preset, setPreset] =
    useState<(typeof CAPTURE_FORMATS)[number]>(initialCaptureFormat);
  const [support, setSupport] = useState<CanvasVideoExporterSupport | null>(
    null,
  );
  const [recording, setRecording] = useState(false);
  const [saved, setSaved] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  // Empty until something happens: the format list and the Start button
  // under it already say what to do first.
  const [status, setStatus] = useState('');
  const reduceFlashing = useSyncExternalStore(
    subscribeToAccessibilityPreference,
    () => getActiveAccessibilityPreference().reduceFlashing,
    () => false,
  );

  useEffect(() => {
    const canvas = ui.stageRef.current?.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) {
      setSupport({
        supported: false,
        mimeType: null,
        reason: 'Start the visualizer before recording.',
      });
      return;
    }
    if (exporterRef.current?.getRecordingStatus()) {
      // A recording is in progress; avoid tearing it down just because an
      // unrelated workspace context value changed identity.
      return;
    }
    const exporter = createStageVideoExporter({
      canvas,
      runtime: engine.getVideoExportRuntime(),
      getStage: () => ui.stageRef.current,
    });
    exporterRef.current = exporter;
    setSupport(exporter.getSupport());
    return () => {
      // React runs this before the next pass of the effect, so the guard
      // above only works if a recording survives it. Stopping here ended
      // the recording whenever the engine value changed identity (on WebGPU,
      // about one recording in three, under half a second in), and Stop then
      // found a fresh exporter with nothing to save. The unmount effect
      // below ends a recording the panel is leaving.
      if (exporter.getRecordingStatus()) return;
      exporterRef.current = null;
    };
  }, [engine, ui.stageRef]);

  // Closing the panel mid-recording (the menu's Record item again, Escape,
  // another panel) used to stop the recorder and drop what it held: only the
  // Stop button downloaded. A recording is never thrown away, so leaving
  // saves it the way Stop does.
  const presetRef = useLatestRef(preset);
  const announceRef = useLatestRef(ui.setStatusMessage);
  useEffect(
    () => () => {
      const exporter = exporterRef.current;
      if (!exporter?.getRecordingStatus()) return;
      const format = presetRef.current;
      const announce = announceRef.current;
      void exporter
        .stopRecording()
        .then((blob) => {
          if (!blob) return;
          exporter.downloadVideo(blob, getFilename(format, blob.type));
          noteGrowthEvent('video-saved');
          announce('Recording stopped and saved to your downloads.');
        })
        .catch(() => {
          announce('Recording stopped but could not be saved.');
        });
    },
    [],
  );

  useEffect(() => {
    if (!recording) return;
    const startedAt = Date.now();
    const updateElapsed = () => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    };
    const timer = window.setInterval(updateElapsed, 250);
    return () => window.clearInterval(timer);
  }, [recording]);

  const startRecording = useCallback(() => {
    const result = exporterRef.current?.startRecording({
      preset,
      fps: 60,
    });
    if (!result) {
      setStatus('Start the visualizer before recording.');
      return;
    }
    if (!result.ok) {
      setStatus(result.reason);
      return;
    }
    setElapsedSeconds(0);
    setSaved(false);
    setRecording(true);
    setStatus(
      `Recording ${EXPORT_PRESETS[preset].label}${engine.audioActive ? ' with audio' : ' without audio'}. The visuals keep playing.`,
    );
  }, [engine.audioActive, preset]);

  // Repeat use is instant: the ☰ "Record video" item sets this flag when a
  // remembered format exists, so opening the panel starts recording with it
  // immediately. First-ever use (no stored format, no flag) shows the form.
  const autoStartConsumedRef = useRef(false);
  useEffect(() => {
    if (autoStartConsumedRef.current) return;
    // Wait for the exporter's support probe: consuming the flag before it
    // resolves would drop the auto-start on the floor.
    if (!support?.supported || recording) return;
    if (readSessionStored(CAPTURE_AUTOSTART_STORAGE_KEY) !== '1') return;
    autoStartConsumedRef.current = true;
    removeSessionStored(CAPTURE_AUTOSTART_STORAGE_KEY);
    startRecording();
  }, [support, recording, startRecording]);

  const stopRecording = useCallback(async () => {
    const exporter = exporterRef.current;
    if (!exporter) return;
    setStatus('Finishing video…');
    try {
      const blob = await exporter.stopRecording();
      if (blob) {
        exporter.downloadVideo(blob, getFilename(preset, blob.type));
        setStatus('Video saved to your downloads.');
        setSaved(true);
        noteGrowthEvent('video-saved');
      } else {
        setStatus('No video frames were captured. Try recording again.');
      }
    } catch (error) {
      setStatus(
        error instanceof Error
          ? `Recording could not be saved: ${error.message}`
          : 'Recording could not be saved. Try again.',
      );
    }
    // Always clear the recording flag so a failure can't wedge the Stop
    // button into a permanently "Finishing video…" state. Runs after the
    // catch rather than in a `finally` clause — React Compiler cannot lower
    // try/finally yet, and one unparsable function skips the whole file.
    setRecording(false);
  }, [preset]);

  return (
    <section className={styles.panel}>
      {/* The side panel's own title names this ("Record video") and the
          format list below shows the sizes on offer. */}
      <p className={styles.intro}>
        Records the stage and the playing audio without pausing either.
      </p>

      <fieldset className={styles.formats} disabled={recording}>
        <legend>Video format</legend>
        {CAPTURE_FORMATS.map((format) => {
          const details = EXPORT_PRESETS[format];
          return (
            <label className={styles.format} key={format}>
              <input
                type="radio"
                name="capture-format"
                value={format}
                checked={preset === format}
                onChange={() => {
                  setPreset(format);
                  writeStored(CAPTURE_FORMAT_STORAGE_KEY, format);
                }}
              />
              <span>
                {/* Every label carries its aspect ratio already. */}
                <strong>{details.label}</strong>
                <small>
                  {details.width} × {details.height}
                </small>
              </span>
            </label>
          );
        })}
      </fieldset>

      {support && !support.supported ? (
        <p className={styles.unsupported} role="alert">
          {support.reason}
        </p>
      ) : null}

      <p className={styles.status} role="status" aria-live="polite">
        {recording ? `${status} ${elapsedSeconds}s elapsed.` : status}
      </p>

      {!recording ? (
        <p className={engine.audioActive ? styles.status : styles.unsupported}>
          {engine.audioActive
            ? 'Sound is playing, so the recording will include it.'
            : 'No audio source is on, so the recording will be silent.'}
        </p>
      ) : null}

      {reduceFlashing ? (
        <p className={styles.status}>
          Reduce flashing is on, so strobing is dimmed in the recording as well
          as on screen.
        </p>
      ) : null}

      {recording ? (
        <button
          type="button"
          className={styles.stopButton}
          onClick={() => void stopRecording()}
        >
          Stop and save video
        </button>
      ) : (
        <button
          type="button"
          className={styles.startButton}
          disabled={!support?.supported}
          onClick={startRecording}
        >
          Start recording
        </button>
      )}
      {saved ? <RepositorySupport /> : null}
    </section>
  );
}
