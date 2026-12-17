/**
 * ToggleButton is the one spelling of an on/off control: it always renders
 * a plain button with aria-pressed, which the stylesheet keys "on" from.
 */
import { describe, expect, test } from 'bun:test';
import { ToggleButton } from '../../src/js/frontend/ui/ToggleButton.tsx';
import { renderWorkspace } from '../frontend-harness.tsx';

describe('ToggleButton', () => {
  test('reports its state as pressed, and is never a submit button', () => {
    let clicks = 0;
    const view = renderWorkspace(
      <form>
        <ToggleButton
          pressed
          className="ctl-chip"
          aria-label="Saved"
          onClick={() => {
            clicks += 1;
          }}
        >
          Saved
        </ToggleButton>
        <ToggleButton pressed={false} aria-label="All">
          All
        </ToggleButton>
      </form>,
    );
    try {
      const on = view.byLabel('Saved');
      const off = view.byLabel('All');
      if (!on || !off) throw new Error('toggle buttons did not render');
      expect(on.getAttribute('aria-pressed')).toBe('true');
      expect(off.getAttribute('aria-pressed')).toBe('false');
      expect(on.getAttribute('type')).toBe('button');
      expect(on.className).toBe('ctl-chip');
      view.click(on);
      expect(clicks).toBe(1);
    } finally {
      view.dispose();
    }
  });
});
