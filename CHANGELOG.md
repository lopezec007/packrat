# Changelog

What each release changed and fixed, newest first. Burrow's Updates page
shows these entries when a release is installed, so every release adds its
own: a `## X.Y.Z (date)` line, then `### Changed` and `### Fixed` with one
plain line per bullet.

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
