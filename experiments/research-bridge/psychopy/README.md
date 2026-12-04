# Stims in PsychoPy (PsychoJS)

This recipe shows a Stims scene inside a PsychoPy Builder experiment that runs
**in the browser**: on Pavlovia, or with Builder's "Pilot in browser". It uses
the same client and flash gate as the jsPsych plugin, through a JS Code
component.

It does not work in desktop PsychoPy (Python). Stims is a web page, and the
Python runtime has no browser to host it in. For a lab-only Python study,
run the jsPsych example instead, or present the stimulus as a recording you
have measured for flashes yourself.

Untested: nobody has yet run this recipe end to end on Pavlovia. Pilot it
before you collect data, and please open an issue with what you find.

## Set up

1. Copy `../stims-bridge.js` into your experiment's folder.
2. Make a flash ratings file for the presets you'll use, in the same folder:

   ```sh
   node ../fetch-flash-ratings.mjs --ids=shifter-curlique,eos-phat-cubetrace-v2
   ```

   Presets without a measured "none" rating are refused, so check its output.
3. In **Experiment Settings > Online**, add both files under **Additional
   resources**.
4. In **Experiment Settings > Input**, turn off **Enable Escape key**. Escape
   is the stop key here, and PsychoJS would otherwise quit the experiment
   with the scene still up.
5. Make a conditions file with a `preset` column (one catalog id per row) and
   a loop over your scene routine.
6. Add a **Code** component to the scene routine, set **Code Type** to `JS`,
   and paste each part of [`stims-routine.js`](stims-routine.js) into the tab
   of the same name. Change the exposure, keys and prompt to suit.

The routine needs no other components and no fixed duration: it ends when the
scene's exposure ends, or at once when the participant presses Escape or the
Stop button.

## What it records

Every field the jsPsych plugin records, as columns prefixed `stims_`:
`stims_status` (`completed`, `stopped` or `not_shown`), `stims_reason`,
`stims_flash_check`, `stims_onset_ms`, `stims_shown_ms`, `stims_responses`
(JSON list of key and rt from onset), `stims_fps_mean`, `stims_backend`,
`stims_telemetry` (JSON) and the rest. See the main
[README](../README.md#data) for the full list.

Response times come from `performance.now()` in the bridge, measured from the
first painted frame of the scene, not from PsychoJS's own clock. Use the
`stims_` columns for timing and ignore the routine's `started` and `stopped`.

## Things to know

- A stopped scene ends the study in this recipe, as the example consent text
  promises. Change the End Routine part if your protocol says otherwise.
- The stage loads from `https://toil.fyi`, which receives the visit and counts
  anonymous usage. Say so in your consent text.
- The scene is silent. The bridge never turns on sound or the microphone.
