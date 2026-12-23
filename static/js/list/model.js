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
// their own list, so they are nodes like any others, but each linked list's
// top-level entries are the roots of that link (link.roots), not of the tree.
// A link has a place: the list that links it (this one, or for a list reached
// through another, that one: l.via) puts it at its top level or inside one of
// its own containers (l.parent_id, an entry; l.compartment_id). So a link is
// in tree.links (the top level of this list), in a container node's links, or
// in another link's links (the top level of the list that links it). A linked
// list can name one of its top-level containers as the list's own container
// (l.root_id): the view then draws that container in place of a box for the
// list (link.root).
//
// In this view "a container" is therefore named by its entry: the ids that
// st.adding, st.collapsed, act.move and the boxes' data-container carry are
// entry ids.
//
// Children are kept in reading order: compartment by compartment (in the
// container's own order of them, then what is in none), within each the
// containers first, and those and the items each by the sort (list/sort.js).
//
//   const tree = buildTree(rows, sort, linked);
//   tree.roots                 the list's own top-level nodes, sorted
//   tree.nodes.get(rowId)      a node: {id, row, item, name, parent, compartment, children, links, link, depth, size}
//   tree.containers            the container nodes, in display order
//   tree.links                 the links at the top level: {id, l, roots, links, parent, compartment, root, depth, size, show}
//   tree.linkById.get(listId)  a link, wherever it is
//   applyFilter(tree, pred)    sets node.match / node.show on every node
//   visibleNodes(tree, collapsed, filtering, closedComps)   the nodes the view draws, in reading order
//   compKey(rowId, compartmentId)   what a compartment of one container on the list is known by (closedComps)
//   clashWith(rows, entry)     the row an entry would clash with where it is (or is to be)
//   copyName(tree, node)       a container's name, with its notes when the list has several of it
//   above(node)                what a node is drawn inside (through links too); isWithin(node, ancestor)

import { ref, nameOf, compartmentsOf, placesText, ownerName } from '../state.js';
import { fold } from '../util.js';
import { compareBy } from './sort.js';

export function buildTree(rows, sort = [], linked = []) {
  const nodes = new Map();
  for (const row of rows) {
    const item = ref.by.items.get(row.item_id);
    nodes.set(row.id, { id: row.id, row, item, name: item?.name ?? `Item ${row.item_id}`, parent: null, compartment: null, children: [], links: [], link: null, depth: 0, size: 0, match: true, show: true });
  }
  const linkById = new Map(linked.map((l) => [l.list_id, { id: l.list_id, l, roots: [], links: [], parent: null, up: null, compartment: null, root: null, depth: 0, size: 0, show: true }]));
  // How many entries each container item has on the list (copyName says which, when it is more than one).
  // (The list's own: a linked list's containers are not places to put anything.)
  const copies = new Map();
  for (const n of nodes.values()) if (n.item?.is_container && n.row.linked == null) copies.set(n.row.item_id, (copies.get(n.row.item_id) || 0) + 1);

  const roots = [];
  for (const n of nodes.values()) {
    n.link = n.row.linked == null ? null : linkById.get(n.row.linked) ?? null;
    const p = n.row.parent_id == null ? null : nodes.get(n.row.parent_id);
    if (p && p !== n) { n.parent = p; p.children.push(n); } else (n.link ? n.link.roots : roots).push(n);
  }
  // Where each link is: in a container of the list that links it, or at that list's top level.
  const topLinks = [];
  const byName = (a, b) => fold(a.l.name).localeCompare(fold(b.l.name)) || a.id - b.id;
  for (const k of linkById.values()) {
    const via = k.l.direct ? null : linkById.get(k.l.via) ?? null; // null: this list itself
    k.up = via;
    const holder = k.l.parent_id == null ? null : nodes.get(k.l.parent_id);
    if (holder && holder.item?.is_container && holder.link === via) {
      k.parent = holder;
      k.compartment = compartmentsOf(holder.row.item_id).some((c) => c.id === k.l.compartment_id) ? k.l.compartment_id : null;
      holder.links.push(k);
    } else (via ? via.links : topLinks).push(k);
    const top = k.l.root_id == null ? null : nodes.get(k.l.root_id);
    k.root = top && top.item?.is_container && k.roots.includes(top) ? top : null;
  }
  const bySort = compareBy(sort);
  const containers = [];
  const seen = new Set();
  function walk(list, depth, holderNode) {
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
      walkLinks(n.links, depth + 1);
      // Entries inside, at every depth: those of the lists linked into it too.
      n.size = n.children.reduce((sum, c) => sum + 1 + c.size, 0) + n.links.reduce((sum, k) => sum + k.size, 0);
    }
  }
  const walked = new Set();
  // A link's box is one level in from where it is; what is on the linked list is inside that. (A linked
  // list with a container of its own is drawn as that container: its box is the link's.)
  function walkLinks(list, depth) {
    list.sort(byName);
    for (const k of list) {
      if (walked.has(k)) continue;
      walked.add(k);
      k.depth = depth;
      walk(k.roots, depth + (k.root ? 0 : 1), null);
      walkLinks(k.links, depth + 1);
      k.size = k.roots.reduce((sum, c) => sum + 1 + c.size, 0) + k.links.reduce((sum, c) => sum + c.size, 0);
    }
  }
  walk(roots, 0, null);
  walkLinks(topLinks, 0);
  // Anything the walk did not reach (a loop of containers, or of links) is shown at the top level rather than lost.
  for (const n of nodes.values()) if (!seen.has(n.id)) { n.parent = null; n.children = []; n.depth = n.link ? 1 : 0; (n.link ? n.link.roots : roots).push(n); }
  for (const k of linkById.values()) if (!walked.has(k)) { walked.add(k); k.parent = null; k.compartment = null; k.depth = 0; topLinks.push(k); }
  return { roots, nodes, containers, copies, links: topLinks, linkById };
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
    n.name, nameOf('item_categories', n.item?.item_category_id), placesText(n.item), ownerName(n.item),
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
  function walk(list) {
    let any = false;
    for (const n of list) {
      const inside = walk(n.children);
      const linkedIn = walkLinks(n.links);
      n.match = !active || ((!statuses.size || statuses.has(n.row.status_id)) && (!words.length || (() => { const t = nodeText(n); return words.every((w) => t.includes(w)); })()));
      n.show = n.match || inside || linkedIn;
      if (n.match) matches++;
      if (n.show) any = true;
    }
    return any;
  }
  // (link.show: something on the linked list, or on a list it links, passes.)
  function walkLinks(links) {
    let any = false;
    for (const k of links) {
      const own = walk(k.roots);
      const further = walkLinks(k.links);
      k.show = own || further;
      if (k.show) any = true;
    }
    return any;
  }
  walk(tree.roots);
  walkLinks(tree.links);
  return matches;
}

/**
 * What one compartment of one container on a list is known by: the container's entry and the compartment
 * (two copies of a container have the same compartments, and each copy's open and close on their own).
 */
export const compKey = (rowId, compartmentId) => `${rowId}:${compartmentId}`;

/**
 * The nodes to draw, in order. A collapsed container's contents are left
 * out, and so is what is in a closed compartment of an open one (closedComps:
 * a set of compKey), except while a filter is on (then every match is in view).
 */
export function visibleNodes(tree, collapsed, filtering = false, closedComps = new Set()) {
  const out = [];
  const shut = (holder, compartment) => !filtering && compartment != null && closedComps.has(compKey(holder.id, compartment));
  function walk(list) {
    for (const n of list) {
      if (!n.show) continue;
      out.push(n);
      if (filtering || !collapsed.has(n.id)) {
        walk(n.children.filter((c) => !shut(n, c.compartment)));
        walkLinks(n.links.filter((k) => !shut(n, k.compartment)));
      }
    }
  }
  function walkLinks(links) {
    for (const k of links) { walk(k.roots); walkLinks(k.links); }
  }
  walk(tree.roots);
  walkLinks(tree.links);
  return out;
}

/**
 * What a node is drawn inside: its container; or, for a top-level entry of a linked list, the container that
 * list is drawn as (when it has one and this is not it), else the container the link is in, on this list or
 * on a list between. null at the top level of the page.
 */
export function above(n) {
  if (n.parent) return n.parent;
  for (let k = n.link; k; k = k.up) {
    if (k === n.link && k.root && k.root !== n) return k.root;
    if (k.parent) return k.parent;
  }
  return null;
}

/** Is `node` the same as, or inside, `ancestor`? */
export function isWithin(node, ancestor) {
  for (let n = node; n; n = above(n)) if (n === ancestor) return true;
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
