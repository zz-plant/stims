/**
 * The "Jump to variable" popover (Cmd/Ctrl+J).
 *
 * Scrubbing a value is instant once you're on its line; finding that line
 * in a few hundred per-frame equations was the editor's dominant time
 * sink. The popover lists the doc's assignment targets (most-assigned
 * first), fuzzy-filters, and Enter jumps — repeatedly, cycling through
 * every line that assigns the chosen variable. The scan and the ranking live
 * in editor-variable-jump.ts.
 */
import type { EditorView } from '@codemirror/view';
import {
  type AssignedVariable,
  filterVariables,
  nextOccurrence,
  scanAssignedVariables,
} from './editor-variable-jump.ts';

export class VariableJumpPopover {
  private popover: HTMLDivElement | null = null;
  private input: HTMLInputElement | null = null;
  private matches: AssignedVariable[] = [];
  private active = 0;

  constructor(
    private readonly editor: EditorView,
    /** The code area the popover is laid over. */
    private readonly stage: HTMLElement,
  ) {}

  open(): void {
    if (this.popover) {
      this.input?.focus();
      this.input?.select();
      return;
    }
    const popover = document.createElement('div');
    popover.className = 'stims-editor__jump';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'stims-editor__jump-input';
    input.placeholder = 'Jump to variable…';
    input.setAttribute('aria-label', 'Jump to variable');
    // Focus stays in the input while the arrows move the highlight, so the
    // input has to name the highlighted row (see showActive). Without that a
    // screen reader said nothing as the arrows moved.
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'true');
    const list = document.createElement('ul');
    list.id = 'stims-editor-jump-list';
    list.className = 'stims-editor__jump-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Variables this preset assigns');
    input.setAttribute('aria-controls', list.id);
    popover.append(input, list);
    this.stage.appendChild(popover);
    this.popover = popover;
    this.input = input;

    const variables = scanAssignedVariables(this.editor.state.doc.toString());
    const optionId = (index: number) => `stims-editor-jump-option-${index}`;
    const showActive = () => {
      const active = this.active;
      [...list.children].forEach((child, index) => {
        (child as HTMLElement).dataset.active = String(index === active);
        child.setAttribute('aria-selected', String(index === active));
      });
      input.setAttribute('aria-activedescendant', optionId(active));
      // Ten rows are taller than the list, so the last ones start below it.
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    };
    const render = () => {
      this.matches = filterVariables(variables, input.value).slice(0, 10);
      this.active = 0;
      list.replaceChildren();
      if (this.matches.length === 0) {
        // An option, though a disabled one, so that it is read out like any
        // other highlighted row.
        const empty = document.createElement('li');
        empty.id = optionId(0);
        empty.className = 'stims-editor__jump-empty';
        empty.setAttribute('role', 'option');
        empty.setAttribute('aria-selected', 'false');
        empty.setAttribute('aria-disabled', 'true');
        empty.textContent = 'No assignments match';
        list.appendChild(empty);
        input.setAttribute('aria-activedescendant', empty.id);
        return;
      }
      this.matches.forEach((variable, index) => {
        const item = document.createElement('li');
        item.id = optionId(index);
        item.className = 'stims-editor__jump-item';
        item.setAttribute('role', 'option');
        const name = document.createElement('span');
        name.textContent = variable.name;
        const count = document.createElement('span');
        count.className = 'stims-editor__jump-count';
        count.textContent =
          variable.occurrences.length === 1
            ? `line ${String(variable.occurrences[0].line)}`
            : `${String(variable.occurrences.length)}×`;
        item.append(name, count);
        item.addEventListener('mousedown', (event) => {
          // mousedown, not click: keeps focus in the input so the popover
          // survives for cycling.
          event.preventDefault();
          this.active = index;
          this.jumpToActive();
        });
        list.appendChild(item);
      });
      showActive();
    };

    const setActive = (index: number) => {
      const max = this.matches.length;
      if (max === 0) return;
      this.active = ((index % max) + max) % max;
      showActive();
    };

    input.addEventListener('input', render);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActive(this.active + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActive(this.active - 1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        this.jumpToActive();
      } else if (event.key === 'Escape') {
        // Consume it: the document-level handler would close the panel.
        event.preventDefault();
        event.stopPropagation();
        this.close();
        this.editor.focus();
      }
    });
    input.addEventListener('blur', () => {
      // Deferred so a mousedown on a list item runs first.
      window.setTimeout(() => {
        if (!popover.contains(document.activeElement)) {
          this.close();
        }
      }, 0);
    });

    render();
    input.focus();
  }

  /** Jump the editor cursor to the active match's next occurrence (cycles),
   * keeping the popover open so repeated Enter walks every assignment. */
  private jumpToActive(): void {
    const variable = this.matches[this.active];
    if (!variable) return;
    const doc = this.editor.state.doc;
    const head = this.editor.state.selection.main.head;
    const cursorLine = doc.lineAt(head);
    const occurrence = nextOccurrence(
      variable.occurrences.filter((o) => o.line <= doc.lines),
      cursorLine.number,
      head - cursorLine.from,
    );
    if (!occurrence) return;
    const line = doc.line(occurrence.line);
    const anchor = Math.min(line.from + occurrence.column, line.to);
    this.editor.dispatch({
      selection: {
        anchor,
        head: Math.min(anchor + variable.name.length, line.to),
      },
      scrollIntoView: true,
    });
  }

  close(): void {
    this.popover?.remove();
    this.popover = null;
    this.input = null;
    this.matches = [];
    this.active = 0;
  }
}
