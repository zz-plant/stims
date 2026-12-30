/**
 * Carries out an AI's commands on this tab, and refuses the ones it must.
 *
 * The last word is here. The connector and the relay check too, but this is
 * the visitor's own page, so it assumes neither did: every command is parsed
 * again, presets have to come from the catalog and be measured calm, and the
 * rates are counted again.
 *
 * A planned show (`show-runner.ts`) goes through the same doors: its presets
 * and movements are this class's, one at a time, with the same refusals.
 *
 * What an AI cannot do is mostly what has no code here. There is no path to
 * settings, storage, the editor, the microphone, files or the network.
 */
import { hiddenByFlashPreference } from '../../core/sensory-profile.ts';
import {
  GLIDE_CONTROLS,
  type GlideControl,
  type GlideMove,
  LINK_LIMITS,
  parseStageCommand,
  RateWindow,
  type ShowReport,
  type StageCommand,
  type StageRefusal,
  type StageReply,
  type StageReport,
  type StageShow,
} from '../../core/stage-link/protocol.ts';
import type { Score } from '../../core/stage-link/score.ts';
import { splitPresetDisplay } from '../../milkdrop/preset-credit.ts';
import type { PresetCatalogEntry } from '../contracts.ts';
import { ControlGlide, type GlideTarget } from './control-glide.ts';
import type { MusicPlayer } from './music-player.ts';
import { ShowRunner } from './show-runner.ts';
import { clearStageWords, showWords } from './stage-words.ts';

export interface StageView {
  presetId: string | null;
  live: boolean;
  picturePaused: boolean;
  reduceFlashing: boolean;
  visible: boolean;
  /** The visitor pressed "Keep this preset". */
  keepsPreset: boolean;
  /** Some sound is driving the picture, whoever's it is. */
  hasSound: boolean;
}

export interface PerformerDeps {
  view: () => StageView;
  /** A catalog entry by exact id. */
  preset: (id: string) => PresetCatalogEntry | null;
  showPreset: (id: string) => void;
  /** Resolves true once the preset is on stage, false after `timeoutMs`. */
  presetShown: (id: string, timeoutMs: number) => Promise<boolean>;
  writeField: (field: string, value: number) => void;
  readField: (field: string) => number | undefined;
  /** True when the preset's own equations set the field every frame. */
  setsItself: (field: string) => boolean;
  /** Makes the player's sound the one the picture reacts to. */
  listenTo: (stream: MediaStream) => Promise<void>;
  /** False once the visitor has picked another sound source since. */
  stillListening: () => boolean;
  createPlayer: () => MusicPlayer;
  isPaused: () => boolean;
  /** Said on the visitor's screen after a command worked. */
  announce: (what: string) => void;
  /** A show began, was held, or ended; null when there is none to speak of. */
  showChanged?: (
    show: { title: string | null; state: ShowState } | null,
  ) => void;
  now?: () => number;
}

export type ShowState = ShowReport['state'];

interface Scene {
  presetId: string | null;
  controls: Map<GlideControl, GlideTarget>;
  score: Score | null;
}

const PRESET_TIMEOUT_MS = 9_000;
const SETTLE_SECONDS = 2;
const HEARD_WITHIN_MS = 2_500;
const SOUND_WATCH_MS = 200;
/** Changing source stops the stage for a moment; stopping audio leaves it so. */
const STAGE_GONE_MS = 1_200;

const refuse = (refusal: StageRefusal): StageReply => ({ ok: false, refusal });

/** Whether an AI may put this preset on somebody's screen. The visitor's own
 * presets are theirs, and an unmeasured preset might flash. Reduce flashing
 * being off does not widen this. */
export function mayShowPreset(
  entry: PresetCatalogEntry | null,
): 'yes' | 'unknown-preset' | 'flashing-preset' {
  if (!entry?.bundledFile) return 'unknown-preset';
  const level = entry.sensoryProfile?.flashRiskLevel;
  return !hiddenByFlashPreference(entry.sensoryProfile) &&
    (level === 'none' || level === 'low')
    ? 'yes'
    : 'flashing-preset';
}

/** The visitor stopped the AI while one of its commands was under way. */
class Halted extends Error {}

export class StagePerformer {
  private player: MusicPlayer | null = null;
  private heard = false;
  private readonly glides: ControlGlide;
  private scenes = new Map<string, Scene>();
  private rate = new RateWindow(LINK_LIMITS.commandsPerMinute, 60_000);
  private presetChangedAt = Number.NEGATIVE_INFINITY;
  private shownPreset: string | null = null;
  /** The last preset asked for here. Any other that turns up during a show is
   * the visitor's. */
  private wantedPreset: string | null = null;
  private runner: ShowRunner | null = null;
  /** A title and a line are up side by side, so each has its own end. */
  private readonly wordsTimers = new Map<
    'title' | 'line',
    ReturnType<typeof setTimeout>
  >();
  private soundWatch: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;
  /** Counts links, so a command still waiting on something when its link ends
   * can tell. */
  private link = 0;

  constructor(private readonly deps: PerformerDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.glides = new ControlGlide({
      write: deps.writeField,
      read: deps.readField,
    });
  }

  /**
   * Called from the visitor's own click on "Get a code", which is what lets
   * the browser play the AI's music later. A stage that is not moving yet
   * starts now, on the still-silent player; one that is keeps the music it
   * has until the AI plays something.
   */
  async begin(): Promise<void> {
    this.player ??= this.deps.createPlayer();
    this.player.wake();
    if (!this.deps.view().live) await this.listen(this.player);
  }

  /** Disconnected, by either side: fade out and put everything back. */
  end(): void {
    this.link += 1;
    this.runner?.forget();
    this.deps.showChanged?.(null);
    this.clearWords();
    this.player?.stop();
    this.glides.settle(SETTLE_SECONDS);
    this.scenes.clear();
    this.rate = new RateWindow(LINK_LIMITS.commandsPerMinute, 60_000);
  }

  dispose(): void {
    clearInterval(this.soundWatch);
    this.runner?.forget();
    this.clearWords();
    this.glides.forget();
    this.player?.dispose();
    this.player = null;
  }

  private clearWords(): void {
    for (const timer of this.wordsTimers.values()) clearTimeout(timer);
    this.wordsTimers.clear();
    clearStageWords();
  }

  /** The visitor pressed Pause, or let the AI go on. A show answers at once
   * rather than at its next look at the clock. */
  pauseChanged(): void {
    this.runner?.tick();
  }

  /** The visitor pressed "Play it again". */
  async replayShow(): Promise<void> {
    const { player, runner } = this;
    if (!player || !runner || this.deps.isPaused()) return;
    if (runner.lastHasMusic) await this.listen(player);
    runner.replay();
  }

  wake(): void {
    this.player?.wake();
  }

  /** The stage moved to another preset, whoever chose it. */
  presetChanged(id: string | null): void {
    if (id === this.shownPreset) return;
    this.shownPreset = id;
    this.glides.forget();
    if (id !== null && id !== this.wantedPreset) this.runner?.pictureTaken();
  }

  private async listen(player: MusicPlayer): Promise<void> {
    if (this.heard && this.deps.stillListening()) return;
    this.heard = true;
    try {
      await this.deps.listenTo(player.stream);
    } catch (error) {
      this.heard = false;
      throw error;
    }
    this.watchSound(player);
  }

  /**
   * The player has its own way to the speakers, so the page's "Stop audio" and
   * its source buttons do not reach it. Once the visitor uses either, the AI's
   * music goes; with the audio stopped for good, its show goes too.
   */
  private watchSound(player: MusicPlayer): void {
    clearInterval(this.soundWatch);
    let owned = false;
    let goneFor = 0;
    this.soundWatch = setInterval(() => {
      if (this.deps.stillListening()) {
        owned = true;
        return;
      }
      // Between starting the source and the page saying so.
      if (!owned) return;
      if (this.heard) {
        this.heard = false;
        player.stop();
      }
      const { live, hasSound } = this.deps.view();
      if (live || hasSound) {
        clearInterval(this.soundWatch);
        return;
      }
      goneFor += SOUND_WATCH_MS;
      if (goneFor < STAGE_GONE_MS) return;
      clearInterval(this.soundWatch);
      this.runner?.stop();
      this.clearWords();
    }, SOUND_WATCH_MS);
  }

  private ownsSound(): boolean {
    return this.heard && this.deps.stillListening();
  }

  report(): StageReport {
    const view = this.deps.view();
    const own = view.presetId ? this.deps.preset(view.presetId) : null;
    return {
      presetId: own?.bundledFile ? own.id : null,
      stage: view.live ? 'live' : 'starting',
      visible: view.visible,
      picturePaused: view.picturePaused,
      reduceFlashing: view.reduceFlashing,
      music: this.player?.report() ?? {
        playing: false,
        tempo: null,
        instruments: [],
        level: 0,
        blocked: false,
      },
      sound: this.ownsSound()
        ? 'ai'
        : view.live && view.hasSound
          ? 'theirs'
          : 'none',
      show: this.runner?.report() ?? null,
      controls: this.glides.positions(),
      swaying: this.glides.swaying(),
      scenes: this.scenes.size,
    };
  }

  async perform(input: unknown): Promise<StageReply> {
    const parsed = parseStageCommand(input);
    if (!parsed.ok) return refuse('bad-request');
    if (this.rate.take(this.now()) > 0) return refuse('too-fast');
    const { command } = parsed;
    if (command.action !== 'check' && this.deps.isPaused()) {
      return refuse('paused');
    }
    try {
      return await this.run(command);
    } catch (error) {
      if (error instanceof Halted) return refuse('paused');
      console.warn('An AI command failed on this stage.', error);
      return refuse('failed');
    }
  }

  /** Waits for something, then goes on only if the visitor has not pressed
   * Pause or Disconnect in the meantime. */
  private async unlessHalted<T>(work: () => Promise<T>): Promise<T> {
    const { link } = this;
    const result = await work();
    if (link !== this.link || this.deps.isPaused()) throw new Halted();
    return result;
  }

  private presetTitle(id: string): string {
    const entry = this.deps.preset(id);
    return entry
      ? splitPresetDisplay(entry.title, entry.author).title
      : 'a preset';
  }

  private done(extra: Partial<Extract<StageReply, { ok: true }>> = {}) {
    return { ok: true, report: this.report(), ...extra } as const;
  }

  private async run(command: StageCommand): Promise<StageReply> {
    switch (command.action) {
      case 'check':
        return this.done();

      case 'show':
        return this.startShow(command.show, command.when);

      case 'say': {
        const hide = showWords(command.style, command.text);
        clearTimeout(this.wordsTimers.get(command.style));
        this.wordsTimers.set(
          command.style,
          setTimeout(hide, command.seconds * 1000),
        );
        return this.done();
      }

      case 'music': {
        this.runner?.stop();
        const startsIn = await this.playScore(command.score);
        if (startsIn === null) return refuse('not-ready');
        this.deps.announce('Playing music');
        if (startsIn < 1) await this.untilHeard();
        return this.done({ startsIn });
      }

      case 'preset': {
        this.runner?.stop();
        const refusal = await this.showPreset(command.presetId);
        if (refusal) return refuse(refusal);
        this.deps.announce(`Showing ${this.presetTitle(command.presetId)}`);
        return this.done();
      }

      case 'glide': {
        if (!this.deps.view().live) return refuse('not-ready');
        const names = Object.keys(command.to) as GlideControl[];
        const overridden = names.filter((name) =>
          this.deps.setsItself(GLIDE_CONTROLS[name].field),
        );
        const from = this.move(command);
        this.deps.announce('Moving the picture');
        return this.done({ from, overridden });
      }

      case 'scene':
        return command.do === 'save'
          ? this.saveScene(command.name)
          : this.recallScene(command.name, command.seconds);

      case 'stop': {
        if (command.what !== 'movement') {
          this.runner?.stop();
          this.clearWords();
          this.player?.stop();
        }
        if (command.what !== 'music') this.glides.settle(SETTLE_SECONDS);
        this.deps.announce(
          command.what === 'music'
            ? 'Stopped the music'
            : command.what === 'movement'
              ? 'Settling the picture'
              : 'Stopped',
        );
        return this.done();
      }
    }
  }

  private move({ to, seconds, sway }: GlideMove) {
    return this.glides.glide(to, seconds, sway);
  }

  private async startShow(
    show: StageShow,
    when: 'now' | 'after',
  ): Promise<StageReply> {
    const { player } = this;
    if (!player) return refuse('not-ready');
    // Every picture is checked before the first note, so a show is never
    // found out halfway.
    for (const { presetId } of show.sections) {
      if (presetId === null) continue;
      const allowed = mayShowPreset(this.deps.preset(presetId));
      if (allowed !== 'yes') return refuse(allowed);
    }
    if (show.music) await this.unlessHalted(() => this.listen(player));
    else if (!this.deps.view().live) return refuse('not-ready');
    this.runner ??= new ShowRunner({
      player,
      ownsSound: () => this.ownsSound(),
      isPaused: this.deps.isPaused,
      showPreset: async (id) => {
        if (this.deps.view().presetId === id) return 'already';
        const refusal = await this.showPreset(id).catch(() => 'failed');
        return refusal === null
          ? 'shown'
          : refusal === 'kept-preset'
            ? 'taken'
            : 'failed';
      },
      move: (move) => void this.move(move),
      settle: () => this.glides.settle(SETTLE_SECONDS),
      onChange: () => {
        const { runner } = this;
        const state = runner?.report()?.state;
        this.deps.showChanged?.(
          runner && state ? { title: runner.title(), state } : null,
        );
      },
    });
    const startsIn = this.runner.start(
      show,
      this.runner.canFollow(show) ? when : 'now',
    );
    if (startsIn !== null) {
      this.deps.announce(show.title ? `“${show.title}”` : 'Playing a show');
      if (show.music && startsIn < 1) await this.untilHeard();
    }
    return this.done(startsIn === null ? {} : { startsIn });
  }

  private async playScore(score: Score): Promise<number | null> {
    const { player } = this;
    // No player means nobody pressed the button, so nothing may sound.
    if (!player) return null;
    await this.unlessHalted(() => this.listen(player));
    return player.play(score);
  }

  /** Gives the first notes a moment to sound, so the answer can say whether
   * they did rather than that they were sent. */
  private async untilHeard(): Promise<void> {
    for (let waited = 0; waited < HEARD_WITHIN_MS; waited += 100) {
      if ((this.player?.report().level ?? 0) > 0.004) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private async showPreset(id: string): Promise<StageRefusal | null> {
    const allowed = mayShowPreset(this.deps.preset(id));
    if (allowed !== 'yes') return allowed;
    if (this.deps.view().presetId === id) return null;
    if (this.deps.view().keepsPreset) return 'kept-preset';
    const now = this.now();
    if (now - this.presetChangedAt < LINK_LIMITS.presetGapMs) {
      return 'too-fast';
    }
    this.presetChangedAt = now;
    this.wantedPreset = id;
    this.deps.showPreset(id);
    const shown = await this.unlessHalted(() =>
      this.deps.presetShown(id, PRESET_TIMEOUT_MS),
    );
    if (!shown) {
      return 'preset-did-not-load';
    }
    this.presetChanged(id);
    return null;
  }

  private saveScene(name: string): StageReply {
    if (!this.scenes.has(name) && this.scenes.size >= LINK_LIMITS.scenes) {
      return refuse('too-many-scenes');
    }
    this.scenes.set(name, {
      presetId: this.deps.view().presetId,
      controls: this.glides.snapshot(),
      score: this.player?.score() ?? null,
    });
    return this.done();
  }

  private async recallScene(
    name: string,
    seconds: number,
  ): Promise<StageReply> {
    const scene = this.scenes.get(name);
    if (!scene) return refuse('unknown-scene');
    this.runner?.stop();
    if (scene.presetId && scene.presetId !== this.deps.view().presetId) {
      const refusal = await this.showPreset(scene.presetId);
      if (refusal) return refuse(refusal);
    }
    this.glides.restore(scene.controls, seconds);
    let startsIn: number | null = null;
    if (scene.score) startsIn = await this.playScore(scene.score);
    else this.player?.stop();
    this.deps.announce('Bringing back a scene');
    return this.done(startsIn === null ? {} : { startsIn });
  }
}
