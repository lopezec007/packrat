# Packrat HTTP API

Everything the web UI does goes through this API; it has no other access to
the database. All routes are under `api/` at the app's root, and speak JSON.

**Where it is.** Behind the Burrow portal the app's root is
`https://<server>/packrat/`, so the routes below are
`https://<server>/packrat/api/...`; in development (`make run`) the root is
`http://127.0.0.1:8082/`. The paths in this document are written from the
app's root, as the service sees them.

**Who is asking.** Packrat has no login of its own. The portal logs people
in and passes each request on with the user's id; a request the portal does
not vouch for is answered `401 {"error": "not logged in"}`, on every route
but `GET /api/version`. From a browser that means the portal's session
cookie; a request that changes something must also come from the portal's
own pages (it refuses cross-site requests, 403). There is no API for
programs: the portal accepts no API token on Packrat's paths, and Packrat
answers one with `403`. In development the service is started with
`-dev-user NAME` and takes every request to be that user's.

Everyone who is logged in can read and change everything. Two things are
kept per user, and are the asking user's own on every route: their
preferences (`/api/me/prefs`) and the lists they have pinned (`pinned`, under
"Lists"). An item's owner is a fact about the item, the same for everyone; it
gives nobody any rights.

## Conventions

- Request and response bodies are JSON (`Content-Type: application/json`).
- Rows are objects whose keys are the column names in lower case: `id`,
  `name`, `item_category_id`, `is_container`...
- Errors are `{"error": "message"}` with one of:

  | Status | Meaning |
  |---|---|
  | 400 | The request is wrong: a missing or malformed field, an unknown field, a reference to a row that does not exist. |
  | 401 | Nobody is logged in (see above). The UI goes to the portal's login. |
  | 403 | The request came with an API token, or (from the portal) from another site. |
  | 404 | No such row, or no such endpoint. |
  | 409 | The request is well formed but the data forbids it: a duplicate name, deleting a row that is in use (an item that others are stored in included), a second copy of a container with the same notes, or a second entry of an item in one place with the same notes. |
  | 413 | The body is larger than 1 MiB. |
  | 500 | A bug or a database failure; the details are in the service's log. |

  The message is written to be shown to a person.
- `POST` creates and answers `201` with the new row. `PATCH` is partial:
  keys that are absent are left alone, and an explicit `null` clears a
  nullable field. `DELETE` answers `204` with no body.
- Unknown keys in a body are refused (400), except that the computed keys a
  row came with (`item_count`, `list_count`, `stored_count`, `use_count`,
  `id`) may be sent back and are ignored.

## Version

`GET /api/version` → `{"version": "1.1.0", "date": "2026-12-22", "build": "dev"}`

Answered to anyone, logged in or not (the portal asks, to show what is
running).

## The current user

`GET /api/me` → `{"user": {"id": 1, "name": "Alex", "color": "#4e79a7", "is_admin": true}, "prefs": {"sticky_headings": true}}`

The Burrow user the request is from (`color` is `null` for a user without
one); `401` when nobody is logged in, or the user has been deleted in the
portal since. The users are Burrow's: Packrat reads them and has no route
that changes them. The title bar is drawn from this.

`prefs` is the user's preferences; one that was never changed has its
default:

| Preference | Default | |
|---|---|---|
| `sticky_headings` | `true` | The headings of the container and compartment being read stay at the top of the page while a list is scrolled. |

`PATCH /api/me/prefs` with `{"sticky_headings": false}` →
`{"prefs": {"sticky_headings": false}}`: change the asking user's preferences,
those sent, and return them all. 400 for an unknown preference or a value
that is not `true` or `false` (`null` included).

## Library and settings tables

Six tables share one set of routes; `{table}` is one of:

| `{table}` | Fields | Computed (read-only) | Order |
|---|---|---|---|
| `item_categories` | `name`, `icon` (default `null`), `color` (default `null`) | `item_count`: items in the category; `icon_path`: the icon's drawing | by name |
| `list_categories` | `name` | `list_count`: lists in the category | by name |
| `list_statuses` | `name`, `icon` (default `null`), `color` (default `null`) | `list_count`: lists with the status; `icon_path`: the icon's drawing | by id |
| `statuses` | `name`, `color`, `shortcut` | `rank`: its place from the worst (1) to the best; `use_count`: list entries with the status | by id |
| `items` | `name`, `item_category_id`, `is_container` (default `false`), `stored_in` (default `[]`), `places` (default `[]`), `warnings` (default `null`), `comments` (default `null`), `owner_id` (default `null`) | `list_count`: lists the item is on; `stored_count`: items stored in this one | by name |
| `compartments` | `item_id` (set on create, fixed after), `name` | `use_count`: list entries in the compartment; `stored_count`: items stored in it | by item, then id |

| Route | |
|---|---|
| `GET /api/ref` | Every table at once: `{"item_categories": [...], "list_categories": [...], "list_statuses": [...], "statuses": [...], "items": [...], "compartments": [...], "users": [...]}`. `users` is the portal's users, see below. |
| `GET /api/ref/{table}` | One table's rows. |
| `POST /api/ref/{table}` | Create a row. |
| `PATCH /api/ref/{table}/{id}` | Change a row. |
| `DELETE /api/ref/{table}/{id}` | Delete a row; 409 while it is in use (a list category never is: see Lists). |

Rules:

- `name`: required, at most 127 characters, unique within its table (item
  names are unique across all categories).
- `color`: a hex colour. `"#2E8540"` and `"2e8540"` are both accepted; it is
  stored as six lower-case digits and always returned as `"#2e8540"`. A
  category's `color` may be `null` (or `""`, which is the same): no colour.
- `icon` (categories): the name of an icon of Material Design Icons 7.4.47,
  the set built into the service (`"tshirt-crew"`, `"bag-personal"`; see
  `GET /api/icons`), or `null` (`""` is the same) for none. 400 for a name
  the set does not have (`"icon: there is no icon \"tshirt\" ..."`).
  `icon_path` (read-only) is the icon's drawing, the `d` of one SVG path on a
  24×24 view box, so that a client need not look it up; `null` without an
  icon. The client draws the icon in the category's `color` before the names
  of the category's items, and a `color` without an `icon` as a dot.
- `shortcut`: exactly one visible character, stored in lower case, unique.
- The first status (lowest `id`) is the default for new list entries.
- Statuses are ranked from the worst to the best (`rank`, an order only: the
  numbers may have gaps). A new status is ranked best. `rank` is read-only on
  these routes (sent back, it is ignored); the ranking is set as a whole:

  `POST /api/statuses/order` with `{"ids": [3, 1, 2]}`, every status id once,
  the worst first, returns the statuses (as `GET /api/ref/statuses`). 400
  when an id is unknown, repeated or left out.
- An item's `warnings` (at most 255 characters) is something to be careful
  of wherever the item goes ("Prohibited in carry-on baggage"): a list shows
  an item that has one in red. Its `comments` (at most 2000 characters, line
  breaks kept) are anything else about the item. Both are optional text,
  trimmed; `""` or `null` clears one (400 when too long or not text).
- An item's `owner_id` is the user it belongs to, or `null` for nobody in
  particular. 400 for an id that is no user (`"owner_id: there is no user
  99"`). When a user is deleted in the portal, their items stay, with
  `owner_id: null`.
- `users`, in `GET /api/ref` only, is every user an item can belong to:
  `[{"id": 1, "name": "Alex", "color": "#4e79a7"}, ...]`, by name (`color` is
  `null` for a user without one). Burrow's virtual users are among them: an
  owner need not be a person who logs in. They are the portal's, to be read
  here and not changed: `users` is not a `{table}`, and every
  `/api/ref/users` route answers 404.
- `is_container` cannot be set to `false` while the item holds other items
  on any list, nor to `true` while the item is on some list more than once
  (409, naming the list).
- `stored_in`: where the item is kept when it is not in use, as the ids of
  the container items it is stored in (a "Hall Closet", or a bin that is
  itself kept on a shelf): any number of them, `[]` for none. It is written
  as a whole (a `PATCH` with `stored_in` replaces the item's places; `null`
  is the same as `[]`; an id given twice counts once) and read back sorted
  by the places' names. 400 when it is not a list of whole numbers, names
  an item that does not exist (`"stored_in: there is no item 99"`) or one
  that is not a container (`"\"Socks\" is not a container: ..."`), or would
  store the item in itself or in a circle (`"\"Garage\" cannot be stored in
  \"Bin\": \"Bin\" is stored in \"Garage\" already (or in something stored
  there)"`).
- `places`: the same places with the compartment of each the item is in:
  `[{"container_id": 12, "compartment_id": 3}, {"container_id": 5,
  "compartment_id": null}]`, sorted as `stored_in` (`compartment_id: null`:
  in the container, in no compartment in particular). An item is stored in a
  container once, in one of its compartments at most. It is written as a
  whole like `stored_in` (`null` is `[]`; the same place twice counts once);
  400 when an entry is not `{"container_id", "compartment_id"}`, gives one
  container twice with different compartments (`"places: an item is stored
  in a container once, in one of its compartments at most ..."`), names a
  compartment that does not exist (`"compartment_id: there is no compartment
  99"`) or one of another container (`"\"Boot\" is not a compartment of
  \"Bag\""`), and for everything `stored_in` is refused for. Sent with
  `stored_in` in one request (a row sent back as it was read), `places` is
  the one stored. A `stored_in` alone leaves the compartment of every
  container the item stays in as it was (a container added is the whole of
  it; one left out goes with its compartment).
- A category with items, an item that is on a list, an item that other
  items are stored in, and a status that entries have cannot be deleted
  (409). For a place the message names a few of what is stored there:
  `"2 items are stored in this item (\"Lamp\", \"Tent\"): store them somewhere
  else first, before it can be deleted"`. Deleting an item takes it out of
  the places it was stored in.
- `is_container` cannot be set to `false` while other items are stored in
  the item either (409, the same message ending "before it can stop being a
  container").
- A compartment belongs to a container: `item_id` must be an item with
  `is_container` (400 otherwise) and cannot be changed afterwards (400);
  `name` is unique within the item (409). Deleting a compartment leaves the
  entries that were in it in the container, in no compartment, and so too
  the items stored in it (their `places` say `compartment_id: null` for that
  container from then on). Renaming one changes nothing else: the places
  point at it, not at its name. Deleting an item deletes its compartments.

```bash
curl -s -X POST localhost:8082/api/ref/items -H 'Content-Type: application/json' \
  -d '{"name": "Kite", "item_category_id": 2, "stored_in": [5, 12]}'
# {"comments":null,"id":44,"is_container":false,"item_category_id":2,"list_count":0,"name":"Kite","owner_id":null,
#  "places":[{"compartment_id":null,"container_id":12},{"compartment_id":null,"container_id":5}],"stored_count":0,"stored_in":[12,5],
#  "warnings":null}

# Keep it in the suitcase's mesh pocket (item 9, compartment 4) instead
curl -s -X PATCH localhost:8082/api/ref/items/44 -H 'Content-Type: application/json' \
  -d '{"places": [{"container_id": 9, "compartment_id": 4}]}'

# A category with an icon and a colour
curl -s -X PATCH localhost:8082/api/ref/item_categories/3 -H 'Content-Type: application/json' \
  -d '{"icon": "tshirt-crew", "color": "#1e88e5"}'
# {"color":"#1e88e5","icon":"tshirt-crew","icon_path":"M16,21H8A1,1 0 0,1 7,20V12.07L5.7,13.07...","id":3,"item_count":38,"name":"Clothing"}
```

### Icons

`GET /api/icons?q=shirt&limit=120` → `{"icons": [{"name": "tshirt-crew",
"path": "M16,21H8..."}, ...], "total": 12, "version": "7.4.47"}`: the icons
of the set built in (Material Design Icons, Apache License 2.0) whose name,
aliases or tags hold every word of `q`, the best matches first (the name
itself, then names starting with the word, then names with a part that
does, then aliases and tags). Without `q`, a few suggestions. `limit`: 1 to
500 (default 120; 400 otherwise). Nothing is fetched from anywhere else: the
set is in the binary.

**Changed in 0.5.0** (migration `0006_places_and_icons.sql`, see the README):

- Items gained `places` (above): where they are stored, with the
  compartment of each container. `stored_in` is unchanged, and every place
  there was before reads `compartment_id: null`.
- Compartments gained `stored_count` (read-only).
- Categories gained `icon` and `color` (writable, `null` until set) and
  `icon_path` (read-only).
- New route: `GET /api/icons`.

**Changed in 1.1.0** (migration `0015_owners_pins_and_prefs.sql`, see the
README):

- Items gained `owner_id` (writable, `null` until set), and `GET /api/ref`
  gained `users`.
- The lists of `GET /api/lists` gained `pinned`. New routes:
  `PUT` and `DELETE /api/lists/{id}/pin`.
- `GET /api/me` gained `prefs`. New route: `PATCH /api/me/prefs`.

**Changed in 0.4.0** (storage locations became items; migration
`0005_storage_items.sql`, see the README):

- The table `storage_locations` is gone: `GET /api/ref` no longer has the
  key, and every `/api/ref/storage_locations` route answers 404.
- Items lost `storage_location_id` (sending it is now 400, an unknown field)
  and gained `stored_in`, an array of item ids (writable, never `null` in a
  response), and `stored_count`, a number (read-only). Each storage location
  is an item now (`is_container: true`, the category "Storage Locations"
  unless an item had its name already), and an item that had
  `"storage_location_id": 5` has `"stored_in": [<that item's id>]`.
- An item is no longer required to name a place: `stored_in` may be `[]`.
- New 400s and 409s for `stored_in`, deleting a place, and un-flagging one,
  as above. Lists and entries are unchanged: an entry is still in one
  container (`container_id`).

## Lists

A list:

```json
{"id": 3, "name": "Park Day", "list_category_id": 2, "list_status_id": null, "root_id": null, "comments": "Bring the kite if it is windy.", "rows": 7, "status_counts": {"1": 2, "2": 4, "3": 1}, "links": [], "linked_by": 0}
```

`root_id` is the list's own container: one of its entries, a container at
its top level, that the list is the contents of (a first aid kit), or `null`.
Where the list is linked, that container is drawn in place of a box for the
list. `PATCH` it (`null` clears it; `400` unless it is an entry of this list,
at the top level, whose item is a container). It is cleared when that entry
is removed or moved into another container. A list made from exactly one
source takes the corresponding entry as its own; otherwise a new list has
none.

`links` is the ids of the lists this list links directly (see "Linked lists"
below), ascending; `linked_by` is how many lists link it directly. `rows` and
`status_counts` count what the list shows: its own entries and the entries of
every list it links, directly or through another, those with the status they
have on this list.

`comments` is free text about the list as a whole (at most 4000 characters,
line breaks kept), or `null`. It is trimmed; `PATCH` it with `""` or `null`
to clear it (400 when too long or not text).

`list_category_id` is the list category (`/api/ref/list_categories`) the list
is in, or `null` for none: the Lists page groups the lists by it. `PATCH` it
to move the list (`null` takes it out of its category; an id that is not a
list category is 400). Deleting a list category (`DELETE
/api/ref/list_categories/{id}`) is never refused for being in use: its lists
are then in none.

`list_status_id` is the list's own status (`/api/ref/list_statuses`:
"In-Progress", "Final"), or `null` for none. It says how far along the list
is, and has nothing to do with the statuses of its entries (`statuses`,
`status_counts`). `PATCH` it to change it (`null` for none; an id that is not
a list status is 400). A list status has a `name`, and optionally an `icon`
and a `color`, as an item category has. Deleting one (`DELETE
/api/ref/list_statuses/{id}`) is never refused for being in use: its lists
then have none.

In `GET /api/lists` each list also has `pinned`, `true` or `false`: whether
the user who is asking has pinned it, to keep it at the top of their Lists
page. The order of the lists does not depend on it. It is each user's own
(nobody sees another's), so it is not among the list's own fields: the routes
that return one list do not have it, and `PATCH` refuses it. Use the `pin`
routes below. A pin goes when its list, or its user, is deleted.

`rows` is the number of entries and `status_counts` splits them by status id
(statuses with no entries are left out). Routes that return one list add
`"contents": [...]`, its entries ordered by id.

| Route | |
|---|---|
| `GET /api/lists` | Every list, by name (without `contents`, with `pinned`). |
| `POST /api/lists` | Create a list; returns it with its contents. |
| `POST /api/lists/preview` | `{"sources": [1, 2]}` → `{"rows": 31}`: how many entries a list made from those lists would have. Creates nothing. |
| `GET /api/lists/{id}` | One list with its contents. |
| `PATCH /api/lists/{id}` | `{"name": ..., "list_category_id": ..., "comments": ...}`, any of them; returns the list with its contents. |
| `DELETE /api/lists/{id}` | Delete the list and its entries. The library is not touched. |
| `PUT /api/lists/{id}/pin` | Pin the list for the asking user → `200 {"pinned": true}`, also when it was pinned already. No body. 404 when there is no such list. |
| `DELETE /api/lists/{id}/pin` | Unpin it for the asking user → `200 {"pinned": false}`, also when it was not pinned. 404 when there is no such list. |
| `POST /api/lists/{id}/statuses` | `{"status_id": 1}`: give every entry that status; returns the list with its contents. |
| `POST /api/lists/{id}/import` | `{"sources": [1, 2]}`: add to the list what those lists have and it does not; see below. |
| `POST /api/lists/{id}/import/preview` | The same body → `{"added": 4, "raised": 1}`: what the import would do. Changes nothing. |
| `POST /api/lists/{id}/links` | `{"sources": [2, 5]}`: link those lists into the list; returns the list with its contents. See "Linked lists". |
| `PATCH /api/lists/{id}/links/{source}` | `{"parent_id": ..., "compartment_id": ...}`: where on the list a list it links directly is shown; returns the list with its contents. |
| `POST /api/lists/{id}/links/{source}/copy` | Make a list it links directly a copy; returns `{"added", "raised", "linked", "list"}`. |
| `DELETE /api/lists/{id}/links/{source}` | Unlink a list it links directly; returns the list with its contents. |
| `PATCH /api/lists/{id}/linked/{content}` | `{"status_id": ..., "notes": ...}`, either or both: the status and notes an entry of a linked list has on this list; returns that entry. |
| `GET /api/items/{id}/lists` | The lists an item is on: `[{"id": 4, "name": "Paris 2027", "list_category_id": 2, "entries": 2}]`, by name. `entries` is how many entries of the item the list has. `[]` for an item on no list (as many rows as its `list_count`); 404 when there is no such item. |

### Creating a list

```json
{"name": "Winter Camp", "list_category_id": 2, "list_status_id": null, "comments": null, "sources": [1, 2]}
```

- `name`: required, at most 127 characters, unique.
- `list_status_id`: the list's status; `null` or absent for none (400 for an
  id that is not a list status). A list made from sources does not take
  theirs (nor does an import).
- `list_category_id`: the category to put the list in; `null` or absent puts
  it in none. An id that is not a list category is 400. A list made from
  sources does not take their categories.
- `comments`: the list's comments; absent, `null` or blank for none. A list
  made from sources does not take their comments (nor does an import).
- `sources`: ids of the lists to make it from, in order; empty or absent
  starts an empty list. Repeats are ignored; an id that is not a list is 400.
  One source gives a copy of it. Several are combined into their union:
  every placement (an item in a container, with its notes) on any source.
  - The same placement on several sources is one entry, with the largest
    quantity when the units match and the compartment, unit and status of
    the first source that has it. The same item in the same container with
    different notes (or with notes on one source and none on another) is two
    placements, and two entries.
  - A container is placed where the first source that has it puts it; what
    later sources put inside it follows it there. Copies of a container
    (several entries of one container item on a list, told apart by their
    notes) are the same copy across sources when their notes are the same,
    and separate copies otherwise.
- Statuses: every entry gets the default status, whatever it had on the
  list it was taken from.

Up to 0.8 a list had `is_template`, a flag for a list meant to be copied
from, and entries taken from a template kept their statuses. Since 0.9.0
there is no such field (sending it is 400): a template is a list in a
category of that name.

### Importing lists into a list

```json
{"sources": [1, 2]}
```

→ `200`

```json
{"added": 4, "raised": 1, "list": {"id": 3, "name": "Paris 2027", "list_category_id": 2, "list_status_id": null, "root_id": null, "comments": null, "rows": 21, "status_counts": {"1": 13, "2": 7, "3": 1}, "contents": [...]}}
```

The list ends up with everything that is on it or on any of the sources: what
creating a list from `[the list, ...sources]` would give, except that the
list's own entries stay the entries they are (same ids).

- `sources`: ids of the lists to import, in order; at least one. Repeats are
  ignored; an id that is not a list, or the list itself, is 400.
- `added`: the entries the list gained: every placement on a source that it
  did not have. They get the default status, as on a new list.
- `raised`: the entries it already had whose quantity went up, to the largest
  a source has for the same placement in the same unit. Nothing else about an
  existing entry changes (status, compartment, unit, notes, container), and a
  container already on the list stays where it is: what the sources put
  inside it follows it there.
- `list`: the list afterwards, with its contents. The preview leaves it out.

The sources are not changed. Importing the same sources again gives
`{"added": 0, "raised": 0, ...}`.

Both a list made from sources and an import also link the list to every list
that a source links directly (not to itself, and not twice): `linked` in the
import's answer and its preview, and in `POST /api/lists/preview`'s
(`{"rows": 31, "linked": 1}`), is how many links that adds. The statuses and
notes the source had for those lists' entries are not carried over.

### Linked lists

A list can link other lists: importing them by reference. Nothing is copied.
The entries of a linked list are read from it every time, so they are always
as they are there; what the linking list has of its own for each of them is
a status and notes.

A list's detail has `linked`, one object for every list it can reach through
links (never itself, each once), the ones it links directly first, then by
name; `[]` when there are none:

```json
{"id": 4, "name": "Paris 2027", "...": "...", "links": [2], "linked_by": 0, "contents": [],
 "linked": [{"list_id": 2, "name": "Toiletries", "direct": true, "via": 4, "parent_id": 17, "compartment_id": null, "root_id": null, "contents": [
   {"id": 41, "list_id": 2, "parent_id": null, "container_id": null, "compartment_id": null, "item_id": 7,
    "quantity": 1, "unit": null, "status_id": 1, "notes": "travel size", "source_notes": "travel size"}]}]}
```

- An entry there is the entry of the linked list (its own `id`, `list_id` and
  place), except for `status_id` and `notes`, which are the ones it has on
  the linking list: the default status (the status with the lowest id) and
  the entry's own notes until they are set. `source_notes` is the notes it
  has on its own list.
- `direct` is false for a list reached through another: it is unlinked on
  the list that links it.
- `via` is the list whose link shows it: the list itself for a direct link,
  otherwise the list (this one or one in `linked`) that links it at the
  fewest links from this list, the lowest id among equals. `parent_id` and
  `compartment_id` say where that list's link puts it: inside one of the
  `via` list's own entries (a container) and, optionally, one of that
  container's compartments; both `null` for that list's top level.
- `root_id` is the linked list's own container (its `root_id`), or `null`.

`POST /api/lists/{id}/links` with `{"sources": [2, 5]}` links lists (at least
one; repeats and lists linked already are ignored) and returns the list.
`400` for the list itself (`sources: a list cannot link itself`), an id that
is not a list, or no sources. Lists may link each other in a circle.
`parent_id` and `compartment_id` beside `sources` put the lists newly linked
by the call there (see the next route); without them they are at the top
level.

`PATCH /api/lists/{id}/links/{source}` with `{"parent_id": 17,
"compartment_id": null}` (either or both) says where on the list a list it
links directly is shown, and returns the list. `parent_id` is an entry of the
list's own whose item is a container (`400` otherwise; an entry of a linked
list is not one), or `null` for the top level, which clears the compartment;
`compartment_id` is a compartment of that container or `null`. `404` unless
the list links `{source}` directly. Removing the container does not remove
the link: with its contents, the link goes to the top level; keeping them
(`?contents=keep`), to where they go.

`POST /api/lists/{id}/links/{source}/copy` makes a list it links directly a
copy, and returns what an import does, `{"added", "raised", "linked",
"list"}`. The source's entries become entries of the list, under the place
the link had, each with the status and the notes it had on this list as a
linked entry; where one clashes with an entry the list has, the rules of an
import apply. The link is removed, and the list then links directly what the
source links directly (`linked`: how many links that added), each where the
source had it when that entry was copied. The source is not changed. `404`
unless the list links `{source}` directly.

`DELETE /api/lists/{id}/links/{source}` unlinks one and returns the list;
`404` unless the list links it directly. What the list had for entries it can
no longer reach is deleted.

`PATCH /api/lists/{id}/linked/{content}` sets what an entry of a linked list
has on this list, and returns the entry as above. `status_id` must be a
status. `notes` is as for an entry (at most 255 characters); `""` or `null`
clears it, and the entry's own notes show again. Anything else in the body is
`400`: the rest of a linked entry is changed on its own list
(`PATCH /api/contents/{id}`). `404` unless the entry is on a list this one
links, directly or through another.

`POST /api/lists/{id}/statuses` gives every entry the list shows that status,
the linked lists' entries on this list only. A status that only linked
entries use is in use: deleting it is `409`. Deleting a list deletes its
links both ways, and what other lists had for its entries.

An item's `list_count`, and `GET /api/items/{id}/lists`, count the lists it
is an entry of, not the lists that show it through a link.

## Entries

An entry is one `List_Contents` row:

```json
{"id": 33, "list_id": 3, "parent_id": 31, "container_id": 2, "compartment_id": null, "item_id": 20, "quantity": 2, "unit": null, "status_id": 2, "notes": null}
```

`parent_id` is the **entry** this one is inside: the id of the container's
own entry on the same list (`null` = the top level of the list).
`container_id` is the **item** that container is, and is `null` exactly when
`parent_id` is. A container can be on a list more than once, each copy with
its own contents, which is why an entry names the copy and not just the
item. `compartment_id` is the compartment of that container the entry is in
(`null` = in the container, in no compartment).

| Route | |
|---|---|
| `POST /api/lists/{id}/contents` | Add an item to the list. |
| `PATCH /api/contents/{id}` | Change an entry. |
| `DELETE /api/contents/{id}` | Remove an entry and, when it is a container, everything inside it at every depth. |
| `DELETE /api/contents/{id}?contents=keep` | Remove an entry but keep what was directly inside it, moved to where it was (and out of the removed container's compartments). 409 when one of those items is already there with the same notes (or both with none). |

Fields:

| Field | On create | Rules |
|---|---|---|
| `item_id` | required | Cannot be changed afterwards. |
| `parent_id` | default `null` | The entry of the container to put it in; see the rules below. `PATCH` with `null` moves the entry to the top level. |
| `container_id` | default `null` | Another way to say where: the container's item id, for a container the list has once. 400 when the list has several copies of it (`"..." is on this list more than once: say which one with parent_id`). `null` is the top level. Sent together with `parent_id`, the two must agree (400 otherwise). |
| `compartment_id` | default `null` | Must be a compartment of the entry's container (400 otherwise; never at the top level). A `PATCH` that moves the entry to another container clears it unless it names one of the new container's compartments; on its own it changes or (with `null`) clears the compartment. |
| `quantity` | default `1` | A whole number from 1 up. |
| `unit` | default `null` | At most 127 characters; `""` and `null` both clear it. |
| `status_id` | default: the first status | Must exist. |
| `notes` | default `null` | At most 255 characters; `""` and `null` both clear it. Tells entries of one item in one place apart, and the copies of a container anywhere on the list (rule 2 below): a `PATCH` that would give an entry the notes of another such entry is refused (409). |

What keeps a list a tree:

1. `parent_id` must be an entry of the same list whose item has
   `is_container` (400 otherwise); `container_id` must be such an item that
   is on the list.
2. A container item can be on a list several times, and each copy holds its
   own entries. The copies must differ in their notes, compared exactly as
   stored, wherever on the list they are: a second copy with the same notes,
   or a second one with none, is refused (409: give it notes that tell the
   two apart). Other items can be on a list several times too: in different
   containers (or copies of one), and in the same one (or at the top level)
   once for each of their notes, whatever the compartment. A second entry
   with the same notes, or a second one with none, is refused (409: change
   the quantity instead, or give it different notes). This holds for adding,
   for editing `notes`, and for moving, where a `PATCH` that moves an entry
   and changes its notes is checked with the place and notes it ends up
   with.
3. An entry cannot be put into itself, into anything inside it, or straight
   into another copy of its own item (400). Moving a container takes its
   contents along: they refer to its entry.

```bash
# Put two pairs of socks (item 24) in the backpack (item 2) on list 3, already packed (status 2)
curl -s -X POST localhost:8082/api/lists/3/contents -H 'Content-Type: application/json' \
  -d '{"item_id": 24, "container_id": 2, "quantity": 2, "unit": "pairs", "status_id": 2}'

# A second backpack on the list, told from the first by its notes, and a hat (item 30) in it
curl -s -X POST localhost:8082/api/lists/3/contents -H 'Content-Type: application/json' \
  -d '{"item_id": 2, "notes": "spare"}'          # → {"id": 97, ...}
curl -s -X POST localhost:8082/api/lists/3/contents -H 'Content-Type: application/json' \
  -d '{"item_id": 30, "parent_id": 97}'

# Mark an entry missing (status 3)
curl -s -X PATCH localhost:8082/api/contents/95 -H 'Content-Type: application/json' -d '{"status_id": 3}'
```
