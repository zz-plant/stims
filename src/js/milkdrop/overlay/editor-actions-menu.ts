/**
 * The toolbar's "⋯" menu: jump, remix, keep for compare, import, download
 * and delete, with the arrow keys and Escape of a standard menu button.
 */
import { attachTwoStepConfirm } from '../../core/two-step-confirm.ts';
import { createEditorButton } from './editor-elements.ts';

export function createActionsMenu(actions: {
  onJumpToVariable: () => void;
  onRemix: () => void;
  onKeepAsA: () => void;
  onKeepAsB: () => void;
  onStopComparing: () => void;
  onImport: () => void;
  onExport: () => void;
  onDelete: () => void;
}): {
  element: HTMLElement;
  /** Shown only for a preset that can be deleted. */
  deleteButton: HTMLButtonElement;
  dispose: () => void;
} {
  const menuWrap = document.createElement('div');
  menuWrap.className = 'stims-editor__menu-wrap';
  const menu = document.createElement('div');
  menu.className = 'stims-editor__menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  const visibleMenuItems = (): HTMLButtonElement[] =>
    Array.from(
      menu.querySelectorAll<HTMLButtonElement>('.stims-editor__menu-item'),
    ).filter((item) => !item.hidden);
  const menuButton = createEditorButton('⋯', {
    variant: 'icon',
    title: 'Preset actions',
    ariaLabel: 'Preset actions',
    onClick: () => {
      menu.hidden = !menu.hidden;
      menuButton.setAttribute('aria-expanded', String(!menu.hidden));
      // Standard menu-button contract: opening the menu moves focus to
      // its first item so arrow keys work immediately.
      if (!menu.hidden) visibleMenuItems()[0]?.focus();
    },
  });
  menuButton.setAttribute('aria-haspopup', 'menu');
  menuButton.setAttribute('aria-expanded', 'false');

  const closeMenu = () => {
    if (menu.hidden) return;
    menu.hidden = true;
    menuButton.setAttribute('aria-expanded', 'false');
  };
  // Picking an item hides the row that holds focus, and the browser then
  // drops focus on the page. The button takes it first, before the action
  // runs, so one that moves focus itself (Jump to variable) still wins.
  const closeMenuToButton = () => {
    closeMenu();
    menuButton.focus();
  };
  const menuItem = (
    label: string,
    onClick: () => void,
    tone?: 'danger',
  ): HTMLButtonElement => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'stims-editor__menu-item';
    item.setAttribute('role', 'menuitem');
    // Menu items are reached with arrow keys, not Tab — the trigger is
    // the single tab stop for the whole widget.
    item.tabIndex = -1;
    item.textContent = label;
    if (tone) item.dataset.tone = tone;
    item.addEventListener('click', () => {
      closeMenuToButton();
      onClick();
    });
    return item;
  };
  // ArrowUp/ArrowDown/Home/End roving focus inside the open menu; the
  // handled keys are consumed so nothing upstream scrolls or navigates.
  menu.addEventListener('keydown', (event) => {
    // Tab leaves the menu, as in the stage's menus. Not consumed: from the
    // button, the browser's own Tab carries on to the next control.
    if (event.key === 'Tab') {
      closeMenuToButton();
      return;
    }
    const items = visibleMenuItems();
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = index < 0 ? 0 : (index + 1) % items.length;
        break;
      case 'ArrowUp':
        next =
          index < 0
            ? items.length - 1
            : (index - 1 + items.length) % items.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    items[next].focus();
  });
  const menuSeparator = document.createElement('div');
  menuSeparator.className = 'stims-editor__menu-sep';
  // Deleting removes the preset from the library for good, so the item
  // asks once, in place: the first press arms it, the second deletes. It
  // is built apart from menuItem because that closes the menu on press.
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'stims-editor__menu-item';
  deleteButton.setAttribute('role', 'menuitem');
  deleteButton.tabIndex = -1;
  deleteButton.dataset.tone = 'danger';
  deleteButton.dataset.action = 'editor-delete-preset';
  deleteButton.textContent = 'Delete preset';
  deleteButton.title =
    "Removes this preset from your library. This can't be undone.";
  attachTwoStepConfirm(deleteButton, {
    confirmLabel: 'Delete for good',
    onConfirm: () => {
      closeMenuToButton();
      actions.onDelete();
    },
  });
  deleteButton.hidden = true;
  // A navigation aid, not a preset action, so it leads the menu on its own.
  // It was a toolbar button, which pushed the menu off the panel.
  const jumpItem = menuItem('Jump to variable…', () =>
    actions.onJumpToVariable(),
  );
  jumpItem.dataset.action = 'editor-jump-variable';
  jumpItem.title = 'Find a variable and move the cursor to it';
  jumpItem.setAttribute('aria-keyshortcuts', 'Control+J Meta+J');
  const jumpShortcut = document.createElement('span');
  jumpShortcut.className = 'stims-editor__shortcut';
  jumpShortcut.textContent = '⌘/Ctrl+J';
  jumpShortcut.setAttribute('aria-hidden', 'true');
  jumpItem.append(jumpShortcut);
  const jumpSeparator = document.createElement('div');
  jumpSeparator.className = 'stims-editor__menu-sep';
  // "Remix" leads because the authoring lessons teach it by that name.
  const remixItem = menuItem('Remix: save a copy and edit it', () =>
    actions.onRemix(),
  );
  remixItem.title =
    'Adds a remix of this preset to your library and switches the stage to it';
  const exportItem = menuItem('Download .milk file', () => actions.onExport());
  exportItem.title =
    'Downloads the version on stage as a MilkDrop 2 .milk file';
  menu.append(
    jumpItem,
    jumpSeparator,
    remixItem,
    menuItem('Keep this as A, to compare', () => actions.onKeepAsA()),
    menuItem('Keep this as B, to compare', () => actions.onKeepAsB()),
    menuItem('Stop comparing A and B', () => actions.onStopComparing()),
    menuItem('Import preset files…', () => actions.onImport()),
    exportItem,
    menuSeparator,
    deleteButton,
  );
  menuWrap.append(menuButton, menu);

  // A menu that only closes by re-clicking its own trigger reads as stuck.
  const dismissMenu = (event: MouseEvent) => {
    if (!menuWrap.contains(event.target as Node)) closeMenu();
  };
  // Registered in the capture phase so an Escape aimed at the open menu is
  // consumed before the document-level bubble handler that closes the whole
  // editor panel — one press closes the menu, a second closes the panel.
  // With the menu closed the key is left alone entirely.
  const dismissMenuOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || menu.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    menuButton.focus();
  };
  document.addEventListener('pointerdown', dismissMenu);
  document.addEventListener('keydown', dismissMenuOnEscape, true);
  const dispose = () => {
    document.removeEventListener('pointerdown', dismissMenu);
    document.removeEventListener('keydown', dismissMenuOnEscape, true);
  };

  return { element: menuWrap, deleteButton, dispose };
}
