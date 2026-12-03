# Native simulation admission records

A native simulation is hand-written GPU code that runs as a peer of a MilkDrop preset ([#1792](https://github.com/zz-plant/stims/issues/1792)). It costs bundle bytes, a second rendering path and a second flash surface, so it is added only when a record here shows that the preset path can't do the job. The records are reviewed like code, and [the tests](../../tests/unit/simulation-admission-records.test.ts) check their shape on every run.

**No native simulation is admitted yet.** Every record below waits on a `.milk` attempt or on a measurement. Measuring needs a computer with a browser, because each figure comes from a real renderer, not from the VM.

## Records

| Record                                                         | Phenomenon               | Status            | Suspected limit |
| -------------------------------------------------------------- | ------------------------ | ----------------- | --------------- |
| [liquid-light-caustics](liquid-light-caustics.md)              | Caustics                 | needs-measurement | scatter         |
| [living-geometry-reaction-diffusion](living-geometry-reaction-diffusion.md) | Reaction-diffusion       | needs-measurement | precision       |
| [harmonic-garden-curves](harmonic-garden-curves.md)            | Lissajous curves         | closed            | none            |
| [thin-film-interference](thin-film-interference.md)            | Thin-film colour         | needs-attempt     | geometry        |
| [particle-field](particle-field.md)                            | Particle fields          | needs-attempt     | agents          |

Metaballs have no record yet. They get one when a reference experience needs them.

## The test

A record admits a simulation only when it shows all five of these:

1. **A named target.** The reference experience and the controls it must expose, each with its range.
2. **A real attempt.** The best `.milk` attempt: preset id, source hash and who tried. At least one attempt must run on the full WebGPU path, since that is the judged backend.
3. **A measured shortfall.** A target property the attempt can't reach, given as a perceptual lab measurement ([PERCEPTUAL_LAB.md](../PERCEPTUAL_LAB.md)) or a frame-cost figure, never as a judgement of looks. The evidence file is committed with the record.
4. **Why it is structural.** Which limit of the preset path causes the shortfall (state, agents, scatter, geometry, precision or cost), and why a better preset wouldn't fix it.
5. **The native cost.** Estimated bundle bytes, frame cost and what WebGL2 shows, so the gain can be weighed against them.

A record that can't show 3 and 4 is closed. That is a useful outcome: it means the preset path is enough, and the record says so, so nobody reopens it without new evidence.

## Format

Each record is `docs/simulations/<name>.md`. It starts with a block of plain `key: value` lines between `---` markers:

| Key             | Values                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------- |
| `phenomenon`    | What is being simulated                                                                  |
| `experience`    | The reference experience it serves, or `none`                                            |
| `status`        | `needs-attempt`, `needs-measurement`, `admitted` or `closed`                             |
| `preset`        | The best attempt's preset id, or `none` while there is no attempt                        |
| `presetHash`    | The attempt's source hash (the FNV-1a hash the trace tools use), or `none`               |
| `webgpuAttempt` | `yes` once the attempt ran on the full WebGPU path, `unverified` or `no` otherwise        |
| `limit`         | `state`, `agents`, `scatter`, `geometry`, `precision`, `cost`, `none` or `unknown`       |
| `evidence`      | Repo path of the committed measurement, or `none`                                        |

Then come six sections, in this order: `## 1. Target`, `## 2. Attempt`, `## 3. Measured shortfall`, `## 4. Why it is structural`, `## 5. Native cost` and `## Decision`. Copy [the template](TEMPLATE.md) to start one.

The tests hold these rules:

- `needs-attempt` has no preset and no evidence.
- `needs-measurement` names a preset whose file exists and whose current source matches `presetHash`, and has no evidence yet.
- `admitted` also needs `webgpuAttempt: yes`, a `limit` other than `none` or `unknown`, and an `evidence` file that exists.
- `closed` says why in its Decision section.
- Whenever a record names a preset, the hash must match the preset as it is now. Editing a preset makes its record stale, and the test fails until someone checks that the record still holds and updates the hash.

## Measuring a record

These steps turn a `needs-measurement` record into `admitted` or `closed`. They need a browser:

1. Run the attempt on both backends and check they agree: `bun run lab:backend-diff`.
2. Measure frame cost on the real loop: `bun run lab:profile -- --preset <id>`, and again with `--renderer webgl`.
3. Capture the attempt at its declared control extremes and characterize the captures with the perceptual lab, then measure the record's named property on them.
4. Commit the evidence next to the record and set `evidence`, `limit` and `status`.

Admission only opens the door. The simulation itself must still pass the flash gate across its whole parameter space, honour Freeze, the motion scale and the brightness ceiling, replay deterministically from a seed, and show a measured gain over its `.milk` attempt on the property the record names. If it shows no gain, it isn't merged.
