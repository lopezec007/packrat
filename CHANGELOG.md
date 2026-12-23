# Changelog

What each release changed and fixed, newest first. Burrow's Updates page
shows these entries when a release is installed, so every release adds its
own: a `## X.Y.Z (date)` line, then `### Changed` and `### Fixed` with one
plain line per bullet.

## 1.3.0 (2026-12-22)

### Changed
- In the Library, Items and Categories are a narrow rail of icons at the left, each with its name and count shown on hover, in place of the wide sidebar.
- What a section of the Library is for is under the "i" in its title bar, on hover, focus or tap, and is shorter. The heading and paragraph above the table are gone.

### Fixed
- The Library's items table no longer runs off the right edge of a page 1440px wide: it fits down to about 1250px.

## 1.2.0 (2026-12-22)

### Changed
- On a list, End goes to the last entry of the compartment the selected entry is in, and Ctrl+End (Cmd+End) to the last of its container, whichever compartment that is in. An entry in no compartment is with the container's others that are in none. At the top level, or with nothing selected, both go to the last entry of the list, as End did before. Home is as it was: the first entry of the list.

## 1.1.0 (2026-12-22)

### Changed
- A list can be pinned to the top of the Lists page, by the pin in its row: pinned lists come first, under "Pinned", and not again under their category. Pins are each user's own.
- An item can have an owner, one of Burrow's users, or none: set it in the item's dialog or the Library's Owner column. Beside the item's category icon stands the first letter of the owner's name in the owner's colour, on lists and in the Library. Filters match an owner's name, and the Library sorts by it.
- In the Library, Add item after a search that found nothing starts the new item with what was searched for as its name.
- A new entry on a list always starts with the default status, not the status the entry before it was given.
- Ctrl+Enter (Cmd+Enter) saves: in a dialog it is the dialog's main button, from any field, also where Enter starts a new line; in a new row it adds the row; in a list's comments it saves at once.
- While a long list is scrolled, the headings of the container and the compartment being read stay at the top of the page, each under those of what it is in (together at most half the page's height). ⋯ › Let headings scroll away turns it off; the choice is each user's own and follows them to every browser.
- Deleting a user in Burrow leaves their items with no owner, and takes their pins and preferences with them.
- For the API: `pinned` on the lists of `GET /api/lists`, `PUT` and `DELETE /api/lists/{id}/pin`, `prefs` in `GET /api/me`, `PATCH /api/me/prefs`, `users` in `GET /api/ref`, and `owner_id` on items.

### Fixed
- Changing an entry's status moved the entry to the very bottom of the window. The page now stays scrolled where it was; only moving the selection with the keys scrolls it.

## 1.0.0 (2026-12-16)

### Changed
- How wide the columns of boxes on a list are to be is yours to set: ⋯ › Column width… has a slider and a box for the number, and the list follows as it is changed. The page still has as many columns as fit at that width, sharing the page's own, so a column is that wide or wider. It starts at 500px, as before, and is remembered in the browser for every list.
- Resting the pointer on an entry of a list shows where its item is stored, each place on a line of its own: also when the row cuts the places short, or the category and storage location are turned off. An item with a warning has it there too, and a name the row cuts short is given in full.
- A compartment that holds something opens and closes, by the caret in its heading or a double click on the heading. Closed, it is its heading alone, with a chip for each status among the entries directly in it.
- Which compartments are closed is remembered in the browser, for each list and for each copy of a container. Expand all opens them with the containers; adding or moving something into a closed compartment opens it.
- In the Library's hierarchy compartments open and close the same way; a closed one says how many items are stored directly in it.
- The names of a container's compartments line up, whether a compartment has a caret or is empty.

### Fixed
- A list without a status had no button for it on its own page: the tag beside the list's name was only there once the list had a status, which left the ⋯ menu's Status… as the one way to give it its first. The tag is now always there, an empty one ("No status") while the list has none, and it opens the same choices.

## 0.10.0 (2026-12-11)

### Changed
- A linked list can be put inside a container of the list that links it, or one of the container's compartments: drag it there by its heading, or use the Move button in its heading.
- A linked list can be made a copy: its entries become the list's own, where the link was, with the status and notes they had there, and it is no longer linked.
- A list can name one of its top-level containers as the list's container (⋯ › List's container…). Where such a list is linked, that container is shown in place of a box for the list: one level less for a first aid kit.
- A list that a linked list links is now shown inside that list's box, where that list has it, instead of in a box of its own at the top level.
- Removing a container does not unlink a list that was put in it: the linked list goes back to the top level, or where the container's kept contents go.
- For the API: `PATCH /api/lists/{id}/links/{source}`, `POST /api/lists/{id}/links/{source}/copy`, `root_id` on lists, and `via`, `parent_id`, `compartment_id` and `root_id` on a list's `linked`.

### Fixed
- Importing a list by copy left out an entry when the list already had the same item inside a container that none of the imported lists had.

## 0.9.0 (2026-12-11)

### Changed
- A list is no longer flagged as a template. A template is a list in a category: the upgrade makes a category named "Template" and puts every list that was flagged in it.
- A flagged list that was in another category is moved to "Template": a list is in one category.
- The Lists page has one grouping, the categories, with each category's lists set in under its name. The Template column and its tick boxes are gone, and so are "Make it a template" in a list's menu and the Template box in New list.
- The list switcher on a list's page, and the lists to tick in New list and Import, are grouped by category too.
- Every entry of a list made from other lists, or imported from one, starts at the default status. Entries from a template used to keep the statuses the template gave them.
- In the Library, the lists an item is on are shown by name, each with its category.
- For the API: lists have no `is_template`, and sending it is refused.
- A list can be imported by reference: in Import other lists, choose Link. The linked list is shown in a box of its own, as it is on its own page, and follows every change made there.
- On the list that links it, each linked entry has a status and notes of its own. Nothing else about it is changed from there: the heading opens the linked list, and its × unlinks it.
- Links are followed through lists: a list shows what the lists it links link, each in its own box.
- A list made from other lists, or importing them by copy, links what they link.
- The Lists page counts a list's linked entries with its own. Deleting a list that others link says so first.
- Lists have statuses of their own, apart from the statuses of their entries: "In-Progress", "Final", or whatever you make. Statuses… on the Lists page adds them, each with an icon and a colour.
- A list's status is a tag in its row on the Lists page, which is also the button that changes it, and beside the list's name on its own page; a list's ⋯ menu has Status….
- The Lists page's bar of how a list's entries split between statuses is now headed "Entries by status".
- For the API: `/api/ref/list_statuses`, and `list_status_id` on lists.
- For the API: lists have `links` and `linked_by`, a list's detail has `linked`, and there are `POST /api/lists/{id}/links`, `DELETE /api/lists/{id}/links/{source}` and `PATCH /api/lists/{id}/linked/{content}`.
- On a list, an entry's notes are on a second line, and only when it has some. No row keeps a column for notes any more, and that room is the item's name's.
- To write notes on an entry without any, select it: a box for them appears on the row, after the name. Once saved they go to their line.
- In a narrow box, the category and storage location have the whole second line of an entry without notes.
- On a phone, an entry's notes have a line of their own, the width of the row, where they were cut short beside the status.

### Fixed
- The New list dialog said "the list starts empty.null" while no list was ticked.

## 0.8.0 (2026-12-11)

### Changed
- A container can be on a list more than once: two packing cubes, a second backpack. Each copy holds its own things.
- The copies of a container are told apart by their notes, which must differ anywhere on the list (one of them may have none). Adding a container the list already has asks for notes of its own.
- When adding to a list, a container that is already on it is offered again, marked "already on this list". Before, it was missing from the search.
- The Move menu names a container with its notes when the list has several of it, e.g. "Daypack (hers)" and "Daypack (no notes)".
- A new list made from several lists, and an import, treat copies with the same notes as the same container and keep the others apart.
- Which containers are open or closed on a list is now remembered for each copy. What was closed before this release starts open once.
- For the API: an entry has `parent_id`, the entry of the container it is in. `container_id` still works for a container the list has once.
- On a list, an item's name has more room again: the status is a quarter narrower, and the room it gave up is the name's.
- A row no longer has the "Move into another container" button, and its room is the name's too. Entries are moved by dragging. On a phone, where nothing can be dragged, a selected row still has the button.
- The boxes on a list are at least 500px wide, up from 400px, so a wide window shows fewer and wider columns.

### Fixed
- An item that could not be added a second time because it is a container can now be added, with notes.
- When adding to a list, a name typed into the item box is no longer erased by moving on to another field or pressing the tick without choosing from the list. Nothing typed in the row is lost when it is incomplete.
- Pressing the tick with a new name typed opens the New item dialog for it, as choosing "Create" does. Cancelling that dialog leaves the name in the box.
- After the New item dialog has added the item, the add row starts empty; it kept the last quantity and notes.

## 0.7.0 (2026-12-10)

### Changed
- On a list, an item's name gets much more of its row: the quantity box is sized for three digits and the status for a name of about ten characters. The unit box is as wide as it was.
- A status name too long for its chip is cut short on a row; pointing at the chip shows it in full.
- The same item can be in the same place on a list more than once, as long as the entries' notes differ: wool socks and cotton socks in one suitcase.
- Other lists can be imported into a list (its ⋯ menu, "Import other lists…"): what they have and the list does not is added to it, and the dialog says how much that is first.
- An import leaves what is already on the list as it is; only a quantity goes up, when an imported list has more of the same thing.
- Lists can be put in categories of your own making, such as Trips, Camping or Work. The Lists page shows the lists of a category together, and its filter finds a list by its category.
- A list's category is picked on its row of the Lists page, when the list is made, or from the list's ⋯ menu ("Category…"); the last choice there makes a new category.
- In the Library, an item's "n lists" can be clicked to see the lists it is on; clicking one of them opens that list.
- "Categories…" on the Lists page adds, renames and deletes categories. Deleting one deletes no list: its lists go back to being in no category.
- An item can be changed from a list: the pencil on an entry's row opens the item itself (its name, category, where it is stored, compartments, warning and comments) without a trip to the Library.
- An item can carry a warning, such as "Prohibited in carry-on baggage". On a list its name is then bright red, with a sign after it that shows the warning when pointed at or clicked.
- Items and lists have comments. An item's are shown by an "i" after its name; a list's are in a panel beside the list that opens and closes, and are saved as they are typed.
- Creating a new item from a list asks for the entry too (quantity, unit, status, notes) and puts the item on the list as soon as it is created.
- A new item no longer starts with the last item's category or storage place: both start empty, in the Library and from a list.
- The button that adds an item inside a container is the same + as the one on its compartments, and as easy to see.
- The Library's Items table has a Warning column, and an "i" at the end of each row for the item's comments.
- The title bar is Burrow 0.7's: a fixed frame above the page, so only the page under it scrolls.
- On a list, when the controls and the statuses do not fit beside the page links they get a line of their own, and the statuses share it when there is room.

### Fixed
- On a list in a window of middling width, the statuses in the title bar are no longer cut off at its edge.

## 0.6.0 (2026-12-03)

### Changed
- The Library's tables can be sorted: click a column's header, or use the Sort button, as on a list.
- The Library's items can be viewed as a hierarchy that shows where everything is kept, drawn like a list.
- A new container can be given its compartments as it is created, in the Library or from a list.
- The Compartments column in the Library is wider, and an item's icon sits a little further from the edge.

### Fixed
- Items packed straight into a container now fill the space beside its taller boxes instead of always going underneath them all.
- Compartment names in the Library are no longer cut short when there is room for them.

## 0.5.1 (2026-12-03)

### Fixed
- Items shown in several columns inside a container have a gap between the columns, as containers side by side do.

## 0.5.0 (2026-12-02)

### Changed
- A card much taller than its neighbours now spreads across several columns and lays its contents out in columns of its own; the short ones stack beside it.
- An item can be stored in a compartment of a container, shown as "Suitcase › Mesh Pocket".
- The Stored In picker lists each container with its compartments and no longer has an "All" button.
- A category can have a Material Design icon and a colour, shown before its items' names on lists and in the Library.

### Fixed
- Short compartments no longer end up underneath a long one when there is room beside it.
- Checkboxes show a ring when reached with the keyboard.

## 0.4.0 (2026-12-02)

### Changed
- The cards of a container are arranged in columns, each card directly under the one above it.
- Storage locations are now ordinary items marked as containers, and an item can be stored in several places or in none.

## 0.3.0 (2026-12-01)

### Changed
- Packrat runs behind the Burrow portal: its users and logins are Burrow's, and it shares Burrow's database.

## 0.2.0 (2026-11-24)

### Changed
- Containers can have compartments.
- Statuses are ranked, entries can be dragged between containers and sorted, and lists can be printed.
- The data is backed up before an upgrade changes how it is stored.

## 0.1.0 (2026-11-16)

### Changed
- First release: packing lists drawn from one library of items.
