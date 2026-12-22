/**
 * When the preset list fails to load, Browse offers a second try instead of
 * leaving a page reload, which would drop the playing session, as the only
 * way back.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { BrowseSheetPanel } from '../../src/js/frontend/BrowseSheetPanel.tsx';
import { renderWorkspace } from '../frontend-harness.tsx';

describe('browse preset list load failure', () => {
  test('says the list did not load and retries on Try again', () => {
    let retries = 0;
    const rendered = renderWorkspace(createElement(BrowseSheetPanel), {
      engine: {
        catalog: [],
        filteredCatalog: [],
        catalogError: 'Network error',
        retryCatalogLoad: () => {
          retries += 1;
        },
      },
    });
    try {
      const alert = rendered.container.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("The preset list didn't load");
      const retry = [...rendered.container.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Try again',
      );
      rendered.click(retry);
      expect(retries).toBe(1);
    } finally {
      rendered.dispose();
    }
  });
});
