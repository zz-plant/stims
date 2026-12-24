# Perceptual characterization lab

Issue [#1791](https://github.com/zz-plant/stims/issues/1791) asks for a way to describe what a scene does to the image, measured the same way every time, so scenes can be compared and searched by properties rather than by name. It has the metrics, the evidence record, the catalog copy and a command that captures real scenes in a browser. No real scene has been captured yet (see [Not done yet](#not-done-yet)).

The metrics live in [perceptual-metrics.ts](../src/js/core/perceptual-metrics.ts) and the record in [perceptual-evidence.ts](../src/js/core/perceptual-evidence.ts).

## What it does not claim

The dimensions describe the image. They make no claim about comfort, calm, focus or any effect on a person, and there is no composite score. How a combination of these feels differs between people, and nothing here has been tested on anyone. A scene with low motion and low contrast is not "calmer"; it is a scene with low motion and low contrast.

Flash results are a screening against WCAG 2.3.1 thresholds, not a medical determination, and they hold only for the conditions they were captured under.

## Dimensions

Frames are reduced to an analysis grid at most 64 samples wide, of WCAG relative luminance and a simple opponent chroma pair, before anything is measured. Each dimension is its own axis.

| Dimension             | Unit or range                                                  | Unknown when                                |
| --------------------- | -------------------------------------------------------------- | ------------------------------------------- |
| `meanLuminance`       | relative luminance, 0 to 1                                     | no frames                                   |
| `luminanceSpread`     | 95th minus 5th percentile, 0 to 1                              | no frames                                   |
| `rmsContrast`         | standard deviation in a frame, 0 to 0.5                        | no frames                                   |
| `luminanceChangeRate` | mean absolute change per second                                | fewer than 2 frames                         |
| `chromaticVolatility` | mean chroma change per second                                  | fewer than 2 frames                         |
| `edgeDensity`         | share of neighbour pairs over 0.05, 0 to 1                     | no frames                                   |
| `spatialFineness`     | share of gradient energy at the finest of three scales, 0 to 1 | no frame has any structure                  |
| `symmetry`            | best correlation with a mirror or half-turn, 0 to 1            | no frame has a pattern                      |
| `flowMagnitude`       | frame widths per second                                        | too little texture to track                 |
| `flowCoherence`       | 0 (every way) to 1 (all one way at each moment)                | nothing moves                               |
| `flowRotation`        | -1 to 1, positive is clockwise                                 | nothing moves                               |
| `recurrence`          | best return to an earlier state, 0 to 1                        | the capture is too short, or has no pattern |
| `spectralEntropy`     | 0 (one rhythm) to 1 (noise)                                    | overall brightness never changes            |
| `abruptness`          | 0 (change spread evenly) to 1 (one cut)                        | nothing changes                             |
| `persistence`         | seconds until a frame stops resembling itself                  | no frame has a pattern                      |
| `audioDependence`     | 0 to 1                                                         | there is no paired silent capture           |

Persistence can outlast the capture. It is then recorded as a lower bound (`bound: "atLeast"`), not as a value.

Motion is block matching between frames 0.1 s apart, with sub-sample refinement. Blocks without texture are skipped, not read as still.

## Unknown is never zero

A flat grey frame has an edge density of 0: that is a measurement. It has no symmetry or spatial frequency at all: those are `unknown`, with a reason. The record, the catalog copy and the search helpers all keep this distinction.

- The catalog copy (`PerceptualSummary`) holds only measured dimensions. A missing one is unknown.
- `matchDimension` and `matchRanges` answer `inside`, `outside` or `unknown`. A missing dimension against "at most 0.1" is unknown, not inside.
- `filterByPerceptualRanges` leaves unknown entries out unless asked to include them, and never counts them as inside.
- `sortByDimension` puts unmeasured entries last in either direction.
- A lower bound is placed only where it can be: at least 4 s is inside "at least 2 s", outside "at most 3 s", and unknown against "at least 6 s".

## The evidence record

A record is versioned on its own (`evidenceVersion: 1`) and names the metric algorithm (`perceptual-metrics/2`, since flow coherence became per moment). It records:

- **Subject:** the preset id, the content hash of its bundled source (the same revision experience manifests use) and, if one ran, the configuration's id and token.
- **Scenario:** driver, seed and audio (none, synthetic, or synthetic with beats).
- **Capture:** renderer, viewport, frame rate, warm-up, duration, frame count and analysis grid.
- **Metrics:** every dimension, each measured with a split-half uncertainty or unknown with a reason.
- **Flash:** flash-guard's analysis and classification, and the range it was tested over.
- **Limitations:** plain statements of what the record does not show. Every record carries the standard ones; a capture adds its own, such as a missing silent pair.

Parsing is strict. Unknown fields anywhere are refused, not dropped, so a record can't carry the viewer's comfort settings, saved configuration names, viewing history or anything inferred about a person. The record holds none of those to begin with.

## Flash

Flash classification stays in `flash-guard`, so the audit, the Browse filter and the live governor share one definition. A record keeps flash-guard's counts and risk level beside the metrics.

A capture taken with the live governor running records mitigated output. It is marked `governor: "on"`, says so in its limitations, and never appears as `flashAudit` in the catalog copy. The governor is reactive mitigation, not a guarantee, and its output is not evidence that a scene is safe.

## Validity and repeatability

The metrics are checked against synthetic fixtures whose true values are known ([perceptual-metrics.test.ts](../tests/unit/perceptual-metrics.test.ts)):

- a still grey frame measures zero change and zero edges, and leaves structure-dependent dimensions unknown;
- a uniform drift reads at its true speed, coherent and without rotation;
- a drift that reverses direction stays coherent, because coherence is measured at each moment;
- a turning pattern reads as clockwise rotation with little net drift;
- a 10 Hz flicker changes fast with one dominant rhythm, and flash-guard rates it high;
- frame-by-frame noise has high spectral entropy and no persistence;
- a hue cycle at constant luminance moves colour, not luminance;
- one cut is abrupt and an even drift is not;
- a cycling pattern recurs and noise does not;
- a mirrored pattern is symmetric and noise is not;
- fine texture moving slowly and broad shapes moving fast differ in opposite directions on detail and speed, so no single number ranks them.

The same frames always give the same record. Two captures that differ only in sensor noise agree within 0.02 on the stable dimensions. Each record carries a split-half uncertainty, and `repeatSpread` reports the spread of repeated runs.

## Capturing a scene

[lab-perceptual-capture.ts](../scripts/lab-perceptual-capture.ts) renders scenes in Chromium on the same deterministic timeline as the flash audit: a fixed time step, from a reset clock and reset feedback buffers, so a scene captures the same way every run. Each scene is captured twice at the same seed and length, once driven by the engine's synthetic signal and once in digital silence, and the pair gives the record its audio dependence.

```sh
bun run lab:perceptual-capture -- --ids=stims-liquid-light,stims-harmonic-garden,stims-living-geometry --out=reference-perceptual.json
```

The defaults are the three reference scenes, 60 fps, 5 seconds after 1.5 seconds of warm-up, and a 960x540 viewport. `--beat-pulse` adds a 2 Hz beat to the signal, `--fps`, `--seconds` and `--warmup` change the timeline, and `--scale` sets the reduction below. The output holds one record per scene and is written after every scene, so an interrupted run keeps what it measured. A record that fails its own check counts as a failed capture, and any failure exits 1.

Full-size frames are too large to carry out of the page at this rate, so each frame is reduced 4x in the page first, averaging in linear light ([perceptual-capture.ts](../src/js/core/perceptual-capture.ts)). That is still well above the 64-sample analysis grid, so the metrics are unaffected, but the record's flash result is a screening at the reduced size, and its limitations name the size the scene rendered at and the size it was measured at. `lab:flash-audit`, which reads every frame at full size, stays the flash authority. `--scale=1` keeps full size at a large cost in memory.

### On a machine without Playwright's browser

`playwright install` downloads Chromium from a server that sandboxed cloud machines often can't reach, while the npm registry usually works. `bun run lab:cloud-browser` fetches a pinned headless Chromium build (`@sparticuz/chromium`, which ships inside its npm package), unpacks it beside Playwright's own builds, outside the app's dependencies, and links it into the place Playwright looks. Every browser test and tool then uses it, in every worktree on the machine. It ends by launching the browser and printing its WebGL renderer. Linux x64 only.

The capture and the flash audit use `STIMS_CHROMIUM_PATH` if set, then the browser Playwright resolves ([lab-browser.ts](../scripts/lab-browser.ts)). Both record which one ran (`env`, `playwright` or `cloud`), its version and its WebGL renderer in their output's `browser` field.

The cloud browser renders WebGL in software (SwiftShader). That changes how long a frame takes, not what the scene computes: every frame is rendered a fixed step of fake time after the last, and the test signal is a function of that same clock, so a slow renderer sees the same timeline and the same audio as a graphics card. Two cloud runs of the same scene give identical records. What software rendering can change is the pixels themselves, through precision and texture filtering, so a cloud record is the scene as SwiftShader draws it until a real graphics card has been compared.

### On a real device: the self-check page

`/selfcheck/` (noindex, linked from nowhere) measures the reference scenes in whatever browser opens it, a phone included. It loads each scene in a hidden same-origin frame with the render hook on, renders both passes on the same fake clock, and builds the records with the same code as the command ([perceptual-self-check.ts](../src/js/selfcheck/perceptual-self-check.ts)). Frames are reduced to about 300 pixels wide whatever the screen's density, which matches the command's 4x on the cloud render. The scene is never shown, so the check flashes nothing on screen. The report has the command's output format, with the device's user agent and graphics renderer in `browser`, and can be copied or saved. `?seconds=` from 1 to 30 changes the run length. The page drives the frame through `__stims_agent` (readiness, `select-preset`, and a rendered frame of the new scene) and touches the frame's DOM only to find the stage canvas.

The frame shares the browser's saved settings, and the page does not override them: a link can only make the stage calmer, never undo a comfort setting someone chose. Settings that change what the scene renders (freeze frame, reduced camera motion, which the operating system's reduced-motion setting also turns on, and the predictability and breathing dials) are named on the page and added to each record's limitations, since the command renders with the defaults. Stage brightness and the flash governor act on the presented canvas after the pixels are read, so they don't affect the record.

In the cloud browser, the page and the command give the same record for the same scene and timeline, apart from the last digit or two of some uncertainties, because the page computes the metrics in the browser's JavaScript engine and the command in Bun's.

## Not done yet

- **Real-device captures.** The three reference scenes have been captured only in software rendering on a cloud machine ([results](./REFERENCE_EXPERIENCES.md#flash-contrast-and-motion)); no legacy scene has been characterized, and no catalog entry carries a `perceptual` summary yet. Nothing yet merges records into the catalog.
- **Search in the app.** The catalog carries the summary through every projection, and the filter and sort helpers are tested, but Browse has no perceptual filter yet.
