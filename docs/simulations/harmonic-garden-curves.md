---
phenomenon: Lissajous curves with trails
experience: Harmonic Garden
status: closed
preset: stims-harmonic-garden
presetHash: 07d2fe6a
webgpuAttempt: unverified
limit: none
evidence: none
---

# Lissajous curves: admission record

## 1. Target

Harmonic Garden ([REFERENCE_EXPERIENCES.md](../REFERENCE_EXPERIENCES.md)): fine glowing curves that weave slowly and leave a fading trail. Its declared controls are Speed, the horizontal and vertical harmonics (whole ratios from 1 to 5), Phase drift, Symmetry (1 to 4 rotated copies), Density (1 to 6 filaments per figure), Trail half-life (0.2 to 6 seconds), Palette and Luminance (0.1 to 0.7).

## 2. Attempt

`stims-harmonic-garden`, source hash `07d2fe6a`, written for #1789. It draws true Lissajous curves as additive custom waves, four waves of 512 points each, with a trail whose decay per frame is set from the half-life and the frame rate.

## 3. Measured shortfall

None can be shown. The target fits inside the preset path by construction: up to four rotated figures map onto the four custom waves, and the curves and trail are computed exactly rather than approximated.

## 4. Why it is structural

It isn't. No limit of the preset path stands between the attempt and the target.

## 5. Native cost

Not applicable.

## Decision

Closed. The preset path is enough for this experience. Reopen only if the target grows past what four waves of 512 points can draw, for example many more figures than four, and say so with a measurement.
