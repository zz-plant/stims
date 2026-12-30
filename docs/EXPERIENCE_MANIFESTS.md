# Experience manifests

An experience manifest is a portable session configuration for a [reference experience](REFERENCE_EXPERIENCES.md): which scene, which revision of its source, which driver and seed, the chosen control values and a few slow modulators. It is a new, separate format for issue [#1790](https://github.com/zz-plant/stims/issues/1790). It never changes MilkDrop's `.milk` syntax, and the scene itself stays a plain `.milk` file that any MilkDrop engine can read.

The format lives in [experience-manifest.ts](../src/js/milkdrop/experience-manifest.ts), its evaluation in [experience-modulation.ts](../src/js/milkdrop/experience-modulation.ts), saved configurations in [experience-configurations.ts](../src/js/frontend/engine/experience-configurations.ts) and playback on a running session in [experience-configuration-player.ts](../src/js/frontend/engine/experience-configuration-player.ts).

## Four separate things

- **The source program:** the bundled `.milk`, named by id and by a content hash of its text (`revision`). Line endings are normalised before hashing.
- **The experience definition:** the controls the scene declares, with labels, units, bounds and curves.
- **The session configuration:** the manifest.
- **Personal ceilings:** the viewer's own comfort settings (brightness ceiling, reduce flashing, motion scale). They stay on the viewer's device in the accessibility preferences and are never written into a manifest.

## Format version 1

```json
{
  "version": 1,
  "id": "evening-garden",
  "title": "Evening garden",
  "renderer": "milkdrop",
  "source": { "id": "stims-harmonic-garden", "revision": "fnv1a64-…" },
  "driver": "autonomous",
  "seed": 8421,
  "parameters": { "speed": 0.2, "detail": 3, "hue": 0.4 },
  "modulators": [
    {
      "target": "drift",
      "source": { "kind": "lfo", "shape": "sine", "hz": 0.032, "phase": 0 },
      "depth": 0.04
    }
  ],
  "constraints": { "maxBrightness": 0.6, "reduceFlashing": true }
}
```

| Field         | Meaning                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `version`     | Always 1. Any other version is refused with a message that names it.                                                             |
| `id`          | 1 to 64 lowercase letters, digits and hyphens.                                                                                   |
| `title`       | Optional, at most 100 characters.                                                                                                |
| `source`      | A bundled reference experience and the content hash of the source it was made with.                                              |
| `driver`      | `autonomous`, `touch` or `still`. Never `audio`.                                                                                 |
| `seed`        | A whole number from 0 to 4294967295. It seeds the simulation clock and the `drift` shape.                                        |
| `parameters`  | Values for declared controls, inside each control's bounds. Integer controls take whole steps. Missing ones keep their defaults. |
| `modulators`  | At most 8 slow oscillators on declared controls.                                                                                 |
| `constraints` | Ceilings that can only tighten the viewer's own.                                                                                 |

Links carry a manifest as `x1~` followed by its compressed canonical JSON in URL-safe base64. Manifest JSON is capped at 4096 bytes, and a token is checked against that limit before it is inflated, so a high-ratio payload can't expand in memory.

## Validation

A manifest arrives from links and files, so parsing is strict and every rejection gives a plain reason:

- Unknown fields, unknown scenes, malformed revisions, undeclared controls and values outside a control's bounds are refused, not dropped.
- Modulators target declared controls by name. There is no way to name code, a shader variable or an undeclared preset variable.
- Only smooth shapes are allowed: `sine`, `triangle` and `drift` (an irregular seeded wave). Saw and square are refused because a jump in a scene parameter reads as a cut.
- Rates are 0.001 to 0.5 cycles per second, far below the 3 Hz flash band. Depth is at most the control's whole range.
- Controls that move in whole steps (symmetry, ratios, density) can't be modulated, because each step would be a cut.
- Physiological sources are refused outright: body signals never drive a shared configuration. Audio sources are not part of version 1.

## Modulation

Each frame, every declared control is

```
clamp(value + Σ depth × shape(phase + hz × time))
```

where `time` is the session's simulation clock. This is the same base-plus-bounded-offsets rule as the live modulation engine, but as a pure function of simulation time, so:

- pausing the clock freezes every modulator, and resuming carries on without catching up;
- two runs of the same manifest produce the same values frame for frame;
- nothing is left running after a session stops or the page remounts, because there is nothing to stop.

Changing a modulator's rate rebases its starting phase so the current value doesn't jump.

## Ceilings

Ceilings apply last, after every parameter and modulator. A manifest's `maxBrightness` can lower the viewer's brightness ceiling but never raise it, and its `reduceFlashing` can turn that setting on but never off. Brightness is the scene's declared brightness control. With reduce flashing on, no modulator may move it.

If a ceiling is lower than a scene can go, the evaluator reports it rather than implying the ceiling holds.

These ceilings are on top of the app's own: the stage brightness ceiling and the live flash governor still apply to the rendered output. Neither the governor nor these ceilings is a guarantee; the reference scenes are [measured only in software](REFERENCE_EXPERIENCES.md#flash-contrast-and-motion).

## Initial state, not a captured frame

A manifest restores the declared initial state: the same source revision, control values, seed and modulator phases at time zero. It is not a snapshot of a running simulation. A feedback scene such as Living Geometry keeps its pattern in the frame buffer, which no manifest carries, so a restored configuration starts the same way rather than resuming the same frame.

When the scene available here has a different revision, or is missing, restoring says so instead of running the configuration on different code.

## Saved configurations

Named configurations are saved on the device under one bounded list, like named preset sets. A viewer can save, restore, share and delete them. Only manifests are stored: no comfort settings, viewing history, physiological data or anything inferred about the viewer.

## In a session

A configuration opens in a session without sound, from a link or from the saved list:

- **Links:** `?preset=<scene>&driver=<driver>&config=x1~…`. The link opens a stationary preview with the configuration's driver and seed; motion still waits for Start, as with any session link. A link with only `config` opens its scene. Copy link writes a clean address with just those three parameters, so the sender's comfort settings, room, video and anything else in their address bar never travel. Old links without `config` read and round-trip exactly as before.
- **Waiting for the scene:** a configuration waits until its scene is on stage, then checks the bundled source against its revision. A different revision, or a scene that isn't available, is refused with a message saying so, and nothing is applied. The check uses the bundled `.milk`, not an editor draft.
- **The clock:** every declared control is written into the running scene each time the session clock advances, a frame or a held Step, and at no other time. A paused, previewing or stopped session does no modulation work. Stopping the session, audio taking over, moving to another preset or remounting the stage ends the configuration; nothing keeps running.
- **Saving and restoring:** Save settings stores what the stage shows on this device: the playing configuration, or the scene's current control values with no modulators, under the session's driver and seed. Restore opens a fresh preview with the saved seed. An edited draft of that scene is overwritten, because the configuration was saved against the shipped scene and the draft would otherwise run under its name. Delete asks for a second press, then removes the chosen entry from this device and leaves the stage as it is.
- **Comfort:** the viewer's reduce flashing setting applies as soon as it changes, and holds the brightness control steady whatever the configuration says.

## Not done yet

- A routing panel for adding and editing modulators in the app. Today modulators come from a link or a saved configuration.
- Keyboard and touch QA, mobile performance and cross-backend checks in a real browser. The checks above run in unit tests; no browser was available to run them on hardware.
