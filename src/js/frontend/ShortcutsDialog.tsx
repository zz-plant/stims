import type { RefObject } from 'react';
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  availableStageKeyDocs,
  availableStageSignalKeys,
  formatStageKey,
} from '../core/unified-input.ts';
import { isMobileDevice } from '../utils/browser/device-detect.ts';
import { STAGE_GESTURES } from './hooks/useStageGesture.ts';
import {
  getShortcutKeys,
  readShortcutOverrides,
  SHORTCUT_REGISTRY,
  type ShortcutActionId,
  type ShortcutOverrides,
  writeShortcutOverrides,
} from './shortcut-registry.ts';
import { ShellDialog } from './ui/ShellDialog.tsx';

export function ShortcutsDialog({
  open,
  onClose,
  shortcutsRef,
}: {
  open: boolean;
  onClose: () => void;
  shortcutsRef: RefObject<HTMLDivElement | null>;
}) {
  const [overrides, setOverrides] = useState<ShortcutOverrides>({});
  const [editing, setEditing] = useState<ShortcutActionId | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setOverrides(readShortcutOverrides());
      setEditing(null);
      setWarning(null);
    }
  }, [open]);

  useEffect(() => {
    if (editing) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editing]);

  if (!open) return null;

  // On touch there is no keyboard to shortcut with, and the gestures are the
  // only way to drive the stage — so they lead. Deciding by device rather
  // than by input event keeps the order stable while the dialog is open.
  const touchFirst = isMobileDevice();
  const stageKeys = availableStageKeyDocs();
  const signalKeys = availableStageSignalKeys();

  const cancelEditing = (actionId: ShortcutActionId) => {
    setEditing(null);
    setWarning(null);
    requestAnimationFrame(() => {
      shortcutsRef.current
        ?.querySelector<HTMLButtonElement>(`[data-shortcut-edit="${actionId}"]`)
        ?.focus();
    });
  };

  const saveOverride = (actionId: ShortcutActionId, rawValue: string) => {
    const def = SHORTCUT_REGISTRY.find((entry) => entry.id === actionId);
    if (!def?.configurable && def?.configurable !== undefined) return;
    const keys = rawValue
      .split(',')
      .map((key) => key.trim())
      .filter(Boolean);
    const normalized = keys.map((key) => key.toLowerCase());
    const conflict = SHORTCUT_REGISTRY.find(
      (entry) =>
        entry.id !== actionId &&
        getShortcutKeys(entry.id, overrides).some((key) =>
          normalized.includes(key.toLowerCase()),
        ),
    );
    if (conflict) {
      setWarning(
        `Shortcut already used by ${conflict.label}. Choose another key.`,
      );
      return;
    }
    const next = { ...overrides, [actionId]: keys };
    setOverrides(next);
    setEditing(null);
    if (writeShortcutOverrides(next)) {
      setWarning(null);
    } else {
      setWarning(
        'Shortcut updated for this session, but could not be saved for next time.',
      );
    }
  };

  return (
    <ShellDialog
      onClose={onClose}
      label="Shortcuts and gestures"
      closeLabel="Close shortcuts"
      family="shortcut"
      heading={<h2>Shortcuts and gestures</h2>}
      dialogRef={shortcutsRef}
    >
      {warning ? (
        <p className="stims-shell__meta-copy" role="alert">
          {warning}
        </p>
      ) : null}
      {(touchFirst
        ? (['gestures', 'stage', 'keyboard'] as const)
        : (['keyboard', 'stage', 'gestures'] as const)
      ).map((section) => {
        if (section === 'keyboard') {
          return (
            <section key={section}>
              <h3>Keyboard</h3>
              <div className="stims-shell__shortcut-grid stims-shell__shortcut-grid--editable">
                {SHORTCUT_REGISTRY.map((shortcut) => (
                  <div
                    className="stims-shell__shortcut-row"
                    key={shortcut.id}
                    // A group heading rides on the first row of its run,
                    // so the grid's column rhythm is not interrupted by a
                    // full-width element.
                    data-group={shortcut.group}
                  >
                    {shortcut.group ? (
                      <span className="stims-shell__shortcut-group">
                        {shortcut.group}
                      </span>
                    ) : null}
                    <kbd>
                      {getShortcutKeys(shortcut.id, overrides).join(' / ')}
                    </kbd>
                    <span>{shortcut.label}</span>
                    {shortcut.configurable === false ? null : editing ===
                      shortcut.id ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          const form = event.currentTarget;
                          const data = new FormData(form);
                          saveOverride(
                            shortcut.id,
                            String(data.get('keys') ?? ''),
                          );
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            cancelEditing(shortcut.id);
                          }
                        }}
                      >
                        <input
                          ref={editInputRef}
                          className="stims-shell__input"
                          name="keys"
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          defaultValue={getShortcutKeys(
                            shortcut.id,
                            overrides,
                          ).join(', ')}
                          aria-label={`Shortcut keys for ${shortcut.label}`}
                          // It takes typed key names, not a key press, and
                          // nothing said so.
                          placeholder="Type key names, separated by commas"
                        />
                        <button
                          type="submit"
                          className="stims-shell__text-button"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="stims-shell__text-button"
                          onClick={() => cancelEditing(shortcut.id)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="stims-shell__text-button"
                        data-shortcut-edit={shortcut.id}
                        aria-label={`Type new keys for ${shortcut.label}`}
                        onClick={() => setEditing(shortcut.id)}
                      >
                        Type new keys
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          );
        }
        if (section === 'gestures') {
          return (
            <section key={section}>
              <h3>Stage gestures</h3>
              <div className="stims-shell__shortcut-grid">
                {STAGE_GESTURES.map((entry) => (
                  <Fragment key={entry.gesture}>
                    <kbd>{entry.gesture}</kbd>
                    <span>{entry.label}</span>
                  </Fragment>
                ))}
              </div>
            </section>
          );
        }
        if (stageKeys.length === 0) return null;
        return (
          <section key={section}>
            <h3>On the stage</h3>
            <p className="stims-shell__meta-copy">
              Click the visuals first, then drag them around — these keys belong
              to the stage, not the app.
            </p>
            <div className="stims-shell__shortcut-grid">
              {stageKeys.map((entry) => (
                <Fragment key={entry.label}>
                  <span className="stims-shell__shortcut-keys">
                    {entry.keys.map((key) => (
                      <kbd key={key}>{formatStageKey(key, entry.shift)}</kbd>
                    ))}
                  </span>
                  <span>{entry.label}</span>
                </Fragment>
              ))}
            </div>
            {signalKeys.length > 0 ? (
              <p className="stims-shell__meta-copy">
                The stage also passes{' '}
                {signalKeys.map((key) => formatStageKey(key)).join(' ')}{' '}
                straight to the playing preset. No bundled preset reads them yet
                — one you write or generate can.
              </p>
            ) : null}
          </section>
        );
      })}
      <button type="button" className="cta-button ghost" onClick={onClose}>
        Close
      </button>
    </ShellDialog>
  );
}
