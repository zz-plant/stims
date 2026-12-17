import type { RefObject } from 'react';
import { CreditsPanel } from './CreditsPanel.tsx';
import { ShellDialog } from './ui/ShellDialog.tsx';

export function CreditsDialog({
  open,
  onClose,
  creditsRef,
}: {
  open: boolean;
  onClose: () => void;
  creditsRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <ShellDialog
      open={open}
      onClose={onClose}
      label="About Stims and credits"
      closeLabel="Close About Stims"
      heading={<h2 className="stims-credits-title">About Stims</h2>}
      dialogRef={creditsRef}
    >
      <CreditsPanel />
      <button type="button" className="cta-button ghost" onClick={onClose}>
        Close
      </button>
    </ShellDialog>
  );
}
