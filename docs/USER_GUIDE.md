# Use Stims

Open [toil.fyi](https://toil.fyi/) to play a MilkDrop preset, edit it while it runs, and share the result. Start with demo audio to try the workflow before granting microphone or screen-sharing permission.

## Play and choose audio

The root workspace contains the stage, preset browser, editor, and settings. Click or tap a preset in Browse to play it. The list stays open so you can compare others, then folds by itself after 5 seconds, or at once if you pick the playing preset again; Enter or a number key plays and closes. Search by title, author, or tags; use collections to narrow the catalog. On a phone, the button beside Edit on the folded controls plays a random preset, and it stays in place for repeat taps.

Audio options depend on your browser:

| Source                | What to expect                                                                                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Demo                  | A built-in sample; playback may require a click because of autoplay policy                                                                                        |
| Microphone            | Requires microphone permission and a secure context                                                                                                               |
| Audio file            | Choose one or more local files the browser can decode, or drop them anywhere on the page                                                                                                     |
| Tab or screen capture | Chrome or Edge on a desktop: choose a tab or screen and enable audio in the browser's picker. Firefox and Safari share no audio, so Stims does not offer it there |
| YouTube               | Same browsers as tab capture: the YouTube controls feed the player's sound through a share of this tab                                                            |

Every source is analysed in the browser; Stims never uploads the audio.

Several files play as a playlist: each track advances to the next, and the list starts again after the last. While a playlist plays, Previous track and Next track appear in the audio panel and the dock's audio menu, and your system's media keys skip tracks.

Pasting a YouTube link anywhere outside a text field loads it, and capture then starts from the panel's button. Dropping a `.milk` file anywhere opens it in the editor.

A moving stage does not prove that external audio reached it. Check the audio status, then listen or change the input to confirm the intended source. If capture is unavailable or permission is denied, select demo audio or a local file.

## Edit a preset

1. Choose **Edit this preset** to open the studio.
2. On a first edit, use **Add a slow spin**, or change the source directly. The button adds one rotation line: to the per-pixel equations when they set `rot`, and to the per-frame equations otherwise. A preset whose warp shader ignores the warp cannot show a spin, so it does not offer one. The code opens at the first line whose field follows the audio, and each such line ends with the sounds that drive it (`zoom=… ← bass, mid, treb`). Press Esc to leave the code; Tab inside it indents. The **⋯** menu also holds Find in code, Go to line, Next/Previous problem, Format preset and Toggle line comment.
3. Use the tabs under the code. **Understand**, **Write** and **Advanced** each open a second row:
   - **Tune**: sliders, switches and colours for each field. A field the equations recompute names the audio that reaches it. Filter the controls by name or key, or check **Driven by audio only** to show just the fields the equations drive.
   - **Understand**
     - **Outline**: the preset's parts with their line ranges, and solo or mute for each wave, shape and layer.
     - **Links**: which sounds move which controls, with a switch to hold one at rest.
     - **Inspect**: live values of the preset's variables, with Pause stage and Step for the stage.
   - **Write**
     - **Insert**: technique recipes, each added to the block it belongs in.
     - **Reference**: every built-in function and variable, searchable, inserted at the cursor.
     - **Assist**: AI refinement, when a provider is configured (see below).
     - **History**: named versions you save and automatic checkpoints, to compare or restore.
   - **Advanced**: a number on this tab counts what needs a look in Shader and Compat.
     - **Shader**: the warp and composite shaders, their compile errors, and the GLSL the GPU runs.
     - **Compat**: what will not run as written here, and what will not carry over to MilkDrop 2.
     - **Textures**: the image files the preset samples.
4. Watch the running stage as you apply a change. A compile error is a diagnostic, not a saved working visual; correct it or restore a previous version.

Compare with the original (Cmd/Ctrl+Shift+B) shows your edit against the preset you started from. For a guided course with runnable examples, start at [Play](./authoring/00-play.md). For `.milk` syntax and signals, use the [generated reference](./authoring/reference.md).

## Save and share

An edit that compiles is saved as that preset's draft in this browser, and the preset opens with it next time; the status line says so when it does, and Revert in the editor returns to the original. Text with errors is not saved: the draft keeps the last version that ran, and the browser asks before you leave the page.

To change a preset without writing the code, describe the change in the field above the editor and press **Refine with AI**. It sends the preset's code to the AI model and shows the result as a diff; nothing changes until you press **Apply**. After an edit that compiles, **Copy link** above the code copies a link that carries it.

Use the editor's export controls to keep a `.milk` file. A file gives you a portable backup of the source independent of local browser storage.

Share produces a remix URL containing the source. It can carry original-author and remix-lineage metadata; that metadata is attribution, not independent verification of authorship. Depending on the browser, Share opens a native share sheet or copies the link. Open the link in a fresh tab to confirm the recipient sees the intended edit.

To put a preset on your own web page, choose **Share → Copy embed code**, or run **Copy embed code** from the command palette. It copies an `<iframe>` for the playing preset, such as `<iframe src="https://toil.fyi/?embed=true&preset=shifter-curlique" …>`, to paste into the page's HTML. The frame plays the preset as the catalog has it, without unsaved edits; while you have edits, the sheet says so under the row. A preset made or imported in your browser has no embed, because no other browser can load it; Share link carries its code instead. The frame is 800×450 and shrinks to fit a narrower column. Browsers usually hold its sound until the visitor clicks inside the frame, and the microphone or tab audio only start if the visitor picks that source and allows it.

When video publishing is enabled, the stage’s **Share → Publish a
public video link…** dialog can publish a small, silent preview with the current preset
code. Choose **Publish link** to capture four seconds; opening the
dialog captures nothing. Anyone with the resulting link can view and copy
the code. Audio stays in your browser. Keep the preset unchanged during
capture. The dialog offers sharing and deletion after publication; deletion
does not recall copies already downloaded or cached by other services.

Remix URLs have a size limit. If the source exceeds that limit, export the `.milk` file instead. Browser drafts and queues are local to that browser; they are not cloud accounts or cross-device backups. Links are designed to carry source, not your microphone stream, audio file, or API key.

## Tune playback

Use Settings to adjust quality, render scale and the renderer. Its **Comfort** tab holds Reduce flashing, brightness, motion, freeze and the sensory mood dials. Lower quality or render scale when frames slow down.

Stims renders with WebGPU in browsers where it is stable (recent Chrome, Edge, Opera and Samsung Internet, and Safari 26 or later) and with WebGL elsewhere, including Firefox. A preset that needs something WebGPU cannot run yet switches to WebGL by reloading the page, which stops your audio; a notice says so, and Resume starts the same source again (an audio file has to be picked again). Settings → Visuals and display → Graphics shows which one is running and why WebGL was chosen; its Renderer menu (Auto, WebGPU, WebGL) takes effect after a reload. Adding `?renderer=webgl` to the address forces WebGL for one visit.

Reduce flashing and motion controls can reduce exposure, but they do not certify a preset or display as safe for every viewer. See [sensory controls](./guides/accessibility.md) for their scope.

To leave Stims running on a screen nobody operates, such as a sensory room, a waiting area or a projector, build a room link in Settings → Playback and audio → Room display. [Sensory room setup](./guides/sensory-room.md) covers what it changes and how to start it with the computer.

## Keyboard shortcuts

Press `?`, or choose **More actions → Shortcuts and gestures** on a touch screen, for the full list of keys and stage gestures; most keys can also be rebound there. Cmd+K (Ctrl+K on Windows and Linux) opens the command palette, which reaches every action, including those without a key.

On a phone, **More actions** ends with **Screens, live set and tools…**, a second page with projector, casting, camera, transitions, live sliders, preset sets, the stage inspector and the command palette. Whatever is running there, such as a cast, also shows on the first page so you can stop it.

| Key                        | Action                                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Space                      | Pause or resume the picture; the preset and audio stay                                                                                                                                 |
| N or → / P, ← or Backspace | Next preset (random) / previous preset                                                                                                                                                 |
| L                          | Stay on this preset (pause auto-advance)                                                                                                                                               |
| T                          | Turn autoplay on or off                                                                                                                                                                |
| 1–9                        | Play that numbered preset in Browse, once focus leaves the search box                                                                                                                  |
| B, M, S                    | Browse, find a preset, Settings                                                                                                                                                        |
| E                          | Edit the preset's code; Cmd/Ctrl+Enter compiles it                                                                                                                                     |
| F                          | Full screen                                                                                                                                                                            |
| C                          | Record video                                                                                                                                                                           |
| U                          | Add this preset to the queue; **More actions → Preset sets…** saves the queue under a name, or loads or shares a saved one                                                             |
| Shift+D                    | Live performance mode                                                                                                                                                                  |
| D                          | Black out the picture while held; two quick taps keep it black until the next press. The palette's **Black out the picture** keeps it black until run again, and a MIDI pad can run it |
| Y                          | Flash the screen white while held; tapping repeatedly strobes                                                                                                                          |
| V                          | Cycle the theme (dark, light, system)                                                                                                                                                  |
| H                          | Switch transitions between blend and cut                                                                                                                                               |
| W, I, O, J                 | Nudge the running preset: next waveform, zoom in, more warp, bigger waveform; with Shift, the opposite                                                                                 |
| `>` / `<`                  | Rotate clockwise / counterclockwise                                                                                                                                                    |
| Esc                        | Close panels                                                                                                                                                                           |

## Optional AI assistance

The Assist and synthesis tools can generate or refine source when a configured provider is available. Hosted generation depends on the deployment. Local inference needs a supported loopback endpoint; OpenRouter uses a key you supply. Read the provider settings before sending source or a prompt.

Generated source still needs compilation and visual review. A successful compile does not establish visual quality, compatibility with every renderer, or similarity to native MilkDrop.

## Let your AI play

Claude, ChatGPT or another AI app can put on a show on the Stims page you have open: music it writes, visuals that change with it, words on the screen, and questions you answer to steer what comes next.

1. Add `https://toil.fyi/mcp` to your AI app as a connector. You do this once. In Claude it is under **Settings → Connectors → Add custom connector**.
2. In Stims, open **Settings → Playback** and choose **Set up** under **Let your AI play here**, then press **Get a code**.
3. Give the code to your AI and say what you want, such as "tell us a ghost story with music, about five minutes" or "play me something slow and blue".

A show runs by itself once it starts, so you can put the phone down and watch. When it asks something, press an answer or its number key. To keep your own music on, say so: your AI then does the pictures and the words over it, and hears none of it.

**Pause AI** and **Disconnect** stay on the page while it is connected, and either one stops a show at once. Pick a preset yourself during a show and it stays. Your AI can play its own music, pick from presets measured as calm, and move the picture's controls slowly. It can't change your saved presets, use your microphone or turn off Reduce flashing. Closing the tab ends it.

## Capture a session

Browser recording is beta. Resolution options do not establish the encoded resolution, audio synchronization, or sustained frame pacing on your device. Make a short recording and inspect the downloaded file before a longer session. For OBS, follow the [capture and audio-routing guide](./OBS.md).

## Report a problem

Include the preset or exported source, browser version, operating system, audio source, rendering backend (Settings → Visuals and display → Graphics shows it), and steps to reproduce. If the problem looks renderer-specific, say whether it also happens with `?renderer=webgl` added to the address. For a shared-link problem, include the link when its contents are suitable to share. Say whether the problem occurs on a fresh load or after switching presets. [Open an issue](https://github.com/zz-plant/stims/issues/new/choose) with that evidence.

## Check a picture against a description

In Generate, expand **Check the current picture**, enter a description, and choose **Check picture**. When the optional hosted service is configured, this sends one reduced stage image and the description to Cloudflare. It sends no audio. The result can suggest trying a more specific prompt or generating again; it does not replace the preset. If you edit the source or controls while it runs, check the new picture again.

This is an AI judgment about one frame. It does not verify flashing, performance, audio synchronization, or MilkDrop parity. Playback and local editing work without the service. Developer and agent workflows are in [Decision models](./DECISION_MODELS.md).
