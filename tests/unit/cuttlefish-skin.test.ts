/**
 * The cuttlefish's skin copies the preset on stage, and must never strobe
 * however hard the preset does. These run strobes through the real painter
 * (on one-level fake canvases) and score what the skin shows with the same
 * flash analyzer the catalog audit uses.
 */
import { describe, expect, test } from 'bun:test';
import { analyzeRgbaFrames } from 'flash-guard';
import {
  createSkinPainter,
  resolveSkinMode,
  SKIN_TIMING,
  type SkinMode,
} from '../../src/js/frontend/cuttlefish-skin.ts';
import { greyCanvas } from '../grey-canvas.ts';

const FRAME_MS = 1000 / 60;
const WIDTH = 48;
const HEIGHT = 27;
/**
 * The live skin's CSS filter lifts it after the low-pass (brightness 1.15
 * and contrast 1.1, a slope of about 1.27 at most), so swings on screen are
 * up to that much larger. The strobe tests score the skin with this gain.
 */
const CSS_GAIN = 1.3;

function rig(
  mode: SkinMode,
  {
    luminance = () => 1,
    flash = () => false,
    held = () => false,
  }: {
    luminance?: () => number;
    flash?: () => boolean;
    held?: () => boolean;
  } = {},
) {
  const stage = greyCanvas(0);
  const skin = greyCanvas(0, { width: WIDTH, height: HEIGHT });
  const sample = greyCanvas(0, { width: WIDTH, height: HEIGHT });
  const painter = createSkinPainter({
    skin,
    sample,
    getStageCanvas: () => stage,
    readPresentation: () => ({ luminance: luminance(), flash: flash() }),
    getMode: () => mode,
    isHeld: held,
  });
  if (!painter) throw new Error('no painter');
  return { stage, skin, painter };
}

/** A uniform frame of one grey (or red) level, as the analyzer reads it. */
function frameOf(level: number, red: boolean) {
  const frame = new Uint8Array(WIDTH * HEIGHT * 4);
  const value = Math.round(level);
  for (let i = 0; i < frame.length; i += 4) {
    frame[i] = value;
    frame[i + 1] = red ? 0 : value;
    frame[i + 2] = red ? 0 : value;
    frame[i + 3] = 255;
  }
  return frame;
}

/** Drive a full-field strobe for `seconds` at 60 fps; score stage and skin. */
function strobe(
  mode: SkinMode,
  hz: number,
  duty: number,
  red: boolean,
  seconds = 5,
) {
  const { stage, skin, painter } = rig(mode);
  const stageFrames: Uint8Array[] = [];
  const skinFrames: Uint8Array[] = [];
  for (let i = 0; i < seconds * 60; i += 1) {
    const now = i * FRAME_MS;
    stage.level = ((now / 1000) * hz) % 1 < duty ? 255 : 0;
    painter.paint(now);
    stageFrames.push(frameOf(stage.level, red));
    skinFrames.push(frameOf(Math.min(255, (skin.level ?? 0) * CSS_GAIN), red));
  }
  const options = { width: WIDTH, height: HEIGHT, deltaMs: FRAME_MS };
  return {
    stage: analyzeRgbaFrames(stageFrames, options),
    skin: analyzeRgbaFrames(skinFrames, options),
  };
}

const MODES: SkinMode[] = ['live', 'calm', 'still'];
const RATES = [3.5, 4, 6, 8, 12, 15, 20, 30];
const DUTIES = [0.1, 0.5, 0.9];

describe('the skin never strobes', () => {
  for (const mode of MODES) {
    for (const red of [false, true]) {
      test(`${mode}: ${red ? 'red' : 'white'} full-field strobes`, () => {
        let failingInputs = 0;
        for (const hz of RATES) {
          for (const duty of DUTIES) {
            const { stage, skin } = strobe(mode, hz, duty, red);
            const stagePeak = red
              ? stage.peakRedFlashesPerSecond
              : stage.peakFlashesPerSecond;
            // At 60 fps a few rate and duty pairs alias to a steady frame;
            // only strobes that really fail WCAG 2.3.1 count as inputs.
            if (stagePeak > 3) failingInputs += 1;
            // The copy beside the headline does not flash at all.
            expect({ hz, duty, flashes: skin.totalFlashes }).toEqual({
              hz,
              duty,
              flashes: 0,
            });
            expect({ hz, duty, red: skin.totalRedFlashes }).toEqual({
              hz,
              duty,
              red: 0,
            });
          }
        }
        expect(failingInputs).toBeGreaterThanOrEqual(20);
      });
    }
  }
});

describe('the skin shows the stage', () => {
  const settle = (
    mode: SkinMode,
    level: number,
    options?: Parameters<typeof rig>[1],
  ) => {
    const harness = rig(mode, options);
    harness.stage.level = level;
    for (let i = 0; i < 40 * 60; i += 1) harness.painter.paint(i * FRAME_MS);
    return harness.skin.level ?? 0;
  };

  test('settles on the colour of a steady preset', () => {
    for (const mode of MODES) expect(settle(mode, 200)).toBeGreaterThan(190);
  });

  test('is dimmed exactly as the stage is', () => {
    expect(settle('live', 200, { luminance: () => 0.5 })).toBeCloseTo(100, -1);
    expect(settle('live', 200, { luminance: () => 0 })).toBeLessThan(1);
  });

  test('ignores the white flash and a frozen stage', () => {
    expect(settle('live', 200, { flash: () => true })).toBe(0);
    expect(settle('live', 200, { held: () => true })).toBe(0);
  });

  test('fades in rather than jumping', () => {
    const { stage, skin, painter } = rig('live');
    stage.level = 255;
    painter.paint(0);
    expect(skin.level ?? 0).toBeLessThan(255 * 0.1);
  });

  test('with reduced motion, repaints at most once a second', () => {
    const { stage, skin, painter } = rig('still');
    const levels = new Set<number>();
    for (let i = 0; i < 3 * 60; i += 1) {
      stage.level = i % 2 === 0 ? 255 : 0;
      painter.paint(i * FRAME_MS);
      levels.add(skin.level ?? 0);
    }
    // Three seconds: the first paint, then one a second.
    expect(levels.size).toBeLessThanOrEqual(4);
    expect(SKIN_TIMING.still.paintIntervalMs).toBeGreaterThanOrEqual(1000);
  });
});

describe('resolveSkinMode', () => {
  test('reduced motion wins, then Reduce flashing', () => {
    expect(
      resolveSkinMode({ reduceFlashing: false, reducedMotion: false }),
    ).toBe('live');
    expect(
      resolveSkinMode({ reduceFlashing: true, reducedMotion: false }),
    ).toBe('calm');
    expect(resolveSkinMode({ reduceFlashing: true, reducedMotion: true })).toBe(
      'still',
    );
  });
});
