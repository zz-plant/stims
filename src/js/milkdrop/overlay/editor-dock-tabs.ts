/**
 * The editor dock's tabs: four groups along the top, and inside a group with
 * more than one pane, a second row that picks the pane.
 *
 * Eleven tabs in one strip ran past the panel at every width, so the last
 * ones could only be found by scrolling a strip with no scrollbar. Four fit
 * a phone. Panes are still opened by their own id (`select('shader')`), and
 * the group that holds one comes forward with it.
 *
 * Both rows are WAI-ARIA tablists: one Tab stop each, arrows move focus and
 * selection together.
 */
import { watchScrollerOverflow } from '../../ui/scroller-overflow.ts';

export type DockPane = {
  id: string;
  label: string;
  /** What the pane holds, for names a newcomer cannot guess. */
  hint?: string;
  content: HTMLElement;
};

export type DockGroup = {
  id: string;
  label: string;
  panes: DockPane[];
};

/** How a pane puts a number on its own tab. */
export type DockTabBadge = {
  /**
   * `danger` and `warning` are things to look at, so they also count on the
   * group's tab, which is all that shows while another group is open.
   * `muted` stays on the pane's own tab.
   */
  setCount: (count: number, tone: 'danger' | 'warning' | 'muted') => void;
};

export type DockTabs = {
  /** The four group tabs. */
  strip: HTMLElement;
  /** The open group, under the strip. */
  body: HTMLElement;
  /** Opens the pane with this id, bringing its group forward. */
  select: (paneId: string) => void;
  selected: () => string;
  badge: (paneId: string) => DockTabBadge;
  dispose: () => void;
};

const withCount = (label: string, count: number) =>
  count > 0 ? `${label} \u00b7 ${count}` : label;

function createTab(label: string, hint?: string): HTMLButtonElement {
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.textContent = label;
  if (hint) tab.title = hint;
  tab.setAttribute('role', 'tab');
  return tab;
}

function markSelected(tabs: HTMLButtonElement[], selected: number) {
  tabs.forEach((tab, index) => {
    tab.setAttribute('aria-selected', String(index === selected));
    tab.tabIndex = index === selected ? 0 : -1;
  });
}

/** Arrow, Home and End keys for one row of tabs. */
function addArrowKeys(
  row: HTMLElement,
  tabs: HTMLButtonElement[],
  open: (index: number) => void,
) {
  row.addEventListener('keydown', (event) => {
    const current = tabs.indexOf(event.target as HTMLButtonElement);
    if (current === -1) return;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (current + 1) % tabs.length;
        break;
      case 'ArrowLeft':
        next = (current - 1 + tabs.length) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    open(next);
    tabs[next].focus();
  });
}

export function createDockTabs(
  groups: DockGroup[],
  onSelect: (paneId: string) => void,
): DockTabs {
  const strip = document.createElement('div');
  strip.className = 'stims-editor__tabs';
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', 'Editor tools');
  const body = document.createElement('div');
  body.className = 'stims-editor__dock-body';

  const groupTabs: HTMLButtonElement[] = [];
  const paneTabs = new Map<string, HTMLButtonElement>();
  const subTabs: HTMLButtonElement[][] = [];
  const panels: HTMLElement[] = [];
  /** The pane each group shows when it comes forward: the last one used. */
  const openPane = groups.map(() => 0);
  let openGroup = 0;
  const alerts = new Map<string, number>();
  const overflowWatches = [watchScrollerOverflow(strip)];

  const paint = () => {
    markSelected(groupTabs, openGroup);
    groups.forEach((group, groupIndex) => {
      panels[groupIndex].hidden = groupIndex !== openGroup;
      if (group.panes.length === 1) return;
      markSelected(subTabs[groupIndex], openPane[groupIndex]);
      group.panes.forEach((pane, paneIndex) => {
        pane.content.hidden = paneIndex !== openPane[groupIndex];
      });
    });
    body.dataset.group = groups[openGroup].id;
    // A pane scrolled down must not leave the next one starting partway.
    body.scrollTop = 0;
  };

  const open = (groupIndex: number, paneIndex = openPane[groupIndex]) => {
    openGroup = groupIndex;
    openPane[groupIndex] = paneIndex;
    paint();
    onSelect(groups[groupIndex].panes[paneIndex].id);
  };

  groups.forEach((group, groupIndex) => {
    const [only] = group.panes;
    const single = group.panes.length === 1;
    const tab = createTab(
      group.label,
      single ? only.hint : group.panes.map((pane) => pane.label).join(', '),
    );
    tab.className = 'stims-editor__tab';
    tab.addEventListener('click', () => open(groupIndex));
    groupTabs.push(tab);
    strip.append(tab);

    for (const pane of group.panes) {
      pane.content.classList.add('stims-editor__pane');
      pane.content.id = `stims-editor-pane-${pane.id}`;
      pane.content.setAttribute('role', 'tabpanel');
      pane.content.setAttribute(
        'aria-labelledby',
        `stims-editor-tab-${pane.id}`,
      );
    }

    // A group of one is an ordinary tab over its pane, with no second row.
    if (single) {
      tab.id = `stims-editor-tab-${only.id}`;
      tab.dataset.pane = only.id;
      tab.setAttribute('aria-controls', only.content.id);
      paneTabs.set(only.id, tab);
      subTabs.push([]);
      panels.push(only.content);
      body.append(only.content);
      return;
    }

    tab.id = `stims-editor-group-${group.id}`;
    tab.dataset.group = group.id;
    const panel = document.createElement('div');
    panel.id = `stims-editor-group-panel-${group.id}`;
    panel.className = 'stims-editor__group';
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', panel.id);

    const row = document.createElement('div');
    row.className = 'stims-editor__subtabs';
    row.setAttribute('role', 'tablist');
    row.setAttribute('aria-label', group.label);
    const tabs = group.panes.map((pane, paneIndex) => {
      const paneTab = createTab(pane.label, pane.hint);
      paneTab.className = 'stims-editor__subtab';
      paneTab.id = `stims-editor-tab-${pane.id}`;
      paneTab.dataset.pane = pane.id;
      paneTab.setAttribute('aria-controls', pane.content.id);
      paneTab.addEventListener('click', () => open(groupIndex, paneIndex));
      paneTabs.set(pane.id, paneTab);
      return paneTab;
    });
    row.append(...tabs);
    addArrowKeys(row, tabs, (paneIndex) => open(groupIndex, paneIndex));
    overflowWatches.push(watchScrollerOverflow(row));
    subTabs.push(tabs);
    panel.append(row, ...group.panes.map((pane) => pane.content));
    panels.push(panel);
    body.append(panel);
  });
  addArrowKeys(strip, groupTabs, (groupIndex) => open(groupIndex));
  paint();

  const find = (paneId: string) => {
    for (const [groupIndex, group] of groups.entries()) {
      const paneIndex = group.panes.findIndex((pane) => pane.id === paneId);
      if (paneIndex !== -1) return { groupIndex, paneIndex };
    }
    return null;
  };

  return {
    strip,
    body,
    select: (paneId) => {
      const found = find(paneId);
      if (found) open(found.groupIndex, found.paneIndex);
    },
    selected: () => groups[openGroup].panes[openPane[openGroup]].id,
    badge: (paneId) => ({
      setCount: (count, tone) => {
        const found = find(paneId);
        const paneTab = paneTabs.get(paneId);
        if (!found || !paneTab) return;
        const group = groups[found.groupIndex];
        paneTab.textContent = withCount(
          group.panes[found.paneIndex].label,
          count,
        );
        paneTab.dataset.tone = tone;
        if (group.panes.length === 1) return;
        alerts.set(paneId, tone === 'muted' ? 0 : count);
        const total = group.panes.reduce(
          (sum, pane) => sum + (alerts.get(pane.id) ?? 0),
          0,
        );
        groupTabs[found.groupIndex].textContent = withCount(group.label, total);
      },
    }),
    dispose: () => {
      for (const stop of overflowWatches) stop();
    },
  };
}
