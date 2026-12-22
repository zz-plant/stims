---
title: "How Stims Measures Fidelity Against projectM"
description: "How Stims compares its frames with native projectM on a fixed clock, what each compatibility label means, and which reference captures it rejects."
url: https://toil.fyi/learn/milkdrop-fidelity/
source: https://github.com/zz-plant/stims/blob/main/docs/learn/milkdrop-fidelity.md
license: https://github.com/zz-plant/stims/blob/main/LICENSE
---

# How Stims measures fidelity against projectM

Stims is its own browser implementation of MilkDrop, written separately from projectM. To know whether a preset looks right, Stims compares its frames against a native projectM capture, one preset at a time, on a fixed clock.

## What gets measured

- Both renderers are stepped on the **same fixed clock**, so each frame is compared with the matching frame.
- A difference **counts only when it is larger than the preset's own run-to-run noise**. Audio, randomness and feedback make a preset vary a little every time it runs.
- Every measured preset's result is **published, passing or failing**.

## What the labels mean

The labels make three separate claims:

1. **Compiles and runs.** The preset's equations and shaders parse and execute on both the WebGL2 and WebGPU backends. This is checked for the whole 1,750-preset Butterchurn pack in CI: none is unsupported on either backend.
2. **Runs with no approximation.** 1,578 of those presets run with no approximation on both backends; the other 172 approximate a shader on WebGPU or use a name the expression VM does not know.
3. **Diffed against a projectM reference.** A frame-level comparison against a native projectM capture. Only a few presets have been measured this way so far.

A preset can pass (1) and (2) and still be unmeasured for (3). A "runs" label says nothing about how closely a preset matches projectM.

## How a reference is promoted

A capture is rejected as a reference if a blank frame would pass against it. That keeps an empty or broken capture from being recorded as a pass.

## Why projectM

projectM is the reference implementation most people trust for `.milk` fidelity, and it reads `.milk` files directly. Stims compares its output against projectM and does not depend on it.

## Limits

- Only a few presets have been measured against projectM. The rest are labeled by compile/run status only, so how closely they match projectM is not known.
- The two run the same equations in different places: Stims compiles per-pixel equations into the shader on WebGPU, while projectM and Butterchurn run them on the CPU.
