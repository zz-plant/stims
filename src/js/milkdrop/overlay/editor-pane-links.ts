/**
 * The Links pane: which sounds move which controls in the preset on stage,
 * from the same dataflow the Tune chips and Outline tags read, with a switch
 * on each link. Switching `zoom ← bass` off holds bass at rest for zoom
 * alone; everything else in the preset keeps following bass, and the code
 * stays as written (milkdrop-toolchain audio-cuts.ts does the rewrite, the
 * VM runs it).
 *
 * Links stay switched off across recompiles of the same preset and clear
 * when another one loads, as the VM keeps them. A link an edit removes drops
 * out of the set.
 */
import {
  type AudioCut,
  type AudioCutOutcome,
  type AudioCutRefusal,
  type AudioLinkTarget,
  audioLinkTargets,
} from 'milkdrop-toolchain/src/audio-cuts.ts';
import type { PresetDataflow } from 'milkdrop-toolchain/src/preset-dataflow.ts';
import type { MilkdropCompiledPreset } from '../types';

type CutResult = Pick<AudioCutOutcome, 'applied' | 'refused'>;

/** Why a link cannot be switched off, as the row says it. */
const REASONS: Record<
  AudioCutRefusal | Exclude<AudioLinkTarget['blocked'], null>,
  string
> = {
  'per-pixel':
    'The per-pixel code varies this across the picture, so its links can’t be switched off yet.',
  wave: 'A custom wave’s links can’t be switched off yet.',
  shape: 'A custom shape’s links can’t be switched off yet.',
  memory: 'It is computed through megabuf memory, which a switch can’t copy.',
  'shared-register':
    'It is computed through a q variable that a wave, shape or the per-pixel code also writes.',
  leaks:
    'This sound also reaches it another way (through rand or memory), so holding it here would not hold.',
  'side-effects':
    'Other parts read this value, so switching the link off would change them too.',
  'not-a-link': 'The last edit removed this link.',
};

const sameCut = (a: AudioCut, b: AudioCut) =>
  a.control === b.control && a.signal === b.signal;

export class LinksPane {
  readonly element: HTMLElement;
  private readonly list: HTMLElement;
  private readonly status: HTMLElement;
  private readonly restore: HTMLButtonElement;
  private presetId: string | null = null;
  private signature: string | null = null;
  private targets: AudioLinkTarget[] = [];
  /** Links switched off, for `presetId`. */
  private cuts: AudioCut[] = [];
  /** Why the engine last refused a link, by `control\u0000signal`. */
  private refusals = new Map<string, AudioCutRefusal>();

  constructor(
    private readonly onCutsChange?: (
      cuts: AudioCut[],
    ) => CutResult | null | undefined,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'stims-editor__links';
    const hint = document.createElement('p');
    hint.className = 'stims-editor__hint';
    hint.textContent =
      'Which sounds move which controls in this preset. Switch a link off to hold that sound at rest for that control only; the rest of the preset still follows it, and the code stays as written.';
    this.list = document.createElement('div');
    this.list.className = 'stims-editor__links-list';
    this.list.setAttribute('role', 'list');
    this.restore = document.createElement('button');
    this.restore.type = 'button';
    this.restore.className = 'stims-editor__btn stims-editor__links-restore';
    this.restore.textContent = 'Switch all back on';
    this.restore.hidden = true;
    this.restore.addEventListener('click', () => this.setCuts([]));
    this.status = document.createElement('p');
    this.status.className = 'stims-editor__hint stims-editor__links-status';
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.element.append(hint, this.restore, this.list, this.status);
    this.paint();
  }

  /** The preset on stage and its dataflow, or nulls with nothing on stage. */
  update(
    compiled: MilkdropCompiledPreset | null,
    dataflow: PresetDataflow | null,
    signature: string | null,
  ): void {
    if (!compiled || !dataflow) {
      if (this.presetId === null && this.targets.length === 0) return;
      this.presetId = null;
      this.signature = null;
      this.targets = [];
      this.cuts = [];
      this.refusals.clear();
      this.paint();
      return;
    }
    const presetId = compiled.source.id;
    if (presetId === this.presetId && signature === this.signature) return;
    const samePreset = presetId === this.presetId;
    this.presetId = presetId;
    this.signature = signature;
    this.targets = audioLinkTargets(compiled.ir, dataflow);
    if (!samePreset) {
      // The VM drops a preset's cuts when another loads; so does the pane.
      this.cuts = [];
      this.refusals.clear();
      this.paint();
      return;
    }
    const kept = this.cuts.filter((cut) =>
      this.targets.some(
        (target) =>
          target.target === cut.control &&
          target.blocked === null &&
          target.signals.includes(cut.signal),
      ),
    );
    if (kept.length !== this.cuts.length) {
      this.setCuts(kept, { announce: false });
    } else {
      this.paint();
    }
  }

  private toggle(cut: AudioCut) {
    const on = !this.cuts.some((other) => sameCut(other, cut));
    this.setCuts(
      on
        ? [...this.cuts, cut]
        : this.cuts.filter((other) => !sameCut(other, cut)),
      { changed: cut, switchedOff: on },
    );
  }

  private setCuts(
    cuts: AudioCut[],
    {
      announce = true,
      changed,
      switchedOff,
    }: { announce?: boolean; changed?: AudioCut; switchedOff?: boolean } = {},
  ) {
    const result = this.onCutsChange?.(cuts);
    this.refusals.clear();
    if (result) {
      for (const { cut, reason } of result.refused) {
        this.refusals.set(`${cut.control}\u0000${cut.signal}`, reason);
      }
      // What runs is what the engine applied; a refused link stays on.
      this.cuts = cuts.filter((cut) =>
        result.applied.some((applied) => sameCut(applied, cut)),
      );
    } else {
      // No engine to apply them: say so rather than show switches that lie.
      this.cuts = [];
    }
    if (announce) {
      this.status.textContent = !result
        ? 'Nothing is playing, so no link was switched.'
        : changed && switchedOff
          ? this.refusals.has(`${changed.control}\u0000${changed.signal}`)
            ? `${changed.control} still follows ${changed.signal}. ${
                REASONS[
                  this.refusals.get(
                    `${changed.control}\u0000${changed.signal}`,
                  ) as AudioCutRefusal
                ]
              }`
            : `${changed.control} no longer follows ${changed.signal}.`
          : changed
            ? `${changed.control} follows ${changed.signal} again.`
            : 'Every link is back on.';
    }
    this.paint();
  }

  private paint() {
    this.list.replaceChildren();
    this.restore.hidden = this.cuts.length === 0;
    if (this.targets.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'stims-editor__hint';
      empty.textContent = this.presetId
        ? 'No sound moves anything this preset’s code writes.'
        : 'Nothing is on stage.';
      this.list.appendChild(empty);
      return;
    }
    for (const target of this.targets) {
      this.list.appendChild(this.renderTarget(target));
    }
  }

  private renderTarget(target: AudioLinkTarget): HTMLElement {
    const row = document.createElement('div');
    row.className = 'stims-editor__links-row';
    row.setAttribute('role', 'listitem');
    row.dataset.target = target.target;
    const name = document.createElement('code');
    name.className = 'stims-editor__links-target';
    name.textContent = target.target;
    const signals = document.createElement('div');
    signals.className = 'stims-editor__links-signals';
    signals.setAttribute('role', 'group');
    signals.setAttribute('aria-label', `Sounds that move ${target.target}`);
    let refusal: AudioCutRefusal | null = null;
    for (const signal of target.signals) {
      if (target.blocked) {
        const tag = document.createElement('span');
        tag.className = 'stims-editor__links-signal';
        tag.textContent = signal;
        signals.appendChild(tag);
        continue;
      }
      const cut = { control: target.target, signal };
      const following = !this.cuts.some((other) => sameCut(other, cut));
      refusal ??= this.refusals.get(`${cut.control}\u0000${signal}`) ?? null;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'stims-editor__btn stims-editor__links-switch';
      button.textContent = signal;
      button.setAttribute('aria-pressed', String(following));
      button.setAttribute('aria-label', `${target.target} follows ${signal}`);
      button.title = following
        ? `Switch off: hold ${signal} at rest for ${target.target} only`
        : `Switch back on: ${target.target} follows ${signal} again`;
      button.dataset.signal = signal;
      button.addEventListener('click', () => {
        this.toggle(cut);
        // The row repaints; keep focus on the same switch for keyboard use.
        this.list
          .querySelector<HTMLButtonElement>(
            `[data-target="${CSS.escape(target.target)}"] [data-signal="${CSS.escape(signal)}"]`,
          )
          ?.focus();
      });
      signals.appendChild(button);
    }
    row.append(name, signals);
    const why = target.blocked ?? refusal;
    if (why) {
      const note = document.createElement('p');
      note.className = 'stims-editor__links-note';
      note.textContent = REASONS[why];
      row.appendChild(note);
    }
    return row;
  }
}
