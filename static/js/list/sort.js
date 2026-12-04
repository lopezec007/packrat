// Sorting: the order of sort columns, the comparator, the Sort menu in the
// title bar and the clickable column headers. They work as the planner's do.
//
// The sort is a list of {key, dir} applied in order: sort by status, then
// within one status by name, and so on. An empty list is the plain order,
// by name. The menu shows the columns in effect, lets each one's direction
// be flipped or the column removed, and adds further ones ("+ then by…").
// A table's headers do the same a click at a time: the first click on a
// header adds its column in its default direction, the second flips it, the
// third takes it out again, so headers clicked in turn build a sort by
// several columns.
//
// What can be sorted by is a set of column definitions, key -> {label,
// value(row), defaultDir?}: value gives a row's sortable value (a string, a
// number or null, which sorts last in both directions). Every function
// below takes such a set and uses the list page's, SORT_COLUMNS, when it is
// not given; the Library brings its own (pages/library.js).
//
// On a list, whatever the sort, an entry keeps to its place in the layout:
// the entries of one container (and of one compartment of it) are sorted
// among themselves, and the containers among them come before the items
// (they are drawn as boxes, ahead of the list of items).
//
//   SORT_COLUMNS                          a list's columns: key -> {label, value(node), defaultDir?}
//   defaultDir(key, columns)              'asc' | 'desc': the direction a column starts in
//   normalizeSort(stored, columns)        a clean list of {key, dir} from whatever was stored
//   toggleSort(sort, key, columns)        the header-click rule: the new list
//   compareBy(sort, columns)              comparator for rows (sibling nodes on a list, list/model.js)
//   sortButton({get, set, columns, ...})  the title bar button with its menu; .refresh() after the sort changes elsewhere
//   sortableHeader(header, {get, set, columns})  a table's header cells made into sort controls; .refresh() likewise

import { nameOf, statusRank, placesText } from '../state.js';
import { el } from '../util.js';
import { icon } from '../icons.js';
import { popover } from '../widgets.js';

export const SORT_COLUMNS = {
  name: { label: 'Name', value: (n) => n.name },
  quantity: { label: 'Quantity', defaultDir: 'desc', value: (n) => n.row.quantity }, // the most first
  category: { label: 'Category', value: (n) => nameOf('item_categories', n.item?.item_category_id) || null },
  location: { label: 'Stored in', value: (n) => placesText(n.item) || null },       // the places by name, joined: the first one leads
  status: { label: 'Status', value: (n) => statusRank(n.row.status_id) },          // by the statuses' rank: the worst first
  notes: { label: 'Notes', value: (n) => n.row.notes || null },                     // entries without notes last
};

export const defaultDir = (key, columns = SORT_COLUMNS) => columns[key]?.defaultDir || 'asc';
const flip = (dir) => (dir === 'asc' ? 'desc' : 'asc');

/** Sanitise a stored sort: known keys, valid directions, no duplicates. (A bare key, as stored before there were several, is one column.) */
export function normalizeSort(sort, columns = SORT_COLUMNS) {
  if (typeof sort === 'string') sort = sort === 'name' ? [] : [{ key: sort, dir: 'asc' }];
  const max = Object.keys(columns).length;
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(sort) ? sort : []) {
    if (!s || !columns[s.key] || seen.has(s.key)) continue;
    seen.add(s.key);
    out.push({ key: s.key, dir: s.dir === 'desc' ? 'desc' : 'asc' });
    if (out.length >= max) break;
  }
  return out;
}

/** A header click (the planner's rule): add the column in its default direction, then turn it round, then take it out. */
export function toggleSort(sort, key, columns = SORT_COLUMNS) {
  const cur = normalizeSort(sort, columns);
  const i = cur.findIndex((s) => s.key === key);
  if (i < 0) return columns[key] ? [...cur, { key, dir: defaultDir(key, columns) }] : cur;
  if (cur[i].dir === defaultDir(key, columns)) return cur.map((s, j) => (j === i ? { key, dir: flip(s.dir) } : s));
  return cur.filter((s) => s.key !== key);
}

// ---- comparator ----

function cmpValues(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // missing values last, whatever the direction
  if (b == null) return -1;
  if (typeof a === 'string') return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  return a - b;
}

/**
 * Comparator for rows by the sort columns; ties fall back to the name, then
 * to the id (the order added). Each row's values are worked out once per
 * comparator (some are counted from the whole library), so get a fresh
 * comparator for each sorting rather than keeping one across changes.
 */
export function compareBy(sort, columns = SORT_COLUMNS) {
  const keys = normalizeSort(sort, columns);
  const memo = new Map(keys.map(({ key }) => [key, new WeakMap()]));
  const value = (row, key) => {
    const m = memo.get(key);
    if (!m.has(row)) m.set(row, columns[key].value(row));
    return m.get(row);
  };
  return (a, b) => {
    for (const { key, dir } of keys) {
      const va = value(a, key), vb = value(b, key);
      let d = cmpValues(va, vb);
      if (d && dir === 'desc' && va != null && vb != null) d = -d;
      if (d) return d;
    }
    return cmpValues(a.name, b.name) || a.id - b.id;
  };
}

// ---- title bar menu ----

const ARROW = { asc: '↑', desc: '↓' };
const word = (dir) => (dir === 'asc' ? 'ascending' : 'descending');

/**
 * The Sort button: an icon with the number of sort columns in effect, and a
 * menu to change them. What it says about where the sort applies is the
 * page's: tip ends the button's tooltip, note closes the menu (the list's
 * by default: entries are sorted within their container).
 *
 *   const s = sortButton({get: () => sort, set: (sort) => {...}, columns, tip, note});
 *   s.el, s.refresh()
 */
export function sortButton({
  get, set, columns = SORT_COLUMNS,
  tip = 'Entries are sorted within their container; containers come before items.',
  note = 'Entries are sorted within their container (and compartment); the containers among them come first.',
}) {
  const max = Object.keys(columns).length;
  const badge = el('span', { class: 'badge', id: 'sort-badge' });
  const btn = el('button', { type: 'button', id: 'btn-sort', 'aria-label': 'Sort', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, icon('sort'), badge);
  const panel = el('div', { class: 'sort-panel', id: 'sort-panel', role: 'group', 'aria-label': 'Sort' });
  let close = null;

  const current = () => normalizeSort(get(), columns);
  const change = (sort) => { set(normalizeSort(sort, columns)); refresh(); };

  function refresh() {
    const sort = current();
    const summary = sort.length ? sort.map((s) => `${columns[s.key].label} ${ARROW[s.dir]}`).join(', ') : 'Name';
    badge.textContent = sort.length || '';
    badge.hidden = !sort.length;
    btn.classList.toggle('active', sort.length > 0);
    btn.title = `Sort: ${summary}. ${tip}`;
    if (close) { fill(); close.reposition(); }
  }

  function fill() {
    const sort = current();
    panel.replaceChildren();
    panel.append(el('div', { class: 'field-label' }, sort.length ? 'Sort by' : 'Sorted by name'));
    if (sort.length) {
      const list = el('ol', { class: 'sort-list' });
      sort.forEach((s, i) => {
        const label = columns[s.key].label;
        list.append(el('li', { class: 'sort-item', dataset: { sortKey: s.key } },
          el('span', { class: 'sort-item-label' }, label),
          el('button', {
            type: 'button', class: 'icon sort-dir', title: s.dir === 'asc' ? 'Ascending: click for descending' : 'Descending: click for ascending',
            'aria-label': `${label}: ${word(s.dir)}`,
            onClick: () => change(sort.map((x, j) => (j === i ? { ...x, dir: flip(x.dir) } : x))),
          }, ARROW[s.dir]),
          el('button', {
            type: 'button', class: 'icon sort-remove', title: 'Remove from the sort', 'aria-label': `Remove ${label}`,
            onClick: () => change(sort.filter((_, j) => j !== i)),
          }, '×')));
      });
      panel.append(list);
    }
    // Columns that can still be added.
    const addable = Object.entries(columns).filter(([k]) => !sort.some((s) => s.key === k));
    if (addable.length && sort.length < max) {
      const add = el('select', { class: 'sort-add', 'aria-label': 'Add a sort column' }, el('option', { value: '' }, sort.length ? '+ then by…' : '+ sort by…'));
      for (const [k, c] of addable) add.append(el('option', { value: k }, c.label));
      add.addEventListener('change', () => { if (add.value) change([...sort, { key: add.value, dir: defaultDir(add.value, columns) }]); });
      panel.append(add);
    }
    if (sort.length) panel.append(el('button', { type: 'button', class: 'sort-clear', onClick: () => change([]) }, 'Back to by name'));
    panel.append(el('p', { class: 'sort-note muted' }, note));
  }

  btn.addEventListener('click', () => {
    if (close) { close(); return; }
    fill();
    btn.setAttribute('aria-expanded', 'true');
    close = popover(btn, panel, { onClose: () => { close = null; btn.setAttribute('aria-expanded', 'false'); } });
  });

  refresh();
  return { el: btn, refresh };
}

// ---- column headers ----

/**
 * Make a table's header cells sort controls, as the planner's are (its
 * table.js sortHeader). The header is a row of cells with data-col=<key>,
 * as refedit.js headerRow draws it; the cells of the columns in `columns`
 * become clickable (and Enter / Space when focused). A sorted header shows
 * its direction and, with several sort columns, its place in the order (a
 * tiny badge right under the arrow, so a narrow column is neither widened
 * nor clipped by it). The cells are changed in place: the header is never
 * redrawn, so focus stays where it was.
 *
 *   const h = sortableHeader(headerEl, {get: () => sort, set: (sort) => {...}, columns});
 *   h.refresh()      after the sort changed elsewhere (the Sort menu)
 */
export function sortableHeader(header, { get, set, columns = SORT_COLUMNS }) {
  const cells = [];
  for (const cell of header.querySelectorAll('[data-col]')) {
    const key = cell.dataset.col;
    if (!columns[key]) continue;
    // The column's own description (the header's tooltip) leads the sorting one.
    const about = cell.title ? `${cell.title.replace(/[.\s]+$/, '')}. ` : '';
    const label = el('span', { class: 'sort-label' }, cell.textContent);
    cell.replaceChildren(label);
    cell.classList.add('sortable');
    cell.tabIndex = 0;
    cell.dataset.sort = key;
    const click = () => set(toggleSort(get(), key, columns));
    cell.addEventListener('click', click);
    cell.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); click(); } });
    cells.push({ cell, key, about });
  }

  function refresh() {
    const keys = normalizeSort(get(), columns);
    for (const { cell, key, about } of cells) {
      const i = keys.findIndex((s) => s.key === key);
      const dir = i >= 0 ? keys[i].dir : null;
      const name = columns[key].label;
      const first = defaultDir(key, columns);
      cell.classList.toggle('sorted', i >= 0);
      cell.setAttribute('aria-sort', dir ? word(dir) : 'none');
      cell.title = about + (dir
        ? (dir === first ? `Sorted by ${name} ${word(dir)}: click for ${word(flip(dir))}` : `Sorted by ${name} ${word(dir)}: click to stop sorting by it`)
        : `Sort by ${name}, ${word(first)} first${keys.length ? ' (after the current sort columns)' : ''}`);
      cell.querySelector(':scope > .sort-arrow')?.remove();
      if (dir) {
        const arrow = el('span', { class: 'sort-arrow', 'aria-hidden': 'true' }, el('span', { class: 'sort-glyph' }, ARROW[dir]));
        if (keys.length > 1) arrow.append(el('span', { class: 'sort-index' }, String(i + 1)));
        cell.append(arrow);
      }
    }
  }

  refresh();
  return { refresh };
}
