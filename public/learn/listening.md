---
title: "Make Audio-Reactive MilkDrop Presets — Track 3"
description: "Make a MilkDrop preset react to music: audio bands, smoothing, beat detection, and measuring how much it reacts."
url: https://toil.fyi/learn/listening/
source: https://github.com/zz-plant/stims/blob/main/docs/authoring/03-listening.md
license: https://github.com/zz-plant/stims/blob/main/LICENSE
---

# Track 3 — Listening

Every knob so far has moved on its own clock (`sin(time*k)`). Audio can drive the same knobs through read-only registers such as `bass`, `mid`, and `treb`, which the runtime refreshes every frame.

## Lesson 1 · Raw audio is jittery

The simplest version reads a band and drives a knob with it.

```text
per_frame_1=zoom = 1.01 + bass*0.15;
```

[**▶ Run raw bass → zoom**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBTYW1lIGJlbmNoLCBkcml2ZW4gc3RyYWlnaHQgb2ZmIHJhdyBiYXNzIOKAlCB0aGUgaml0dGVyeSBiYXNlbGluZSBUcmFjayAzCi8vIG9wZW5zIHdpdGguIENvbXBhcmUgYWdhaW5zdCAzMS1hdHRhY2stc21vb3RoZWQubWlsay4KZlJhdGluZz01CmZEZWNheT0wLjk2CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEuMDEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfZnJhbWVfMT16b29tID0gMS4wMSArIGJhc3MqMC4xNTsK "examples/30-raw-jitter.milk")

Watch it for a few seconds. It twitches, because `bass` is close to instantaneous and every flicker in the low end shows up as a jolt. This is the most common mistake in beginners' presets.

Swap in the attack-smoothed register:

```text
per_frame_1=zoom = 1.01 + bass_att*0.15;
```

[**▶ Run bass_att → zoom**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBTYW1lIGFzIDMwLXJhdy1qaXR0ZXIubWlsayBidXQgcmVhZGluZyBiYXNzX2F0dCBpbnN0ZWFkIG9mIGJhc3Mg4oCUIHRoZQovLyBhdHRhY2stc21vb3RoZWQgcmVnaXN0ZXIsIG5vdCBhIGhhbmQtcm9sbGVkIGZpbHRlci4KZlJhdGluZz01CmZEZWNheT0wLjk2CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEuMDEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfZnJhbWVfMT16b29tID0gMS4wMSArIGJhc3NfYXR0KjAuMTU7Cg%3D%3D "examples/31-attack-smoothed.milk")

The motion is calmer with the same music. `bass_att`/`mid_att`/`treb_att` are envelope-followed versions of `bass`/`mid`/`treb` that still rise fast on a hit. Use them for anything continuous, and the raw bands only when you want the jitter (texture, noise).

## Lesson 2 · Rolling your own smoothing

You can also smooth a signal yourself with an RC low-pass filter. You'll see one in nearly every hand-written preset that predates or ignores the `_att` registers:

```text
per_frame_1=ra = 6/fps;
per_frame_2=bass_avg = bass_avg*(1-ra) + ra*bass;
per_frame_3=zoom = 1.01 + bass_avg*0.15;
```

[**▶ Run the RC filter**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBSQyBsb3ctcGFzcyBmaWx0ZXIgb3ZlciBiYXNzLCBoYW5kLXJvbGxlZCB3aXRoIGEgcGVyc2lzdGVudCBnbG9iYWwKLy8gKGJhc3NfYXZnIGtlZXBzIGl0cyB2YWx1ZSBmcmFtZSB0byBmcmFtZSBiZWNhdXNlIGV2ZXJ5IEVFTCB2YXJpYWJsZSBkb2VzKS4KZlJhdGluZz01CmZEZWNheT0wLjk2CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEuMDEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfZnJhbWVfMT1yYSA9IDYvZnBzOwpwZXJfZnJhbWVfMj1iYXNzX2F2ZyA9IGJhc3NfYXZnKigxLXJhKSArIHJhKmJhc3M7CnBlcl9mcmFtZV8zPXpvb20gPSAxLjAxICsgYmFzc19hdmcqMC4xNTsK "examples/32-rc-smoothed.milk")

`bass_avg` is an ordinary variable. In NS-EEL, any name you assign keeps its value from frame to frame, so `bass_avg*(1-ra) + ra*bass` is an exponential moving average. At 60 fps, `6/fps` is `0.1`, so each frame `bass_avg` drifts 10% of the way from where it was toward the current `bass`. A per-frame `ra` of `0.05–0.15` (a numerator of 3–9 at 60 fps) is the useful range. Smaller is smoother but lags more, and larger stays closer to the raw signal. Dividing by `fps` keeps the cutoff the same regardless of frame rate: at 30 fps each frame takes a step twice as large. It's the same correction you saw as `75/fps` in Track 1, written as a rate per second instead of against a 75fps reference. Presets that build their own filter usually write it this way.

With your own filter you choose the exact cutoff, and you can smooth any signal: a built-in band, `vol`, a derived value or another filter's output.

## Lesson 3 · The volume-clock pattern

Audio can also advance a clock, and the clock can drive the knob. This is Pattern 1 from the [coding guide](https://github.com/zz-plant/stims/blob/main/docs/MILKDROP_CODING_GUIDE.md#pattern-1-volume-squaring--mtime):

```text
per_frame_1=vol = (bass+mid+treb)*0.333;
per_frame_2=vol = vol*vol;
per_frame_3=mtime = mtime + vol*0.02*(75/fps);
per_frame_4=rot = sin(mtime)*0.03;
per_frame_5=zoom = 1 + 0.03*vol;
```

[**▶ Run the volume clock**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBQYXR0ZXJuIDEgZnJvbSB0aGUgY29kaW5nIGd1aWRlOiBzcXVhcmVkIHZvbHVtZSBkcml2aW5nIGFuIGFjY3VtdWxhdGluZwovLyBjbG9jaywgaW5zdGVhZCBvZiBkcml2aW5nIHpvb20gZGlyZWN0bHkuIFF1aWV0IHBhc3NhZ2VzIG5lYXJseSBmcmVlemUKLy8gdGhlIGNsb2NrOyBsb3VkIG9uZXMgc3BpbiBpdC4KZlJhdGluZz01CmZEZWNheT0wLjk3CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfZnJhbWVfMT12b2wgPSAoYmFzcyttaWQrdHJlYikqMC4zMzM7CnBlcl9mcmFtZV8yPXZvbCA9IHZvbCp2b2w7CnBlcl9mcmFtZV8zPW10aW1lID0gbXRpbWUgKyB2b2wqMC4wMiooNzUvZnBzKTsKcGVyX2ZyYW1lXzQ9cm90ID0gc2luKG10aW1lKSowLjAzOwpwZXJfZnJhbWVfNT16b29tID0gMSArIDAuMDMqdm9sOwo%3D "examples/33-vol-clock.milk")

It does two things:

- **Squaring makes quiet sounds quieter.** `vol*vol` on a 0–1ish range pushes background hiss toward zero while barely touching a loud passage, so the preset rests between hits.
- **`mtime` adds up over time.** `rot` reads `sin(mtime)`, and `mtime` advances only when there is volume. During a quiet bridge the clock nearly stops and the preset holds still. During a loud chorus it runs fast. The music controls the speed of the motion as well as its size.

## Lesson 4 · Detecting a beat without a beat detector

MilkDrop has no `on_beat()` callback. Beats are inferred from a threshold that adapts to the track, [Pattern 6 in the coding guide](https://github.com/zz-plant/stims/blob/main/docs/MILKDROP_CODING_GUIDE.md#pattern-6-beat-detection-with-adaptive-threshold):

```text
per_frame_1=bass_thresh = above(bass_att,bass_thresh)*2 + (1-above(bass_att,bass_thresh))*((bass_thresh-1.3)*0.96+1.3);
per_frame_2=beat_fired = equal(bass_thresh,2);
per_frame_3=wave_r = 0.2 + beat_fired*0.7;
per_frame_4=wave_g = 0.85 - beat_fired*0.3;
```

[**▶ Run the beat flash**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBQYXR0ZXJuIDYgZnJvbSB0aGUgY29kaW5nIGd1aWRlOiBhbiBhZGFwdGl2ZSBiZWF0IHRocmVzaG9sZC4gYmFzc190aHJlc2gKLy8ganVtcHMgdG8gMi4wIHRoZSBpbnN0YW50IGEgYmVhdCBmaXJlcyAoc28gaXQgY2FuJ3QgcmV0cmlnZ2VyIG5leHQgZnJhbWUpLAovLyB0aGVuIGRlY2F5cyBiYWNrIHRvd2FyZCAxLjMg4oCUIHNlbGYtdHVuaW5nIHRvIGxvdWQgb3IgcXVpZXQgdHJhY2tzLgpmUmF0aW5nPTUKZkRlY2F5PTAuOTYKZldhdmVBbHBoYT0xLjIKZldhdmVTY2FsZT0xCm5XYXZlTW9kZT0wCmJXYXZlVGhpY2s9MQpiTWF4aW1pemVXYXZlQ29sb3I9MQpiVGV4V3JhcD0xCnpvb209MS4wMQpyb3Q9MApjeD0wLjUKY3k9MC41CmR4PTAKZHk9MApzeD0xCnN5PTEKd2FycD0wCndhdmVfcj0wLjIKd2F2ZV9nPTAuODUKd2F2ZV9iPTEKd2F2ZV94PTAuNQp3YXZlX3k9MC41Cm9iX2E9MAppYl9hPTAKbXZfYT0wCnBlcl9mcmFtZV8xPWJhc3NfdGhyZXNoID0gYWJvdmUoYmFzc19hdHQsYmFzc190aHJlc2gpKjIgKyAoMS1hYm92ZShiYXNzX2F0dCxiYXNzX3RocmVzaCkpKigoYmFzc190aHJlc2gtMS4zKSowLjk2KzEuMyk7CnBlcl9mcmFtZV8yPWJlYXRfZmlyZWQgPSBlcXVhbChiYXNzX3RocmVzaCwyKTsKcGVyX2ZyYW1lXzM9d2F2ZV9yID0gMC4yICsgYmVhdF9maXJlZCowLjc7CnBlcl9mcmFtZV80PXdhdmVfZyA9IDAuODUgLSBiZWF0X2ZpcmVkKjAuMzsK "examples/34-beat-flash.milk")

Read the first line as a state machine with two states, chosen by `above(bass_att, bass_thresh)` (1 if a beat just cleared the bar, else 0):

- **Beat fired** (`above` is 1): the whole right-hand expression collapses to `1*2 + 0*(...)` — `bass_thresh` snaps to `2.0`. The bar is now so high that next frame's `bass_att` almost certainly can't clear it, so one hit can't trigger again for several frames.
- **No beat** (`above` is 0): it collapses to `0*2 + 1*((bass_thresh-1.3)*0.96+1.3)` — `bass_thresh` decays 4% of the way back toward a `1.3` floor every frame. After enough quiet frames the bar is low again.

The line needs no `if`, because `above()` returns exactly 1 or 0 and cancels one of the two terms. The bar follows recent loudness, so the same code works on a quiet ambient track and a loud one.

The second line reads the beat off the bar itself: `equal(bass_thresh,2)` is 1 only on the frame the bar snapped up. Testing `above(bass_att,bass_thresh)` again would compare against the _new_ bar of `2.0`, which almost nothing clears, so the flash would never fire.

`beat_fired` is reusable: anything that should happen once per beat can multiply by it. Track 7 dissects a Geiss preset that uses the same gate to fire a single-frame directional impulse instead of a color flash.

## Lesson 5 · Measuring it

`lab:reactivity` checks whether a preset follows the audio. Point it at a file and it reports, per variable, whether audio explains the motion.

Unlike the rest of the course, this step needs a local clone of the Stims repository and Bun; the [quick start in CONTRIBUTING.md](https://github.com/zz-plant/stims/blob/main/CONTRIBUTING.md#set-up) sets both up. Then, from the clone:

```bash
bun run lab:reactivity -- --file docs/authoring/examples/35-reactive-vortex.milk
```

[**▶ Run the reactive vortex**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGFiLW1lYXN1cmVkIGV4YW1wbGU6IFJDLXNtb290aGVkIGJhc3MgZHJpdmVzIHJvdGF0aW9uIHNwZWVkLCBhbgovLyBhZGFwdGl2ZSBiZWF0IHRocmVzaG9sZCBkcml2ZXMgYSBjb2xvciBmbGFzaCwgYW5kIHZvbCBkcml2ZXMgem9vbS4KLy8gUnVuIHRocm91Z2g6IGJ1biBydW4gbGFiOnJlYWN0aXZpdHkgLS0gLS1maWxlIGRvY3MvYXV0aG9yaW5nL2V4YW1wbGVzLzM1LXJlYWN0aXZlLXZvcnRleC5taWxrCmZSYXRpbmc9NQpmRGVjYXk9MC45NwpmV2F2ZUFscGhhPTEuMgpmV2F2ZVNjYWxlPTEKbldhdmVNb2RlPTAKYldhdmVUaGljaz0xCmJNYXhpbWl6ZVdhdmVDb2xvcj0xCmJUZXhXcmFwPTEKem9vbT0xCnJvdD0wCmN4PTAuNQpjeT0wLjUKZHg9MApkeT0wCnN4PTEKc3k9MQp3YXJwPTAKd2F2ZV9yPTAuMgp3YXZlX2c9MC44NQp3YXZlX2I9MQp3YXZlX3g9MC41CndhdmVfeT0wLjUKb2JfYT0wCmliX2E9MAptdl9hPTAKcGVyX2ZyYW1lXzE9cmEgPSA2L2ZwczsKcGVyX2ZyYW1lXzI9YmFzc19hdmcgPSBiYXNzX2F2ZyooMS1yYSkgKyByYSpiYXNzOwpwZXJfZnJhbWVfMz12b2wgPSAoYmFzcyttaWQrdHJlYikqMC4zMzM7CnBlcl9mcmFtZV80PXZvbCA9IHZvbCp2b2w7CnBlcl9mcmFtZV81PXpvb20gPSAxLjAwNSArIDAuMDMqdm9sOwpwZXJfZnJhbWVfNj1yb3QgPSAwLjAxICsgYmFzc19hdmcqMC4wNDsKcGVyX2ZyYW1lXzc9YmFzc190aHJlc2ggPSBhYm92ZShiYXNzX2F0dCxiYXNzX3RocmVzaCkqMiArICgxLWFib3ZlKGJhc3NfYXR0LGJhc3NfdGhyZXNoKSkqKChiYXNzX3RocmVzaC0xLjMpKjAuOTYrMS4zKTsKcGVyX2ZyYW1lXzg9YmVhdF9maXJlZCA9IGVxdWFsKGJhc3NfdGhyZXNoLDIpOwpwZXJfZnJhbWVfOT13YXZlX3IgPSB3YXZlX3IgKyAwLjMqYmVhdF9maXJlZCooMS13YXZlX3IpOwo%3D "examples/35-reactive-vortex.milk")

RC-smoothed bass drives rotation speed, squared volume (the first half of the volume-clock pattern) drives zoom, and the adaptive threshold drives a color flash.

The report gives each variable a verdict:

| Verdict      | Meaning                                                                      |
| ------------ | ---------------------------------------------------------------------------- |
| `reactive`   | measurably correlated with audio, which is what you want                       |
| `autonomous` | moves, but on its own clock (`sin(time)`), not audio                         |
| `weak`       | some correlation, but faint                                                  |
| `static`     | never changes, which is right for most variables in a preset |

For `zoom`, `rot`, and `wave_r` in the vortex, you should see `reactive`. The waveform's own deviation (`mainWave.deviation`) reads `reactive` too: the tool puts a number on what you saw in Lesson 1. Adjust the coupling strength and measure again until the verdict says `reactive`. The [contributing guide](https://github.com/zz-plant/stims/blob/main/CONTRIBUTING.md#contributing-presets) asks for this check before a preset is submitted; `bun run lab:visual` adds pixel-level checks, but only for presets already in the catalog.

## Lesson 6 · Harmonic vs. percussive separation

Standard MilkDrop gives you three frequency bands: `bass`, `mid`, and `treb`. They don't tell you _what kind_ of sound is playing. A low synth drone and a kick drum both register as `bass`, and a held chord and a snare both register as `mid`. In a preset that reads only the bands, a long low note keeps the picture shaking and hides the drum hits.

Stims runs Harmonic/Percussive Source Separation (HPSS) on the incoming sound in real time, which splits it into sustained tones and short hits. Preset equations can read both:

| Signal             | What it carries                                                                     |
| ------------------ | ----------------------------------------------------------------------------------- |
| `percussive`       | Transient and broadband spectral energy (drums, plucks, clicks), scaled like `bass` |
| `harmonic`         | Sustained tonal energy (pads, vocals, organ notes), scaled like `bass`              |
| `percussive_low`   | Low-end transients (kick drum thumps, 20–250 Hz)                                    |
| `percussive_mid`   | Mid-range transients (snare cracks, claps, 250–4000 Hz)                             |
| `percussive_high`  | High-frequency transients (hi-hats, cymbals, above 4 kHz)                           |
| `percussive_ratio` | The share of total energy that is percussive (0..1, neutral 0.5 in silence)         |

`bass` stays high as long as a low note sounds. `percussive` peaks when something is struck and drops back even while the note is still ringing.

```text
per_frame_1=ra = 6/fps;
per_frame_2=harm_avg = harm_avg*(1-ra) + ra*harmonic;
// Pulse zoom only on genuine percussive hits
per_frame_3=zoom = 1.008 + percussive*0.04;
// Harmonic energy steers the wave color gently
per_frame_4=wave_r = 0.2 + 0.6*harm_avg;
per_frame_5=wave_g = 0.8 - 0.4*harm_avg;
per_frame_6=wave_b = 0.5 + 0.5*sin(harm_avg*2);
// percussive_ratio detects drum-heavy passages vs ambient breaks
per_frame_7=rot = 0.01 + above(percussive_ratio, 0.65)*0.03*percussive;
```

[**▶ Run the HPSS separation**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBEZW1vbnN0cmF0ZXMgSFBTUyAoaGFybW9uaWMvcGVyY3Vzc2l2ZSBzb3VyY2Ugc2VwYXJhdGlvbikgc2lnbmFsczoKLy8gcGVyY3Vzc2l2ZSBwdW5jaGVzIHpvb20gb24gdHJhbnNpZW50cyBhbmQgZHJ1bXMsIGhhcm1vbmljIHN0ZWVycyB0aGUKLy8gYW1iaWVudCB3YXZlIGNvbG9yLCBhbmQgcGVyY3Vzc2l2ZV9yYXRpbyBzaGlmdHMgcm90YXRpb24gZHVyaW5nIGJyZWFrcy4KZlJhdGluZz01CmZEZWNheT0wLjk2CmZXYXZlQWxwaGE9MS41CmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjgKd2F2ZV9iPTEKd2F2ZV94PTAuNQp3YXZlX3k9MC41Cm9iX2E9MAppYl9hPTAKbXZfYT0wCnBlcl9mcmFtZV8xPXJhID0gNi9mcHM7CnBlcl9mcmFtZV8yPWhhcm1fYXZnID0gaGFybV9hdmcqKDEtcmEpICsgcmEqaGFybW9uaWM7Ci8vIFB1bHNlIHpvb20gb25seSBvbiBnZW51aW5lIHBlcmN1c3NpdmUgaGl0cywgbm90IHN1c3RhaW5lZCBkcm9uZS9iYXNzCnBlcl9mcmFtZV8zPXpvb20gPSAxLjAwOCArIHBlcmN1c3NpdmUqMC4wNDsKLy8gSGFybW9uaWMgZW5lcmd5IHN0ZWVycyB0aGUgd2F2ZSBjb2xvciBnZW50bHkKcGVyX2ZyYW1lXzQ9d2F2ZV9yID0gMC4yICsgMC42Kmhhcm1fYXZnOwpwZXJfZnJhbWVfNT13YXZlX2cgPSAwLjggLSAwLjQqaGFybV9hdmc7CnBlcl9mcmFtZV82PXdhdmVfYiA9IDAuNSArIDAuNSpzaW4oaGFybV9hdmcqMik7Ci8vIHBlcmN1c3NpdmVfcmF0aW8gbWVhc3VyZXMgdHJhbnNpZW50LW5lc3MgKDAuLjEsIDAuNSBpbiBzaWxlbmNlKS4KLy8gV2hlbiBkcnVtcyBkb21pbmF0ZSAoPiAwLjY1KSwgYWRkIGEgc2hhcnAgcm90YXRpb25hbCBudWRnZS4KcGVyX2ZyYW1lXzc9cm90ID0gMC4wMSArIGFib3ZlKHBlcmN1c3NpdmVfcmF0aW8sIDAuNjUpKjAuMDMqcGVyY3Vzc2l2ZTsK "examples/37-percussive-split.milk")

The zoom follows kick and snare hits, the waveform's color follows sustained notes, and drum-heavy passages speed up the twist.

## Lesson 7 · Signals only Stims has

Everything above is standard MilkDrop, portable to Winamp, projectM, and Butterchurn. Stims also tells a preset what the person watching is doing: where the pointer is, how hard it is being dragged, pinch and twist, and a set of key pulses. It passes on device motion too. Every name is in the [reference](/learn/reference/#signals-read-only-inputs), completed and hover-documented in the editor:

| Family  | Names                                                                                             | What it carries                                                    |
| ------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Pointer | `input_x` `input_y` `input_dx` `input_dy` `input_speed` `input_pressed` `input_count`             | position (-1..1), per-frame movement, and whether anything is held |
| Hover   | `hover_active` `hover_x` `hover_y`                                                                | a mouse over the stage that is _not_ pressing                      |
| Force   | `drag_intensity` `drag_angle` `wheel_delta` `wheel_accum`                                         | how hard, which way, and the scroll wheel                          |
| Gesture | `gesture_scale` `gesture_rotation` `gesture_translate_x` `gesture_translate_y`                    | pinch and twist — `=`/`-` and `,`/`.` on a keyboard                |
| Keys    | `action_remix` `action_accent` `action_mode_next` `action_mode_previous` `action_quick_look_1..3` | R, Enter, X, Q/Z, 1/2/3 as pulses that decay over ~220ms           |

The keys reach the preset only while the stage has focus, so click the visuals first. Shift plus an arrow key steers the pointer without a mouse.

**None of the 1,790 presets in the catalog read any of them**, so there are no examples in the catalog to copy from.

[**▶ Run the interactive drift**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBTdGltcy1vbmx5OiB0aGUgcGljdHVyZSBhbnN3ZXJzIHRoZSBwZXJzb24gd2F0Y2hpbmcgaXQuCi8vIERyYWcgdGhlIHN0YWdlIChvciBob2xkIFNoaWZ0IGFuZCBhbiBhcnJvdyBrZXkpIHRvIHB1c2ggdGhlIGRyaWZ0IGFyb3VuZCwKLy8gdHdpc3QgdHdvIGZpbmdlcnMg4oCUIG9yIHByZXNzICwgYW5kIC4g4oCUIHRvIHNwaW4gaXQsIGFuZCBwcmVzcyBSIHRvIHNuYXAKLy8gdGhlIGNvbG91ci4gV2l0aCBubyBoYW5kcyBvbiBpdCwgZXZlcnkgb25lIG9mIHRoZXNlIHJlYWRzIDAgYW5kIHRoZSBwcmVzZXQKLy8gYmVoYXZlcyBsaWtlIGFuIG9yZGluYXJ5IHNsb3cgZHJpZnQsIHdoaWNoIGlzIHRoZSBwb2ludDogaW50ZXJhY3Rpb24gaXMgYQovLyBsYXllciBvbiB0b3Agb2YgYSBwcmVzZXQgdGhhdCBhbHJlYWR5IHdvcmtzLgpmUmF0aW5nPTUKZkRlY2F5PTAuOTgKZldhdmVBbHBoYT0yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTAKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC41NQp3YXZlX2c9MC43NQp3YXZlX2I9MQp3YXZlX3g9MC41CndhdmVfeT0wLjUKb2JfYT0wCmliX2E9MAptdl9hPTAKcGVyX2ZyYW1lXzE9dm9sID0gKGJhc3MrbWlkK3RyZWIpKjAuMzMzOwpwZXJfZnJhbWVfMj16b29tID0gMS4wMTIgKyAwLjAyKnZvbCp2b2w7Ci8vIERyYWcgcHVzaGVzIHRoZSBmaWVsZDogaW5wdXRfZHgvaW5wdXRfZHkgYXJlIHBlci1mcmFtZSBwb2ludGVyIG1vdmVtZW50LAovLyBzbyB0aGlzIGlzIGEgc2hvdmUgcmF0aGVyIHRoYW4gYSBwb3NpdGlvbi4KcGVyX2ZyYW1lXzM9ZHggPSBkeCowLjkgKyBpbnB1dF9keCowLjM1OwpwZXJfZnJhbWVfND1keSA9IGR5KjAuOSAtIGlucHV0X2R5KjAuMzU7Ci8vIFdoZXJlIHRoZSBoYW5kIGlzIGRlY2lkZXMgd2hlcmUgdGhlIHpvb20gcHVsbHMgZnJvbS4gaW5wdXRfeC9pbnB1dF95IGFyZQovLyAtMS4uMSBhY3Jvc3MgdGhlIHN0YWdlLCBhbmQgY3gvY3kgd2FudCAwLi4xLgpwZXJfZnJhbWVfNT1jeCA9IDAuNSArIGlucHV0X3gqMC4yNSppbnB1dF9wcmVzc2VkOwpwZXJfZnJhbWVfNj1jeSA9IDAuNSAtIGlucHV0X3kqMC4yNSppbnB1dF9wcmVzc2VkOwovLyBQaW5jaCBhbmQgdHdpc3QgcmlkZSBvbiB0b3Agb2Ygd2hhdGV2ZXIgdGhlIGF1ZGlvIGlzIGFscmVhZHkgZG9pbmcuCnBlcl9mcmFtZV83PXJvdCA9IDAuMDIgKyBnZXN0dXJlX3JvdGF0aW9uKjAuMjUgKyBiYXNzKjAuMDE7CnBlcl9mcmFtZV84PXdhcnAgPSAwLjIgKyBkcmFnX2ludGVuc2l0eSoxLjU7Ci8vIFIgaXMgYSBwdWxzZSB0aGF0IGRlY2F5cyBvdmVyIH4yMjBtcywgc28gdGhpcyByZWFkcyBhcyBhIHNuYXAsIG5vdCBhIGhvbGQuCnBlcl9mcmFtZV85PXdhdmVfciA9IDAuNTUgKyBhY3Rpb25fcmVtaXgqMC40NTsKcGVyX2ZyYW1lXzEwPXdhdmVfZyA9IDAuNzUgLSBhY3Rpb25fcmVtaXgqMC41Owo%3D "examples/36-interactive-drift.milk")

Drag the stage to push the field, twist to spin it, and press R to change the color. Left alone, it is an ordinary slow drift.

**These are not standard MilkDrop.** A preset that reads them will still compile and run fine elsewhere (unknown identifiers evaluate to 0), but the interactivity disappears without an error. If the preset has to work in other players, keep them behind a variable you can set to zero, or leave them out. The full contract, including the device-motion signals (`motion_x`/`motion_y`/`motion_z`), is in the [signal contract](https://github.com/zz-plant/stims/blob/main/docs/MILKDROP_PRESET_RUNTIME.md).

## What you can now build

To read an audio-driven preset, find the smoothing, see whether it drives a knob or a clock, and look for a threshold if there is a beat effect. Then measure it.

**Next: [Track 4 — Warp fields](/learn/warp-fields/)**, where a knob can have a different value at each point on the screen.
