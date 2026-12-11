// The categories lists are grouped by on the Lists page ("Trips", "Camping",
// "Template": whatever the owner makes). A list is in one category or in none.
// (Up to 0.8 a list could also be flagged as a template, a list meant to be
// copied from. That is a category like any other now: migration 0011 made
// one, "Template", of the lists that were flagged.)
// The categories are a reference table like the others (state.js:
// ref.list_categories); what is here is the two controls that deal in them:
// the picker that puts a list in one, and the dialog that renames and deletes
// them.

import { ref, saveRef, reloadRef, sortedRows } from './state.js';
import { el, toast, sentence, plural, byText } from './util.js';
import { icon } from './icons.js';
import { modal, promptText } from './widgets.js';
import { refTable } from './refedit.js';

const NEW = '\u0000new';

/** A list category's name ('' for none, or one that is gone). */
export const listCategoryName = (id) => (id == null ? '' : ref.by.list_categories.get(id)?.name ?? '');

/**
 * Lists in the groups they are shown in wherever several are listed (the Lists page, the list switcher, the
 * lists to tick in a dialog): [[category name, its lists by name], ...], the categories by name and the lists
 * in none last, under "No category". While no list of `among` (default: the lists given) is in a category,
 * there is one group, without a name: [[null, lists]]. Categories without any of the lists are left out.
 */
export function listSections(lists, among = lists) {
  const sorted = [...lists].sort((a, b) => byText(a.name, b.name));
  const inOne = (l) => ref.by.list_categories.has(l.list_category_id);
  if (!among.some(inOne)) return [[null, sorted]];
  return [
    ...sortedRows('list_categories').map((c) => [c.name, sorted.filter((l) => l.list_category_id === c.id)]),
    ['No category', sorted.filter((l) => !inOne(l))],
  ].filter(([, rows]) => rows.length);
}

/**
 * A <select> of the list categories: "No category", each category by name,
 * and "New category…", which asks for a name and makes one on the spot.
 *
 *   const c = listCategorySelect({ value: list.list_category_id, label: 'Category of Paris 2027', onChange(id) {} });
 *   c.el         the <select>
 *   c.value      the category's id, or null for none
 *   c.set(id)    show another choice (onChange is not called)
 *
 * onChange is called with the new choice (null for none) when the user makes
 * one, a category just made included.
 */
export function listCategorySelect({ value = null, label = 'Category', cls = '', onChange } = {}) {
  let current = ref.by.list_categories.has(value) ? value : null;
  const sel = el('select', { class: cls || null, 'aria-label': label });
  function fill() {
    sel.replaceChildren(
      el('option', { value: '' }, 'No category'),
      ...sortedRows('list_categories').map((c) => el('option', { value: String(c.id) }, c.name)),
      el('option', { value: NEW }, 'New category…'));
    sel.value = current == null ? '' : String(current);
    sel.classList.toggle('placeholder', current == null);
  }
  sel.addEventListener('change', async () => {
    if (sel.value !== NEW) {
      current = sel.value === '' ? null : Number(sel.value);
      sel.classList.toggle('placeholder', current == null);
      if (onChange) onChange(current);
      return;
    }
    sel.value = current == null ? '' : String(current);
    const name = await promptText({ title: 'New list category', label: 'Name', action: 'Create', hint: 'A category groups lists on the Lists page: “Trips”, “Camping”, “Work”.' });
    if (!name) { sel.focus(); return; }
    // A category of that name (in any case) is the one meant.
    let made = ref.list_categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (!made) {
      try {
        made = await saveRef('list_categories', null, { name });
      } catch (e) {
        toast(sentence(e.message));
        fill();
        return;
      }
    }
    current = made.id;
    fill();
    sel.focus();
    if (onChange) onChange(current);
  });
  fill();
  return {
    el: sel,
    get value() { return current; },
    set(id) { current = ref.by.list_categories.has(id) ? id : null; fill(); },
    refresh: fill,
  };
}

/**
 * The dialog that manages the categories: add, rename (type in the name),
 * delete. onClose is called when it is closed, with the reference data up to
 * date. Deleting a category deletes no list: its lists are then in none.
 */
export async function openListCategories({ onClose } = {}) {
  // (How many lists each has changes as lists are made, moved and deleted.)
  try { await reloadRef(); } catch (e) { toast(sentence(e.message)); }
  const table = refTable({
    table: 'list_categories', title: 'List categories', noun: 'category', label: (r) => r.name,
    emptyText: 'No categories yet. Add the first with the button above.',
    // (One at a time: Escape closes the dialog, so a run of new rows could not be ended with it.)
    staticHeader: true,
    columns: [
      { key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 127, primary: true, width: 'minmax(160px, 1fr)' },
      {
        key: 'list_count', label: 'Lists', kind: 'computed', width: '84px', title: 'How many lists are in the category',
        render: (r) => (r.list_count ? plural(r.list_count, 'list') : el('span', { class: 'muted' }, '—')),
      },
    ],
    onChange: () => table.refresh(),
  });
  const addBtn = el('button', { type: 'button', class: 'primary', id: 'btn-add-list-category', onClick: () => table.addDraft(addBtn) }, icon('plus', { size: 14 }), 'Add category');
  const m = modal({
    title: 'List categories',
    body: [
      el('div', { class: 'list-cats-head' },
        el('p', { class: 'hint' }, 'Categories group the lists on the Lists page. A list is in one or in none. Deleting a category deletes no list: its lists go back to being in no category.'),
        addBtn),
      el('div', { class: 'table-wrap list-cats-wrap' }, table.el),
    ],
    actions: [{ label: 'Done', primary: true }],
    onClose: () => { if (onClose) onClose(); },
  });
  m.el.classList.add('list-cats');
  addBtn.focus();
  return m;
}
