// PsychoJS code for a Builder routine that shows one Stims scene.
// Paste each part into the matching tab of a Code component whose Code Type
// is "JS". See README.md in this folder for the full recipe.
//
// Shared values live on `window` so every tab can see them, and nothing uses
// top-level `await`, so the code doesn't depend on how PsychoJS wraps a tab.

// ---- Begin Experiment ------------------------------------------------------
// stims-bridge.js and flash-ratings.json sit next to the experiment and are
// listed under Experiment Settings > Online > Additional resources.
window.stimsComfort = { brightness: 0.8, reduceFlashing: true };
window.stimsReady = Promise.all([
  import('./stims-bridge.js'),
  fetch('flash-ratings.json').then((response) => response.json()),
]).then(([bridge, flashRatings]) => {
  // Boot the stage now so the first trial doesn't wait for it.
  bridge.getSharedStage(window.stimsComfort);
  return { bridge, flashRatings };
});

// ---- Begin Routine ---------------------------------------------------------
// `preset` comes from the loop's conditions file (a column named preset).
psychoJS.eventManager.clearEvents();
window.stimsRun = null;
window.stimsStopAsked = false;
window.stimsFailure = null;
window.stimsReady
  .then(({ bridge, flashRatings }) => {
    window.stimsRun = bridge.runStimsTrial({
      ...window.stimsComfort,
      preset: preset,
      exposureMs: 15000,
      flashRatings: flashRatings,
      prompt: 'Press space whenever you feel absorbed.',
    });
    if (window.stimsStopAsked) window.stimsRun.stop();
  })
  .catch((error) => {
    window.stimsFailure = String(error);
  });

// ---- Each Frame ------------------------------------------------------------
for (const key of psychoJS.eventManager.getKeys({
  keyList: ['space', 'escape'],
})) {
  if (key === 'escape') {
    window.stimsStopAsked = true;
    window.stimsRun?.stop();
  } else {
    window.stimsRun?.record(key);
  }
}
if (window.stimsFailure || window.stimsRun?.ended) {
  continueRoutine = false;
}

// ---- End Routine -----------------------------------------------------------
if (window.stimsRun && !window.stimsRun.ended) {
  // Something else ended the routine; take the scene down at once.
  window.stimsRun.stop();
}
const stimsData = window.stimsRun
  ? window.stimsRun.data
  : {
      status: 'not_shown',
      reason: window.stimsFailure ?? 'The bridge did not load.',
    };
for (const [name, value] of Object.entries(stimsData)) {
  psychoJS.experiment.addData(
    `stims_${name}`,
    value !== null && typeof value === 'object' ? JSON.stringify(value) : value,
  );
}
if (stimsData.status === 'stopped' || window.stimsStopAsked) {
  // Stopping ends the study, as the consent screen promised.
  window.stimsReady
    .then(({ bridge }) => bridge.closeSharedStage())
    .catch(() => {});
  psychoJS.quit({
    message: 'You stopped the study. Thank you for taking part.',
  });
}

// ---- End Experiment --------------------------------------------------------
window.stimsReady
  .then(({ bridge }) => bridge.closeSharedStage())
  .catch(() => {});
