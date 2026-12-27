import {
  readSessionStored,
  removeSessionStored,
  writeSessionStored,
} from '../core/state/browser-storage.ts';

const REQUESTED_PRESET_KEY = 'stims:milkdrop:requested-preset';
export const MILKDROP_PRESET_SELECTION_EVENT = 'stims:milkdrop:select-preset';

type PresetSelectionEventDetail = {
  presetId: string;
};

export function requestMilkdropPresetSelection(presetId: string) {
  const normalizedPresetId = presetId.trim();
  if (!normalizedPresetId) {
    return;
  }

  writeSessionStored(REQUESTED_PRESET_KEY, normalizedPresetId);

  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<PresetSelectionEventDetail>(
      MILKDROP_PRESET_SELECTION_EVENT,
      {
        detail: {
          presetId: normalizedPresetId,
        },
      },
    ),
  );
}

export function consumeRequestedMilkdropPresetSelection() {
  const presetId = readSessionStored(REQUESTED_PRESET_KEY)?.trim();
  if (!presetId) return null;
  removeSessionStored(REQUESTED_PRESET_KEY);
  return presetId;
}
