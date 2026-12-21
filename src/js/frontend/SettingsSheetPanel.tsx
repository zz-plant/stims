/**
 * Settings Sheet Panel Component — provides configuration controls for graphics backend preference,
 * rendering resolution, accessibility options, audio buffers, and hardware telemetry.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  applyAccessibility,
  clampMotionScale,
  clampStageBrightness,
  getActiveAccessibilityPreference,
  MIN_STAGE_BRIGHTNESS,
  setAccessibilityPreference,
  type TextScale,
} from '../core/accessibility-preferences.ts';
import {
  getLivePerformanceMode,
  setLivePerformanceMode,
  subscribeLivePerformanceMode,
} from '../core/live-performance-mode.ts';
import type { PowerSavingLevel } from '../core/power-state.ts';
import {
  hasWebGPUCompatibilityGapOverride,
  setWebGPUCompatibilityGapOverride,
} from '../core/renderer-query-override.ts';
import { getLastRendererFallbackReason } from '../core/renderer-telemetry.ts';
import {
  DEFAULT_BREATHING_CADENCE_SECONDS,
  DEFAULT_OVERLOAD_CEILING,
  DEFAULT_PREDICTABILITY,
  getSensoryMoodKnobs,
  MAX_BREATHING_CADENCE_SECONDS,
  MAX_OVERLOAD_CEILING,
  MAX_PREDICTABILITY,
  MIN_BREATHING_CADENCE_SECONDS,
  MIN_OVERLOAD_CEILING,
  MIN_PREDICTABILITY,
  setSensoryMoodKnobs,
  subscribeToSensoryMoodKnobs,
} from '../core/services/sensory-translation.ts';
import type { QualityPreset } from '../core/settings-panel.ts';
import {
  getStageOverlayPreference,
  setStageOverlayPreference,
  subscribeToStageOverlayPreference,
} from '../core/stage-overlay-preferences.ts';
import {
  DEFAULT_PERFORMANCE_SETTINGS,
  type PerformanceSettings,
  type ShaderQuality,
} from '../core/state/performance-settings-store.ts';
import type { PowerSaverMode } from '../core/state/power-saver-store.ts';
import {
  getActiveThemePreference,
  setThemePreference,
  subscribeToThemePreference,
  type ThemeChoice,
} from '../core/theme-preferences.ts';
import { DEFAULT_BLEND_DURATION_SECONDS } from '../milkdrop/runtime/first-run-preset.ts';
import { AudioSourcePanel } from './AudioSourcePanel.tsx';
import { SOURCE_NAMES } from './AudioStatusControl.tsx';
import type { EngineSnapshot } from './engine/engine-snapshot.ts';
import { FieldReportsSection } from './FieldReportsSection.tsx';
import { useTwoStepConfirm } from './hooks/use-two-step-confirm.ts';
import {
  type PadActionChoice,
  PerformanceHardwareSection,
} from './PerformanceHardwareSection.tsx';
import { RoomDisplaySection } from './RoomDisplaySection.tsx';
import { SyncSessionSection } from './SyncSessionSection.tsx';
import { useEngineSnapshot, useWorkspace } from './workspace-context.tsx';
import {
  getQualityImpactSummary,
  getSettingsPresetOptions,
} from './workspace-helpers.ts';

/** The raw render numbers, shown as a secondary instrument readout. */
function describeQualityNumbers(preset: QualityPreset): string {
  return getQualityImpactSummary(preset).replace(/^What changes:\s*/u, '');
}

const REDUCE_FLASHING_SWITCH_ID = 'setting-reduce-flashing';

function SwitchRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id?: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="ctl-row">
      <span className="ctl-row__text">
        <span className="ctl-row__label">{label}</span>
        {hint ? <span className="ctl-row__hint">{hint}</span> : null}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        className="ctl-switch"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

/** Particle budget steps, kept inside MIN/MAX_PARTICLE_BUDGET. */
const PARTICLE_DENSITY_STEPS: Array<{ value: number; label: string }> = [
  { value: 0.4, label: 'Lowest' },
  { value: 0.7, label: 'Low' },
  { value: 1, label: 'Standard' },
  { value: 1.3, label: 'High' },
  { value: 1.6, label: 'Highest' },
];

/** Pixel ratio caps, kept inside MIN/MAX_PIXEL_RATIO. */
const RESOLUTION_LIMIT_STEPS: Array<{ value: number; label: string }> = [
  { value: 1, label: '1x' },
  { value: 1.5, label: '1.5x' },
  { value: 1.75, label: '1.75x' },
  { value: 2, label: '2x' },
  { value: 2.5, label: '2.5x' },
  { value: 3, label: '3x' },
  { value: 4, label: '4x' },
];

/** UI text scale steps for low-vision users. */
const TEXT_SCALE_STEPS: Array<{ value: TextScale; label: string }> = [
  { value: 1, label: '100%' },
  { value: 1.25, label: '125%' },
  { value: 1.5, label: '150%' },
  { value: 2, label: '200%' },
];

/** Crossfade duration steps, seconds. The product default is one of them;
 * it was not, and `nearestStep` showed a fresh visitor "2s" for a 2.5s
 * crossfade. */
const BLEND_DURATION_STEPS: Array<{ value: number; label: string }> = [
  { value: 0.5, label: '0.5s' },
  { value: 1, label: '1s' },
  { value: 2, label: '2s' },
  { value: DEFAULT_BLEND_DURATION_SECONDS, label: '2.5s' },
  { value: 3, label: '3s' },
  { value: 5, label: '5s' },
  { value: 8, label: '8s' },
];

/** Snap a stored value onto the nearest offered step so the select stays bound. */
function nearestStep(
  steps: Array<{ value: number; label: string }>,
  value: number,
) {
  let closest = steps[0].value;
  for (const step of steps) {
    if (Math.abs(step.value - value) < Math.abs(closest - value)) {
      closest = step.value;
    }
  }
  return closest;
}

function AccessibilitySection({
  voiceEnabled = false,
  voiceSupported = false,
  voiceListening = false,
  onVoiceEnabledChange,
}: {
  voiceEnabled?: boolean;
  voiceSupported?: boolean;
  voiceListening?: boolean;
  onVoiceEnabledChange?: (enabled: boolean) => void;
}) {
  const [prefs, setPrefs] = useState(() => getActiveAccessibilityPreference());

  useEffect(() => {
    applyAccessibility(prefs);
  }, [prefs]);

  return (
    <section className="ctl-section">
      <div className="ctl-section__head">
        <h3 className="ctl-section__title">Accessibility</h3>
      </div>
      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="a11y-text-scale">
            Text size
          </label>
          <span className="ctl-row__hint">
            Enlarges all controls and labels. Browser zoom also works.
          </span>
        </span>
        <select
          id="a11y-text-scale"
          className="ctl-select ctl-select--auto"
          value={prefs.textScale}
          onChange={(e) => {
            const textScale = parseFloat(e.target.value) as TextScale;
            setPrefs((p) => ({ ...p, textScale }));
            setAccessibilityPreference({ textScale });
          }}
        >
          {TEXT_SCALE_STEPS.map((step) => (
            <option key={step.value} value={step.value}>
              {step.label}
            </option>
          ))}
        </select>
      </div>
      <SwitchRow
        label="High contrast"
        hint="Stronger borders and brighter text for the control panels."
        checked={prefs.highContrast}
        onChange={(highContrast) => {
          setPrefs((p) => ({ ...p, highContrast }));
          setAccessibilityPreference({ highContrast });
        }}
      />
      {/* The stage-comfort controls, gathered after the chrome settings
          above. Each hint says what its control promises, so a hard limit
          (brightness) and a best-effort mitigation (flashing) read
          differently. A shared paragraph used to say this for all three and
          repeated half of each row's own hint. */}
      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="a11y-stage-brightness">
            Stage brightness
          </label>
          <span className="ctl-row__hint" id="a11y-stage-brightness-hint">
            A hard ceiling over every preset. The lowest, 30%, is dark enough to
            rest against.
          </span>
        </span>
        <input
          id="a11y-stage-brightness"
          type="range"
          min={MIN_STAGE_BRIGHTNESS}
          max={1}
          step={0.05}
          value={prefs.stageBrightness}
          aria-describedby="a11y-stage-brightness-hint"
          aria-valuetext={`${Math.round(prefs.stageBrightness * 100)} percent`}
          onChange={(event) => {
            const stageBrightness = clampStageBrightness(
              Number(event.target.value),
            );
            setPrefs((p) => ({ ...p, stageBrightness }));
            setAccessibilityPreference({ stageBrightness });
          }}
        />
      </div>
      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="a11y-motion-scale">
            Motion
          </label>
          <span className="ctl-row__hint" id="a11y-motion-scale-hint">
            Scales zoom, spin and drift. At 0% the picture holds still while the
            waveforms keep dancing.
          </span>
        </span>
        <input
          id="a11y-motion-scale"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={prefs.motionScale}
          aria-describedby="a11y-motion-scale-hint"
          aria-valuetext={`${Math.round(prefs.motionScale * 100)} percent`}
          onChange={(event) => {
            const motionScale = clampMotionScale(Number(event.target.value));
            setPrefs((p) => ({ ...p, motionScale }));
            setAccessibilityPreference({ motionScale });
          }}
        />
      </div>
      <SwitchRow
        label="Freeze visuals"
        hint="Holds the current frame still, and stays on after a reload. Space pauses the visuals for now instead."
        checked={prefs.freezeFrame}
        onChange={(freezeFrame) => {
          setPrefs((p) => ({ ...p, freezeFrame }));
          setAccessibilityPreference({ freezeFrame });
        }}
      />
      <SwitchRow
        id={REDUCE_FLASHING_SWITCH_ID}
        label="Reduce flashing"
        hint="Hides presets measured above the WCAG flash threshold and dims strobing as it happens. A mitigation, not a guarantee: unmeasured presets stay in the list."
        checked={prefs.reduceFlashing}
        onChange={(reduceFlashing) => {
          setPrefs((p) => ({ ...p, reduceFlashing }));
          setAccessibilityPreference({ reduceFlashing });
        }}
      />
      {voiceSupported && onVoiceEnabledChange ? (
        <SwitchRow
          label="Hands-free voice commands"
          hint={
            voiceListening
              ? 'Listening. Say "next", "back", "calm", "breathe", "full screen" or "reset". Audio never leaves the browser.'
              : 'Listens on this device for short commands like "next" or "calm". Audio never leaves the browser.'
          }
          checked={voiceEnabled}
          onChange={onVoiceEnabledChange}
        />
      ) : null}
    </section>
  );
}

/** Whole seconds read "6 s"; the half steps keep their decimal. */
const BREATHING_CADENCE_OPTIONS = Array.from(
  {
    length:
      (MAX_BREATHING_CADENCE_SECONDS - MIN_BREATHING_CADENCE_SECONDS) / 0.5 + 1,
  },
  (_, i) => MIN_BREATHING_CADENCE_SECONDS + i * 0.5,
);

/**
 * Three dials that shape the whole stage at once, after the single-purpose
 * comfort controls above them. Its own section so the reset in the head has
 * an obvious scope.
 */
function SensoryMoodSection() {
  const [sensory, setSensory] = useState(() => getSensoryMoodKnobs());

  useEffect(() => {
    return subscribeToSensoryMoodKnobs((next) => setSensory(next));
  }, []);

  const atDefaults =
    sensory.overloadCeiling === DEFAULT_OVERLOAD_CEILING &&
    sensory.predictability === DEFAULT_PREDICTABILITY &&
    sensory.breathingCadenceSeconds === DEFAULT_BREATHING_CADENCE_SECONDS;

  return (
    <section className="ctl-section">
      <div className="ctl-section__head">
        <h3 className="ctl-section__title">Sensory mood</h3>
        {/* Always rendered so the head does not change height when a dial
            moves; disabled says there is nothing to undo. Sitting in this
            section's head scopes it to the three dials below, which are the
            whole section; a screen reader gets the scope in the name. */}
        <button
          type="button"
          className="ctl-btn ctl-btn--quiet"
          aria-label="Reset sensory mood"
          disabled={atDefaults}
          onClick={() => {
            setSensoryMoodKnobs({
              overloadCeiling: DEFAULT_OVERLOAD_CEILING,
              predictability: DEFAULT_PREDICTABILITY,
              breathingCadenceSeconds: DEFAULT_BREATHING_CADENCE_SECONDS,
            });
          }}
        >
          Reset
        </button>
      </div>
      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="sensory-overload-ceiling">
            Overall intensity
          </label>
          <span className="ctl-row__hint" id="sensory-overload-ceiling-hint">
            One dial for brightness and motion together. Turn it down to calm
            the stage while the music plays on.
          </span>
        </span>
        <input
          id="sensory-overload-ceiling"
          type="range"
          min={MIN_OVERLOAD_CEILING}
          max={MAX_OVERLOAD_CEILING}
          step={0.05}
          value={sensory.overloadCeiling}
          aria-describedby="sensory-overload-ceiling-hint"
          aria-valuetext={`${Math.round(sensory.overloadCeiling * 100)} percent`}
          onChange={(event) => {
            setSensoryMoodKnobs({
              overloadCeiling: Number(event.target.value),
            });
          }}
        />
      </div>
      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="sensory-predictability">
            Predictability
          </label>
          <span className="ctl-row__hint" id="sensory-predictability-hint">
            Turn it up to smooth sudden jumps in movement, so the picture eases
            into each change instead of snapping.
          </span>
        </span>
        <input
          id="sensory-predictability"
          type="range"
          min={MIN_PREDICTABILITY}
          max={MAX_PREDICTABILITY}
          step={0.05}
          value={sensory.predictability}
          aria-describedby="sensory-predictability-hint"
          aria-valuetext={`${Math.round(sensory.predictability * 100)} percent`}
          onChange={(event) => {
            setSensoryMoodKnobs({
              predictability: Number(event.target.value),
            });
          }}
        />
      </div>
      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="sensory-breathing-cadence">
            Breathing pulse
          </label>
          <span className="ctl-row__hint" id="sensory-breathing-cadence-hint">
            A slow swell and release in the picture to breathe along with. The
            time is one full breath, in and out.
          </span>
        </span>
        <select
          id="sensory-breathing-cadence"
          className="ctl-select ctl-select--auto"
          value={sensory.breathingCadenceSeconds ?? ''}
          aria-describedby="sensory-breathing-cadence-hint"
          onChange={(event) => {
            const raw = event.target.value;
            setSensoryMoodKnobs({
              breathingCadenceSeconds: raw === '' ? null : Number(raw),
            });
          }}
        >
          <option value="">Off</option>
          {BREATHING_CADENCE_OPTIONS.map((seconds) => (
            <option key={seconds} value={seconds}>
              {seconds} s
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}

/**
 * The panel's last section. "Shortcuts and gestures" is named for both halves
 * of what it opens: on a touch device the gestures are the only useful half,
 * and "Keyboard shortcuts" is exactly the label a phone user skips.
 */
function HelpSection({
  onOpenShortcuts,
  onOpenCredits,
}: {
  onOpenShortcuts: () => void;
  onOpenCredits: () => void;
}) {
  return (
    <section className="ctl-section">
      <div className="ctl-section__head">
        <h3 className="ctl-section__title">Help</h3>
      </div>
      <button type="button" className="ctl-btn" onClick={onOpenShortcuts}>
        Shortcuts and gestures
      </button>
      <button type="button" className="ctl-btn" onClick={onOpenCredits}>
        About and credits
      </button>
    </section>
  );
}

function describeAdaptiveQualityStatus(
  adaptiveQuality: EngineSnapshot['adaptiveQuality'],
) {
  if (!adaptiveQuality) {
    return 'Detail adjusts on its own to hold the frame rate once playback starts.';
  }
  switch (adaptiveQuality.adaptation) {
    case 'degraded':
      return 'Frames were dropping, so detail is currently reduced below your settings to keep motion smooth.';
    case 'recovering':
      return 'Detail is easing back up toward your settings now that frames have room again.';
    case 'enhanced':
      return 'Frames have headroom, so detail is currently a step above your settings.';
    default:
      return 'Running at your selected detail level — frame rate has been steady.';
  }
}

/**
 * The three defaults that quietly change the picture during a set, behind
 * one switch. See core/live-performance-mode.ts for why each one is a
 * sensible browser default and a bad stage default.
 */
function LivePerformanceRow() {
  const [live, setLive] = useState(() => getLivePerformanceMode());
  useEffect(() => subscribeLivePerformanceMode(setLive), []);
  return (
    <SwitchRow
      label="Live performance mode"
      hint="For driving a projector or a second screen: holds detail steady instead of rescaling it mid-show, ignores the battery frame cap, and keeps drawing in an unfocused window. A fully hidden tab is still paused by the browser — keep the show window visible."
      checked={live}
      onChange={(next) => {
        setLivePerformanceMode(next);
      }}
    />
  );
}

const POWER_SAVER_OPTIONS: { value: PowerSaverMode; label: string }[] = [
  { value: 'auto', label: 'On battery' },
  { value: 'on', label: 'Always' },
  { value: 'off', label: 'Never' },
];

function describePowerSaving(
  level: PowerSavingLevel,
  mode: PowerSaverMode,
): string {
  if (level === 'saving') {
    return 'Holding 30 fps to stretch the charge. The low-power GPU is used from the next reload.';
  }
  if (level === 'conserving') {
    return 'Running on battery — holding 60 fps instead of the full display rate.';
  }
  return mode === 'auto'
    ? 'Uncapped while plugged in. On battery it holds 60 fps, then 30 fps below 35% charge.'
    : 'Uncapped — frames present as fast as the display allows.';
}

// Lazy loaders live at module scope: an `import()` expression inside a
// component, even in an effect or handler, makes React Compiler skip that
// whole component (#1540).
const loadPowerState = () => import('../core/power-state.ts');
const loadPowerSaverStore = () => import('../core/state/power-saver-store.ts');
const loadPerformanceSettingsStore = () =>
  import('../core/state/performance-settings-store.ts');

function PowerSaverRow() {
  const [mode, setMode] = useState<PowerSaverMode>('auto');
  const [level, setLevel] = useState<PowerSavingLevel>('off');

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    void Promise.all([loadPowerState(), loadPowerSaverStore()]).then(
      ([powerState, store]) => {
        if (disposed) return;
        setMode(store.getPowerSaverMode());
        void powerState.startBatteryMonitoring();
        // One subscription covers both inputs: the level is derived from the
        // stored mode *and* the live battery reading, and unplugging the machine
        // has to move this row without the user touching it.
        unsubscribe = powerState.subscribeToPowerSavingLevel((next) => {
          setLevel(next);
          setMode(store.getPowerSaverMode());
        });
      },
    );
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  const changeMode = (next: PowerSaverMode) => {
    setMode(next);
    void loadPowerSaverStore().then(({ setPowerSaverMode }) => {
      setPowerSaverMode(next);
    });
  };

  return (
    <div className="ctl-row">
      <span className="ctl-row__text">
        <label className="ctl-row__label" htmlFor="performance-power-saver">
          Save power
        </label>
        <span className="ctl-row__hint" role="status">
          {describePowerSaving(level, mode)}
        </span>
      </span>
      <select
        id="performance-power-saver"
        className="ctl-select ctl-select--auto"
        value={mode}
        onChange={(e) => changeMode(e.target.value as PowerSaverMode)}
      >
        {POWER_SAVER_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function PerformanceSection() {
  const [perf, setPerf] = useState(() => ({
    shaderQuality: DEFAULT_PERFORMANCE_SETTINGS.shaderQuality,
    particleBudget: DEFAULT_PERFORMANCE_SETTINGS.particleBudget,
    maxPixelRatio: DEFAULT_PERFORMANCE_SETTINGS.maxPixelRatio,
    loaded: false,
  }));
  const { engineSnapshot } = useEngineSnapshot();

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    loadPerformanceSettingsStore().then(
      ({ getActivePerformanceSettings, subscribeToPerformanceSettings }) => {
        if (disposed) return;
        const s = getActivePerformanceSettings();
        setPerf({
          shaderQuality: s.shaderQuality,
          particleBudget: s.particleBudget,
          maxPixelRatio: s.maxPixelRatio,
          loaded: true,
        });
        // Quality-preset changes can move maxPixelRatio while this panel is
        // open (a preset-derived resolution follows the preset), so stay
        // subscribed rather than reading once.
        unsubscribe = subscribeToPerformanceSettings((next) => {
          setPerf({
            shaderQuality: next.shaderQuality,
            particleBudget: next.particleBudget,
            maxPixelRatio: next.maxPixelRatio,
            loaded: true,
          });
        });
      },
    );
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  const setOption = <
    K extends 'shaderQuality' | 'particleBudget' | 'maxPixelRatio',
  >(
    key: K,
    value: PerformanceSettings[K],
  ) => {
    setPerf((p) => ({ ...p, [key]: value }));
    loadPerformanceSettingsStore().then(({ setPerformanceOption }) => {
      setPerformanceOption(key, value);
    });
  };

  const resetPerformance = () => {
    loadPerformanceSettingsStore().then(
      ({ resetPerformanceSettingsToDefaults }) => {
        const next = resetPerformanceSettingsToDefaults();
        setPerf({ ...next, loaded: true });
      },
    );
  };
  const resetConfirm = useTwoStepConfirm(() => resetPerformance());

  return (
    <section className="ctl-section">
      <div className="ctl-section__head">
        <h3 className="ctl-section__title">Performance</h3>
        {perf.loaded ? (
          // Resets the three controls in this section only; quality, power
          // saving and live mode keep their values. Asks once, in place.
          <button
            type="button"
            className="ctl-btn ctl-btn--quiet"
            onClick={resetConfirm.press}
            onBlur={resetConfirm.disarm}
            data-armed={resetConfirm.armed ? 'true' : undefined}
          >
            {resetConfirm.armed
              ? 'Reset these three for good'
              : 'Reset detail, particles and resolution'}
          </button>
        ) : null}
      </div>

      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="performance-detail">
            Detail
          </label>
          <span className="ctl-row__hint">
            Higher draws finer shading and asks more of the GPU. Low also skips
            preset blending.
          </span>
        </span>
        <select
          id="performance-detail"
          className="ctl-select ctl-select--auto"
          value={perf.shaderQuality}
          onChange={(e) =>
            setOption('shaderQuality', e.target.value as ShaderQuality)
          }
        >
          <option value="low">Low</option>
          <option value="balanced">Balanced</option>
          <option value="high">High</option>
        </select>
      </div>

      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="performance-particles">
            Particle density
          </label>
          <span className="ctl-row__hint">
            How much the visuals draw at once. Lower thins out busy presets.
          </span>
        </span>
        <select
          id="performance-particles"
          className="ctl-select ctl-select--auto"
          value={nearestStep(PARTICLE_DENSITY_STEPS, perf.particleBudget)}
          onChange={(e) =>
            setOption('particleBudget', parseFloat(e.target.value))
          }
        >
          {PARTICLE_DENSITY_STEPS.map((step) => (
            <option key={step.value} value={step.value}>
              {step.label}
            </option>
          ))}
        </select>
      </div>

      <div className="ctl-row">
        <span className="ctl-row__text">
          <label className="ctl-row__label" htmlFor="performance-resolution">
            Resolution limit
          </label>
          <span className="ctl-row__hint">
            Caps how many pixels are drawn on a high-density screen. Lower is
            softer but steadier.
          </span>
        </span>
        <select
          id="performance-resolution"
          className="ctl-select ctl-select--auto"
          value={nearestStep(RESOLUTION_LIMIT_STEPS, perf.maxPixelRatio)}
          onChange={(e) =>
            setOption('maxPixelRatio', parseFloat(e.target.value))
          }
        >
          {RESOLUTION_LIMIT_STEPS.map((step) => (
            <option key={step.value} value={step.value}>
              {step.label}
            </option>
          ))}
        </select>
      </div>

      <PowerSaverRow />

      <LivePerformanceRow />

      <div className="ctl-row">
        <span className="ctl-row__text">
          <span className="ctl-row__label">Adaptive quality</span>
          <span className="ctl-row__hint" role="status">
            {describeAdaptiveQualityStatus(
              engineSnapshot?.adaptiveQuality ?? null,
            )}
          </span>
        </span>
      </div>
    </section>
  );
}

export function SettingsSheetPanel({
  onCompatibilityModeChange,
  onMotionPreferenceChange,
  onOpenShortcuts,
  onOpenCredits,
  thumbMode = false,
  onThumbModeChange,
  hapticsEnabled = true,
  onHapticsEnabledChange,
  offline = false,
  installAvailable = false,
  onInstallApp,
  padActions,
  revealReduceFlashing = false,
  onReduceFlashingRevealed,
  voiceEnabled = false,
  voiceSupported = false,
  voiceListening = false,
  onVoiceEnabledChange,
}: {
  onCompatibilityModeChange: (enabled: boolean) => void;
  onMotionPreferenceChange: (enabled: boolean) => void;
  onOpenShortcuts: () => void;
  onOpenCredits: () => void;
  thumbMode?: boolean;
  onThumbModeChange?: (enabled: boolean) => void;
  hapticsEnabled?: boolean;
  onHapticsEnabledChange?: (enabled: boolean) => void;
  offline?: boolean;
  installAvailable?: boolean;
  onInstallApp?: () => void;
  /** Commands the hardware tab can map to a pad: the palette's own list. */
  padActions?: readonly PadActionChoice[];
  /** Opened from the stage's "Dimming flashes" notice: go to that switch. */
  revealReduceFlashing?: boolean;
  onReduceFlashingRevealed?: () => void;
  /** On-device voice commands (Web Speech API). */
  voiceEnabled?: boolean;
  voiceSupported?: boolean;
  voiceListening?: boolean;
  onVoiceEnabledChange?: (enabled: boolean) => void;
}) {
  const { ui, engine } = useWorkspace();
  const { engineSnapshot } = useEngineSnapshot();
  const source = engineSnapshot?.audioSource;
  const chooser = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const current = chooser.current;
    if (!source || !current?.open) return;
    if (current.contains(document.activeElement))
      current.querySelector('summary')?.focus();
    current.open = false;
  }, [source]);
  // Read straight from the theme store rather than threading two more props
  // through App: it is a module singleton with its own subscribe, and the
  // snapshot is a primitive, so there is nothing for a prop to add.
  const themeChoice = useSyncExternalStore(
    subscribeToThemePreference,
    () => getActiveThemePreference().theme,
    () => 'dark' as ThemeChoice,
  );
  const onThemeChange = (theme: ThemeChoice) => {
    setThemePreference({ theme });
    ui.setStatusMessage(
      `Theme: ${theme === 'system' ? 'match system' : theme}`,
    );
  };
  const motionPreference = ui.motionPreference;
  const qualityPreset = ui.qualityPreset;
  const renderPreferences = ui.renderPreferences;
  const qualityOptions = getSettingsPresetOptions();
  const overlays = useSyncExternalStore(
    subscribeToStageOverlayPreference,
    getStageOverlayPreference,
    getStageOverlayPreference,
  );

  const backendLabel = engineSnapshot?.backend
    ? engineSnapshot.backend === 'webgpu'
      ? 'WebGPU'
      : 'WebGL'
    : null;
  // Read once per panel open — the value only changes on a renderer probe,
  // which only happens on page load.
  // The renderer choice only applies on the next page load, so the row
  // offers the reload itself once a change is pending — "Reload to apply"
  // in a four-second toast left people to find the browser's own button.
  const [rendererReloadPending, setRendererReloadPending] = useState(false);
  const [rendererFallbackReason] = useState(() =>
    getLastRendererFallbackReason(),
  );

  const [activeTab, setActiveTab] = useState<
    'playback' | 'hardware' | 'graphics' | 'accessibility'
  >('playback');

  useLayoutEffect(() => {
    if (revealReduceFlashing) setActiveTab('accessibility');
  }, [revealReduceFlashing]);
  useEffect(() => {
    if (!revealReduceFlashing || activeTab !== 'accessibility') return;
    // A frame later, or the panel's own opening focus lands after this one.
    const frame = requestAnimationFrame(() => {
      document
        .getElementById(REDUCE_FLASHING_SWITCH_ID)
        ?.focus({ focusVisible: true } as FocusOptions);
      onReduceFlashingRevealed?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [revealReduceFlashing, activeTab, onReduceFlashingRevealed]);

  // The tablist role promises arrow-key movement; without it the tabs are
  // Tab+Enter only and the roving tabIndex below would strand focus.
  const tabOrder = [
    'playback',
    'hardware',
    'graphics',
    'accessibility',
  ] as const;
  const handleTablistKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const index = tabOrder.indexOf(activeTab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % tabOrder.length;
    else if (e.key === 'ArrowLeft')
      next = (index + tabOrder.length - 1) % tabOrder.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabOrder.length - 1;
    if (next === -1) return;
    e.preventDefault();
    e.stopPropagation();
    setActiveTab(tabOrder[next]);
    document.getElementById(`tab-${tabOrder[next]}`)?.focus();
  };

  return (
    <div
      className="stims-shell__sheet-panel stims-shell__sheet-panel--settings"
      data-telemetry-surface="settings"
    >
      <div
        className="ctl-tabs"
        role="tablist"
        aria-label="Settings categories"
        onKeyDown={handleTablistKeyDown}
      >
        <button
          id="tab-playback"
          aria-label="Playback and audio"
          type="button"
          role="tab"
          aria-selected={activeTab === 'playback'}
          aria-controls="panel-playback"
          tabIndex={activeTab === 'playback' ? 0 : -1}
          className={`ctl-tab ${activeTab === 'playback' ? 'ctl-tab--active' : ''}`}
          onClick={() => setActiveTab('playback')}
        >
          Playback
        </button>
        <button
          id="tab-hardware"
          aria-label="Hardware and MIDI"
          type="button"
          role="tab"
          aria-selected={activeTab === 'hardware'}
          aria-controls="panel-hardware"
          tabIndex={activeTab === 'hardware' ? 0 : -1}
          className={`ctl-tab ${activeTab === 'hardware' ? 'ctl-tab--active' : ''}`}
          onClick={() => setActiveTab('hardware')}
        >
          Hardware
        </button>
        <button
          id="tab-graphics"
          aria-label="Visuals and display"
          type="button"
          role="tab"
          aria-selected={activeTab === 'graphics'}
          aria-controls="panel-graphics"
          tabIndex={activeTab === 'graphics' ? 0 : -1}
          className={`ctl-tab ${activeTab === 'graphics' ? 'ctl-tab--active' : ''}`}
          onClick={() => setActiveTab('graphics')}
        >
          Visuals
        </button>
        <button
          id="tab-accessibility"
          aria-label="Device and appearance"
          type="button"
          role="tab"
          aria-selected={activeTab === 'accessibility'}
          aria-controls="panel-accessibility"
          tabIndex={activeTab === 'accessibility' ? 0 : -1}
          className={`ctl-tab ${activeTab === 'accessibility' ? 'ctl-tab--active' : ''}`}
          onClick={() => setActiveTab('accessibility')}
        >
          Device
        </button>
      </div>
      {activeTab === 'playback' ? (
        <div role="tabpanel" id="panel-playback" aria-labelledby="tab-playback">
          <section className="ctl-section">
            <details ref={chooser} className="ctl-disclosure">
              <summary>
                Audio ·{' '}
                {source ? (SOURCE_NAMES[source] ?? source) : 'No source'} ·
                Change
              </summary>
              <AudioSourcePanel />
            </details>
          </section>

          <section className="ctl-section">
            <div className="ctl-section__head">
              <h3 className="ctl-section__title">Playback and transitions</h3>
            </div>
            <SwitchRow
              label="Autoplay"
              hint="Automatically shuffles to a new preset while audio plays."
              checked={engineSnapshot?.autoplay ?? false}
              onChange={(next) => engine.setAutoplay(next)}
            />
            <div className="ctl-row">
              <span className="ctl-row__text">
                <label className="ctl-row__label" htmlFor="transition-mode">
                  Preset transitions
                </label>
                <span className="ctl-row__hint">
                  Blend crossfades into the next preset. Cut switches instantly.
                </span>
              </span>
              <select
                id="transition-mode"
                className="ctl-select ctl-select--auto"
                value={engineSnapshot?.transitionMode ?? 'blend'}
                onChange={(e) =>
                  engine.setTransitionMode(e.target.value as 'blend' | 'cut')
                }
              >
                <option value="blend">Blend</option>
                <option value="cut">Cut</option>
              </select>
            </div>
            {(engineSnapshot?.transitionMode ?? 'blend') === 'blend' ? (
              <div className="ctl-row">
                <span className="ctl-row__text">
                  <label className="ctl-row__label" htmlFor="blend-duration">
                    Blend duration
                  </label>
                </span>
                <select
                  id="blend-duration"
                  className="ctl-select ctl-select--auto"
                  value={nearestStep(
                    BLEND_DURATION_STEPS,
                    engineSnapshot?.blendDuration ?? 0.3,
                  )}
                  onChange={(e) =>
                    engine.setBlendDuration(parseFloat(e.target.value))
                  }
                >
                  {BLEND_DURATION_STEPS.map((step) => (
                    <option key={step.value} value={step.value}>
                      {step.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </section>

          <RoomDisplaySection />

          <SyncSessionSection />
        </div>
      ) : null}

      {activeTab === 'hardware' ? (
        <div role="tabpanel" id="panel-hardware" aria-labelledby="tab-hardware">
          <PerformanceHardwareSection padActions={padActions} />
        </div>
      ) : null}

      {activeTab === 'graphics' ? (
        <div role="tabpanel" id="panel-graphics" aria-labelledby="tab-graphics">
          {/* The quality preset sets the detail, particle and resolution
              controls below it, so it belongs directly above them. It used to
              sit in Playback & Audio, which meant changing how hard the
              renderer works spanned two tabs — one of them named for the job
              and one of them not. */}
          <section className="ctl-section">
            <div className="ctl-section__head">
              <h3 className="ctl-section__title">Visual quality</h3>
            </div>
            <div
              className="ctl-options"
              role="radiogroup"
              aria-label="Visual quality"
            >
              {qualityOptions.map((preset) => (
                <label
                  key={preset.id}
                  className="ctl-option"
                  title={describeQualityNumbers(preset)}
                >
                  <input
                    type="radio"
                    name="quality-preset"
                    className="ctl-option__input"
                    value={preset.id}
                    checked={preset.id === qualityPreset.id}
                    onChange={() => engine.setQualityPreset(preset.id)}
                  />
                  <span className="ctl-option__label">{preset.label}</span>
                  <span className="ctl-option__hint">{preset.description}</span>
                </label>
              ))}
            </div>
            <p className="ctl-readout">
              {describeQualityNumbers(qualityPreset)}
            </p>
          </section>
          <PerformanceSection />
          <FieldReportsSection />
          <section className="ctl-section">
            <div className="ctl-section__head">
              <h3 className="ctl-section__title">Graphics</h3>
              {backendLabel ? (
                <span className="ctl-readout">running on {backendLabel}</span>
              ) : null}
            </div>

            {engineSnapshot?.backend === 'webgl' && rendererFallbackReason ? (
              <p className="ctl-row__hint">
                WebGL because: {rendererFallbackReason}
              </p>
            ) : null}

            <div className="ctl-row ctl-row--stack">
              <span className="ctl-row__text">
                <label className="ctl-row__label" htmlFor="backend-select">
                  Renderer
                </label>
                <span className="ctl-row__hint">
                  Auto follows the browser's stability rules. WebGL is the safer
                  fallback. Changing this takes effect after a reload.
                </span>
              </span>
              <select
                id="backend-select"
                className="ctl-select"
                value={
                  renderPreferences.compatibilityMode
                    ? 'webgl'
                    : hasWebGPUCompatibilityGapOverride()
                      ? 'webgpu'
                      : 'auto'
                }
                onChange={(event) => {
                  const val = event.target.value as 'auto' | 'webgl' | 'webgpu';
                  if (val === 'webgl') {
                    onCompatibilityModeChange(true);
                    setWebGPUCompatibilityGapOverride(false);
                  } else if (val === 'webgpu') {
                    onCompatibilityModeChange(false);
                    setWebGPUCompatibilityGapOverride(true);
                  } else {
                    onCompatibilityModeChange(false);
                    setWebGPUCompatibilityGapOverride(false);
                  }
                  setRendererReloadPending(true);
                }}
              >
                <option value="auto">Auto</option>
                <option value="webgpu">WebGPU</option>
                <option value="webgl">WebGL</option>
              </select>
            </div>
            {rendererReloadPending ? (
              <div className="ctl-row">
                <span className="ctl-row__text">
                  <span className="ctl-row__hint">
                    The new renderer starts on the next load. Reloading stops
                    the audio; you start it again after.
                  </span>
                </span>
                <button
                  type="button"
                  className="ctl-btn"
                  onClick={() => window.location.reload()}
                >
                  Reload (stops audio)
                </button>
              </div>
            ) : null}
          </section>

          <section className="ctl-section">
            <div className="ctl-section__head">
              <h3 className="ctl-section__title">Stage overlays</h3>
            </div>
            <SwitchRow
              label="Preset title card"
              hint="Shows the preset's name large on the stage for a moment each time it changes."
              checked={overlays.presetTitleCard}
              onChange={(next) =>
                setStageOverlayPreference({ presetTitleCard: next })
              }
            />
            <SwitchRow
              label="Music-pattern coding lab (Strudel)"
              hint="Opens a panel on the stage where you write music patterns in code; they play and drive the visuals."
              checked={overlays.strudelLab}
              onChange={(next) =>
                setStageOverlayPreference({ strudelLab: next })
              }
            />
            <SwitchRow
              label="Frame-rate readout on the stage"
              hint="Overlays frames per second, the quality level, and the values the shaders receive."
              checked={overlays.debugHud}
              onChange={(next) => setStageOverlayPreference({ debugHud: next })}
            />
          </section>
        </div>
      ) : null}

      {activeTab === 'accessibility' ? (
        <div
          role="tabpanel"
          id="panel-accessibility"
          aria-labelledby="tab-accessibility"
        >
          <section className="ctl-section">
            <div className="ctl-section__head">
              <h3 className="ctl-section__title">Appearance</h3>
            </div>
            <div className="ctl-row">
              <span className="ctl-row__text">
                <label className="ctl-row__label" htmlFor="theme-choice">
                  Theme
                </label>
                <span className="ctl-row__hint">
                  Applies to the controls and panels. The visuals themselves
                  always play on a dark stage.
                </span>
              </span>
              <select
                id="theme-choice"
                className="ctl-select ctl-select--auto"
                value={themeChoice}
                onChange={(e) => onThemeChange(e.target.value as ThemeChoice)}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
                <option value="system">Match system</option>
              </select>
            </div>
          </section>
          <section className="ctl-section">
            <div className="ctl-section__head">
              <h3 className="ctl-section__title">On this device</h3>
            </div>
            <SwitchRow
              label="Thumb mode"
              hint="Moves the controls within reach at the bottom of the screen."
              checked={thumbMode}
              onChange={(next) => onThumbModeChange?.(next)}
            />
            <SwitchRow
              label="Touch haptics"
              hint="Buzzes on tap where the phone supports it."
              checked={hapticsEnabled}
              onChange={(next) => onHapticsEnabledChange?.(next)}
            />
            <SwitchRow
              label="Steer by tilting the device"
              hint="On a phone or tablet with a motion sensor, tilting it moves the visuals. Not the Motion slider, which scales camera movement."
              checked={motionPreference.enabled}
              onChange={onMotionPreferenceChange}
            />
            {offline ? (
              <p className="ctl-section__note">
                You're offline. The AI tools work again once you reconnect.
              </p>
            ) : installAvailable ? (
              <button type="button" className="ctl-btn" onClick={onInstallApp}>
                Install Stims on this device
              </button>
            ) : null}
          </section>
          <AccessibilitySection
            voiceEnabled={voiceEnabled}
            voiceSupported={voiceSupported}
            voiceListening={voiceListening}
            onVoiceEnabledChange={onVoiceEnabledChange}
          />
          <SensoryMoodSection />
          <HelpSection
            onOpenShortcuts={onOpenShortcuts}
            onOpenCredits={onOpenCredits}
          />
        </div>
      ) : null}
    </div>
  );
}
