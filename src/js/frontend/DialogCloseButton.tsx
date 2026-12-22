import { UiIcon } from './UiIcon.tsx';
import { IconButton } from './ui/IconButton.tsx';

/**
 * The × in a shell dialog's header (`stims-shell__dialog-head`). It sits
 * beside the title so a long, scrolling card can be closed without reading to
 * its end; the side panels' close button carries the same Esc hint. The name
 * label opens below it, because the header is the top of the card.
 */
export function DialogCloseButton({
  label,
  onClose,
}: {
  /** What a screen reader hears, e.g. "Close shortcuts". */
  label: string;
  onClose: () => void;
}) {
  return (
    <IconButton
      className="cta-button ghost stims-shell__dialog-close"
      onClick={onClose}
      label={label}
      hint="Close (Esc)"
      hintAlign="end"
      hintSide="below"
      aria-keyshortcuts="Escape"
    >
      <UiIcon name="close" className="stims-icon-slot stims-icon-slot--sm" />
    </IconButton>
  );
}
