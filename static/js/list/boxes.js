// The view of a list: boxes within boxes. Every container is a box, tinted
// in the colour of the container's own status (which is its own: it does not
// follow what is inside), with a heading that carries the container's fields
// and a chip for each status found among the entries directly inside it.
// Inside it sit the boxes of the containers it holds, as a masonry of cards
// (list/masonry.js), and under them, where there is room, the items packed
// straight into it, as a list with all their fields: quantity and unit, category, where the item is
// stored, status and notes. A container's compartments are drawn as plain
// boxes of their own inside it, ahead of what is in no compartment; one that
// holds something opens and closes by the caret in its heading, and closed is
// its heading alone, with a chip for each status found in it. Every
// row is tinted by its status, so the page reads as a map of what is packed
// and what is not; each level of containers is framed and headed more
// lightly than the one around it. (The layout is the one Squirrel's budget
// item picker uses, with lists in place of its chips.)
//
//   const v = boxesView(st, act);     st and act are the controller's (pages/list.js)
//   v.el, v.render(), v.reflow(), v.pinHeadings(), v.showSelection(reveal), v.showHeading(id, compartment), v.updateRow(id),
//   v.key(event), v.focusDraft(), v.destroy()
//
// The cards of one parent (the boxes and compartments inside a container,
// or the top level) are in columns, each card directly under the one before
// it in its column; a card much taller than the others gets a column several
// tracks wide to itself, with what is in it in that many columns of its own
// (list/masonry.js says how they are chosen and when they stay put). How wide
// a column is to be is the reader's to say (st.colWidth, COL_WIDTH below):
// the page has as many columns as fit at that width, and they share its own,
// so the width asked for is the narrowest a column gets beside another.
//
// A row lays its fields out in one line when its box (or its column of rows)
// is wide enough and in two when it is not (css/list.css). Before an item's
// name stands its category's icon, if the category has one, and the first letter
// of its owner's name in the owner's colour, if it has one.
// st.showMeta turns the category and storage location (the places an item is stored in) off.
// Whether they are shown or not, and however short the row cuts them, resting
// the pointer on a row says where its item is stored, each place on a line of
// its own ("where an item is stored" below).
//
// Quantity, unit and notes are live controls that save when they change.
// While one has the focus the arrow keys and status keys belong to it; Enter
// or Escape gives them back to the list.
//
// Keys: the arrows move the selection to the nearest row in that direction
// (the page is two-dimensional, so they go by position); Home to the first
// row; End to the last row of the compartment the selection is in, and
// Ctrl+End to the last of its container ("the end of where the selection is"
// below); Space opens or closes the selected container; Enter
// edits the selected entry's quantity; Escape selects the container the
// selection is in, or nothing once it is at the top level.
//
// Dragging: an entry (a container by its heading, with everything in it) can
// be dragged onto another container's box, onto one of its compartments, or
// out to the top level; see "drag and drop" below.
//
// Linked lists (pages/list.js st.linked; model.js for where each is): a list
// this one links is a box, with that list's containers and items inside as
// they are on it. Their rows are the same rows, but only the status and the
// notes are this list's to change: the quantity and unit are read-only, there
// is nothing to remove or add, and nothing is dragged into or out of them.
// The box is at the top level, after the list's own boxes, or inside one of
// this list's containers (or a compartment of one), among the containers
// there: it is dragged there by its heading, or sent there with its Move
// button. A list that a linked list links is drawn inside that one's box,
// where that list has it. A linked list that has a container of its own (a
// first aid kit: l.root_id) is drawn as that container, with no box around
// it: the container's heading carries the link's mark and its menu.
//
// While a long list is scrolled, the headings of the container and the
// compartment being read stay at the top of the page, each under those of what
// it is in (st.sticky, "headings that stay in view" below).
//
// Drawing the list again leaves the page scrolled where it was (keepPlace):
// it only scrolls to follow the selection when a key moves that.
//
// Printing (css/list.css, @media print): the same boxes, set small and close,
// with an empty tick box in place of each status chip (.print-check) and the
// text boxes' values as plain text that can wrap (.print-text), the boxes in
// reading order (put back on beforeprint, list/masonry.js "Paper").

import { ref, nameOf, statuses, defaultStatus, statusColor, compartmentsOf, placesText, placesOf, categoryIcon, ownerChip } from '../state.js';
import { el, toast, plural, byText, fold, contrastText } from '../util.js';
import { icon } from '../icons.js';
import { combo, overlayOpen } from '../widgets.js';
import { statusChip, statusById } from '../status.js';
import { newItemDialog } from './additem.js';
import { itemMarks, hasWarning } from '../itemmarks.js';
import { masonry } from './masonry.js';
import { clashWith, copyName, compKey, above } from './model.js';

// Something that moves what is on the page (a row getting taller) waits for a click that is under way to end:
// between the press and the release, what the pointer is on must stay under it, or the click goes elsewhere.
// (Notes are saved when their box is left, which is as often as not by clicking the next thing.)
let pressed = false;
const held = [];
const released = () => { pressed = false; if (held.length) setTimeout(() => held.splice(0).forEach((fn) => fn()), 0); };
window.addEventListener('pointerdown', () => { pressed = true; }, true);
for (const type of ['pointerup', 'pointercancel', 'dragstart', 'dragend', 'blur']) window.addEventListener(type, released, true);
function afterClick(fn) { if (pressed) held.push(fn); else fn(); }

/**
 * How wide a column of boxes is to be, in pixels (st.colWidth; the stylesheet's --card-min, which the layout
 * reads): `initial` until the reader says otherwise, from `min` (less, and a row has no room for its fields)
 * to `most`; the slider that sets it goes up to `max`, and in steps of `step`.
 */
export const COL_WIDTH = { initial: 500, min: 300, max: 1600, most: 4000, step: 10 };

/** A width within those bounds, from whatever was stored or typed (anything that is no number: the initial one). */
export function normalizeColWidth(value) {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (value == null || !Number.isFinite(n)) return COL_WIDTH.initial;
  return Math.min(COL_WIDTH.most, Math.max(COL_WIDTH.min, Math.round(n / COL_WIDTH.step) * COL_WIDTH.step));
}

export function boxesView(st, act) {
  const root = el('div', { class: 'pack', role: 'tree' });
  const cards = masonry();
  let rowEls = new Map(); // entry id -> its row element (a container's heading is its row)
  let draft = null;       // the add-entry row's handle, while it is open

  const isContainer = (n) => !!n.item?.is_container;
  /** Is this container drawn open (its contents showing)? */
  const isOpen = (n) => (n.children.some((c) => c.show) || linksIn(n).length > 0) && (st.filtering || !st.collapsed.has(n.id));
  /** The links drawn in a place (a container node, a link, or the tree itself): all of them, or while a filter is on those with a match. */
  const linksIn = (place) => place.links.filter((k) => k.show || !st.filtering);

  // ---------------------------------------------------------------- rows

  /** A text box that saves when it changes; Enter commits, Escape puts the old value back. */
  function liveInput(attrs, { get, save }) {
    const input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs, class: `cell-input ${attrs.class || ''}`.trim() });
    input.value = get();
    input.addEventListener('change', async () => {
      const ok = await save(input.value.trim());
      if (ok === false) { input.value = get(); return; }
      input.value = get();
      const cell = input.closest('.row > *');
      if (cell) { cell.classList.remove('saved'); void cell.offsetWidth; cell.classList.add('saved'); }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); input.value = get(); input.blur(); }
    });
    return input;
  }

  function parseQuantity(text) {
    const s = text.replace(/[,\s]/g, '');
    if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 2147483647) return null;
    return Number(s);
  }

  /**
   * What is directly inside a container, in brief: a chip for each status
   * found among those entries (the worst first, by the statuses' rank), each
   * with how many have it. What is inside the containers within it is theirs
   * to report. The statuses' names show where there is room (css/list.css);
   * the tooltip always says them. (.inside-total, the number of entries inside
   * at every depth, is what paper shows instead.)
   *
   * n: a container's node, or as much of one for a compartment (compartmentInside): {name, children,
   * links, size}.
   */
  function insideChips(n) {
    const counts = new Map();
    for (const c of n.children) counts.set(c.row.status_id, (counts.get(c.row.status_id) || 0) + 1);
    const present = statuses().filter((s) => counts.has(s.id));
    const deeper = n.size - n.children.length;
    return el('span', {
      class: 'inside',
      title: (present.length ? `Directly inside ${n.name}: ${present.map((s) => `${counts.get(s.id)} ${s.name}`).join(', ')}.` : `Nothing is directly inside ${n.name}.`)
        + (deeper ? ` (And ${plural(deeper, 'entry', 'entries')} inside the containers${n.links.length ? ' and linked lists' : ''} in it.)` : ''),
    },
      present.map((s) => el('span', { class: 'inside-chip', style: `--c: ${s.color}; --t: ${contrastText(s.color)}`, dataset: { status: s.id } },
        el('span', { class: 'inside-count' }, counts.get(s.id)), el('span', { class: 'inside-name' }, s.name))),
      el('span', { class: 'inside-total' }, n.size));
  }

  /** One entry as a row: a container's heading, or an item in a list. */
  function entryRow(n) {
    const row = n.row;
    const container = isContainer(n);
    const open = container && (isOpen(n) || sectionsOpen(n));
    // An entry of a linked list: here only its status and notes are changed.
    const linked = row.linked != null;
    const from = linked ? st.linked.find((l) => l.list_id === row.linked)?.name ?? 'the linked list' : '';
    // The container a linked list is drawn as (its own top-level container): its heading is the link's too.
    const asLink = n.link && n.link.root === n ? n.link : null;
    // The list's own container (pages/list.js "List's container…"), on the list itself.
    const isRoot = !linked && container && n.parent == null && st.list.root_id === n.id;

    const caret = !container ? null : n.children.length || n.links.length
      ? el('button', {
        type: 'button', class: 'caret', 'aria-expanded': String(open), disabled: st.filtering,
        'aria-label': open ? `Close ${n.name}` : `Open ${n.name}`,
        title: st.filtering ? 'Every match is shown while the filter is on' : open ? 'Close' : `Open (${plural(n.size, 'entry', 'entries')} inside)`,
        onClick: (e) => { e.stopPropagation(); act.toggle(n); },
      })
      : el('span', { class: 'caret-space' });
    const nameCell = el('div', { class: 'name' },
      caret,
      container ? el('span', { class: 'box-mark', title: 'A container: other items can be packed inside it' }, icon('box', { size: 14 })) : null,
      categoryIcon(n.item?.item_category_id),
      ownerChip(n.item),
      // (An item with a warning is drawn in red; the sign after its name says what the warning is. The name
      // in full, should the row cut it short, is in what shows under the pointer: showTip.)
      el('span', { class: 'item-name', dataset: n.item?.warnings ? { warning: n.item.warnings } : {} }, n.name),
      ...itemMarks(n.item),
      asLink ? el('a', {
        class: 'pk-link-pill', href: `#/list?id=${asLink.id}`, draggable: 'false',
        title: `The linked list “${asLink.l.name}”, shown as its container. Open it: what is on it is changed there.`,
        onClick: (e) => e.stopPropagation(),
      }, icon('link', { size: 12 }), el('span', {}, fold(asLink.l.name) === fold(n.name) ? 'linked list' : asLink.l.name)) : null,
      isRoot ? el('span', { class: 'pk-root-pill', title: 'The list’s container: where this list is linked, this container is shown in place of a box for the list. (⋯ › List’s container… changes it.)' }, 'the list') : null,
      n.children.length ? insideChips(n) : null);

    const qty = liveInput({ class: 'num qty-input', inputmode: 'numeric', 'aria-label': `Quantity of ${n.name}`, title: linked ? `Quantity: changed on “${from}”` : 'Quantity', readonly: linked, tabindex: linked ? -1 : null }, {
      get: () => String(row.quantity),
      save: async (text) => {
        const v = parseQuantity(text);
        if (v == null) { toast('Quantity must be a whole number from 1 up.'); return false; }
        if (v === row.quantity) return true;
        const ok = await act.edit(n.id, { quantity: v });
        onPaper();
        return ok;
      },
    });
    const unit = liveInput({ class: 'unit-input', maxlength: 127, placeholder: linked ? '' : 'unit', 'aria-label': `Unit of ${n.name}`, title: linked ? `Unit: changed on “${from}”` : 'For when the quantity is not a simple count: kg, pairs…', readonly: linked, tabindex: linked ? -1 : null }, {
      get: () => row.unit ?? '',
      save: async (text) => {
        if (text === (row.unit ?? '')) return true;
        const ok = await act.edit(n.id, { unit: text || null });
        onPaper();
        return ok;
      },
    });
    // (A linked entry's notes are this list's own once some are typed; cleared, the notes it has on its own list show again.)
    const notes = liveInput({ class: 'notes-input', maxlength: 255, placeholder: 'notes', 'aria-label': `Notes on ${n.name}`,
      title: linked ? `Notes, for this list only. Cleared, they are the notes the entry has on “${from}”${row.source_notes ? `: ${row.source_notes}` : ' (none)'}` : 'Notes' }, {
      get: () => row.notes ?? '',
      save: async (text) => {
        if (text === (row.notes ?? '')) return true;
        const ok = await act.edit(n.id, { notes: text || null });
        // (Notes have a line of their own on a row that has some, css/list.css: the row gets taller or shorter.)
        afterClick(() => notes.closest('.row.entry')?.classList.toggle('has-notes', !!row.notes));
        onPaper();
        return ok;
      },
    });
    // The same values as plain text, for paper: a text box cannot wrap, and would cut a long note short.
    const qtyText = el('span', { class: 'print-text print-qty' });
    const notesText = el('span', { class: 'print-text print-notes' });
    function onPaper() {
      qtyText.textContent = row.unit ? `${row.quantity} ${row.unit}` : String(row.quantity);
      notesText.textContent = row.notes ?? '';
    }
    onPaper();

    const status = statusById(row.status_id);
    // (The tooltip names the status: the chip has room for about seven characters of a name, and cuts a longer one short.)
    const chip = statusChip(status, { title: `${n.name} is ${status?.name ?? 'Unknown'}: click to change it, or select the row and press a status’s key`, onClick: (e) => { e.stopPropagation(); act.select(n.id, { reveal: false }); act.openStatusMenu(chip, n); } });

    const category = nameOf('item_categories', n.item?.item_category_id);
    const location = placesText(n.item);
    const actions = el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'edit-item', title: 'Edit the item itself (its name, category, where it is stored, warning, comments…)', 'aria-label': `Edit the item ${n.name}`, onClick: (e) => { e.stopPropagation(); act.select(n.id, { reveal: false }); act.editItem(row.item_id); } }, icon('edit', { size: 14 })),
      // (Only shown in the phone layout, css/list.css: anywhere else an entry is moved by dragging it.)
      linked ? null : el('button', { type: 'button', class: 'move', title: 'Move into another container…', 'aria-label': `Move ${n.name}`, 'aria-haspopup': 'menu', onClick: (e) => { e.stopPropagation(); act.select(n.id, { reveal: false }); act.openMoveMenu(e.currentTarget, n); } }, icon('move', { size: 14 })),
      // (A linked list drawn as this container: what is done with the link is under one button.)
      asLink && asLink.l.direct ? el('button', { type: 'button', class: 'link-menu', title: `The linked list “${asLink.l.name}”: move, copy or unlink it…`, 'aria-label': `Linked list ${asLink.l.name}`, 'aria-haspopup': 'menu', onClick: (e) => { e.stopPropagation(); act.select(n.id, { reveal: false }); act.openLinkMenu(e.currentTarget, asLink); } }, icon('link', { size: 14 })) : null,
      linked ? null : el('button', { type: 'button', class: 'danger delete', title: 'Remove from the list', 'aria-label': `Remove ${n.name}`, onClick: (e) => { e.stopPropagation(); act.remove(n.id); } }, icon('trash', { size: 14 })),
      // (The same + as a compartment's, and as plain to see, at the end of the heading as that one is: both add an item to the place they are the heading of.)
      container && !linked ? el('button', { type: 'button', class: 'add-here add-inside', title: `Add an item to ${n.name}`, 'aria-label': `Add an item to ${n.name}`, onClick: (e) => { e.stopPropagation(); act.select(n.id, { reveal: false }); act.startAdd(n.id); } }, icon('plus', { size: 14 })) : null);

    const rowEl = el('div', {
      class: `row entry${container ? ' container' : ''}${linked ? ' linked' : ''}${asLink ? ' as-link' : ''}${n.match ? '' : ' dim'}${n.id === st.selected ? ' selected' : ''}${row.notes ? ' has-notes' : ''}${hasWarning(n.item) ? ' has-warning' : ''}`,
      role: 'treeitem', draggable: linked ? 'false' : 'true', 'aria-selected': String(n.id === st.selected), 'aria-level': n.depth + 1,
      'aria-expanded': n.children.length || n.links.length ? String(open) : null,
      style: `--c: ${statusColor(row.status_id)}`,
      dataset: { id: n.id, item: row.item_id, name: n.name, depth: n.depth, status: row.status_id },
    },
      nameCell,
      el('div', { class: 'qty ed' }, qty, unit, qtyText),
      el('div', { class: 'meta' },
        el('span', { class: 'category', title: `Category: ${category}` }, category),
        el('span', { class: 'location' }, location)),
      // (On paper the chip gives way to a box to tick.)
      el('div', { class: 'status' }, chip, el('span', { class: 'print-check', 'aria-hidden': 'true' })),
      el('div', { class: 'notes ed' }, notes, notesText),
      actions);
    rowEl.addEventListener('click', () => act.select(n.id, { reveal: false }));
    rowEl.addEventListener('focusin', () => act.select(n.id, { reveal: false }));
    if (container) nameCell.addEventListener('dblclick', () => act.toggle(n));
    rowEls.set(n.id, rowEl);
    return rowEl;
  }

  // ---------------------------------------------------------------- the add-entry row

  /**
   * The library items that can go into `container` (a container's entry id, or null for the top level): all
   * of them, but for the container's own item (nothing goes straight into another of itself). An item that is
   * already in this place can go in again with other notes (wool socks beside cotton ones), and a container
   * that is already on the list, anywhere, can go on again as another copy with notes of its own (a second
   * packing cube); the choice says so, and save() checks the notes.
   */
  function addable(container) {
    const here = new Set(st.rows.filter((r) => (r.parent_id ?? null) === container).map((r) => r.item_id));
    const onList = new Set(st.rows.map((r) => r.item_id));
    const self = container == null ? null : st.tree.nodes.get(container)?.row.item_id;
    const already = (it) => (it.is_container && onList.has(it.id) ? ' · already on this list' : here.has(it.id) ? ' · already here' : '');
    return ref.items
      .filter((it) => it.id !== self)
      .sort((a, b) => byText(a.name, b.name))
      .map((it) => ({
        value: it.id, label: it.name,
        hint: `${nameOf('item_categories', it.item_category_id)}${it.is_container ? ' · container' : ''}${already(it)}`,
      }));
  }

  function draftRow(container, compartment = null) {
    const parent = container == null ? null : st.tree.nodes.get(container);
    let busy = false;
    // What has been typed into the item box without an item being picked. The search box empties itself when
    // the focus leaves it with nothing picked (and after a Cancel in the New item dialog); what was typed is
    // put back, so that a name is not lost to a click on another field or on the tick: see keepTyped.
    let typed = '';

    /**
     * Make the library item of a new name (the search box's "Create", and save() for a name that was typed
     * and left). Resolves to the choice to pick, {value, label}, or null: nothing was made, or the dialog
     * put the item on the list itself.
     */
    async function createItem(text) {
      // A name the library already has is only missing from the choices when it is this container's own.
      const existing = ref.items.find((it) => fold(it.name) === fold(text));
      if (existing) {
        if (existing.id !== parent?.row.item_id) return { value: existing.id, label: existing.name };
        toast(`“${existing.name}” cannot go inside another “${existing.name}”.`, { info: true });
        return null;
      }
      // The dialog takes the entry's own fields too (starting with what this row has), makes the item and puts it on the list.
      let asked = null; // the entry's fields as the dialog had them when it made the item
      const made = await newItemDialog(text, {
        entry: {
          where: parent ? `in ${where}` : 'at the top level',
          quantity: qty.value.trim(), unit: unit.value, notes: notes.value, status_id: Number(status.value),
          add: (item, fields) => { asked = fields; return act.add({ item_id: item.id, parent_id: container, compartment_id: compartment, ...fields }); },
        },
      });
      // Cancelled: the name is still in the box (once the search box has emptied it), to pick or change.
      if (!made) { setTimeout(keepTyped, 0); return null; }
      // On the list: the row is drawn again in its place, emptied for the next item.
      if (made.row) { reset(); queueMicrotask(() => focusDraft()); return null; }
      // Not on it after all, which the list has said why: the item is in the library, and picked here to try
      // again, with what the dialog was given for the entry.
      if (asked) {
        qty.value = String(asked.quantity);
        unit.value = asked.unit ?? '';
        notes.value = asked.notes ?? '';
        status.value = String(asked.status_id);
      }
      return { value: made.item.id, label: made.item.name };
    }

    const picker = combo({
      options: () => addable(container), inputClass: 'cell-input',
      placeholder: container == null ? 'Item to add at the top level: type to search the library' : 'Item: type to search the library',
      onChange: () => { typed = ''; picker.input.classList.remove('invalid'); notes.classList.remove('invalid'); describe(); },
      onCreate: createItem,
    });
    /** Put what was typed back into the item box, when the box has been emptied with no item picked. */
    function keepTyped() {
      if (picker.value == null && typed.trim() && picker.input.value === '') picker.input.value = typed;
    }
    // (After the search box's own listeners, which is the order they run in.)
    picker.input.addEventListener('input', () => { typed = picker.input.value; });
    picker.input.addEventListener('blur', keepTyped);
    // Escape in the box is the one way to throw what was typed away on purpose.
    picker.input.addEventListener('keydown', (e) => { if (e.key === 'Escape') typed = ''; });
    const where = parent ? `${copyName(st.tree, parent)}${compartment != null ? `, ${nameOf('compartments', compartment)}` : ''}` : '';
    picker.input.setAttribute('aria-label', parent ? `Item to add inside ${where}` : 'Item to add to the list');
    const qty = el('input', { type: 'text', class: 'cell-input num qty-input', value: '1', inputmode: 'numeric', 'aria-label': 'Quantity' });
    const unit = el('input', { type: 'text', class: 'cell-input unit-input', maxlength: 127, placeholder: 'unit', 'aria-label': 'Unit' });
    const notes = el('input', { type: 'text', class: 'cell-input notes-input', maxlength: 255, placeholder: 'Notes', 'aria-label': 'Notes' });
    const status = el('select', { class: 'cell-select', 'aria-label': 'Status' }, statuses().map((s) => el('option', { value: String(s.id) }, s.name)));
    // Every entry starts with the default status, whatever the one before it was given.
    const startStatus = () => { status.value = String(defaultStatus()?.id ?? ''); };
    startStatus();
    const category = el('span', { class: 'category' });
    const location = el('span', { class: 'location' });
    function describe() {
      const it = ref.by.items.get(picker.value);
      // A container the list already has goes on again as another copy, which its notes tell from the others.
      notes.placeholder = it?.is_container && st.rows.some((r) => r.item_id === it.id) ? 'Notes to tell this one apart' : 'Notes';
      category.textContent = it ? nameOf('item_categories', it.item_category_id) : '';
      location.textContent = it ? placesText(it) : '';
    }

    async function save() {
      if (busy) return;
      const itemId = picker.value;
      const n = parseInt(qty.value.replace(/[,\s]/g, ''), 10);
      const badQty = !/^\d+$/.test(qty.value.replace(/[,\s]/g, '')) || n < 1;
      picker.input.classList.toggle('invalid', itemId == null);
      qty.classList.toggle('invalid', badQty);
      if (itemId == null) {
        // A name was typed and no item picked (it was left for another field, or for the tick). It is still
        // here. A name the library has nothing like is a new item's: the New item dialog, as "Create" in the
        // list of choices would open. Anything else is for the list of choices to settle.
        keepTyped();
        const text = picker.input.value.trim();
        if (!text) { toast('Pick the item to add (type a new name to create it).'); picker.focus(); return; }
        const words = fold(text).split(/\s+/).filter(Boolean);
        if (ref.items.some((it) => words.every((w) => fold(it.name).includes(w)))) {
          toast(`“${text}” is not one item yet: pick the item from the list, or choose Create to make a new one.`);
          picker.focus();
          return;
        }
        if (busy) return;
        busy = true;
        let made = null;
        try { made = await createItem(text); } finally { busy = false; }
        // (An item made but not put on the list is picked, for the tick to try again.)
        if (made) { typed = ''; picker.setValue(made.value); picker.input.classList.remove('invalid'); describe(); }
        return;
      }
      if (badQty) { toast('Quantity must be a whole number from 1 up.'); qty.focus(); return; }
      // The item may be here already (a container: on the list already, anywhere): then only with other notes
      // (the server says the same, should the list have changed meanwhile).
      const text = notes.value.trim();
      const clash = clashWith(st.rows, { item_id: itemId, parent_id: container, notes: text });
      if (clash) {
        const it = ref.by.items.get(itemId);
        const name = it?.name ?? 'This item';
        notes.classList.add('invalid');
        if (it?.is_container) {
          toast(text
            ? `“${name}” is a container and is already on this list with the same notes: give this one different notes to tell the two apart.`
            : `“${name}” is a container and is already on this list with no notes: give this one notes to tell the two apart.`);
        } else {
          toast(text
            ? `“${name}” is already in this place with the same notes: change its quantity instead, or give this one different notes.`
            : `“${name}” is already in this place with no notes: change its quantity instead, or give this one notes.`);
        }
        notes.focus();
        return;
      }
      busy = true;
      // On success the list is drawn again with this row still in its place, emptied for the next item.
      const row = await act.add({
        item_id: itemId, parent_id: container, compartment_id: compartment, quantity: n, unit: unit.value.trim() || null,
        status_id: Number(status.value), notes: text || null,
      });
      busy = false;
      if (row) { reset(); focusDraft(); }
    }

    /** Empty the row for the next entry: every field as it starts out, the status too. */
    function reset() {
      typed = '';
      picker.setValue(null);
      qty.value = '1';
      unit.value = '';
      notes.value = '';
      startStatus();
      for (const input of [picker.input, qty, notes]) input.classList.remove('invalid');
      describe();
    }

    const rowEl = el('div', { class: 'row entry new', dataset: { draft: container ?? '' } },
      el('div', { class: 'name ed' }, picker.el),
      el('div', { class: 'qty ed' }, qty, unit),
      el('div', { class: 'meta' }, category, location),
      el('div', { class: 'status ed' }, status),
      el('div', { class: 'notes ed' }, notes),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'primary save', title: 'Add (Enter)', 'aria-label': 'Add the entry', onClick: save }, icon('check', { size: 14 })),
        el('button', { type: 'button', class: 'cancel', title: 'Done adding (Escape)', 'aria-label': 'Done adding', onClick: () => act.cancelAdd() }, icon('x', { size: 14 }))));
    for (const input of [qty, unit, notes]) input.addEventListener('input', () => input.classList.remove('invalid'));
    // Enter adds and Escape closes from anywhere in the row. (The item
    // picker takes both for itself while its list is showing, and marks the
    // event as handled.)
    rowEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      if (e.key === 'Escape') { e.preventDefault(); act.cancelAdd(); }
      else if (e.key === 'Enter' && !e.target.closest('button') && e.target.tagName !== 'SELECT') { e.preventDefault(); save(); }
    });
    return { el: rowEl, container, compartment, focus: () => picker.focus() };
  }

  function focusDraft() { if (draft) draft.focus(); }

  // ---------------------------------------------------------------- boxes

  /** The compartments of a container that are drawn: all of them, or while a filter is on only those with a match in them. */
  const sectionsOf = (n, kids) => compartmentsOf(n.row.item_id)
    .filter((c) => !st.filtering || kids.some((k) => k.compartment === c.id) || linksIn(n).some((k) => k.compartment === c.id) || isAdding(n.id, c.id));

  /** Is the add-entry row open in this place (a container's entry id, or null for the top level; and a compartment)? */
  const isAdding = (container, compartment = null) => !!st.adding && st.adding.container === container && (st.adding.compartment ?? null) === compartment;
  /** An empty container still shows its compartments (somewhere to add to), unless it was closed. */
  const sectionsOpen = (n) => !n.children.length && !n.links.length && !st.filtering && !st.collapsed.has(n.id) && compartmentsOf(n.row.item_id).length > 0;

  /**
   * A list of rows, with the add-entry row first when it belongs here. {tail}: the items of a place
   * that has boxes too, which the layout puts under them where there is room (list/masonry.js, "The items").
   */
  const list = (rows, draftEl = null, { tail = false } = {}) => el('div', { class: `pk-list${tail ? ' pk-tail' : ''}`, role: 'group' }, draftEl, rows.map(entryRow));

  /** Is this compartment of a container drawn open? (Every match is in view while a filter is on.) */
  const compartmentOpen = (n, c) => st.filtering || !st.closedComps.has(compKey(n.id, c.id));

  /**
   * What is in a closed compartment, in brief, as a container's heading says what is in it (insideChips):
   * a chip for each status among the entries directly in it. A compartment that only holds linked lists
   * has no entry of its own to make a chip of, and says how many entries those have.
   */
  function compartmentInside(n, c, kids, links) {
    const size = kids.reduce((sum, k) => sum + 1 + k.size, 0) + links.reduce((sum, k) => sum + k.size, 0);
    const chips = insideChips({ name: `${c.name} of ${n.name}`, children: kids, links, size });
    return kids.length ? chips : [el('span', { class: 'pk-comp-count' }, plural(size, 'entry', 'entries')), chips];
  }

  /**
   * One compartment of a container: a plain box with the compartment's name,
   * holding the containers and the items that are in it. One that holds
   * something opens and closes (the caret in its heading, or a double click
   * on the heading): closed, it is its heading alone, which then says in
   * brief what is in it. (The add-entry row is drawn in it either way: it is
   * opened to add to, and may be closed again over what is being typed.)
   */
  function section(n, c, kids, draftFor) {
    const links = linksIn(n).filter((k) => k.compartment === c.id);
    const holds = kids.length > 0 || links.length > 0;
    const open = compartmentOpen(n, c);
    const shown = open ? kids : [];
    const boxes = shown.filter(isContainer), items = shown.filter((k) => !isContainer(k));
    const shownLinks = open ? links : [];
    const adding = isAdding(n.id, c.id);
    if (adding) draft = draftFor(n.id, c.id);
    const toggle = (e) => {
      // (Drawn again, the caret that was pressed is a new one. Pressed with the keyboard, it keeps the focus;
      // clicked, it gives the keys back to the list, as a container's does.)
      const byKey = e.type === 'click' && e.detail === 0;
      act.toggleCompartment(n, c.id);
      if (byKey) root.querySelector(`.pk-comp[data-container="${n.id}"][data-compartment="${c.id}"] > .pk-comp-head > .caret`)?.focus({ preventScroll: true });
    };
    const head = el('div', { class: 'pk-comp-head' },
      holds ? el('button', {
        type: 'button', class: 'caret', 'aria-expanded': String(open), disabled: st.filtering,
        'aria-label': open ? `Close ${c.name} of ${n.name}` : `Open ${c.name} of ${n.name}`,
        title: st.filtering ? 'Every match is shown while the filter is on' : open ? 'Close' : 'Open',
        onClick: (e) => { e.stopPropagation(); toggle(e); },
      }) : el('span', { class: 'caret-space' }), // (the names of a container's compartments line up, as its rows' do)
      el('span', { class: 'pk-comp-name', title: `A compartment of ${n.name}` }, c.name),
      !holds ? el('span', { class: 'pk-comp-empty' }, 'empty') : open ? null : compartmentInside(n, c, kids, links),
      n.row.linked != null ? null : el('button', {
        type: 'button', class: 'add-here add-to-compartment', title: `Add an item to ${c.name}`, 'aria-label': `Add an item to ${c.name} of ${n.name}`,
        onClick: (e) => { e.stopPropagation(); act.startAdd(n.id, c.id); },
      }, icon('plus', { size: 14 })));
    if (holds) head.addEventListener('dblclick', (e) => { if (!st.filtering && !e.target.closest('button')) toggle(e); });
    // (container: the entry of the container this is a compartment of. Two copies of a container have the
    // same compartments, so what the layout remembers a compartment's cards by names the copy too.)
    return el('section', {
      class: `pk-comp${holds && !open && !adding ? ' closed' : ''}`, 'aria-label': `${c.name} of ${n.name}`,
      dataset: { compartment: c.id, name: c.name, container: n.id, key: `k${c.id}` },
    },
      head,
      adding ? list([], draft.el) : null,
      boxes.length || shownLinks.length ? el('div', { class: 'pk-boxes', dataset: { parent: `c${n.id}k${c.id}` } }, boxes.map((b) => box(b, draftFor)), shownLinks.map(linkBox)) : null,
      items.length ? list(items, null, { tail: boxes.length > 0 || shownLinks.length > 0 }) : null);
  }

  /**
   * A container as a box: its heading, the add-entry row when something is
   * being added to it, its compartments and the boxes of the containers
   * that are in none of them, then the items packed straight into it.
   */
  function box(n, draftFor) {
    const open = isOpen(n) || sectionsOpen(n);
    const kids = open ? n.children.filter((c) => c.show) : [];
    const sections = open ? sectionsOf(n, kids) : [];
    const loose = kids.filter((k) => k.compartment == null);
    const boxes = loose.filter(isContainer), items = loose.filter((c) => !isContainer(c));
    // The lists linked into it, in no compartment: boxes among its containers'.
    const links = open ? linksIn(n).filter((k) => k.compartment == null) : [];
    const adding = isAdding(n.id);
    if (adding) draft = draftFor(n.id, null);
    const head = entryRow(n);
    const body = el('div', { class: 'pk-body' },
      adding ? list([], draft.el) : null,
      sections.length || boxes.length || links.length ? el('div', { class: 'pk-boxes', dataset: { parent: `c${n.id}` } },
        sections.map((c) => section(n, c, kids.filter((k) => k.compartment === c.id), draftFor)),
        boxes.map((b) => box(b, draftFor)), links.map(linkBox)) : null,
      items.length ? list(items, null, { tail: sections.length > 0 || boxes.length > 0 || links.length > 0 }) : null);
    return el('section', {
      class: `pk-box${body.childElementCount ? '' : ' closed'}`, style: `--c: ${statusColor(n.row.status_id)}`,
      // level: how deep the container is, for the framing (0 = the outermost; 3 stands for anything deeper).
      'aria-label': n.name, dataset: { box: n.id, container: n.id, level: Math.min(n.depth, 3), key: `b${n.id}` },
    }, head, body.childElementCount ? body : null);
  }

  /** A link, drawn: as the linked list's own container when it has one, or as a box for the list. */
  const linkBox = (k) => (k.root ? rootedBox(k) : linkedBox(k));

  /** The buttons of a link's heading: only for a list this one links itself (another is moved and unlinked on the list that links it). */
  const linkButtons = (k) => (!k.l.direct ? [] : [
    el('button', { type: 'button', class: 'move-link', title: `Move ${k.l.name} into a container of this list, or out of one… (or drag it there by this heading)`, 'aria-label': `Move ${k.l.name}`, 'aria-haspopup': 'menu', onClick: (e) => { e.stopPropagation(); act.openLinkMoveMenu(e.currentTarget, k); } }, icon('move', { size: 14 })),
    el('button', { type: 'button', class: 'copy-link', title: `Make ${k.l.name} a copy: its entries become this list’s own, and it is no longer linked`, 'aria-label': `Make ${k.l.name} a copy`, onClick: (e) => { e.stopPropagation(); act.copyLink(k.id); } }, icon('copy', { size: 14 })),
    el('button', { type: 'button', class: 'unlink', title: `Unlink ${k.l.name}: stop showing its entries here`, 'aria-label': `Unlink ${k.l.name}`, onClick: (e) => { e.stopPropagation(); act.unlink(k.id); } }, icon('x', { size: 14 })),
  ]);

  /**
   * A list this one links, as a box: its name (a link to it) and what it is, then its containers and its
   * items as they are on it, and the lists it links itself where it has them at its top level.
   * (data-container "linked": not a place anything is dropped, drag and drop below.)
   */
  function linkedBox(k) {
    const l = k.l;
    const nodes = k.roots.filter((n) => n.show);
    const boxes = nodes.filter(isContainer), items = nodes.filter((n) => !isContainer(n));
    const further = linksIn(k);
    const total = l.contents.length;
    const head = el('div', { class: 'pk-link-head', draggable: l.direct ? 'true' : null, title: l.direct ? null : 'Linked by a list this one links: it is moved and unlinked there' },
      el('span', { class: 'pk-link-mark', title: 'A linked list: its entries are shown here as they are on it' }, icon('link', { size: 14 })),
      el('a', { class: 'pk-link-name', href: `#/list?id=${l.list_id}`, draggable: 'false', title: `Open ${l.name}: what is on it is changed there` }, l.name),
      el('span', { class: 'pk-link-what' }, l.direct ? 'linked list' : 'linked through another list'),
      el('span', { class: 'pk-link-count muted' }, plural(total, 'entry', 'entries')),
      linkButtons(k));
    const body = el('div', { class: 'pk-body' },
      boxes.length || further.length ? el('div', { class: 'pk-boxes', dataset: { parent: `l${l.list_id}` } }, boxes.map((b) => box(b, null)), further.map(linkBox)) : null,
      items.length ? list(items, null, { tail: boxes.length > 0 || further.length > 0 }) : null,
      nodes.length || further.length ? null : el('div', { class: 'pk-link-empty muted' }, total ? 'Nothing on it matches the filter.' : 'There is nothing on it yet.'));
    return el('section', { class: 'pk-box linked', 'aria-label': `${l.name} (a linked list)`, dataset: { container: 'linked', link: l.list_id, level: Math.min(k.depth, 3), key: `l${l.list_id}` } }, head, body);
  }

  /**
   * A linked list that has a container of its own, as that container's box: no box for the list around it.
   * What else the list has at its top level (and the lists it links there) comes after what is in the
   * container, under a heading that says it is not in it.
   */
  function rootedBox(k) {
    const l = k.l, top = k.root;
    const b = box(top, null);
    b.classList.add('linked', 'rooted');
    b.dataset.link = l.list_id;
    b.dataset.key = `l${l.list_id}`;
    b.setAttribute('aria-label', `${top.name} (the linked list ${l.name})`);
    const beside = k.roots.filter((n) => n !== top && n.show);
    const further = linksIn(k);
    if ((beside.length || further.length) && (st.filtering || !st.collapsed.has(top.id))) {
      const boxes = beside.filter(isContainer), items = beside.filter((n) => !isContainer(n));
      let body = b.querySelector(':scope > .pk-body');
      if (!body) { body = el('div', { class: 'pk-body' }); b.append(body); b.classList.remove('closed'); }
      // (Straight in the body, as the container's own boxes are: the layout arranges the boxes of a body, list/masonry.js.)
      const rowsEl = items.length ? list(items) : null;
      if (rowsEl) rowsEl.classList.add('pk-link-beside');
      body.append(...[
        el('div', { class: 'pk-loose-head pk-link-beside-head' }, `Also on “${l.name}”, not in ${top.name}`),
        boxes.length || further.length ? el('div', { class: 'pk-boxes', dataset: { parent: `l${l.list_id}` } }, boxes.map((x) => box(x, null)), further.map(linkBox)) : null,
        rowsEl,
      ].filter(Boolean));
    }
    return b;
  }

  /** Draw the list, the page staying scrolled where it is. {rebalance}: work every parent's columns out afresh (see list/masonry.js). */
  function render({ rebalance = false } = {}) {
    keepPlace(() => draw(rebalance));
  }

  function draw(rebalance) {
    hideTip();
    rowEls = new Map();
    // The add-entry row outlives a redraw (what was typed into it stays), as long as it is for the same place.
    const kept = draft && st.adding && draft.container === st.adding.container && draft.compartment === (st.adding.compartment ?? null) ? draft : null;
    const focused = kept && kept.el.contains(document.activeElement) ? document.activeElement : null;
    draft = null;
    const draftFor = (container, compartment = null) => kept || draftRow(container, compartment);

    const top = st.tree.roots.filter((n) => n.show);
    const boxes = top.filter(isContainer), loose = top.filter((n) => !isContainer(n));
    // The lists this one links at its top level, each in a box (left out while a filter is on and nothing on one matches).
    const links = linksIn(st.tree);
    const outer = el('div', { class: 'pk-boxes top', dataset: { parent: 'top' } });
    // Adding at the top level: the row comes first, where it is in view, across the whole width (above the
    // cards rather than one of them, so that opening it does not rearrange them).
    let adding = null;
    if (st.adding && st.adding.container == null) {
      draft = draftFor(null);
      adding = el('section', { class: 'pk-box loose adding' }, list([], draft.el));
    }
    // What is on the list without being in anything (beside containers, it goes under them where there is
    // room). The linked lists come after the list's own: after its containers, or after its items when it
    // has no containers for them to go under.
    const looseBox = !loose.length ? null
      : el('section', { class: `pk-box loose${boxes.length ? ' pk-tail' : ''}`, 'aria-label': 'Not in a container', dataset: { container: '', key: 'loose' } },
        boxes.length || links.length ? el('div', { class: 'pk-loose-head' }, 'Not in a container') : null, list(loose));
    const linkBoxes = links.map(linkBox);
    outer.append(...boxes.map((b) => box(b, draftFor)), ...(boxes.length ? [...linkBoxes, looseBox] : [looseBox, ...linkBoxes]).filter(Boolean));

    root.setAttribute('aria-label', st.list.name);
    root.classList.toggle('no-meta', !st.showMeta);
    root.style.setProperty('--card-min', `${st.colWidth}px`);
    if (!st.rows.length && !st.linked.length && !st.adding) {
      root.replaceChildren(el('div', { class: 'empty list-empty' },
        el('p', {}, 'This list is empty.'),
        el('p', {}, el('button', { type: 'button', class: 'primary', onClick: () => act.startAdd(null) }, icon('plus', { size: 14 }), 'Add the first item')),
        el('p', { class: 'muted' }, 'Start with a container (a car, a suitcase, a backpack) and add what goes inside it with the + at the end of its heading.')));
    } else if (!st.visible.length && (st.rows.length || st.linkedRows.length) && st.filtering && !st.adding) {
      root.replaceChildren(el('div', { class: 'empty list-empty' }, 'No entries match the filter.'));
    } else {
      // (The strip is somewhere to drop for the top level; it only shows while something is being dragged.)
      root.replaceChildren(...(adding ? [adding] : []), outer, el('div', { class: 'pk-top-drop', 'aria-hidden': 'true' }, 'Drop here for the top level of the list'));
      arrange({ rebalance });
    }
    if (focused && focused.isConnected) focused.focus({ preventScroll: true });
  }

  /** Put what is drawn into its columns, and its headings where they are to stay. */
  function arrange({ rebalance = false } = {}) {
    cards.layout(root, { rebalance });
    laidOutAt = root.clientWidth;
    pinHeadings();
  }

  /** What scrolls the page: <main>, never the window (Burrow's frame). */
  const scroller = () => root.closest('main');

  /**
   * Do something that draws or arranges the list again and leave the page scrolled where it was. On the way
   * the list is empty, and then one tall column (list/masonry.js measures the cards that way): the browser,
   * asked for sizes in between, cuts the scroll position down to a page that short, or follows a card that
   * is on its way to another column.
   */
  function keepPlace(fn) {
    const main = scroller();
    const at = main ? main.scrollTop : 0;
    fn();
    if (main && main.scrollTop !== at) main.scrollTop = at;
  }

  // ---------------------------------------------------------------- headings that stay in view
  //
  // The heading of a container, a linked list or a compartment sticks to the top of the page while what it is
  // the heading of is scrolled through (css/list.css, .pack.sticky). It rests under the headings of
  // everything it is in, so each box is told how far down that is: --stick, the heights of the headings
  // around it, and --stuck, the same with its own, which is where what is in it comes out from under them
  // (rows scrolled to with the keyboard stop there). The heights are measured, since a heading is taller with
  // notes, or in a narrow box, and measured again when one changes.
  //
  // However deep the containers go, the headings take half the page at most: one that would reach further
  // down than that scrolls away as it always did (.no-stick), and so does everything headed inside it that
  // does not fit either.

  const headingSizes = new ResizeObserver(() => measureHeadings());

  function measureHeadings() {
    const main = scroller();
    if (!st.sticky || !main || printing.matches) return;
    const boxes = [...root.querySelectorAll('.pk-box:not(.loose), .pk-comp')]; // (from the outermost in)
    const heights = boxes.map((b) => b.firstElementChild.getBoundingClientRect().height);
    const most = main.clientHeight / 2;
    const under = new Map(); // a box -> its --stuck
    boxes.forEach((b, i) => {
      const from = under.get(b.parentElement.closest('.pk-box, .pk-comp')) ?? 0;
      // (A fraction of a pixel less than its height: the next one rests behind its edge, with no gap between them.)
      const to = from + Math.floor(heights[i]);
      const fits = to <= most;
      under.set(b, fits ? to : from);
      b.classList.toggle('no-stick', !fits);
      b.style.setProperty('--stick', `${from}px`);
      b.style.setProperty('--stuck', `${fits ? to : from}px`);
    });
  }

  /** Have the headings stay in view, or not (st.sticky). Nothing moves: they are where they are until the page is scrolled. */
  function pinHeadings() {
    root.classList.toggle('sticky', st.sticky);
    headingSizes.disconnect();
    if (!st.sticky || !root.isConnected) return;
    measureHeadings();
    for (const head of root.querySelectorAll('.pk-box:not(.loose) > :first-child, .pk-comp > :first-child')) headingSizes.observe(head);
    if (scroller()) headingSizes.observe(scroller()); // (half the page is less in a lower window)
  }

  /** Scroll the page as little as it takes to have a row (or a compartment's heading) in view, clear of the headings that stay at the top. */
  function reveal(elm) {
    const main = scroller();
    if (!main || !elm) return;
    const heading = st.sticky && elm.matches('.row.entry.container, .pk-comp-head');
    const above = st.sticky ? parseFloat(getComputedStyle(elm).getPropertyValue(heading ? '--stick' : '--stuck')) || 0 : 0;
    const r = elm.getBoundingClientRect();
    const edge = main.getBoundingClientRect().top;
    // (A heading rests right under the ones above it, and one that is resting there is in view.)
    const top = edge + above + (heading ? 0 : 8), bottom = edge + main.clientHeight - 12;
    if (r.top < top - 1) main.scrollTop += r.top - top;
    else if (r.bottom > bottom) main.scrollTop += Math.min(r.bottom - bottom, r.top - top);
  }

  /**
   * Have the heading of a container that was just closed in view, or of one of its compartments: closed by the
   * heading that had stayed at the top, a long box leaves the page scrolled past it. One that is on the page
   * (or was not there to stay) is left where it is.
   */
  function showHeading(rowId, compartment = null) {
    if (!st.sticky || !scroller()) return;
    const heading = compartment == null ? rowEls.get(rowId) : root.querySelector(`.pk-comp[data-container="${rowId}"][data-compartment="${compartment}"] > .pk-comp-head`);
    if (heading && heading.getBoundingClientRect().top < scroller().getBoundingClientRect().bottom - heading.offsetHeight) reveal(heading);
  }

  /** Mark the selected row; {scroll}: and have it in view (a key has moved the selection to it). */
  function showSelection(scroll) {
    for (const [rowId, rowEl] of rowEls) {
      const on = rowId === st.selected;
      rowEl.classList.toggle('selected', on);
      rowEl.setAttribute('aria-selected', String(on));
    }
    if (scroll && st.selected != null) reveal(rowEls.get(st.selected));
  }

  /** Redraw one row from the state (after a save the server refused). */
  function updateRow(rowId) {
    const n = st.tree.nodes.get(rowId);
    const old = rowEls.get(rowId);
    if (!n || !old) return;
    hideTip();
    old.replaceWith(entryRow(n));
    if (isContainer(n)) pinHeadings(); // (a new heading to measure)
  }

  /**
   * The columns worked out again for the width they are now to be (st.colWidth), with what is drawn left as
   * it is: the cards are moved, nothing is redrawn, so a slider can be followed as it goes.
   */
  function reflow() {
    hideTip();
    root.style.setProperty('--card-min', `${st.colWidth}px`);
    if (!root.isConnected || printing.matches) return;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    keepPlace(() => arrange({ rebalance: true }));
    if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- where an item is stored, under the pointer
  //
  // Resting the pointer on an entry shows where its item is stored when it is not in use: every place, each
  // on a line of its own (under the item's name in full, where the row cuts it short, and its warning, if it
  // has one). The row itself has
  // room for a line of that at most, cut short, and none at all while the category and storage location are
  // turned off. It is for a mouse (a finger does not rest on a thing without pressing it); it stays out of
  // the way of the row's own controls and of what has a tooltip of its own (the category, the chips), goes
  // when the pointer leaves the row, and at anything else that happens: a press, a key, a scroll, a redraw.

  const TIP_DELAY = 350; // ms the pointer rests on a row before it shows
  const tip = el('div', { class: 'pk-tip', role: 'tooltip' });
  let tipRow = null; // the row the pointer is resting on
  let tipTimer = 0;
  let tipX = 0;      // where the pointer is, across the window

  function hideTip() {
    clearTimeout(tipTimer);
    tipTimer = 0;
    tipRow = null;
    tip.remove();
  }

  function showTip(rowEl) {
    tipTimer = 0;
    const n = st.tree.nodes.get(Number(rowEl.dataset.id));
    if (!n || !rowEl.isConnected || dragging || overlayOpen()) { tipRow = null; return; }
    const places = placesOf(n.item);
    const nameEl = rowEl.querySelector('.item-name');
    // (The name only where the row has cut it short: it is the row's own tooltip too.)
    const cut = !!nameEl && nameEl.scrollWidth > nameEl.clientWidth + 1;
    tip.replaceChildren(...[
      cut ? el('div', { class: 'pk-tip-name' }, n.name) : null,
      n.item?.warnings ? el('div', { class: 'pk-tip-warning' }, n.item.warnings) : null,
      el('div', { class: 'pk-tip-head' }, places.length ? 'Stored in' : 'Stored in: nowhere yet'),
      places.length ? el('ul', { class: 'pk-tip-places' }, places.map((p) => el('li', {}, p))) : null,
    ].filter(Boolean));
    document.body.append(tip);
    // Under the row (above it when there is no room below), a little to the right of the pointer, as a
    // tooltip is: it is over the next row there, but not over the name the pointer is most likely to go to next.
    const r = rowEl.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const top = r.bottom + 4 + t.height > window.innerHeight - 8 && r.top - t.height - 4 >= 8 ? r.top - t.height - 4 : r.bottom + 4;
    tip.style.left = `${Math.max(8, Math.min(tipX + 14, window.innerWidth - t.width - 8))}px`;
    tip.style.top = `${Math.max(8, top)}px`;
  }

  root.addEventListener('pointermove', (e) => { tipX = e.clientX; });
  root.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || !e.target.closest) return;
    tipX = e.clientX;
    const rowEl = e.target.closest('.row.entry:not(.new)');
    // (Not on a control of the row, nor on what says something else of its own when pointed at.)
    const other = rowEl ? e.target.closest('input, select, textarea, button, a, [title]') : null;
    const on = rowEl && !(other && rowEl.contains(other)) ? rowEl : null;
    if (on === tipRow) return;
    hideTip();
    if (!on) return;
    tipRow = on;
    tipTimer = setTimeout(() => showTip(on), TIP_DELAY);
  });
  root.addEventListener('pointerleave', hideTip);
  root.addEventListener('pointerdown', hideTip, true);
  root.addEventListener('dragstart', hideTip, true);
  window.addEventListener('scroll', hideTip, true);
  window.addEventListener('keydown', hideTip, true);

  // ---------------------------------------------------------------- drag and drop
  //
  // An entry is dragged by its row (a container by its heading: the whole box
  // comes along) and dropped on the place it should go:
  //
  //   a compartment's box       into that compartment of its container
  //   a container's box         into the container, in no compartment
  //   anywhere else on the page to the top level of the list
  //
  // The innermost place under the pointer is the one meant. A place the entry
  // cannot go (where it already is, inside itself, where the same item
  // already is with the same notes) does not take the drop: act.canMove
  // decides, with the same rules as the Move menu.

  // A linked list is dragged by its heading (a list drawn as its container: by the container's) to a
  // container of this list or to the top level: act.canMoveLink, act.moveLink.
  let dragging = null;   // the node being dragged, or the link ({l: ...})
  let dropEl = null;     // the place under the pointer that would take it

  /** The place a point of the page stands for: {el, container (its entry's id; null = the top level), compartment}. */
  function placeAt(target) {
    const zone = target.closest ? target.closest('.pk-comp, .pk-box, .pack') : null;
    if (!zone) return null;
    // (A linked list's box, and what is in it: NaN, which is no place of this list's.)
    const container = zone.dataset.container ? Number(zone.dataset.container) : null;
    const compartment = zone.dataset.compartment ? Number(zone.dataset.compartment) : null;
    // The page itself, or the box of what is in no container: the top level (marked on the page as a whole).
    return { el: container == null ? root : zone, container, compartment };
  }

  function markDrop(elm) {
    if (dropEl === elm) return;
    if (dropEl) dropEl.classList.remove('drop-target');
    dropEl = elm;
    if (dropEl) dropEl.classList.add('drop-target');
  }

  function endDrag() {
    markDrop(null);
    root.classList.remove('drag-on');
    root.querySelectorAll('.dragging').forEach((e) => e.classList.remove('dragging'));
    dragging = null;
  }

  // A row is draggable, but not by its text boxes and buttons: pressing one of those is for it alone.
  root.addEventListener('pointerdown', (e) => {
    const rowEl = e.target.closest('.row.entry');
    // (Of a linked list's rows, only the heading of a list drawn as its container is: it carries the link.)
    if (rowEl && !rowEl.classList.contains('new')) rowEl.draggable = (!rowEl.classList.contains('linked') || rowEl.classList.contains('as-link')) && !e.target.closest('input, select, textarea, button, a');
    const linkHead = e.target.closest('.pk-link-head[draggable]');
    if (linkHead) linkHead.draggable = !e.target.closest('button, a');
  }, true);

  root.addEventListener('dragstart', (e) => {
    const rowEl = e.target.closest ? e.target.closest('.row.entry:not(.new)') : null;
    const linkHead = !rowEl && e.target.closest ? e.target.closest('.pk-link-head') : null;
    const node = rowEl ? st.tree.nodes.get(Number(rowEl.dataset.id)) : null;
    // A linked list: by its heading, or by the heading of the container it is drawn as.
    const link = linkHead ? st.tree.linkById.get(Number(linkHead.parentElement.dataset.link)) : node && node.link && node.link.root === node ? node.link : null;
    if (link) {
      if (!link.l.direct) { e.preventDefault(); return; } // moved on the list that links it
      const whole = (linkHead || rowEl).parentElement;
      dragging = link;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', link.l.name);
      e.dataTransfer.setDragImage(whole, 16, 14);
      setTimeout(() => { if (dragging === link) { whole.classList.add('dragging'); root.classList.add('drag-on'); } }, 0);
      return;
    }
    if (!node) return;
    if (node.row.linked != null) { e.preventDefault(); return; } // a linked list's entries stay where that list has them
    dragging = node;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', node.name);
    // A container is seen to leave with everything in it.
    const whole = isContainer(node) ? rowEl.parentElement : rowEl;
    if (whole !== rowEl) e.dataTransfer.setDragImage(whole, 16, 14);
    act.select(node.id, { reveal: false });
    // (After the browser has taken its picture of what is dragged.)
    setTimeout(() => { if (dragging === node) { whole.classList.add('dragging'); root.classList.add('drag-on'); } }, 0);
  });
  /** Can what is being dragged go there? */
  const takes = (what, place) => (what.l ? act.canMoveLink(what, place.container, place.compartment) : act.canMove(what, place.container, place.compartment));

  // Entering an element and moving over it both say where the pointer is.
  const over = (e) => {
    if (!dragging) return;
    const place = placeAt(e.target);
    if (place && takes(dragging, place)) {
      e.preventDefault(); // this place takes the drop
      e.dataTransfer.dropEffect = 'move';
      markDrop(place.el);
    } else {
      markDrop(null);
    }
  };
  root.addEventListener('dragenter', over);
  root.addEventListener('dragover', over);

  // Leaving the page for good unmarks the place; leaving one element of it for the next does not (the
  // dragover that follows says where the pointer is now). Told apart by where the pointer is.
  root.addEventListener('dragleave', (e) => {
    const r = root.getBoundingClientRect();
    if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) markDrop(null);
  });

  root.addEventListener('drop', (e) => {
    if (!dragging) return;
    const node = dragging;
    const place = placeAt(e.target);
    endDrag();
    if (!place || !takes(node, place)) return;
    e.preventDefault();
    if (node.l) act.moveLink(node.id, place.container, place.compartment);
    else act.move(node.id, place.container, place.compartment);
  });

  root.addEventListener('dragend', endDrag);

  // ---------------------------------------------------------------- keys

  /** The gap between two ranges on one axis (0 when they overlap). */
  const gap = (a0, a1, b0, b1) => Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));

  /**
   * The row nearest to `cur` in a direction: the closest one that lies
   * beyond cur's edge, preferring those level with it; among equals, the one
   * whose leading edge lines up best (so Down from a container's heading
   * lands on the first box inside it, not the middle one). The rows are
   * where the list has them: a heading that has stayed at the top of the
   * page is let go of while they are measured.
   */
  function nearest(cur, dir) {
    root.classList.remove('sticky');
    try { return nearestInPlace(cur, dir); } finally { root.classList.toggle('sticky', st.sticky); }
  }

  function nearestInPlace(cur, dir) {
    const c = cur.getBoundingClientRect();
    let best = null, bestScore = Infinity;
    const eps = 0.5;
    for (const [rowId, rowEl] of rowEls) {
      if (rowEl === cur) continue;
      const t = rowEl.getBoundingClientRect();
      let along, across, edge;
      if (dir === 'right') { if (t.left < c.right - eps) continue; along = t.left - c.right; across = gap(c.top, c.bottom, t.top, t.bottom); edge = Math.abs(t.top - c.top); }
      else if (dir === 'left') { if (t.right > c.left + eps) continue; along = c.left - t.right; across = gap(c.top, c.bottom, t.top, t.bottom); edge = Math.abs(t.top - c.top); }
      else if (dir === 'down') { if (t.top < c.bottom - eps) continue; along = t.top - c.bottom; across = gap(c.left, c.right, t.left, t.right); edge = Math.abs(t.left - c.left); }
      else { if (t.bottom > c.top + eps) continue; along = c.top - t.bottom; across = gap(c.left, c.right, t.left, t.right); edge = Math.abs(t.left - c.left); }
      const score = along + across * 4 + edge * 0.001;
      if (score < bestScore) { bestScore = score; best = rowId; }
    }
    return best;
  }

  // ---------------------------------------------------------------- the end of where the selection is
  //
  // End goes to the last row of the compartment the selected entry is in: the last of what is drawn in
  // that compartment of its container, whatever is inside what (a container that is the last thing in the
  // compartment ends with the last row in it). An entry in no compartment is with the others of its
  // container that are in none. Ctrl+End goes to the last row of the container, compartments and all. At
  // the top level, or with nothing selected, both are the last row of the list.

  /** The entry directly in `holder` that `n` is, or is inside; null when n is not in holder. */
  function directlyIn(n, holder) {
    for (let m = n, up = above(m); up; m = up, up = above(m)) if (up === holder) return m;
    return null;
  }

  /** The compartment of `holder` that an entry directly in it is drawn in (null: in none). */
  function compartmentIn(n, holder) {
    if (n.parent === holder) return n.compartment;
    // (An entry of a linked list is where the link was put; in the list's own container, it is in no compartment.)
    for (let k = n.link; k; k = k.up) {
      if (k === n.link && k.root === holder) return null;
      if (k.parent === holder) return k.compartment;
    }
    return null;
  }

  /** The last row of the compartment the entry is in; {whole}: of its container. */
  function endOf(cur, whole) {
    const rows = st.visible;
    const holder = cur ? above(cur) : null;
    if (!holder) return rows[rows.length - 1];
    const compartment = compartmentIn(cur, holder);
    for (let i = rows.length - 1; i >= 0; i--) {
      const first = directlyIn(rows[i], holder);
      if (first && (whole || compartmentIn(first, holder) === compartment)) return rows[i];
    }
    return cur;
  }

  function key(e) {
    const rows = st.visible;
    if (!rows.length) return false;
    const cur = st.selected != null ? st.tree.nodes.get(st.selected) : null;
    const curEl = cur ? rowEls.get(cur.id) : null;
    const dir = { ArrowRight: 'right', ArrowLeft: 'left', ArrowDown: 'down', ArrowUp: 'up' }[e.key];
    if (dir) {
      // Nothing selected yet: start at the first row (the last, going up).
      if (!curEl) { act.select(rows[dir === 'up' ? rows.length - 1 : 0].id); return true; }
      const next = nearest(curEl, dir);
      if (next != null) act.select(next);
      return true;
    }
    switch (e.key) {
      case 'Home': act.select(rows[0].id); return true;
      case 'End': act.select(endOf(cur, e.ctrlKey || e.metaKey).id); return true;
      case ' ':
        if (!cur || !cur.children.length || st.filtering) return !!cur;
        act.toggle(cur);
        return true;
      case 'Enter': {
        if (!curEl) return false;
        // (A linked list's entry: its notes, which are what is this list's to write.)
        const input = curEl.querySelector(curEl.classList.contains('linked') ? '.notes-input' : '.qty-input');
        if (input) { input.focus(); input.select(); }
        return true;
      }
      case 'Escape':
        if (!cur) return false;
        act.select(cur.parent ? cur.parent.id : null); // out one level; from the top level, to nothing
        return true;
      default: return false;
    }
  }

  // ---------------------------------------------------------------- a new width

  // A window made wider or narrower changes how many cards fit side by side: the columns are worked out
  // again (on the next frame, after the browser has settled on the new width; the focus stays where it was).
  // Not for paper, which has its own layout (css/list.css): the page is as it was when printing is over.
  let laidOutAt = 0;
  let frame = 0;
  const printing = window.matchMedia('print');
  const resized = new ResizeObserver(() => {
    if (frame || !root.isConnected || root.clientWidth === laidOutAt || printing.matches) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!root.isConnected || root.clientWidth === laidOutAt || printing.matches) return;
      const focused = root.contains(document.activeElement) ? document.activeElement : null;
      keepPlace(() => arrange({ rebalance: true }));
      if (focused && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    });
  });
  resized.observe(root);
  // Paper takes the cards in reading order (list/masonry.js, "Paper"); the screen's columns come back after.
  const toPaper = () => cards.paper(root);
  const fromPaper = () => { if (root.isConnected) keepPlace(() => arrange()); };
  window.addEventListener('beforeprint', toPaper);
  window.addEventListener('afterprint', fromPaper);

  return {
    el: root, render, reflow, pinHeadings, showSelection, showHeading, updateRow, key, focusDraft,
    destroy() {
      hideTip();
      window.removeEventListener('scroll', hideTip, true);
      window.removeEventListener('keydown', hideTip, true);
      resized.disconnect();
      headingSizes.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('beforeprint', toPaper);
      window.removeEventListener('afterprint', fromPaper);
    },
  };
}
