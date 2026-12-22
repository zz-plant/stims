---
title: "How MilkDrop Works: Feedback, Pipeline, Decay — Track 1"
description: "How a MilkDrop preset runs: the feedback loop, the per-frame and per-pixel pipeline, and what decay and time do."
url: https://toil.fyi/learn/how-milkdrop-thinks/
source: https://github.com/zz-plant/stims/blob/main/docs/authoring/01-how-milkdrop-thinks.md
license: https://github.com/zz-plant/stims/blob/main/LICENSE
---

# Track 1 — How MilkDrop thinks

A MilkDrop preset is a text file of small equations. The engine runs them every frame, at the runtime's frame rate, and the numbers they produce steer the picture. This track covers the feedback loop those equations run in, and the order they run.

## Lesson 1 · The screen is the memory

Many MilkDrop effects, including tunnels, trails, plasma and smoke, come from one feedback loop:
1. Take the image currently on screen.
2. Redraw it, slightly transformed.
3. Draw this frame's audio waveform on top.
4. Repeat.

Start at the bench: a bright waveform and nothing else. The transform is "do nothing" (`zoom=1`), so old frames sit exactly where they were and slowly fade.

[**▶ Open the bench**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGVzc29uIGJlbmNoOiBhIGJyaWdodCB3YXZlZm9ybSwgbm8gbW90aW9uLCBub3RoaW5nIGhpZGRlbi4KLy8gRXZlcnkgVHJhY2sgMSBhbmQgVHJhY2sgMiBleGFtcGxlIGlzIHRoaXMgZmlsZSB3aXRoIG9uZSBvciB0d28gbGluZXMgY2hhbmdlZC4KZlJhdGluZz01CmZEZWNheT0wLjk4CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MAo%3D "examples/10-bench.milk")

Now change one line:

```text
zoom=1.01
```

[**▶ Run zoom=1.01**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGVzc29uIGJlbmNoOiBhIGJyaWdodCB3YXZlZm9ybSwgbm8gbW90aW9uLCBub3RoaW5nIGhpZGRlbi4KLy8gRXZlcnkgVHJhY2sgMSBhbmQgVHJhY2sgMiBleGFtcGxlIGlzIHRoaXMgZmlsZSB3aXRoIG9uZSBvciB0d28gbGluZXMgY2hhbmdlZC4KZlJhdGluZz01CmZEZWNheT0wLjk4CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEuMDEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MAo%3D "examples/11-feedback-outward.milk")

Each frame, the previous image is redrawn 1% larger. That compounds: at 60 fps, whatever was drawn a second ago is about 80% bigger and still growing. Every waveform the music draws becomes a trail streaming toward you.

Reverse it:

```text
zoom=0.99
```

[**▶ Run zoom=0.99**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGVzc29uIGJlbmNoOiBhIGJyaWdodCB3YXZlZm9ybSwgbm8gbW90aW9uLCBub3RoaW5nIGhpZGRlbi4KLy8gRXZlcnkgVHJhY2sgMSBhbmQgVHJhY2sgMiBleGFtcGxlIGlzIHRoaXMgZmlsZSB3aXRoIG9uZSBvciB0d28gbGluZXMgY2hhbmdlZC4KZlJhdGluZz01CmZEZWNheT0wLjk4CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTAuOTkKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MAo%3D "examples/12-feedback-inward.milk")

Now the trails shrink toward the center.

> **If you know Shadertoy:** a fragment shader there is stateless and computes every frame from `time` and coordinates. MilkDrop computes every frame from the _previous frame_, which is why a single constant produces motion.

**Turn one knob.** In either run link, edit the `zoom` value in the editor (it applies as you type, or at once with `Cmd/Ctrl+Enter`). Find the value where motion is _barely_ perceptible. Most presets stay within a few percent of `1`.

## Lesson 2 · The pipeline

The loop runs in stages, and each section of a preset file belongs to one of them:

```mermaid
flowchart LR
    A[audio in] --> PF[per_frame equations<br/>once per frame]
    PF --> PV[per_pixel equations<br/>once per mesh point]
    PV --> WS[warp shader<br/>supported shader source]
    WS --> DRAW[draw waveform,<br/>custom waves, shapes]
    DRAW --> CS[comp shader<br/>supported shader source]
    CS --> OUT[screen]
    OUT -. becomes next frame's input .-> PF
```

| Stage       | Runs                          | You write it as                 | Typical job                                               |
| ----------- | ----------------------------- | ------------------------------- | --------------------------------------------------------- |
| per-frame   | once per frame                | `per_frame_N=` lines            | Read audio, set the motion/color knobs                    |
| per-pixel   | once per mesh point per frame | `per_pixel_N=` lines            | Vary those knobs across the screen (Track 4)              |
| warp shader | every pixel                   | `[warp_shader]` block           | Distort the previous frame (Track 6)                      |
| draw        | once per frame                | wave/shape settings + equations | Add the new ink: waveform, custom waves, shapes (Track 5) |
| comp shader | every pixel                   | `[comp_shader]` block           | Final color grade of everything (Track 6)                 |

Tracks 1–2 work in the per-frame stage. The `zoom` line in the file is a starting value, and `per_frame` code can overwrite it every frame, as Lesson 4 shows.

## Lesson 3 · `decay` — the fade knob

Before the old image is redrawn, its brightness is multiplied by `decay` (set in the file as `fDecay`). It works like an eraser for old frames.

```text
fDecay=1        // nothing ever fades
```

[**▶ Run decay=1.0**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGVzc29uIGJlbmNoOiBhIGJyaWdodCB3YXZlZm9ybSwgbm8gbW90aW9uLCBub3RoaW5nIGhpZGRlbi4KLy8gRXZlcnkgVHJhY2sgMSBhbmQgVHJhY2sgMiBleGFtcGxlIGlzIHRoaXMgZmlsZSB3aXRoIG9uZSBvciB0d28gbGluZXMgY2hhbmdlZC4KZlJhdGluZz01CmZEZWNheT0xCmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEuMDEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MAo%3D "examples/13-decay-forever.milk")

With `zoom=1.01`, old frames pile up until the screen saturates.

```text
fDecay=0.9      // 10% gone every frame
```

[**▶ Run decay=0.9**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGVzc29uIGJlbmNoOiBhIGJyaWdodCB3YXZlZm9ybSwgbm8gbW90aW9uLCBub3RoaW5nIGhpZGRlbi4KLy8gRXZlcnkgVHJhY2sgMSBhbmQgVHJhY2sgMiBleGFtcGxlIGlzIHRoaXMgZmlsZSB3aXRoIG9uZSBvciB0d28gbGluZXMgY2hhbmdlZC4KZlJhdGluZz01CmZEZWNheT0wLjkKZldhdmVBbHBoYT0xLjIKZldhdmVTY2FsZT0xCm5XYXZlTW9kZT0wCmJXYXZlVGhpY2s9MQpiTWF4aW1pemVXYXZlQ29sb3I9MQpiVGV4V3JhcD0xCnpvb209MS4wMQpyb3Q9MApjeD0wLjUKY3k9MC41CmR4PTAKZHk9MApzeD0xCnN5PTEKd2FycD0wCndhdmVfcj0wLjIKd2F2ZV9nPTAuODUKd2F2ZV9iPTEKd2F2ZV94PTAuNQp3YXZlX3k9MC41Cm9iX2E9MAppYl9hPTAKbXZfYT0wCg%3D%3D "examples/14-decay-short.milk")

Old frames vanish almost at once and leave a short tail behind the waveform.

The useful range is narrow: `0.96–0.995` covers almost everything. The bench uses `0.98`. The motion knobs (`zoom`, `rot`, …) move old frames around, and `decay` sets how long they stay visible. Together they set how long the trails are.

## Lesson 4 · Motion that changes with `time`

So far every frame gets the same transform. `per_frame` equations can vary it. They run once per frame, before anything is drawn, and can overwrite any knob:

```text
per_frame_1=zoom = 1 + 0.02*sin(time*0.8);
```

[**▶ Run the breathing loop**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBUaGUgbGVzc29uIGJlbmNoOiBhIGJyaWdodCB3YXZlZm9ybSwgbm8gbW90aW9uLCBub3RoaW5nIGhpZGRlbi4KLy8gRXZlcnkgVHJhY2sgMSBhbmQgVHJhY2sgMiBleGFtcGxlIGlzIHRoaXMgZmlsZSB3aXRoIG9uZSBvciB0d28gbGluZXMgY2hhbmdlZC4KZlJhdGluZz01CmZEZWNheT0wLjk4CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfZnJhbWVfMT16b29tID0gMSArIDAuMDIqc2luKHRpbWUqMC44KTsK "examples/15-breathing.milk")

`time` is seconds since the preset started. `sin(time*0.8)` swings smoothly between −1 and 1, so `zoom` moves between `0.98` and `1.02`, and the image swells and shrinks about once every eight seconds.

Three timing variables cover nearly everything:

| Variable | What it is                  | Reach for it when                                                                                                                                      |
| -------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `time`   | seconds, fractional         | smooth motion, usually as `sin(time*k)`                                                                                  |
| `frame`  | frames since start, integer | counting and stepping: `frame%40` starts over every 40 frames                                                                                              |
| `fps`    | current frame rate          | correcting speed so the preset runs the same on slow and fast machines, usually with a `(75/fps)` factor on anything accumulated per frame |

Some notes on the expression language, NS-EEL, which comes from Winamp:
- Every statement is an assignment ending in `;`. There are no declarations: assigning to a name creates it.
- Everything is a number. There are no strings or booleans; comparisons like `equal(a,b)` and `above(a,b)` return 1 or 0, and anything within 0.00001 of zero counts as false.
- Names are case-insensitive.

**Turn one knob.** In the breathing loop, change `0.02` (depth of breath), then `0.8` (breathing rate). Then try `zoom = 1 + 0.02*sin(time*0.8) + 0.01*sin(time*1.13);`. Two sines at unrelated frequencies never quite repeat, and the next track uses that for color.

## Summary

- `zoom=1.01` makes trails stream outward because each frame enlarges the one before it.
- A bright flash lingers until `decay` fades it.
- MilkDrop has no trail setting, because the feedback loop leaves trails by itself.
- A `per_frame` line overwrites a knob before the frame is redrawn.

**Next:** [Track 2 — Motion](/learn/motion/) covers the other motion knobs one at a time, then reads a Geiss preset line by line.
