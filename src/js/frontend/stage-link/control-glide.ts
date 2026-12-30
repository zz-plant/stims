/**
 * Moves a linked stage's controls: glides that end, and sways that go on.
 *
 * Writes go to the running preset only (`updateFieldLive`), never to its
 * source, so nothing an AI does here can end up in a saved preset or a draft.
 * `live-performance.ts` has the same two ideas for the local tools; it writes
 * through the inspector, which edits the source, and keeps its state per
 * page, so a stranger's AI does not share it.
 */
import {
  GLIDE_CONTROLS,
  type GlideControl,
  type Sway,
} from '../../core/stage-link/protocol.ts';

export interface GlideDeps {
  write: (field: string, value: number) => void;
  /** The preset's resting value for a field, before its own equations. */
  read: (field: string) => number | undefined;
  now?: () => number;
  requestFrame?: (step: () => void) => number;
  cancelFrame?: (id: number) => void;
}

interface Move {
  /** What the preset had before anyone touched it. */
  home: number;
  from: number;
  to: number;
  startedAt: number;
  length: number;
  sway: { reach: number; period: number; startedAt: number } | null;
  /** Forget the control once it is home again. */
  leaving: boolean;
}

export interface GlideTarget {
  to: number;
  sway: { reach: number; seconds: number } | null;
}

const ease = (t: number) => 0.5 - Math.cos(Math.PI * t) / 2;

export class ControlGlide {
  private readonly moves = new Map<GlideControl, Move>();
  private frame: number | null = null;
  private readonly now: () => number;
  private readonly requestFrame: (step: () => void) => number;
  private readonly cancelFrame: (id: number) => void;

  constructor(private readonly deps: GlideDeps) {
    this.now = deps.now ?? (() => performance.now());
    this.requestFrame =
      deps.requestFrame ?? ((step) => requestAnimationFrame(step));
    this.cancelFrame = deps.cancelFrame ?? ((id) => cancelAnimationFrame(id));
  }

  private centre(move: Move, now: number): number {
    const t =
      move.length <= 0 ? 1 : Math.min(1, (now - move.startedAt) / move.length);
    return move.from + (move.to - move.from) * ease(t);
  }

  /** Starts a glide. `sway` undefined leaves an existing sway alone. */
  glide(
    targets: Partial<Record<GlideControl, number>>,
    seconds: number,
    sway?: Sway | null,
  ): Partial<Record<GlideControl, number>> {
    const now = this.now();
    const from: Partial<Record<GlideControl, number>> = {};
    for (const [key, to] of Object.entries(targets)) {
      const name = key as GlideControl;
      const { field, min, max } = GLIDE_CONTROLS[name];
      const old = this.moves.get(name);
      const start = old ? this.centre(old, now) : (this.deps.read(field) ?? to);
      from[name] = start;
      this.moves.set(name, {
        home: old?.home ?? start,
        from: start,
        to,
        startedAt: now,
        length: seconds * 1000,
        sway: sway
          ? sway.amount > 0
            ? {
                reach: sway.amount * (max - min),
                period: sway.seconds * 1000,
                startedAt: now,
              }
            : null
          : (old?.sway ?? null),
        leaving: false,
      });
    }
    this.run();
    return from;
  }

  /** Everything back to the preset's own values, sways off. */
  settle(seconds: number): void {
    const now = this.now();
    for (const move of this.moves.values()) {
      move.from = this.centre(move, now);
      move.to = move.home;
      move.startedAt = now;
      move.length = seconds * 1000;
      move.sway = null;
      move.leaving = true;
    }
    this.run();
  }

  /** Another preset came on, with values of its own. Writes nothing. */
  forget(): void {
    this.moves.clear();
    if (this.frame !== null) this.cancelFrame(this.frame);
    this.frame = null;
  }

  /** Where each touched control rests, sway aside. */
  positions(): Partial<Record<GlideControl, number>> {
    const now = this.now();
    return Object.fromEntries(
      [...this.moves].map(([name, move]) => [name, this.centre(move, now)]),
    );
  }

  swaying(): GlideControl[] {
    return [...this.moves]
      .filter(([, move]) => move.sway !== null)
      .map(([name]) => name);
  }

  /** For a scene: where controls are headed and how they sway. */
  snapshot(): Map<GlideControl, GlideTarget> {
    return new Map(
      [...this.moves]
        .filter(([, move]) => !move.leaving)
        .map(([name, move]) => [
          name,
          {
            to: move.to,
            sway: move.sway
              ? { reach: move.sway.reach, seconds: move.sway.period / 1000 }
              : null,
          },
        ]),
    );
  }

  /** Glides to a snapshot; controls it does not name go home. */
  restore(scene: Map<GlideControl, GlideTarget>, seconds: number): void {
    this.settle(seconds);
    for (const [name, target] of scene) {
      const { min, max } = GLIDE_CONTROLS[name];
      this.glide(
        { [name]: target.to },
        seconds,
        target.sway
          ? {
              amount: target.sway.reach / (max - min),
              seconds: target.sway.seconds,
            }
          : { amount: 0, seconds: 1 },
      );
    }
  }

  private run(): void {
    if (this.frame === null && this.moves.size > 0) {
      this.frame = this.requestFrame(() => this.step());
    }
  }

  private step(): void {
    this.frame = null;
    const now = this.now();
    let moving = false;
    for (const [name, move] of this.moves) {
      const { field, min, max } = GLIDE_CONTROLS[name];
      const arrived = now - move.startedAt >= move.length;
      let value = this.centre(move, now);
      if (move.sway) {
        const phase = (now - move.sway.startedAt) / move.sway.period;
        value += Math.sin(phase * 2 * Math.PI) * move.sway.reach;
        // A sway never leaves the range the AI may set by hand.
        value = Math.min(max, Math.max(min, value));
      }
      this.deps.write(field, value);
      if (!arrived || move.sway) moving = true;
      else if (move.leaving) this.moves.delete(name);
    }
    if (moving) this.run();
  }
}
