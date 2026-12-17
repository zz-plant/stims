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
 * Usage:
 *   <ToggleButton pressed={saved} className="ctl-preset__fav"
 *     aria-label="Save preset" onClick={toggle}>…</ToggleButton>
 */
import type { ButtonHTMLAttributes, Ref } from 'react';

export type ToggleButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'aria-pressed'
> & {
  /** Whether the state this button switches is on. */
  pressed: boolean;
  ref?: Ref<HTMLButtonElement>;
};

export function ToggleButton({ pressed, ref, ...rest }: ToggleButtonProps) {
  return <button {...rest} ref={ref} type="button" aria-pressed={pressed} />;
}
