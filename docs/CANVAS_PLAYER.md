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

## Flashing

The flash limiter is on by default. It counts flashes as it draws and dims the picture before it passes three a second ([flash-guard](../packages/flash-guard/README.md)). It dims with a CSS brightness filter on the canvas. If your page styles `filter` itself, pass `applyBrightness(scale)` and apply the scale without a transition, or the dimming arrives late.

A preset's rating in the [flash ratings feed](./FLASH_RATINGS_FEED.md) comes from a synthetic test sound. Real music can push a calm preset past the limit, so leave the limiter on.
