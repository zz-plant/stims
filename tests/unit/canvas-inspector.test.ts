import { describe, expect, test } from 'bun:test';
import {
  buildInspectResult,
  drivingControls,
  isCanvasInspectorActive,
  pixelToCoords,
  scaleAboutNeutral,
  toggleCanvasInspectorForSource,
} from '../../src/js/milkdrop/overlay/canvas-inspector.ts';

describe('canvas inspector', () => {
  test('pixelToCoords normalizes and computes rad/ang', () => {
    const c = pixelToCoords(0, 0, 100, 100);
    expect(c.u).toBe(0);
    expect(c.v).toBe(0);
    expect(c.x).toBe(-1);
    expect(c.y).toBe(1);
    expect(c.rad).toBeCloseTo(Math.sqrt(2), 5);
  });

  test('pixelToCoords center', () => {
    const c = pixelToCoords(50, 50, 100, 100);
    expect(c.u).toBe(0.5);
    expect(c.v).toBe(0.5);
    expect(c.x).toBe(0);
    expect(c.y).toBe(0);
    expect(c.rad).toBe(0);
  });

  test('drivingControls from perPixelOutputs', () => {
    const df = {
      drawnAudio: {
        perPixel: ['rot', 'zoom'],
        perPixelOutputs: new Map([
          ['rot', ['mid']],
          ['zoom', ['bass']],
        ]),
        waves: [],
        shapes: [],
      },
    } as any;
    const c = drivingControls(df);
    expect(c).toHaveLength(2);
    expect(c.find((x) => x.name === 'rot')?.audio).toEqual(['mid']);
  });

  test('drivingControls falls back to perPixel', () => {
    const df = {
      drawnAudio: {
        perPixel: ['warp'],
        perPixelOutputs: new Map(),
        waves: [],
        shapes: [],
      },
    } as any;
    const c = drivingControls(df);
    expect(c).toHaveLength(1);
    expect(c[0].name).toBe('warp');
    expect(c[0].audio).toEqual([]);
  });

  test('buildInspectResult combines', () => {
    const df = null;
    const r = buildInspectResult(10, 20, 100, 100, df);
    expect(r.coords.u).toBeCloseTo(0.1, 5);
    expect(r.controls).toEqual([]);
  });

  test('null dataflow yields empty controls', () => {
    expect(drivingControls(null)).toEqual([]);
  });
});

describe('canvas inspector toggle helper', () => {
  test('compiles the source, toggles on and off without throwing', () => {
    const stage = document.createElement('div');
    const canvas = document.createElement('canvas');
    stage.appendChild(canvas);
    document.body.appendChild(stage);
    const on = toggleCanvasInspectorForSource(
      stage,
      'per_frame_1=zoom=1;',
      'test-preset',
    );
    expect(on).toBe(true);
    expect(isCanvasInspectorActive()).toBe(true);
    const off = toggleCanvasInspectorForSource(stage, null, null);
    expect(off).toBe(false);
    expect(isCanvasInspectorActive()).toBe(false);
    stage.remove();
  });
});

describe('canvas inspector card', () => {
  const PRESET = [
    'zoom=1.04',
    'rot=0.02',
    'per_pixel_1=zoom = zoom + 0.02*bass;',
    'per_pixel_2=rot = rot + 0.01*rad;',
  ].join('\n');

  const mount = (
    hooks: Parameters<typeof toggleCanvasInspectorForSource>[3],
  ) => {
    const stage = document.createElement('div');
    const canvas = document.createElement('canvas');
    stage.appendChild(canvas);
    document.body.appendChild(stage);
    toggleCanvasInspectorForSource(stage, PRESET, 'card-test', hooks);
    canvas.dispatchEvent(
      new window.MouseEvent('click', { clientX: 5, clientY: 5 }),
    );
    return {
      stage,
      slider: (name: string) =>
        stage.querySelector<HTMLInputElement>(
          `input[aria-label="Scale ${name}"]`,
        ),
      edit: (name: string) =>
        stage.querySelector<HTMLButtonElement>(
          `button[aria-label="Edit the code for ${name}"]`,
        ),
      done: () => {
        toggleCanvasInspectorForSource(stage, null, null);
        stage.remove();
      },
    };
  };

  test('the slider scales the preset value about its neutral point', () => {
    const applied: Array<[string, number]> = [];
    const base: Record<string, number> = { zoom: 1.04, rot: 0.02 };
    const view = mount({
      readBase: (control) => base[control],
      setLive: (control, value) => applied.push([control, value]),
    });
    const zoom = view.slider('zoom');
    const rot = view.slider('rot');
    expect(zoom).not.toBeNull();
    expect(rot).not.toBeNull();
    for (const [input, value] of [
      [zoom, '0'],
      [zoom, '2'],
      [rot, '0'],
      [rot, '2'],
    ] as const) {
      if (!input) throw new Error('slider missing');
      input.value = value;
      input.dispatchEvent(new window.Event('input'));
    }
    expect(applied[0][0]).toBe('zoom');
    expect(applied[0][1]).toBeCloseTo(1, 6);
    expect(applied[1][1]).toBeCloseTo(1.08, 6);
    expect(applied[2]).toEqual(['rot', 0]);
    expect(applied[3][1]).toBeCloseTo(0.04, 6);
    view.done();
  });

  test('a control its code sets from scratch gets a note, not a slider', () => {
    const stage = document.createElement('div');
    const canvas = document.createElement('canvas');
    stage.appendChild(canvas);
    document.body.appendChild(stage);
    toggleCanvasInspectorForSource(
      stage,
      'rot=0.1\nper_frame_1=rot = 0.1;\nper_pixel_1=rot = rot + 0.01*rad;',
      'scratch-test',
      { readBase: () => 0.1, setLive: () => {} },
    );
    canvas.dispatchEvent(
      new window.MouseEvent('click', { clientX: 5, clientY: 5 }),
    );
    expect(stage.querySelector('input[aria-label="Scale rot"]')).toBeNull();
    expect(stage.textContent).toContain('sets these from scratch each frame');
    toggleCanvasInspectorForSource(stage, null, null);
    stage.remove();
  });

  test('no slider for a control whose base cannot be read', () => {
    const view = mount({ readBase: () => undefined, setLive: () => {} });
    expect(view.slider('zoom')).toBeNull();
    view.done();
  });

  test('Edit code hands over the control name', () => {
    const edited: string[] = [];
    const view = mount({ editCode: (control) => edited.push(control) });
    view.edit('rot')?.click();
    expect(edited).toEqual(['rot']);
    view.done();
  });

  test('the card close button leaves inspect mode in one tap', () => {
    let stops = 0;
    const view = mount({ onStop: () => stops++ });
    const close = view.stage.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop inspecting the stage"]',
    );
    expect(close).not.toBeNull();
    close?.click();
    expect(isCanvasInspectorActive()).toBe(false);
    expect(stops).toBe(1);
    view.stage.remove();
  });

  test('Escape leaves inspect mode, not just the card', () => {
    let stops = 0;
    const view = mount({ onStop: () => stops++ });
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(isCanvasInspectorActive()).toBe(false);
    expect(stops).toBe(1);
    view.stage.remove();
  });

  // A wave of the preset's own, flat across a quarter of the way down a
  // 200 x 100 canvas, and the warp centre at the right-hand third.
  const WAVE_PRESET = [
    PRESET,
    'wavecode_0_enabled=1',
    'wave_0_per_point1=x = sample; y = 0.75 + 0.01*bass;',
  ].join('\n');
  const STAGE = {
    waves: [
      { slot: 0, points: Float32Array.from([0, 0.25, 1, 0.25]), dots: false },
    ],
    centre: { u: 0.7, v: 0.6 },
  };
  const clickAt = (
    x: number,
    y: number,
    hooks: Parameters<typeof toggleCanvasInspectorForSource>[3],
  ) => {
    const stage = document.createElement('div');
    const canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    stage.appendChild(canvas);
    document.body.appendChild(stage);
    toggleCanvasInspectorForSource(stage, WAVE_PRESET, 'hit-card', {
      readStage: () => STAGE,
      readBase: () => 1,
      setLive: () => {},
      ...hooks,
    });
    canvas.dispatchEvent(
      new window.MouseEvent('click', { clientX: x, clientY: y }),
    );
    return {
      stage,
      done: () => {
        toggleCanvasInspectorForSource(stage, null, null);
        stage.remove();
      },
    };
  };

  test('a click on a custom wave names the wave and its sound', () => {
    const edited: string[] = [];
    const view = clickAt(100, 27, {
      editCode: (control) => edited.push(control),
    });
    expect(view.stage.textContent).toContain('Custom wave 0 draws here.');
    expect(view.stage.textContent).toContain('follows bass');
    // Not the per-pixel controls, and no slider: a wave has no neutral.
    expect(
      view.stage.querySelector('button[aria-label="Edit the code for zoom"]'),
    ).toBeNull();
    expect(view.stage.querySelector('input[type="range"]')).toBeNull();
    view.stage
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Edit the code for wave_0"]',
      )
      ?.click();
    expect(edited).toEqual(['wave_0']);
    view.done();
  });

  test('a click on the warp centre names cx and cy', () => {
    const view = clickAt(142, 58, { editCode: () => {} });
    expect(view.stage.textContent).toContain('The warp centre is here');
    for (const name of ['cx', 'cy']) {
      expect(
        view.stage.querySelector(
          `button[aria-label="Edit the code for ${name}"]`,
        ),
      ).not.toBeNull();
    }
    expect(view.stage.querySelector('input[type="range"]')).toBeNull();
    view.done();
  });

  test('a click on neither still lists the per-pixel controls', () => {
    const view = clickAt(20, 80, {});
    expect(view.stage.textContent).not.toContain('draws here');
    expect(
      view.stage.querySelector('input[aria-label="Scale zoom"]'),
    ).not.toBeNull();
    view.done();
  });

  test('scaleAboutNeutral keeps identity at 1x', () => {
    expect(scaleAboutNeutral('zoom', 0.97, 1)).toBeCloseTo(0.97, 6);
    expect(scaleAboutNeutral('dx', -0.01, 1)).toBeCloseTo(-0.01, 6);
    expect(scaleAboutNeutral('sx', 1.2, 0)).toBe(1);
  });
});
