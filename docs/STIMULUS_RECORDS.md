# Stimulus records and stimulus sets

Part of [#1793](https://github.com/zz-plant/stims/issues/1793): the formats a reviewed study would use to say exactly what each participant saw. The code is [stimulus-record.ts](../src/js/milkdrop/stimulus-record.ts) and [its tests](../tests/unit/stimulus-record.test.ts).

## A stimulus record

One JSON record holds everything needed to re-render a stimulus:

| Field       | What it holds                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `manifest`  | The experience manifest ([EXPERIENCE_MANIFESTS.md](EXPERIENCE_MANIFESTS.md)): scene, source revision, seed, control values, modulators and brightness ceiling |
| `toolchain` | Engine and compiler revisions                                                                                                       |
| `audio`     | `none`, a synthetic stimulus spec, or a clip's content hash. Never raw microphone audio                                             |
| `inputs`    | Timestamped control changes (dial, MIDI or key, each naming a declared control) and pointer positions as a share of the stage       |
| `renderer`  | Backend requested and actually used, resolution, device pixel ratio and quality. A WebGPU request that fell back is recorded as WebGL |
| `timing`    | The simulation clock's fixed step and the frame count                                                                               |
| `evidence`  | The perceptual lab's records of the rendered stimulus ([PERCEPTUAL_LAB.md](PERCEPTUAL_LAB.md)), empty while unmeasured              |

Parsing is strict. Unknown fields, inputs out of order or after the stimulus ends, undeclared controls, and evidence measured on another scene, revision or seed are all refused with a plain reason. An unknown format version fails clearly instead of being guessed at.

## A stimulus set

A set lists its records and the design that relates them:

- `manipulated`: the one variable the conditions differ in, in plain words.
- `conditions`: at least two, each with a label, its level of the manipulated variable and the records it presents.
- `matched`: the perceptual dimensions every condition must share, each with an absolute or relative tolerance.
- `ceiling`: the brightness ceiling, which the consent text will show.

Records and sets are content-addressed. The id is a hash of the canonical JSON (keys sorted), so a published set can't change without its id changing.

## When a set is ready

`checkStimulusSetReadiness` is the gate before any protocol may present a set. A set is ready only when:

- every stimulus has a flash audit with the governor off at both 60 and 30 fps, and none is rated high or unknown. Mitigated output never counts as an audit, and an unmeasured stimulus is excluded, never assumed calm;
- every stimulus sets a brightness ceiling at or under the set's ceiling;
- every stimulus is in a condition;
- every matched dimension is measured in every condition, and the condition means differ by no more than its tolerance. A lower bound counts as unmeasured, because it can't be shown to match.

It returns each problem in plain words and the measured value of each matched property per condition, for the export and the debrief.

## Verifying a set

`bun run lab:stimulus-verify` ([script](../scripts/lab-stimulus-verify.ts), [tests](../tests/unit/lab-stimulus-verify.test.ts)) re-renders every record in a set and fails when it no longer reproduces:

```bash
bun run lab:stimulus-verify -- --set set.json --record digests.json   # once, when the set is made
bun run lab:stimulus-verify -- --set set.json --against digests.json  # after any engine, compiler or scene change
```

Each record is stepped through the MilkDrop VM without a browser, as `lab:replay` does, on the backend the record says was used, with its control values, modulators, timed control inputs, audio and fixed step. Per stimulus it reports whether the bundled scene still has the record's source revision and whether every frame's VM state digest matches the recorded one, naming the first frame that differs. For the set it runs the readiness gate above and prints each matched property's mean per condition. Without `--against` it renders each record twice and checks that the two runs agree.

The digests file is separate from the set, keyed by the set's and each record's content id, so the record format is unchanged. A record this command can't re-render (audio from a clip, a synthetic spec it can't read, or pointer input on a scene that reads it) is a failure, not a pass. A synthetic spec is the JSON of a `StimulusSpec` from `core/testing/synthetic-stimulus.ts`. None of the three reference scenes reads audio in its equations, so audio doesn't change their VM state today.

It checks VM state, not pixels. Measuring a rendered stimulus again is `lab:perceptual-capture`.

## Not done yet

- **Authoring**: generating an H1 set whose variants match on motion energy needs real measurements to search against.
- **The protocol runner's screen**: the state machine and storage are in [RESEARCH_PROTOCOLS.md](RESEARCH_PROTOCOLS.md).
