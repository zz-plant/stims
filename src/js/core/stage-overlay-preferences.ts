/**
 * Stage overlay preference store.
 *
 * Two on-canvas overlays — the Strudel live-coding lab and the debug HUD —
 * were only reachable through URL flags (`?strudel=1`, `?debug=hud`/`?stats=1`),
 * so a visitor had to know the flag existed before they could ever turn the
 * surface on. This store is the Settings-side control for both, persisting the
 * choice the same way the theme store does and notifying subscribers so the
 * overlays mount/unmount without a reload.
 *
 * The HUD reuses the existing `stims:debug:hud` key ('1'/'0') so the retired
 * `?stats=1` spelling and this toggle share one persisted switch. The Strudel
 * lab has no prior persistence (it was a pure prototype flag), so it gets its
 * own key.
 *
 * The preset title card is the one overlay that defaults on: it is how a
 * viewer learns what they are looking at. It is still a switch because a
 * performer projecting to a room may want the stage free of any text; a
 * stored '0' is the only way it reads as off.
 */
import { readStored, writeStored } from './state/browser-storage.ts';

export type StageOverlayPreferences = {
  strudelLab: boolean;
  debugHud: boolean;
  presetTitleCard: boolean;
};

type StageOverlaySubscriber = (preference: StageOverlayPreferences) => void;

const STRUDEL_KEY = 'stims:overlay:strudel';
export const DEBUG_HUD_KEY = 'stims:debug:hud';
const TITLE_CARD_KEY = 'stims:overlay:title-card';

const subscribers = new Set<StageOverlaySubscriber>();
let activePreference: StageOverlayPreferences | null = null;

function readFromStorage(): StageOverlayPreferences {
  const isOn = (value: string | null) => value === '1' || value === 'true';
  const isOff = (value: string | null) => value === '0' || value === 'false';
  return {
    strudelLab: isOn(readStored(STRUDEL_KEY)),
    debugHud: isOn(readStored(DEBUG_HUD_KEY)),
    presetTitleCard: !isOff(readStored(TITLE_CARD_KEY)),
  };
}

function persistToStorage(preference: StageOverlayPreferences) {
  writeStored(STRUDEL_KEY, preference.strudelLab ? '1' : '0');
  writeStored(DEBUG_HUD_KEY, preference.debugHud ? '1' : '0');
  writeStored(TITLE_CARD_KEY, preference.presetTitleCard ? '1' : '0');
}

export function getStageOverlayPreference(): StageOverlayPreferences {
  if (!activePreference) {
    activePreference = readFromStorage();
  }
  return activePreference;
}

export function setStageOverlayPreference(
  update: Partial<StageOverlayPreferences>,
) {
  const current = getStageOverlayPreference();
  const next = {
    ...current,
    ...update,
    strudelLab: update.strudelLab ?? current.strudelLab,
    debugHud: update.debugHud ?? current.debugHud,
    presetTitleCard: update.presetTitleCard ?? current.presetTitleCard,
  };
  activePreference = next;
  persistToStorage(next);
  subscribers.forEach((subscriber) => subscriber(next));
  return next;
}

export function subscribeToStageOverlayPreference(
  subscriber: StageOverlaySubscriber,
) {
  subscribers.add(subscriber);
  if (activePreference) {
    subscriber(activePreference);
  }
  return () => {
    subscribers.delete(subscriber);
  };
}

export function resetStageOverlayPreferenceState() {
  activePreference = null;
  subscribers.clear();
}
