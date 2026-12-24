import type { Color } from 'three';

/**
 * MilkDrop's `hue_shader`: a pale tint that differs between the screen's four
 * corners and drifts with time. Presets raise it to a high power
 * (`pow(hue_shader, 8)`) or stretch it (`hue_shader * 4 - 2.75`), so a plain
 * white in its place turns their color off and their brightness all the way up.
 *
 * Speeds and phases are MilkDrop's (`RenderFrame`, milkdropfs.cpp). It also
 * adds a random phase per start, left out here so that both backends and every
 * capture draw the same picture.
 */
const CORNERS = 4;
const SPEEDS = [0.0143, 0.0107, 0.0129] as const;
const PHASES = [3, 1, 6] as const;
const CORNER_PHASES = [21, 13, 9] as const;

export const HUE_CORNER_UNIFORMS = [
  'hueCorner0',
  'hueCorner1',
  'hueCorner2',
  'hueCorner3',
] as const;

export function computeHueCorner(
  corner: number,
  time: number,
): [number, number, number] {
  const wave = SPEEDS.map(
    (speed, channel) =>
      0.6 +
      0.3 *
        Math.sin(
          time * 30 * speed + PHASES[channel] + corner * CORNER_PHASES[channel],
        ),
  );
  const brightest = Math.max(...wave);
  return wave.map((value) => 0.5 + (0.5 * value) / brightest) as [
    number,
    number,
    number,
  ];
}

export function applyHueCorners(
  uniforms: Record<string, { value: unknown }>,
  time: number,
) {
  for (let corner = 0; corner < CORNERS; corner += 1) {
    (uniforms[HUE_CORNER_UNIFORMS[corner]].value as Color).setRGB(
      ...computeHueCorner(corner, time),
    );
  }
}

/**
 * Corner 0 is the bottom right of the screen; 3 is the top left. `at` runs
 * down the screen, as every coordinate in a preset's shader does.
 */
export const HUE_SHADER_GLSL = `
        uniform vec3 hueCorner0;
        uniform vec3 hueCorner1;
        uniform vec3 hueCorner2;
        uniform vec3 hueCorner3;
        vec3 hueShaderColor(vec2 at) {
          return mix(
            mix(hueCorner3, hueCorner2, at.x),
            mix(hueCorner1, hueCorner0, at.x),
            at.y
          );
        }
`;
