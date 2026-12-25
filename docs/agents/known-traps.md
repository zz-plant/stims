# Known traps

Behaviour that has surprised agents here, with what to do about it. Each one cost somebody an hour. Add to this page when something surprises you, in the pull request where you found it, and take an entry out when the code no longer does it.

Command and gate advice is in [`AGENTS.md`](../../AGENTS.md); this page is for the code and the browser.

## Shaders and presets

- **A preset shader with `if` or `?:` is not translated.** The translator accepts straight-line code. One branch makes the whole body `unsupported`, and the renderer draws an approximation from the preset's numbers instead. The picture looks plausible and is not the preset. Check `appliedShaderExecution` in `__stims_agent.getState()`: `'direct'` means the shader ran. Write `lerp(a, b, step(edge, x))` in place of a branch. The opt-in branch flattening is described in [preset runtime](../MILKDROP_PRESET_RUNTIME.md).
- **Shader names come out in lower case.** `MyVar` in a preset is `myvar` in the compiled statements and the emitted GLSL. Search the output for the lower-case name.
- **A preset can overwrite what you just set.** A field that the per-frame code assigns goes back on the next frame, so a slider or `set-field` seems to do nothing. `bun run lab:dataflow -- --preset <id>` says which fields a preset drives.
- **Per-pixel presets move through a mesh, not a uniform.** A change to zoom or warp that only touches the uniforms misses every preset with per-pixel code, which is more than half of the catalog (#1913).

## Pictures and measurements

- **A dark picture is not always a broken one.** The flash governor dims a preset that flashes too much with a CSS filter. The canvas is unchanged, but a screenshot includes the filter. Turn off Reduce flashing before you compare screenshots.
- **Two captures of one preset can differ.** Shaders and textures may still be loading, and an earlier preset can leave something behind. Capture the same thing twice first. A difference between two versions means nothing until it is larger than the difference between those two. `lab:backend-diff` does this for you.
- **A capture that sets `startTime` restarts the preset.** Values a preset accumulates, such as a phase, begin at their initial value again.
- **Agent mode skips the shader warm-up before a preset switch.** Visitors get it. Time switches without `?agent=true`, as the [daily check](../DAILY_CHECK.md) does.
- **WebGPU in software cannot draw to a canvas.** Chromium with SwiftShader loses the device when the canvas is configured. It can draw to a texture: `scripts/daily-check-browser.ts` swaps one in and reads it back.
- **lavapipe is for WebGL only, at its default vector width.** `STIMS_LAVAPIPE=1` is about four times faster than SwiftShader, but Chromium won't offer it for WebGPU, and with `LP_NATIVE_VECTOR_WIDTH=512` the WebGL context is lost partway. `readPixels` then leaves the last frame in place, which reads as a preset that never flashes; the flash audit now stops instead.
- **Editing `src/` reloads a page that is being captured.** Vite's hot reload does it, and the capture carries on with a half-loaded page. Run a long capture from its own worktree and leave that one alone.

## The app

- **`?preset=` does not start sound in a headless browser.** Autoplay is blocked, so the page can stop at `ready` with no picture moving. Run `audio-demo`, then wait for `engineState === 'live'`.
- **Status text is parsed.** `workspace-toast.ts` recognises "Loaded …" by its exact shape, dash included. A copy edit there can bring back a message that was hidden on purpose.

## Files and tools

- **Do not run Biome over `docs/`.** `biome check --write docs` rewrites every Markdown file. Name the files you changed.
- **`generate:seo` needs full history.** It dates sitemap entries from `git log`, so a shallow clone gives every page the same date. Run `git fetch --unshallow` first.
