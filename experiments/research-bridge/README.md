# Research bridge

Lets a jsPsych or PsychoPy (PsychoJS) experiment show a Stims scene at set
dials for a set time, record the participant's responses against stimulus
onset, and log the stage's telemetry alongside them. It drives the public
embed at `https://toil.fyi/?embed=true` through the
[embed protocol](../../docs/EMBED.md), so the experiment page stays the
researcher's own and Stims is only the stimulus.

Part of [#1793](https://github.com/zz-plant/stims/issues/1793). For a study
run inside Stims itself, see [research protocols](../../docs/RESEARCH_PROTOCOLS.md).

| File | What it is |
| --- | --- |
| `stims-bridge.js` | The client: one hidden stage per session, the flash gate, and `runStimsTrial`, which runs a presentation from gate to offset. No dependencies. |
| `jspsych-plugin-stims.js` | The jsPsych plugin (jsPsych 7.1 or later, including 8). |
| `psychopy/` | The PsychoJS recipe: Code component tabs for a Builder routine. |
| `fetch-flash-ratings.mjs` | Makes the flash ratings file the gate reads. Node 18 or later. |
| `example/` | A three-scene study with consent and debrief, collecting nothing identifying. |

Untested in a real browser so far: the unit tests drive the bridge against a
fake stage. Pilot a study before collecting data.

## Quick start (jsPsych)

Copy `stims-bridge.js`, `jspsych-plugin-stims.js` and a flash ratings file
next to your experiment, then:

```js
import StimsPlugin, { closeStims, preloadStims } from './jspsych-plugin-stims.js';

const flashRatings = await fetch('./flash-ratings.json').then((r) => r.json());
const jsPsych = initJsPsych({ on_finish: closeStims });

const scene = {
  type: StimsPlugin,
  preset: 'shifter-curlique',
  exposure_ms: 15000,
  choices: [' '],
  prompt: 'Press space whenever you feel absorbed.',
  flash_ratings: flashRatings,
  brightness: 0.8,
};
jsPsych.run([scene]);
```

Call `preloadStims({ brightness: 0.8 })` on an earlier screen, such as
consent, so the first scene doesn't wait for the app to boot. Give it the same
comfort settings as the trials; a trial with different ones starts a new stage.

To try the example, serve this folder (`python3 -m http.server` from here) and
open `/example/`.

## Parameters

| Parameter | Default | Meaning |
| --- | --- | --- |
| `preset` | | Catalog id to show. Give this or `config`. |
| `config` | | An experience configuration token (`x1~…` from a Stims link): a reference scene with its dial values. |
| `fields` | | Preset fields to set before onset, such as `{ zoom: 1.02 }`. Presets only. |
| `exposure_ms` | 10000 | How long the scene stays up, 100 to 120000. |
| `settle_ms` | 750 | Hidden time after loading and before onset. |
| `choices` | `NO_KEYS` | Keys recorded during the scene, or `ALL_KEYS`. |
| `response_ends_trial` | false | End on the first recorded key. |
| `stop_key` | `escape` | Ends the trial at once, marked stopped. Works while loading too. |
| `stop_label` | `Stop` | Label of the always-visible stop button. Empty hides it. |
| `prompt` | | HTML shown under the stage during the scene. |
| `loading_message` | `Loading…` | HTML on the experiment page while the scene loads. |
| `flash_ratings` | | The ratings file from `fetch-flash-ratings.mjs`. |
| `accepted_flash_ratings` | `['none']` | Ratings the gate lets through. |
| `skip_flash_check` | false | Turns the gate off; recorded as skipped. |
| `brightness`, `motion` | | Comfort ceilings, 0 to 1. They can only make the stage calmer. |
| `reduce_flashing` | true | The stage's live flash limiter. |
| `telemetry_interval_ms` | 500 | How often to sample the stage's telemetry. |
| `origin` | `https://toil.fyi` | Where the stage comes from, for a self-hosted Stims. |

## Data

Each trial adds these to jsPsych's data (PsychoJS gets the same with a
`stims_` prefix):

| Column | Meaning |
| --- | --- |
| `status` | `completed`, `stopped` or `not_shown`. |
| `reason` | Why a trial wasn't shown, in plain words. |
| `preset`, `config`, `config_manifest`, `fields`, `fields_applied` | What was asked for, the configuration decoded, and whether the fields took. |
| `flash_check`, `flash_rating` | `passed`, `failed` or `skipped`, and the rating it read. |
| `comfort` | Brightness, motion and flash limiter as set. |
| `exposure_ms`, `onset_ms`, `shown_ms` | Planned exposure, onset from trial start, and how long the scene was actually up. |
| `stopped` | Whether the participant stopped it. |
| `responses`, `response`, `rt` | Every recorded key with its time from onset, and the first one. |
| `telemetry`, `telemetry_missed` | Samples of `{ t, fps, backend, audioEnergy, presetId }` from onset, and polls that got no answer. |
| `fps_mean`, `fps_min`, `backend` | Summary of the samples. |
| `preset_drifted` | True when telemetry showed a different preset than the one asked for. |

Onset is the first frame painted after the stage became visible, read with
`performance.now()`. Response times are measured from it on the experiment
page's clock, not the stage's.

## The flash gate

Nothing is shown unless its catalog entry was measured for flashing and the
rating is in `accepted_flash_ratings`. An unmeasured preset is refused, never
assumed calm. Most of the catalog is unmeasured, and so are the three Stims
reference scenes, so most trials will need presets from the measured set.

The catalog can't be read from another site in the browser, so the ratings
come from a file you make once and ship with the study:

```sh
node fetch-flash-ratings.mjs --ids=shifter-curlique,eos-phat-cubetrace-v2
node fetch-flash-ratings.mjs            # every measured preset
```

It prints any id that has no rating. Refresh the file when you change the
scene list, and keep it with your data so the ratings a study used are on
record.

The gate is in addition to the stage's own limiter, which `reduce_flashing`
keeps on. A configuration token is gated by the scene it names.

## Comfort and stopping

- `brightness` and `motion` only lower the app's levels, and `reduce_flashing`
  only turns the limiter on. Name the brightness ceiling in your consent text.
- The stop key and the Stop button end a trial at once, and the data records
  it as stopped. The example ends the whole study when a participant stops.
- The stage is silent. The bridge never turns on sound or the microphone, and
  the iframe isn't allowed to ask for it.
- The participant can't use the app's own controls (freeze, the dials) during
  a trial; the stage takes no clicks so keys stay with the experiment.

## What toil.fyi receives

Loading the stage is a visit to toil.fyi, and the app counts anonymous usage
from embeds, such as device type, operating system family, renderer, frame
rate and which preset played, with no opt-out from the embed. It never sees the experiment's data: responses and answers stay on the
experiment page. Say so in your consent text, as the example does, or host
Stims yourself and set `origin`.

## Limits

- Autoplay can't be turned off from the embed. If the stage moves to another
  preset mid-trial, `preset_drifted` records it.
- There's no command to stop sound once started, which is one reason the
  bridge never starts it.
- Configuration tokens (`config`) haven't been tried in an embed yet.
- One stage per page. A study that needs two scenes side by side isn't
  covered.
