/**
 * The attributes that give a button its shared name label (hover, keyboard
 * focus, press-and-hold on touch), styled once in ButtonHint.module.css.
 *
 * IconButton and ToggleButton call this for you. It is exported for the one
 * button that is neither, the audio status, whose label is a sentence. Keep
 * `data-hint` out of other components: check:affordances fails it outside
 * this folder, so every name label comes through one style.
 */
import styles from '../../../css/ButtonHint.module.css';

export type ButtonHintOptions = {
  /** Which edge the label lines up with. Use `end` at a row's right end. */
  align?: 'center' | 'start' | 'end';
  /** `below` for a button near the top of a card that would clip it. */
  side?: 'above' | 'below';
  /** Let the label wrap instead of staying on one line. By default a label
   * longer than WRAP_AFTER_CHARS wraps, so a sentence never runs off a
   * phone's edge. */
  wrap?: boolean;
};

/** Past this length a label wraps at the hint's maximum width. */
export const WRAP_AFTER_CHARS = 40;

export type ButtonHintAttributes = {
  className?: string;
  'data-hint'?: string;
  'data-hint-align'?: 'start' | 'end';
  'data-hint-side'?: 'below';
  'data-hint-wrap'?: 'true';
};

export function buttonHint(
  hint: string | undefined,
  { align = 'center', side = 'above', wrap }: ButtonHintOptions = {},
): ButtonHintAttributes {
  if (!hint) return {};
  return {
    className: styles.hint,
    'data-hint': hint,
    ...(align === 'center' ? {} : { 'data-hint-align': align }),
    ...(side === 'below' ? { 'data-hint-side': 'below' as const } : {}),
    ...((wrap ?? hint.length > WRAP_AFTER_CHARS)
      ? { 'data-hint-wrap': 'true' as const }
      : {}),
  };
}

/** Joins class names, skipping empty ones. */
export function joinClassNames(
  ...names: Array<string | false | null | undefined>
): string | undefined {
  const joined = names.filter(Boolean).join(' ');
  return joined || undefined;
}
