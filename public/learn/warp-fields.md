---
title: "MilkDrop Per-Pixel Warp Fields — Track 4"
description: "Per-pixel equations in MilkDrop: rad and ang, tunnels, ripples, and other warp fields that change with position across the screen."
url: https://toil.fyi/learn/warp-fields/
source: https://github.com/zz-plant/stims/blob/main/docs/authoring/04-warp-fields.md
license: https://github.com/zz-plant/stims/blob/main/LICENSE
---

# Track 4 — Warp fields

In Tracks 1–3 each knob had one value for the whole screen. `per_pixel` code runs once per mesh point, so the same knobs can have a different value at each point. This is how MilkDrop gets depth, tunnels and ripples out of a flat feedback loop.

## Lesson 1 · One value everywhere

Start with a baseline to compare the next lesson against:

```text
zoom=1.02
```

[**▶ Run uniform zoom**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBTYW1lIHBlcl9mcmFtZSB6b29tIGZvciBldmVyeSBwaXhlbCDigJQgdGhlIHVuaWZvcm0gYmFzZWxpbmUgVHJhY2sgNCBvcGVucwovLyB3aXRoLiBDb21wYXJlIGFnYWluc3QgNDEtcmFkaWFsLXpvb20ubWlsay4KZlJhdGluZz01CmZEZWNheT0wLjk3CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEuMDIKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MAo%3D "examples/40-uniform-zoom.milk")

Every point on the mesh redraws 1.02× larger, center included, so the whole frame expands like one flat sheet.

## Lesson 2 · `rad` — distance from center

`per_pixel` code gets two built-in reads that `per_frame` doesn't: `rad`, each mesh point's distance from the screen center (`0` at dead center, `~1` at the edge), and `ang`, its angle around that center. Neither follows `cx`/`cy`: moving the pivot moves where `zoom` and `rot` act, not where `rad` is measured from. [Pattern 3 from the coding guide](https://github.com/zz-plant/stims/blob/main/docs/MILKDROP_CODING_GUIDE.md#pattern-3-per-pixel-radial-zoom):

```text
per_pixel_1=zoom=(zoom-1)*rad+1;
```

[**▶ Run radial zoom**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBQYXR0ZXJuIDMgZnJvbSB0aGUgY29kaW5nIGd1aWRlOiBwZXJfcGl4ZWwgcmFkaWFsIHpvb20uIHJhZCBpcyBhCi8vIGJ1aWx0LWluIOKAlCBlYWNoIG1lc2ggcG9pbnQncyBkaXN0YW5jZSBmcm9tIGNlbnRlciAoMCBhdCB0aGUgbWlkZGxlLAovLyB%2BMSBhdCB0aGUgZWRnZSkuIEF0IHJhZD0wIHRoaXMgbGluZSByZWR1Y2VzIHRvIHpvb209MSAodW50b3VjaGVkKTsKLy8gYXQgcmFkPTEgaXQncyB0aGUgZnVsbCBwZXJfZnJhbWUgem9vbS4gT25lIGxpbmUsIG9yZ2FuaWMgZGVwdGguCmZSYXRpbmc9NQpmRGVjYXk9MC45NwpmV2F2ZUFscGhhPTEuMgpmV2F2ZVNjYWxlPTEKbldhdmVNb2RlPTAKYldhdmVUaGljaz0xCmJNYXhpbWl6ZVdhdmVDb2xvcj0xCmJUZXhXcmFwPTEKem9vbT0xLjA1CnJvdD0wCmN4PTAuNQpjeT0wLjUKZHg9MApkeT0wCnN4PTEKc3k9MQp3YXJwPTAKd2F2ZV9yPTAuMgp3YXZlX2c9MC44NQp3YXZlX2I9MQp3YXZlX3g9MC41CndhdmVfeT0wLjUKb2JfYT0wCmliX2E9MAptdl9hPTAKcGVyX3BpeGVsXzE9em9vbT0oem9vbS0xKSpyYWQrMTsK "examples/41-radial-zoom.milk")

At `rad=0`, `(zoom-1)*0+1` is `1`, so the center stays put whatever `zoom` is set to. At `rad=1`, `(zoom-1)*1+1` is `zoom`, so the edge gets the full per-frame value. It ramps smoothly in between, and the flat push now looks like a tunnel.

This is the most-copied line in the preset corpus. It is cheap, and it adds depth to any motion you already have.

## Lesson 3 · `ang` — direction from center

With `ang` you can choose the direction of the push as well. [Pattern 4 from the coding guide](https://github.com/zz-plant/stims/blob/main/docs/MILKDROP_CODING_GUIDE.md#pattern-4-radial-pulse-with-rings):

```text
per_pixel_1=dr=0.01+0.02*sin(rad*12+time*0.5);
per_pixel_2=dx=dx+dr*cos(ang)*0.6;
per_pixel_3=dy=dy+dr*sin(-ang)*0.6;
```

[**▶ Run the rings**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBQYXR0ZXJuIDQgZnJvbSB0aGUgY29kaW5nIGd1aWRlOiBjb25jZW50cmljIHJpbmdzIGRyaWZ0aW5nIGlud2FyZC4KLy8gcmFkKjEyIGZpdHMgYWJvdXQgdHdvIHJpbmdzIGJldHdlZW4gdGhlIGNlbnRlciBhbmQgdGhlIGVkZ2UgKDEyIC8gMnBpKTsKLy8gK3RpbWUqMC41IHNsaWRlcyB0aGVtIGlud2FyZCAoLXRpbWUqMC41IHNlbmRzIHRoZW0gb3V0d2FyZCk7IGFuZwovLyAoYnVpbHQtaW4gYW5nbGUgZnJvbSBjZW50ZXIpIHN0ZWVycyBlYWNoIHBpeGVsJ3MgcHVzaCBhbG9uZyBpdHMgb3duCi8vIHJhZGlhbCBkaXJlY3Rpb24gdmlhIGNvcyhhbmcpL3NpbigtYW5nKS4KZlJhdGluZz01CmZEZWNheT0wLjk3CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfcGl4ZWxfMT1kcj0wLjAxKzAuMDIqc2luKHJhZCoxMit0aW1lKjAuNSk7CnBlcl9waXhlbF8yPWR4PWR4K2RyKmNvcyhhbmcpKjAuNjsKcGVyX3BpeGVsXzM9ZHk9ZHkrZHIqc2luKC1hbmcpKjAuNjsK "examples/42-radial-rings.milk")
- `rad*12` — the `12` is a frequency in radians, not a count. Across a `rad` of 0 to 1 it covers 12 ÷ 2π, about two full sine cycles, so about two rings between the center and the edge. Raise it to `40` and count again (about six).
- `time*0.5` inside the same `sin(...)` — slides the ring pattern over time. Because the time term is added, the rings drift _inward_; write `-time*0.5` and they travel outward, like ripples leaving a source.
- `dr` is how far this point is pushed this frame. `cos(ang)` and `sin(-ang)` aim the push along the line from the center through the point, which is why the rings are centered on the screen.

`dx`/`dy` work as they did in Track 2, with a different value at each point.

## Lesson 4 · Bridging per_frame and per_pixel with q-vars

`per_pixel` can read the audio registers directly: Happy Drops in [Track 2](/learn/motion/#lesson-8--dissection-geiss--happy-drops-ryan-geiss) scales its rings by `bass_att` inside `per_pixel_1`. Smoothing is different. An RC filter carries its average from one frame to the next, and `per_frame` runs once a frame, so that is where the average belongs. A q-register hands the result over: written once in `per_frame`, read by every point in `per_pixel`:

```text
per_frame_1=ra=6/fps;
per_frame_2=bass_avg=bass_avg*(1-ra)+ra*bass;
per_frame_3=q8=bass_avg;
per_pixel_1=dr=0.01+0.05*q8*sin(rad*12+time*0.5);
per_pixel_2=dx=dx+dr*cos(ang)*0.6;
per_pixel_3=dy=dy+dr*sin(-ang)*0.6;
```

[**▶ Run the audio-driven rings**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBTYW1lIHJpbmdzLCBidXQgdGhlIGFtcGxpdHVkZSBjb21lcyBmcm9tIHE4IOKAlCBzZXQgb25jZSBpbiBwZXJfZnJhbWUKLy8gZnJvbSBzbW9vdGhlZCB2b2x1bWUsIHRoZW4gcmVhZCBieSBldmVyeSBtZXNoIHBvaW50IGluIHBlcl9waXhlbC4KLy8gVGhpcyBpcyB0aGUgcS12YXIgYnJpZGdlOiBwZXJfZnJhbWUgY2FuJ3Qgc2VlIHBlci1waXhlbCBzdGF0ZSwgYW5kCi8vIHBlcl9waXhlbCBjYW4ndCBzZWUgYWNyb3NzIGZyYW1lcywgc28gcTEtcTMyIGFyZSB0aGUgaGFuZG9mZi4KZlJhdGluZz01CmZEZWNheT0wLjk3CmZXYXZlQWxwaGE9MS4yCmZXYXZlU2NhbGU9MQpuV2F2ZU1vZGU9MApiV2F2ZVRoaWNrPTEKYk1heGltaXplV2F2ZUNvbG9yPTEKYlRleFdyYXA9MQp6b29tPTEKcm90PTAKY3g9MC41CmN5PTAuNQpkeD0wCmR5PTAKc3g9MQpzeT0xCndhcnA9MAp3YXZlX3I9MC4yCndhdmVfZz0wLjg1CndhdmVfYj0xCndhdmVfeD0wLjUKd2F2ZV95PTAuNQpvYl9hPTAKaWJfYT0wCm12X2E9MApwZXJfZnJhbWVfMT1yYT02L2ZwczsKcGVyX2ZyYW1lXzI9YmFzc19hdmc9YmFzc19hdmcqKDEtcmEpK3JhKmJhc3M7CnBlcl9mcmFtZV8zPXE4PWJhc3NfYXZnOwpwZXJfcGl4ZWxfMT1kcj0wLjAxKzAuMDUqcTgqc2luKHJhZCoxMit0aW1lKjAuNSk7CnBlcl9waXhlbF8yPWR4PWR4K2RyKmNvcyhhbmcpKjAuNjsKcGVyX3BpeGVsXzM9ZHk9ZHkrZHIqc2luKC1hbmcpKjAuNjsK "examples/43-audio-rings.milk")

`per_frame` smooths the bass once and stores the result in `q8`. Every mesh point then reads the same `q8`, so the rings get stronger and weaker with the music. The general pattern is to **smooth in per_frame and read the result in per_pixel.** Smoothing at every mesh point would repeat the same work hundreds of times a frame.

## Lesson 5 · Not everything has to be radial

`x` and `y`, each point's raw screen position (`0..1`), let you build a current centered anywhere:

```text
per_pixel_1=nx=x-0.75;
per_pixel_2=ny=y-0.3;
per_pixel_3=nrad=sqrt(nx*nx+ny*ny)+0.001;
per_pixel_4=dx=dx-0.02*ny/nrad;
per_pixel_5=dy=dy+0.02*nx/nrad;
```

[**▶ Run the off-center current**](https://toil.fyi/?tool=editor#code=u1~W3ByZXNldDAwXQovLyBBIHBlci1waXhlbCBjdXJyZW50IHRoYXQgaXNuJ3QgY2VudGVyZWQgb24gY3gvY3k6IGl0IHJlYWRzIHRoZSByYXcKLy8gbWVzaCBjb29yZGluYXRlcyB4LHkgZGlyZWN0bHkgaW5zdGVhZCBvZiByYWQvYW5nLCBzbyB0aGUgImNlbnRlciIgb2YKLy8gdGhlIHN3aXJsIGlzIHdoZXJldmVyIHRoaXMgbGluZSBwdXRzIGl0LCBpbmRlcGVuZGVudCBvZiB0aGUgcm90YXRpb24KLy8gcGl2b3QuCmZSYXRpbmc9NQpmRGVjYXk9MC45NwpmV2F2ZUFscGhhPTEuMgpmV2F2ZVNjYWxlPTEKbldhdmVNb2RlPTAKYldhdmVUaGljaz0xCmJNYXhpbWl6ZVdhdmVDb2xvcj0xCmJUZXhXcmFwPTEKem9vbT0xCnJvdD0wCmN4PTAuNQpjeT0wLjUKZHg9MApkeT0wCnN4PTEKc3k9MQp3YXJwPTAKd2F2ZV9yPTAuMgp3YXZlX2c9MC44NQp3YXZlX2I9MQp3YXZlX3g9MC41CndhdmVfeT0wLjUKb2JfYT0wCmliX2E9MAptdl9hPTAKcGVyX3BpeGVsXzE9bng9eC0wLjc1OwpwZXJfcGl4ZWxfMj1ueT15LTAuMzsKcGVyX3BpeGVsXzM9bnJhZD1zcXJ0KG54Km54K255Km55KSswLjAwMTsKcGVyX3BpeGVsXzQ9ZHg9ZHgtMC4wMipueS9ucmFkOwpwZXJfcGl4ZWxfNT1keT1keSswLjAyKm54L25yYWQ7Cg%3D%3D "examples/44-off-center-current.milk")

`nx`/`ny` move the origin to another point, here `(0.75, 0.3)` in the upper right. It doesn't have to match the `cx`/`cy` pivot. `nrad` is a hand-built distance (the `+0.001` avoids a division by exactly zero at the new center). The `-ny/nrad, nx/nrad` pair is a unit vector turned by 90°. Pushing at right angles to the radius makes a swirl around that point. Presets with a distortion centered somewhere else on the screen usually do it this way.

## What you can now build

Tunnels, ripples, off-center vortices and rings that follow the music all work like the examples in this track. Read `rad`/`ang` (or build your own coordinates from `x`/`y`), turn that into a push, and optionally scale it by a q-var from `per_frame`.

**Next: [Track 5 — Waves and shapes](/learn/waves-and-shapes/)**, where custom waves and shapes, drawn on top of the warped feedback loop, get their own equations.
