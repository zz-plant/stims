/**
 * The cuttlefish in the controls pill, before the preset title.
 *
 * A cuttlefish is a living visualizer that can calm itself down: its skin
 * plays patterns in real time, and it softens them when it is overwhelmed.
 * Its skin here is the preset that is playing, slowed through a low-pass
 * filter so the mascot can never strobe (cuttlefish-skin.ts has the filter
 * and the reasoning). Until a preset's colour has faded in it shows its
 * resting skin: a field of chromatophore dots. Over either one, slow dark
 * bands sweep from head to tail, like the "passing clouds" a hunting
 * cuttlefish plays down its body: the one motion here big enough to read at
 * pill size, and too slow (under one band a second past any point) to flash.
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
 * Decorative: hidden from assistive technology and adds no text to the
 * pill. It reads frames only while `active` (the pill is showing); when the
 * pill comes back, the skin eases from its last picture to the current one
 * through the same filter, so even a hard cut between presets arrives slowly.
 * Phones hide it, because the pill's width there belongs to the title.
 *
 * It also sits after the Stims nameplate on the opening card, so a visitor
 * meets it before anything plays (`placement="nameplate"`). There it is never
 * `active`: no stage is drawing yet, so it wears its resting skin, and its fin
 * ripples three times and then rests beside the headline. Phones keep that one,
 * because the nameplate has the room the pill does not.
 */
import { useEffect, useId, useRef, useState } from 'react';
import styles from '../../css/CuttlefishMascot.module.css';
import {
  getActiveAccessibilityPreference,
  isFreezeFrameActive,
  REDUCED_MOTION_DEFAULT_SCALE,
  subscribeToAccessibilityPreference,
} from '../core/accessibility-preferences.ts';
import { subscribeToFrameDrawn } from '../core/frame-drawn.ts';
import { readLiveStagePresentation } from '../core/services/stage-presentation.ts';
import {
  createSkinPainter,
  resolveSkinMode,
  type SkinMode,
} from './cuttlefish-skin.ts';
import { useWorkspace } from './workspace-context.tsx';

/** Drawn on a 96 x 48 grid, facing right: mantle, head, eye and arms. */
const VIEW_BOX = '0 0 96 48';

/** The mantle is an ellipse; the fin and the skin are fitted to it. */
const MANTLE = { cx: 36, cy: 24, rx: 26, ry: 12.5 } as const;

const round = (value: number) => Math.round(value * 100) / 100;

/** A point on the mantle's ellipse, pushed out by `offset`. */
function mantlePoint(degrees: number, offset = 0) {
  const t = (degrees * Math.PI) / 180;
  return {
    x: round(MANTLE.cx + (MANTLE.rx + offset) * Math.cos(t)),
    y: round(MANTLE.cy + (MANTLE.ry + offset) * Math.sin(t)),
  };
}

const NECK_TOP = mantlePoint(-40);
const NECK_BOTTOM = mantlePoint(40);

/**
 * The body as one outline, which the skin is cut to: the mantle's arc round
 * the tail, a short domed head, and the arms drawn together, blunt at the tip.
 */
const CUTTLEFISH_BODY_PATH =
  `M${NECK_TOP.x} ${NECK_TOP.y}` +
  'C59 13.8 64.5 13.6 68.5 15.4' +
  'C72 16.6 76 18.2 79.5 19.8' +
  'C82 20.8 84.4 21.8 85.2 23' +
  'C85.8 24 85.6 25.4 84.8 26.2' +
  'C82.6 27.6 79.6 29 76.5 30.2' +
  'C73.5 31.4 71 32.6 68.5 33.2' +
  `C64.5 34.6 59 34.2 ${NECK_BOTTOM.x} ${NECK_BOTTOM.y}` +
  `A${MANTLE.rx} ${MANTLE.ry} 0 1 1 ${NECK_TOP.x} ${NECK_TOP.y}Z`;

/**
 * The fin: one ruffled skirt from behind the head on top, round the tail,
 * to behind the head underneath, as on the animal. FIN_EDGE_PATH is its
 * free edge; FIN_WEB_PATH closes it against the mantle, for a faint fill.
 */
const FIN_EDGE = (() => {
  const points: { x: number; y: number }[] = [];
  const from = -45;
  const to = -315;
  const steps = 132;
  for (let i = 0; i <= steps; i += 1) {
    const degrees = from + ((to - from) * i) / steps;
    // The skirt is widest along the flanks and narrows toward each end.
    const along = Math.sin((i / steps) * Math.PI);
    const wave = Math.sin((i / steps) * Math.PI * 15);
    points.push(mantlePoint(degrees, 0.6 + along * (2.4 + 1 * wave)));
  }
  return points;
})();

const FIN_EDGE_PATH = FIN_EDGE.map(
  (point, i) => `${i === 0 ? 'M' : 'L'}${point.x} ${point.y}`,
).join('');

const FIN_WEB_PATH = (() => {
  const start = mantlePoint(-45);
  const end = mantlePoint(-315);
  return `${FIN_EDGE_PATH}L${end.x} ${end.y}A${MANTLE.rx} ${MANTLE.ry} 0 1 1 ${start.x} ${start.y}Z`;
})();

/** Where the mantle's edge meets the head. */
const MANTLE_EDGE_PATH = `M${NECK_TOP.x + 0.6} ${NECK_TOP.y + 0.8}Q58.4 24 ${NECK_BOTTOM.x + 0.6} ${NECK_BOTTOM.y - 0.8}`;

/** The arms, as three strokes drawn together toward the tip. */
const ARM_PATHS = [
  'M70.5 19.6C75.5 20.4 79.5 21.6 83.4 22.8',
  'M70.5 24.4C75.5 24.4 80 24.5 84.6 24.6',
  'M70.5 29C75 28.2 78.8 27.2 82.6 26.2',
] as const;

/** The ridge over the eye. */
const BROW_PATH = 'M58.6 17.9Q62.8 15.5 67.2 18.1';

/** A little large for the head, which is most of what makes it a character. */
const EYE = { cx: 62.8, cy: 21.6, rx: 4, ry: 3.4 } as const;

/** The W-shaped pupil, the most cuttlefish thing about a cuttlefish. */
const PUPIL_PATH =
  'M60.3 20.8Q61.3 23.8 62.2 22.1Q62.8 21 63.4 22.1Q64.3 23.8 65.3 20.8';

const SKIN_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEW_BOX}"><path d="${CUTTLEFISH_BODY_PATH}"/></svg>`,
)}")`;

/**
 * Resting chromatophores, on a loose hexagonal grid over the body. They are
 * larger toward the middle of the mantle, as on the animal, and swell and
 * shrink in slanted bands across it, like the zebra pattern a resting
 * cuttlefish wears; the head and arms keep the plain small dots.
 */
const CHROMATOPHORES = (() => {
  const dots: { x: number; y: number; r: number }[] = [];
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 25; col += 1) {
      const x = 7 + col * 3.4 + (row % 2) * 1.7;
      const y = 11.5 + row * 3.4;
      const along = Math.max(0, 1 - Math.abs(x - MANTLE.cx) / 42);
      const across = Math.max(0, 1 - Math.abs(y - MANTLE.cy) / 16);
      const onMantle = x < MANTLE.cx + MANTLE.rx - 4;
      const band = onMantle
        ? 0.5 + 0.5 * Math.sin(x * 0.37 + (y - MANTLE.cy) * 0.22)
        : 0.5;
      const r = 0.4 + 0.95 * along * across * (0.2 + 0.8 * band);
      dots.push({ x: round(x), y: round(y), r: round(r) });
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

export function CuttlefishMascot({
  active,
  placement = 'pill',
}: {
  active: boolean;
  /** Where it sits: the controls pill, or after the opening card's nameplate. */
  placement?: 'pill' | 'nameplate';
}) {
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
    if (!active || !skin || typeof document === 'undefined') return;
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
  }, [active, ui.stageRef]);

  return (
    <span
      className={styles.root}
      data-mode={mode}
      data-active={active ? 'true' : 'false'}
      data-placement={placement}
      aria-hidden="true"
    >
      <span
        className={styles.skin}
        style={{ maskImage: SKIN_MASK, WebkitMaskImage: SKIN_MASK }}
      >
        <svg
          className={styles.resting}
          viewBox={VIEW_BOX}
          preserveAspectRatio="none"
          focusable="false"
          aria-hidden="true"
        >
          {CHROMATOPHORES.map((dot) => (
            <circle key={`${dot.x}-${dot.y}`} cx={dot.x} cy={dot.y} r={dot.r} />
          ))}
        </svg>
        <canvas ref={skinRef} className={styles.liveSkin} />
        <span className={styles.clouds} />
      </span>
      <svg
        className={styles.line}
        viewBox={VIEW_BOX}
        preserveAspectRatio="none"
        focusable="false"
        aria-hidden="true"
      >
        <defs>
          <mask id={pupilMaskId} maskUnits="userSpaceOnUse">
            <rect x="0" y="0" width="96" height="48" fill="white" />
            <path
              d={PUPIL_PATH}
              fill="none"
              stroke="black"
              strokeWidth="1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </mask>
        </defs>
        <path className={styles.finWeb} d={FIN_WEB_PATH} />
        <path className={styles.fin} d={FIN_EDGE_PATH} />
        <path className={styles.outline} d={CUTTLEFISH_BODY_PATH} />
        <path className={styles.detail} d={MANTLE_EDGE_PATH} />
        <path className={styles.detail} d={BROW_PATH} />
        {ARM_PATHS.map((d) => (
          <path key={d} className={styles.detail} d={d} />
        ))}
        <ellipse
          className={styles.eye}
          cx={EYE.cx}
          cy={EYE.cy}
          rx={EYE.rx}
          ry={EYE.ry}
          mask={`url(#${pupilMaskId})`}
        />
        <path className={styles.pupil} d={PUPIL_PATH} />
      </svg>
    </span>
  );
}
