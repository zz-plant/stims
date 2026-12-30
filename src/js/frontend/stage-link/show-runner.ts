/**
 * Performs a planned show on this tab, start to end, without asking its AI
 * anything.
 *
 * Sections follow one another on the audio clock, so the picture and the
 * words turn with the music. The next section is settled a few seconds ahead,
 * because its notes have to be with the audio clock before they are due; that
 * is also when a question closes.
 *
 * The visitor comes first at every step. Pause and Disconnect stop it at
 * once. If they choose a preset or a sound of their own, the show leaves that
 * to them from then on and carries on with the rest.
 */
import type {
  GlideMove,
  ShowReport,
  StageShow,
} from '../../core/stage-link/protocol.ts';
import { MAX_PICKS } from '../../core/stage-link/protocol.ts';
import { SHOW_LIMITS, type ShowEnding } from '../../core/stage-link/show.ts';
import type { MusicPlayer } from './music-player.ts';
import {
  askStage,
  clearQuestion,
  clearStageWords,
  closeQuestion,
  showWords,
} from './stage-words.ts';

export interface ShowDeps {
  player: Pick<MusicPlayer, 'now' | 'nextStart' | 'playSection' | 'stop'>;
  /** False once the visitor has picked another sound source. */
  ownsSound: () => boolean;
  isPaused: () => boolean;
  /** Resolves with how it went; `taken` when the visitor keeps the picture. */
  showPreset: (id: string) => Promise<'shown' | 'already' | 'failed' | 'taken'>;
  move: (move: GlideMove) => void;
  /** Controls back to the preset's own values. */
  settle: () => void;
  onChange: () => void;
  /** Seconds, for a show without music of its own. */
  clock?: () => number;
  every?: (step: () => void, ms: number) => () => void;
}

const TICK_MS = 100;
/** Enough for the player's horizon and for a throttled timer. */
export const DECIDE_SECONDS = 3;
/** The last chord, before the stage is cleared. */
const CURTAIN_SECONDS = 3;
/** Until switches have been timed on this device. */
const FIRST_LEAD_SECONDS = 0.5;
const MAX_LEAD_SECONDS = 1.5;

interface Cue {
  at: number;
  run: () => void;
}

const everyInterval = (step: () => void, ms: number) => {
  const timer = setInterval(step, ms);
  return () => clearInterval(timer);
};

export class ShowRunner {
  private show: StageShow | null = null;
  private pending: StageShow | null = null;
  private last: StageShow | null = null;
  private state: ShowReport['state'] = 'finished';
  private index = 0;
  private startsAt = 0;
  private endsAt = 0;
  private playedSeconds = 0;
  private cues: Cue[] = [];
  /** What follows, once it is settled. `null` inside means the end. */
  private following: { show: StageShow; index: number } | null | undefined;
  private choice: number | null = null;
  private picks: ShowReport['picks'] = [];
  private presetAhead = false;
  private handsOff = new Set<ShowReport['handsOff'][number]>();
  private ownedSound = false;
  /** Time is the audio clock's, not the wall's. */
  private onAudio = false;
  private lead = FIRST_LEAD_SECONDS;
  private stopTimer: (() => void) | null = null;
  private curtainAt: number | null = null;
  /** Counts starts, so something finishing late can tell it is late. */
  private run = 0;

  constructor(private readonly deps: ShowDeps) {}

  get active(): boolean {
    return this.show !== null;
  }

  get lastHasMusic(): boolean {
    return this.last?.music ?? false;
  }

  title(): string | null {
    return (this.show ?? this.last)?.title ?? null;
  }

  /** Starts a show, or lines it up behind the one that is on. Returns the
   * seconds until it begins; null when it waits. See `canFollow`. */
  start(show: StageShow, when: 'now' | 'after'): number | null {
    if (when === 'after' && this.show && this.curtainAt === null) {
      // One already settled on the end has to hear about it.
      if (this.following === null) this.following = undefined;
      this.pending = show;
      return null;
    }
    // Before the start is worked out: the two clocks count from different
    // zeros.
    this.onAudio = show.music;
    const startsAt = this.nextStart(show);
    if (this.show?.music && !show.music) this.deps.player.stop();
    this.leaveSection();
    this.show = show;
    this.pending = null;
    this.last = show;
    this.state = 'playing';
    this.picks = [];
    this.playedSeconds = 0;
    this.handsOff.clear();
    this.ownedSound = false;
    this.curtainAt = null;
    this.run += 1;
    this.stopTimer ??= (this.deps.every ?? everyInterval)(
      () => this.tick(),
      TICK_MS,
    );
    this.prepare(0, startsAt, 'none');
    this.enter(0, startsAt);
    this.deps.onChange();
    return Math.max(0, startsAt - this.now());
  }

  /** The visitor's own press of "Play it again". */
  replay(): boolean {
    if (!this.last) return false;
    this.start(this.last, 'now');
    return true;
  }

  /** Ends it here. The music's fade belongs to whoever is stopping. */
  stop(): void {
    if (!this.show) return;
    this.end('stopped');
  }

  /** Forgets the last show too: its AI is gone. */
  forget(): void {
    this.stop();
    this.last = null;
    this.picks = [];
  }

  /** The visitor chose a preset themselves. */
  pictureTaken(): void {
    if (this.show) this.handsOff.add('picture');
  }

  report(): ShowReport | null {
    const show = this.show ?? this.last;
    if (!show) return null;
    return {
      state: this.state,
      section: this.index + 1,
      sections: show.sections.length,
      secondsLeft: this.show ? this.secondsLeft(this.show) : 0,
      another: this.pending !== null,
      picks: this.picks.slice(-MAX_PICKS),
      handsOff: [...this.handsOff],
    };
  }

  private now(): number {
    return this.onAudio ? this.deps.player.now() : this.wall();
  }

  private wall(): number {
    return this.deps.clock?.() ?? performance.now() / 1000;
  }

  /** Only a show with music may be lined up behind one with music; the other
   * way round there would be no bar to start it on. */
  canFollow(show: StageShow): boolean {
    return this.show !== null && (this.onAudio || !show.music);
  }

  private nextStart(show: StageShow): number {
    return show.music ? this.deps.player.nextStart() : this.now() + 0.1;
  }

  private secondsLeft(show: StageShow): number {
    let left = Math.max(0, this.endsAt - Math.max(this.now(), this.startsAt));
    const seen = new Set<number>([this.index]);
    let next = this.follower(show);
    while (next !== null && !seen.has(next)) {
      seen.add(next);
      const section = show.sections[next];
      if (!section) break;
      left += section.seconds;
      next = section.next;
    }
    return left;
  }

  /** The section the choice made so far leads to. */
  private follower(show: StageShow): number | null {
    const section = show.sections[this.index];
    if (!section) return null;
    return section.ask
      ? (section.ask.choices[this.choice ?? 0]?.next ?? null)
      : section.next;
  }

  tick(): void {
    const { show } = this;
    if (!show) return;
    if (this.deps.isPaused()) {
      if (this.state !== 'held') this.hold();
      return;
    }
    if (this.state === 'held') {
      this.carryOn(show);
      return;
    }
    if (show.music) this.checkSound();
    const now = this.now();
    while (this.cues[0] && this.cues[0].at <= now) this.cues.shift()?.run();
    if (this.curtainAt !== null) {
      if (now >= this.curtainAt) this.end('finished');
      return;
    }
    if (this.following === undefined && now >= this.endsAt - DECIDE_SECONDS) {
      this.settleNext(show, now);
    }
    const next = this.following;
    if (next && !this.presetAhead && now >= this.endsAt - this.lead) {
      this.presetAhead = true;
      this.changePreset(next.show, next.index);
    }
    if (now < this.endsAt) return;
    if (next) {
      if (next.show !== show) {
        this.show = next.show;
        this.last = next.show;
        this.pending = null;
        this.picks = [];
        this.playedSeconds = 0;
      }
      this.enter(next.index, this.endsAt);
      if (next.show !== show) this.deps.onChange();
    } else {
      this.leaveSection();
      this.curtainAt = this.endsAt + CURTAIN_SECONDS;
    }
  }

  private checkSound(): void {
    if (this.deps.ownsSound()) this.ownedSound = true;
    else if (this.ownedSound && !this.handsOff.has('music')) {
      this.handsOff.add('music');
      this.deps.player.stop();
    }
  }

  /** Closes the question and hands the next section to the audio clock. */
  private settleNext(show: StageShow, now: number): void {
    const section = show.sections[this.index];
    if (section?.ask) {
      const choice = this.choice ?? 0;
      this.picks.push({
        section: this.index + 1,
        choice: this.choice === null ? 0 : this.choice + 1,
      });
      closeQuestion(choice);
    }
    const next = this.follower(show);
    const tooLong =
      this.playedSeconds + (section?.seconds ?? 0) >= SHOW_LIMITS.playedSeconds;
    if (next !== null && !tooLong) this.following = { show, index: next };
    else {
      this.following = this.pending ? { show: this.pending, index: 0 } : null;
    }
    if (this.following) {
      // A timer held back in the background can make this late.
      this.endsAt = Math.max(this.endsAt, now + 0.1);
      this.prepare(
        this.following.index,
        this.endsAt,
        section?.ending ?? 'none',
        this.following.show,
      );
    }
  }

  /** The music of a section, ahead of time. */
  private prepare(
    index: number,
    startsAt: number,
    arrival: ShowEnding,
    show = this.show,
  ): void {
    const section = show?.sections[index];
    if (!show?.music || !section || this.handsOff.has('music')) return;
    this.deps.player.playSection(
      {
        tempo: section.tempo,
        bars: section.bars,
        parts: section.parts,
        filter: section.filter,
        volume: section.volume,
        ending: section.ending,
        arrival,
        pump: show.pump,
        swing: show.swing,
      },
      startsAt,
    );
  }

  /** A section begins: its words, its question and its movement. */
  private enter(index: number, startsAt: number): void {
    const section = this.show?.sections[index];
    if (!section) return;
    const { presetAhead } = this;
    this.leaveSection();
    this.playedSeconds += section.seconds;
    this.index = index;
    this.startsAt = startsAt;
    this.endsAt = startsAt + section.seconds;
    this.following = undefined;
    this.choice = null;
    this.presetAhead = false;

    if (!presetAhead) {
      this.cues.push({
        at: startsAt - this.lead,
        run: () => this.changePreset(this.show, index),
      });
    }
    for (const words of section.words) {
      const from = startsAt + words.at;
      if (words.style === 'count') {
        // Each number replaces the one before, so only the last is taken
        // down; clearing them all would blink between beats.
        for (let left = words.from; left > 1; left -= 1) {
          this.cues.push({
            at: from + (words.from - left) * words.every,
            run: () => showWords('count', String(left)),
          });
        }
        this.cueWords(
          from + (words.from - 1) * words.every,
          words.every,
          'count',
          '1',
        );
      } else this.cueWords(from, words.seconds, words.style, words.text);
    }
    const { ask } = section;
    if (ask) {
      this.cues.push({
        at: startsAt,
        run: () =>
          askStage({
            question: ask.question,
            choices: ask.choices.map(({ label }) => label),
            seconds: Math.max(1, this.endsAt - DECIDE_SECONDS - this.now()),
            onPick: (choice) => {
              this.choice = choice;
            },
          }),
      });
    }
    this.cues.sort((a, b) => a.at - b.at);
  }

  private cueWords(
    at: number,
    seconds: number,
    style: 'title' | 'line' | 'count',
    text: string,
  ): void {
    let hide = () => {};
    this.cues.push(
      {
        at,
        run: () => {
          hide = showWords(style, text);
        },
      },
      { at: at + seconds - 0.01, run: () => hide() },
    );
  }

  /** The preset, and then the movement, which belongs to it. */
  private changePreset(show: StageShow | null, index: number): void {
    const section = show?.sections[index];
    if (!section || this.handsOff.has('picture')) return;
    const { presetId, move } = section;
    const { run } = this;
    if (presetId === null) {
      if (move) this.deps.move(move);
      return;
    }
    const asked = this.wall();
    void this.deps.showPreset(presetId).then((outcome) => {
      if (outcome === 'taken') this.handsOff.add('picture');
      if (outcome === 'shown') {
        const took = this.wall() - asked;
        this.lead = Math.min(
          MAX_LEAD_SECONDS,
          Math.max(0.1, (this.lead + took) / 2),
        );
      }
      // The visitor may have stopped it while the preset was loading.
      if (run === this.run && this.state === 'playing' && move) {
        if (outcome !== 'taken') this.deps.move(move);
      }
    });
  }

  private leaveSection(): void {
    this.cues = [];
    clearStageWords();
  }

  private hold(): void {
    this.state = 'held';
    this.run += 1;
    this.leaveSection();
    clearQuestion();
    this.deps.player.stop();
    this.deps.settle();
    this.deps.onChange();
  }

  /** From the top of the section it was held in: half a build is no build. */
  private carryOn(show: StageShow): void {
    if (this.curtainAt !== null) {
      this.end('finished');
      return;
    }
    this.state = 'playing';
    const startsAt = this.nextStart(show);
    this.leaveSection();
    this.playedSeconds -= show.sections[this.index]?.seconds ?? 0;
    this.presetAhead = false;
    this.prepare(this.index, startsAt, 'none');
    this.enter(this.index, startsAt);
    this.deps.onChange();
  }

  private end(state: 'finished' | 'stopped'): void {
    this.state = state;
    this.run += 1;
    this.show = null;
    this.pending = null;
    this.curtainAt = null;
    this.following = undefined;
    this.leaveSection();
    this.stopTimer?.();
    this.stopTimer = null;
    if (state === 'finished') this.deps.settle();
    this.deps.onChange();
  }
}
