import { type FormEvent, useId, useState } from 'react';
import styles from '../../css/VisualSessionControls.module.css';
import type { VisualSessionState } from '../core/visual-session.ts';
import type { ExperienceConfigurationStatus } from './engine/experience-configuration-player.ts';
import { useTwoStepConfirm } from './hooks/use-two-step-confirm.ts';

/**
 * Controls for a session without sound (`?driver=autonomous|touch|still`).
 *
 * The session opens on a stationary preview and nothing moves until the
 * viewer presses Start: a link can choose the driver but cannot start motion
 * by itself. Pause holds the clock, feedback and modulators together, and
 * Resume carries on from the same frame. Still switches to one stationary
 * picture, which is also where reduced motion starts. Exit returns to the
 * ordinary start page. No control here creates an audio context.
 */
export interface VisualSessionControlsProps {
  session: VisualSessionState | null;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStill: () => void;
  onMove: () => void;
  onExit: () => void;
  /** The configuration loaded into the session, if any (#1790). */
  configuration?: ExperienceConfigurationStatus | null;
  /** Title of the reference scene on stage when it can be saved or shared. */
  configurableScene?: string | null;
  /** Configurations saved on this device for the scene on stage. */
  listSavedConfigurations?: () => readonly SavedConfigurationEntry[];
  /** Resolves true once the configuration is stored. */
  onSaveConfiguration?: (name: string) => Promise<boolean>;
  onCopyConfigurationLink?: () => void;
  onLoadConfiguration?: (id: string) => void;
  onDeleteConfiguration?: (configuration: SavedConfigurationEntry) => void;
}

export interface SavedConfigurationEntry {
  id: string;
  name: string;
}

export function describeConfiguration(
  status: ExperienceConfigurationStatus,
): string {
  switch (status.state) {
    case 'pending':
      return `Opening ${status.sceneTitle} to restore “${status.title}”.`;
    case 'active':
      return [
        `“${status.title}” on ${status.sceneTitle}.`,
        ...status.unmetCeilings,
      ].join(' ');
    case 'error':
      return status.message;
  }
}

export function describeVisualSession(session: VisualSessionState): string {
  if (session.driver === 'still') {
    return session.reducedMotionDefault
      ? 'A still picture, because your device asks for reduced motion. No sound.'
      : 'A still picture. No sound.';
  }
  switch (session.phase) {
    case 'preview':
      return 'A preview. Nothing moves or sounds until you start it.';
    case 'running':
      return session.driver === 'touch'
        ? 'Moving on its own, and your touch can disturb it. No sound.'
        : 'Moving on its own. No sound.';
    case 'paused':
      return 'Paused on this frame. Resume carries on from here.';
    default:
      return '';
  }
}

export function VisualSessionControls({
  session,
  onStart,
  onPause,
  onResume,
  onStill,
  onMove,
  onExit,
  configuration = null,
  configurableScene = null,
  listSavedConfigurations,
  onSaveConfiguration,
  onCopyConfigurationLink,
  onLoadConfiguration,
  onDeleteConfiguration,
}: VisualSessionControlsProps) {
  if (!session || session.phase === 'stopped') {
    return null;
  }

  const still = session.driver === 'still';

  return (
    <section
      className={styles.controls}
      aria-label="Visual session"
      data-visual-session-phase={session.phase}
      data-visual-session-driver={session.driver}
    >
      <p className={styles.status} role="status" aria-live="polite">
        {describeVisualSession(session)}
      </p>
      {configuration ? (
        <p
          className={styles.status}
          data-configuration-state={configuration.state}
        >
          {describeConfiguration(configuration)}
        </p>
      ) : null}
      <div className={styles.actions}>
        {still ? (
          <button
            type="button"
            className={`${styles.action} ${styles.primary}`}
            onClick={onMove}
          >
            Allow motion
          </button>
        ) : session.phase === 'preview' ? (
          <button
            type="button"
            className={`${styles.action} ${styles.primary}`}
            onClick={onStart}
          >
            Start
          </button>
        ) : session.phase === 'running' ? (
          <button type="button" className={styles.action} onClick={onPause}>
            Pause
          </button>
        ) : (
          <button
            type="button"
            className={`${styles.action} ${styles.primary}`}
            onClick={onResume}
          >
            Resume
          </button>
        )}
        {still ? null : (
          <button type="button" className={styles.action} onClick={onStill}>
            Still
          </button>
        )}
        <button type="button" className={styles.action} onClick={onExit}>
          Exit
        </button>
      </div>
      {configurableScene &&
      onSaveConfiguration &&
      onCopyConfigurationLink &&
      onLoadConfiguration &&
      onDeleteConfiguration ? (
        <ConfigurationControls
          // A fresh list (and a closed form) for each scene.
          key={configurableScene}
          sceneTitle={configurableScene}
          listSaved={listSavedConfigurations}
          onSave={onSaveConfiguration}
          onCopyLink={onCopyConfigurationLink}
          onLoad={onLoadConfiguration}
          onDelete={onDeleteConfiguration}
        />
      ) : null}
    </section>
  );
}

/**
 * Save, share, restore and delete configurations of the reference scene on stage.
 * Saving keeps them on this device; a link carries only the configuration,
 * never comfort settings.
 */
function ConfigurationControls({
  sceneTitle,
  listSaved,
  onSave,
  onCopyLink,
  onLoad,
  onDelete,
}: {
  sceneTitle: string;
  listSaved?: () => readonly SavedConfigurationEntry[];
  onSave: (name: string) => Promise<boolean>;
  onCopyLink: () => void;
  onLoad: (id: string) => void;
  onDelete: (configuration: SavedConfigurationEntry) => void;
}) {
  const [saved, setSaved] = useState(() => listSaved?.() ?? []);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(sceneTitle);
  const [selected, setSelected] = useState('');
  const nameId = useId();
  const savedId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onSave(name).then((stored) => {
      if (!stored) return;
      setNaming(false);
      setSaved(listSaved?.() ?? []);
    });
  };

  const chosen = selected || saved[0]?.id || '';
  const deleteConfirm = useTwoStepConfirm(() => {
    const entry = saved.find((candidate) => candidate.id === chosen);
    if (!entry) return;
    onDelete(entry);
    setSaved(listSaved?.() ?? []);
    setSelected('');
  });

  return (
    <div className={styles.configuration}>
      {naming ? (
        <form className={styles.actions} onSubmit={submit}>
          <label className={styles.label} htmlFor={nameId}>
            Name
          </label>
          <input
            id={nameId}
            className={styles.field}
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
          />
          <button
            type="submit"
            className={`${styles.action} ${styles.primary}`}
          >
            Save
          </button>
          <button
            type="button"
            className={styles.action}
            onClick={() => setNaming(false)}
          >
            Cancel
          </button>
        </form>
      ) : (
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.action}
            onClick={() => setNaming(true)}
          >
            Save settings
          </button>
          <button type="button" className={styles.action} onClick={onCopyLink}>
            Copy link
          </button>
        </div>
      )}
      {saved.length > 0 ? (
        <div className={styles.actions}>
          <label className={styles.label} htmlFor={savedId}>
            Saved
          </label>
          <select
            id={savedId}
            className={styles.field}
            value={chosen}
            onChange={(event) => setSelected(event.target.value)}
          >
            {saved.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={styles.action}
            onClick={() => chosen && onLoad(chosen)}
          >
            Restore
          </button>
          <button
            type="button"
            className={`${styles.action} ${styles.delete}`}
            onClick={deleteConfirm.press}
            onBlur={deleteConfirm.disarm}
            data-armed={deleteConfirm.armed ? 'true' : undefined}
          >
            {deleteConfirm.armed ? 'Delete for good' : 'Delete'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
