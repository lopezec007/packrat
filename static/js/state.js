// Reference data shared by every page: the library (items, their categories,
// where they are stored and compartments) and the statuses, loaded once from GET
// api/ref and kept current as pages create, change and delete rows. The cache
// itself is Burrow's (../_ui/js/refdata.js); the lookups below are Packrat's.
//
//   ref.items                   -> array of rows (as the API returns them)
//   ref.by.items.get(id)        -> one row
//   await saveRef('items', null, {name: 'Comb', ...})   -> create
//   await saveRef('statuses', 3, {color: '#d62828'})    -> update
//   await removeRef('item_categories', 4)

import { api } from './api.js';
import { makeRefData } from '../_ui/js/refdata.js';

export const REF_TABLES = ['item_categories', 'statuses', 'items', 'compartments'];

const data = makeRefData({
  tables: REF_TABLES,
  load: () => api.ref(),
  create: (table, body) => api.createRef(table, body),
  update: (table, id, body) => api.updateRef(table, id, body),
  remove: (table, id) => api.deleteRef(table, id),
});

/** The tables: ref.items (rows), ref.by.items (Map by id). */
export const ref = data.ref;
/** Create (id == null) or update a reference row; the cache follows. Returns the saved row. */
export const saveRef = data.saveRef;
/** Delete a reference row (rejects with the server's message while it is in use). */
export const removeRef = data.removeRef;
/** What the editable tables (refedit.js) read and write through. */
export const refStore = data.store;

/** Server facts from GET api/version: {version, date, build}. */
export const app = { version: '', date: '', build: '' };

/** (Re)load every reference table and the server facts. */
export async function loadRef() {
  const [all, version] = await Promise.all([api.ref(), api.version()]);
  await data.load(all);
  Object.assign(app, version);
}

/** Reload the reference tables only (their computed counts go stale as lists change). */
export const reloadRef = () => data.load();

// ---------------------------------------------------------------- lookups

/** The name of a row in a table, or '' when the id is null/unknown. */
export const nameOf = data.nameOf;

/** Sorted copy of a table by name. */
export const sortedRows = (table) => data.sorted(table);

/**
 * Where an item is stored when it is not in use: the names of the container
 * items in its stored_in (the server lists them by name), [] for none.
 */
export const placesOf = (item) => (item?.stored_in || []).map((id) => nameOf('items', id)).filter(Boolean);

/** The same as one line of text ("Garage Shelf A, Hall Closet"), '' for none. */
export const placesText = (item) => placesOf(item).join(', ');

/** A container's compartments, in the order they were made (by id). */
export const compartmentsOf = (itemId) => ref.compartments.filter((c) => c.item_id === itemId).sort((a, b) => a.id - b.id);

/** The statuses in the order they are shown everywhere: by rank, from the worst to the best. */
export const statuses = () => [...ref.statuses].sort((a, b) => a.rank - b.rank || a.id - b.id);

/** The status a newly added entry starts with: the one that was made first (the lowest id). */
export const defaultStatus = () => ref.statuses.reduce((first, s) => (!first || s.id < first.id ? s : first), null);

/** A status's rank (1 = the worst); an unknown status ranks after them all. */
export const statusRank = (id) => ref.by.statuses.get(id)?.rank ?? Infinity;

/** Rank the statuses: ids lists every one of them, from the worst to the best. */
export async function orderStatuses(ids) {
  data.set('statuses', await api.orderStatuses(ids));
}

/** A status's colour ("#rrggbb"); grey for an unknown id. */
export const statusColor = (id) => ref.by.statuses.get(id)?.color || '#9aa3ad';

/** The status whose shortcut is this key (matched without regard to case), or undefined. */
export function statusForKey(key) {
  if (!key || key.length !== 1) return undefined;
  const k = key.toLowerCase();
  return ref.statuses.find((s) => s.shortcut === k);
}
