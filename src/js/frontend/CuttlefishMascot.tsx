/**
 * The cuttlefish beside the launch page's nameplate.
 *
 * A cuttlefish is a living visualizer that can calm itself down: its skin
 * plays patterns in real time, and it softens them when it is overwhelmed.
 * Its skin here is the preset running behind the page, slowed through a
 * low-pass filter so the mascot can never strobe (cuttlefish-skin.ts has the
 * filter and the reasoning). With nothing on stage (phones and low-power
 * devices, where the attract preview does not run) it shows its resting
 * skin: a field of chromatophore dots.
 *
 * Its manners:
 * - It never startles. Nothing about it changes faster than the filter
 *   allows, and it ignores the Y white flash.
 * - It calms down with you. Reduce flashing slows its skin further and
 *   softens it; reduced motion (the OS setting, or the Motion slider at or
 *   below its reduced-motion default) stills its fin and lets its colours
 *   drift only once a second.
 * - It is only as bright as the stage. The flash governor, the brightness
 *   ceiling and a blackout dim it exactly as they dim the stage.
 *
 * Decorative: hidden from assistive technology, adds no text to the
 * nameplate, and is positioned out of flow so the nameplate's box (which the
 * boot cover in index.html matches line for line) does not move.
 *
 * It paints only while the launch page is the thing on screen: once the
 * visualizer is live this page sits faded behind the stage, and the mascot
 * stops reading frames.
 */
import { useEffect, useId, useRef, useState } from 'react';
import {
  getActiveAccessibilityPreference,
  isFreezeFrameActive,
  REDUCED_MOTION_DEFAULT_SCALE,
  subscribeToAccessibilityPreference,
} from '../core/accessibility-preferences.ts';
import { subscribeToFrameDrawn } from '../core/frame-drawn.ts';
import {
  readLiveStagePresentation,
} from '../core/services/stage-presentation.ts';
import {
  createSkinPainter,
  resolveSkinMode,
  type SkinMode,
} from './cuttlefish-skin.ts';
import { useWorkspace } from './workspace-context.tsx';

/** Drawn on a 72 x 40 grid, facing right: mantle, head, three arms. */
const VIEW_BOX = '0 0 72 40';

/** The body, head and arms as one outline: the skin is cut to it. */
const CUTTLEFISH_BODY_PATH =
  'M6 20C6 12 16 9 28 9C38 9 46 11 50 14' +
  'C53 13 56 14 57 16C61 15 65 14 69 12C67 16 64 18 62 19' +
  'C65 20 68 21 70 22C66 23 63 22 61 22' +
  'C64 24 67 26 68 28C64 27 60 25 57 24' +
  'C56 26 53 27 50 26C46 29 38 31 28 31C16 31 6 28 6 20Z';

/** The fin: a skirt around the mantle, above and below. */
const FIN_PATHS = [
  'M8 15C14 7.5 30 5.5 48 10.5',
  'M8 25C14 32.5 30 34.5 48 29.5',
] as const;

/** The W-shaped pupil, the most cuttlefish thing about a cuttlefish. */
const PUPIL_PATH =
  'M49.3 17.4Q50 19.4 50.7 18.2Q51.1 17.4 51.5 18.2Q52.2 19.4 52.9 17.4';

const SKIN_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEW_BOX}"><path d="${CUTTLEFISH_BODY_PATH}"/></svg>`,
)}")`;

/** Resting chromatophores, on a loose hexagonal grid over the body. */
const CHROMATOPHORES = (() => {
  const dots: { x: number; y: number; r: number }[] = [];
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 16; col += 1) {
      const x = 8 + col * 4 + (row % 2) * 2;
      const y = 10.5 + row * 4;
      // Larger toward the middle of the mantle, as on the animal.
      const r = 0.7 + 0.6 * Math.sin(((col + 1) / 17) * Math.PI);
      dots.push({ x, y, r: Math.round(r * 100) / 100 });
    }
  }
  return dots;
})();

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function readSkinMode(): SkinMode {
  const preference = getActiveAccessibilityPreference();
  return resolveSkinMode({
    reduceFlashing: preference.reduceFlashing,
    reducedMotion:
      prefersReducedMotion() ||
      preference.motionScale <= REDUCED_MOTION_DEFAULT_SCALE,
  });
}

/** The skin's backing size: its CSS box at up to twice device pixels. */
function fitSkinCanvas(canvas: HTMLCanvasElement) {
  const box = canvas.getBoundingClientRect();
  const ratio = Math.min(
    2,
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  );
  const width = Math.max(1, Math.round((box.width || 58) * ratio));
  const height = Math.max(1, Math.round((box.height || 32) * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

export function CuttlefishMascot({ live }: { live: boolean }) {
  const { ui } = useWorkspace();
  const skinRef = useRef<HTMLCanvasElement | null>(null);
  const [mode, setMode] = useState<SkinMode>(readSkinMode);
  const modeRef = useRef(mode);
  const reactId = useId();
  const pupilMaskId = `stims-cuttlefish-eye-${reactId.replace(/\W/g, '')}`;

  useEffect(() => {
    const update = () => {
      const next = readSkinMode();
      modeRef.current = next;
      setMode(next);
    };
    const stopPreference = subscribeToAccessibilityPreference(update);
    const query =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    query?.addEventListener?.('change', update);
    return () => {
      stopPreference();
      query?.removeEventListener?.('change', update);
    };
  }, []);

  useEffect(() => {
    const skin = skinRef.current;
    if (live || !skin || typeof document === 'undefined') return;
    fitSkinCanvas(skin);
    const painter = createSkinPainter({
      skin,
      sample: document.createElement('canvas'),
      getStageCanvas: () =>
        ui.stageRef.current?.querySelector('canvas') ?? null,
      readPresentation: () => readLiveStagePresentation(ui.stageRef.current),
      getMode: () => modeRef.current,
      isHeld: isFreezeFrameActive,
    });
    if (!painter) return;
    return subscribeToFrameDrawn(painter.paint);
  }, [live, ui.stageRef]);

  return (
    <span
      className="stims-cuttlefish"
      data-mode={mode}
      data-live={live ? 'true' : 'false'}
      aria-hidden="true"
    >
      <span
        className="stims-cuttlefish__skin"
        style={{ maskImage: SKIN_MASK, WebkitMaskImage: SKIN_MASK }}
      >
        <svg
          className="stims-cuttlefish__resting"
          viewBox={VIEW_BOX}
          preserveAspectRatio="none"
          focusable="false"
        >
          {CHROMATOPHORES.map((dot) => (
            <circle
              key={`${dot.x}-${dot.y}`}
              cx={dot.x}
              cy={dot.y}
              r={dot.r}
            />
          ))}
        </svg>
        <canvas ref={skinRef} className="stims-cuttlefish__live-skin" />
      </span>
      <svg
        className="stims-cuttlefish__line"
        viewBox={VIEW_BOX}
        preserveAspectRatio="none"
        focusable="false"
      >
        <defs>
          <mask id={pupilMaskId} maskUnits="userSpaceOnUse">
            <rect x="0" y="0" width="72" height="40" fill="#fff" />
            <path
              d={PUPIL_PATH}
              fill="none"
              stroke="#000"
              strokeWidth="1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </mask>
        </defs>
        {FIN_PATHS.map((d) => (
          <path key={d} className="stims-cuttlefish__fin" d={d} />
        ))}
        <path className="stims-cuttlefish__outline" d={CUTTLEFISH_BODY_PATH} />
        <ellipse
          className="stims-cuttlefish__eye"
          cx="51.1"
          cy="18"
          rx="2.6"
          ry="2.2"
          mask={`url(#${pupilMaskId})`}
        />
      </svg>
    </span>
  );
}
