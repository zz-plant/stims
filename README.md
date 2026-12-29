<div align="center">

# Stims

**Play and live-edit MilkDrop presets in your browser.**

[![Live Site](https://img.shields.io/badge/live-toil.fyi-5a67d8?style=flat-square&logo=cloudflare)](https://toil.fyi)
[![CI](https://img.shields.io/github/actions/workflow/status/zz-plant/stims/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/zz-plant/stims/actions/workflows/ci.yml)
[![License: Unlicense](https://img.shields.io/github/license/zz-plant/stims?style=flat-square)](./LICENSE)

**[Open toil.fyi](https://toil.fyi)** · [Watch a 20-second demo with sound](https://toil.fyi/clips/shifter-curlique-with-sound.mp4) · [Docs](./docs/README.md)

<a href="https://toil.fyi/clips/stims-workflow.mp4"><img src="./docs/assets/clips/stims-workflow.webp" alt="Play Shifter's Curlique, add a rotation equation in the live editor, and copy a link carrying the edited source" width="640"></a>

<sub>Play → edit → share, sped up and silent. <a href="https://toil.fyi/clips/stims-workflow.mp4">Watch it at recorded speed.</a></sub>

</div>

Stims runs the original `.milk` presets by Geiss, Rovastar, Flexi, Eo.S., Martin and about 130 more authors. Point them at any audio, change the equations while they play, and share what you see as a link. It works in any WebGL2 browser, with nothing to install and no account.

## Features

- **Play** a 1,790-preset catalog of the originals plus three first-party reference scenes, curated picks first. Presets stay `.milk` files, and export gives you `.milk` back.
- **Edit while it plays**, as MilkDrop 2 let you: an editor with completions and compiler diagnostics, and sliders for `zoom`, `warp`, `rot` and `decay` that show which audio drives them (`eq · bass`).
- **Use any audio:** a browser tab, a YouTube link, your microphone, a local file, or the built-in demo loop.
- **Share a link.** The address bar is the session: a bundled preset's code, your edits and its remix lineage all fit in the link.
- **Perform with it.** WebMIDI learn for knobs and faders, a cue monitor that crossfades two presets, and a projector window for a second display.
- **Embed it** with one iframe, or paste a Stims URL into Notion, Discord or Ghost ([embedding](./docs/EMBED.md)).
- **Stay comfortable.** Nothing plays until you start audio, one action stops everything, and motion follows your reduce-motion setting. Presets measured as frequent flashers carry a warning, and Settings → Comfort → Reduce flashing hides them; 1,750 of the 1,790 presets have been measured, with a test sound ([sensory controls](./docs/guides/accessibility.md)).

<table>
  <tr>
    <td width="33%"><a href="https://toil.fyi/?preset=phat-zylot-eos-trippy-rotation"><img src="./docs/assets/clips/phat-zylot-eos-trippy-rotation.webp" alt="Phat, Zylot &amp; Eo.S. — Trippy Rotation" width="100%"></a></td>
    <td width="33%"><a href="https://toil.fyi/?preset=eos-starburst-05-phasing"><img src="./docs/assets/clips/eos-starburst-05-phasing.webp" alt="Eo.S. — Starburst 05 Phasing" width="100%"></a></td>
    <td width="33%"><a href="https://toil.fyi/?preset=eos-glowsticks-v2-03-music"><img src="./docs/assets/clips/eos-glowsticks-v2-03-music.webp" alt="Eo.S. — Glowsticks v2 03 Music" width="100%"></a></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Phat, Zylot &amp; Eo.S.</b> — Trippy Rotation</sub></td>
    <td align="center"><sub><b>Eo.S.</b> — Starburst 05 Phasing</sub></td>
    <td align="center"><sub><b>Eo.S.</b> — Glowsticks v2</sub></td>
  </tr>
</table>

<sub>Each clip opens its preset live on toil.fyi.</sub>

## Quick start

To use Stims, open [toil.fyi](https://toil.fyi) and press play.

To run it locally, you need [Bun](https://bun.sh) 1.4.4+ and a browser with WebGL2 (WebGPU is optional):

```bash
git clone --filter=blob:none https://github.com/zz-plant/stims.git
cd stims
bun install
bun run dev
```

Then open `http://localhost:5173`. The `--filter=blob:none` flag skips old binaries in the large git history. To change code, follow [the contributor setup](./CONTRIBUTING.md#set-up).

### Use the compiler on its own

The compiler is on npm, so scripts and CI can check `.milk` files the same way the live editor does, under Node or Bun:

```bash
npm install milkdrop-toolchain
```

```js
// compile.mjs — print the errors the editor would show
import { readFileSync } from 'node:fs';
import { compileMilkdropPresetSource } from 'milkdrop-toolchain';

const { diagnostics } = compileMilkdropPresetSource(
  readFileSync(process.argv[2], 'utf8'),
);
for (const d of diagnostics.filter((d) => d.severity === 'error')) {
  console.log(`${d.line ?? '?'}: ${d.message}`);
}
```

```bash
node compile.mjs your-preset.milk
```

## How it compares

|                     | Stims                                                    | Butterchurn             | projectM                    |
| ------------------- | -------------------------------------------------------- | ----------------------- | --------------------------- |
| **What it is**      | A browser app you open                                   | A JS renderer you embed | A native library and player |
| **Presets**         | `.milk` files, as-is                                     | Converted to JSON first | `.milk` files               |
| **Editing**         | Live editor with diagnostics and sliders                 | None built in           | None built in               |
| **Flashing safety** | Flash audit, stricter than WCAG 2.3.1, and a live governor | None built in           | None built in               |
| **Finding presets** | Search, collections, previews, favorites, history, links | Up to the host app      | Playlist files              |

**How close to MilkDrop is it?** A CI test compiles all 1,750 presets in the bundled Butterchurn pack (a different set from the catalog above) for both WebGL2 and WebGPU. None is unsupported on either, and 1,578 run with no approximation on both; the other 172 approximate a shader on WebGPU or use a name the expression VM doesn't know ([the test](./tests/corpus/butterchurn-corpus-support.test.ts)). Matching native projectM pixel for pixel is a stricter check, made one preset at a time; it covers 13 reference presets, and most still fail it ([scoreboard](./docs/MILKDROP_PROJECTM_PARITY_PLAN.md#current-scoreboard)). If a preset looks wrong, [report it](#contributing).

[Which one to pick for what](./docs/learn/milkdrop-vs-butterchurn-projectm.md) has the full comparison.

## What's different

MilkDrop presets ran in a browser before Stims, in Milkshake (2011) and Butterchurn (2018), and MilkDrop 2 had a live editor that Stims brings back. Stims adds three things ([details](./docs/LINEAGE_AND_CREDITS.md#what-stims-contributes)):

- **Per-pixel equations run on the GPU.** On WebGPU they compile into the shader for 1,094 of the 1,102 catalog presets with per-pixel code, and fuzz tests hold the GPU, JIT and interpreter to the same results.
- **Differences from native projectM are measured and published.** The last graded run (2026-12-21) passed 1 of 13 reference presets, and most still differ visibly.
- **The corpus is analysed as programs.** `bun run lab:dataflow` reads which audio reaches each control from the equations alone, and the editor shows the same reading.

## How it works

| Part            | What it does                                                                         | Code                                                                 |
| --------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Compiler and VM | Parses EEL2 equations into an IR and runs them on an interpreter, a JIT, or the GPU  | `packages/milkdrop-toolchain/src/compiler/`, `src/js/milkdrop/vm.ts` |
| Renderer        | WebGL2 baseline, with an optional WebGPU path that falls back when it has to         | `src/js/milkdrop/`                                                   |
| Audio           | FFT, bands and transients in an AudioWorklet, packed into a GPU texture              | `src/js/core/audio-handler.ts`, `packages/audio-reactive/src/`       |
| App             | The React workspace: browsing, the editor, and the URL as session state              | `src/js/frontend/`                                                   |
| Edge (optional) | Cloudflare Worker routes for model-backed generation; playback and editing skip them | `functions/`                                                         |

Four parts are standalone packages under [`packages/`](./packages/README.md): [`milkdrop-toolchain`](./packages/milkdrop-toolchain), [`eel-conformance`](./packages/eel-conformance), [`flash-guard`](./packages/flash-guard) and [`audio-reactive`](./packages/audio-reactive). [The architecture overview](./docs/ARCHITECTURE.md) follows one frame through the code, and [technical foundations](./docs/TECHNICAL_ACHIEVEMENTS.md) has the system diagram.

## Documentation

- [User guide](./docs/USER_GUIDE.md): audio, editing and sharing
- [Authoring curriculum](./docs/authoring/README.md): the preset equation language
- [Embedding](./docs/EMBED.md), the [canvas player](./docs/CANVAS_PLAYER.md) and [OBS setup](./docs/OBS.md)
- [Architecture](./docs/ARCHITECTURE.md) and [the docs index](./docs/README.md)
- [Changelog](./CHANGELOG.md)

## Verification commands

```bash
bun run check:quick   # lint, types and repo guards (under a minute)
bun run check         # full checks, package suites, unit + compatibility + corpus
bun run test          # unit + compatibility
bun run build         # production bundle
```

## Contributing

- **Report a preset that looks wrong.** Include the Share link, browser, backend and audio source: [open an issue](https://github.com/zz-plant/stims/issues/new?template=preset-renders-wrong.yml).
- **Share presets and finds** in [Discussions](https://github.com/zz-plant/stims/discussions).
- **Send code.** Start with [CONTRIBUTING.md](./CONTRIBUTING.md) and the [good first issues](https://github.com/zz-plant/stims/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).

## Acknowledgments

Stims builds on **Ryan Geiss**'s MilkDrop, **Jordan Berg** and the Butterchurn contributors, **Carmelo Piccione, Mischa Spiegelmock** and the projectM maintainers, Nullsoft's Winamp, and the preset authors who wrote 1,787 of the 1,790 catalog presets. It is an independent implementation with no official affiliation. See [Lineage and credits](./docs/LINEAGE_AND_CREDITS.md).

## License

[The Unlicense](./LICENSE): public domain.
