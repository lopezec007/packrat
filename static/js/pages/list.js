// One list (#/list?id=3): its containers as boxes within boxes, the items
// packed into each listed inside it, everything tinted by status
// (list/boxes.js draws it).
//
// This module is the controller. It owns the state (the entries, the
// selection, which containers and compartments are closed, the sort order
// and filter, how wide the columns of boxes are to be), every
// change to the list (which it sends to the server and applies to the
// state), and the keyboard: the view says where an arrow key leads, and a
// status's shortcut key gives the selected entry that status. A container's
// status is its own: nothing here derives it from what is inside.
//
// The view is {el, render({rebalance}), reflow(), pinHeadings(), showSelection(reveal), showHeading(id, compartment),
// key(event) -> handled, updateRow(id), focusDraft(), destroy()}. Drawing it again never scrolls the page; the
// selection is only brought into view (reveal) when a key has moved it, not when what is selected has changed.
//
// Beside the list is its comments panel: notes about the list as a whole, in
// a sidebar that opens and closes (a strip down the right edge while closed;
// across the top on a phone). What is typed is saved as it is typed.
//
// URL parameter: id (the list). The sort (list/sort.js), whether the category
// and storage location are shown, and the width of the columns are remembered
// per browser; the closed containers and compartments per browser and list.
// Whether the headings stay at the top of the page while the list is scrolled
// is the user's own preference, kept by the server (state.js userPrefs).
//
// Printing (the ⋯ menu, or the browser's own Print) prints what is on screen:
// see @media print in css/list.css.

import { api } from '../api.js';
import { ref, reloadRef, statuses, statusForKey, compartmentsOf, userPrefs, saveUserPref } from '../state.js';
import { el, toast, sentence, plural, fold, typingTarget, prefs } from '../util.js';
import { icon } from '../icons.js';
import { menuButton, multiSelect, modal, popover, overlayOpen, promptText, menu as widgetMenu } from '../widgets.js';
import { statusChip, countByStatus } from '../status.js';
import { buildTree, applyFilter, visibleNodes, isWithin, above, clashWith, copyName, compKey } from '../list/model.js';
import { normalizeSort, sortButton } from '../list/sort.js';
import { boxesView, COL_WIDTH, normalizeColWidth } from '../list/boxes.js';
import { openNewList } from '../newlist.js';
import { openImport } from '../importlists.js';
import { listCategorySelect, listCategoryName, listSections } from '../listcats.js';
import { listStatusPick, listStatusName, openListStatusMenu } from '../liststatus.js';
import { editItemDialog } from '../list/additem.js';
import { iconSvg } from '../caticons.js';

// What stands for a list's status while it has none: a tag with a plus (Material Design Icons, "tag-plus-outline").
const NO_STATUS_ICON = 'M6.5 5A1.5 1.5 0 1 0 8 6.5A1.5 1.5 0 0 0 6.5 5M21.41 11.58L12.41 2.58A2 2 0 0 0 11 2H4A2 2 0 0 0 2 4V11A2 2 0 0 0 2.59 12.42L3 12.82A5.62 5.62 0 0 1 5.08 12.08L4 11V4H11L20 13L13 20L11.92 18.92A5.57 5.57 0 0 1 11.18 21L11.59 21.41A2 2 0 0 0 13 22A2 2 0 0 0 14.41 21.41L21.41 14.41A2 2 0 0 0 22 13A2 2 0 0 0 21.41 11.58M10 19H7V22H5V19H2V17H5V14H7V17H10Z';

export async function mount(ctx) {
  const id = Number(ctx.params.get('id'));
  let lists, detail;
  try {
    [lists, detail] = await Promise.all([api.lists(), api.list(id), reloadRef()]);
  } catch (e) {
    ctx.main.append(el('p', { class: 'empty' },
      e.status === 404 ? 'There is no such list (it may have been deleted). ' : `${sentence(e.message)}. `,
      el('a', { href: '#/lists' }, 'Back to the lists')));
    return undefined;
  }

  // ---------------------------------------------------------------- state

  const st = {
    list: { id: detail.id, name: detail.name, list_category_id: detail.list_category_id, list_status_id: detail.list_status_id ?? null, root_id: detail.root_id ?? null, comments: detail.comments ?? '' },
    rows: detail.contents, // the list's own entries
    // The lists it links (importlists.js, "Link"): [{list_id, name, direct, contents}], each one's entries as they
    // are on that list now, with the status and notes they have on this one. linkedRows is those entries, each
    // marked with the list it is from (row.linked); they are drawn (model.js) but only their status and notes are
    // changed here, and nothing is added to them or moved among them.
    linked: [],
    linkedRows: [],
    tree: null,
    visible: [],          // the nodes that are drawn, in reading order
    selected: null,       // an entry's id
    collapsed: new Set(prefs.get(`closed.${id}`, [])), // the containers that are closed, by their entries' ids
    // The compartments that are closed: of one container on the list each (list/model.js compKey).
    closedComps: new Set(prefs.get(`closed.comps.${id}`, [])),
    sort: normalizeSort(prefs.get('list.sort')), // [{key, dir}] in order; empty = by name (list/sort.js)
    words: [],
    statusFilter: new Set(),
    filtering: false,
    matches: 0,
    adding: null,         // {container: its entry's id | null, compartment: id | null} while the add-entry row is open
    showMeta: prefs.get('list.meta', true) !== false, // each entry's category and storage location are shown
    // How wide a column of boxes is to be, in pixels: as many columns as fit at that width share the page's (list/boxes.js).
    colWidth: normalizeColWidth(prefs.get('list.colwidth')),
    sticky: userPrefs.sticky_headings, // the headings of what is being read stay at the top of the page
  };
  ctx.setTitle(st.list.name);

  /** Take the list as the server has it: its own entries and those of the lists it links. */
  function take(d) {
    // (The list's own container goes with its entry: the server clears it when that is moved or removed.)
    if (st.list && 'root_id' in d) st.list.root_id = d.root_id ?? null;
    st.rows = d.contents;
    st.linked = d.linked ?? [];
    st.linkedRows = st.linked.flatMap((l) => l.contents.map((c) => Object.assign(c, { linked: l.list_id })));
  }
  take(detail);
  const rowById = (rowId) => st.rows.find((r) => r.id === rowId) ?? st.linkedRows.find((r) => r.id === rowId);
  /** How many entries the page shows: the list's own and the linked lists'. */
  const entryCount = () => st.rows.length + st.linkedRows.length;
  /** Save a change to an entry: its own row, or for a linked list's entry what it has on this list. */
  const saveEntry = (row, body) => (row.linked != null ? api.updateLinked(st.list.id, row.id, body) : api.updateContent(row.id, body));
  /** Is the same item, with the same notes, already in this container (its entry's id; null = the top level)? */
  const taken = (node, container) => clashWith(st.rows, { ...node.row, parent_id: container }) != null;
  const saveCollapsed = () => prefs.set(`closed.${id}`, [...st.collapsed]);
  const saveClosedComps = () => prefs.set(`closed.comps.${id}`, [...st.closedComps]);
  /** Have a compartment open (something was put in it, or is about to be). */
  const openCompartment = (container, compartment) => { if (container != null && compartment != null && st.closedComps.delete(compKey(container, compartment))) saveClosedComps(); };
  /** A container on the list, by its entry's id (undefined for anything else). */
  // (A linked list's container is not one: nothing is put into it from here.)
  const containerNode = (rowId) => { const n = st.tree.nodes.get(rowId); return n?.item?.is_container && n.row.linked == null ? n : undefined; };

  function rebuild() {
    const before = st.visible.map((n) => n.id); // the order the entries were in view, to find the selection a new home
    st.tree = buildTree([...st.rows, ...st.linkedRows], st.sort, st.linked);
    st.filtering = st.words.length > 0 || st.statusFilter.size > 0;
    st.matches = applyFilter(st.tree, { words: st.words, statuses: st.statusFilter });
    st.visible = visibleNodes(st.tree, st.collapsed, st.filtering, st.closedComps);
    // The add-entry row needs its place to still be there.
    if (st.adding && st.adding.container != null && !containerNode(st.adding.container)) st.adding = null;
    if (st.adding && st.adding.compartment != null && ref.by.compartments.get(st.adding.compartment)?.item_id !== containerNode(st.adding.container)?.row.item_id) st.adding.compartment = null;
    // A container that is gone is no longer closed (its entry's id is not used again).
    for (const rowId of st.collapsed) if (!st.tree.nodes.has(rowId)) st.collapsed.delete(rowId);
    // Nor is a compartment closed whose container is gone, or is no longer its container's.
    for (const key of st.closedComps) {
      const [rowId, compartment] = key.split(':').map(Number);
      if (ref.by.compartments.get(compartment)?.item_id !== st.tree.nodes.get(rowId)?.row.item_id) st.closedComps.delete(key);
    }
    reselect(before);
  }

  /**
   * Keep the selection on an entry that is drawn, so a status key never
   * changes something out of sight: an entry inside a container that is now
   * closed, or in a compartment that is, hands the selection to that container
   * (the nearest one around it that is drawn); one that is gone, or no longer
   * passes the filter, to the entry that came after it (or before).
   */
  function reselect(before) {
    if (st.selected == null) return;
    const inView = new Set(st.visible.map((n) => n.id));
    if (!inView.has(st.selected)) {
      const node = st.tree.nodes.get(st.selected);
      let home = null;
      if (node && node.show) for (let p = above(node); p && home == null; p = above(p)) if (inView.has(p.id)) home = p.id;
      if (home == null) {
        const i = before.indexOf(st.selected);
        if (i >= 0) home = before.slice(i + 1).find((x) => inView.has(x)) ?? before.slice(0, i).reverse().find((x) => inView.has(x)) ?? null;
      }
      st.selected = home;
    }
  }

  // Changes go to the server one at a time, in the order they were made, so
  // their answers come back in that order too. `writes` counts every change
  // started or finished: refresh() uses it to tell that what it read is stale.
  let queue = Promise.resolve();
  let writes = 0;
  async function tracked(fn) {
    writes++;
    try { return await fn(); } finally { writes++; }
  }
  function enqueue(fn) {
    const run = queue.then(() => tracked(fn));
    queue = run.catch(() => {});
    return run;
  }
  // Status changes on their way, per entry: {confirmed: the status the server last agreed to, n: answers awaited}.
  const pendingStatus = new Map();

  // ---------------------------------------------------------------- elements

  const legend = el('div', { class: 'legend-row', role: 'group', 'aria-label': 'Statuses' });
  const viewHolder = el('div', { class: 'list-view' });
  // The heading of the printed page (on screen the title bar says all this).
  const printTitle = el('div', { class: 'print-only print-title' });
  // The list, and beside it its comments (below).
  const sideHolder = el('aside', { class: 'list-side', 'aria-label': 'Comments on the list' });
  ctx.main.append(printTitle, el('div', { class: 'list-layout' }, viewHolder, sideHolder));

  let theView; // made below, once `act` exists
  const view = () => theView;

  /** Draw everything again; {rebalance} also works the cards' columns out afresh (list/masonry.js). */
  function render({ rebalance = false } = {}) {
    rebuild();
    renderLegend();
    syncToolbar();
    view().render({ rebalance });
  }

  /** The statuses with their keys and counts; clicking one gives it to the selected entry. */
  function renderLegend() {
    const counts = countByStatus([...st.rows, ...st.linkedRows]);
    const selected = st.selected != null ? st.tree.nodes.get(st.selected) : null;
    legend.replaceChildren(
      ...statuses().map((s) => statusChip(s, {
        key: true, count: counts[s.id] || 0,
        title: selected ? `Give “${selected.name}” the status ${s.name} (key ${s.shortcut.toUpperCase()})` : `${s.name}: select an entry, then press ${s.shortcut.toUpperCase()} (or click here)`,
        onClick: () => { if (st.selected != null) act.setStatus(st.selected, s.id); else toast('Select an entry first.', { info: true, ms: 2500 }); },
      })),
      el('span', { class: 'legend-total muted', title: st.filtering ? 'Entries that pass the filter, of all the entries on the list' : 'Entries on the list' }, st.filtering
        ? `${st.matches} of ${plural(entryCount(), 'entry', 'entries')}`
        : plural(entryCount(), 'entry', 'entries')));
    fitLegend();
  }

  /**
   * Make the legend fit the one line of the title bar: when it is wider than
   * the room it has, drop the entry count, then the chips' names (which the
   * tooltips still give). Measured rather than guessed from the window's
   * width: how much room there is depends on the statuses and their names.
   *
   * The chips without their names are the least the legend can be
   * (--legend-min, its min-width in css/list.css). Burrow's shell measures
   * the controls to place them: when they do not fit beside the pages with
   * the legend at that, it gives them a line of their own, where the legend
   * has its names back (and wraps, on a phone).
   */
  function fitLegend() {
    legend.classList.add('no-total', 'no-names');
    const chips = [...legend.querySelectorAll('.status-chip')];
    const least = Math.ceil(chips.reduce((w, c) => w + c.getBoundingClientRect().width, 0)
      + (parseFloat(getComputedStyle(legend).columnGap) || 0) * Math.max(0, chips.length - 1));
    if (legend.style.getPropertyValue('--legend-min') !== `${least}px`) legend.style.setProperty('--legend-min', `${least}px`);
    legend.classList.remove('no-total', 'no-names');
    const tooWide = () => legend.scrollWidth > legend.clientWidth + 1;
    if (tooWide()) legend.classList.add('no-total');
    if (tooWide()) legend.classList.add('no-names');
  }
  const legendFit = new ResizeObserver(() => fitLegend());
  legendFit.observe(document.getElementById('toolbar'));

  // ---------------------------------------------------------------- actions

  const act = {
    /** Select an entry (null = nothing). */
    select(rowId, { reveal = true } = {}) {
      if (st.selected === rowId) { if (reveal) view().showSelection(true); return; }
      st.selected = rowId;
      view().showSelection(reveal);
      renderLegend();
    },

    /** Open or close a container (open: true/false; omitted = the other state). */
    toggle(node, open) {
      if (!node.children.length && !node.links.length) return;
      const isOpen = !st.collapsed.has(node.id);
      const want = open ?? !isOpen;
      if (want === isOpen) return;
      if (want) st.collapsed.delete(node.id); else st.collapsed.add(node.id);
      // Closing a container that holds the selection selects the container.
      const sel = st.selected != null ? st.tree.nodes.get(st.selected) : null;
      if (!want && sel && sel !== node && isWithin(sel, node)) st.selected = node.id;
      saveCollapsed();
      render();
      if (!want) view().showHeading(node.id);
    },

    /**
     * Open or close a compartment of a container on the list (open: true/false; omitted = the other state).
     * What is selected inside one that closes hands the selection to the container (reselect).
     */
    toggleCompartment(node, compartment, open) {
      const key = compKey(node.id, compartment);
      const isOpen = !st.closedComps.has(key);
      const want = open ?? !isOpen;
      if (want === isOpen) return;
      if (want) st.closedComps.delete(key); else st.closedComps.add(key);
      saveClosedComps();
      render();
      if (!want) view().showHeading(node.id, compartment);
    },

    /** Everything open: the containers, and their compartments. */
    expandAll() { st.collapsed.clear(); st.closedComps.clear(); saveCollapsed(); saveClosedComps(); render({ rebalance: true }); },

    collapseAll() {
      for (const n of st.tree.containers) if (n.children.length || n.links.length) st.collapsed.add(n.id);
      // The selection moves up to its outermost container, which is still in view.
      let sel = st.selected != null ? st.tree.nodes.get(st.selected) : null;
      while (sel && above(sel)) sel = above(sel);
      if (sel) st.selected = sel.id;
      saveCollapsed();
      render({ rebalance: true });
    },

    /**
     * Give an entry a status; {advance} then moves the selection to the next
     * entry in view. The change shows at once. Several in a row on one entry
     * (two keys in quick succession) are sent in order and the last answer
     * decides: a failure falls back to the last status the server agreed to.
     * The page stays scrolled where it is, so the entry stays where it is on
     * the screen; only moving on to one that is out of view brings that in.
     */
    setStatus(rowId, statusId, { advance = false } = {}) {
      const row = rowById(rowId);
      if (!row) return;
      const next = advance ? st.visible[st.visible.findIndex((n) => n.id === rowId) + 1] : null;
      if (row.status_id === statusId) {
        if (next) act.select(next.id);
        return;
      }
      const p = pendingStatus.get(rowId) || { confirmed: row.status_id, n: 0 };
      p.n++;
      pendingStatus.set(rowId, p);
      row.status_id = statusId;
      const moves = st.selected === rowId && !!next;
      if (moves) st.selected = next.id;
      render();
      if (moves) view().showSelection(true);
      const settle = (err) => {
        p.n--;
        if (err) toast(sentence(err.message));
        if (p.n > 0) return; // a later change to this entry is still on its way: its answer decides
        pendingStatus.delete(rowId);
        const now = rowById(rowId);
        if (now && now.status_id !== p.confirmed) { now.status_id = p.confirmed; render(); }
      };
      enqueue(() => saveEntry(row, { status_id: statusId })).then((saved) => { p.confirmed = saved.status_id; settle(null); }, settle);
    },

    /** Save a change to an entry's quantity, unit or notes; resolves to whether it was saved. */
    async edit(rowId, body) {
      const row = rowById(rowId);
      if (!row) return false;
      const keys = Object.keys(body);
      const before = Object.fromEntries(keys.map((k) => [k, row[k]]));
      Object.assign(row, body); // at once, so that a redraw while it is being saved shows what was typed
      try {
        const saved = await enqueue(() => saveEntry(row, body));
        const now = rowById(rowId);
        if (now) for (const k of keys) now[k] = saved[k]; // as the server stored it (trimmed)
      } catch (e) {
        const now = rowById(rowId);
        if (now) Object.assign(now, before);
        toast(sentence(e.message));
        view().updateRow(rowId);
        return false;
      }
      return true;
    },

    /** Open the add-entry row at the top level (no arguments), inside a container (its entry's id), or in one of its compartments. */
    startAdd(container = null, compartment = null) {
      if (!statuses().length) { toast('There are no statuses yet: add one under Settings first.'); return; }
      if (container != null && st.collapsed.delete(container)) saveCollapsed();
      openCompartment(container, compartment);
      st.adding = { container, compartment: container == null ? null : compartment };
      render();
      view().focusDraft();
    },

    cancelAdd() { st.adding = null; render(); },

    /**
     * Change the library item an entry is of, here (list/additem.js). The list is drawn again with what
     * was saved: after a Cancel too, since a container's compartments are changed in an editor of their own.
     */
    async editItem(itemId) {
      const item = ref.by.items.get(itemId);
      if (!item) return;
      const saved = await editItemDialog(item);
      render();
      if (saved) view().showSelection(false);
    },

    /** Add an entry; resolves to the new row, or null when the server refused it. */
    async add(body) {
      let row;
      try {
        row = await tracked(() => api.addContent(st.list.id, body));
      } catch (e) {
        toast(sentence(e.message));
        return null;
      }
      st.rows.push(row);
      st.selected = row.id;
      render();
      return row;
    },

    /**
     * Move an entry into a container (its entry's id) or to the top level
     * (null), and into one of that container's compartments (or none); what
     * is inside the entry follows.
     */
    async move(rowId, container, compartment = null) {
      const row = rowById(rowId);
      if (!row || row.linked != null) return;
      try {
        Object.assign(row, await enqueue(() => api.updateContent(rowId, { parent_id: container, compartment_id: compartment })));
      } catch (e) {
        toast(sentence(e.message));
        return;
      }
      if (container != null && st.collapsed.delete(container)) saveCollapsed();
      openCompartment(container, compartment);
      st.selected = rowId;
      render();
      view().showSelection(true);
    },

    /**
     * Can an entry go to this place: a container (its entry's id; null = the
     * top level) and one of its compartments (or none)? Not where it already
     * is, not into itself or anything inside it, not straight into another
     * copy of itself, and not where the same item already is with the same
     * notes (an item is in a container once for each of its notes, whatever
     * the compartment: see taken).
     */
    canMove(node, container, compartment = null) {
      if (node.row.linked != null) return false; // a linked list's entries stay where that list has them
      const here = node.row.parent_id ?? null;
      if (container === here && compartment === (node.compartment ?? null)) return false;
      if (container == null) { if (compartment != null) return false; }
      else {
        const target = containerNode(container);
        if (!target || isWithin(target, node) || target.row.item_id === node.row.item_id) return false;
        if (compartment != null && ref.by.compartments.get(compartment)?.item_id !== target.row.item_id) return false;
      }
      return container === here || !taken(node, container);
    },

    /**
     * Can a linked list be put there: in a container of this list (not a linked list's) and one of its
     * compartments, or at the top level? Only a list this one links itself, and not where it already is.
     */
    canMoveLink(link, container, compartment = null) {
      if (!link.l.direct || Number.isNaN(container)) return false;
      if (container == null) { if (compartment != null) return false; }
      else {
        const target = containerNode(container);
        if (!target) return false;
        if (compartment != null && ref.by.compartments.get(compartment)?.item_id !== target.row.item_id) return false;
      }
      return (link.parent?.id ?? null) !== (container ?? null) || (link.compartment ?? null) !== (compartment ?? null);
    },

    /** Put a linked list in a container of this list (its entry's id) and a compartment, or at the top level (null). */
    async moveLink(listId, container, compartment = null) {
      const link = st.tree.linkById.get(listId);
      if (!link || !act.canMoveLink(link, container, compartment)) return;
      try {
        take(await tracked(() => queue.then(() => api.moveLink(st.list.id, listId, { parent_id: container ?? null, compartment_id: compartment ?? null }))));
      } catch (e) {
        toast(sentence(e.message));
        return;
      }
      if (container != null) st.collapsed.delete(container);
      saveCollapsed();
      openCompartment(container, compartment);
      render();
    },

    /** Offer the places a linked list can be put: the top level, every container of this list, and their compartments. */
    openLinkMoveMenu(anchor, link) {
      const here = link.parent?.id ?? null;
      const items = [];
      if (here != null) items.push({ label: 'Top level', depth: 0, to: null, compartment: null });
      for (const c of st.tree.containers) {
        if (c.row.linked != null) continue; // not into a linked list's container
        const isHere = c.id === here;
        const compartments = compartmentsOf(c.row.item_id).filter((k) => !(isHere && k.id === link.compartment));
        if (isHere && !compartments.length && link.compartment == null) continue;
        items.push({ label: copyName(st.tree, c), depth: c.depth + 1, to: c.id, compartment: null, box: true, disabled: isHere && link.compartment == null,
          title: isHere ? (link.compartment == null ? 'It is in this container (in no compartment)' : 'Out of its compartment: in the container, in no compartment') : null });
        for (const k of compartments) items.push({ label: k.name, depth: c.depth + 2, to: c.id, compartment: k.id });
      }
      const close = popover(anchor, el('div', { class: 'menu move-menu', role: 'menu', 'aria-label': `Move ${link.l.name} to` },
        el('div', { class: 'combo-group' }, `Move the linked list “${link.l.name}” to`),
        items.length
          ? items.map((it) => el('button', {
            type: 'button', role: 'menuitem', class: it.compartment != null ? 'to-compartment' : null, disabled: it.disabled, title: it.title,
            style: { paddingLeft: `${12 + it.depth * 14}px` }, dataset: { container: it.to ?? '', compartment: it.compartment ?? '' },
            onClick: () => { close(); act.moveLink(link.id, it.to, it.compartment); },
          }, it.box ? icon('box', { size: 13 }) : null, it.label))
          : el('div', { class: 'combo-empty' }, 'There is nowhere to put it: add a container to this list first.')), { flush: true, align: 'right' });
    },

    /** What is done with a linked list that is drawn as its container (which has no heading of the list's own to carry the buttons). */
    openLinkMenu(anchor, link) {
      const close = popover(anchor, widgetMenu([
        { label: `Open “${link.l.name}”`, href: `#/list?id=${link.id}` },
        { separator: true },
        { label: 'Move…', title: 'Into a container of this list, or out of one', onClick: () => act.openLinkMoveMenu(anchor, link) },
        { label: 'Make it a copy', title: 'Its entries become this list’s own, and it is no longer linked', onClick: () => act.copyLink(link.id) },
        { label: 'Unlink', onClick: () => act.unlink(link.id) },
      ], () => close()), { flush: true, align: 'right' });
      close.element.classList.add('link-menu-panel');
    },

    /** Offer the places an entry can move to: the top level, every container it can go into, and their compartments. */
    openMoveMenu(anchor, node) {
      const here = node.row.parent_id ?? null;
      const inCompartment = node.compartment;
      const items = [];
      if (here != null && !taken(node, null)) items.push({ label: 'Top level', depth: 0, to: null, compartment: null });
      for (const c of st.tree.containers) {
        if (c.row.linked != null) continue; // not into a linked list's container
        if (isWithin(c, node)) continue; // not into itself, nor into anything inside it
        if (c.row.item_id === node.row.item_id) continue; // nor straight into another copy of itself
        const isHere = c.id === here;
        if (!isHere && taken(node, c.id)) continue;
        const compartments = compartmentsOf(c.row.item_id).filter((k) => !(isHere && k.id === inCompartment));
        // Where it already is: only its other compartments (and out of the one it is in) are places to go.
        if (isHere && !compartments.length && inCompartment == null) continue;
        // (A container the list has several of is named with its notes, which is what tells them apart.)
        items.push({ label: copyName(st.tree, c), depth: c.depth + 1, to: c.id, compartment: null, box: true, disabled: isHere && inCompartment == null,
          title: isHere ? (inCompartment == null ? 'It is in this container (in no compartment)' : 'Out of its compartment: in the container, in no compartment') : null });
        for (const k of compartments) items.push({ label: k.name, depth: c.depth + 2, to: c.id, compartment: k.id });
      }
      const close = popover(anchor, el('div', { class: 'menu move-menu', role: 'menu', 'aria-label': `Move ${node.name} to` },
        el('div', { class: 'combo-group' }, `Move “${node.name}” to`),
        items.length
          ? items.map((it) => el('button', {
            type: 'button', role: 'menuitem', class: it.compartment != null ? 'to-compartment' : null, disabled: it.disabled, title: it.title,
            style: { paddingLeft: `${12 + it.depth * 14}px` }, dataset: { container: it.to ?? '', compartment: it.compartment ?? '' },
            onClick: () => { close(); act.move(node.id, it.to, it.compartment); },
          }, it.box ? icon('box', { size: 13 }) : null, it.label))
          : el('div', { class: 'combo-empty' }, 'There is nowhere else to put it: add a container to the list first.')), { flush: true, align: 'right' });
    },

    /** Offer the statuses for an entry (the mouse's way of doing what the keys do); `at` = {x, y} opens it at the pointer. */
    openStatusMenu(anchor, node, at = null) {
      const close = popover(anchor, el('div', { class: 'menu status-menu', role: 'menu', 'aria-label': `Status of ${node.name}` },
        statuses().map((s) => el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(s.id === node.row.status_id),
          onClick: () => { close(); act.setStatus(node.id, s.id); } }, statusChip(s, { key: true })))), { flush: true, at });
    },

    /** Take an entry off the list. A container with things inside asks what becomes of them. */
    async remove(rowId) {
      const node = st.tree.nodes.get(rowId);
      if (!node || node.row.linked != null) return;
      const drop = async (keepContents) => {
        try {
          await tracked(() => queue.then(() => api.deleteContent(rowId, { keepContents })));
        } catch (e) {
          toast(sentence(e.message));
          return false;
        }
        // The server's word on what is left (a container takes its contents with it, or leaves them one level up).
        const next = st.visible[st.visible.findIndex((n) => n.id === rowId) + 1];
        try { take(await api.list(st.list.id)); } catch (e) { toast(sentence(e.message)); }
        st.selected = next && st.rows.some((r) => r.id === next.id) ? next.id : null;
        render();
        return true;
      };
      if (node.children.length) {
        modal({
          title: `Remove “${node.name}”`,
          body: el('p', {}, `“${node.name}” has ${plural(node.size, 'entry', 'entries')} inside it on this list. Remove them too, or keep them and move what is directly inside it up to ${node.parent ? `“${node.parent.name}”` : 'the top level'}?`),
          actions: [
            { label: 'Cancel' }, { spacer: true },
            { label: 'Keep the contents', onClick: () => drop(true) },
            { label: `Remove all ${node.size + 1}`, danger: true, onClick: () => drop(false) },
          ],
        });
        return;
      }
      const { item_id, parent_id, compartment_id, quantity, unit, status_id, notes } = node.row;
      if (await drop(false)) {
        toast(`Removed “${node.name}”.`, { info: true, ms: 7000, action: { label: 'Undo', onClick: () => act.add({ item_id, parent_id, compartment_id, quantity, unit, status_id, notes }) } });
      }
    },

  };

  theView = boxesView(st, act);

  // ---------------------------------------------------------------- title bar

  const switcher = el('select', { class: 'list-switch', 'aria-label': 'List', title: 'Switch to another list' });
  function fillSwitcher() {
    // (Under their categories, as on the Lists page.)
    const options = (rows) => rows.map((l) => el('option', { value: String(l.id) }, l.name));
    switcher.replaceChildren(...listSections(lists).flatMap(([category, rows]) => (category == null ? options(rows) : [el('optgroup', { label: category }, options(rows))])));
    switcher.value = String(st.list.id);
  }
  switcher.addEventListener('change', () => ctx.navigate(`#/list?id=${switcher.value}`));

  const expandBtn = el('button', { type: 'button', id: 'btn-expand-all', 'aria-label': 'Expand all', title: 'Open every container', onClick: () => act.expandAll() }, icon('expand-all'));
  const collapseBtn = el('button', { type: 'button', id: 'btn-collapse-all', 'aria-label': 'Collapse all', title: 'Close every container', onClick: () => act.collapseAll() }, icon('collapse-all'));
  // "Add item" adds at the top level of the list. (Into a container or one of its compartments: the + at the end
  // of its heading.)
  const addBtn = el('button', { type: 'button', class: 'primary', id: 'btn-add-item',
    title: 'Add an item at the top level of the list. To add inside a container or a compartment, use the + at the end of its heading.',
    onClick: () => act.startAdd(null) }, icon('plus', { size: 14 }), 'Add item');

  const filterBox = el('input', { type: 'search', class: 'filter-box', placeholder: 'Filter entries…', 'aria-label': 'Filter entries' });
  filterBox.addEventListener('input', () => { st.words = fold(filterBox.value).split(/\s+/).filter(Boolean); render(); });
  // Enter and Escape hand the keys back to the list; the filter stays as typed. (Left alone, Escape would
  // empty a search box without telling anyone.)
  filterBox.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); filterBox.blur(); } });
  const statusFilter = multiSelect({
    label: 'Status',
    options: () => statuses().map((s) => ({ value: s.id, label: s.name, color: s.color })),
    onChange: (sel) => { st.statusFilter = sel; render(); },
  });
  // The Sort menu (list/sort.js): several columns, in order.
  const sorter = sortButton({
    get: () => st.sort,
    set: (sort) => { st.sort = sort; prefs.set('list.sort', sort); render(); view().showSelection(true); },
  });

  // The ⋯ menu reads its items when it opens, so their wording can follow the state (what is shown).
  const metaItem = { label: '', onClick: () => { st.showMeta = !st.showMeta; prefs.set('list.meta', st.showMeta); render(); } };
  // The headings that stay in view: the user's own choice, wherever they log in (it holds at once, and is put back if it cannot be saved).
  const stickyItem = {
    label: '', title: 'Whether the headings of the container and compartment being read stay at the top of the page while a long list is scrolled',
    onClick: async () => {
      const show = () => { st.sticky = userPrefs.sticky_headings; view().pinHeadings(); syncToolbar(); };
      const saving = saveUserPref('sticky_headings', !userPrefs.sticky_headings);
      show();
      try { await saving; } catch (e) { toast(sentence(e.message)); show(); }
    },
  };
  // (Its hint is the status the list has: syncToolbar.)
  const statusItem = {
    label: 'Status…', hint: '', title: 'How far along the list is: “In-Progress”, “Final”…',
    onClick: () => openListStatusMenu(menu, { value: st.list.list_status_id, align: 'right', onPick: setListStatus, onEdited: afterStatusesEdited }),
  };
  // (Its hint is the width in effect: syncToolbar.)
  const widthItem = { label: 'Column width…', hint: '', title: 'How wide the columns of boxes are to be: as many as fit at that width share the page', onClick: openColWidth };
  const menu = menuButton(icon('more'), [
    metaItem,
    stickyItem,
    widthItem,
    { label: 'Print…', onClick: () => window.print() },
    { label: 'Rename…', onClick: renameList },
    { label: 'Category…', onClick: setCategory },
    { label: 'List’s container…', title: 'A container at the top level that the list is the contents of: shown in place of the list where it is linked', onClick: setRoot },
    statusItem,
    { label: 'Comments…', onClick: () => side.open(true) },
    { label: 'Give every entry a status…', onClick: setAllStatuses },
    { label: 'Import other lists…', onClick: importLists },
    { label: 'New list from this one…', onClick: () => openNewList({ lists, sources: [st.list.id], name: `Copy of ${st.list.name}`, category: st.list.list_category_id, onCreated: (l) => ctx.navigate(`#/list?id=${l.id}`) }) },
    { label: 'Delete this list…', onClick: deleteList },
  ], { id: 'btn-list-menu', 'aria-label': 'List actions', title: 'Show or hide details, column width, print, rename, category, import, copy, delete…' });

  // The list's own status (liststatus.js), beside its name, and the button that changes it. A list without
  // one has the button all the same, as a tag still to be written: it is how the list is given its first.
  // (The ⋯ menu's "Status…" opens the same choices.)
  const listStatus = listStatusPick({
    value: st.list.list_status_id, label: 'Status of this list', cls: 'toolbar-ls', onChange: setListStatus, onEdited: afterStatusesEdited,
    none: () => [el('span', { class: 'cat-icon' }, iconSvg(NO_STATUS_ICON)), el('span', { class: 'ls-name' }, 'No status')],
  });
  listStatus.el.id = 'list-status';

  ctx.toolbar.append(
    switcher, listStatus.el,
    el('div', { class: 'group', role: 'group', 'aria-label': 'Containers' }, expandBtn, collapseBtn),
    addBtn, filterBox, statusFilter.el, sorter.el, legend,
    el('span', { class: 'spacer' }), menu);

  function syncToolbar() {
    metaItem.label = st.showMeta ? 'Hide category and storage location' : 'Show category and storage location';
    stickyItem.label = st.sticky ? 'Let headings scroll away' : 'Keep headings at the top';
    widthItem.hint = `${st.colWidth}px`;
    statusItem.hint = listStatusName(st.list.list_status_id) || 'none';
    listStatus.set(st.list.list_status_id);
    printTitle.replaceChildren(
      el('h1', {}, st.list.name),
      el('p', { class: 'print-sub' }, [
        listStatusName(st.list.list_status_id),
        st.filtering ? `${st.matches} of ${plural(entryCount(), 'entry', 'entries')} (filtered)` : plural(entryCount(), 'entry', 'entries'),
        new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }),
      ].filter(Boolean).join(' · ')),
      // (On paper the comments are under the heading: the panel is the screen's.)
      ...(st.list.comments ? [el('p', { class: 'print-comments' }, st.list.comments)] : []));
    const anyOpenable = st.tree.containers.some((n) => n.children.length || n.links.length);
    expandBtn.disabled = !anyOpenable || st.filtering;
    collapseBtn.disabled = !anyOpenable || st.filtering;
    expandBtn.title = st.filtering ? 'Every match is shown while the filter is on' : 'Open every container';
    collapseBtn.title = st.filtering ? 'Every match is shown while the filter is on' : 'Close every container';
  }

  // ---------------------------------------------------------------- the comments panel

  // Notes about the list as a whole (Lists.Comments), in a sidebar: closed, a strip with a button; open, a
  // box to type in. It starts open on a list that has comments (in a window with room beside the list), until the browser has been told otherwise
  // (the choice is remembered for every list). What is typed is saved a moment after the typing stops, and
  // when the box is left or the page is.
  const side = (() => {
    const MAX = 4000;
    // (On a phone the panel is across the top of the list, so there it starts closed: its button shows a dot when there is something to read.)
    let open = prefs.get('list.comments') ?? (!!st.list.comments && window.innerWidth > 760);
    let saved = st.list.comments;   // what the server has
    let sending = Promise.resolve();
    let timer = 0;
    const box = el('textarea', { id: 'list-comments', class: 'list-comments', maxlength: MAX, 'aria-label': 'Comments on the list',
      placeholder: 'Notes about this list as a whole: dates, bookings, what to remember before leaving…' });
    box.value = saved;
    const state = el('span', { class: 'list-side-state muted', 'aria-live': 'polite' });
    const toggle = el('button', { type: 'button', id: 'btn-list-comments', class: 'list-side-toggle', onClick: () => setOpen(!open, true) });
    const dirty = () => box.value.trim() !== saved;

    function draw() {
      sideHolder.classList.toggle('open', open);
      sideHolder.classList.toggle('has-comments', !!saved);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.title = open ? 'Close the comments' : saved ? 'This list has comments: show them' : 'Comments on this list';
      toggle.setAttribute('aria-label', toggle.title);
      toggle.replaceChildren(...[icon(open ? 'collapse' : 'info', { size: 14 }), el('span', { class: 'list-side-label' }, 'Comments'), !open && saved ? el('span', { class: 'list-side-dot', 'aria-hidden': 'true' }) : null].filter(Boolean));
      box.hidden = !open;
      state.hidden = !open;
    }
    function setOpen(on, byUser = false) {
      open = !!on;
      if (byUser) prefs.set('list.comments', open);
      if (!open) flush();
      draw();
      if (open && byUser) box.focus();
    }
    /** Send what is typed, after whatever is already on its way. */
    function flush() {
      clearTimeout(timer);
      timer = 0;
      if (!dirty()) return sending;
      const text = box.value.trim();
      state.textContent = 'Saving…';
      sending = sending.then(async () => {
        try {
          const d = await tracked(() => api.updateList(st.list.id, { comments: text || null }));
          saved = d.comments ?? '';
          st.list.comments = saved;
          state.textContent = dirty() ? '' : 'Saved';
          syncToolbar(); // the printed heading carries the comments
          draw();
        } catch (e) {
          state.textContent = 'Not saved';
          toast(sentence(e.message));
        }
      });
      return sending;
    }
    box.addEventListener('input', () => {
      state.textContent = '';
      clearTimeout(timer);
      timer = setTimeout(flush, 900);
    });
    box.addEventListener('blur', flush);
    // Escape leaves the box (and hands the keys back to the list); the panel stays as it is. Ctrl+Enter saves at
    // once and stays in it.
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); box.blur(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); if (dirty()) flush(); else if (!state.textContent) state.textContent = 'Saved'; }
    });

    sideHolder.append(
      el('div', { class: 'list-side-head' }, toggle, state),
      box);
    draw();
    return {
      open: (byUser) => setOpen(true, byUser),
      flush,
      /** What the server now has (read again when the window comes back): shown unless something is being typed. */
      took(text) {
        if (dirty() || document.activeElement === box) return;
        saved = text;
        st.list.comments = text;
        box.value = text;
        draw();
      },
    };
  })();

  // ---------------------------------------------------------------- list-level actions

  async function patchList(body) {
    try {
      const d = await tracked(() => api.updateList(st.list.id, body));
      st.list = { ...st.list, id: d.id, name: d.name, list_category_id: d.list_category_id, list_status_id: d.list_status_id ?? null, root_id: d.root_id ?? null };
      lists = await api.lists();
    } catch (e) {
      toast(sentence(e.message));
      return;
    }
    ctx.setTitle(st.list.name);
    fillSwitcher();
    syncToolbar();
  }

  async function renameList() {
    const name = await promptText({ title: 'Rename list', label: 'Name', value: st.list.name });
    if (name && name !== st.list.name) await patchList({ name });
  }

  // The list's status (liststatus.js): chosen from the menu under its tag in the title bar, or under the ⋯ menu.
  async function setListStatus(id) {
    if (id === (st.list.list_status_id ?? null)) return;
    await patchList({ list_status_id: id });
    if ((st.list.list_status_id ?? null) !== id) return;
    toast(id == null ? `“${st.list.name}” has no status now.` : `“${st.list.name}” is now “${listStatusName(id)}”.`, { info: true, ms: 3000 });
  }
  // (A status may have been renamed, recoloured or deleted in the dialog that edits them.)
  async function afterStatusesEdited() {
    try {
      const d = await api.list(st.list.id);
      st.list = { ...st.list, list_status_id: d.list_status_id ?? null };
    } catch (e) { toast(sentence(e.message)); }
    syncToolbar();
  }

  // How wide the columns of boxes are to be (list/boxes.js COL_WIDTH): a slider and a box for the number, in a
  // panel under the ⋯ button that leaves the list in view. The list follows as the width is changed; the
  // choice is this browser's, for every list.
  function openColWidth() {
    const { min, max, most, step, initial } = COL_WIDTH;
    const range = el('input', { type: 'range', id: 'col-width-range', min, max, step, 'aria-label': 'Column width' });
    const number = el('input', { type: 'number', id: 'col-width', min, max: most, step, inputmode: 'numeric', 'aria-label': 'Column width, in pixels' });
    const reset = el('button', { type: 'button', id: 'col-width-reset', title: `Back to ${initial} pixels`, onClick: () => apply(initial) }, `Default (${initial}px)`);
    let frame = 0;
    /** Take a width: `from` is the control it was set with, which is left as it is while it is being used. */
    function apply(px, from = null) {
      const w = normalizeColWidth(px);
      if (from !== range) range.value = String(Math.min(w, max));
      if (from !== number) number.value = String(w);
      number.classList.remove('invalid');
      reset.disabled = w === initial;
      if (w === st.colWidth) return;
      st.colWidth = w;
      if (w === initial) prefs.remove('list.colwidth'); else prefs.set('list.colwidth', w);
      widthItem.hint = `${w}px`;
      // (A slider says where it is many times a second: the columns are worked out once a frame.)
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => view().reflow());
    }
    range.addEventListener('input', () => apply(range.value, range));
    // A number still being typed ("6", on the way to "640") is not a width yet: taken as it stands once it is
    // one, and put right when the box is left.
    number.addEventListener('input', () => {
      const v = Number(number.value);
      const ok = number.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= most;
      number.classList.toggle('invalid', !ok);
      if (ok) apply(v, number);
    });
    number.addEventListener('change', () => apply(number.value.trim() === '' ? st.colWidth : number.value));
    number.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(number.value.trim() === '' ? st.colWidth : number.value); close(); } });
    const close = popover(menu, el('div', { class: 'col-width-panel' },
      el('label', { class: 'col-width-title', for: 'col-width' }, 'Column width'),
      el('div', { class: 'col-width-row' }, range, number, el('span', { class: 'muted' }, 'px')),
      el('p', { class: 'col-width-note muted' }, 'The boxes of a list are set in as many columns as fit at this width. The columns then share the width of the page, so each is this wide or wider; a page narrower than two of them has one.'),
      reset), { align: 'right' });
    apply(st.colWidth);
    number.focus();
    number.select();
  }

  // The category the list is shown under on the Lists page (listcats.js): picked, or made, in a small dialog.
  function setCategory() {
    const pick = listCategorySelect({ value: st.list.list_category_id, label: 'Category' });
    pick.el.id = 'list-category';
    const m = modal({
      title: `Category of “${st.list.name}”`,
      narrow: true,
      body: [
        el('div', { class: 'field' }, el('label', { for: 'list-category' }, 'Category'), pick.el),
        el('p', { class: 'hint' }, 'The Lists page shows the lists of a category together. “New category…” at the end of the choices makes one.'),
      ],
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => {
        const want = pick.value;
        if (want === (st.list.list_category_id ?? null)) return true;
        await patchList({ list_category_id: want });
        if ((st.list.list_category_id ?? null) !== want) return false;
        toast(want == null ? `“${st.list.name}” is in no category now.` : `“${st.list.name}” is now in “${listCategoryName(want)}”.`, { info: true, ms: 3000 });
        return true;
      } }],
    });
    m.el.classList.add('list-category');
  }

  function setAllStatuses() {
    if (!entryCount()) { toast('The list is empty.', { info: true }); return; }
    const m = modal({
      title: 'Give every entry a status',
      body: [
        el('p', {}, `All ${plural(entryCount(), 'entry', 'entries')} of “${st.list.name}” get the status you pick: to start packing afresh, say.`
          + (st.linkedRows.length ? ' That includes the entries of the lists it links, here only: on those lists they stay as they are.' : '')),
        el('div', { class: 'status-pick' }, statuses().map((s) => statusChip(s, { onClick: async () => {
          try {
            take(await tracked(() => queue.then(() => api.setAllStatuses(st.list.id, s.id))));
          } catch (e) {
            toast(sentence(e.message));
            return;
          }
          m.close();
          render();
        } }))),
      ],
      actions: [{ label: 'Cancel' }],
    });
  }

  // Bring in what other lists have and this one does not (importlists.js). The import waits for
  // the changes already on their way, so it is worked out from the list as it then is.
  function importLists() {
    openImport({
      lists, into: st.list, linked: st.linked.filter((l) => l.direct).map((l) => l.list_id),
      send: (sources) => tracked(() => queue.then(() => api.importLists(st.list.id, sources))),
      link: (sources) => tracked(() => queue.then(() => api.linkLists(st.list.id, sources))),
      onImported: async (result) => {
        take(result.list);
        render();
        try { lists = await api.lists(); } catch { /* the counts in the pickers stay as they were */ }
      },
    });
  }

  /** Stop showing a linked list here. What its entries had on this list (their statuses and notes) goes with it. */
  async function unlink(listId) {
    const l = st.linked.find((x) => x.list_id === listId);
    if (!l) return;
    const n = l.contents.length;
    if (!confirm(`Unlink "${l.name}" from this list?\n\n${n ? `Its ${plural(n, 'entry', 'entries')} will no longer show here, and the statuses and notes they have on this list are forgotten. ` : ''}"${l.name}" itself is not changed.`)) return;
    try {
      take(await tracked(() => queue.then(() => api.unlinkList(st.list.id, listId))));
    } catch (e) {
      toast(sentence(e.message));
      return;
    }
    render();
    toast(`Unlinked “${l.name}”.`, { info: true, ms: 4000 });
    try { lists = await api.lists(); } catch { /* as above */ }
  }
  act.unlink = unlink;

  // A linked list made a copy: its entries become this list's own (with the status and notes they have
  // here), where the link was, and the link is gone. What the list linked itself, this list then links.
  async function copyLink(listId) {
    const l = st.linked.find((x) => x.list_id === listId);
    if (!l) return;
    const n = l.contents.length;
    if (!confirm(`Make "${l.name}" a copy on this list?\n\n${n ? `Its ${plural(n, 'entry', 'entries')} become entries of this list, with the status and notes they have here, and can then be changed and removed like any other. ` : ''}They no longer follow "${l.name}", which is not changed. This cannot be undone in one step.`)) return;
    let result;
    try {
      result = await tracked(() => queue.then(() => api.copyLink(st.list.id, listId)));
    } catch (e) {
      toast(sentence(e.message));
      return;
    }
    take(result.list);
    render();
    const parts = [
      `${plural(result.added, 'entry', 'entries')} added`,
      result.raised ? `${plural(result.raised, 'quantity', 'quantities')} raised` : null,
      result.linked ? `${plural(result.linked, 'list')} it links now linked here` : null,
    ].filter(Boolean).join(', ');
    toast(`“${l.name}” is now a copy: ${parts}.`, { info: true, ms: 6000 });
    try { lists = await api.lists(); } catch { /* as above */ }
  }
  act.copyLink = copyLink;

  // The list's own container: one of its containers at the top level, which the list is the contents of (a
  // first aid kit). Where the list is linked, that container is drawn in place of a box for the list.
  function setRoot() {
    const tops = st.tree.roots.filter((n) => n.item?.is_container);
    const sel = el('select', { id: 'list-root', 'aria-label': 'The list’s container' },
      el('option', { value: '' }, 'None'),
      tops.map((n) => el('option', { value: String(n.id) }, copyName(st.tree, n))));
    sel.value = tops.some((n) => n.id === st.list.root_id) ? String(st.list.root_id) : '';
    const m = modal({
      title: `Container of “${st.list.name}”`,
      narrow: true,
      body: [
        el('div', { class: 'field' }, el('label', { for: 'list-root' }, 'The list’s container'), sel),
        el('p', { class: 'hint' }, 'For a list that is one container and what goes in it: a first aid kit, a toiletry bag. Where the list is linked into another, that container is then shown in place of a box for the list, so there is one level less.'),
        tops.length ? null : el('p', { class: 'hint' }, 'This list has no container at its top level yet: add one first.'),
      ],
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: async () => {
        const want = sel.value === '' ? null : Number(sel.value);
        if (want === (st.list.root_id ?? null)) return true;
        await patchList({ root_id: want });
        if ((st.list.root_id ?? null) !== want) return false;
        render();
        toast(want == null ? `“${st.list.name}” has no container of its own now.` : `“${nameOfEntry(want)}” is now the container of “${st.list.name}”.`, { info: true, ms: 4000 });
        return true;
      } }],
    });
    m.el.classList.add('list-root');
  }
  const nameOfEntry = (id) => st.tree.nodes.get(id)?.name ?? 'It';

  async function deleteList() {
    const what = st.rows.length ? ` and its ${plural(st.rows.length, 'entry', 'entries')}` : '';
    // (A list that others link takes its entries out of them too.)
    const by = lists.find((l) => l.id === st.list.id)?.linked_by || 0;
    const linkedNote = by ? `\n\n${plural(by, 'other list links', 'other lists link')} it: its entries will no longer show there.` : '';
    if (!confirm(`Delete the list "${st.list.name}"${what}?${linkedNote}\n\nThe items themselves stay in the library.`)) return;
    try {
      await api.deleteList(st.list.id);
    } catch (e) {
      toast(sentence(e.message));
      return;
    }
    ctx.navigate('#/lists');
  }

  // ---------------------------------------------------------------- keyboard

  // The button or link the pointer last pressed (see onKey); Tab forgets it.
  let clicked = null;
  const onPointer = (e) => { clicked = e.target.closest ? e.target.closest('button, a') : null; };
  document.addEventListener('pointerdown', onPointer, true);

  // A click on empty space (the page around and between the boxes, a box's
  // own margins) selects nothing. Clicks on an entry select it (list/boxes.js);
  // clicks on controls, in the title bar, or in a menu or dialog are not "empty space".
  const onEmptyClick = (e) => {
    const t = e.target;
    if (!t.closest || st.selected == null) return;
    if (t.closest('.row.entry, button, a, input, select, textarea, label, .popover, .modal-backdrop, .topbar, #toast')) return;
    act.select(null);
  };
  document.addEventListener('click', onEmptyClick);

  function onKey(e) {
    if (e.key === 'Tab') { clicked = null; return; }
    // (Of the keys with Ctrl, the list has one: Ctrl+End, the end of the container the selection is in.)
    const withCtrl = e.ctrlKey || e.metaKey;
    if (e.defaultPrevented || (withCtrl && e.key !== 'End') || e.altKey || e.isComposing) return;
    if (typingTarget(e.target) || overlayOpen()) return;
    // A button or link reached with the keyboard keeps the keys that press
    // it. One that merely holds the focus because it was last clicked (the
    // view switch, a caret) does not: Space and Enter belong to the list.
    const onControl = e.target.closest && e.target.closest('button, a');
    if (onControl && (e.key === ' ' || e.key === 'Enter')) {
      if (onControl !== clicked) return;
      onControl.blur();
    }
    if (view().key(e)) { e.preventDefault(); return; }
    const status = statusForKey(e.key);
    if (status && st.selected != null) {
      e.preventDefault();
      // Shift moves on to the next entry, for letters only: a symbol that needs Shift to type is just its key.
      const letter = e.key.toLowerCase() !== e.key.toUpperCase();
      act.setStatus(st.selected, status.id, { advance: e.shiftKey && letter });
    }
  }
  document.addEventListener('keydown', onKey);

  // ---------------------------------------------------------------- staying current

  // Coming back to the tab (after packing with the phone, say) shows what changed meanwhile.
  let refreshing = false;
  const busy = () => !!st.adding || overlayOpen() || typingTarget();
  async function refresh() {
    if (refreshing || document.hidden || busy()) return;
    refreshing = true;
    const seen = writes;
    try {
      const [fresh] = await Promise.all([api.list(st.list.id), reloadRef()]);
      if (busy()) return;
      // What was read is only used when nothing was changed here meanwhile (else it may predate the change).
      if (seen === writes && !pendingStatus.size) {
        take(fresh);
        st.list = { ...st.list, id: fresh.id, name: fresh.name, list_category_id: fresh.list_category_id, list_status_id: fresh.list_status_id ?? null, root_id: fresh.root_id ?? null };
        side.took(fresh.comments ?? '');
        ctx.setTitle(st.list.name);
      }
      render(); // always: the statuses and the library may have changed too
    } catch (e) {
      /* offline or the list is gone: the next action will say so */
    } finally {
      refreshing = false;
    }
  }
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);

  // ---------------------------------------------------------------- go

  fillSwitcher();
  viewHolder.replaceChildren(view().el);
  render();

  return () => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('click', onEmptyClick);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('focus', refresh);
    legendFit.disconnect();
    side.flush(); // (comments still being typed)
    view().destroy();
  };
}
