// The shape of a list: its entries (List_Contents rows) arranged as the tree
// the view draws, with the sort order and the filter applied.
//
// An entry sits inside a container's own entry (row.parent_id is that row's
// id; row.container_id says which item the container is), so an entry's
// children are the rows whose parent_id is its id, and the list is a tree. A
// container can be on a list several times, each copy with its own contents;
// the copies are told apart by their notes, which no two of them share
// anywhere on the list. An entry can also be in one of its container's
// compartments (row.compartment_id). Anything else can be in one place (a
// copy of a container, or the top level) once for each of its notes: wool
// socks and cotton socks both in the suitcase (see clashWith).
//
// The rows may include the entries of lists this one links (row.linked is
// the list an entry is from; pages/list.js). They hang together as they do on
// their own list, so they are in the tree like any others, as roots of their
// own; the view draws each linked list's in a box for that list.
//
// In this view "a container" is therefore named by its entry: the ids that
// st.adding, st.collapsed, act.move and the boxes' data-container carry are
// entry ids.
//
// Children are kept in reading order: compartment by compartment (in the
// container's own order of them, then what is in none), within each the
// containers first, and those and the items each by the sort (list/sort.js).
//
//   const tree = buildTree(rows, sort);
//   tree.roots                 the top-level nodes, sorted
//   tree.nodes.get(rowId)      a node: {id, row, item, name, parent, compartment, children, depth, size}
//   tree.containers            the container nodes, in display order
//   applyFilter(tree, pred)    sets node.match / node.show on every node
//   visibleNodes(tree, collapsed, filtering)   the nodes the view draws, in reading order
//   clashWith(rows, entry)     the row an entry would clash with where it is (or is to be)
//   copyName(tree, node)       a container's name, with its notes when the list has several of it

import { ref, nameOf, compartmentsOf, placesText } from '../state.js';
import { fold } from '../util.js';
import { compareBy } from './sort.js';

export function buildTree(rows, sort = []) {
  const nodes = new Map();
  for (const row of rows) {
    const item = ref.by.items.get(row.item_id);
    nodes.set(row.id, { id: row.id, row, item, name: item?.name ?? `Item ${row.item_id}`, parent: null, compartment: null, children: [], depth: 0, size: 0, match: true, show: true });
  }
  // How many entries each container item has on the list (copyName says which, when it is more than one).
  // (The list's own: a linked list's containers are not places to put anything.)
  const copies = new Map();
  for (const n of nodes.values()) if (n.item?.is_container && n.row.linked == null) copies.set(n.row.item_id, (copies.get(n.row.item_id) || 0) + 1);

  const roots = [];
  for (const n of nodes.values()) {
    const p = n.row.parent_id == null ? null : nodes.get(n.row.parent_id);
    if (p && p !== n) { n.parent = p; p.children.push(n); } else roots.push(n);
  }
  const bySort = compareBy(sort);
  const containers = [];
  const seen = new Set();
  (function walk(list, depth, holderNode) {
    // Which compartment each child is in: its place among the container's compartments (none = after them all).
    const order = new Map((holderNode ? compartmentsOf(holderNode.row.item_id) : []).map((c, i) => [c.id, i]));
    for (const n of list) n.compartment = order.has(n.row.compartment_id) ? n.row.compartment_id : null;
    const place = (n) => (n.compartment == null ? order.size : order.get(n.compartment));
    list.sort((a, b) => place(a) - place(b)
      || (a.item?.is_container ? 0 : 1) - (b.item?.is_container ? 0 : 1)
      || bySort(a, b));
    for (const n of list) {
      if (seen.has(n.id)) continue; // cannot happen on a sound list; guards against a loop
      seen.add(n.id);
      n.depth = depth;
      if (n.item?.is_container) containers.push(n);
      walk(n.children, depth + 1, n);
      n.size = n.children.reduce((sum, c) => sum + 1 + c.size, 0); // entries inside, at every depth
    }
  }(roots, 0, null));
  // Anything the walk did not reach (a loop of containers) is shown at the top level rather than lost.
  for (const n of nodes.values()) if (!seen.has(n.id)) { n.parent = null; n.children = []; n.depth = 0; roots.push(n); }
  return { roots, nodes, containers, copies };
}

/**
 * What to call a container where its name alone might not say which one is
 * meant: "Packing Cube", or "Packing Cube (shirts)" when the list has several
 * packing cubes (the one without notes is "Packing Cube (no notes)").
 */
export function copyName(tree, node) {
  if (!node || (tree.copies.get(node.row.item_id) || 0) < 2) return node?.name ?? '';
  return `${node.name} (${node.row.notes || 'no notes'})`;
}

/** Everything searchable about an entry, folded for matching. */
export function nodeText(n) {
  return fold([
    n.name, nameOf('item_categories', n.item?.item_category_id), placesText(n.item),
    n.row.unit, n.row.notes, nameOf('statuses', n.row.status_id), nameOf('compartments', n.row.compartment_id),
  ].filter(Boolean).join(' '));
}

/**
 * Mark which nodes pass the filter: node.match (the entry itself passes) and
 * node.show (it or something inside it passes, so it must be drawn). Returns
 * the number of matching entries.
 */
export function applyFilter(tree, { words = [], statuses = new Set() } = {}) {
  let matches = 0;
  const active = words.length > 0 || statuses.size > 0;
  (function walk(list) {
    let any = false;
    for (const n of list) {
      const inside = walk(n.children);
      n.match = !active || ((!statuses.size || statuses.has(n.row.status_id)) && (!words.length || (() => { const t = nodeText(n); return words.every((w) => t.includes(w)); })()));
      n.show = n.match || inside;
      if (n.match) matches++;
      if (n.show) any = true;
    }
    return any;
  }(tree.roots));
  return matches;
}

/**
 * The nodes to draw, in order. A collapsed container's contents are left
 * out, except while a filter is on (then every match is in view).
 */
export function visibleNodes(tree, collapsed, filtering = false) {
  const out = [];
  (function walk(list) {
    for (const n of list) {
      if (!n.show) continue;
      out.push(n);
      if (n.children.length && (filtering || !collapsed.has(n.id))) walk(n.children);
    }
  }(tree.roots));
  return out;
}

/** Is `node` the same as, or inside, `ancestor`? */
export function isWithin(node, ancestor) {
  for (let n = node; n; n = n.parent) if (n === ancestor) return true;
  return false;
}

/**
 * The row that an entry ({id, item_id, parent_id, notes}; id null for one not
 * yet added) would clash with, or null. The server's rules: an item is in one
 * place (a container's entry, whatever the compartment; null = the top level)
 * once for each of its notes (UN_List_Contents); and the copies of a
 * container are told apart by their notes wherever on the list they are, so
 * for a container the place does not come into it. Notes are compared as they
 * are stored (exactly; "" is none).
 */
export function clashWith(rows, { id = null, item_id, parent_id, notes }) {
  const place = parent_id ?? null, text = notes || null;
  const anywhere = !!ref.by.items.get(item_id)?.is_container;
  return rows.find((r) => r.id !== id && r.item_id === item_id && (anywhere || (r.parent_id ?? null) === place) && (r.notes || null) === text) ?? null;
}
