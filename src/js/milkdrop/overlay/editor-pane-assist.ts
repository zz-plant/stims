/**
 * The Assist pane: every AI-backed action, the quick restyles, and the diff
 * that each of them has to pass through before it reaches the code.
 */
import { analyzePresetMath } from 'milkdrop-toolchain/src/preset-math-analyzer.ts';
import {
  blendPresetSources,
  mutatePresetStyle,
  PRESET_MUTATION_STYLES,
} from '../preset-mutations.ts';
import type { MilkdropDiagnostic } from '../types';
import { buildDiffElement, createEditorButton } from './editor-elements.ts';
import type { EditorPaneHost } from './editor-pane-host.ts';
import { computeSourceDiff } from './source-diff.ts';

export class AssistPane {
  readonly element: HTMLElement;
  /** Sits on the Problems strip, shown while the code has an error. */
  readonly quickFixButton: HTMLButtonElement;
  private assistedEditContainer: HTMLElement | null = null;
  private mostRecentDiagnostic: MilkdropDiagnostic | null = null;
  // True while any AI-backed action (Refine, Explain, Quick-fix, Batch,
  // Blend) has a request in flight. All of those share one /api endpoint
  // family and one proposed-diff slot, so letting two run at once let a
  // second response clobber the first proposal with no indication anything
  // was lost.
  private aiPending = false;
  private refineBtn: HTMLButtonElement | null = null;
  private explainBtn: HTMLButtonElement | null = null;
  private batchButton: HTMLButtonElement | null = null;
  private blendSubmitButton: HTMLButtonElement | null = null;

  constructor(
    private readonly host: EditorPaneHost,
    private readonly options: {
      /** The code area a proposed change is laid over. */
      stage: HTMLElement;
      /** Keeps the code as it is before a proposal replaces it. */
      checkpoint: (source: string, label: string) => void;
      onEditorSourceChange: (source: string) => void;
      showNotice: (text: string) => void;
    },
  ) {
    this.quickFixButton = this.renderQuickFix();
    this.element = this.renderAssistPane();
  }

  /** The error "Fix with AI" would send, or null when the code has none. */
  setError(error: MilkdropDiagnostic | null) {
    this.quickFixButton.style.display = error ? '' : 'none';
    this.mostRecentDiagnostic = error;
  }

  /** Assist pane: every AI-backed action in one place. They share a single
   * proposal slot and a single pending flag, so grouping them makes the
   * mutual exclusion visible instead of surprising. */
  private renderAssistPane(): HTMLElement {
    const pane = document.createElement('div');

    const hint = document.createElement('p');
    hint.className = 'stims-editor__hint';
    hint.textContent =
      "These send this preset's code to an AI service. Code changes arrive as a diff to review; nothing is applied until you accept it. Quick restyles below run in this browser.";

    const form = document.createElement('div');
    form.className = 'stims-editor__assist-form';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'stims-editor__assist-input';
    input.placeholder = 'make it more blue · add a slow rotation';
    input.setAttribute('aria-label', 'Describe the change you want');
    const refineBtn = createEditorButton('Refine with AI', {
      title:
        "Sends the code and your request to an AI service; you review the change before it's applied",
      onClick: () => {
        void this.runAssist({
          button: refineBtn,
          label: 'Refine with AI',
          instruction: input.value.trim(),
          proposalLabel: 'Refine',
          onApplied: () => {
            input.value = '';
          },
        });
      },
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') refineBtn.click();
    });
    form.append(input, refineBtn);

    const actions = document.createElement('div');
    actions.className = 'stims-editor__assist-actions';
    const explainBtn = createEditorButton('Explain with AI', {
      title:
        'Sends the code to an AI service for a plain-language account of what it draws; the code is not changed',
      onClick: () => {
        void this.runAssist({
          button: explainBtn,
          label: 'Explain with AI',
          instruction: 'explain this preset',
        });
      },
    });
    // The endpoint takes a description, not a preset, so what comes back are
    // new presets prompted by the start of this code, not edits of it.
    const variationsBtn = createEditorButton('New presets from this, with AI', {
      title:
        'Sends the start of this code to an AI service, which writes three new presets inspired by it. Review each before applying one.',
      onClick: () => this.handleBatchGenerate(),
    });

    const blend = document.createElement('div');
    blend.className = 'stims-editor__blend';
    blend.hidden = true;
    const blendBtn = createEditorButton('Blend with AI…', {
      title: "Combine this preset with another one's code, using an AI service",
      onClick: () => {
        blend.hidden = !blend.hidden;
        if (!blend.hidden) blendTextarea.focus();
      },
    });
    actions.append(explainBtn, variationsBtn, blendBtn);

    const blendTextarea = document.createElement('textarea');
    blendTextarea.className = 'stims-editor__assist-textarea';
    // The text goes to the service as the second preset's code: an id typed
    // here was sent as if it were code.
    blendTextarea.placeholder = "Paste the other preset's code";
    blendTextarea.rows = 4;
    blendTextarea.setAttribute('aria-label', 'Second preset to blend with');
    const blendActions = document.createElement('div');
    blendActions.className = 'stims-editor__assist-actions';
    const blendSubmit = createEditorButton('Blend with AI', {
      onClick: () => {
        const sourceB = blendTextarea.value.trim();
        if (!sourceB || this.aiPending) return;
        this.doBlend(sourceB);
        blend.hidden = true;
        blendTextarea.value = '';
      },
    });
    const blendCancel = createEditorButton('Cancel', {
      onClick: () => {
        blend.hidden = true;
        blendTextarea.value = '';
      },
    });
    const mutationsHeading = document.createElement('h3');
    mutationsHeading.className = 'stims-editor__section-heading';
    mutationsHeading.textContent = 'Quick restyles';

    const mutationsGrid = document.createElement('div');
    mutationsGrid.className = 'stims-editor__assist-actions';
    mutationsGrid.style.display = 'flex';
    mutationsGrid.style.flexWrap = 'wrap';
    mutationsGrid.style.gap = '6px';
    mutationsGrid.style.marginTop = '8px';

    PRESET_MUTATION_STYLES.forEach(({ id, label }) => {
      const btn = createEditorButton(label, {
        onClick: () => {
          if (this.aiPending) return;
          const currentSource = this.host.editor.state.doc.toString();
          const mutated = mutatePresetStyle(currentSource, id);
          this.proposeAssistedEdit(mutated, `Style: ${label}`);
        },
      });
      mutationsGrid.appendChild(btn);
    });

    blendActions.append(blendSubmit, blendCancel);
    blend.append(blendTextarea, blendActions);

    this.refineBtn = refineBtn;
    this.explainBtn = explainBtn;
    this.batchButton = variationsBtn;
    this.blendSubmitButton = blendSubmit;

    pane.append(hint, form, actions, mutationsHeading, mutationsGrid, blend);
    return pane;
  }

  /** Shared plumbing for the two /api/refine-preset callers: pending state,
   * transient error label, explanation card, and the proposed diff. */
  private async runAssist(options: {
    button: HTMLButtonElement;
    label: string;
    instruction: string;
    proposalLabel?: string;
    onApplied?: () => void;
  }): Promise<void> {
    if (!options.instruction || this.aiPending) return;
    this.setRefinePending(true);
    options.button.textContent = '…';
    try {
      const currentSource = this.host.editor.state.doc.toString();
      const res = await fetch('/api/refine-preset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentSource,
          instruction: options.instruction,
        }),
      });
      if (!res.ok) throw new Error(`Refine API: ${res.status}`);
      const json = await res.json();

      if (json.explanation) {
        this.showExplanation(json.explanation);
      }
      if (options.proposalLabel && json.milkSource) {
        this.proposeAssistedEdit(json.milkSource, options.proposalLabel);
        options.onApplied?.();
      }
      options.button.textContent = options.label;
      this.setRefinePending(false);
    } catch (err) {
      console.warn(
        `${options.label} API failed, checking local math analyzer:`,
        err,
      );
      if (options.instruction === 'explain this preset') {
        const currentSource = this.host.editor.state.doc.toString();
        const mathAnalysis = analyzePresetMath(currentSource);
        // Said up front: the button promised AI, and this is not it.
        this.showExplanation(
          `The AI service did not answer, so this comes from reading the equations in this browser. ${mathAnalysis.summary}`,
        );
        options.button.textContent = options.label;
        this.setRefinePending(false);
        return;
      }
      this.setRefinePending(false);
      options.button.textContent = 'Error';
      options.button.disabled = true;
      options.button.classList.add('stims-editor__btn--error');
      setTimeout(() => {
        options.button.classList.remove('stims-editor__btn--error');
        options.button.textContent = options.label;
        options.button.disabled = false;
      }, 2000);
    }
  }

  private showExplanation(text: string) {
    this.element.querySelector('.stims-editor__explanation')?.remove();
    const card = document.createElement('div');
    card.className = 'stims-editor__explanation';
    card.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'stims-editor__explanation-close';
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Dismiss explanation');
    close.addEventListener('click', () => card.remove());
    card.appendChild(close);
    this.element.appendChild(card);
  }

  // Every AI-assisted edit lands here instead of replacing the buffer:
  // the user reviews a line diff and explicitly applies or discards it
  // (the Remix-studio "inspectable as source diffs" roadmap bullet).
  discardAssistedEdit() {
    this.assistedEditContainer?.remove();
    this.assistedEditContainer = null;
  }

  private proposeAssistedEdit(nextSource: string, label: string) {
    const currentSource = this.host.editor.state.doc.toString();
    if (nextSource === currentSource) {
      return;
    }
    // The diff below is only valid against this exact source; Apply
    // re-checks it so a stale proposal can never clobber newer edits or a
    // different preset.
    const baseSource = currentSource;
    this.discardAssistedEdit();

    const container = document.createElement('div');
    container.className = 'stims-editor__proposal';
    const heading = document.createElement('div');
    heading.className = 'stims-editor__proposal-head';
    heading.textContent = `${label}: review the proposed change`;
    const lines = buildDiffElement(
      computeSourceDiff(currentSource, nextSource),
    );

    const actions = document.createElement('div');
    actions.className = 'stims-editor__proposal-actions';
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'stims-editor__btn stims-editor__btn--primary';
    applyBtn.textContent = 'Apply';
    applyBtn.addEventListener('click', () => {
      const sourceNow = this.host.editor.state.doc.toString();
      if (sourceNow !== baseSource) {
        lines.remove();
        actions.remove();
        heading.textContent = `${label}: the source changed while this diff was open, so the proposal was discarded. Re-run the action against the current source.`;
        window.setTimeout(() => {
          if (this.assistedEditContainer === container) {
            this.discardAssistedEdit();
          }
        }, 6000);
        return;
      }
      this.options.checkpoint(sourceNow, `Before ${label.toLowerCase()}`);
      this.host.editor.dispatch({
        changes: { from: 0, to: sourceNow.length, insert: nextSource },
      });
      this.options.onEditorSourceChange(nextSource);
      container.remove();
      this.assistedEditContainer = null;
    });
    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.className = 'stims-editor__btn';
    discardBtn.textContent = 'Discard';
    discardBtn.addEventListener('click', () => {
      container.remove();
      this.assistedEditContainer = null;
    });
    actions.append(applyBtn, discardBtn);
    container.append(heading, lines, actions);
    // Layered over the code rather than pushed above it: the review happens
    // where the change would land, and it can't grow the panel.
    this.options.stage.appendChild(container);
    this.assistedEditContainer = container;
  }

  private renderQuickFix(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stims-editor__btn stims-editor__fix';
    btn.textContent = 'Fix with AI';
    btn.title =
      'Sends the whole preset and this error to an AI service; you review the fix before it is applied';
    btn.style.display = 'none';
    btn.addEventListener('click', () => this.handleQuickFix());
    return btn;
  }

  private handleQuickFix() {
    if (!this.mostRecentDiagnostic) return;
    this.applyQuickFixForDiagnostic(this.mostRecentDiagnostic);
  }

  applyQuickFixForDiagnostic(diag: MilkdropDiagnostic) {
    if (this.aiPending) return;
    const source = this.host.editor.state.doc.toString();
    const instruction = `Fix this compiler error: "${diag.message}" at line ${diag.line}. Keep the preset style but fix the syntax or math.`;

    this.setRefinePending(true);
    fetch('/api/refine-preset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentSource: source, instruction }),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`Refine API: ${r.status}`);
        return r.json();
      })
      .then((data) => {
        this.setRefinePending(false);
        if (!data.milkSource) throw new Error('No fix in the response');
        this.proposeAssistedEdit(data.milkSource, 'AI fix');
      })
      .catch(() => {
        // A failure used to end in silence: the button came back and
        // nothing said the fix never arrived.
        this.setRefinePending(false);
        this.options.showNotice(
          'The AI service did not send a fix. Try again, or fix the line by hand.',
        );
      });
  }

  private handleBatchGenerate() {
    if (this.aiPending) return;
    const source = this.host.editor.state.doc.toString();
    this.setRefinePending(true);
    fetch('/api/batch-generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: source.slice(0, 500), count: 3 }),
    })
      .then((r) => {
        if (!r.ok) throw new Error(`Batch API: ${r.status}`);
        return r.json();
      })
      .then((data) => {
        this.setRefinePending(false);
        const presets: string[] = Array.isArray(data.presets)
          ? data.presets.filter(
              (preset: unknown): preset is string =>
                typeof preset === 'string' && preset.trim().length > 0,
            )
          : [];
        if (presets.length === 0) throw new Error('No presets returned');
        // All of them, one diff at a time. Only the first used to be shown;
        // the rest went out as an event nothing listened for.
        this.showVariationChooser(presets);
      })
      .catch(() => {
        this.setRefinePending(false);
        this.options.showNotice(
          'The AI service did not send any presets. Try again later.',
        );
      });
  }

  /** One button per returned preset, each opening it as a diff to review. */
  private showVariationChooser(presets: string[]) {
    const label = (index: number) =>
      `New preset ${index + 1} of ${presets.length}`;
    this.proposeAssistedEdit(presets[0], label(0));
    if (presets.length < 2) return;
    this.element.querySelector('.stims-editor__variations')?.remove();
    const card = document.createElement('div');
    card.className = 'stims-editor__variations stims-editor__assist-actions';
    const intro = document.createElement('p');
    intro.className = 'stims-editor__hint';
    intro.textContent = `The AI wrote ${presets.length} presets. Open each as a diff to review:`;
    card.appendChild(intro);
    presets.forEach((preset, index) => {
      card.appendChild(
        createEditorButton(`Review ${index + 1}`, {
          ariaLabel: `Review ${label(index).toLowerCase()}`,
          onClick: () => this.proposeAssistedEdit(preset, label(index)),
        }),
      );
    });
    this.element.appendChild(card);
  }

  private doBlend(sourceB: string) {
    if (this.aiPending) return;
    const source = this.host.editor.state.doc.toString();
    this.setRefinePending(true);
    fetch('/api/blend-presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceA: source, sourceB }),
    })
      .then((r) => (r.ok ? r.json() : {}))
      .then((data: { milkSource?: string }) => {
        this.setRefinePending(false);
        if (data.milkSource) {
          this.proposeAssistedEdit(data.milkSource, 'Blend');
        } else {
          this.proposeLocalBlend(source, sourceB);
        }
      })
      .catch(() => {
        this.setRefinePending(false);
        this.proposeLocalBlend(source, sourceB);
      });
  }

  /** The no-AI blend, named as such: the button promised AI. */
  private proposeLocalBlend(source: string, sourceB: string) {
    this.proposeAssistedEdit(
      blendPresetSources(source, sourceB),
      'Blend made in this browser (the AI service did not answer)',
    );
  }

  private setRefinePending(pending: boolean) {
    this.aiPending = pending;
    // Refine/Explain manage their own button text ("…", "Error") locally,
    // but every AI-backed action shares one proposed-diff slot, so a second
    // request finishing while the first is still pending would silently
    // clobber it. Disabling every AI trigger while one is in flight makes
    // that impossible instead of racy.
    [
      this.refineBtn,
      this.explainBtn,
      this.quickFixButton,
      this.batchButton,
      this.blendSubmitButton,
    ].forEach((btn) => {
      if (btn) btn.disabled = pending;
    });
  }
}
