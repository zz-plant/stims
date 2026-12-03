---
phenomenon: reaction-diffusion
experience: Living Geometry
status: needs-measurement
preset: stims-living-geometry
presetHash: 80905ff5
webgpuAttempt: unverified
limit: precision
evidence: none
---

# Reaction-diffusion: admission record

## 1. Target

Living Geometry ([REFERENCE_EXPERIENCES.md](../REFERENCE_EXPERIENCES.md)): spots, stripes and mazes that grow from local rules and keep changing for minutes without collapsing or repeating. Its declared controls are Speed (0.1 to 1 reaction steps per frame), Growth (feed rate F, 0.02 to 0.06), Order (kill rate k, 0.045 to 0.07), Diffusion ratio (1.5 to 4), Scale (0.75x to 2x), Persistence (0 to 1) and Perturbation. Advection is wanted and not offered yet.

The property that matters is that the pattern stays alive: after ten minutes at any setting inside the bounds, it still has structure and still changes.

## 2. Attempt

`stims-living-geometry`, source hash `80905ff5`, written for #1789. It runs one explicit Euler step of the Gray-Scott model in the warp shader each frame, with the two chemicals in the red and green channels of the feedback buffer.

It is marked as supported on WebGL and WebGPU, but [the reference doc](../REFERENCE_EXPERIENCES.md) notes that the WebGPU safe path can route feedback shaders differently. Nobody has confirmed it on the full WebGPU path yet, so `webgpuAttempt` is `unverified`.

## 3. Measured shortfall

Not measured yet. This is the cheapest record to settle, so it should be measured first. The measurement to make: run the scene for ten minutes at the corners of Growth and Order, on each backend, and track the perceptual lab's persistence, edge density and luminance change rate over time. A collapse shows as edge density falling toward zero, or change rate falling to nothing while the parameters say the pattern should still move.

The record is admitted only if the pattern collapses or freezes inside the declared bounds because the stored chemical values lose precision. If it stays alive on both backends, the record is closed.

## 4. Why it is structural

Suspected, not shown. Gray-Scott needs small differences between neighbouring concentrations to survive thousands of steps. The feedback buffer stores colour, and if a backend keeps it at 8 bits per channel, each step rounds the concentrations to one of 256 levels. Rounding errors that small can still stall the reaction or flatten it. The model also wants more state than two channels give once advection is added, as the reference doc's capability gaps note.

If both backends keep the feedback buffer at 16-bit float or better, precision isn't the limit and a better preset is the fix. That is why this needs a measurement before anything is built.

## 5. Native cost

Not estimated. No simulation is proposed until sections 3 and 4 are shown.

## Decision

Open. Waits on the measurement in section 3, which needs a browser.
