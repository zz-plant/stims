import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { readBrowsablePresets } from '../../scripts/preset-catalogs.ts';
import {
  findCostProblems,
  PRESET_FRAME_COST_PATH,
  WEAK_DEVICE_SKIPS_PATH,
} from '../../scripts/preset-lab-cost-ingest.ts';

/**
 * The committed frame costs are measurements, and the list weak devices read
 * is worked out from them. This fails when either was edited by hand or names
 * a preset that left the catalog. The commands that write them are at the top
 * of scripts/preset-lab-cost-ingest.ts.
 */
describe('committed preset frame costs', () => {
  const browsableIds = new Set(readBrowsablePresets().map(({ id }) => id));
  const skipsText = readFileSync(WEAK_DEVICE_SKIPS_PATH, 'utf8');

  test('are valid, name presets in Browse and match the skip list', () => {
    expect(
      findCostProblems(
        readFileSync(PRESET_FRAME_COST_PATH, 'utf8'),
        skipsText,
        browsableIds,
      ),
    ).toEqual([]);
  });

  test('leave a weak device nearly the whole catalog to play from', () => {
    const skips: string[] = JSON.parse(skipsText);
    expect(skips.length).toBeLessThan(browsableIds.size * 0.05);
  });
});
