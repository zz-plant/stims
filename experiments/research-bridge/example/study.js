/**
 * A small example study: three calm Stims scenes for 15 seconds each, a key
 * press whenever the participant notices they're absorbed, and two questions
 * after each scene. It collects no name, email or other identifier, and the
 * answers stay in the browser until the participant chooses to save them.
 *
 * Serve this folder over HTTP (for example `python3 -m http.server` from
 * experiments/research-bridge/) and open /example/.
 */
import StimsPlugin, {
  closeStims,
  preloadStims,
} from '../jspsych-plugin-stims.js';

const ratings = await fetch('./flash-ratings.json').then((response) =>
  response.json(),
);

// Calmer than the app's defaults, and the same for every participant. The
// consent screen names the ceiling.
const COMFORT = { brightness: 0.8, reduce_flashing: true };
const SCENES = [
  'shifter-curlique',
  'eos-phat-cubetrace-v2',
  'rovastar-mosaics-of-ages',
];
const EXPOSURE_MS = 15000;

// Random per run, made here, linked to nothing.
const participant = Math.random().toString(36).slice(2, 10);
let stopped = false;

const jsPsych = initJsPsych({
  on_finish: () => closeStims(),
});
jsPsych.data.addProperties({ participant, study: 'stims-example-v1' });

const consent = {
  type: jsPsychHtmlButtonResponse,
  stimulus: `
    <div class="consent">
      <h2>Watching moving patterns</h2>
      <p>You'll watch three slowly moving patterns, 15 seconds each, with no sound, and answer two short questions after each one. It takes about three minutes.</p>
      <ul>
        <li>Each pattern was measured for flashing and none was found. The stage also runs a live flash limiter, and its brightness is capped at 80%.</li>
        <li>Press <b>Esc</b> or the <b>Stop</b> button at any time to stop. Stopping ends the study, and nothing asks you to go on.</li>
        <li>This page records your answers, when you pressed the space bar, and how smoothly each pattern played. It records no name, email or other detail about you.</li>
        <li>The patterns come from toil.fyi, which receives the visit like any website does and counts anonymous usage, such as device type and frame rate.</li>
        <li>Your answers stay in this browser. At the end you can save them as a file, or close the page to discard them.</li>
      </ul>
      <p>If moving patterns make you uncomfortable, please don't take part.</p>
    </div>`,
  choices: ['I agree to take part', "I don't want to take part"],
  on_load: () => preloadStims(COMFORT),
  on_finish: (data) => {
    if (data.response !== 0) {
      stopped = true;
      closeStims();
    }
  },
};

const instructions = {
  type: jsPsychHtmlButtonResponse,
  stimulus: `
    <div class="consent">
      <p>Each pattern fills the screen for 15 seconds.</p>
      <p>Press the <b>space bar</b> whenever you notice you've become absorbed in it. Press it as often or as rarely as that happens.</p>
    </div>`,
  choices: ['Start'],
};

const scene = {
  type: StimsPlugin,
  preset: jsPsych.timelineVariable('preset'),
  exposure_ms: EXPOSURE_MS,
  choices: [' '],
  prompt: 'Space when absorbed · Esc to stop',
  flash_ratings: ratings,
  ...COMFORT,
  on_finish: (data) => {
    if (data.status !== 'completed') stopped = true;
  },
};

const questions = {
  type: jsPsychSurveyLikert,
  questions: [
    {
      prompt: 'How comfortable was that pattern to watch?',
      labels: ['Very uncomfortable', '', '', '', '', '', 'Very comfortable'],
      name: 'comfort',
      required: false,
    },
    {
      prompt: 'How absorbed were you?',
      labels: ['Not at all', '', '', '', '', '', 'Completely'],
      name: 'absorption',
      required: false,
    },
  ],
  data: { preset: jsPsych.timelineVariable('preset') },
};

// A stop, a refusal or a scene that wasn't shown ends the study: each step
// checks the flag first, so nothing asks the participant to go on.
const unlessStopped = (step) => ({
  timeline: [step],
  conditional_function: () => !stopped,
});

const trials = {
  timeline: [unlessStopped(scene), unlessStopped(questions)],
  timeline_variables: SCENES.map((preset) => ({ preset })),
  randomize_order: true,
};

const debrief = {
  type: jsPsychHtmlButtonResponse,
  stimulus: () => {
    const shown = jsPsych.data.get().filter({ trial_type: 'stims' });
    const completed = shown.filter({ status: 'completed' }).count();
    const notShown = shown.filter({ status: 'not_shown' }).values();
    const lines = [
      `<p>Thank you. You watched ${completed} of ${SCENES.length} patterns.</p>`,
      '<p>The study asked how comfortable and how absorbing each pattern was, to compare patterns that differ in shape and motion.</p>',
    ];
    if (notShown.length) {
      lines.push(
        `<p>${notShown.length} pattern(s) weren't shown: ${notShown.map((d) => d.reason).join(' ')}</p>`,
      );
    }
    lines.push(
      '<p>Save your answers as a file, or close this page to discard them.</p>',
    );
    return `<div class="consent">${lines.join('')}</div>`;
  },
  choices: ['Save my answers', 'Finish without saving'],
  on_finish: (data) => {
    closeStims();
    if (data.response === 0) {
      jsPsych.data
        .get()
        .ignore(['telemetry'])
        .localSave('csv', `stims-example-${participant}.csv`);
      jsPsych.data.get().localSave('json', `stims-example-${participant}.json`);
    }
  },
};

jsPsych.run([consent, unlessStopped(instructions), trials, debrief]);
