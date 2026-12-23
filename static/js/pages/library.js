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

import { ref, refStore, reloadRef, createItem, nameOf, compartmentsOf, placesText, storedHere, categoryIcon, ownerChip, ownerName } from '../state.js';
import { compartmentsDialog, compartmentsInput } from '../compartments.js';
import { placesPicker } from '../places.js';
import { iconColumn } from '../caticons.js';
import { normalizeSort, compareBy, sortButton, sortableHeader } from '../list/sort.js';
import { api } from '../api.js';
import { el, toast, sentence, plural, fold, prefs } from '../util.js';
import { icon } from '../icons.js';
import { popover, menu, modal } from '../widgets.js';
import { saveRef } from '../state.js';
import { refTable, rowText } from '../refedit.js';
import { hierarchyView } from '../library/hierarchy.js';
import { listCategoryName } from '../listcats.js';

const name = (extra = {}) => ({ key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 127, primary: true, sortBy: (r) => r.name, ...extra });
const count = (key, label, title, one, many) => ({
  key, label, kind: 'computed', title, width: '110px',
  render: (r) => (r[key] ? plural(r[key], one, many) : el('span', { class: 'muted' }, '—')),
  sortBy: (r) => r[key] ?? 0, sortDir: 'desc',
});

// On lists: how many lists an item is on, as a button that opens the lists
// themselves: each a link to the list, with its category beside it. (Asked of
// the server when it is opened: the count in the row is
// as old as the page.)
let listsSeq = 0;
function listsButton(r) {
  if (!r.list_count) return el('span', { class: 'muted' }, '—');
  const btn = el('button', {
    type: 'button', class: 'link lists-btn', title: `Show the lists ${r.name} is on`, 'aria-label': `${r.name} is on ${plural(r.list_count, 'list')}: show them`, 'aria-haspopup': 'menu',
    onClick: async () => {
      const seq = ++listsSeq;
      let lists;
      try {
        lists = await api.itemLists(r.id);
      } catch (e) {
        toast(sentence(e.message));
        return;
      }
      if (seq !== listsSeq || !btn.isConnected) return; // another one was asked for meanwhile, or the row is gone
      const link = (l) => ({ label: l.name, href: `#/list?id=${l.id}`, title: `Open ${l.name}`, hint: [listCategoryName(l.list_category_id), l.entries > 1 ? `${l.entries} entries` : ''].filter(Boolean).join(' · ') });
      const close = popover(btn, el('div', { class: 'item-lists', dataset: { item: r.id } }, menu([
        { note: lists.length ? `${r.name} is on ${plural(lists.length, 'list')}` : `${r.name} is on no list any more` },
        ...lists.map(link),
      ], () => close())));
      close.element?.querySelector('a')?.focus();
    },
  }, plural(r.list_count, 'list'));
  return btn;
}
const onLists = { ...count('list_count', 'On lists', 'How many lists the item is on: click the number to see them', 'list'), width: '92px', render: listsButton };

// Comments: anything worth remembering about the item, on as many lines as it takes. Not a column (a line
// of a long text says little, and the table has columns enough): an "i" among the row's buttons, as after
// the item's name on a list. It is lit when the item has comments, which pointing at it shows; clicking it
// opens a box to write them in.
function commentsAction(handle) {
  const btn = el('button', { type: 'button', class: 'comments-btn', dataset: { item: handle.row.id }, onClick: () => editComments(handle.row) }, icon('info', { size: 14 }));
  paintComments(btn);
  return btn;
}
function paintComments(btn) {
  const it = ref.by.items.get(Number(btn.dataset.item));
  if (!it) return;
  btn.classList.toggle('has', !!it.comments);
  btn.title = it.comments ? `Comments: ${it.comments}\n\n(Click to change them)` : `Add comments on ${it.name}`;
  btn.setAttribute('aria-label', it.comments ? `Comments on ${it.name}: ${it.comments}` : `Add comments on ${it.name}`);
}
function editComments(r) {
  const text = r.comments || '';
  const box = el('textarea', { id: 'item-comments', rows: 6, maxlength: 2000, placeholder: 'Anything worth remembering about the item' });
  box.value = text;
  const m = modal({
    title: `Comments on “${r.name}”`,
    body: el('div', { class: 'field' }, el('label', { for: 'item-comments' }, 'Comments'), box),
    actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => {
      const next = box.value.trim();
      if (next === text) return true;
      try {
        await saveRef('items', r.id, { comments: next || null });
      } catch (e) {
        toast(sentence(e.message));
        return false;
      }
      refreshTable();
      return true;
    } }],
  });
  m.el.classList.add('item-comments');
  box.focus();
}

// Stored in: the container items an item is kept in, or compartments of them (any number; none is fine).
const storedIn = {
  key: 'places', label: 'Stored in', title: 'Where the item lives when it is not in use: any containers (a closet, a shelf, a bin), or a compartment of one', width: 'minmax(130px, 0.9fr)',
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

// Before an item's name: its category's icon and its owner's letter (a slot, filled again whenever the table is:
// either can change).
const iconSlot = (r) => el('span', { class: 'cat-icon-slot', dataset: { item: r.id } });
function paintIcons(root) {
  for (const slot of root.querySelectorAll('.cat-icon-slot')) {
    const it = ref.by.items.get(Number(slot.dataset.item));
    const want = it ? [categoryIcon(it.item_category_id), ownerChip(it)].filter(Boolean) : [];
    // (Only what is different is put in: the table is watched for changes, and this is one.)
    if (want.map((e) => e.outerHTML).join('') !== slot.innerHTML) slot.replaceChildren(...want);
  }
}

// A category's icon: chosen from the set built in, drawn in the category's colour.
const catIcon = iconColumn('Shown before the names of the category’s items (Material Design Icons)');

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
  key: 'compartments', label: 'Compartments', width: 'minmax(170px, 2fr)',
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

/**
 * An "i" that says something about the page while the pointer rests on it or it has the focus (a tap or a
 * click gives it that): {el, set(text), hide()}. The text is the button's description for a screen reader.
 */
function aboutTip(label, text) {
  const tip = el('div', { class: 'about-tip', role: 'tooltip', id: 'about-tip' }, text);
  const btn = el('button', { type: 'button', class: 'bare icon about-btn', id: 'btn-about', 'aria-label': label, 'aria-describedby': 'about-tip' }, icon('info', { size: 16 }));
  const show = () => {
    document.body.append(tip);
    const r = btn.getBoundingClientRect(), t = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - t.width - 8))}px`;
    tip.style.top = `${r.bottom + 6}px`;
  };
  const hide = () => tip.remove();
  btn.addEventListener('pointerenter', show);
  btn.addEventListener('pointerleave', () => { if (document.activeElement !== btn) hide(); });
  btn.addEventListener('focus', show);
  btn.addEventListener('blur', hide);
  // (Safari does not give a clicked button the focus.)
  btn.addEventListener('click', () => { btn.focus(); show(); });
  btn.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tip.isConnected) { e.stopPropagation(); hide(); } });
  return { el: btn, set: (now) => { tip.textContent = now; }, hide };
}

const SECTIONS = [
  {
    table: 'items', title: 'Items', icon: 'box', noun: 'item', label: (r) => r.name, store: itemStore, hierarchy: true,
    // (The row's buttons: its comments, and Delete.)
    actions: (handle) => [commentsAction(handle)], actionsWidth: '94px',
    hierarchyHint: 'Where everything is kept: each container is a box holding what is stored in it. Items stored nowhere come last; an item stored in several places is shown in each. Nothing is changed here: the button at the end of a row shows the item in the table.',
    hint: 'Everything you own that might go on a list. An item has a unique name and one category, may have an owner, and is stored in any number of places: containers in the library. Tick Container for anything that holds other items (a bag, a bin, a shelf); a container can have compartments. Enter saves a new item and starts the next. Click a column’s header to sort.',
    emptyText: 'The library is empty. Add the first item with the button above.',
    columns: [
      name({ width: 'minmax(160px, 1.4fr)', lead: iconSlot }),
      // (A new item's category and place start empty every time, in a run of new items too: they are not the last one's.)
      { key: 'item_category_id', label: 'Category', kind: 'select', options: 'item_categories', required: true, create: { noun: 'category' }, width: 'minmax(126px, 0.75fr)', sortBy: (r) => nameOf('item_categories', r.item_category_id) || null },
      storedIn,
      // Whose it is: one of Burrow's users, or nobody's in particular. (Their letter is shown before the item's name.)
      { key: 'owner_id', label: 'Owner', kind: 'select', options: 'users', noneLabel: '—', title: 'Whose the item is, if it is somebody’s in particular: the first letter of their name is shown, in their colour, before the item’s name here and on lists', width: '80px', sortBy: (r) => ownerName(r) || null },
      // (Sorted ascending, the containers come first. 104px: room for the label and a sort arrow.)
      { key: 'is_container', label: 'Container', kind: 'check', title: 'Other items can be packed inside it, or stored in it', width: '104px', sortBy: (r) => (r.is_container ? 0 : 1) },
      compartments,
      // Something to be careful of wherever the item goes: a list draws the item in red, with this text to hand.
      { key: 'warnings', label: 'Warning', kind: 'text', maxLength: 255, cls: 'warn-cell', width: 'minmax(100px, 0.7fr)', placeholder: ' ',
        title: 'Something to be careful of wherever the item goes, such as “Prohibited in carry-on baggage”. A list shows an item with a warning in red.',
        sortBy: (r) => r.warnings || null },
      onLists,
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
    table: 'item_categories', title: 'Categories', icon: 'tag', noun: 'category', label: (r) => r.name, maxWidth: 860,
    hint: 'What kind of thing an item is: Clothing, Electronics, Camp… Its icon and colour are shown before the names of its items. A category can be deleted once no item uses it. Click a column’s header to sort.',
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
  const navEl = el('nav', { class: 'settings-nav lib-nav', 'aria-label': 'Library sections' });
  function renderNav() {
    // (A rail of icons, so that the table has the page's width: the section's name and how many it has are
    // in what shows under the pointer, and are read out.)
    navEl.replaceChildren(...SECTIONS.map((s) => el('a', {
      href: `#/library?section=${slug(s.table)}`, 'aria-current': s === section ? 'page' : null,
      title: `${s.title} (${ref[s.table].length})`, dataset: { section: slug(s.table) },
    }, icon(s.icon, { size: 18 }), el('span', { class: 'label' }, s.title))));
  }

  // After any change: the counts beside the sections, and every row's choices (a category made from one row's list is offered in the others).
  // (Built in the order of the section's sort; resort() puts the rows in order again when it changes.)
  table = refTable({ ...section, keepAdding: true, sort: compareRows(section.table), onChange: () => { renderNav(); table.refresh(); paint(); } });
  const paint = () => { paintIcons(table.el); table.el.querySelectorAll('.comments-btn').forEach(paintComments); };
  refreshTable = () => { table.refresh(); paint(); };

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
  /** Does nothing in the view on the page pass the filter? */
  function nothingFound() {
    if (view === 'hierarchy') return tree.counts().matches === 0;
    const words = fold(filter.value).split(/\s+/).filter(Boolean);
    return !ref[section.table].some((r) => { const text = rowText(section, r); return words.every((w) => text.includes(w)); });
  }
  /**
   * Open the new row. What was looked for and not found is what is being added: the text of the filter is its
   * name, to change or to save as it is. The filter stays as typed: a row that was just added is in view
   * whatever the filter says (refedit.js), and a Cancel leads back to the search as it was.
   * (From the hierarchy, a new item is added in the table, where its row is.)
   */
  function add() {
    const looked = filter.value.trim().slice(0, 127);
    const start = looked && nothingFound() ? { name: looked } : null;
    setView('table');
    table.addDraft(addBtn, start);
    // (A new row that was open already is only given the focus: it takes the name if it has none.)
    const box = start && table.el.querySelector(':scope > .row.new [data-col="name"] input');
    if (box && !box.value.trim()) box.value = looked;
  }
  const addBtn = el('button', { type: 'button', class: 'primary', id: 'btn-add', onClick: add }, icon('plus', { size: 14 }), `Add ${section.noun}`);

  const viewBtn = (name, label, title) => el('button', { type: 'button', id: `btn-view-${name}`, title, 'aria-pressed': 'false', onClick: () => setView(name) }, label);
  const tableBtn = viewBtn('table', 'Table', 'The items as a table, where they are added and changed');
  const treeBtn = viewBtn('hierarchy', 'Hierarchy', 'Where everything is kept: containers as boxes holding what is stored in them');
  const expandBtn = el('button', { type: 'button', id: 'btn-expand-all', 'aria-label': 'Expand all', onClick: () => { tree.expandAll(); syncTools(); } }, icon('expand-all'));
  const collapseBtn = el('button', { type: 'button', id: 'btn-collapse-all', 'aria-label': 'Collapse all', onClick: () => { tree.collapseAll(); syncTools(); } }, icon('collapse-all'));
  // What the section is and how it is used: said under an "i" in the title bar, not at the top of the page.
  const about = aboutTip(`About ${section.title.toLowerCase()}`, section.hint);
  const openers = el('div', { class: 'group', role: 'group', 'aria-label': 'Containers', hidden: true }, expandBtn, collapseBtn);
  ctx.toolbar.append(
    filter, sorter.el, openers,
    tree ? el('div', { class: 'group view-switch', role: 'group', 'aria-label': 'View' }, tableBtn, treeBtn) : null,
    about.el, el('span', { class: 'spacer' }), addBtn);

  const wrap = el('div', { class: 'table-wrap' }, table.el);
  if (section.maxWidth) wrap.style.maxWidth = `${section.maxWidth}px`;
  if (tree) tree.el.hidden = true;
  const body = el('div', { class: 'settings-body' },
    el('div', { class: 'section' }, el('h2', { class: 'lib-title' }, section.title), wrap, tree ? tree.el : null));
  renderNav();
  ctx.main.append(el('div', { class: 'settings-layout lib-layout' }, navEl, body));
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
    about.set(on ? section.hierarchyHint : section.hint);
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
    about.hide();
    painter.disconnect();
    if (tree) tree.destroy();
  };
}
