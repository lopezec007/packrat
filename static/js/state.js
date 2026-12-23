// Reference data shared by every page: the library (items, their categories,
// where they are stored and compartments), the statuses and the categories the
// lists are grouped by, loaded once from GET
// api/ref and kept current as pages create, change and delete rows. The cache
// itself is Burrow's (../_ui/js/refdata.js); the lookups below are Packrat's.
// The users come with them (whose an item is), but they are Burrow's: read
// here, never saved or removed. So do the reader's own preferences
// (userPrefs), from GET api/me.
//
//   ref.items                   -> array of rows (as the API returns them)
//   ref.by.items.get(id)        -> one row
//   await saveRef('items', null, {name: 'Comb', ...})   -> create
//   await saveRef('statuses', 3, {color: '#d62828'})    -> update
//   await removeRef('item_categories', 4)
//   await createItem({name: 'Daypack', ...}, ['Main', 'Lid Pocket'])   -> an item and its compartments

import { api } from './api.js';
import { makeRefData } from '../_ui/js/refdata.js';
import { toast, userColor, contrastText } from './util.js';

export const REF_TABLES = ['item_categories', 'list_categories', 'list_statuses', 'statuses', 'items', 'compartments', 'users'];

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

/**
 * The preferences the server keeps for whoever is logged in, the same in every browser they use (unlike
 * util.js `prefs`, which are the browser's): {sticky_headings}, whether a list's headings stay in view.
 */
export const userPrefs = { sticky_headings: true };

/** (Re)load every reference table, the server facts and the user's preferences. */
export async function loadRef() {
  const [all, version, me] = await Promise.all([api.ref(), api.version(), api.me()]);
  await data.load(all);
  Object.assign(app, version);
  Object.assign(userPrefs, me.prefs);
}

/** Change one of the user's preferences. It holds at once; refused, it is put back and the promise rejects. */
export async function saveUserPref(key, value) {
  const before = userPrefs[key];
  userPrefs[key] = value;
  try {
    await api.savePrefs({ [key]: value });
  } catch (e) {
    userPrefs[key] = before;
    throw e;
  }
}

/** Reload the reference tables only (their computed counts go stale as lists change). */
export const reloadRef = () => data.load();

// ---------------------------------------------------------------- lookups

/** The name of a row in a table, or '' when the id is null/unknown. */
export const nameOf = data.nameOf;

/** Sorted copy of a table by name. */
export const sortedRows = (table) => data.sorted(table);

/**
 * Where an item is stored when it is not in use: [{container_id,
 * compartment_id}] (compartment_id null: in the container, in no compartment
 * in particular), by the containers' names as the server lists them.
 */
export const placesIn = (item) => item?.places || (item?.stored_in || []).map((id) => ({ container_id: id, compartment_id: null }));

/** A place as it is written: "Hall Closet", "Suitcase, Large › Mesh Pocket" ('' for a container that is gone). */
export function placeName(p) {
  const container = nameOf('items', p.container_id);
  const compartment = p.compartment_id != null ? nameOf('compartments', p.compartment_id) : '';
  return container && compartment ? `${container} › ${compartment}` : container;
}

/** The places an item is stored in, written out, [] for none. */
export const placesOf = (item) => placesIn(item).map(placeName).filter(Boolean);

/** The same as one line of text ("Garage Shelf A, Suitcase › Mesh Pocket"), '' for none. */
export const placesText = (item) => placesOf(item).join(', ');

/** Is something stored in this container (in any of its compartments or none)? */
export const storedHere = (containerId) => ref.items.filter((x) => placesIn(x).some((p) => p.container_id === containerId));

/**
 * The icon of a category (its Material Design icon in its colour) as an
 * element to put before an item's name, or null when the category has none.
 * A category with a colour and no icon gets a dot of that colour. Decorative:
 * the category's name is written beside it wherever it is shown.
 */
export function categoryIcon(categoryId) {
  const c = ref.by.item_categories.get(categoryId);
  if (!c || (!c.icon_path && !c.color)) return null;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(NS, 'path');
  // (No icon: a dot, mdi's "circle-medium".)
  path.setAttribute('d', c.icon_path || 'M12,8A4,4 0 0,0 8,12A4,4 0 0,0 12,16A4,4 0 0,0 16,12A4,4 0 0,0 12,8Z');
  svg.append(path);
  const span = document.createElement('span');
  span.className = `cat-icon${c.color ? ' tinted' : ''}`;
  if (c.color) span.style.setProperty('--cat', c.color);
  span.title = c.name;
  span.dataset.icon = c.icon || '';
  span.append(svg);
  return span;
}

/** The name of the user an item belongs to, '' when it is nobody's in particular. */
export const ownerName = (item) => (item?.owner_id == null ? '' : nameOf('users', item.owner_id));

/**
 * Whose an item is, as a chip to put after its category's icon: the first letter of the owner's name on the
 * owner's colour (the one Burrow draws them in everywhere). Null for an item without an owner.
 */
export function ownerChip(item) {
  const name = ownerName(item);
  if (!name) return null;
  const color = userColor(ref.by.users.get(item.owner_id), ref.users);
  const chip = document.createElement('span');
  chip.className = 'owner-chip';
  chip.setAttribute('role', 'img');
  chip.setAttribute('aria-label', `Owner: ${name}`);
  chip.title = `Owner: ${name}`;
  chip.style.setProperty('--c', color);
  chip.style.setProperty('--t', contrastText(color));
  chip.textContent = [...name.trim()][0].toUpperCase();
  return chip;
}

/** A container's compartments, in the order they were made (by id). */
export const compartmentsOf = (itemId) => ref.compartments.filter((c) => c.item_id === itemId).sort((a, b) => a.id - b.id);

/**
 * Create an item and then, when it is a container, its compartments, one
 * after the other in the order given (they are shown in the order they were
 * made). Resolves to the item; the cache has the compartments by then. The
 * item failing rejects as saveRef does. A compartment failing does not undo
 * the item: the ones that could not be made are named in a toast (they can
 * be added from the Library), and the item is still returned.
 *
 *   await createItem({name, item_category_id, places, is_container: true}, ['Main', 'Lid Pocket'])
 */
export async function createItem(body, compartments = []) {
  const item = await saveRef('items', null, body);
  const failed = [];
  for (const name of item.is_container ? compartments : []) {
    try {
      await saveRef('compartments', null, { item_id: item.id, name });
    } catch (e) {
      failed.push({ name, why: e.message });
    }
  }
  if (failed.length) {
    const names = failed.map((f) => `“${f.name}”`).join(', ');
    const one = failed.length === 1;
    toast(`Made ${item.name}, but not ${one ? 'its compartment' : 'the compartments'} ${names} (${String(failed[0].why).replace(/\.$/, '')}). Add ${one ? 'it' : 'them'} from the Library.`, { ms: 9000 });
  }
  return item;
}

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
