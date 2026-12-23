import { describe, expect, test } from 'bun:test';
import type { PresetSensoryProfile } from '../../src/js/core/sensory-profile.ts';
import {
  BREATHING_CALM_COLLECTION_TAG,
  isInBreathingCalmSet,
  isInSelectionScope,
} from '../../src/js/milkdrop/runtime/selection-scope.ts';

const measured = (
  flashRiskLevel: PresetSensoryProfile['flashRiskLevel'],
): PresetSensoryProfile =>
  ({
    flashRiskLevel,
    maxTransitionsPerSecondEstimate: 0,
  }) as PresetSensoryProfile;

const slow = (profile?: PresetSensoryProfile) => ({
  tags: [BREATHING_CALM_COLLECTION_TAG, 'collection:hall-of-fame'],
  sensoryProfile: profile,
});

describe('breathing calm set', () => {
  test('takes Slow Patterns presets measured as none or low', () => {
    expect(isInBreathingCalmSet(slow(measured('none')))).toBe(true);
    expect(isInBreathingCalmSet(slow(measured('low')))).toBe(true);
  });

  test('turns away unmeasured, medium and high presets', () => {
    expect(isInBreathingCalmSet(slow())).toBe(false);
    expect(isInBreathingCalmSet(slow(measured('medium')))).toBe(false);
    expect(isInBreathingCalmSet(slow(measured('high')))).toBe(false);
  });

  test('a calm measurement alone does not make a preset slow', () => {
    expect(
      isInBreathingCalmSet({
        tags: ['collection:hall-of-fame'],
        sensoryProfile: measured('none'),
      }),
    ).toBe(false);
  });
});

describe('selection scope', () => {
  const geometric = {
    tags: ['collection:geometric'],
    sensoryProfile: undefined,
  };

  test('with no collection and no session, everything is in scope', () => {
    expect(
      isInSelectionScope(geometric, { collectionTag: null, breathing: false }),
    ).toBe(true);
  });

  test('a collection keeps to its own presets', () => {
    const scope = { collectionTag: 'collection:geometric', breathing: false };
    expect(isInSelectionScope(geometric, scope)).toBe(true);
    expect(isInSelectionScope(slow(measured('none')), scope)).toBe(false);
  });

  test('a breathing session replaces the collection with the calm set', () => {
    const scope = { collectionTag: 'collection:geometric', breathing: true };
    expect(isInSelectionScope(geometric, scope)).toBe(false);
    expect(isInSelectionScope(slow(measured('none')), scope)).toBe(true);
  });
});
