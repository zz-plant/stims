#!/usr/bin/env node
/**
 * Snapshots Stims flash ratings for a study, so the flash gate in the jsPsych
 * plugin and the PsychoJS recipe can run without fetching the catalog from the
 * study page (toil.fyi serves it without CORS headers, so a study hosted
 * elsewhere can't read it).
 *
 *   node fetch-flash-ratings.mjs --ids=shifter-curlique,geiss-casino --out=flash-ratings.json
 *
 * Without --ids it keeps every measured preset. A requested id that is missing
 * or unmeasured is written with flashRiskLevel null, which the gate refuses.
 * Needs Node 18 or later. Reads one public file; sends nothing.
 */
import { writeFile } from 'node:fs/promises';

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/u, '').split('=');
    return [key, rest.join('=')];
  }),
);
const origin = new URL(args.origin || 'https://toil.fyi').origin;
const out = args.out || 'flash-ratings.json';
const ids = args.ids
  ? args.ids.split(',').map((id) => id.trim().toLowerCase()).filter(Boolean)
  : null;

const source = `${origin}/milkdrop-presets/catalog.json`;
const response = await fetch(source);
if (!response.ok) {
  console.error(`Couldn't read ${source}: HTTP ${response.status}`);
  process.exit(1);
}
const catalog = await response.json();
const presets = Array.isArray(catalog) ? catalog : catalog.presets ?? [];
const byId = new Map(presets.map((preset) => [String(preset.id).toLowerCase(), preset]));

const ratings = {};
const pick = (id) => {
  const profile = byId.get(id)?.sensoryProfile;
  ratings[id] = {
    flashRiskLevel: profile?.flashRiskLevel ?? null,
    measuredAt: profile?.measuredAt ?? null,
    maxTransitionsPerSecondEstimate: profile?.maxTransitionsPerSecondEstimate ?? null,
  };
};
if (ids) {
  for (const id of ids) pick(id);
} else {
  for (const [id, preset] of byId) if (preset.sensoryProfile?.flashRiskLevel) pick(id);
}

await writeFile(
  out,
  `${JSON.stringify({ source, fetchedAt: new Date().toISOString(), ratings }, null, 2)}\n`,
);
const unmeasured = Object.entries(ratings).filter(([, r]) => !r.flashRiskLevel).map(([id]) => id);
console.log(`Wrote ${Object.keys(ratings).length} ratings to ${out}.`);
if (unmeasured.length) console.log(`Unmeasured, so the gate will refuse them: ${unmeasured.join(', ')}`);
