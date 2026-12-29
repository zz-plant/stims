# Reference perceptual experiences

Three first-party scenes for issue [#1789](https://github.com/zz-plant/stims/issues/1789): nonverbal environments that keep moving inside stable rules, with no audio needed. They are ordinary bundled MilkDrop presets, so any MilkDrop engine can read them, and each one is credited and versioned in its header.

| Scene           | Source                                                                              | Technique                                                                                           |
| --------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Liquid Light    | [stims-liquid-light.milk](../public/milkdrop-presets/stims-liquid-light.milk)       | A drifting noise height field lit by an analytic caustic approximation, with per-channel dispersion |
| Harmonic Garden | [stims-harmonic-garden.milk](../public/milkdrop-presets/stims-harmonic-garden.milk) | Up to four rotated Lissajous figures as fine additive custom waves, with a half-life trail          |
| Living Geometry | [stims-living-geometry.milk](../public/milkdrop-presets/stims-living-geometry.milk) | Gray-Scott reaction-diffusion in the warp feedback shader, started from scattered patches and perturbed by a slow drifting seed |

The declared controls, with labels, units, bounds, defaults and response curves, live in [reference-experiences.ts](../src/js/milkdrop/reference-experiences.ts). The editor's Tune pane uses those bounds and curves for these scenes instead of its generic linear range. Every bound is also clamped inside the preset's own `per_frame` code, so a hand edit can't push a scene past it.

## What is simulated and what is only inspired

- **Liquid Light** simulates caustic focusing to first order: brightness follows 1/|1 + k·laplacian(h)| for each colour channel, with a slightly different k per channel for dispersion. The surface itself is noise, not a fluid, and the shadows are slope shading.
- **Harmonic Garden** computes true Lissajous curves and a true exponential trail: the decay per frame is set from the half-life and the frame rate, so a 2-second half-life is 2 seconds at 30 or 60 fps. The glow is additive blending, not optics.
- **Living Geometry** runs an explicit Euler step of the Gray-Scott model each frame, with the two chemicals in the red and green channels. The colour is a palette over the second chemical, and Persistence is an extra decay outside the model.

None of them claims physical realism beyond that.

## Controls

Speed changes only the phase rate in every scene, so detail and density stay put. Density (Harmonic Garden's filament count) and scale don't change speed. Integer controls (harmonic ratios, symmetry, density) snap to whole numbers. Scale and trail half-life use a log curve, so equal travel on the fader is an equal ratio and its middle is the geometric mean of the bounds (1x for Liquid Light's scale).

Controls the issue lists that a scene doesn't support yet are left out rather than offered as dials that do nothing:

- Liquid Light: pointer disturbance. Touch input isn't wired into autonomous sessions yet ([#1788](https://github.com/zz-plant/stims/issues/1788)).
- Living Geometry: advection.

## Determinism and silence

Each scene's motion comes from its own phase, accumulated from the frame time and clamped to at most 0.1 s per frame, so a stall can't make it lurch. With no audio, the scenes read silence and still move. [The tests](../tests/unit/reference-experiences.test.ts) run each one in the VM with no analyser and check that two runs match exactly, that a speed ramp keeps the phase continuous, and that the declared controls are exactly the ones the source exposes.

Living Geometry's pattern lives in the feedback buffer. Pausing holds it, and resuming carries on from the same frame.

## Flash, contrast and motion

**These scenes are measured only in software rendering.** On 2026-12-25 they were rated with the rest of the catalog, at 60 and 30 fps, and all three read `none` ([Sensory accessibility](./SENSORY_ACCESSIBILITY.md#layer-0--safety-every-preset-in-browse-measured)). That covers their default settings, and no graphics card has been compared yet. The live flash governor is reactive mitigation, not a guarantee.

They are built to be calm: each Luminance control is capped at 0.7, nothing cuts or resets, and every change is a smooth function of a slowly growing phase. That is design intent, not evidence. To measure them on a computer with a browser:

```sh
bun run lab:flash-audit -- --ids=stims-liquid-light,stims-harmonic-garden,stims-living-geometry --out=reference-flash.json
bun run lab:flash-audit -- --ids=stims-liquid-light,stims-harmonic-garden,stims-living-geometry --fps=30 --out=reference-flash-30.json
bun run catalog:merge-flash -- --in=reference-flash.json --in=reference-flash-30.json
```

To describe what each scene does to the image, the perceptual lab's capture runs on the same three:

```sh
bun run lab:perceptual-capture -- --ids=stims-liquid-light,stims-harmonic-garden,stims-living-geometry --out=reference-perceptual.json
```

On a machine that can't download Playwright's browser, run `bun run lab:cloud-browser` first ([perceptual lab](./PERCEPTUAL_LAB.md#on-a-machine-without-playwrights-browser)).

**First runs, in software (2026-12-03).** All three commands above ran on a cloud machine with the cloud browser (Chromium 158, SwiftShader software WebGL, 1200x675 drawing buffer). Neither audit found a flash in any scene at 60 or 30 fps, and the perceptual capture screened all three as `none`. Liquid Light and Harmonic Garden rendered as designed. Living Geometry did not: no reaction-diffusion pattern grew in the first 30 seconds, only the seed's trail, so its 5-second results describe a nearly black frame (mean luminance 0.003) and say nothing about the pattern. The same run on an Apple M1 Max (the self-check page, 2026-12-04) was just as dark, so it wasn't software rendering. The scene never started the reaction anywhere but the seed's path, and the seed's steady push doesn't spread. Revision 2 scatters small patches over the field for its first quarter second, and the pattern then fills the screen within five seconds with no flash from the first frame. Rerun on revision 2 with the same machine and settings (2026-12-04), the capture again screens it as `none`, and now describes thin rings and short worms on a dark field: mean luminance 0.037 over the default window (seconds 1.5 to 6.5) and 0.043 once the pattern has filled (seconds 10 to 15, `--warmup=10`). As it settles, luminance change rate falls from 0.013 to 0.004 and audio dependence from 0.45 to 0.17. The rings are only about 1/60 of the frame across, close to the lab's 64-cell analysis grid, so its edge density (0.036) probably undercounts them. These are SwiftShader's results, not a graphics card's; the [self-check page](./PERCEPTUAL_LAB.md#on-a-real-device-the-self-check-page) makes that comparison on any device.

The audit at the defaults is the first step. Boundaries and sampled combinations of the controls still need their own runs, and so do transitions between scenes.

## Backends and limits

- All three use only standard MilkDrop features: custom waves, a custom shape, and warp and composite shaders. The bundled catalog marks them as supported on WebGL and WebGPU at the `partial` fidelity class until a reference capture is measured.
- Living Geometry depends on the warp shader owning the feedback buffer. The WebGPU safe path can route feedback shaders differently, so it needs checking on both backends before anyone relies on it.
- Liquid Light and Living Geometry sample the feedback and noise textures several times per pixel. Mobile quality scaling lowers the feedback resolution, which coarsens their detail. Timing and quality on a phone (390×844) haven't been measured yet.
- No captures or clips exist yet, for the same reason as the flash audit.

## Capability gaps

Before any native material or spatial simulation ([#1792](https://github.com/zz-plant/stims/issues/1792)). Each one has an admission record in [simulations/](simulations/README.md) that says what has to be measured first:

- **One state texture.** Living Geometry fits two chemicals into one feedback buffer. A model with more state, or with advection on top of reaction, needs more than one persistent state texture.
- **No true volume.** Scattering, translucent planes and thin-film interference (Opalescent Matter, Chromatic Architecture) need depth or 3D surfaces that the feedback pipeline doesn't have.
- **Field Lines and Perpetual Resolution** aren't attempted yet. They should be tried first with custom waves and the existing particle field renderer before anything new is proposed.
