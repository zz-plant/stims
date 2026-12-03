# Research protocols

Part of [#1793](https://github.com/zz-plant/stims/issues/1793): the local runner a reviewed study would use to present a [stimulus set](STIMULUS_RECORDS.md) and collect first-person answers. The code is [research-protocol.ts](../src/js/milkdrop/research-protocol.ts) and [research-store.ts](../src/js/milkdrop/research-store.ts), with [protocol tests](../tests/unit/research-protocol.test.ts) and [store tests](../tests/unit/research-store.test.ts).

There is no screen for it yet. This is the state machine and storage a screen will drive, and the rules it keeps.

## A protocol

A protocol names its stimulus set by content id and lists:

- `consent`: what the study is about and what is recorded, in plain words. When any trial won't respond to input, `unresponsiveTrials` must say so.
- `exposureMs`: how long each stimulus plays.
- `questions`: up to six short questions per trial. A scale (5 or 7 points, with words for each end) asked during or after the stimulus, or a pairwise choice asked after a two-stimulus trial.
- `trials`: each names a condition, its stimulus (or two to compare) and who controls it: `self`, `external` (replaying an earlier `self` trial's inputs on the same stimulus, for H3) or `none`. A trial may name a light concurrent task (H6).

Parsing is strict. Unknown fields are refused, so a protocol has no way to set a comfort control, Reduce flashing included.

## The participant leads

- **Nothing before consent.** The consent screen names the brightness ceiling, what is recorded, where it's kept, how to stop and delete, and any trial that ignores input. It promises no benefit. Declining stores nothing.
- **Stop, skip and withdraw work from every screen.** A skipped or stopped trial is kept as skipped or stopped, with whatever was answered, and is never counted as complete. Nothing asks the participant to continue.
- **Withdrawing deletes everything** that participant gave the study, on the device and in memory.
- **Comfort controls always work.** Freeze, the brightness ceiling, the motion scale and Reduce flashing are logged with their time and trial, and nothing refuses them.
- **Time is context.** Each trial records how long the stimulus played; nothing scores it.
- **The debrief** says how many trials were answered and which ones didn't respond to input, including whose inputs an external trial replayed.

A session can't start when the set isn't ready by [the readiness gate](STIMULUS_RECORDS.md#when-a-set-is-ready), or when the set has changed since the protocol was written.

## Storage

Research data lives under its own `stims:research:` keys, one entry per study, at most 1 MiB each and eight studies per device. A full or missing store never stops a session: the data stays in memory for the page and the session reports that it isn't saved to this device. The module imports no telemetry and no agent-mode code, so research data has no path off the device except an export the participant saves.

Participant codes are random per study, made on the device, and linked to nothing else.

## The export

[research-export.ts](../src/js/milkdrop/research-export.ts) builds what the participant may choose to save ([tests](../tests/unit/research-export.test.ts)). It is three files:

- `<protocol>-<participant>.jsonl`: one line for the study, then one per trial (condition, level, who controlled it, status, answers timed from stimulus onset, exposure as context), one per comfort-control event, and one per matched property with its measured value per condition.
- `<set id>.json`: the stimulus set, so a researcher re-renders each stimulus from its record rather than receiving video.
- `stims-study-export-v1.schema.json`: what each line type holds, so analysis doesn't need Stims installed.

The export carries no audio, no frames, no account or device identifiers, and no clock time beyond the day of consent. Environment is two coarse fields, device kind and orientation, each from a fixed list; anything else passed in is dropped. The preview shows each file's text, and the save writes exactly that text as UTF-8.

Delete all removes everything the device holds for a study. An export the participant already saved is theirs.

## Not done yet

- Templates for H1 to H7, run end to end against a scripted participant.
- The screen itself, and wiring comfort controls to the live engine.
