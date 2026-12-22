/**
 * The one button for an on/off state: saved, queued, full screen, a filter
 * chip, the Browse view. It always renders `aria-pressed`, and that attribute
 * is the only styling hook for "on".
 *
 * Before this, the same idea had four spellings. The star said
 * `data-saved="true"`, the queue said `data-queued`, the chips and the view
 * toggle said `data-active`, and full screen said only `aria-pressed`. Each
 * had its own CSS rule, so the view toggle lit grey while every other on state
 * lit amber, and a screen reader heard "pressed" on some and nothing on
 * others. With one attribute, the stylesheet can say once what on looks like
 * (DESIGN.md: amber means lit) and check:affordances can fail any button that
 * hand-writes `aria-pressed` instead of coming through here.
 *
 * A toggle that shows only an icon passes `hint`, which gives it the same
 * name label as IconButton: hover, keyboard focus, press-and-hold on touch.
 *
 * Usage:
 *   <ToggleButton pressed={saved} className="ctl-preset__fav"
 *     aria-label="Save preset" hint="Save preset" onClick={toggle}>…
 *   </ToggleButton>
 */
import type { ButtonHTMLAttributes, Ref } from 'react';
import {
  type ButtonHintOptions,
  buttonHint,
  joinClassNames,
} from './button-hint.ts';

export type ToggleButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'aria-pressed'
> & {
  /** Whether the state this button switches is on. */
  pressed: boolean;
  /** The name label for an icon-only toggle. */
  hint?: string;
  hintAlign?: ButtonHintOptions['align'];
  hintSide?: ButtonHintOptions['side'];
  ref?: Ref<HTMLButtonElement>;
};

export function ToggleButton({
  pressed,
  hint,
  hintAlign,
  hintSide,
  className,
  ref,
  ...rest
}: ToggleButtonProps) {
  const { className: hintClass, ...hintAttributes } = buttonHint(hint, {
    align: hintAlign,
    side: hintSide,
  });
  return (
    <button
      {...rest}
      {...hintAttributes}
      ref={ref}
      type="button"
      aria-pressed={pressed}
      className={joinClassNames(hintClass, className)}
    />
  );
}
