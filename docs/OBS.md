# Use Stims in OBS

Start with the demo to establish that the picture works, then choose your own audio. OBS captures the rendered picture; Stims still needs an audio source of its own to react to music. Sending music into the OBS mixer does not automatically send it into Stims.

## Stream overlay: the short version

For a Twitch or other live stream, use a stream link. It shows the picture alone, edge to edge, and only presets the flash audit measured as safe.

1. In OBS, add a **Browser** source with **Local file** off, **Width** `1920`, **Height** `1080` (or your canvas size) and a custom frame rate of `30`. Turn on **Shutdown source when not visible**, so the picture stops using your GPU while its scene is off air; it starts again on the first preset when the scene comes back.
2. Set the URL to:

   ```text
   https://toil.fyi/?stream=1&audio=demo
   ```

3. Check that the picture moves, then change `audio=demo` to your music source (see [Audio for a stream](#audio-for-a-stream)).
4. To put the picture over your camera instead of behind it, right-click the source, choose **Blending Mode**, then **Screen**. Black drops out and the bright parts glow over the layers below. Put the source above the camera in the source list, and lower its opacity with a **Color Correction** filter if it is too strong.
5. Record a minute locally and play it back before you go live.

What `stream=1` does, for this source only (nothing is saved):

- **No app on screen:** no controls, title cards, hints, footer or cursor, and the keyboard changes nothing. This is the same view as a room display link from Settings.
- **Safe presets only:** autoplay draws from the presets the flash audit measured with no flashing or occasional flashing, under a limit of 3 flashes a second, counted more strictly than WCAG counts them. A preset that was never measured counts as unsafe. A `preset=` that names any other preset is replaced with a safe one, and so are embed commands.
- **Reduce flashing on:** the live flash governor still damps anything the offline audit missed.
- **Autoplay:** a new preset every three minutes with an eight-second dissolve. Add `&dwell=60` for one a minute (30 to 3600 seconds).
- **Keeps drawing** when OBS is not the focused window.

`preset=shifter-curlique` picks the first preset. Any preset id from a Stims preset page works, if it passed the audit.

The safe set is only the presets the lab has measured: 72 in December 2026, out of about 2,700. The audit uses a one-second window over a fixed audio track; your music can drive a preset harder than the audit did, which is why Reduce flashing stays on. Watch the first few presets yourself before you leave a stream running.

The canvas is opaque: a MilkDrop frame paints every pixel, so there is no transparent background to key out. Screen blending is how the black becomes see-through.

### Audio for a stream

The stream link reacts to sound Stims can hear, not to what OBS sends to Twitch. OBS cannot hand its own audio sources (desktop audio, a music capture) to a browser source; **Control audio via OBS** only goes the other way, routing the page's sound into the OBS mixer.

- `audio=demo` plays the built-in track. It needs no permission and is the way to check the source works. Tick **Control audio via OBS** on the browser source and mute it in the mixer, so the demo track is not streamed through your desktop audio.
- `audio=microphone` listens to the computer's default input. To have the picture follow the music you are streaming, set the default input to a loopback device that carries that music (on Windows, VB-Audio Cable or **Stereo Mix**; on macOS, BlackHole), or point a real microphone at your speakers. **An OBS browser source has no microphone permission prompt and refuses the microphone by default.** OBS users report it working only after starting OBS with `--use-fake-ui-for-media-stream` (older versions: `--enable-media-stream`) added to the OBS shortcut or command line, and results vary between OBS versions; it has not been verified with Stims. If the picture never reacts, use the regular-browser path below: open the same `?stream=1&audio=microphone` link in Chrome, allow the microphone there, and add that window with a **Window Capture** source. That path is the dependable one for music that follows your stream.

Twitch has no content label for flashing light, so the safe-preset rule is a courtesy to viewers rather than a box to tick. Twitch's own rules on music still apply to what you stream; Stims changes the picture only.

## Browser Source: demo scene

1. In OBS, add a **Browser** source and leave **Local file** off.
2. Set the URL to:

   ```text
   https://toil.fyi/?embed=true&renderer=webgl&preset=shifter-curlique&audio=demo
   ```

3. Set **Width** to `1280` and **Height** to `720`. Start with a custom frame rate of `30`; this requests a capture rate, not a performance guarantee.
4. Leave **Shutdown source when not visible** and **Refresh browser source when scene becomes active** off while testing. Enabling either reload behavior can discard live edits or require starting audio again.
5. Fit the source to your scene. The embed URL uses a compact stage view and retains a small Stims link. The controls dock and startup hints can still appear; let them fade before recording. Keep the default custom CSS initially.
6. Check that the picture moves. Record ten seconds locally and play it back before using the scene in a stream.

For a stream, use the [stream link](#stream-overlay-the-short-version) instead. If you keep this embed URL, add `&reduceFlashing=1`: it turns Reduce flashing on for this source without changing the setting saved in the browser, but it does not limit the presets to measured ones.

The URL selects WebGL, a bundled preset, and demo audio. Browser autoplay policy can still suspend audio; open the source's **Interact** window to inspect it. If it remains blank or silent, use the regular-browser path below to select audio and start playback explicitly.

The [OBS Browser Source reference](https://obsproject.com/kb/browser-source) defines the viewport, frame-rate, refresh, and shutdown settings. Browser Source uses Chromium Embedded Framework; a successful Chrome session does not prove the same behavior in OBS.

## Your own music: capture a regular browser

Use this path when you need the browser's file picker, microphone permissions, or tab-audio sharing, or when Browser Source does not render correctly.
1. Open [Stims](https://toil.fyi/?renderer=webgl) in Chrome or another WebGL2-capable browser. Start **Play demo** first to confirm that the stage renders.
2. Use the audio control to select a local file, microphone, or tab audio. Tab audio depends on browser and operating-system support; select the tab that plays the music and enable audio sharing when the picker offers it.
3. Select your preset, then use the stage's fullscreen control. The dock hides while watching and returns when the pointer moves.
4. In OBS, capture that browser window or display using the capture source available on your operating system. Crop browser chrome if it is still visible. Avoid capturing a display that contains the OBS preview itself. For a capture with no controls in it, open **Projector window** from the dock's menu and capture that window instead. It mirrors the stage while you keep working in the main window, which has to stay visible: a minimised window gets no frames.
5. Configure the stream's audio in OBS separately. Check its meters and a recorded playback; hearing Stims locally does not establish that the recording contains sound. Route each intended track once to avoid doubled audio.

To show a remix, press **Copy link** above the code in the editor, then open that full URL in the capture browser. It carries the edited source. A local audio file is not carried by the URL, so select the file again on another machine.

## Troubleshooting and evidence

- **Blank Browser Source:** try the regular-browser path with the same preset and `renderer=webgl`. Check whether the browser reports a renderer or compile error. Refreshing a Browser Source loses unsaved in-memory state, so save the remix link first.
- **Picture moves but ignores music:** check the source selected in Stims. The OBS mixer and Stims audio analysis are separate paths.
- **Recording has no audio:** check the OBS capture/mixer path rather than assuming the Browser Source URL captures your desktop sound.
- **Low frame rate:** reduce the Browser Source viewport or requested frame rate and compare a local recording. A `1920×1080` viewport does not promise 1080p at 60 FPS.

Verification on October 10, 2026: the demo URL was checked in local Chromium at 1280×720, with the requested preset, active demo audio, non-black canvas statistics, and no page errors. **Native OBS capture, microphone permissions inside CEF, and recorded audio have not been verified.** Track those checks in [the OBS validation issue](https://github.com/zz-plant/stims/issues/1409) before describing this as a tested OBS integration. The regular-browser path also needs an OBS recording check on each target operating system.

For a rendering report, include the complete URL, OBS and browser versions, operating system, GPU, selected audio source, and whether the same URL works in a regular browser. Follow the preset credit rules in [Lineage and credits](./LINEAGE_AND_CREDITS.md) when sharing a recording.
