import { useEffect, useRef, useState } from 'react';
import { useTwoStepConfirm } from './hooks/use-two-step-confirm.ts';
import {
  buildPresetSetShareUrl,
  deleteSavedPresetSet,
  MAX_SET_TITLE_LENGTH,
  readSavedPresetSets,
  type SavedPresetSet,
  saveNamedSet,
} from './preset-sets.ts';
import { ShellDialog } from './ui/ShellDialog.tsx';

export function ManageSetsDialog({
  open,
  onClose,
  currentQueueIds,
  onLoadQueue,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  currentQueueIds: string[];
  onLoadQueue: (presetIds: string[]) => void;
  onNotify: (message: string) => void;
}) {
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const saveTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [sets, setSets] = useState<SavedPresetSet[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setSets(readSavedPresetSets());
      setIsSaving(false);
      setNewTitle('');
    }
  }, [open]);

  useEffect(() => {
    if (isSaving) {
      titleInputRef.current?.focus();
    }
  }, [isSaving]);

  if (!open) return null;

  const cancelSaving = () => {
    setIsSaving(false);
    setNewTitle('');
    requestAnimationFrame(() => {
      saveTriggerRef.current?.focus();
    });
  };

  const handleSaveCurrent = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentQueueIds.length === 0) {
      onNotify('Your queue is empty. Queue some presets first.');
      return;
    }
    const title = newTitle.trim() || `Set (${currentQueueIds.length} presets)`;
    saveNamedSet(title, currentQueueIds);
    setSets(readSavedPresetSets());
    setNewTitle('');
    setIsSaving(false);
    onNotify(`Saved "${title}"!`);
  };

  const handleDelete = (id: string, title: string) => {
    deleteSavedPresetSet(id);
    setSets(readSavedPresetSets());
    onNotify(`Deleted "${title}".`);
  };

  const handleLoad = (set: SavedPresetSet) => {
    onLoadQueue(set.presetIds);
    onClose();
    onNotify(`Loaded “${set.title}” into the queue.`);
  };

  const handleCopyLink = async (set: SavedPresetSet) => {
    const url = buildPresetSetShareUrl(
      window.location.href,
      set.title,
      set.presetIds,
    );
    try {
      await navigator.clipboard.writeText(url);
      onNotify(`Link to “${set.title}” copied.`);
    } catch {
      onNotify('Could not reach the clipboard, so the link was not copied.');
    }
  };

  return (
    <ShellDialog
      onClose={onClose}
      label="Preset sets"
      closeLabel="Close preset sets dialog"
      size="compact"
      heading={<h2 className="stims-shell__dialog-title">Preset sets</h2>}
    >
      {isSaving ? (
        <form
          className="stims-shell__set-form"
          onSubmit={handleSaveCurrent}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancelSaving();
            }
          }}
        >
          <label className="stims-shell__set-field">
            Set name
            <input
              ref={titleInputRef}
              type="text"
              className="stims-shell__input"
              value={newTitle}
              onChange={(e) =>
                setNewTitle(e.target.value.slice(0, MAX_SET_TITLE_LENGTH))
              }
              placeholder={`Set (${currentQueueIds.length} presets)`}
            />
          </label>
          <div className="stims-shell__set-actions">
            <button
              type="button"
              className="cta-button ghost"
              onClick={cancelSaving}
            >
              Cancel
            </button>
            <button type="submit" className="cta-button primary">
              Save
            </button>
          </div>
        </form>
      ) : (
        <div className="stims-shell__set-trigger">
          <button
            ref={saveTriggerRef}
            type="button"
            className="cta-button secondary"
            onClick={() => setIsSaving(true)}
            disabled={currentQueueIds.length === 0}
            data-action="save-current-queue-as-set"
          >
            + Save the queue as a set ({currentQueueIds.length}{' '}
            {currentQueueIds.length === 1 ? 'preset' : 'presets'})
          </button>
        </div>
      )}

      {sets.length > 0 && currentQueueIds.length > 0 ? (
        <p className="stims-shell__set-note">
          Loading a set replaces your current queue ({currentQueueIds.length}{' '}
          {currentQueueIds.length === 1 ? 'preset' : 'presets'}).
        </p>
      ) : null}

      <div className="stims-shell__set-list">
        {sets.length === 0 ? (
          <p className="stims-shell__set-empty">
            No saved sets yet. Queue some presets, then save the queue as a set.
          </p>
        ) : (
          sets.map((set) => (
            <SavedSetRow
              key={set.id}
              set={set}
              replacesQueue={currentQueueIds.length > 0}
              onLoad={() => handleLoad(set)}
              onCopyLink={() => void handleCopyLink(set)}
              onDelete={() => handleDelete(set.id, set.title)}
            />
          ))
        )}
      </div>
    </ShellDialog>
  );
}

/**
 * One saved set. Its own component so each row's delete can ask once, in
 * place: deleting a set has no undo, and its control used to be a bare ✕
 * right under the dialog's own close ✕.
 */
function SavedSetRow({
  set,
  replacesQueue,
  onLoad,
  onCopyLink,
  onDelete,
}: {
  set: SavedPresetSet;
  replacesQueue: boolean;
  onLoad: () => void;
  onCopyLink: () => void;
  onDelete: () => void;
}) {
  const deleteConfirm = useTwoStepConfirm(onDelete);
  return (
    <div className="stims-shell__set-row">
      <div className="stims-shell__set-meta">
        <div className="stims-shell__set-title">{set.title}</div>
        <div className="stims-shell__set-sub">
          {set.presetIds.length}{' '}
          {set.presetIds.length === 1 ? 'preset' : 'presets'}
        </div>
      </div>
      <div className="stims-shell__set-row-actions">
        {/* It fills the queue and plays nothing; it used to read "Play". */}
        <button
          type="button"
          className="cta-button secondary stims-shell__set-btn"
          onClick={onLoad}
          aria-label={`${replacesQueue ? 'Replace the queue with' : 'Load into the queue:'} ${set.title}`}
        >
          {replacesQueue ? 'Replace queue' : 'Load into queue'}
        </button>
        <button
          type="button"
          className="cta-button ghost stims-shell__set-btn"
          onClick={onCopyLink}
          aria-label={`Copy a link to ${set.title}`}
        >
          Copy link
        </button>
        <button
          type="button"
          className="cta-button ghost stims-shell__set-btn stims-shell__set-btn--delete"
          onClick={deleteConfirm.press}
          onBlur={deleteConfirm.disarm}
          data-armed={deleteConfirm.armed ? 'true' : undefined}
          aria-label={
            deleteConfirm.armed
              ? `Delete ${set.title} for good`
              : `Delete ${set.title}`
          }
        >
          {deleteConfirm.armed ? 'Delete for good' : 'Delete'}
        </button>
      </div>
    </div>
  );
}
