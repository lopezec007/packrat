// Lists page (#/lists): every list, with how many entries it has and how they
// split between the statuses. From here a list is opened, renamed, put in a
// category, copied or deleted, and new ones are made (newlist.js).
//
// Lists can be put in categories of the owner's own making (listcats.js):
// each row has a picker, and the lists of a category are shown together under
// its name, set in from it, those in no category last. While no list is in a
// category, the page is one plain run of rows.
//
// The lists the user has pinned come before them all, by name under "Pinned",
// and not again under their category. Pins are each user's own (the server
// keeps them: api.js pinList); the button for it is in the row.
//
// A list can also have a status of its own ("In-Progress", "Final":
// liststatus.js), shown as a tag in its row, which is the button that changes
// it. (The bar at the end of a row is another thing: how the list's entries
// split between the statuses entries have.)

import { api } from '../api.js';
import { el, toast, sentence, plural, fold, byText } from '../util.js';
import { icon } from '../icons.js';
import { statusBar } from '../status.js';
import { openNewList } from '../newlist.js';
import { reloadRef } from '../state.js';
import { listCategorySelect, listCategoryName, listSections, openListCategories } from '../listcats.js';
import { listStatusPick, listStatusName, openListStatuses } from '../liststatus.js';

export async function mount(ctx) {
  let lists;
  // (The categories with them: another session may have made or deleted one.)
  [lists] = await Promise.all([api.lists(), reloadRef().catch((e) => toast(sentence(e.message)))]);
  let words = [];
  let renaming = null; // id of the list whose name is being edited

  const filter = el('input', { type: 'search', class: 'filter-box', placeholder: 'Filter lists…', 'aria-label': 'Filter lists' });
  filter.addEventListener('input', () => { words = fold(filter.value).split(/\s+/).filter(Boolean); render(); });
  const newBtn = el('button', { type: 'button', class: 'primary', id: 'btn-new-list', onClick: () => newList() }, icon('plus', { size: 14 }), 'New list');
  const catsBtn = el('button', { type: 'button', id: 'btn-list-categories', title: 'Add, rename and delete the categories lists are grouped by',
    onClick: () => openListCategories({ onClose: reload }) }, 'Categories…');
  const statusesBtn = el('button', { type: 'button', id: 'btn-list-statuses', title: 'Add, change and delete the statuses a list can have, with their icons and colours',
    onClick: () => openListStatuses({ onClose: reload }) }, 'Statuses…');
  ctx.toolbar.append(filter, el('span', { class: 'spacer' }), catsBtn, statusesBtn, newBtn);

  const body = el('div', { class: 'table-wrap constrained lists-wrap' });
  ctx.main.append(body);

  function newList(sources = [], name = '', category = null) {
    openNewList({ lists, sources, name, category, onCreated: (list) => ctx.navigate(`#/list?id=${list.id}`) });
  }

  async function reload() {
    try { lists = await api.lists(); } catch (e) { toast(sentence(e.message)); }
    render();
  }

  async function patch(list, body) {
    try {
      await api.updateList(list.id, body);
    } catch (e) {
      toast(sentence(e.message));
      return false;
    }
    await reload();
    return true;
  }

  /** Pin a list to the top of the page, or let it go back to its category; the button keeps the focus, wherever its row went. */
  async function pin(list) {
    try {
      const { pinned } = await api.pinList(list.id, !list.pinned);
      const now = lists.find((l) => l.id === list.id); // (read again meanwhile, it is another object)
      if (now) now.pinned = pinned;
    } catch (e) {
      toast(sentence(e.message));
      return;
    }
    const focused = document.activeElement?.closest?.('.lists-table .row')?.dataset.id === String(list.id);
    render();
    if (focused) body.querySelector(`.row[data-id="${list.id}"] .pin`)?.focus({ preventScroll: true });
  }

  async function remove(list) {
    const what = list.rows ? ` and its ${plural(list.rows, 'entry', 'entries')}` : '';
    // (A list that others link takes its entries out of them too.)
    const by = list.linked_by ? `\n\n${plural(list.linked_by, 'other list links', 'other lists link')} it: its entries will no longer show there.` : '';
    if (!confirm(`Delete the list "${list.name}"${what}?${by}\n\nThe items themselves stay in the library.`)) return;
    try {
      await api.deleteList(list.id);
    } catch (e) {
      toast(sentence(e.message));
      return;
    }
    await reload();
  }

  function nameCell(list) {
    if (renaming !== list.id) {
      return el('div', { class: 'name' },
        el('a', { class: 'list-link', href: `#/list?id=${list.id}`, title: `Open ${list.name}` }, list.name));
    }
    const input = el('input', { type: 'text', class: 'cell-input', value: list.name, maxlength: 127, 'aria-label': `Name of ${list.name}` });
    let done = false;
    const cell = el('div', { class: 'name ed' }, input);
    const finish = async (save) => {
      if (done) return;
      done = true;
      const text = input.value.trim();
      renaming = null;
      if (save && text && text !== list.name) { if (await patch(list, { name: text })) return; }
      // Unchanged: put the name back in place. (Redrawing the table here would
      // swallow the click that took the focus away, on whatever it was aimed at.)
      if (cell.isConnected) cell.replaceWith(nameCell(list)); else render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    queueMicrotask(() => { input.focus(); input.select(); });
    return cell;
  }

  function row(list) {
    const category = listCategorySelect({
      value: list.list_category_id, label: `Category of ${list.name}`, cls: 'cell-select',
      onChange: async (id) => { if (!(await patch(list, { list_category_id: id }))) category.set(list.list_category_id); },
    });
    category.el.title = 'The category the list is shown under';
    const status = listStatusPick({
      value: list.list_status_id, label: `Status of ${list.name}`, none: '—',
      onChange: async (id) => { if (!(await patch(list, { list_status_id: id }))) status.set(list.list_status_id); },
      onEdited: reload,
    });
    return el('div', { class: 'row', role: 'row', dataset: { id: list.id, name: list.name, category: listCategoryName(list.list_category_id) } },
      nameCell(list),
      el('div', { class: 'cat-cell ed' }, category.el),
      el('div', { class: 'ls-cell' }, status.el),
      el('div', { class: 'num' }, list.rows ? list.rows : el('span', { class: 'muted' }, '0')),
      el('div', { class: 'bar-cell' }, statusBar(list.status_counts)),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'pin', 'aria-pressed': String(!!list.pinned), title: list.pinned ? 'Unpin: back under its category' : 'Pin to the top of this page (for you alone)', 'aria-label': `Pin ${list.name} to the top`, onClick: () => pin(list) }, icon('pin', { size: 14 })),
        el('button', { type: 'button', class: 'rename', title: 'Rename', 'aria-label': `Rename ${list.name}`, onClick: () => { renaming = list.id; render(); } }, icon('edit', { size: 14 })),
        el('button', { type: 'button', class: 'copy', title: 'New list from this one…', 'aria-label': `New list from ${list.name}`, onClick: () => newList([list.id], `Copy of ${list.name}`, list.list_category_id) }, icon('copy', { size: 14 })),
        el('button', { type: 'button', class: 'danger delete', title: 'Delete', 'aria-label': `Delete ${list.name}`, onClick: () => remove(list) }, icon('trash', { size: 14 }))));
  }

  function render() {
    if (!lists.length) {
      body.replaceChildren(el('div', { class: 'card lists-intro' },
        el('h2', {}, 'No lists yet'),
        el('p', {}, 'A list is what you pack for one trip or outing: the items, how many of each, and the containers they go in, nested as deep as you like (a car holding a backpack holding a toiletry kit).'),
        el('p', {}, 'Lists draw their items from the ', el('a', { href: '#/library' }, 'Library'), ', so it helps to add a few items there first; you can also create items as you go.'),
        el('p', {}, el('button', { type: 'button', class: 'primary', onClick: () => newList() }, icon('plus', { size: 14 }), 'New list'))));
      return;
    }
    // (The filter matches a list by its name, its category's or its status's.)
    const match = (l) => { const text = fold(`${l.name} ${listCategoryName(l.list_category_id)} ${listStatusName(l.list_status_id)}`); return words.every((w) => text.includes(w)); };
    const table = el('div', { class: 'table lists-table', role: 'table', 'aria-label': 'Lists' },
      el('div', { class: 'row header', role: 'row' },
        el('div', {}, 'Name'), el('div', { class: 'cat-cell', title: 'A category of your own making, which groups the lists here' }, 'Category'),
        el('div', { class: 'ls-cell', title: 'How far along the list is: a status of your own making' }, 'Status'),
        el('div', { class: 'num' }, 'Entries'), el('div', { class: 'bar-cell', title: 'How the list’s entries split between the statuses of entries' }, 'Entries by status'), el('div', { class: 'actions', 'aria-label': 'Actions' })));
    // The pinned lists first. Then by category, when any list is in one: the categories by name, then the lists in
    // none. A category's lists are set in under its name (.in-cat), so that the names of categories and of lists
    // are not taken for each other.
    let shown = 0;
    const group = (heading, rows, dataset) => {
      if (heading != null) {
        table.append(el('div', { class: 'row group-row cat-row', role: 'row', dataset },
          el('div', { style: { gridColumn: '1 / -1' } }, heading, el('span', { class: 'muted group-count' }, rows.length))));
      }
      for (const l of rows) { const r = row(l); r.classList.toggle('in-cat', heading != null); table.append(r); shown++; }
    };
    const found = lists.filter(match);
    const pinned = found.filter((l) => l.pinned).sort((a, b) => byText(a.name, b.name));
    if (pinned.length) group('Pinned', pinned, { group: 'pinned' });
    for (const [category, inIt] of listSections(found.filter((l) => !l.pinned), lists)) {
      // (Without categories the rest needs no heading, but for telling it from the pinned ones above it.)
      if (inIt.length) group(category ?? (pinned.length ? 'Other lists' : null), inIt, { category: category ?? '' });
    }
    if (!shown && words.length) table.append(el('div', { class: 'empty' }, 'No lists match the filter.'));
    body.replaceChildren(table);
  }

  render();
}
