import { readMilkdropField } from 'milkdrop-toolchain/src/formatter.ts';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import styles from '../../css/PerformSurface.module.css';
import { webMidiService } from '../core/services/webmidi-controller.ts';
import { readStored, writeStored } from '../core/state/browser-storage.ts';
import { useEscapeHandler } from './hooks/use-escape-handler.ts';
import { listModulators } from './live-modulation.ts';
import {
  describeParameterState,
  parameterStateLabel,
} from './parameter-state.ts';
import {
  describePinnableField,
  getPinnedTargets,
  PINNABLE_FIELDS,
  pinTarget,
  subscribeToPerformPicker,
  subscribeToPinnedTargets,
  unpinTarget,
} from './perform-pins.ts';
import { UiIcon } from './UiIcon.tsx';
import { useEngineSnapshot, useWorkspace } from './workspace-context.tsx';

/**
 * Whether the visitor put the sliders away. Kept, like the pins, so a hidden
 * surface stays hidden on the next visit; the dock menu's "Add live
 * sliders…" and the palette bring it back with the pins it had.
 */
const HIDDEN_STORAGE_KEY = 'stims:perform-surface-hidden';

/**
 * The controls you chose, on the stage, while everything else stays in
 * Settings.
 *
 * Every parameter here carries its driver state from parameter-state.ts, so a
 * fader the preset overwrites every frame says so instead of moving and doing
 * nothing — which is the single most confusing thing a control on this
 * surface can do, and the reason the state vocabulary had to exist first.
 *
 * Empty by default: an unpinned visitor sees nothing. The dock menu and the
 * palette open the picker for the first pin.
 */

export function PerformSurface() {
  const { engine } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  // Subscribed, not copied: the agent bridge can pin and unpin too, and the
  // panel has to reflect that rather than hold its own divergent list.
  const pinned = useSyncExternalStore(
    subscribeToPinnedTargets,
    getPinnedTargets,
    getPinnedTargets,
  );
  const [picking, setPicking] = useState(false);
  const [hidden, setHiddenState] = useState(
    () => readStored(HIDDEN_STORAGE_KEY) === 'true',
  );
  const setHidden = useCallback((next: boolean) => {
    setHiddenState(next);
    // Unpersisted in private mode: it still hides for this visit.
    writeStored(HIDDEN_STORAGE_KEY, next ? 'true' : 'false');
  }, []);
  const [values, setValues] = useState<Record<string, number>>({});
  const [modulated, setModulated] = useState<string[]>([]);

  const activeSource = engineSnapshot?.currentSource ?? '';
  const activePresetId = engineSnapshot?.activePresetId ?? null;

  // With nothing pinned this panel is absent, so the dock and the palette
  // are the only way to reach the picker the first time.
  useEffect(
    () =>
      subscribeToPerformPicker(() => {
        setHidden(false);
        setPicking(true);
      }),
    [setHidden],
  );

  // The picker is a list over the stage, so Escape closes it as it closes
  // every other one. With the picker shut the sliders keep no hold on Escape:
  // they stay up while performing, and the header's × puts them away.
  useEscapeHandler(picking, () => setPicking(false));

  // Modulators are bound through a non-React API; the same slow poll the HUD
  // uses is enough for a set that changes only when someone binds one.
  useEffect(() => {
    const read = () => {
      const next = [...new Set(listModulators().map((mod) => mod.target))];
      setModulated((current) =>
        current.length === next.length &&
        current.every((target, index) => target === next[index])
          ? current
          : next,
      );
    };
    read();
    const timer = window.setInterval(read, 500);
    return () => window.clearInterval(timer);
  }, []);

  // Re-seed each fader from the incoming preset's own literal on every preset
  // change. Without this the faders keep the outgoing preset's positions and
  // silently misreport where the new preset actually sits.
  //
  // A field pinned *during* a preset needs the same treatment, and used not to
  // get it: the effect listed `pinned` but returned early unless the preset id
  // had changed, so a newly pinned target stayed absent from `values` and the
  // row below rendered the range midpoint. Pinning warp on a preset that warps
  // at 0.01 showed 1.0, and the first nudge jumped the value — a visible lurch
  // mid-set, which is exactly what this effect exists to prevent. So: reseed
  // everything on a preset change, and seed only the newly pinned targets
  // otherwise, leaving positions the performer has already set alone.
  const seededForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeSource) return;
    const presetChanged = seededForRef.current !== activePresetId;
    seededForRef.current = activePresetId;
    setValues((current) => {
      const seeded: Record<string, number> = presetChanged
        ? {}
        : { ...current };
      let changed = presetChanged;
      for (const target of pinned) {
        if (!presetChanged && seeded[target] !== undefined) continue;
        const field = describePinnableField(target);
        if (!field) continue;
        const literal = readMilkdropField(activeSource, target);
        seeded[target] = literal ?? (field.min + field.max) / 2;
        changed = true;
      }
      return changed ? seeded : current;
    });
  }, [activeSource, activePresetId, pinned]);

  const move = useCallback(
    (target: string, value: number) => {
      setValues((current) => ({ ...current, [target]: value }));
      engine.updateFieldLive(target, value);
    },
    [engine],
  );

  const unpin = useCallback((target: string) => {
    unpinTarget(target);
  }, []);

  const pin = useCallback((target: string) => {
    pinTarget(target);
    setPicking(false);
  }, []);

  // Putting the sliders away took one × per slider, and removed each one
  // you had chosen. The header's × hides them all and keeps the choice.
  const hide = () => {
    setPicking(false);
    setHidden(true);
  };

  if (!picking && (pinned.length === 0 || hidden)) return null;

  return (
    <aside className={styles.surface} aria-label="Live sliders">
      <div className={styles.header}>
        <span className={styles.label}>Live sliders</span>
        <button
          type="button"
          className={styles.pick}
          onClick={() => setPicking((open) => !open)}
          aria-expanded={picking}
          data-action="perform-pin"
        >
          {picking ? 'Done adding' : 'Add a slider…'}
        </button>
        <button
          type="button"
          className={styles.close}
          onClick={hide}
          aria-label="Hide live sliders"
          title="Hide live sliders. Add live sliders in the menu brings them back."
        >
          <UiIcon
            name="close"
            className="stims-icon-slot stims-icon-slot--sm"
          />
        </button>
      </div>

      {picking ? (
        <ul className={styles.picker}>
          {PINNABLE_FIELDS.filter(
            (field) => !pinned.includes(field.target),
          ).map((field) => (
            <li key={field.target}>
              <button type="button" onClick={() => pin(field.target)}>
                {field.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {pinned.map((target) => {
        const field = describePinnableField(target);
        if (!field) return null;
        const state = describeParameterState({
          target,
          source: activeSource || null,
          runtimeModulated: modulated.includes(target),
          // The fader on this row is itself a control, so a field the preset
          // recomputes every frame must report as overridden rather than as
          // ordinary preset behaviour.
          userControlled: true,
        });
        const value = values[target] ?? (field.min + field.max) / 2;
        return (
          <div
            key={target}
            className={styles.control}
            data-driver={state.driver}
            data-overridden={state.overridden ? 'true' : 'false'}
          >
            <div className={styles.controlHeader}>
              <span className={styles.controlLabel}>{field.label}</span>
              {/* `title` is hover-only, so the explanation was invisible to
                  keyboard and screen-reader users — who need it most, since
                  they cannot see the fader failing to move anything. The
                  summary is wired to the slider itself via aria-describedby,
                  which is where it gets announced. */}
              <span
                className={styles.state}
                id={`perform-state-${target}`}
                title={state.summary}
              >
                {parameterStateLabel(state)}
              </span>
              <button
                type="button"
                className={styles.unpin}
                onClick={() => unpin(target)}
                aria-label={`Remove the ${field.label} slider`}
                title={`Remove the ${field.label} slider`}
              >
                ×
              </button>
            </div>
            <input
              type="range"
              min={field.min}
              max={field.max}
              step={field.step}
              value={value}
              onChange={(event) => move(target, Number(event.target.value))}
              // Touching a fader while MIDI learn is armed maps a knob to it
              // (a no-op otherwise) — the "or on the stage" the learn hint
              // in Settings promises.
              onPointerDown={() => webMidiService.setLearnTarget(target)}
              onFocus={() => webMidiService.setLearnTarget(target)}
              aria-label={field.label}
              // Both the state chip and, when present, the "has no effect"
              // warning — otherwise a screen reader announces the word
              // "overridden" with no explanation of what to do about it.
              aria-describedby={
                state.overridden
                  ? `perform-state-${target} perform-warning-${target}`
                  : `perform-state-${target}`
              }
              data-field={target}
            />
            {/* The one thing a control on a performance surface must never do
                is move without effect. Say so rather than let the performer
                discover it mid-set. */}
            {state.overridden ? (
              <p className={styles.warning} id={`perform-warning-${target}`}>
                This preset recomputes {target} every frame — the slider has no
                effect here.
              </p>
            ) : null}
          </div>
        );
      })}
    </aside>
  );
}
