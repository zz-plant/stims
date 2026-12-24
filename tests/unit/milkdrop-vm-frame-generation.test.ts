import { describe, expect, test } from 'bun:test';
import {
  buildMainWaveFrame,
  defaultSignalEnv,
} from '../../src/js/milkdrop/vm/frame-generation.ts';
import {
  buildMesh,
  signedZoomScale,
} from '../../src/js/milkdrop/vm/geometry-builder.ts';

describe('milkdrop vm frame generation', () => {
  test('mesh zoom keeps its sign: zoom = -1 is a mirror, not a 0.02 collapse', () => {
    // MilkDrop's powf(zoom, powf(zoomexp, 2r-1)) with zoomexp 1 is exactly
    // zoom, so `zoom = -1` samples through the centre. Clamping the signed
    // value to [0.02, 50] shrank the whole frame onto its centre pixel for
    // the 23 bundled presets that mirror this way (2026-09-15).
    expect(signedZoomScale(-1, 1)).toBe(-1);
    expect(signedZoomScale(-1.01, 1)).toBe(-1.01);
    expect(signedZoomScale(-100, 1)).toBe(-50);
    expect(signedZoomScale(-2, 1.5)).toBe(-(2 ** 1.5));
    // Positive zooms are untouched by the change.
    expect(signedZoomScale(1.02, 1)).toBe(1.02);
    expect(signedZoomScale(0, 1)).toBe(0.02);
    expect(signedZoomScale(100, 100)).toBe(50);
  });

  test('keeps an explicitly disabled mesh fully transparent', () => {
    const mesh = buildMesh({
      state: {
        mesh_alpha: 0,
        mesh_r: 1,
        mesh_g: 1,
        mesh_b: 1,
      },
      meshField: {
        density: 2,
        points: [
          { sourceX: -1, sourceY: -1, x: -1, y: -1 },
          { sourceX: 1, sourceY: -1, x: 1, y: -1 },
          { sourceX: -1, sourceY: 1, x: -1, y: 1 },
          { sourceX: 1, sourceY: 1, x: 1, y: 1 },
        ],
        program: null,
        signals: null,
      },
    });

    expect(mesh.positions.length).toBeGreaterThan(0);
    expect(mesh.alpha).toBe(0);
  });

  test('stretches the mesh overlay over the whole screen, not its centre square', () => {
    const corners = {
      density: 2,
      points: [
        { sourceX: -1, sourceY: -1, x: -1, y: -1 },
        { sourceX: 1, sourceY: -1, x: 1, y: -1 },
        { sourceX: -1, sourceY: 1, x: -1, y: 1 },
        { sourceX: 1, sourceY: 1, x: 1, y: 1 },
      ],
      program: null,
      signals: null,
    };
    const extents = (aspect: number) => {
      const { positions } = buildMesh({
        state: {},
        meshField: corners,
        aspect,
      });
      let maxX = 0;
      let maxY = 0;
      for (let index = 0; index < positions.length; index += 3) {
        maxX = Math.max(maxX, Math.abs(positions[index] ?? 0));
        maxY = Math.max(maxY, Math.abs(positions[index + 1] ?? 0));
      }
      return { maxX, maxY };
    };

    // the scene camera spans [-16/9, 16/9] x [-1, 1] on a 16:9 screen
    const wide = extents(16 / 9);
    const tall = extents(9 / 16);
    expect(wide.maxX).toBeCloseTo(16 / 9, 5);
    expect(wide.maxY).toBeCloseTo(1, 5);
    expect(tall.maxX).toBeCloseTo(1, 5);
    expect(tall.maxY).toBeCloseTo(16 / 9, 5);
  });

  test('builds deterministic main-wave visuals from explicit inputs', () => {
    const signals = defaultSignalEnv();
    signals.time = 0.25;
    signals.beatPulse = 0.2;
    signals.trebleAtt = 0.35;
    const waveformData = new Uint8Array(64);
    for (let index = 0; index < waveformData.length; index += 1) {
      waveformData[index] = 128 + ((index % 8) - 4) * 10;
    }
    signals.waveformData = waveformData;

    const built = buildMainWaveFrame({
      state: {
        wave_mode: 0,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 1.1,
        wave_smoothing: 0.5,
        wave_mystery: 0.2,
        wave_r: 0.2,
        wave_g: 0.4,
        wave_b: 0.6,
        wave_a: 0.8,
        wave_brighten: 1,
      },
      signals,
      detailScale: 1,
      previousSamples: new Float32Array(176),
      previousMomentum: new Float32Array(176),
      useProcedural: false,
    });

    expect(built.visual.positions.length).toBeGreaterThan(0);
    expect(built.visual.positions.length % 3).toBe(0);
    expect(built.visual.color.b).toBeCloseTo(1, 5);
    expect(built.visual.closed).toBe(true);
    expect(built.procedural).toBeNull();
    expect(built.nextSamples[0]).not.toBeNaN();
    expect(built.nextMomentum[0]).not.toBeNaN();
  });

  test('keeps previous samples distinct while reusing alternating output buffers', () => {
    const signals = defaultSignalEnv();
    signals.time = 0.15;
    signals.beatPulse = 0.1;
    signals.trebleAtt = 0.2;
    const waveformData = new Uint8Array(96);
    waveformData.fill(160);
    signals.waveformData = waveformData;

    // mode=1 with 96-source-length produces 136 samples.
    // Float32Array is fixed-size, so allocate the correct size for reuse to work.
    const sharedSamples = new Float32Array(136);
    const alternateSamples = new Float32Array(136);
    const sharedMomentum = new Float32Array(136);
    const frameState = {
      wave_mode: 1,
      wave_x: 0.5,
      wave_y: 0.5,
      wave_scale: 1,
      wave_smoothing: 0.72,
      wave_a: 0.9,
    };

    const buffers = {
      previousSamples: alternateSamples,
      smoothedSamples: sharedSamples,
      momentumSamples: sharedMomentum,
    };
    const first = buildMainWaveFrame({
      state: frameState,
      signals,
      detailScale: 1,
      previousSamples: sharedSamples,
      previousMomentum: sharedMomentum,
      buffers,
      useProcedural: false,
    });
    const second = buildMainWaveFrame({
      state: frameState,
      signals: { ...signals, frame: 2, time: 0.2 },
      detailScale: 1,
      previousSamples: first.nextSamples,
      previousMomentum: first.nextMomentum,
      buffers,
      useProcedural: false,
    });

    expect(first.nextSamples).toBe(alternateSamples);
    expect(first.nextMomentum).toBe(sharedMomentum);
    expect(second.nextSamples).toBe(sharedSamples);
    expect(second.nextSamples).not.toBe(first.nextSamples);
    expect(second.nextMomentum).toBe(sharedMomentum);
    expect(second.visual.positions.length).toBeGreaterThan(0);
    expect(second.nextSamples.every((value) => Number.isFinite(value))).toBe(
      true,
    );
    expect(second.nextMomentum.every((value) => Number.isFinite(value))).toBe(
      true,
    );
  });

  test('reuses provided main-wave visual and procedural payloads', () => {
    const signals = defaultSignalEnv();
    signals.time = 0.35;
    signals.beatPulse = 0.12;
    signals.trebleAtt = 0.28;
    signals.waveformData = new Uint8Array(72).fill(160);

    const reusableVisual = {
      positions: [99, 98, 97],
      color: { r: 0, g: 0, b: 0, a: 0 },
      alpha: 0,
      thickness: 0,
      drawMode: 'line' as const,
      additive: false,
      pointSize: 0,
      closed: false,
    };
    const reusableProcedural = {
      samples: [1, 2, 3],
      velocities: [4, 5, 6],
      mode: 0,
      centerX: 0,
      centerY: 0,
      scale: 1,
      mystery: 0,
      time: 0,
      beatPulse: 0,
      trebleAtt: 0,
      color: { r: 0, g: 0, b: 0, a: 0 },
      alpha: 0,
      additive: false,
      thickness: 0,
      closed: false,
    };

    const visualFrame = buildMainWaveFrame({
      state: {
        wave_mode: 0,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 1,
        wave_smoothing: 0.72,
        wave_a: 0.9,
      },
      signals,
      detailScale: 1,
      previousSamples: new Float32Array(96),
      previousMomentum: new Float32Array(96),
      useProcedural: false,
      reusableVisual,
    });

    expect(visualFrame.visual).toBe(reusableVisual);
    expect(visualFrame.visual.positions).toBe(reusableVisual.positions);
    expect(visualFrame.visual.positions.length).toBeGreaterThan(3);

    const proceduralFrame = buildMainWaveFrame({
      state: {
        wave_mode: 0,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 1,
        wave_smoothing: 0.72,
        wave_a: 0.9,
      },
      signals,
      detailScale: 1,
      previousSamples: new Float32Array(96),
      previousMomentum: new Float32Array(96),
      useProcedural: true,
      reusableVisual,
      reusableProcedural,
    });

    expect(proceduralFrame.visual).toBe(reusableVisual);
    expect(proceduralFrame.visual.positions).toBe(reusableVisual.positions);
    expect(proceduralFrame.visual.positions).toHaveLength(0);
    expect(proceduralFrame.procedural).toBe(reusableProcedural);
    expect(proceduralFrame.procedural?.samples).toBe(
      reusableProcedural.samples,
    );
    expect(proceduralFrame.procedural?.velocities).toBe(
      reusableProcedural.velocities,
    );
    expect(proceduralFrame.procedural?.samples.length).toBeGreaterThan(3);
  });

  test('uses real stereo waveform channels for ProjectM spiro modes', () => {
    const signals = defaultSignalEnv();
    signals.waveformData = new Uint8Array(64).fill(128);
    signals.waveformDataL = new Uint8Array(64).fill(128);
    signals.waveformDataR = new Uint8Array(64).fill(255);

    const frame = buildMainWaveFrame({
      state: {
        wave_mode: 2,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 1,
        wave_smoothing: 0,
        wave_a: 0.9,
      },
      signals,
      detailScale: 1,
      previousSamples: new Float32Array(64),
      previousMomentum: new Float32Array(64),
      useProcedural: false,
    });

    expect(frame.visual.positions[0]).toBeGreaterThan(0.4);
    expect(Math.abs(frame.visual.positions[1] ?? 1)).toBeLessThan(0.01);
  });

  test('applies full fWaveScale amplitude to spiro modes like MilkDrop', () => {
    // MilkDrop plots mode-2 samples at wave_scale strength (pcm * fWaveScale
    // / 128); a max-amplitude right channel must land at ~wave_scale, not a
    // damped fraction of it.
    const signals = defaultSignalEnv();
    signals.waveformData = new Uint8Array(64).fill(128);
    signals.waveformDataL = new Uint8Array(64).fill(128);
    signals.waveformDataR = new Uint8Array(64).fill(255);

    const frame = buildMainWaveFrame({
      state: {
        wave_mode: 2,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 0.7,
        wave_smoothing: 0,
        wave_a: 0.9,
      },
      signals,
      detailScale: 1,
      previousSamples: new Float32Array(64),
      previousMomentum: new Float32Array(64),
      useProcedural: false,
    });

    const expected = 0.7 * ((255 - 128) / 128);
    expect(frame.visual.positions[0]).toBeCloseTo(expected, 2);
  });

  test('prefers float PCM over byte waveform data when both are present', () => {
    const signals = defaultSignalEnv();
    // Byte data says full positive amplitude; float data says a value no
    // byte buffer can represent (between two byte steps). The float value
    // must win, in both mono and stereo paths.
    signals.waveformData = new Uint8Array(64).fill(255);
    signals.waveformDataL = new Uint8Array(64).fill(255);
    signals.waveformDataR = new Uint8Array(64).fill(255);
    signals.waveformFloatData = new Float32Array(64).fill(0.3005);
    signals.waveformFloatDataL = new Float32Array(64).fill(0.3005);
    signals.waveformFloatDataR = new Float32Array(64).fill(0.3005);

    const frame = buildMainWaveFrame({
      state: {
        wave_mode: 2,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 1,
        wave_smoothing: 0,
        wave_a: 0.9,
      },
      signals,
      detailScale: 1,
      previousSamples: new Float32Array(64),
      previousMomentum: new Float32Array(64),
      useProcedural: false,
    });

    expect(frame.visual.positions[0]).toBeCloseTo(0.3005, 4);
    expect(frame.visual.positions[1]).toBeCloseTo(0.3005, 4);
  });

  test('mode 3 matches mode 2 geometry with treble-modulated alpha', () => {
    const signals = defaultSignalEnv();
    signals.waveformData = new Uint8Array(64).fill(128);
    signals.waveformDataL = new Uint8Array(64).fill(128);
    signals.waveformDataR = new Uint8Array(64).fill(255);
    signals.treble = 1.5;

    const build = (mode: number) =>
      buildMainWaveFrame({
        state: {
          wave_mode: mode,
          wave_x: 0.5,
          wave_y: 0.5,
          wave_scale: 1,
          wave_smoothing: 0,
          wave_a: 0.4,
        },
        signals,
        detailScale: 1,
        previousSamples: new Float32Array(64),
        previousMomentum: new Float32Array(64),
        useProcedural: false,
      });

    const mode2 = build(2);
    const mode2Positions = Array.from(mode2.visual.positions);
    const mode2Alpha = mode2.visual.alpha;
    const mode3 = build(3);

    expect(Array.from(mode3.visual.positions)).toEqual(mode2Positions);
    expect(mode2Alpha).toBeCloseTo(0.4 * 0.11, 5);
    expect(mode3.visual.alpha).toBeCloseTo(0.4 * 0.22 * 1.3 * 1.5 ** 2, 5);
  });

  test('main wave opacity follows the volume past 1, then clamps', () => {
    const alphaAt = (wave_mode: number, vol: number, more = {}) =>
      buildMainWaveFrame({
        state: {
          wave_mode,
          wave_a: 1,
          bmodwavealphabyvolume: 1,
          modwavealphastart: 0.5,
          modwavealphaend: 1,
          ...more,
        },
        signals: { ...defaultSignalEnv(), vol },
        detailScale: 1,
        previousSamples: new Float32Array(64),
        previousMomentum: new Float32Array(64),
        useProcedural: false,
      }).visual.alpha;

    // alpha *= (vol - start) / (end - start), then clamp to [0, 1]
    expect(alphaAt(5, 0.75)).toBeCloseTo(0.11 * 0.5, 5);
    expect(alphaAt(5, 1.5)).toBeCloseTo(0.11 * 2, 5);
    expect(alphaAt(0, 1.5)).toBe(1);
    expect(alphaAt(0, 0.4)).toBe(0);
    // equal ends divide by zero there: full strength above them, none below
    const gate = { modwavealphastart: 1, modwavealphaend: 1 };
    expect(alphaAt(0, 1.1, { ...gate, wave_a: 0.009 })).toBe(1);
    expect(alphaAt(0, 0.9, { ...gate, wave_a: 0.009 })).toBe(0);
    // too faint to be drawn at all
    expect(alphaAt(0, 1.1, { ...gate, wave_a: 0.001 })).toBe(0);
  });

  test('additive main wave alpha clamps to 1, as in MilkDrop and Butterchurn', () => {
    // Geiss's Swirlie presets: fWaveAlpha 4.5, additive, mode 1 (x1.25).
    const frame = buildMainWaveFrame({
      state: {
        wave_mode: 1,
        wave_x: 0.5,
        wave_y: 0.5,
        wave_scale: 1,
        wave_smoothing: 0,
        wave_a: 4.5,
        wave_additive: 1,
      },
      signals: defaultSignalEnv(),
      detailScale: 1,
      previousSamples: new Float32Array(64),
      previousMomentum: new Float32Array(64),
      useProcedural: false,
    });

    expect(frame.visual.additive).toBe(true);
    expect(frame.visual.alpha).toBe(1);
  });
});
