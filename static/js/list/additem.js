// A library item's own dialog, for a list: the item is made, or changed,
// without leaving the list for the Library.
//
//   newItemDialog   opened by the add-entry row when the name typed is not in
//                   the library yet. It asks for the item (its category,
//                   where it is stored, whether it is a container and its
//                   compartments, whose it is, its warning and comments) and for the entry
//                   (quantity, unit, status, notes), makes the item and puts
//                   it on the list in one go.
//   editItemDialog  opened from an entry's row: the same fields of an item
//                   that exists. What is changed there is changed in the
//                   library, and so on every list the item is on.

import { ref, saveRef, createItem, sortedRows, statuses, defaultStatus, compartmentsOf, placesIn } from '../state.js';
import { compartmentsInput, compartmentsDialog } from '../compartments.js';
import { el, toast, sentence, plural } from '../util.js';
import { modal, promptText } from '../widgets.js';
import { placesPicker } from '../places.js';

const NEW = '\u0000new';

/**
 * A <select> over a reference table with a "New …" choice at the end that
 * creates a row on the spot. initial: the row picked to begin with (null: none yet).
 */
function refSelect(table, noun, label, initial) {
  let current = initial ?? null;
  const sel = el('select', { 'aria-label': label });
  function fill() {
    sel.replaceChildren(
      current == null ? el('option', { value: '' }, `${label}…`) : null,
      ...sortedRows(table).map((r) => el('option', { value: String(r.id) }, r.name)),
      el('option', { value: NEW }, `New ${noun}…`));
    sel.value = current == null ? '' : String(current);
  }
  sel.addEventListener('change', async () => {
    sel.classList.remove('invalid');
    if (sel.value !== NEW) { current = sel.value === '' ? null : Number(sel.value); return; }
    sel.value = current == null ? '' : String(current);
    const name = await promptText({ title: `New ${noun}`, label: 'Name', action: 'Create' });
    if (name) {
      try {
        current = (await saveRef(table, null, { name })).id;
      } catch (e) {
        toast(sentence(e.message));
      }
    }
    fill();
    sel.focus();
  });
  fill();
  return { el: sel, get value() { return current; }, mark(bad) { sel.classList.toggle('invalid', bad); } };
}

/** Where an item is stored, as text to compare: the same places are the same text whatever their order. */
const placesKey = (places) => (places || []).map((p) => `${p.container_id}:${p.compartment_id ?? ''}`).sort().join(' ');

/** The quantity typed, as a whole number from 1 up, or null. */
function parseQuantity(text) {
  const t = String(text).replace(/[,\s]/g, '');
  return /^\d+$/.test(t) && Number(t) >= 1 ? Number(t) : null;
}

/**
 * The fields of an item, for either dialog. item: the item being changed
 * (null: a new one, named `name` to begin with). A new item's category and
 * where it is stored start empty: they are for the user to say, not the last
 * item's.
 */
function itemFields(item, name = '') {
  const id = item ? 'edit-item' : 'new-item';
  const nameIn = el('input', { type: 'text', id: `${id}-name`, value: item?.name ?? name, maxlength: 127, autocomplete: 'off' });
  const category = refSelect('item_categories', 'category', 'Category', item ? item.item_category_id : null);
  const places = placesPicker({ label: 'Stored in', item: () => item?.id ?? null });
  places.set(item ? placesIn(item) : []);
  // Whose it is: one of Burrow's users, or nobody's in particular (which is how a new item starts out).
  const owner = el('select', { id: `${id}-owner` },
    el('option', { value: '' }, 'No owner'),
    sortedRows('users').map((u) => el('option', { value: String(u.id) }, u.name)));
  owner.value = String(item?.owner_id ?? '');
  const container = el('input', { type: 'checkbox', id: `${id}-container`, checked: !!item?.is_container });
  // The compartments. Of a new container (or an item being made one): a box to type their names in, shown
  // once Container is ticked. Of an item that is a container already: the button that opens their editor.
  const comps = compartmentsInput({ id: `${id}-compartments` });
  const compsField = el('div', { class: 'field new-item-compartments', hidden: true },
    el('label', { for: `${id}-compartments` }, 'Compartments, separated by commas'), comps.el);
  const compsBtn = el('button', { type: 'button', class: 'item-compartments-btn', onClick: async () => { await compartmentsDialog(item); syncComps(); } });
  const compsEdit = el('div', { class: 'field item-compartments', hidden: true }, el('div', { class: 'field-label' }, 'Compartments'), compsBtn);
  function syncComps() {
    const was = !!item?.is_container;
    compsField.hidden = !container.checked || was;
    comps.enable(container.checked && !was);
    compsEdit.hidden = !(was && container.checked);
    if (was) {
      const names = compartmentsOf(item.id).map((c) => c.name);
      compsBtn.textContent = names.length ? `${names.join(', ')}…` : 'Add compartments…';
    }
  }
  container.addEventListener('change', syncComps);
  syncComps();
  const warnings = el('input', { type: 'text', id: `${id}-warnings`, value: item?.warnings ?? '', maxlength: 255, autocomplete: 'off', placeholder: 'e.g. Prohibited in carry-on baggage' });
  const comments = el('textarea', { id: `${id}-comments`, rows: 3, maxlength: 2000, placeholder: 'Anything worth remembering about the item' });
  comments.value = item?.comments ?? '';
  nameIn.addEventListener('input', () => nameIn.classList.remove('invalid'));

  const nodes = [
    el('div', { class: 'field' }, el('label', { for: `${id}-name` }, 'Name'), nameIn),
    el('div', { class: 'form-grid' },
      el('div', { class: 'field' }, el('div', { class: 'field-label' }, 'Category'), category.el),
      el('div', { class: 'field' }, el('div', { class: 'field-label' }, 'Stored in'), places.el),
      el('div', { class: 'field' }, el('label', { for: `${id}-owner` }, 'Owner'), owner)),
    el('label', { class: 'check' }, container, el('span', {}, 'Container'), el('span', { class: 'muted' }, '(other items can be packed inside it)')),
    compsField, compsEdit,
    el('div', { class: 'field' },
      el('label', { for: `${id}-warnings` }, 'Warning'), warnings,
      el('p', { class: 'hint' }, 'Something to be careful of wherever the item goes. A list shows an item with a warning in red.')),
    el('div', { class: 'field' }, el('label', { for: `${id}-comments` }, 'Comments'), comments),
  ];

  /** Check what was typed; the item's fields as the API takes them plus {compartments: names to make}, or null (the problem is marked and said). */
  function read() {
    const text = nameIn.value.trim();
    nameIn.classList.toggle('invalid', !text);
    category.mark(category.value == null);
    if (!text) { nameIn.focus(); return null; }
    if (category.value == null) { toast('Pick a category (or create one from the end of the list).'); category.el.focus(); return null; }
    const names = compsField.hidden ? { value: [] } : comps.read();
    comps.mark(!!names.error);
    if (names.error) { toast(names.error); comps.el.focus(); return null; }
    return {
      body: {
        name: text, item_category_id: category.value, places: places.value, is_container: container.checked,
        owner_id: owner.value === '' ? null : Number(owner.value),
        warnings: warnings.value.trim() || null, comments: comments.value.trim() || null,
      },
      compartments: names.value || [],
    };
  }
  return { nodes, read, nameIn, category, comps, textBoxes: [nameIn, comps.el, warnings] };
}

/**
 * Ask for a new library item and, when `entry` is given, for the entry that
 * puts it on the list; make the item, then the entry. Resolves to {item,
 * row} (row: the entry, or null when there was none to make or the list
 * refused it; the item is made all the same), or null when the dialog is
 * dismissed.
 *
 *   newItemDialog('Kite', {
 *     entry: {
 *       where: 'in Daypack › Main',      where on the list it goes, for the dialog to say
 *       quantity: '2', unit: '', notes: '', status_id: 1,   what the add-entry row had so far
 *       add: (item, {quantity, unit, notes, status_id}) => row | null,   put it on the list
 *     },
 *   })
 */
export function newItemDialog(name = '', { entry = null } = {}) {
  return new Promise((done) => {
    let result = null;
    const f = itemFields(null, name);

    // The entry: as the add-entry row has them.
    const qty = el('input', { type: 'text', id: 'new-item-qty', class: 'num', value: entry?.quantity || '1', inputmode: 'numeric', autocomplete: 'off' });
    const unit = el('input', { type: 'text', id: 'new-item-unit', value: entry?.unit ?? '', maxlength: 127, autocomplete: 'off', placeholder: 'kg, pairs…' });
    const status = el('select', { id: 'new-item-status' }, statuses().map((s) => el('option', { value: String(s.id) }, s.name)));
    status.value = String(entry?.status_id ?? defaultStatus()?.id ?? '');
    const notes = el('input', { type: 'text', id: 'new-item-notes', value: entry?.notes ?? '', maxlength: 255, autocomplete: 'off', placeholder: 'About this item on this list' });
    qty.addEventListener('input', () => qty.classList.remove('invalid'));
    const entryNodes = !entry ? [] : [
      el('h3', { class: 'new-item-entry-head' }, 'On this list', entry.where ? el('span', { class: 'muted' }, ` (${entry.where})`) : null),
      el('div', { class: 'new-item-entry' },
        el('div', { class: 'field' }, el('label', { for: 'new-item-qty' }, 'Quantity'), qty),
        el('div', { class: 'field' }, el('label', { for: 'new-item-unit' }, 'Unit'), unit),
        el('div', { class: 'field' }, el('label', { for: 'new-item-status' }, 'Status'), status)),
      el('div', { class: 'field' }, el('label', { for: 'new-item-notes' }, 'Notes'), notes),
    ];

    let busy = false;
    async function create() {
      if (busy) return false;
      const read = f.read();
      if (!read) return false;
      const n = parseQuantity(qty.value);
      if (entry && n == null) { qty.classList.add('invalid'); toast('Quantity must be a whole number from 1 up.'); qty.focus(); return false; }
      busy = true;
      let item;
      try {
        item = await createItem(read.body, read.compartments);
      } catch (e) {
        toast(sentence(e.message));
        if (e.status === 409) { f.nameIn.classList.add('invalid'); f.nameIn.focus(); }
        return false;
      } finally {
        busy = false;
      }
      // The item is in the library whatever the list then says (it says so itself, in a toast).
      result = { item, row: null };
      if (entry) result.row = await entry.add(item, { quantity: n, unit: unit.value.trim() || null, notes: notes.value.trim() || null, status_id: Number(status.value) });
      return true;
    }

    const m = modal({
      title: 'New item',
      body: [
        el('p', { class: 'hint' }, entry ? 'This adds the item to the library and puts it on the list.' : 'This adds the item to the library.'),
        ...f.nodes, ...entryNodes,
      ],
      actions: [{ label: 'Cancel' }, { label: entry ? 'Create and add to the list' : 'Create item', primary: true, onClick: create }],
      onClose: () => done(result),
    });
    m.el.classList.add('new-item');
    // Enter in a one-line box creates the item, as the dialog's button does.
    for (const box of [...f.textBoxes, qty, unit, notes]) box.addEventListener('keydown', async (e) => { if (e.key === 'Enter') { e.preventDefault(); if (await create()) m.close(); } });
    // The name is already typed: start on the first thing still to fill in.
    (name ? f.category.el : f.nameIn).focus();
  });
}

/**
 * Change a library item from where it is being looked at. Resolves to the
 * item as saved, or null when nothing was saved. (A container's compartments
 * are changed in their own editor, which saves as it goes: the list should
 * be drawn again either way.)
 *
 *   const saved = await editItemDialog(item);
 */
export function editItemDialog(item) {
  return new Promise((done) => {
    let saved = null;
    const f = itemFields(item);
    const onLists = item.list_count > 1 ? ` It is on ${plural(item.list_count, 'list')}: the change shows on each of them.` : '';

    let busy = false;
    async function save() {
      if (busy) return false;
      const read = f.read();
      if (!read) return false;
      // Only what changed is sent.
      const body = Object.fromEntries(Object.entries(read.body).filter(([k, v]) => (
        k === 'places' ? placesKey(v) !== placesKey(placesIn(item)) : (v ?? null) !== (item[k] ?? null))));
      if (!Object.keys(body).length && !read.compartments.length) return true;
      busy = true;
      try {
        if (Object.keys(body).length) saved = await saveRef('items', item.id, body);
        for (const name of read.compartments) await saveRef('compartments', null, { item_id: item.id, name });
        saved = saved || item;
      } catch (e) {
        toast(sentence(e.message));
        if (e.status === 409 && 'name' in body) { f.nameIn.classList.add('invalid'); f.nameIn.focus(); }
        return false;
      } finally {
        busy = false;
      }
      return true;
    }

    const m = modal({
      title: `Edit “${item.name}”`,
      body: [el('p', { class: 'hint' }, `This changes the item in the library.${onLists}`), ...f.nodes],
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: save }],
      onClose: () => done(saved),
    });
    m.el.classList.add('new-item', 'edit-item');
    for (const box of f.textBoxes) box.addEventListener('keydown', async (e) => { if (e.key === 'Enter') { e.preventDefault(); if (await save()) m.close(); } });
    f.nameIn.focus();
    f.nameIn.select();
  });
}
