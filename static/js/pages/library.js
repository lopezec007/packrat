// Library page (#/library?section=items): the master list of items that
// every packing list draws from, with the table of categories that describe
// them. Where an item is stored when not in use is other items: containers
// (a "Hall Closet", a "Camp Bin" on "Garage Shelf A") or a compartment of one
// ("Suitcase › Mesh Pocket"), picked in the item's row with placesPicker
// (../places.js). A category can carry an icon and a colour (iconPicker,
// ../caticons.js), shown before the names of its items here and on lists.
//
// Layout (as Squirrel's Settings): a section list on the left, each with its
// row count, and the chosen section's editable table (refedit.js refTable) on
// the right. The title bar holds a filter box, the Sort menu and "Add
// <thing>".
//
// The Items section has a second view, chosen in the title bar and
// remembered in the browser: the hierarchy (../library/hierarchy.js), which
// draws where everything is kept as a list is drawn, containers as boxes
// holding what is stored in them. It has the same filter and the same sort
// (what shares a place is sorted among itself), and buttons to open and
// close every container. It only shows: a row's button there leads to the
// item's row in the table, where it is changed.
//
// The sections are data: SECTIONS below says, per table, what its columns
// are. URL parameter: section (a table name with dashes, e.g.
// item-categories).
//
// Sorting works as on a list and in the planner (../list/sort.js): the Sort
// menu, or the column headers clicked in turn, give a list of columns
// applied in order; with none, the rows are by name. A column that can be
// sorted by says how (sortBy: a row's value, sortDir: 'desc' for a count,
// whose most come first). The sort is remembered per section in the browser
// and applied when the page is drawn and when the sort changes, by moving
// the rows (their controls and focus are kept); not as rows are edited: as
// everywhere in these tables, editing a name never makes a row jump, and a
// new row stays where it was added. sortOf(table) and compareRows(table)
// below give the sort and its comparator to anything else here that orders
// the same rows.

import { ref, refStore, reloadRef, createItem, nameOf, compartmentsOf, placesText, storedHere, categoryIcon } from '../state.js';
import { compartmentsDialog, compartmentsInput } from '../compartments.js';
import { placesPicker } from '../places.js';
import { iconPicker } from '../caticons.js';
import { normalizeSort, compareBy, sortButton, sortableHeader } from '../list/sort.js';
import { el, toast, plural, prefs } from '../util.js';
import { icon } from '../icons.js';
import { refTable } from '../refedit.js';
import { hierarchyView } from '../library/hierarchy.js';

const name = (extra = {}) => ({ key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 127, primary: true, sortBy: (r) => r.name, ...extra });
const count = (key, label, title, one, many) => ({
  key, label, kind: 'computed', title, width: '110px',
  render: (r) => (r[key] ? plural(r[key], one, many) : el('span', { class: 'muted' }, '—')),
  sortBy: (r) => r[key] ?? 0, sortDir: 'desc',
});

// Stored in: the container items an item is kept in, or compartments of them (any number; none is fine).
const storedIn = {
  key: 'places', label: 'Stored in', carry: true, title: 'Where the item lives when it is not in use: any containers (a closet, a shelf, a bin), or a compartment of one', width: 'minmax(150px, 0.9fr)',
  searchText: (r) => placesText(r),
  sortBy: (r) => placesText(r) || null,
  editor: (col, ctx) => {
    const p = placesPicker({ label: ctx.label, item: () => ctx.row()?.id ?? null, onDone: () => { if (!ctx.draft) ctx.commit(); } });
    return {
      nodes: [p.el], control: p.el,
      show: (v) => p.set(v || []),
      read: () => ({ value: p.value }),
      mark: (bad) => p.el.classList.toggle('invalid', !!bad),
      focus: () => p.el.focus(),
      relabel: (label) => p.el.setAttribute('aria-label', label),
    };
  },
};

// Before an item's name: its category's icon (a slot, filled again whenever the table is: the category can change).
const iconSlot = (r) => el('span', { class: 'cat-icon-slot', dataset: { item: r.id } });
function paintIcons(root) {
  for (const slot of root.querySelectorAll('.cat-icon-slot')) {
    const it = ref.by.items.get(Number(slot.dataset.item));
    const want = it ? categoryIcon(it.item_category_id) : null;
    const have = slot.firstElementChild;
    if (have && want && have.dataset.icon === want.dataset.icon && have.style.cssText === want.style.cssText) continue;
    slot.replaceChildren(...(want ? [want] : []));
  }
}

// A category's icon: chosen from the set built in, drawn in the category's colour.
const catIcon = {
  key: 'icon', label: 'Icon', width: 'minmax(150px, 0.8fr)', title: 'Shown before the names of the category’s items (Material Design Icons)',
  searchText: (r) => r.icon || '',
  sortBy: (r) => r.icon || null,
  editor: (col, ctx) => {
    const p = iconPicker({ label: ctx.label, color: () => ctx.row()?.color || null, onPick: () => { if (!ctx.draft) ctx.commit(); } });
    return {
      nodes: [p.el], control: p.el,
      show: (v, row) => p.set(v, row?.icon_path),
      read: () => ({ value: p.value }),
      mark: () => {},
      focus: () => p.focus(),
      relabel: (label) => p.el.setAttribute('aria-label', label),
    };
  },
};

// A container's compartments. In a saved row: their names, as the button that
// opens the editor (../compartments.js), or "—" for an item that is not a
// container. In a new row: a box to type them in, separated by commas, that
// is only usable while Container is ticked; they are made right after the
// item (itemStore below).
function compartmentsButton(r) {
  if (!r.is_container) return el('span', { class: 'muted' }, '—');
  const names = compartmentsOf(r.id).map((c) => c.name);
  return el('button', {
    type: 'button', class: `link compartments-btn${names.length ? '' : ' none'}`,
    title: names.length ? `${names.join(', ')}: click to change them` : `Give ${r.name} compartments`, 'aria-label': `Compartments of ${r.name}`,
    onClick: async () => { await compartmentsDialog(r); refreshTable(); },
  }, names.length ? names.join(', ') : 'Add…');
}
const compartments = {
  key: 'compartments', label: 'Compartments', width: 'minmax(170px, 1.15fr)',
  title: 'The parts of a container that things can be packed into: a backpack’s lid pocket, a car’s boot',
  sortBy: (r) => (r.is_container ? compartmentsOf(r.id).length : null), sortDir: 'desc',
  editor: (col, ctx) => {
    if (!ctx.draft) {
      // (As a computed column draws it: the cell is redrawn from the row.)
      const holder = el('span', { class: 'computed' });
      return { nodes: [holder], control: null, show: (_v, row) => holder.replaceChildren(...(row ? [compartmentsButton(row)] : [])) };
    }
    const box = compartmentsInput({ label: ctx.label, cls: 'cell-input' });
    // The row's Container box turns it on and off. (The row is put together as soon as its cells are made, so it is there by the next microtask.)
    queueMicrotask(() => {
      const row = box.el.closest('.row');
      const check = row?.querySelector('[data-col="is_container"] input[type="checkbox"]');
      if (!check) return;
      box.enable(check.checked);
      check.addEventListener('change', () => box.enable(check.checked));
    });
    return {
      nodes: [box.el], control: box.el,
      show: () => box.clear(),
      read: () => box.read(),
      mark: (bad) => box.mark(bad),
      focus: () => box.el.focus(),
    };
  },
};

// The items' rows are saved through the shared cache, except that a new
// item given compartments is made by createItem: the item, then they, in
// the order typed (a draft row sends what its compartments box read under
// "compartments", which is not a field of the item).
const itemStore = {
  ...refStore,
  save(table, id, body) {
    if (table !== 'items' || id != null || !('compartments' in body)) return refStore.save(table, id, body);
    const { compartments: names, ...item } = body;
    return createItem(item, names);
  },
};

const SECTIONS = [
  {
    table: 'items', title: 'Items', noun: 'item', label: (r) => r.name, store: itemStore, hierarchy: true,
    hierarchyHint: 'Where everything is kept. Each container is a box holding what is stored in it: the containers kept there as boxes of their own, its compartments, and its items. What is stored nowhere comes last; an item stored in several places is shown in each of them. Nothing is changed here: the button at the end of a row shows the item in the table.',
    hint: 'Everything you own that might go on a list. An item belongs to one category and is stored when not in use in any number of places, which are containers in the library themselves: a “Hall Closet”, a “Camp Bin” kept on “Garage Shelf A”. Its name is unique across the whole library. Tick Container for anything other items can be packed inside or stored in (a car, a backpack, a toiletry kit, a shelf): on a list, a container can hold items and other containers, as deep as you like, and can be given compartments to put them in (typed in its row when it is added, separated by commas, or later with the button in its row). When adding items, Enter saves one and starts the next. Click a column’s header to sort by it.',
    emptyText: 'The library is empty. Add the first item with the button above.',
    columns: [
      name({ width: 'minmax(180px, 1.4fr)', lead: iconSlot }),
      // (carry: a run of new items, Enter after Enter, starts each with the last one's category and place.)
      { key: 'item_category_id', label: 'Category', kind: 'select', options: 'item_categories', required: true, create: { noun: 'category' }, carry: true, width: 'minmax(130px, 0.75fr)', sortBy: (r) => nameOf('item_categories', r.item_category_id) || null },
      storedIn,
      // (Sorted ascending, the containers come first. 104px: room for the label and a sort arrow.)
      { key: 'is_container', label: 'Container', kind: 'check', title: 'Other items can be packed inside it, or stored in it', width: '104px', sortBy: (r) => (r.is_container ? 0 : 1) },
      compartments,
      count('list_count', 'On lists', 'How many lists the item is on', 'list'),
      // (Counted from the rows here rather than read from stored_count, which only a reload brings up to date when another row changes.)
      {
        ...count('stored_count', 'Stored here', 'How many items are stored in this one', 'item'),
        width: '116px', // (room for the label and a sort arrow)
        render: (r) => {
          const n = storedHere(r.id).length;
          return n ? plural(n, 'item') : el('span', { class: 'muted' }, '—');
        },
        sortBy: (r) => storedHere(r.id).length,
      },
    ],
  },
  {
    table: 'item_categories', title: 'Categories', noun: 'category', label: (r) => r.name, maxWidth: 860,
    hint: 'What kind of thing an item is: Clothing, Electronics, Camp… A category can carry an icon and a colour, shown before the names of its items in the library and on lists (a colour without an icon is a dot). A category can only be deleted once no item uses it. Click a column’s header to sort by it.',
    emptyText: 'No categories yet.',
    columns: [
      name(),
      catIcon,
      { key: 'color', label: 'Colour', kind: 'color', auto: true, autoTitle: 'No colour: the icon is drawn in the colour of the text', title: 'The icon’s colour', width: '150px', sortBy: (r) => r.color || null },
      count('item_count', 'Items', 'How many items are in the category', 'item'),
    ],
  },
];

const slug = (table) => table.replace(/_/g, '-');

// ---------------------------------------------------------------- sorting

/** What a section can be sorted by, for list/sort.js: its columns that say how (sortBy), in the table's order. */
function sortColumns(table) {
  const section = SECTIONS.find((s) => s.table === table);
  return Object.fromEntries(section.columns.filter((c) => c.sortBy).map((c) => [c.key, { label: c.label, value: c.sortBy, defaultDir: c.sortDir }]));
}

/** A section's sort as remembered in this browser: [{key, dir}] in order (keys are its columns' keys); [] is by name. */
export const sortOf = (table) => normalizeSort(prefs.get(`library.sort.${table}`), sortColumns(table));

function setSort(table, sort) { prefs.set(`library.sort.${table}`, normalizeSort(sort, sortColumns(table))); }

/**
 * A comparator for a section's rows (reference rows, as ref[table] holds
 * them) under its sort as it is now; ties go by name, then id. Get a fresh
 * one each time rows are put in order (it keeps the values it works out).
 *
 *   rows.sort(compareRows('items'))
 */
export const compareRows = (table) => compareBy(sortOf(table), sortColumns(table));

/** The same for the items: compareRows('items'). */
export const compareItems = () => compareRows('items');

// The table on the page, for the cells that need to redraw it (set in mount).
let refreshTable = () => {};

export async function mount(ctx) {
  // The counts (lists per item, items per category, items stored in each) change as lists and items change.
  try { await reloadRef(); } catch (e) { toast(e.message); }

  const section = SECTIONS.find((s) => slug(s.table) === ctx.params.get('section')) || SECTIONS[0];
  ctx.setTitle(section.title === 'Items' ? 'Library' : `${section.title} · Library`);

  let table;
  const navEl = el('nav', { class: 'settings-nav', 'aria-label': 'Library sections' });
  function renderNav() {
    navEl.replaceChildren(...SECTIONS.map((s) => el('a', {
      href: `#/library?section=${slug(s.table)}`, 'aria-current': s === section ? 'page' : null,
    }, el('span', { class: 'label' }, s.title), el('span', { class: 'count' }, ref[s.table].length))));
  }

  // After any change: the counts beside the sections, and every row's choices (a category made from one row's list is offered in the others).
  // (Built in the order of the section's sort; resort() puts the rows in order again when it changes.)
  table = refTable({ ...section, keepAdding: true, sort: compareRows(section.table), onChange: () => { renderNav(); table.refresh(); paintIcons(table.el); } });
  refreshTable = () => { table.refresh(); paintIcons(table.el); };

  /** Put the rows in the order of the sort, moving the ones out of place (a draft stays right under the header). */
  function resort() {
    const rows = [...table.el.querySelectorAll(':scope > .row[data-id]')];
    const cmp = compareRows(section.table);
    const of = (r) => ref.by[section.table].get(Number(r.dataset.id));
    const sorted = rows.filter(of).sort((a, b) => cmp(of(a), of(b)));
    if (sorted.every((r, i) => r === rows[i])) return;
    // (A control moved with its row loses focus: it gets it back.)
    const focused = document.activeElement;
    const end = table.el.querySelector(':scope > .empty');
    for (const r of sorted) table.el.insertBefore(r, end);
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }
  // The two ways to change the sort: the column headers and the Sort menu. Each tells the other.
  const sortSpec = { columns: sortColumns(section.table), get: () => sortOf(section.table) };
  const changeSort = (sort) => { setSort(section.table, sort); header.refresh(); sorter.refresh(); resort(); if (view === 'hierarchy') tree.render({ rebalance: true }); };
  const header = sortableHeader(table.el.querySelector(':scope > .row.header'), { ...sortSpec, set: changeSort });
  const sorter = sortButton({
    ...sortSpec, set: changeSort,
    tip: 'Click column headers to sort by them, in order.',
    note: 'Clicking a column’s header does the same: once to sort by it, again to turn it round, a third time to stop. A row added or changed stays where it is until the sort changes.'
      + (section.hierarchy ? ' In the hierarchy, what is stored in one place is sorted among itself, the containers first.' : ''),
  });

  // The hierarchy (the Items section only): the other view of the same rows, with the same filter and sort.
  let view = 'table';
  const tree = section.hierarchy ? hierarchyView({ compare: () => compareRows(section.table), onShow: showInTable }) : null;

  const filter = el('input', { type: 'search', class: 'filter-box', placeholder: `Filter ${section.title.toLowerCase()}…`, 'aria-label': `Filter ${section.title.toLowerCase()}` });
  const applyFilter = () => { table.setFilter(filter.value); if (view === 'hierarchy') { tree.setFilter(filter.value); syncTools(); } };
  filter.addEventListener('input', applyFilter);
  // (From the hierarchy, a new item is added in the table, where its row is.)
  const addBtn = el('button', { type: 'button', class: 'primary', id: 'btn-add', onClick: () => { setView('table'); table.addDraft(addBtn); } }, icon('plus', { size: 14 }), `Add ${section.noun}`);

  const viewBtn = (name, label, title) => el('button', { type: 'button', id: `btn-view-${name}`, title, 'aria-pressed': 'false', onClick: () => setView(name) }, label);
  const tableBtn = viewBtn('table', 'Table', 'The items as a table, where they are added and changed');
  const treeBtn = viewBtn('hierarchy', 'Hierarchy', 'Where everything is kept: containers as boxes holding what is stored in them');
  const expandBtn = el('button', { type: 'button', id: 'btn-expand-all', 'aria-label': 'Expand all', onClick: () => { tree.expandAll(); syncTools(); } }, icon('expand-all'));
  const collapseBtn = el('button', { type: 'button', id: 'btn-collapse-all', 'aria-label': 'Collapse all', onClick: () => { tree.collapseAll(); syncTools(); } }, icon('collapse-all'));
  const openers = el('div', { class: 'group', role: 'group', 'aria-label': 'Containers', hidden: true }, expandBtn, collapseBtn);
  ctx.toolbar.append(
    filter, sorter.el, openers,
    tree ? el('div', { class: 'group view-switch', role: 'group', 'aria-label': 'View' }, tableBtn, treeBtn) : null,
    el('span', { class: 'spacer' }), addBtn);

  const hint = el('p', { class: 'hint' }, section.hint);
  const wrap = el('div', { class: 'table-wrap' }, table.el);
  if (section.maxWidth) wrap.style.maxWidth = `${section.maxWidth}px`;
  if (tree) tree.el.hidden = true;
  const body = el('div', { class: 'settings-body' },
    el('div', { class: 'section' }, el('h2', {}, section.title), hint, wrap, tree ? tree.el : null));
  renderNav();
  ctx.main.append(el('div', { class: 'settings-layout' }, navEl, body));
  paintIcons(table.el);
  // (Rows drawn later, a filter undone or a draft saved, get theirs too.)
  const painter = new MutationObserver(() => paintIcons(table.el));
  painter.observe(table.el, { childList: true, subtree: true });

  /** The hierarchy's own buttons follow what it shows (as a list's do). */
  function syncTools() {
    const { openable, filtering } = tree.counts();
    for (const b of [expandBtn, collapseBtn]) b.disabled = !openable || filtering;
    expandBtn.title = filtering ? 'Every match is shown while the filter is on' : 'Open every container';
    collapseBtn.title = filtering ? 'Every match is shown while the filter is on' : 'Close every container';
  }

  /** Show the table or the hierarchy (drawn afresh from the library as it is now). */
  function setView(next) {
    if (!tree) return;
    view = next === 'hierarchy' ? 'hierarchy' : 'table';
    prefs.set('library.view', view);
    const on = view === 'hierarchy';
    wrap.hidden = on;
    tree.el.hidden = !on;
    openers.hidden = !on;
    hint.textContent = on ? section.hierarchyHint : section.hint;
    for (const [b, is] of [[tableBtn, !on], [treeBtn, on]]) { b.classList.toggle('active', is); b.setAttribute('aria-pressed', String(is)); }
    if (on) { tree.setFilter(filter.value); syncTools(); }
  }

  /** From a row of the hierarchy: the item's row in the table, in view, with its name ready to change. */
  function showInTable(item) {
    setView('table');
    const row = () => table.el.querySelector(`:scope > .row[data-id="${item.id}"]`);
    // (A filter that hides the row there goes: the two views do not match on quite the same text.)
    if (row()?.hidden) { filter.value = ''; applyFilter(); }
    const r = row();
    if (!r) return;
    r.scrollIntoView({ block: 'center' });
    r.querySelector('input, select, button')?.focus({ preventScroll: true });
  }

  if (tree) setView(prefs.get('library.view') === 'hierarchy' ? 'hierarchy' : 'table');

  return () => {
    painter.disconnect();
    if (tree) tree.destroy();
  };
}
