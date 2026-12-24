/**
 * Small elements the editor panel and its panes build the same way.
 */
import type { SourceDiffLine } from './source-diff.ts';

export function createEditorButton(
  label: string,
  options: {
    variant?: 'primary' | 'icon' | 'danger';
    title?: string;
    ariaLabel?: string;
    onClick: () => void;
  },
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = options.variant
    ? `stims-editor__btn stims-editor__btn--${options.variant}`
    : 'stims-editor__btn';
  button.textContent = label;
  if (options.title) button.title = options.title;
  button.setAttribute('aria-label', options.ariaLabel ?? label);
  button.addEventListener('click', options.onClick);
  return button;
}

export function createSubhead(text: string): HTMLElement {
  const heading = document.createElement('h3');
  heading.className = 'stims-editor__subhead';
  heading.textContent = text;
  return heading;
}

/** A `<pre>` of diff lines: `+` added, `-` removed, `\u22ef` a skipped run. */
export function buildDiffElement(diff: SourceDiffLine[]): HTMLElement {
  const lines = document.createElement('pre');
  lines.className = 'stims-editor__proposal-lines';
  for (const line of diff) {
    const row = document.createElement('span');
    row.className = `stims-editor__proposal-line stims-editor__proposal-line--${line.kind}`;
    const prefix =
      line.kind === 'add'
        ? '+ '
        : line.kind === 'del'
          ? '- '
          : line.kind === 'gap'
            ? '\u22EF '
            : '  ';
    row.textContent = `${prefix}${line.text}`;
    lines.append(row, document.createTextNode('\n'));
  }
  return lines;
}

export function formatRelativeTime(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}
