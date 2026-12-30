# Canvas player

One JavaScript file that plays MilkDrop presets on a canvas your page owns. It has no interface, catalog or audio capture: you give it a preset and each frame's audio, and it draws. channel.kanav.net uses it. To show a whole Stims stage in a frame instead, see [EMBED.md](./EMBED.md).

Every release publishes the current build:

- `https://toil.fyi/player/stims-canvas-player.js`: an ES module, about 1.1 MB. It needs WebGL2 and runs in Chrome 63 and later.
- `https://toil.fyi/player/manifest.json`: its commit, size and SHA-256, so a site that keeps its own copy can tell when there is a newer one and that the download is whole. `api` goes up when a host has to change how it calls the player.

`bun run build:canvas-player` writes the same two files to `dist/player/`.

## Use

```js
import { createMilkdropCanvasPlayer, isWebGL2Supported } from './stims-canvas-player.js';

if (isWebGL2Supported()) {
  const player = createMilkdropCanvasPlayer({ canvas, assetBase: '/stims/' });
  player.loadPresetSource(milkText, { id: 'my-preset' });

  const spectrum = new Uint8Array(256);
  const waveform = new Uint8Array(512);
  let last = performance.now();
  requestAnimationFrame(function draw(now) {
    analyser.getByteFrequencyData(spectrum); // analyser.fftSize = 512
    analyser.getByteTimeDomainData(waveform);
    player.renderFrame({
      timeSec: now / 1000,
      deltaMs: now - last,
      frequencyData: spectrum,
      waveformData: waveform,
    });
    last = now;
    requestAnimationFrame(draw);
  });
}
```

- `assetBase` is where you serve a copy of Stims' `public/textures/` folder from, without `textures/` on the end. Presets that sample a texture draw without it if it is missing.
- `loadPresetSource` returns `false` when a preset does not compile, and the last one keeps playing. It cross-fades unless you pass `{ blendDurationSeconds: 0 }`. Pass `{ resetHistory: true }` for a preset that grows from its own last frame, such as Living Geometry. Loading the same source and metadata again reuses the compiled preset; the player keeps the 48 most recent.
- `setComfort({ intensity, predictability })` takes the same 0 to 1 values as the Overall intensity and Predictability dials on toil.fyi.

## Telling a preset more than the sound

A spectrum says what is sounding now. A page that makes its own music also knows what comes next, and what is about to be left out. Pass those as `values` with each frame, and the player sets preset variables of the same names before `per_frame` runs:

```js
player.renderFrame({ timeSec, deltaMs, values: { kick_in: 0.21, kick_ago: 0.42 } });
```

```text
per_frame_init_1=kick_in=9; kick_ago=9;
per_frame_1=q1=max(0, 1-kick_in/0.4);
```

Here `q1` rises over the 0.4 seconds before each kick, so the picture can draw back first and let go on the hit.

- Give every value a resting number in `per_frame_init`, so the preset also plays where nobody sends them.
- A value reaches shaders, waves and shapes through a q-variable, like any other `per_frame` variable.
- Don't reuse a built-in name. `beat`, for one, is the beat detector's.
- A copy of the player without `isReady()` is too old for `values` and ignores them.

For a picture that is the same on every screen, call `renderFrame` in even steps of your own clock, and run a few seconds of steps before showing the canvas. Shaders compile and pictures download in the background, so draw a frame, wait for `isReady()`, and then load the preset again with `{ resetHistory: true }`: a preset drawn without its shaders leaves a wrong picture for the next frame to grow from. `rand()` repeats, because its numbers restart with the preset. `rand_preset` in a shader doesn't: leave it out.

## Flashing

The flash limiter is on by default. It counts flashes as it draws and dims the picture before it passes three a second ([flash-guard](../packages/flash-guard/README.md)). It dims with a CSS brightness filter on the canvas. If your page styles `filter` itself, pass `applyBrightness(scale)` and apply the scale without a transition, or the dimming arrives late.

A preset's rating in the [flash ratings feed](./FLASH_RATINGS_FEED.md) comes from a synthetic test sound. Real music can push a calm preset past the limit, so leave the limiter on.
