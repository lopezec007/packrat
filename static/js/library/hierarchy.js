// The Library as a hierarchy (pages/library.js: the Items section's other
// view): where everything is kept, drawn as a list is (list/boxes.js). Every
// container is a box holding what is stored in it: the containers stored
// there as boxes of their own, in a masonry of cards (list/masonry.js), its
// compartments as plain boxes ahead of what is in none of them, and the items
// as a list, under the boxes where there is room. Containers that are stored
// nowhere themselves stand at the top level, and the items stored nowhere are
// in a box of their own after them.
//
//   const v = hierarchyView({compare: () => (a, b) => number, onShow(item) {}});
//   v.el                    the element to insert
//   v.render({rebalance})   draw the library as it is now (after it changed, or the sort did)
//   v.setFilter(text)       show only what contains every word, with the containers it is in
//   v.expandAll(), v.collapseAll()
//   v.counts()              {openable: containers with something in them, filtering, matches, total}
//   v.destroy()
//
// compare gives the order of items that share a place (the Library's sort);
// the containers among them come first, as on a list. onShow is the row
// button "show in the table", where the item can be edited.
//
// An item is stored in any number of places, so it can be here more than
// once: under each container it is stored in, and each time with a note of
// the others ("also in Hall Closet"). A container stored in two places is
// drawn in both with everything that is in it.
//
// A box and a row take their colour from the item's category (where a list
// has the status's): a category without a colour is grey. A compartment that
// holds something opens and closes as a container does (the caret in its
// heading, or a double click on it); closed, its heading says how many items
// are stored directly in it. Which containers and compartments are closed is
// remembered per browser.
//
// This is a view: nothing is changed from here.

import { ref, nameOf, placesIn, placeName, compartmentsOf, categoryIcon, ownerChip, ownerName } from '../state.js';
import { el, plural, fold, prefs } from '../util.js';
import { icon } from '../icons.js';
import { masonry } from '../list/masonry.js';
import { itemMarks, hasWarning } from '../itemmarks.js';

/**
 * The library as a forest: {roots, nodes}. A node is one place an item is
 * kept: {key, item, name, parent, compartment (of the parent's, or null),
 * children, depth, size (everything inside, at every depth), match, show}.
 * Children are in reading order: compartment by compartment (then what is in
 * none), the containers first, each by `compare`.
 */
export function buildHierarchy(compare) {
  // What is stored in each container: its item id -> [{item, compartment}].
  const inside = new Map();
  const top = [];
  for (const it of ref.items) {
    const places = placesIn(it).filter((p) => ref.by.items.has(p.container_id));
    if (!places.length) top.push(it);
    for (const p of places) {
      if (!inside.has(p.container_id)) inside.set(p.container_id, []);
      inside.get(p.container_id).push({ item: it, compartment: p.compartment_id ?? null });
    }
  }
  const nodes = [];
  const seen = new Set();
  const order = (a, b) => (isBox(a) ? 0 : 1) - (isBox(b) ? 0 : 1) || compare(a.item, b.item);
  // path: the containers this one is inside, itself included (a circle cannot be stored; this stops at one all the same).
  function make(item, parent, path) {
    const n = { key: parent ? `${parent.key}.${item.id}` : String(item.id), item, name: item.name, parent, compartment: null, children: [], depth: parent ? parent.depth + 1 : 0, size: 0, match: true, show: true };
    nodes.push(n);
    seen.add(item.id);
    if (path.has(item.id)) return n;
    path.add(item.id);
    const places = new Map(compartmentsOf(item.id).map((c, i) => [c.id, i]));
    for (const k of inside.get(item.id) || []) {
      const child = make(k.item, n, path);
      child.compartment = places.has(k.compartment) ? k.compartment : null;
      n.children.push(child);
    }
    path.delete(item.id);
    const place = (c) => (c.compartment == null ? places.size : places.get(c.compartment));
    n.children.sort((a, b) => place(a) - place(b) || order(a, b));
    n.size = n.children.reduce((sum, c) => sum + 1 + c.size, 0);
    return n;
  }
  const roots = top.map((it) => make(it, null, new Set()));
  // Anything not reached (only a circle of containers could be) is shown at the top level rather than lost.
  for (const it of ref.items) if (!seen.has(it.id)) roots.push(make(it, null, new Set()));
  roots.sort(order);
  return { roots, nodes };
}

/** Is this node drawn as a box: a container, or (should the flag have gone) anything with something stored in it. */
const isBox = (n) => !!n.item.is_container || n.children.length > 0;

/** The other places an item is stored in, for the node of one of them. */
const otherPlaces = (n) => placesIn(n.item)
  .filter((p) => !n.parent || p.container_id !== n.parent.item.id || (p.compartment_id ?? null) !== n.compartment)
  .map(placeName).filter(Boolean);

/** Everything searchable about a node, folded for matching. */
const nodeText = (n) => fold([
  n.name, nameOf('item_categories', n.item.item_category_id), placesIn(n.item).map(placeName).join(' '), ownerName(n.item),
  ...compartmentsOf(n.item.id).map((c) => c.name),
].filter(Boolean).join(' '));

export function hierarchyView({ compare, onShow }) {
  // (A group of boxes, each labelled with its container: not a tree to the keyboard, whose rows would have to take the focus.)
  const root = el('div', { class: 'pack lib', role: 'group', 'aria-label': 'The library, by where things are stored' });
  const cards = masonry();
  const collapsed = new Set(prefs.get('library.collapsed', [])); // item ids of the containers that are closed
  let words = [];
  let tree = { roots: [], nodes: [] };
  let filtering = false;
  let matches = 0;

  // The compartments that are closed, by their ids (a compartment is one container's: wherever that container is drawn, it is closed).
  const closedComps = new Set(prefs.get('library.closed.comps', []));

  const saveCollapsed = () => prefs.set('library.collapsed', [...collapsed]);
  const saveClosedComps = () => prefs.set('library.closed.comps', [...closedComps]);
  /** Is this container drawn open (what is in it showing)? */
  const isOpen = (n) => n.children.some((c) => c.show) && (filtering || !collapsed.has(n.item.id));
  /** An empty container still shows its compartments, unless a filter is on. */
  const sectionsOpen = (n) => !n.children.length && !filtering && compartmentsOf(n.item.id).length > 0;
  /** The category's colour, as the box's and the row's (none: the stylesheet's grey). */
  const tint = (n) => { const c = ref.by.item_categories.get(n.item.item_category_id)?.color; return c ? `--c: ${c}` : null; };

  /** Mark what passes the filter: node.match, and node.show (it or something in it passes). */
  function applyFilter() {
    matches = 0;
    (function walk(list) {
      let any = false;
      for (const n of list) {
        const inside = walk(n.children);
        n.match = !filtering || (() => { const t = nodeText(n); return words.every((w) => t.includes(w)); })();
        n.show = n.match || inside;
        if (n.match) matches++;
        if (n.show) any = true;
      }
      return any;
    }(tree.roots));
  }

  function toggle(n) {
    if (collapsed.has(n.item.id)) collapsed.delete(n.item.id); else collapsed.add(n.item.id);
    saveCollapsed();
    // (Drawn again, the caret that was pressed is a new one: the focus goes to it.)
    const focused = root.contains(document.activeElement);
    render();
    if (focused) root.querySelector(`.pk-box[data-key="b${n.key}"] > .row.entry .caret`)?.focus({ preventScroll: true });
  }

  function toggleCompartment(n, c, byKey) {
    if (closedComps.has(c.id)) closedComps.delete(c.id); else closedComps.add(c.id);
    saveClosedComps();
    render();
    // (As a container's caret: pressed with the keyboard, the new one has the focus.)
    if (byKey) root.querySelector(`.pk-comp[data-key="k${n.key}:${c.id}"] > .pk-comp-head > .caret`)?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- rows

  /** One place an item is kept, as a row: a container's heading, or an item in a list. */
  function entryRow(n) {
    const container = isBox(n);
    const open = container && (isOpen(n) || sectionsOpen(n));
    const caret = !container ? null : n.children.length
      ? el('button', {
        type: 'button', class: 'caret', 'aria-expanded': String(open), disabled: filtering,
        'aria-label': open ? `Close ${n.name}` : `Open ${n.name}`,
        title: filtering ? 'Every match is shown while the filter is on' : open ? 'Close' : `Open (${plural(n.size, 'item')} inside)`,
        onClick: () => toggle(n),
      })
      : el('span', { class: 'caret-space' });
    const deeper = n.size - n.children.length;
    const count = !n.children.length ? null : el('span', {
      class: 'inside',
      title: `${plural(n.children.length, 'item')} stored directly in ${n.name}.` + (deeper ? ` (And ${plural(deeper, 'item')} in the containers in it.)` : ''),
    }, el('span', { class: 'inside-chip' }, el('span', { class: 'inside-count' }, n.children.length)));
    const category = nameOf('item_categories', n.item.item_category_id);
    const others = otherPlaces(n);
    const rowEl = el('div', {
      class: `row entry${container ? ' container' : ''}${n.match ? '' : ' dim'}${hasWarning(n.item) ? ' has-warning' : ''}`,
      style: tint(n), dataset: { item: n.item.id, name: n.name, depth: n.depth },
    },
      el('div', { class: 'name' },
        caret,
        container ? el('span', { class: 'box-mark', title: 'A container: other items can be stored in it' }, icon('box', { size: 14 })) : null,
        categoryIcon(n.item.item_category_id),
        ownerChip(n.item),
        el('span', { class: 'item-name', title: n.item.warnings ? `${n.name}: ${n.item.warnings}` : n.name }, n.name),
        ...itemMarks(n.item),
        count),
      el('div', { class: 'lib-meta' },
        el('span', { class: 'category', title: `Category: ${category}` }, category),
        others.length ? el('span', { class: 'also', title: `Also stored in: ${others.join(', ')}` }, `also in ${others.join(', ')}`) : null),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'show-in-table', title: 'Show in the table, to change it', 'aria-label': `Show ${n.name} in the table`, onClick: () => onShow(n.item) }, icon('edit', { size: 14 }))));
    if (container && n.children.length) rowEl.firstElementChild.addEventListener('dblclick', () => { if (!filtering) toggle(n); });
    return rowEl;
  }

  // ---------------------------------------------------------------- boxes

  /** A list of rows. {tail}: the items of a place that has boxes too, which go under them where there is room (list/masonry.js). */
  const list = (rows, { tail = false } = {}) => el('div', { class: `pk-list${tail ? ' pk-tail' : ''}`, role: 'group' }, rows.map(entryRow));

  /**
   * One compartment of a container: a plain box with its name, holding what is stored in it. One that holds
   * something opens and closes; closed, it is its heading alone, with how many items are stored directly in it.
   */
  function section(n, c, kids) {
    const open = filtering || !closedComps.has(c.id);
    const shown = open ? kids : [];
    const boxes = shown.filter(isBox), items = shown.filter((k) => !isBox(k));
    const deeper = kids.reduce((sum, k) => sum + k.size, 0);
    const head = el('div', { class: 'pk-comp-head' },
      kids.length ? el('button', {
        type: 'button', class: 'caret', 'aria-expanded': String(open), disabled: filtering,
        'aria-label': open ? `Close ${c.name} of ${n.name}` : `Open ${c.name} of ${n.name}`,
        title: filtering ? 'Every match is shown while the filter is on' : open ? 'Close' : `Open (${plural(kids.length + deeper, 'item')} inside)`,
        onClick: (e) => toggleCompartment(n, c, e.detail === 0),
      }) : el('span', { class: 'caret-space' }),
      el('span', { class: 'pk-comp-name', title: `A compartment of ${n.name}` }, c.name),
      !kids.length ? el('span', { class: 'pk-comp-empty' }, 'empty') : open ? null : el('span', {
        class: 'inside',
        title: `${plural(kids.length, 'item')} stored directly in ${c.name} of ${n.name}.` + (deeper ? ` (And ${plural(deeper, 'item')} in the containers in it.)` : ''),
      }, el('span', { class: 'inside-chip' }, el('span', { class: 'inside-count' }, kids.length))));
    if (kids.length) head.addEventListener('dblclick', (e) => { if (!filtering && !e.target.closest('button')) toggleCompartment(n, c, false); });
    return el('section', { class: `pk-comp${kids.length && !open ? ' closed' : ''}`, 'aria-label': `${c.name} of ${n.name}`, dataset: { name: c.name, key: `k${n.key}:${c.id}` } },
      head,
      boxes.length ? el('div', { class: 'pk-boxes', dataset: { parent: `k${n.key}:${c.id}` } }, boxes.map(box)) : null,
      items.length ? list(items, { tail: boxes.length > 0 }) : null);
  }

  /** A container as a box: its heading, its compartments and the containers stored in none of them, then the items. */
  function box(n) {
    const open = isOpen(n) || sectionsOpen(n);
    const kids = open ? n.children.filter((c) => c.show) : [];
    // (While a filter is on, only the compartments with a match in them.)
    const sections = open ? compartmentsOf(n.item.id).filter((c) => !filtering || kids.some((k) => k.compartment === c.id)) : [];
    const loose = kids.filter((k) => k.compartment == null);
    const boxes = loose.filter(isBox), items = loose.filter((k) => !isBox(k));
    const body = el('div', { class: 'pk-body' },
      sections.length || boxes.length ? el('div', { class: 'pk-boxes', dataset: { parent: `c${n.key}` } },
        sections.map((c) => section(n, c, kids.filter((k) => k.compartment === c.id))),
        boxes.map(box)) : null,
      items.length ? list(items, { tail: sections.length > 0 || boxes.length > 0 }) : null);
    return el('section', {
      class: `pk-box${body.childElementCount ? '' : ' closed'}`, style: tint(n),
      // level: how deep the container is, for the framing (0 = the outermost; 3 stands for anything deeper).
      'aria-label': n.name, dataset: { name: n.name, level: Math.min(n.depth, 3), key: `b${n.key}` },
    }, entryRow(n), body.childElementCount ? body : null);
  }

  /** Draw the library. {rebalance}: work every parent's columns out afresh (see list/masonry.js). */
  function render({ rebalance = false } = {}) {
    tree = buildHierarchy(compare());
    // (A compartment that is gone is no longer closed: its id is not used again.)
    for (const id of closedComps) if (!ref.by.compartments.has(id)) closedComps.delete(id);
    filtering = words.length > 0;
    applyFilter();
    const top = tree.roots.filter((n) => n.show);
    const boxes = top.filter(isBox), loose = top.filter((n) => !isBox(n));
    if (!tree.nodes.length) {
      root.replaceChildren(el('div', { class: 'empty list-empty' }, 'The library is empty.'));
      return;
    }
    if (!top.length) {
      root.replaceChildren(el('div', { class: 'empty list-empty' }, 'No items match the filter.'));
      return;
    }
    const outer = el('div', { class: 'pk-boxes top', dataset: { parent: 'top' } }, boxes.map(box));
    if (loose.length) {
      outer.append(el('section', { class: `pk-box loose${boxes.length ? ' pk-tail' : ''}`, 'aria-label': 'Not stored anywhere', dataset: { key: 'loose' } },
        boxes.length ? el('div', { class: 'pk-loose-head' }, 'Not stored anywhere') : null, list(loose)));
    }
    root.replaceChildren(outer);
    cards.layout(root, { rebalance });
    laidOutAt = root.clientWidth;
  }

  // ---------------------------------------------------------------- a new width, and paper

  // As on a list (list/boxes.js): a new width works the columns out again on the next frame; paper takes
  // the cards in reading order, and the screen's columns come back afterwards.
  let laidOutAt = 0;
  let frame = 0;
  const printing = window.matchMedia('print');
  const stale = () => !root.isConnected || !root.clientWidth || root.clientWidth === laidOutAt || printing.matches || !root.querySelector('.pk-boxes');
  const resized = new ResizeObserver(() => {
    if (frame || stale()) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (stale()) return;
      laidOutAt = root.clientWidth;
      cards.layout(root, { rebalance: true });
    });
  });
  resized.observe(root);
  const toPaper = () => cards.paper(root);
  const fromPaper = () => { if (root.isConnected) cards.layout(root); };
  window.addEventListener('beforeprint', toPaper);
  window.addEventListener('afterprint', fromPaper);

  return {
    el: root,
    render,
    setFilter(text) { words = fold(text).split(/\s+/).filter(Boolean); render(); },
    expandAll() { collapsed.clear(); closedComps.clear(); saveCollapsed(); saveClosedComps(); render({ rebalance: true }); },
    collapseAll() {
      for (const n of tree.nodes) if (n.children.length) collapsed.add(n.item.id);
      saveCollapsed();
      render({ rebalance: true });
    },
    counts: () => ({ openable: tree.nodes.filter((n) => n.children.length).length, filtering, matches, total: ref.items.length }),
    destroy() {
      resized.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('beforeprint', toPaper);
      window.removeEventListener('afterprint', fromPaper);
    },
  };
}
