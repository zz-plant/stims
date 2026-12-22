/**
 * A button that shows only an icon. Its name is required, and the same name
 * shows on hover, on keyboard focus and, on touch, while it is held down.
 *
 * Icon-only buttons used to pick between three ways of naming themselves:
 * the dock's own `data-hint` labels (which did press-and-hold), a `title`
 * (Browse's toolbar, the dialogs' ×, the stage toggles), or nothing (the
 * debug overlay). A `title` never shows on a phone, so on touch most icons
 * had to be guessed. With `actionId`, the label adds the command's current
 * key from the shortcut registry, as "Play a random preset (N)", and
 * `aria-keyshortcuts` announces it; a rebind updates both.
 *
 * Usage:
 *   <IconButton label="Play a random preset" actionId="next-preset"
 *     className="ctl-iconbtn" onClick={shuffle}>
 *     <UiIcon name="shuffle" />
 *   </IconButton>
 */
import {
  type ButtonHTMLAttributes,
  type Ref,
  useSyncExternalStore,
} from 'react';
import {
  ariaKeyShortcutsFor,
  readShortcutOverrides,
  shortcutHintFor,
  subscribeShortcutOverrides,
} from '../shortcut-registry.ts';
import {
  type ButtonHintOptions,
  buttonHint,
  joinClassNames,
} from './button-hint.ts';

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'type' | 'aria-label' | 'title'
> & {
  /** The accessible name, and the label shown unless `hint` replaces it. */
  label: string;
  /** Shown instead of the label, when the label alone says too little. */
  hint?: string;
  /** A command-palette action; adds its current key to the label. */
  actionId?: string;
  hintAlign?: ButtonHintOptions['align'];
  hintSide?: ButtonHintOptions['side'];
  ref?: Ref<HTMLButtonElement>;
};

export function IconButton({
  label,
  hint,
  actionId,
  hintAlign,
  hintSide,
  className,
  ref,
  ...rest
}: IconButtonProps) {
  // Read as state so a rebind in the shortcuts dialog re-renders the label.
  const overrides = useSyncExternalStore(
    subscribeShortcutOverrides,
    readShortcutOverrides,
    readShortcutOverrides,
  );
  const key = actionId ? shortcutHintFor(actionId, overrides) : undefined;
  const text = hint ?? (key ? `${label} (${key})` : label);
  const { className: hintClass, ...hintAttributes } = buttonHint(text, {
    align: hintAlign,
    side: hintSide,
  });
  return (
    <button
      aria-keyshortcuts={
        actionId ? ariaKeyShortcutsFor(actionId, overrides) : undefined
      }
      {...rest}
      {...hintAttributes}
      ref={ref}
      type="button"
      aria-label={label}
      className={joinClassNames(hintClass, className)}
    />
  );
}
