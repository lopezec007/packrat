// Ctrl+Enter (Cmd+Enter on a Mac) saves, wherever something is being filled in.
//
//   installSaveKey();     once, from app.js
//
// In a dialog it presses the dialog's main button, from any field of it: from
// a box of several lines too, where Enter alone starts a new line. Of dialogs
// on top of each other it is the top one's. A dialog whose main button is
// disabled, or that has none (it asks which of several things to do, or
// whether to delete something), is not answered by it.
//
// In a new row (the row that adds an entry to a list, a table's new row) it
// presses the row's ✓. That goes first in a dialog that has such a row in it
// (the lists' categories and statuses, a container's compartments): what is
// half typed is added, and pressed again the key is the dialog's own.
//
// Everything else that saves by itself takes the key where it is: the boxes in
// a row save on Enter whatever is held down with it, and the comments on a
// list are pages/list.js's.
//
// The key is caught on its way down, before the field it was pressed in sees
// it, so that a field with a use of its own for Enter does not save as well.

import { closePopover } from './widgets.js';

/** The dialog on top, or null. */
const topDialog = () => [...document.querySelectorAll('.modal-backdrop > .modal')].pop() ?? null;

/** Press the ✓ of a new row. */
const saveRow = (row) => row.querySelector('button.save')?.click();

function onKey(e) {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.isComposing) return;
  const target = e.target instanceof Element ? e.target : document.body;
  const dialog = topDialog();
  const row = target.closest('.row.new');
  if (!dialog && !row) return;
  const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.repeat) { take(); return; } // held down: once is enough

  if (row && (!dialog || dialog.contains(row))) {
    // An item being looked up: the key picks the one that is marked, as Enter does, and the row is saved with it.
    // (Not when a name nothing has was typed: that opens the New item dialog, which is then what is being filled
    // in. Nor in an empty box, where the one marked is only the first of them all.)
    if (target.matches('.combo-input[aria-expanded="true"]') && target.value.trim()) {
      setTimeout(() => { if (e.defaultPrevented && row.isConnected && topDialog() === dialog) saveRow(row); }, 0);
      return;
    }
    take();
    saveRow(row);
    return;
  }

  take();
  // (A list of choices opened from the dialog: what is ticked in it is taken as it stands.)
  closePopover();
  const adding = target.closest('.comp-add-row');
  if (adding && dialog.contains(adding) && adding.querySelector('.comp-new').value.trim()) { adding.querySelector('.comp-add').click(); return; }
  // A box that saves when it is left has to be left before the dialog goes.
  if (dialog.contains(target) && target.closest('.live-table, .comp-row')) target.blur();
  const main = dialog.querySelector('.modal-foot button.primary');
  if (main && !main.disabled) main.click();
}

export function installSaveKey() { window.addEventListener('keydown', onKey, true); }
