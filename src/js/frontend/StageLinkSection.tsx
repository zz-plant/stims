/** Settings row for letting an AI play here. The card on the stage does the
 * rest, so this closes the panel that would cover it. */
import { useSyncExternalStore } from 'react';
import {
  closeStageLink,
  getStageLinkState,
  isStageLinkOpen,
  offerStageLink,
  subscribeStageLink,
} from './stage-link/session.ts';

export function StageLinkSection({ onOpened }: { onOpened: () => void }) {
  const open = useSyncExternalStore(
    subscribeStageLink,
    isStageLinkOpen,
    () => false,
  );
  const { status } = useSyncExternalStore(
    subscribeStageLink,
    getStageLinkState,
  );
  return (
    <section className="ctl-section">
      <div className="ctl-section__head">
        <h3 className="ctl-section__title">Let your AI play here</h3>
      </div>
      <div className="ctl-row">
        <span className="ctl-row__text">
          <span className="ctl-row__label">Claude, ChatGPT and others</span>
          <span className="ctl-row__hint">
            {status === 'connected'
              ? 'Your AI is connected and can play music and visuals on this page.'
              : open
                ? 'The code is on the stage, waiting for your AI.'
                : 'Ask your AI app for music and visuals, and it plays them on this page. It needs a code from you first.'}
          </span>
        </span>
        <button
          type="button"
          className={open ? 'ctl-btn ctl-btn--quiet' : 'ctl-btn'}
          onClick={() => {
            if (open) {
              closeStageLink();
              return;
            }
            offerStageLink();
            onOpened();
          }}
        >
          {open ? 'Disconnect' : 'Set up'}
        </button>
      </div>
    </section>
  );
}
