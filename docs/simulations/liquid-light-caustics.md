---
phenomenon: caustics
experience: Liquid Light
status: needs-measurement
preset: stims-liquid-light
presetHash: c993e7c7
webgpuAttempt: unverified
limit: scatter
evidence: none
---

# Caustics: admission record

## 1. Target

Liquid Light ([REFERENCE_EXPERIENCES.md](../REFERENCE_EXPERIENCES.md)): light focusing into thin, bright filaments under a slowly moving surface. Its declared controls are Speed (0 to 1), Turbulence (0 to 1), Refraction (0 to 1), Dispersion (0 to 1), Spatial scale (0.5x to 2x), Caustic density (0.1 to 1) and Luminance (0.1 to 0.7). Pointer disturbance is wanted and not wired yet.

The property that matters is filament sharpness: real caustics pile light into lines a pixel or two wide that stay sharp while they move.

## 2. Attempt

`stims-liquid-light`, source hash `c993e7c7`, written for #1789. It approximates focusing per pixel: brightness follows 1/|1 + k·laplacian(h)| over a noise height field, with a slightly different k for each colour channel.

It uses only standard MilkDrop features and is marked as supported on WebGL and WebGPU. Nobody has yet confirmed that it runs on the full WebGPU path (field programs and TSL feedback), so `webgpuAttempt` is `unverified`.

## 3. Measured shortfall

Not measured yet. The measurement to make: at 1920×1080, across Refraction and Caustic density from minimum to maximum, the narrowest filament width the attempt draws, and the perceptual lab's spatial fineness and edge density on the same captures. Frame cost at the same settings, from the real render loop on both backends.

The record is admitted only if filaments stay measurably wider than a target that a scatter pass reaches, or if reaching it costs more than the preset-cost tier budget. If the attempt draws filaments within a pixel or two of the target at an acceptable cost, the record is closed.

## 4. Why it is structural

Suspected, not shown. Real caustics are light transport: many rays refract through the surface and pile up where they converge. That is a scatter, where many inputs write into one output pixel. A comp shader can only gather, computing each pixel from its inputs, so the preset estimates focusing from local curvature instead of tracing rays. The estimate blurs filaments that a scatter or additive splatting pass would keep sharp.

A better preset might still be enough. The curvature estimate is a reasonable first-order model, and sharper height fields or more samples per pixel could close the gap. That is why this needs a measurement before anything is built.

## 5. Native cost

Not estimated. No simulation is proposed until sections 3 and 4 are shown.

## Decision

Open. Waits on the measurements in section 3, which need a browser.
