/**
 * The one way a modal dialog opens and closes in Stims.
 *
 * Every centred dialog (About, Shortcuts, Preset sets, a shared set, Publish
 * a video link, Paced breathing) used to wire the same five things by hand:
 * the focus trap that lands on the card, Escape through the shared overlay
 * stack, the bottom-overlay signal that moves toasts out of the way, a
 * backdrop that closes on tap, and the × in the header. Each copy drifted a
 * little, and a dialog added without one of them shipped without it (the
 * command palette still had no ×).
 *
 * `useShellDialog` is the behaviour alone, for a surface whose markup is its
 * own (the palette's combobox card). `ShellDialog` is the behaviour plus the
 * standard markup, and is what a new dialog should use: the × is not
 * optional, because a long card on a phone puts any bottom Close button out
 * of reach.
 */
import type { ReactNode, RefObject } from 'react';
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { containDialogKeydown } from '../../core/modal-utils.ts';
import { DialogCloseButton } from '../DialogCloseButton.tsx';
import {
  useBottomOverlaySignal,
  useEscapeHandler,
} from '../hooks/use-escape-handler.ts';
import { useFocusTrap } from '../hooks/use-focus-trap.ts';

export type UseShellDialogOptions = {
  open: boolean;
  onClose: () => void;
  /** The element the trap fences and focuses first. */
  containerRef: RefObject<HTMLDivElement | null>;
  /**
   * Where focus lands on open. `'container'` (the default) announces the
   * dialog's name and keeps a long card scrolled to its heading; pass an
   * `initialFocusRef` instead for a surface whose first act is typing.
   */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * Whether the surface holds the bottom of the screen on phones, so toasts
   * move out of its way. The palette pins to the top and leaves it free.
   */
  holdsBottom?: boolean;
};

/**
 * Focus trap, Escape and the bottom-overlay signal for one modal surface.
 *
 * Escape goes through the shared stack (`useEscapeHandler`), so only the
 * innermost overlay closes; a dialog opened over a sheet never closes the
 * sheet underneath it.
 */
export function useShellDialog({
  open,
  onClose,
  containerRef,
  initialFocusRef,
  holdsBottom = true,
}: UseShellDialogOptions): void {
  useFocusTrap({
    active: open,
    autoFocus: true,
    restoreFocusOnUnmount: true,
    externalContainerRef: containerRef,
    initialFocusRef,
    // Land on the dialog itself rather than the first control inside it.
    // Focusing a control scrolled the card to it, so the sheet opened part
    // way down with its own heading already scrolled off, and a screen
    // reader announced that control instead of the dialog's name.
    initialFocus: 'container',
  });
  useEscapeHandler(open, onClose);
  // On phones these dialogs are bottom sheets, and toasts render above them.
  useBottomOverlaySignal(open && holdsBottom);
}

export type ShellDialogProps = {
  /** Defaults to true, for dialogs that mount only while open. */
  open?: boolean;
  onClose: () => void;
  /** The dialog's accessible name, unless `labelledBy` points at its title. */
  label?: string;
  labelledBy?: string;
  /** What the × is called to a screen reader, e.g. "Close shortcuts". */
  closeLabel: string;
  /** The header's left side: usually an h2, or an h2 with a subtitle. */
  heading: ReactNode;
  /** A bordered header, for a dialog whose heading carries a subtitle. */
  headBordered?: boolean;
  /** Width of the card. */
  size?: 'default' | 'compact' | 'narrow';
  /**
   * The shortcuts sheet has its own scrolling card; everything else shares
   * the credits card.
   */
  family?: 'credits' | 'shortcut';
  /** Extra classes on the card, for a dialog's own module styles. */
  className?: string;
  /**
   * False while the dialog is doing something a stray tap would lose (an
   * upload in progress). Escape and the × still close it: those are
   * deliberate.
   */
  closeOnBackdrop?: boolean;
  /**
   * Render into this element instead of in place: out of a transformed
   * ancestor, or into the fullscreen element so the dialog stays visible.
   */
  portalTo?: Element | null;
  /** For a caller that reads or focuses inside the card itself. */
  dialogRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
};

export function ShellDialog({
  open = true,
  onClose,
  label,
  labelledBy,
  closeLabel,
  heading,
  headBordered = false,
  size = 'default',
  family = 'credits',
  className,
  closeOnBackdrop = true,
  portalTo,
  dialogRef,
  children,
}: ShellDialogProps) {
  const ownRef = useRef<HTMLDivElement | null>(null);
  const cardRef = dialogRef ?? ownRef;
  useShellDialog({ open, onClose, containerRef: cardRef });

  if (!open) return null;

  const cardClasses = [
    `stims-shell__${family}-card`,
    size === 'default' ? null : `stims-shell__credits-card--${size}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const headClasses = headBordered
    ? 'stims-shell__dialog-head stims-shell__dialog-head--bordered'
    : 'stims-shell__dialog-head';

  const tree = (
    // The backdrop is the pointer affordance for dismiss. Its keyboard
    // equivalents are Escape, dispatched to the innermost overlay by the
    // shared stack, and the × in the header. A keydown handler here would be
    // dead code: focus is trapped in the card, so the backdrop never gets one.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard dismiss is Escape, handled in useShellDialog
    // biome-ignore lint/a11y/noStaticElementInteractions: click-to-dismiss scrim; the dialog role belongs on the card it wraps
    <div
      className={`stims-shell__${family}-overlay`}
      data-shell-overlay="true"
      onClick={closeOnBackdrop ? onClose : undefined}
    >
      <div
        ref={cardRef}
        className={cardClasses}
        data-shell-dialog="true"
        // The dialog is the card, not the backdrop around it: the card is
        // what the focus trap fences, what takes initial focus, and what
        // `aria-modal` scopes. With the role on the backdrop, a screen reader
        // never announced the dialog's name.
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        // Focusable only as the landing spot for the trap's initial focus.
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={containDialogKeydown}
      >
        <div className={headClasses}>
          {heading}
          <DialogCloseButton label={closeLabel} onClose={onClose} />
        </div>
        {children}
      </div>
    </div>
  );

  return portalTo ? createPortal(tree, portalTo) : tree;
}
