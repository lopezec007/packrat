// Thin wrappers around the JSON API (docs/api.md), on Burrow's shared fetch
// wrapper (../_ui/js/api.js). Every function returns a promise that rejects
// with an Error whose message is the server's error text (err.status has the
// HTTP status). A 401 means the portal's session is over: the wrapper sends
// the browser to the portal's login, which comes back here afterwards.
//
// Paths are relative ("api/ref"): the page is at the app's root whether that
// is / (the app alone on a port) or /packrat/ (behind the portal).

import { makeReq } from '../_ui/js/api.js';

const req = makeReq('Packrat');

export const api = {
  version: () => req('GET', 'api/version'),
  /** Who is logged in, and their preferences: {user: {id, name, color, is_admin}, prefs: {sticky_headings}}. */
  me: () => req('GET', 'api/me'),
  /** Change the preferences sent (the asking user's own): {prefs}, all of them as they then are. */
  savePrefs: (body) => req('PATCH', 'api/me/prefs', body),

  // The library and settings tables; `table` is 'item_categories',
  // 'list_categories', 'list_statuses', 'statuses', 'items' or 'compartments'.
  // (ref() has the users too, who are Burrow's: there is no route that changes them.)
  ref: () => req('GET', 'api/ref'),
  createRef: (table, body) => req('POST', `api/ref/${table}`, body),
  updateRef: (table, id, body) => req('PATCH', `api/ref/${table}/${id}`, body),
  deleteRef: (table, id) => req('DELETE', `api/ref/${table}/${id}`),
  /** Rank the statuses: ids lists every status, from the worst to the best. Returns the statuses. */
  orderStatuses: (ids) => req('POST', 'api/statuses/order', { ids }),
  /** The icons a category can carry that match q (every word): {icons: [{name, path}], total, version}. */
  icons: (q, limit = 120) => req('GET', `api/icons?q=${encodeURIComponent(q)}&limit=${limit}`),

  // Lists
  /** Every list; `pinned` says whether the asking user keeps it at the top of their Lists page. */
  lists: () => req('GET', 'api/lists'),
  /** Pin a list for the asking user, or unpin it: {pinned}. */
  pinList: (id, pinned) => req(pinned ? 'PUT' : 'DELETE', `api/lists/${id}/pin`),
  list: (id) => req('GET', `api/lists/${id}`),
  /** {name, list_category_id, sources: [list ids to combine]} -> the new list with its contents. */
  createList: (body) => req('POST', 'api/lists', body),
  /** How many entries a list made from these sources would have: {rows}. */
  previewList: (sources) => req('POST', 'api/lists/preview', { sources }),
  /** Add to a list what these other lists have and it does not: {added, raised, list} (the list with its contents). */
  importLists: (id, sources) => req('POST', `api/lists/${id}/import`, { sources }),
  /** What importLists would do, without doing it: {added, raised}. */
  previewImport: (id, sources) => req('POST', `api/lists/${id}/import/preview`, { sources }),
  /** Link other lists into a list (their entries show on it, and follow them): the list with its contents and what it links. */
  linkLists: (id, sources) => req('POST', `api/lists/${id}/links`, { sources }),
  unlinkList: (id, source) => req('DELETE', `api/lists/${id}/links/${source}`),
  // {parent_id, compartment_id}: where on the list the linked list is shown (an entry of the list's own, a container; null = the top level).
  moveLink: (id, source, body) => req('PATCH', `api/lists/${id}/links/${source}`, body),
  // Make a linked list a copy: {added, raised, linked, list}.
  copyLink: (id, source) => req('POST', `api/lists/${id}/links/${source}/copy`),
  /** The status or notes an entry of a linked list has on the list that links it: {status_id, notes} -> the entry as it then shows. */
  updateLinked: (id, contentId, body) => req('PATCH', `api/lists/${id}/linked/${contentId}`, body),
  updateList: (id, body) => req('PATCH', `api/lists/${id}`, body),
  deleteList: (id) => req('DELETE', `api/lists/${id}`),
  /** Give every entry of a list the same status; returns the list with its contents. */
  setAllStatuses: (id, statusId) => req('POST', `api/lists/${id}/statuses`, { status_id: statusId }),

  /** The lists an item is on, by name: [{id, name, list_category_id, entries}]. */
  itemLists: (itemId) => req('GET', `api/items/${itemId}/lists`),

  // What is on a list
  addContent: (listId, body) => req('POST', `api/lists/${listId}/contents`, body),
  updateContent: (id, body) => req('PATCH', `api/contents/${id}`, body),
  /** Remove an entry; {keepContents: true} moves what is inside a container up instead of removing it too. */
  deleteContent: (id, { keepContents = false } = {}) => req('DELETE', `api/contents/${id}${keepContents ? '?contents=keep' : ''}`),
};
