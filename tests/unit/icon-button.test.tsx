/**
 * IconButton gives every icon-only button a name that a screen reader
 * hears and a sighted user can see without a mouse: the same text is the
 * accessible name and the label shown on hover, focus and press-and-hold.
 */
import { describe, expect, test } from 'bun:test';
import {
  ariaKeyShortcutsFor,
  shortcutHintFor,
} from '../../src/js/frontend/shortcut-registry.ts';
import { IconButton } from '../../src/js/frontend/ui/IconButton.tsx';
import { ToggleButton } from '../../src/js/frontend/ui/ToggleButton.tsx';
import { renderWorkspace } from '../frontend-harness.tsx';

describe('IconButton', () => {
  test('its name is both the accessible name and the shown label', () => {
    let clicks = 0;
    const view = renderWorkspace(
      <form>
        <IconButton
          label="Clear search"
          className="ctl-iconbtn"
          onClick={() => {
            clicks += 1;
          }}
        >
          ×
        </IconButton>
      </form>,
    );
    try {
      const button = view.byLabel('Clear search');
      if (!button) throw new Error('icon button did not render');
      expect(button.getAttribute('data-hint')).toBe('Clear search');
      expect(button.getAttribute('type')).toBe('button');
      expect(button.hasAttribute('title')).toBe(false);
      expect(button.classList.contains('ctl-iconbtn')).toBe(true);
      view.click(button);
      expect(clicks).toBe(1);
    } finally {
      view.dispose();
    }
  });

  test("with a command, the label names the command's key", () => {
    const view = renderWorkspace(
      <IconButton label="Next preset" actionId="next-preset">
        →
      </IconButton>,
    );
    try {
      const button = view.byLabel('Next preset');
      if (!button) throw new Error('icon button did not render');
      const key = shortcutHintFor('next-preset', {});
      expect(key).toBeTruthy();
      expect(button.getAttribute('data-hint')).toBe(`Next preset (${key})`);
      expect(button.getAttribute('aria-keyshortcuts')).toBe(
        ariaKeyShortcutsFor('next-preset', {}) ?? '',
      );
    } finally {
      view.dispose();
    }
  });

  test('a sentence-long label wraps; a short one stays on one line', () => {
    const view = renderWorkspace(
      <>
        <IconButton
          label="Hide live sliders"
          hint="Hide live sliders. Add live sliders in the menu brings them back."
        >
          ×
        </IconButton>
        <IconButton label="Share">↗</IconButton>
      </>,
    );
    try {
      expect(
        view.byLabel('Hide live sliders')?.getAttribute('data-hint-wrap'),
      ).toBe('true');
      expect(view.byLabel('Share')?.hasAttribute('data-hint-wrap')).toBe(false);
    } finally {
      view.dispose();
    }
  });

  test('a toggle with a hint gets the same label', () => {
    const view = renderWorkspace(
      <ToggleButton
        pressed
        aria-label="Remove Snakeskin from saved"
        hint="Remove from saved"
      >
        ★
      </ToggleButton>,
    );
    try {
      const star = view.byLabel('Remove Snakeskin from saved');
      expect(star?.getAttribute('data-hint')).toBe('Remove from saved');
      expect(star?.getAttribute('aria-pressed')).toBe('true');
    } finally {
      view.dispose();
    }
  });
});
