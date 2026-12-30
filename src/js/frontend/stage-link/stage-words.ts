/**
 * What an AI has written over the picture: a title or a countdown in the
 * middle, a line underneath, and a question with buttons.
 *
 * A module store, like `session.ts`, because the words come from timers and
 * are drawn by React (`StageWords.tsx`). It holds plain strings that passed
 * `parseWords`, and React shows them as text.
 */

export interface StageQuestion {
  question: string;
  choices: string[];
  /** Which one the people watching have pressed; they may change it. */
  picked: number | null;
  /** Answers no longer count. The choice made stays up until the music
   * turns. */
  closed: boolean;
  /** For the bar that runs out: how long it is open. */
  seconds: number;
  onPick: (choice: number) => void;
}

export interface StageWordsState {
  /** `id` changes with every new text, so the same words twice still fade. */
  middle: { id: number; text: string; count: boolean } | null;
  line: { id: number; text: string } | null;
  ask: (StageQuestion & { id: number }) | null;
}

const NOTHING: StageWordsState = { middle: null, line: null, ask: null };

let state: StageWordsState = NOTHING;
let nextId = 1;
const listeners = new Set<() => void>();

function publish(patch: Partial<StageWordsState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeStageWords(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getStageWords = (): StageWordsState => state;

/** Puts words up and returns what takes these, and only these, down. */
export function showWords(
  style: 'title' | 'line' | 'count',
  text: string,
): () => void {
  const id = nextId++;
  if (style === 'line') {
    publish({ line: { id, text } });
    return () => {
      if (state.line?.id === id) publish({ line: null });
    };
  }
  publish({ middle: { id, text, count: style === 'count' } });
  return () => {
    if (state.middle?.id === id) publish({ middle: null });
  };
}

export function askStage(question: Omit<StageQuestion, 'picked' | 'closed'>) {
  publish({ ask: { ...question, id: nextId++, picked: null, closed: false } });
}

export function pickChoice(choice: number): void {
  const { ask } = state;
  if (!ask || ask.closed || choice < 0 || choice >= ask.choices.length) return;
  publish({ ask: { ...ask, picked: choice } });
  ask.onPick(choice);
}

/** Time is up. `choice` is what happens, whether or not anyone pressed. */
export function closeQuestion(choice: number): void {
  if (state.ask) {
    publish({ ask: { ...state.ask, picked: choice, closed: true } });
  }
}

export function clearQuestion(): void {
  if (state.ask) publish({ ask: null });
}

export function clearStageWords(): void {
  if (state !== NOTHING) {
    state = NOTHING;
    for (const listener of listeners) listener();
  }
}
