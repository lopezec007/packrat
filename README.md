# Packrat

**P**acking **A**ssistant for **C**amping, **K**it, **R**oadtrips **A**nd
**T**ravel. One master library of the things you own, and packing lists that
draw from it.

A single Go binary serving a web UI and a JSON API over PostgreSQL. It runs
directly on the OS as a systemd service (no container), behind
[Burrow](https://github.com/lopezec007/burrow): the portal does the HTTPS and
the logging in for every app on the server, and holds the database Packrat's
tables are a schema of. Packrat's look, its title bar and its widgets are the
portal's shared front end, the same as in the other apps.

| Page | What it is |
|---|---|
| **Lists** | Every list, with how its entries split between the statuses. Make a list from scratch or by combining other lists; rename, copy, delete. Put lists in categories of your own (Trips, Camping, Template), which the page groups them by. |
| **A list** | The list as boxes within boxes: every container is a box, the containers inside it sit in columns in it, and the items packed into it are listed inside with all their fields (quantity, unit, category, where it is stored, status, notes). Entries and boxes are tinted by status. Containers open and close, one at a time or all at once. The arrow keys move the selection and a status's key assigns it. Add items, set quantities and notes, move things between containers. Import other lists into it. |
| **Library** | The master list of items, each with a category, the places it is stored in when not in use (other items: a closet, a shelf, a bin), whether it is a container, and a container's compartments; and the categories themselves. Sort either table by any of its columns. An item's “n lists” opens the lists it is on, each a link to the list. The items can also be seen as a hierarchy: where everything is kept, containers as boxes holding what is stored in them, as on a list. |
| **Settings** (gear) | The statuses: name, colour and shortcut key, ranked from the worst to the best. A reference of the keys a list answers to. |

The specification this was built from is [spec.md](spec.md); what was decided
where it leaves a question open is under [Assumptions](#assumptions); the HTTP
API is documented in [docs/api.md](docs/api.md). The specification predates
the portal: where it says the app has no login and a port of its own, see
[Security](#security).

## Install on Debian 13

Packrat runs behind [Burrow](https://github.com/lopezec007/burrow), the
portal: install that first, from its own checkout (its README says how). The
portal has the port, the certificate, the users and the database; Packrat
is then one command:

```bash
git clone git@github.com:lopezec007/packrat.git && cd packrat
sudo deploy/install.sh                # builds with the local Go toolchain (Go 1.26+)
```

or, to build elsewhere and install a prebuilt binary:

```bash
make dist                             # -> dist/packrat (static linux/amd64 binary)
sudo deploy/install.sh dist/packrat
```

The script is idempotent (re-run it to upgrade) and:

1. stops if Burrow is not installed (it is built from the functions in
   `/usr/local/lib/burrow/install-lib.sh`). It installs no packages:
   PostgreSQL and its client tools came with Burrow;
2. creates a system user `packrat`, and in Burrow's database (`burrow`) a
   role and a schema of the same name. The service connects over
   PostgreSQL's local socket by *peer authentication*: the OS user
   `packrat` is let in as the database role `packrat`, so there is no
   database password to keep anywhere;
3. on a machine that runs Packrat 0.2, moves it behind Burrow, once (see
   [Upgrading from 0.2](#upgrading-from-02));
4. installs `/usr/local/bin/packrat`, `/etc/systemd/system/packrat.service`
   and `/etc/packrat/packrat.env`, and registers Packrat with the portal
   (`/etc/burrow/apps.d/packrat.conf`, with its icon beside it), which
   adds the `burrow` user to the group `packrat`;
5. starts the service, which creates (or upgrades) its schema on start. An
   upgrade that changes the schema first dumps it to
   `/var/lib/packrat/backups` (see [Backup and restore](#backup-and-restore)).
   If the new binary does not start, the previous one
   (`/usr/local/bin/packrat.prev`) is put back.

Then open the portal, `https://<server>/`, log in, and pick Packrat on the
launcher: it is at `https://<server>/packrat/`. The users are Burrow's (its
**Users** page), and everyone who can log in packs from the same lists: what
Packrat keeps per user is only which lists they have pinned and their
preferences. A fresh install has three statuses (In Storage
Location, Packed, Missing) and nothing else: add items under **Library**,
then make a list.

```bash
systemctl status packrat              # is it running
journalctl -u packrat -f              # logs
sudoedit /etc/packrat/packrat.env     # configuration; then: sudo systemctl restart packrat
sudo deploy/uninstall.sh              # remove the service (keeps the data; --purge drops the schema)
```

Later versions can be installed from the portal's **Updates** page, which
fetches the newest `v*` tag into this checkout, builds it and runs this same
`deploy/install.sh`; or by hand, `git pull && sudo deploy/install.sh`.

### Upgrading from 0.2

Up to 0.2 Packrat stood alone: a database of its own (`packrat`), plain HTTP
on its own port (8082), and no login at all. From 0.3 the portal does the
HTTPS and the logging in, and Packrat's tables are a schema of Burrow's
database.

1. **Install Burrow** from its checkout, see that it runs (`https://<server>/`)
   and that you can log in. Packrat never had users, so nobody is carried
   over: whoever has a Burrow user can use it.
2. **Run Packrat's installer** from a checkout of 0.3 or later:
   `sudo deploy/install.sh`. It finds the 0.2 installation and runs
   `deploy/migrate-to-burrow.sh`, once.

What the move does, with the service stopped:

- **Dumps the old database** to
  `/var/lib/packrat/backups/packrat-pre-burrow-<UTC time>.dump`. The old
  database itself is never changed: it is the way back.
- **Moves the tables**: copies the database, renames the copy's `public`
  schema to `packrat`, restores that schema into database `burrow` owned by
  role `packrat`, checks that every table arrived with all its rows, and
  drops the copy.
- **Converts the configuration**, if `/etc/packrat/packrat.env` set an
  address, a database or `PACKRAT_NO_BACKUP`: a new file with the backup
  directory carried over (`PACKRAT_NO_BACKUP=1` becomes
  `PACKRAT_BACKUP_DIR=off`), and the old one kept as
  `/etc/packrat/packrat.env.pre-burrow` (root only). A file in which nothing
  was set is left as it is. The address and the database URL are not
  carried: they are the portal's business now.
- **Keeps the 0.2 binary** as `/usr/local/bin/packrat.pre-burrow`.

If any step of moving the data fails, the schema in `burrow` is emptied
again, the old service is started as it was, and nothing has changed; the
installer stops with the reason and says that it did so. If something fails
after the data has moved (converting the configuration, installing or
starting 0.3), the installer says that too: Packrat is then left stopped
rather than back on the old database, and running the installer again
carries on from where it stopped. A 0.2 installation whose database is on
another machine (`PACKRAT_DATABASE_URL`) is not moved: the installer stops
before changing anything and says how to bring the database here first.

Afterwards:

- **The address changes** from `http://<server>:8082/` to
  `https://<server>/packrat/` (the part after `#` of a bookmark is the
  same). Nothing listens on 8082 any more; a firewall rule for it can go.
- **It takes a login now**, the portal's. Everyone sees the same lists as
  before.
- **What a browser remembered** (which containers are closed on each list,
  the sort order, whether categories are shown) starts afresh: it was kept
  per address.
- **Once all is well** the old database can go:
  `sudo -u postgres dropdb packrat`.

**Going back to 0.2** is possible as long as the old database exists; what
was entered after the move is not in it (it stays in Burrow's database, and
installing 0.3 again later picks it up from there).

```bash
sudo deploy/uninstall.sh                # from the 0.3 checkout: stops Packrat and takes it off the
                                        # portal's launcher; keeps the data, the configuration, the user
# only if the move made one:
sudo mv /etc/packrat/packrat.env.pre-burrow /etc/packrat/packrat.env
git checkout v0.2.0 && sudo deploy/install.sh                               # 0.2's binary and unit
```

All of this (the move, a second run of both installers, the way back and
forward again, and `uninstall.sh --purge`) is rehearsed by
`deploy/rehearse.sh`: see [Development](#development).

### Configuration

`/etc/packrat/packrat.env` (see
[deploy/packrat.env.example](deploy/packrat.env.example)):

| Variable | Default | |
|---|---|---|
| `PACKRAT_ADDR` | `unix:/run/packrat/packrat.sock` | Where to listen for the portal: a unix socket. The path is also in Packrat's registry entry (`/etc/burrow/apps.d/packrat.conf`, `SOCKET=`), which is where the portal looks; change both or neither. |
| `PACKRAT_DATABASE_URL` | `postgres:///burrow?host=/var/run/postgresql` | PostgreSQL connection: Burrow's database. |
| `PACKRAT_SCHEMA` | `packrat` | The schema in it that holds Packrat's tables. |
| `PACKRAT_BACKUP_DIR` | `/var/lib/packrat/backups` (the binary on its own: `backups`) | Where Packrat's schema is dumped before a schema migration; `off` migrates without a backup. |
| `PACKRAT_DEV_USER` | unset | Development only, never on a server: every request is taken to come from this user, with no portal and no login in front (see [Development](#development)). |

Gone since 0.2: the port (the portal's now: `/etc/burrow/burrow.env`, and
Burrow's README) and `PACKRAT_NO_BACKUP` (now `PACKRAT_BACKUP_DIR=off`).

### Security

Packrat has no HTTPS, no login and no sessions of its own: the portal does
them, for every app behind it, and its README's Security section is where
they are described (the certificate, passwords and how they are stored,
the session cookie, the refusal of cross-site requests, admins). What is
Packrat's own:

- **It listens on a unix socket only**, `/run/packrat/packrat.sock`, in a
  directory only the user and group `packrat` can enter. The portal's user
  (`burrow`) is a member of that group; nothing else on the machine can
  connect. The portal tells Packrat who is asking, and Packrat believes
  it, which is sound only because nothing else can reach the socket. Do not
  give Packrat a TCP address on a server (`PACKRAT_ADDR`), and never set
  `PACKRAT_DEV_USER` on one.
- **No permissions**: everyone who can log in at the portal can read and
  change everything in Packrat. An item's owner is a note of whose it is and
  keeps nobody from changing it. Each user's pinned lists and preferences
  are their own: Packrat shows and changes only those of the user asking. A
  request without a logged-in user gets nothing but the version.
- **No API for programs.** Packrat's registry entry opens no path to
  Burrow's API tokens, and Packrat itself refuses a request made with one
  (403).
- Data is not encrypted by Packrat at rest; it relies on the encrypted disk
  underneath PostgreSQL. It makes no outbound connections. The systemd unit
  runs the service as an unprivileged user under a tight sandbox (read-only
  file system apart from its state and runtime directories, private `/tmp`,
  no capabilities, no listening port).

### Backup and restore

All state is in PostgreSQL: Packrat's tables are the schema `packrat` of the
database `burrow`. A dump of the whole database covers the portal and every
app (Burrow's README); Packrat's own part can be dumped and restored by
itself, into a database that has Burrow's users (schema `core`), which it
points at (an item's owner, pinned lists, preferences):

```bash
sudo -u postgres pg_dump -Fc -n packrat burrow > packrat-$(date +%F).dump
sudo systemctl stop packrat
sudo -u postgres psql burrow -c 'DROP SCHEMA packrat CASCADE'
sudo -u postgres pg_restore -d burrow packrat-2026-12-01.dump
sudo systemctl start packrat
```

If a user the dump refers to has been deleted in the portal since,
`pg_restore` reports that it cannot make a foreign key to `users`
(`fk_items_owner_id`, `fk_list_pins_user_id` or `fk_user_prefs_user_id`) and
restores the rest. Clear what refers to the missing user (set `Owner_ID` to
null, delete the rows of `List_Pins` and `User_Prefs`), then add the foreign
key as `0015_owners_pins_and_prefs.sql` has it.

**Before a migration.** When a new version of Packrat starts on a schema
that is behind, it first dumps the schema with `pg_dump` to
`packrat-pre-migration-<UTC time>-v<old schema version>.dump` in
`PACKRAT_BACKUP_DIR`, reads the dump back to make sure it is whole, and only
then migrates. The newest five such dumps are kept. If the dump cannot be
made (no `pg_dump`, an older `pg_dump` than the server, the directory is not
writable, the disk is full) the schema is left untouched and the service
stops with the reason in its log; `PACKRAT_BACKUP_DIR=off` is the way to
migrate anyway. A brand-new, empty schema is not dumped. To go back to the
old version, restore the dump as above and install the old binary (the
installer keeps the one from before as `/usr/local/bin/packrat.prev`). The
directory is readable by the service user only.

## Using it

**The library** holds each thing you own once: its name (unique across the
library), category, where it is stored, and whether it is a *container*,
something other items can be packed inside. A category can carry an icon
(from Material Design Icons, built in: Library › Categories, with a search)
and a colour; the icon is shown before the names of its items, in the
library and on lists.

An item can also carry a **warning** and **comments**, both optional. The
warning is one line about something to be careful of wherever the item
goes: "Prohibited in carry-on baggage". An item with a warning has its name
in bright red on every list it is on (and in the Library's hierarchy), with
a warning sign after the name: point at the sign, or click it, to read the
warning. The comments are anything worth remembering about the item itself,
on as many lines as it takes; an item that has some shows an "i" after its
name, which works the same way. Both are filled in on the item's row in the
Library (the warning in its column, the comments behind the "i" at the end
of the row, lit when there are some), or in the item's dialog on a list
(below).

**The Library's tables sort** as a list does, and as the planner's tables
do: click a column's header to sort by it (ascending, or for a count the
most first), again to turn it round, a third time to stop; headers clicked
in turn sort by each in that order, and a sorted header shows its arrow and,
with several, its place. The Sort button in the title bar shows the same
columns, to flip, remove or add to ("+ then by…"), and goes back to the
plain order, by name. Items sort by name, category, where they are stored,
whether they are a container (containers first), and how many compartments,
lists and things stored in them they have; categories by name, icon, colour
and how many items they have. What has nothing to sort by (no places, no
icon or colour; compartments, for what is not a container) comes last
either way round. The sort is remembered in the browser, for each of the two
tables. A row added or edited stays where it is until the sort changes or
the page is opened again.

**The Library as a hierarchy.** The Items section has two views, chosen
with Table / Hierarchy in the title bar (the choice is remembered in the
browser). The hierarchy draws where everything is kept the way a list is
drawn: every container is a box holding what is stored in it, the containers
kept there as boxes of their own, its compartments, and its items; the
containers that are stored nowhere stand at the top level, and the items
stored nowhere are in a box of their own, last. An item stored in several
places is shown in each, with a note of the others ("also in Hall Closet");
a container stored in two places is drawn in both, with everything in it. A
box and a row take the colour of the item's category (grey without one). The
filter box and the sort are the Library's own: the filter keeps what matches
and the containers it is in, and what shares a place is sorted among itself,
the containers first. Containers open and close, one at a time or all at
once, and which are closed is remembered; so do compartments that hold
something (a closed one says how many items are stored directly in it). The
view only shows: the button at
the end of a row leads to the item's row in the table, where it is changed.

**Where things are stored** is other items: the places are containers in
the library like any other ("Hall Closet", "Garage Shelf A"), and an item is
stored in any number of them, or in none: a headlamp that lives in the desk
drawer and has a spare in the camp bin is stored in both. A place can be
stored in another (the shelf in the garage), but nothing in itself or in a
circle. A place can also be one compartment of a container ("Suitcase ›
Mesh Pocket"; one compartment per container). A list shows each entry's
places on its line, and all of them, one to a line, when the pointer rests
on the entry (below). A place cannot be
deleted, nor stop being a container, while things are stored in it: store
them somewhere else first. (Up to 0.3 the places were a table of their own,
and every item had exactly one: see Database for the upgrade.) This is the
library only: on a list an entry is still in one container.

**A list** places items from the library: how many, in what unit if not a
simple count, with what status, and inside which container. Containers nest
as deep as you like: a car holding a backpack holding a toiletry kit. Two
rules keep that a tree:

- A container can be on a list **more than once** (two packing cubes, a
  second backpack), and each copy holds its own things. The copies are told
  apart by their **notes**, which no two copies of a container share
  anywhere on the list ("shirts" and "socks"; one of them may have none):
  adding a container the list already has asks for notes of its own. A
  container does not go straight into another copy of itself.
- Anything else can be on a list **several times** too: in different containers
  (socks in the suitcase and a spare pair in the day bag), and in the same
  container as long as the entries' notes differ ("wool" socks and "cotton"
  socks in the suitcase, or one pair with notes and one without). The same
  item in the same place with the same notes, or twice with none, is one
  entry: change its quantity, or give the new one different notes. (Which
  compartment it is in does not tell two entries apart.)

A container can have **compartments** (a backpack's lid pocket, a car's
boot): typed in when the container is made, the names separated by commas
("Main, Lid Pocket, Side Pocket"), in its new row in the Library or in the
New item dialog a list opens for a name not in the library yet; or made
later in the Library, with the button in the container's row. On a list,
anything inside the container can be put in one of its compartments, or
left in none; the container's box shows its contents compartment by
compartment. The rule above still counts the container as one place: socks
cannot be in two compartments of the same backpack. (Two backpacks on a list
each have the compartments to themselves.)

A compartment that holds something **opens and closes** like a container: by
the caret before its name, or a double click on its heading. Closed, it is
its heading alone, which then carries a chip for each status found among the
entries directly in it, as a container's heading does. Which compartments
are closed is remembered in the browser for each list (and for each copy of
a container separately). *Expand all* opens the compartments with the
containers; *Collapse all* closes the containers, which hides them. Adding
to a closed compartment, or moving something into it, opens it, and while a
filter is on every match is in view whatever is closed.

A container's status is its own. Packing everything inside the backpack does
not mark the backpack packed, and marking the backpack does not touch what is
inside. What a container does show, beside its own status, is a **chip for
each status found among the entries directly inside it**, with how many of
them have it: "1 Missing, 4 Packed". The chips count what is directly in
the container; what is inside a container within it is that one's to
report. They are in the statuses' own order, from the worst to the best,
which is set under Settings: on a fresh install Missing, In Storage
Location, Packed.

**Categories for lists** are yours to make: "Trips", "Camping", "Work". A
list is in one category or in none. On the Lists page each list has a
Category picker (the last choice, *New category…*, makes one on the spot),
and the lists of a category are shown together under its name, set in one
level from it, those in no category last; the
filter box finds a list by its category's name too. The list switcher on a
list's page and the lists to tick in *New list* and *Import* are grouped the
same way. *New list* asks for the
category along with the name (a list made from another starts in that one's),
and a list's ⋯ menu has *Category…*, which is also how it is changed on a
phone, where the page has no room for the picker. *Categories…* on the Lists
page adds, renames and deletes them. Deleting a category deletes no list: its
lists go back to being in none. A category says nothing about what is on a
list, and has nothing to do with the categories of the items in the Library.

**A list's status** says how far along the list as a whole is: "In-Progress",
"Final", or whatever you make. It is not the status of an entry (Packed,
Missing…), which says where one thing is; a list has one status or none, and
it changes nothing about what can be done with the list. *Statuses…* on the
Lists page adds, renames and deletes them, and gives each an icon (from the
Material Design Icons built in, searched by name) and a colour; none are made
for you. A list's status is shown in its row on the Lists page as a tag, the
icon in its colour and the name, and the tag is the button that changes it
(a dash while the list has none). On the list's own page the tag is beside
the list's name in the title bar (its icon alone unless the window is wide;
the name is in the tooltip); a list without a status has an empty tag there
instead, dashed, with a plus ("No status"), which is the button that gives
it one. The ⋯ menu has *Status…* too. The filter box of
the Lists page finds a list by its status's name too, and a printed list has
it under the heading. They are listed in the order they were made in.
Deleting a status deletes no list: its lists go back to having none. A new
list starts with none, whatever it was made from.

**Templates** are lists in a category that says so. A list meant to be
copied from ("Camping Weekend") is a list like any other: put it in a
category called "Template" (or whatever you like) and it is shown with the
others of its kind. Up to 0.8 this was a flag on the list, with a group of
its own on the Lists page; upgrading to 0.9.0 makes a "Template" category of
the lists that were flagged. Every entry of a list made from other lists
starts at the default status, whichever lists it came from.

**New list** starts empty, or from any number of other lists. One list gives
a copy of it; several are combined into everything that is on any of them
(their union), and the dialog says how many entries that comes to before the
list is made:

- The same item in the same container with the same notes (or none) on two
  lists is one entry, with the larger of the two quantities (when they count
  in the same unit) and the compartment, unit and status of the list ticked
  first. With different notes they stay two entries.
- A container goes where the first list ticked puts it, and what the other
  lists pack into it follows it there.

**Import other lists** (a list's ⋯ menu) brings other lists into the one you
are on: tick one or more, and what they have and this list does not is added
to it. The result is what *New list* would make of this list followed by the
ticked ones, except that nothing already here is replaced:

- An entry this list already has (the same item in the same container with
  the same notes) stays as it is, with its status and compartment; only its
  quantity goes up, when one of the other lists has more of it in the same
  unit.
- A container already here stays where it is, and what the other lists pack
  into it goes into it here.
- New entries start at the default status, as on a new list.

The dialog says how many entries would be added and how many quantities
raised before anything changes. The lists imported from are not changed, and
importing the same list twice adds nothing the second time.

**Linking** is the dialog's other choice (*Copy* or *Link*): importing a
list by reference. Nothing is copied. A linked list is shown on the list
that links it in a box of its own, headed by its name, with its containers
and items as they are on it: add something to the linked list, change a
quantity there or take an entry off it, and every list that links it shows
that the next time it is opened or come back to. So a "Toiletries" list can
be kept in one place and linked into every trip.

- On the linking list each linked entry has **a status and notes of its
  own**. The status starts at the default status, whatever the entry has on
  its own list, and is set like any other (the keys, the chip, *Give every
  entry a status*). Notes typed there are that list's; cleared, the notes
  the entry has on its own list show again.
- Nothing else about a linked list is changed from the list that links it:
  the quantity and unit are read-only, and there is nothing to remove, move,
  drag in or out, or add. The name in the box's heading opens the linked
  list, which is where that is done. (The pencil still opens the item
  itself: that is the Library's, not the list's.)
- **A linked list can be put inside a container** of the list that links
  it, or in one of the container's compartments: the toiletries in the
  suitcase. Drag its box there by the heading, or use the Move button in
  the heading (the only way on a touch screen), which also takes it back to
  the top level. It is then a box inside the container's, among the
  containers there, and the container counts its entries with its own.
  Removing the container never unlinks the list: it goes back to the top
  level (or, when the container's contents are kept, where they go).
- **Make it a copy** (the copy button in the heading) turns the link into
  entries of the list's own, where the link was, with the status and notes
  they had on this list; from then on they are changed and removed like any
  others and no longer follow the linked list, which is not changed. Where
  the list already has the same thing in the same place, the rules of
  *Copy* above apply (the entry that is there stays, and its quantity goes
  up). What the linked list linked itself, the list then links directly.
- The × in the heading unlinks the list: its entries no longer show, and
  the statuses and notes they had on this list are forgotten. The linked
  list is not changed.
- Links are followed: if "Paris" links "Travel basics" and that links
  "Toiletries", Paris shows both, Toiletries inside the box of Travel
  basics, where that list has it (inside its toiletry bag, if that is where
  it put it), marked *linked through another list*: it is moved, copied and
  unlinked on "Travel basics", not on Paris. A list never shows itself,
  however the links run.
- **A list's container.** A list that is one container and what goes in it
  (a first aid kit, a toiletry bag) can say so: ⋯ › *List's container…*
  names one of its top-level containers, which is then marked *the list*.
  Where such a list is linked there is no box for the list: its container's
  own box is the link, with a pill after the container's name that opens
  the list and a link button among the row's buttons (move, make it a copy,
  unlink). So the kit in the daypack is Daypack › First Aid Kit › plasters,
  not Daypack › the list › First Aid Kit › plasters, and the kit itself has
  a status on the trip like anything else. What else such a list has at its
  top level is shown in the same box, under a heading that says it is not
  in the container.
- A list made from other lists (*New list*, and *Copy* in this dialog)
  links what they link, so a copy of a trip still shows its toiletries.
- The entry counts and status bars of the Lists page count what a list
  shows: its own entries and those of the lists it links. Deleting a list
  that others link asks first, and takes its entries out of them.

### Keys on a list

With no text box in use:

| Key | |
|---|---|
| `←` `↑` `→` `↓` | Move the selection to the nearest entry in that direction: up and down a list, across to the box beside it. |
| `Home` | The first entry. |
| `End` | The last entry of the compartment the selection is in; with `Ctrl`, the last of its container. At the top level, the last entry of the list. |
| `Space` | Open or close the selected container. |
| `Enter` | Edit the selected entry's quantity. |
| `Esc` | Select the container the selection is in; from the top level, select nothing. (In a text box: leave it.) |
| a status's key | Give the selected entry that status. |
| `Shift` + a status's letter | ...and move on to the next entry. |
| `Ctrl`+`F` | Go to the filter box, which searches the whole list (also on the Lists and Library pages). Pressed again there, it is the browser's own Find. |
| `Ctrl`+`P` | Print (see below). |

A status's key is one character, matched without regard to Shift or Caps
Lock, so `p` and `P` are the same shortcut. While the cursor is in a text box
(quantity, unit, notes, the filter) keys are text; `Enter` or `Esc` hands
them back to the list. The same things can be done with the mouse: click an
entry's status chip, or select an entry and click a status in the legend in
the title bar. A click on empty space selects nothing.

**Adding.** *Add item* in the title bar adds at the top level of the list;
the + at the end of a container's heading adds inside it, and the same + at
the end of a compartment's heading adds into that compartment. The row stays open for the
next item until Escape.

**An item that is not in the library yet** is made from the list: type its
name in the add row and choose *Create*. The New item dialog asks for the
item (category, where it is stored, whether it is a container and its
compartments, a warning, comments) and for the entry (quantity, unit,
status, notes, starting with whatever the add row already had), and *Create
and add to the list* does both: the item is in the library and on the list
where the add row was. A new item's category and storage place start empty
every time, here and in the Library: they are never the last item's.

**Changing an item from a list.** The pencil among an entry's actions opens
the item itself: its name, category, where it is stored, whether it is a
container, its compartments, warning and comments. What is saved there is
saved in the library, so it shows on every list the item is on (the dialog
says how many that is).

**Comments on a list** are notes about the list as a whole: dates,
bookings, what to remember before leaving. They are in a panel beside the
list (across the top on a phone) which its *Comments* button opens and
closes; closed, the button shows a dot when the list has comments. What is
typed is saved a moment after the typing stops. The panel starts open on a
list that has comments, until you open or close it yourself: that choice is
remembered in the browser for every list. Printed, the comments go under
the list's name.

**Moving.** Drag an entry by its name onto another container's box, onto
one of its compartments, or out to the top level (onto what is in no
container, or the strip that appears at the bottom while dragging). A
container is dragged by its heading and takes what is in it along. The place
that would take the drop is outlined; a place the entry cannot go (inside
itself, or where the same item already is) is not. On a phone-sized page,
where nothing can be dragged, a selected row has a move button that offers
the same places as a menu. (Up to 0.7 every row had that button at every
width; since 0.8.0 its room is the item's name's.)

**Sorting** works as in the planner: the Sort menu holds a list of columns
applied in order (name, quantity, category, stored in, status, notes), each
ascending or descending; add one with "+ then by…", flip or remove it in
the list. With none the order is by name. Entries are sorted within their
container and compartment, and the containers among them come first (they
are drawn as boxes ahead of the items).

**The boxes** of one container (and the top level of the list) are laid
out in columns of one width, as many as fit, each box directly under the
one above it in its column. **How wide a column is to be** is yours to say:
⋯ › *Column width…* opens a slider and a box for the number (300 pixels and
up; 500 until you change it), and the list follows as it is changed. The
page has as many columns as fit at that width, and they share the page's
own: so a column is the width asked for or wider, and a page narrower than
two of them has one. The width is remembered in the browser, for every
list. They run in reading order: down the first
column, then the next, so the first boxes are at the top left; the
arrangement that makes the container shortest is chosen. The items packed
straight into a container that has boxes too come after the boxes, where
there is room: under the shorter boxes, beside a taller one, when they fit
there; in a column of their own beside the boxes; or under them all, across
the whole width. A box that grows
(an entry added, notes typed) stays in its column; the columns are worked
out again when boxes come or go, the sort or filter changes, the window is
resized, or every container is opened or closed. On a phone it is one
column.

**Notes** (since 0.9.0) are on an entry's second line, and only on an entry
that has some: no row keeps a column for them, and the item's name has that
room. Where a row is one line (a wide box), the notes are a line under it;
where it is two (a narrower one), they follow the category and storage
location, which have the line to themselves otherwise; on a phone they have
a line of their own. To write notes on an entry without any, select it (a
click, or the arrow keys): a box for them appears on the row, after the
name, and what is typed there goes to its line when it is saved.

**Showing less.** The ⋯ menu hides each entry's category and storage
location, which makes an entry a single line (its notes take a second one
only when there are some).

**Where an item is stored**, in full: rest the pointer on an entry and its
places are listed under it, one to a line, whether the row has room for
them, cuts them short, or does not show them at all. A name the row cuts
short is given in full there too, and so is the item's warning. It goes when
the pointer moves on, and at a click or a key; it keeps away from the row's
own controls and from what has a tooltip of its own (the category, the
chips, the signs after a name).

**Printing** (the ⋯ menu, or the browser's own Print) prints the list as it
is on screen: the same boxes, with closed containers closed and the filter
applied. Each status chip is replaced by an empty box to tick; the status
colours are left out, and the controls with them. Paper is set small and
close: an entry is one line (its notes, in full, on a line under it when it
has some), the boxes of a container run in columns (two across the page
at the top level), in the same order as on screen, and a list of entries in
a wide box runs in columns. A top-level container is kept whole on one page
unless it is too big for one, and so is each container inside it.

Which containers and compartments are closed is remembered per list in the
browser; the sort, whether the category and storage location are shown, and
the width of the columns are remembered there for every list.

## Assumptions

Decisions made where spec.md leaves a question open. Each is small to change;
the place to change it is named.

1. **A list made from several lists is their union**: everything on any of
   them (spec.md said "intersection"; confirmed as a slip). Where the lists
   disagree, the one ticked first wins: it places the containers and supplies
   the compartment, unit and status of an entry they share (the same item in
   the same place with the same notes), which gets the larger quantity.
   Entries of an item in one place with different notes stay separate
   entries. Importing lists into one that exists follows the same rules
   with that list counted first, and leaves its entries as they are but for
   a quantity another list has more of. The copies of a container are the
   same copy across lists when their notes are the same: the "shirts" cube
   of two lists is one cube in the result, holding what both pack into it,
   and a "socks" cube stays another. (`internal/store/merge.go`.)
2. **A container can be on a list several times, each copy with its own
   contents** (0.8.0, at the owner's request; up to 0.7 it could be there
   once). `List_Contents.Container_ID` refers to `Items.ID` (as specified),
   which cannot say which of two backpacks a pair of socks is in, so an
   entry inside a container also names that container's own entry on the
   list: `List_Contents.Parent_ID` (migration 0010). `Container_ID` stays,
   and always agrees with it. The copies of a container must differ in
   their notes. The owner's words were "each copy holds its own, and note
   must differ"; that the notes must differ anywhere on the list, and not
   only between copies in one place, is this implementation's reading: it
   lets a copy be named by its item and notes ("Packing Cube (shirts)") in
   the Move menu, in messages, and when lists are combined. The store
   refuses a second copy with the same notes (or a second with none),
   moving an entry into itself, into its own contents or straight into
   another copy of its item, and only lets `Is_Container` change while that
   keeps every list sound: an item that a list has twice with the same
   notes cannot become a container until they differ.
   (`internal/store/contents.go`, `guardContainerFlag` in `ref.go`.)
3. **Only items flagged `Is_Container` can hold things.** "Any item can be a
   container" is taken to mean any item can be flagged as one (in the
   Library), not that the flag is ignored.
4. **A list made from other lists starts at the default status**, every
   entry of it. (Up to 0.8 the entries taken from a template kept the
   statuses the template gave them, after the spec's "serves as the default
   status if list is a template"; 0.9.0 has no templates to tell from other
   lists, assumption 35. An import leaves the statuses of what the list
   already has alone.) (`statusFor` in `merge.go`.)
5. **The default status is the one that was made first** (lowest ID): on a
   fresh install, In Storage Location. The schema has no "default" column and
   none was added. Three statuses are seeded (the spec's examples) so a new
   install works straight away; they can be renamed, re-keyed or deleted.
6. **Shortcuts are case-insensitive** and stored in lower case; any single
   visible character is allowed. With Shift, a letter shortcut also advances
   the selection (an addition, for packing down a list quickly).
7. **One view instead of a list and a treemap.** spec.md asks for an
   indented list plus a treemap; at your direction both are replaced by a
   single view that is both: containers as boxes within boxes (the treemap's
   nesting and colour-coding by status) with the items in each box as a list
   carrying all their fields. A box is as big as what is in it; there is
   nothing in the schema to weigh entries by. (`static/js/list/boxes.js`.)
8. **Arrow keys move by position**: to the nearest entry in that direction,
   since the page is two-dimensional. Space opens and closes a container.
9. **There is no manual ordering of entries**: the schema has no order
   column. Entries are sorted within their container, containers first, by
   the columns chosen in the Sort menu.
10. **Removing a container from a list** asks whether to remove what is inside
    it too or keep it (moving it up one level). Removing a plain entry is
    immediate, with an Undo.
11. **Deleting is refused while something is in use**: an item that is on a
    list or that other items are stored in, a category that has items, a
    status that entries have. Deleting a list deletes its entries and leaves
    the library alone. Deleting an item takes it out of the places it was
    stored in.
12. **Statuses live under Settings**; categories sit with the items on the
    Library page ("one page to manage this"), and so do the places things
    are stored in, which are items.
13. **A system user, database role and schema named `packrat`**, peer
    authentication over the local socket, a unix socket for the portal: the
    same arrangement as Squirrel. (Up to 0.2: a database of its own and
    port 8082.)
14. **No real-time sync between browsers.** A list is re-read when its tab
    regains focus, which covers packing on a phone and checking on a laptop.

15. **Compartments** (0.2.0). A compartment belongs to one container item
    and has a name unique within it; they are kept in the order they were
    made (there is no order column). Only an item flagged as a container can
    be given compartments. Moving an entry to another container takes it out
    of its compartment; deleting a compartment leaves what was in it in the
    container; deleting an item deletes its compartments (an item can only be
    deleted once it is on no list). A container's compartments are all shown
    on a list, empty ones included, so there is somewhere to add to.
16. **"Add item" always adds at the top level** (0.2.0); adding inside a
    container is the button on its heading.
17. **In the Library, Enter saves a new row and opens the next**, which
    starts with the last one's category and places; the tick
    button saves just the one. The same goes for the other editable tables.

18. **Statuses are ranked** (0.2.0) from the worst to the best, in a new
    `Rank` column; Settings shows them in that order with arrows to move one
    up or down, and a new status starts as the best. The rank is the order
    statuses are shown in everywhere (legend, menus, a container's chips) and
    what "sort by status" goes by. The upgrade ranks existing statuses Missing first,
    Packed last and anything else between, by name; check the order after
    upgrading if yours are named differently.
19. **A container's chips count what is directly inside it**, by status, and
    not the container's own status nor what is deeper. They are a summary on
    screen; nothing stored changes, and a container's own status is still
    only ever set by hand.
20. **A printed list has empty tick boxes**, whatever the entries' statuses:
    there is no status that means "done", and paper is for ticking off.
21. **Boxes are as tall as their contents**, in columns (a masonry, 0.4.0):
    the next box in a column starts right under the one above it. Boxes
    need about 400 pixels (a track; 250 on paper; 500 on screen since
    0.8.0, and since 1.0.0 whatever the reader sets: point 39). Since 0.5.0 a box much
    taller than the others beside it can have a column several tracks wide
    to itself, with what is in it in that many columns (its boxes and
    compartments, and its items flowing down one column of rows into the
    next, two rows to a column at least), while the others stack in the
    remaining tracks: a suitcase with one long compartment and four short
    ones has, five tracks wide, the short ones stacked in one track and the
    long one across four. Such a box is taken out of the reading order (the
    stacked boxes keep it), and the columns stand in the order of their first
    boxes; the page reads, and Tab goes, column by column, top to bottom. The
    arrangement is the one whose tallest column is within a little of the
    shortest possible and leaves the least room empty. It is kept while only
    a box's size changes (a row added, a status ticked, typing), so nothing
    jumps under the pointer, and worked out again when the boxes or the
    width change. A phone has one column. On paper the boxes run in CSS
    columns in reading order (put back just before printing, so the paper is
    the same from any screen and a wide box leaves no hole), and a list of
    items in columns as wide as fit (the screen's columns of rows give way);
    the screen's arrangement comes back after printing. Since 0.6.0 the
    items of a parent that has boxes too (a container's own items; at the
    top level, what is in no container) are not a row under all its boxes:
    they are placed with the columns, under the run of neighbouring columns
    that leaves the parent shortest (as wide as those, their rows in as many
    columns; the widest such run, then the leftmost), or in a last column of
    their own, whichever arrangement of boxes and items is shortest and
    leaves least empty. They stay where they are put while rows come and go,
    as the boxes do. They are last in reading order either way, and on paper
    they follow the boxes as before.
22. **Dragging is for a mouse.** On a touch screen the move menu does the
    same; entries are not reordered by dragging (there is no manual order).
    Since 0.8.0 the menu's button is only in the phone layout (a page up to
    760px wide), at the owner's request to take it off the rows: there it
    costs the name nothing, and it is the only way to move an entry by
    touch. A touch screen wider than that has no way to move an entry.

23. **The schema is backed up before every schema upgrade** (0.2.0), by
    the service itself with `pg_dump`, and the upgrade does not happen if the
    backup cannot be made (see Backup and restore). A brand-new schema is not
    backed up (there is nothing in it), and neither is a start that has
    nothing to migrate. The newest five dumps are kept (0.3.0; before, all
    of them).
24. **The icon is a rat.**
25. **Behind Burrow, and no users of its own** (0.3.0). The portal logs
    people in; Packrat asks it who is there to show the name in the title
    bar and, since 1.1.0, for that user's pinned lists and preferences
    (point 40). Nothing in the database says who made or changed what, and
    there is no API for programs.
26. **Storage locations are items** (0.4.0): containers, and an item can be
    stored in any number of them, or in none (which an item made before
    0.4.0 never was). Places made from the old storage locations are in a
    category of their own, "Storage Locations"; move them to another
    category as you like. A place's own places say where it is (a bin on a
    shelf); the Library offers, for an item, only the containers it would
    not make a circle with.
27. **An item is stored in a container once, in one of its compartments at
    most** (0.5.0): socks in the suitcase's mesh pocket, not in its mesh
    pocket and its main compartment too (as on a list, an entry is in one
    compartment). Deleting a compartment leaves what was stored in it stored
    in the container; renaming one is simply shown. The Library's "Stored
    in" list has no "All" (storing an item everywhere at once is never
    meant), but keeps "None".
28. **Category icons are Material Design Icons** (Pictogrammers' set, which
    takes in Google's Material Design icons), version 7.4.47, Apache License
    2.0, built into the binary (internal/icons: its 7,188 icons that are not
    deprecated, 774 kB gzipped; the licence is internal/icons/LICENSE).
    Nothing is fetched from anywhere: the picker searches the set on the
    server (`GET /api/icons`) and a category's row carries its icon's
    drawing. The colour is kept legible: drawn darker on a light page and
    lighter on a dark one (its hue kept), and plain dark grey on paper. A
    category with a colour and no icon gets a dot; with neither, nothing.
29. **An entry's notes tell it apart** (0.7.0, `UN_List_Contents`): an item
    can be in one place (a container, or the top level) on a list once for
    each of its notes: "wool" socks and "cotton" socks in the suitcase, or a
    pair with notes and a pair without. Notes are compared exactly as
    stored ("Wool" is not "wool"; empty notes are none), and the compartment
    does not count. For a container the notes do more: they tell its copies
    apart wherever on the list they are (assumption 2). On a list, the
    add-entry row still offers an item that is
    already in that place (marked "already here") and refuses it before
    sending only when the notes typed are that entry's; editing an entry's
    notes into another's there is refused and the old notes come back; the
    move menu and dragging only offer places where the item is not already
    with the same notes. Lists combined into a new one keep entries with
    different notes apart (assumption 1).

30. **A list is in one category or none** (0.7.0, `List_Categories`,
    `Lists.List_Category_ID`). The categories are flat (no category within
    a category), named uniquely, and shown by name; a list cannot be in two.
    They are the Lists page's only grouping (up to 0.8 they sat inside two
    groups, the ordinary lists and the templates: assumption 35), and while
    no list is in a category the page is one plain run of rows. Deleting a category
    leaves its lists in none (`ON DELETE SET NULL`) instead of being refused,
    since being in no category is an ordinary state for a list. A list made
    from other lists is in the category it is given, not its sources'; the
    New list dialog only starts with the source's category when opened from
    one list. (`internal/store/lists.go`, `static/js/listcats.js`,
    `static/js/pages/lists.js`.)

31. **Warnings and comments are plain text on the item and the list**
    (0.7.0, `Items.Warnings`, `Items.Comments`, `Lists.Comments`). A warning
    is one line of at most 255 characters and belongs to the item, not to an
    entry: it shows wherever the item is, on every list. "Bright red" is the
    item's name, not its row: the row's colour is its status's, which a
    warning must not hide. An item's comments hold up to 2000 characters and
    a list's 4000, line breaks kept; all three are trimmed and an empty one
    is stored as null. A list made from other lists, or importing them, does
    not take their comments. An entry's notes are a different thing (about
    the item on that list, and part of what tells entries apart).
    (`static/js/itemmarks.js`, `static/js/list/additem.js`,
    `static/js/pages/list.js`.)

32. **An item changed from a list is the library's item** (0.7.0). The
    dialog a list opens edits the item itself, so the change is on every
    list; there is no per-list copy of an item's name or category. The New
    item dialog on a list creates the item first and then the entry: if the
    list refuses the entry, the item is in the library all the same and
    stays picked in the add row. Nothing typed into the add row is thrown
    away while the entry is incomplete (0.8.0): a name left in the item box
    without picking stays there, and the tick then opens the New item dialog
    for a name the library has nothing like, or the choices for one it has.
    A new item starts with no category and no
    storage place wherever it is made (before 0.7.0 both started as the last
    item's), at the owner's request: a wrong guess that goes unnoticed is
    worse than a blank that has to be filled in.

33. **On a list's page a container is its entry** (0.8.0). What is open or
    closed, where the add-entry row is, and where a move or a drop goes are
    all kept by the container's entry, so two copies of a container open,
    close and fill separately. (Which containers were closed before 0.8.0 is
    not carried over: it was remembered by item.) The add-entry row offers a
    container the list already has, marked "already on this list", and
    refuses it before sending only when the notes typed are another copy's;
    it does not offer a container inside itself. The Move menu names a
    container with its notes when the list has several of it ("Daypack
    (hers)", "Daypack (no notes)"). The API still takes `container_id` (the
    item) for where an entry goes, as long as the list has that container
    once; with several it asks for `parent_id` (the entry).
    (`static/js/list/model.js`, `static/js/list/boxes.js`.)

34. **Notes are shown only where there are some** (0.9.0, at the owner's
    request: "move the Notes field to a 2nd line and only display it if it's
    populated", the room going to the item's name). An entry still needs a
    way to be given notes on the list, so the selected entry (and the one
    the cursor is in) has a box for them. That box takes its room from the
    end of the name's, or from beside the category in a two-line row, and
    never a line of its own (except on a phone, where a selected row grows
    for its buttons anyway): selecting an entry must not move anything, or
    a click on the next row's status would land somewhere else. For the
    same reason a row whose notes were just written or cleared changes
    height only after a click that is under way has ended. The add-entry
    row keeps its notes on its first line in a wide box, after the status:
    under the name they would be behind the list of items to pick from.
    (`static/css/list.css`, "a row"; `static/js/list/boxes.js`, afterClick.)

35. **A template is a list in a category** (0.9.0, at the owner's request:
    "do away with the Template field entirely; we can just make a 'Template'
    category that accomplishes the same thing"). `Lists.Is_Template` is
    gone, and with it the Template column and tick box, the "Templates"
    group of the Lists page, the chip on a template's page and the ⋯ menu's
    "Make it a template". Three things were decided here and not asked:
    - The upgrade puts every list that was flagged in a category named
      "Template" (made if there is none; one of that name in any case is
      used), **in place of the category it was in**: a list is in one
      category, and being a template was what the page grouped by first.
    - Entries taken from any list start at the default status when lists
      are combined or imported (assumption 4). Keeping a template's
      statuses needed the flag; a category's name is the owner's to choose
      and change, and does not switch behaviour on.
    - "New list from this one…" suggests "Copy of …" for every list (a
      template's copy used to start without a name).
    On the Lists page the lists of a category are set in one level from its
    name, so that the two are not taken for each other.
    (`internal/db/migrations/0011_templates_are_a_category.sql`,
    `static/js/listcats.js` listSections, `static/js/pages/lists.js`.)

36. **A list imported by reference is a linked list** (0.9.0, at the
    owner's request: "the contents of the imported list should track the
    source list, but their statuses should not. The source list should not
    be editable (other than status and notes) from within the list that
    imported it"). What was decided here and not asked:
    - **Nothing is copied.** `List_Links` says which list shows which, and
      a linked list's entries are read from it each time; what the linking
      list has of its own for them, a status and notes, is in
      `List_Link_Entries`, one row per entry that has been given either.
      An entry with no row has the default status and its own list's notes.
    - **A linked list is a box of its own**, not merged into the linking
      list's containers (as *Copy* merges): what is in it is the other
      list's, and has to be told apart from what is this list's to change.
    - **Notes**: one box. It shows the linking list's notes for the entry
      when it has some, and the entry's own otherwise; so a linked entry's
      own notes cannot be blanked on the linking list, only replaced.
    - **Links are followed through lists and flattened**: each list that
      can be reached is shown once, in its own box, and never the list
      itself, so a circle of links does no harm and is not refused. Only a
      direct link is unlinked from the list.
    - **Copies hand links on** (a new list from others, and *Copy*): they
      link what their sources link directly. The statuses and notes the
      source had for those entries are not carried over.
    - **Counts**: a list's entry count and status counts include the linked
      entries. An item's "on n lists" in the Library counts the lists it is
      an entry of, not the lists that show it through a link.
    - A status that only linked entries use is in use, and is not deleted.
    (`internal/store/links.go`, `static/js/importlists.js`,
    `static/js/list/boxes.js` linkedBox.)

37. **Lists have statuses of their own** (0.9.0, at the owner's request:
    "add statuses to lists also. These are distinct from item statuses;
    examples are 'In-Progress' and 'Final'. Allow colors and MD icons to be
    specified for these statuses"). What was decided here and not asked:
    - **A table of their own**, `List_Statuses` (a name, an icon, a
      colour), and `Lists.List_Status_ID`, null for none. Nothing is
      shared with `Statuses`: no shortcut, no rank, no default.
    - **None are made by the upgrade**: "In-Progress" and "Final" were
      examples, and are in the demo data only.
    - **A status is a label**: a "Final" list is changed like any other.
    - **Icon and colour are both optional**; a status without an icon is
      drawn with a dot. They are drawn as a pale, square-cornered tag, so
      as not to be taken for an entry's status, a solid pill.
    - **In the order made**, not by name: "In-Progress" is before "Final".
    - **A new list has none**: a copy, a list made from several, and an
      import do not take the status of the lists they come from.
    - Deleting one is never refused: its lists have none afterwards.
    (`internal/db/migrations/0013_list_statuses.sql`,
    `static/js/liststatus.js`.)

38. **A link has a place, can become a copy, and a list can be a
    container** (0.10.0, at the owner's request: "It needs to be possible
    to put a linked list inside a container in the linking list. Also add
    an option to convert the linked list into a copy. And for each list,
    add an option to assign a container as the list's top-level item. This
    avoids an extra level of nesting with linked lists such as first aid
    kits"). What was decided here and not asked:
    - **The place is the link's** (`List_Links.Parent_ID`,
      `Compartment_ID`): an entry of the linking list's own, a container.
      A linked list is not put inside another linked list's container,
      which is not this list's to change.
    - **A list reached through another is drawn where that list has it**,
      inside that list's box, instead of in a box of its own at the top
      level as in 0.9: otherwise a place given on one list would be lost
      on the lists that link it. Each list is still shown once, under the
      list that links it at the fewest links from this one.
    - **A link outlives its container.** Removing the container puts the
      link at the top level (or where the kept contents go).
    - **A copy keeps what the list had for the entries**: their status and
      notes on this list, not the linked list's. Clashes are settled as
      for an import by copy. It is not undone in one step.
    - **The list's container is one of its entries** (`Lists.
      Root_Content_ID`): a container at its top level, so that it has a
      quantity, a status and notes like anything else, on the list and
      where the list is linked. Nothing forces the rest of the list inside
      it: what is beside it is shown under a heading of its own. It is
      cleared when the entry is removed or moved into another container,
      and a copy of one list takes it over.
    (`internal/db/migrations/0014_link_places_and_list_container.sql`,
    `internal/store/links.go`, `static/js/list/model.js`,
    `static/js/list/boxes.js` linkBox.)

39. **Column width, where things are stored under the pointer, closing
    compartments, and a status button for a list without one** (1.0.0, at
    the owner's request: "Let the user specify column widths. They should
    still be adaptive, but with user-configurable 'target'. When the user
    mouses over an item in a list, display that item's storage location(s).
    Fix bug: there's no way to set a list's status from within the list if
    it doesn't already have one. Make compartments collapsible"). What was
    decided here and not asked:
    - **The columns are the columns of boxes**, the masonry's tracks (point
      21), not the fields of a row: those are sized by what they hold.
    - **The target is the narrowest a column gets beside another.** The
      page has as many columns as fit at the width asked for, and they
      share its own, as they always did at 500 pixels: a column is the
      target or up to twice as wide, never narrower. (Rounding to the
      nearest number of columns would come closer to the target on
      average, and give columns narrower than what was asked for, which a
      row's fields do not survive at the low end.) From 300 pixels, under
      which a row has no room for its fields, to 4000, which is one column
      on any screen; in tens.
    - **One width, per browser, for every list**: like the sort and
      whether the category and storage location are shown, and unlike what
      is closed, which is each list's. It goes by the window, not by the
      list. The Library's hierarchy keeps its 500 pixels: its rows are a
      line of two fields.
    - **Under ⋯, in a panel that leaves the list in view**, so that the
      width is chosen by looking at it; the title bar has no room for
      another control.
    - **What the pointer shows is a panel of the page's own**, not the
      browser's tooltip: every place on a line of its own, after a third
      of a second, for a mouse only. It is on the whole row but for its
      controls and what has a tooltip of its own; the row's name and
      storage location no longer carry one (the panel says both, the name
      only where the row cuts it short). An item stored nowhere says so.
      The Library's hierarchy has none: where a thing is drawn there is
      where it is stored.
    - **A list without a status has an empty tag**, where the tag would
      be. There always was a way (⋯ › *Status…*), which was not where
      anyone looked for it: on the Lists page the same list has a dash to
      click.
    - **A compartment is closed per copy of its container, per list**, as
      containers are (point 33), and only one that holds something has a
      caret. Closed compartments are remembered apart from closed
      containers, so *Collapse all* followed by opening one container
      shows its compartments as they were left; *Expand all* opens both.
      The selection leaves a compartment that closes for its container.
      There is no key for it: a compartment is not an entry, so the
      selection is never on one (the caret takes the focus and Enter). In
      the Library's hierarchy a compartment is closed wherever its
      container is drawn.
    (`static/js/list/boxes.js` COL_WIDTH, showTip, section;
    `static/js/list/model.js` compKey; `static/js/pages/list.js`
    openColWidth; `static/js/library/hierarchy.js`.)

40. **Owners, pinned lists and preferences are kept against Burrow's users**
    (1.1.0, at the owner's request: "Allow users to pin lists to the top;
    should be per-user", "Add owners to items (can be left blank)", and
    headings that stay at the top of the page, "toggleable per-user"). What
    was decided here and not asked:
    - **Any of Burrow's users can own an item**, the virtual ones ("Joint")
      included. An owner is a fact about the item, the same on every list,
      and gives no rights.
    - **Nothing here keeps a user from being deleted in the portal**: their
      items stay, with no owner; their pins and preferences go.
    - **Pins and preferences are in the database**, not in the browser as
      the sort and the column width are, so they follow the user from one
      device to another.
    - **Headings stay at the top until a user turns that off.**
    (`internal/db/migrations/0015_owners_pins_and_prefs.sql`,
    `internal/store/users.go`, `internal/api/me.go`.)

Not done, deliberately: reordering compartments, selecting several entries at
once, and importing from or exporting to files.

## Database

PostgreSQL 15 or later (Debian 13 ships 17). The schema is
[internal/db/migrations/0001_schema.sql](internal/db/migrations/0001_schema.sql),
table for table as in spec.md; `0002_seed.sql` adds the three starting
statuses; `0003_compartments.sql` adds compartments and `0004_status_rank.sql`
the statuses' rank (both 0.2.0); `0005_storage_items.sql` makes the storage
locations items (0.4.0, below); `0006_places_and_icons.sql` lets an item be
stored in a compartment and a category carry an icon and a colour (0.5.0,
below); `0007_notes_tell_entries_apart.sql` makes an entry's notes part of
`UN_List_Contents`, `0008_list_categories.sql` adds the categories lists
are grouped by and `0009_comments_and_warnings.sql` the comments of items
and lists and an item's warning (all 0.7.0, below);
`0010_container_copies.sql` puts each entry inside its container's own
entry, so that a container can be on a list more than once (0.8.0, below);
`0011_templates_are_a_category.sql` drops `Lists.Is_Template`,
`0012_list_links.sql` adds the tables for linked lists and
`0013_list_statuses.sql` the statuses of lists (all 0.9.0, below);
`0014_link_places_and_list_container.sql` gives a link a place on the list
that links it and a list a container of its own (0.10.0: three empty
columns, nothing there is changes); `0015_owners_pins_and_prefs.sql` gives
an item an owner and adds the tables for each user's pinned lists and
preferences (1.1.0, below).
Migrations are applied on start, each in
its own transaction, and recorded in `Schema_Migrations`. A released
migration is never edited: schema changes are new files.

**Upgrading to 0.4.0** runs `0005_storage_items.sql` once, on the first
start (after the usual dump of the schema, see Backup and restore). For
every storage location: if an item has its name (in any mix of upper and
lower case; the one written the same way first, then the oldest), that item
becomes the place and is marked a container; otherwise a new container item
of that name is made, in the category "Storage Locations" (made if there is
none of that name). A location nothing was kept in becomes an item all the
same. Then every item is stored in the item its location became (an item
that became its own location is stored nowhere, and so are items that the
names would put in a circle: an item "Bin" kept in "Garage" while an item
"Garage" is kept in "Bin"), and
`Items.Storage_Location_ID`, its index and `Storage_Locations` go. Lists,
entries, statuses and the other items' names, categories and container flags
do not change. The way back is the dump: 0.3 cannot read the new schema.

**Upgrading to 0.5.0** runs `0006_places_and_icons.sql`: it adds
`Item_Storage.Compartment_ID` (empty: every item stays stored in the whole
of each container it was in) and `Item_Categories.Icon` and `.Color` (empty:
no category has an icon until one is chosen). No row is changed. The way
back is the dump, as for every upgrade.

**Upgrading to 0.7.0** runs `0007_notes_tell_entries_apart.sql`: it puts
`Notes` into `UN_List_Contents`, so an item can be in one place on a list
more than once with different notes. No row is changed (every entry already
there is unique without the notes, so it is with them). Then
`0008_list_categories.sql` adds the table `List_Categories` (empty) and the
column `Lists.List_Category_ID` (empty: every list starts in no category).
No list is changed otherwise. `0009_comments_and_warnings.sql` adds the
columns `Items.Comments`, `Items.Warnings` and `Lists.Comments`, all empty.
The way back is the dump, as for every upgrade.

**Upgrading to 0.8.0** runs `0010_container_copies.sql`: it adds
`List_Contents.Parent_ID` and fills it in for every entry that is inside a
container, with the entry of that container on the same list (there was
exactly one, by the rule 0.7 kept). `UN_List_Contents` then counts the
parent entry in place of the container's item. No entry is added, removed
or moved, and every list looks as it did. (An entry naming a container that
its list does not have, which no release allowed, would be put at the top
level.) The way back is the dump, as for every upgrade.

**Upgrading to 0.9.0** runs `0011_templates_are_a_category.sql`: if any
list is flagged as a template, it makes a list category named "Template"
(or uses the one there is, whatever its case), puts every flagged list in
it, and drops `Lists.Is_Template`. A flagged list that was in another
category is moved out of it: note those down first if it matters. No list
and no entry is added or removed. It also runs `0012_list_links.sql`,
which adds two empty tables (`List_Links`, `List_Link_Entries`), and
`0013_list_statuses.sql`, which adds an empty table (`List_Statuses`) and
an empty column (`Lists.List_Status_ID`); neither changes anything there
is. The way back is the dump, as for every upgrade.

**Upgrading to 1.1.0** runs `0015_owners_pins_and_prefs.sql`: it adds the
column `Items.Owner_ID` (empty: no item has an owner) and two empty tables,
`List_Pins` and `User_Prefs`. No row is changed. The three are the first of
Packrat's to have foreign keys to Burrow's users, which every app's role may
make. The way back is the dump, as for every upgrade.

Since 0.3.0 the tables are the schema `packrat` of Burrow's database
(`burrow`) rather than a database of their own; the tables themselves did
not change (no migration came with the move). The service's search path is
`packrat, core`: its own tables first, then Burrow's users (`Core.Users`,
read to say who is asking and whose an item is). `Items.Owner_ID`,
`List_Pins.User_ID` and `User_Prefs.User_ID` refer to them; Packrat never
changes them.
`sudo -u packrat psql burrow` sees what the service sees.

Identifiers are not double-quoted, so PostgreSQL folds them to lower case:
`SELECT Name FROM Items` and `select name from items` are the same query.

### Departures from spec.md

Corrections of what look like slips (marked `[~]` in the schema):

| Where | spec.md | Here | Why |
|---|---|---|---|
| `List_Contents.Container_ID` | `smallint` | `int` | It refers to `Items.ID`, which is `serial` (int). |
| `List_Contents` primary key and unique constraint | named `PK_Items`, `UN_Items` | `PK_List_Contents`, `UN_List_Contents` | The names are already taken by `Items`; PostgreSQL would refuse the table. |
| `FK_List_Contents_Status_ID` | references `Status.ID` | references `Statuses (ID)` | The table is `Statuses`. |
| `UN_List_Contents` | `UNIQUE (List_ID, Container_ID, Item_ID)` | `UNIQUE NULLS NOT DISTINCT (List_ID, Parent_ID, Item_ID, Notes)` | NULLS NOT DISTINCT: otherwise the rule would not hold at the top level, where `Parent_ID` is null (nulls count as distinct by default), nor for entries without notes. `Notes` since 0.7.0 (migration 0007, at the owner's request): the same item can be in one place more than once while the entries' notes differ, compared exactly as stored (two with the same notes, or both with none, still clash). The compartment is not part of the key. `Parent_ID` in place of `Container_ID` since 0.8.0 (migration 0010): the place is one copy of the container, not the container's item, so two copies can each hold the same thing (assumption 2). That the copies of a container differ in their notes list-wide is the store's rule, not this constraint's. |

Additions (marked `[+]`):

| What | Why |
|---|---|
| `CK_Statuses_Color`: six lower-case hex digits | So a colour is always drawable. Stored without the `#`, as specified; the API speaks `#rrggbb`. |
| `CK_Statuses_Shortcut`: one visible character, lower case | See assumption 6. |
| `CK_List_Contents_Quantity`: `Quantity > 0` | A quantity of nothing is not an entry. |
| `CK_List_Contents_Container`: `Container_ID <> Item_ID` | Nothing is inside itself, nor straight inside another copy of itself. |
| `List_Contents.Parent_ID` (nullable, indexed), `UN_List_Contents_Entry (ID, List_ID, Item_ID)`, `FK_List_Contents_Parent_ID` (`Parent_ID`, `List_ID`, `Container_ID`) → `List_Contents (ID, List_ID, Item_ID)`, `CK_List_Contents_Parent`: `Parent_ID` and `Container_ID` are null together | 0.8.0 (migration 0010, at the owner's request): the entry of the container an entry is inside, so that a container can be on a list more than once with each copy holding its own things. The three-column foreign key makes the parent an entry of the same list whose item is the entry's `Container_ID`, which therefore still means what spec.md says. See assumption 2. |
| Indexes on the foreign-key columns | So "is this in use?" checks and joins do not scan. |
| `Schema_Migrations` table | Records which migrations have been applied. |
| `Items.Owner_ID` (nullable, → Burrow's `Users`, `ON DELETE SET NULL`, indexed) | 1.1.0 (migration 0015, at the owner's request): whose an item is. Assumption 40. |
| `List_Pins` (`User_ID` → Burrow's `Users`, `List_ID` → `Lists`, both `ON DELETE CASCADE`; the two are the primary key) and `User_Prefs` (`User_ID`, the primary key, → `Users`, `ON DELETE CASCADE`; `Sticky_Headings`, default true) | 1.1.0 (migration 0015, at the owner's request): the lists each user keeps at the top, and their preferences; a user without a row has the defaults. Assumption 40. |
| `List_Links.Parent_ID` (→ `List_Contents`), `List_Links.Compartment_ID` (→ `Compartments`) and `Lists.Root_Content_ID` (→ `List_Contents`, `ON DELETE SET NULL`), all nullable | 0.10.0 (migration 0014, at the owner's request): where on the linking list a linked list is shown, and the container a list is the contents of. Assumption 38. |
| `List_Statuses` (`ID`, `Name`; unique; `Icon`, `Color`, both nullable and checked as on `Item_Categories`) and `Lists.List_Status_ID` (→ `List_Statuses`, `ON DELETE SET NULL`) | 0.9.0 (migration 0013, at the owner's request): how far along a list is, apart from the statuses of its entries. Assumption 37. |
| `List_Links` (`List_ID`, `Source_List_ID`; both → `Lists`, `ON DELETE CASCADE`) and `List_Link_Entries` (`List_ID` → `Lists`, `Content_ID` → `List_Contents`, both `ON DELETE CASCADE`; `Status_ID` → `Statuses`, `Notes`, both nullable) | 0.9.0 (migration 0012, at the owner's request): a list imported by reference, and the status and notes each of its entries has on the list that links it. Assumption 36. |
| `List_Categories` (`ID`, `Name`; unique) and `Lists.List_Category_ID` (nullable, → `List_Categories`, `ON DELETE SET NULL`, indexed) | 0.7.0 (migration 0008, at the owner's request): the categories the Lists page groups lists by. A list is in one or in none; deleting a category leaves its lists in none. See assumption 30. |
| `Items.Comments` (varchar(2000)), `Items.Warnings` (varchar(255)) and `Lists.Comments` (varchar(4000)), all nullable | 0.7.0 (migration 0009, at the owner's request): free text about an item or a list, and something to be careful of wherever an item goes. See assumption 31. |
| `Statuses.Rank` (smallint, unique, deferrable) | 0.2.0: orders the statuses from the worst (1) to the best: the order they are shown and sorted in. |
| `Compartments` (`ID`, `Item_ID` → `Items`, `Name`; unique per item) and `List_Contents.Compartment_ID` | 0.2.0: a container's compartments, and which one an entry is in (optional). `UN_List_Contents` does not include it. A two-column foreign key (`Compartment_ID`, `Container_ID`) → `Compartments (ID, Item_ID)` makes sure the compartment is one of the entry's container, and a CHECK that a compartment needs a container. |
| `Item_Storage.Compartment_ID` | 0.5.0: the compartment of the container an item is stored in, or null for the container as a whole. `FK_Item_Storage_Compartment_ID` (`Compartment_ID`, `Container_ID`) → `Compartments (ID, Item_ID)`, `ON DELETE SET NULL (Compartment_ID)`: the compartment is one of that container's, and deleting it leaves the item stored in the container; `IX_Item_Storage_Compartment_ID`. The primary key is unchanged, so an item is in a container once, in one compartment at most. |
| `Item_Categories.Icon` (varchar(64)) and `.Color` (char(6)), both nullable | 0.5.0: a category's icon (a Material Design Icons name; `CK_Item_Categories_Icon` holds it to the form, the service to the set built in) and its colour (`CK_Item_Categories_Color`: six lower-case hex digits, as for statuses). |
| `Item_Storage` (`Item_ID`, `Container_ID`, `Is_Container`) in place of `Storage_Locations` and `Items.Storage_Location_ID` | 0.4.0: where each item is stored, many to many. `PK_Item_Storage (Item_ID, Container_ID)`; `FK_Item_Storage_Item_ID` → `Items` (`ON DELETE CASCADE`: an item's places go with it); `FK_Item_Storage_Container_ID` (`Container_ID`, `Is_Container`) → `Items (ID, Is_Container)` (through the new `UN_Items_Container`) with `CK_Item_Storage_Is_Container` (always true), so a place is a container and cannot stop being one, nor be deleted, while something is stored in it; `CK_Item_Storage_Container`: nothing is stored in itself; `IX_Item_Storage_Container_ID`. |

Removals (marked `[-]`):

| What | Why |
|---|---|
| `Lists.Is_Template` | 0.9.0 (migration 0011, at the owner's request): a template is a list in a category (`List_Categories`), so the flag said nothing the category does not. The lists that had it are put in a category named "Template". Assumption 35. |

The rules of assumption 2 span rows and tables, so they are enforced by the
store rather than by constraints; anything that writes to `List_Contents`
directly must keep them itself. So is "no circles" among the places things
are stored in (internal/store/storage.go, which locks `Item_Storage` while
it checks).

## Development

Needs Go 1.26+, a local PostgreSQL, and Node.js for the browser tests.

```bash
make build         # ./packrat
make test          # go vet + go test (database tests need PACKRAT_TEST_DATABASE_URL)
make e2e           # Playwright (needs PACKRAT_E2E_DATABASE_URL, a scratch database named *_e2e)
make demo          # wipe the dev database and load made-up data (scripts/demo-data.sql)
make run           # serve http://127.0.0.1:8082 from the dev database as the demo user Alex, UI straight from static/
make rehearse      # the installers, as root in a throwaway namespace (see below)
```

No portal is needed to develop or test. `make run` gives Packrat a port of
its own instead of the socket and starts it with `-dev-user Alex`
(`make run DEV_USER=Jordan` for someone else): every request is then that
user's, and nobody logs in. The title bar's Burrow menu says that Burrow is
not running there. The browser tests run the same way, over plain HTTP, and
once more behind a small proxy at `/packrat/`, as the portal mounts it
(`e2e/prefix-proxy.js`, `prefix.spec.js`). Every spec runs in Chromium and
again in Firefox (`npx playwright test --project=firefox` for one browser
alone; `npx playwright install chromium firefox` once).

Scratch databases:

```bash
sudo -u postgres createuser --createdb $USER
createdb packrat_dev && createdb packrat_test && createdb packrat_e2e
export PACKRAT_TEST_DATABASE_URL='postgres:///packrat_test?host=/var/run/postgresql'
export PACKRAT_E2E_DATABASE_URL='postgres:///packrat_e2e?host=/var/run/postgresql'
```

Each is laid out as the server's database is, with both schemas: the devtool
makes `core` with Burrow's own migrations (the users) and `packrat` with
Packrat's, and the tests work in a throwaway pair of schemas of the same
shape. Here one role owns both, so the demo data can put its users (Alex and
Jordan) straight into Core, which on a server only the portal can.

Burrow's library and shared front end come in as a Go module
(`github.com/lopezec007/burrow`, at the version `go.mod` pins). To build
against a checkout of Burrow beside this one instead, when working on both,
run `go work init . ../burrow` (git ignores `go.work`).

**Rehearsing the installers.** `deploy/rehearse.sh` (`make rehearse`) runs
everything `deploy/` does to a server, as root, without being root and
without touching this machine: Burrow's `deploy/rehearse/rehearse.sh` (from
the checkout beside this one) gives it a private namespace with scratch
`/etc`, `/usr/local`, `/var/lib` and `/run`, a PostgreSQL of its own and
stand-ins for systemd and apt. In it, Packrat 0.2 is installed from the tag
`v0.2.0` with its own installer and given data, Burrow is installed, and
then this working tree's `deploy/install.sh` moves the one behind the other;
each step is followed by checks (every row arrived, the old database is
byte for byte what it was, Packrat answers through the portal to a session
and to nobody else, the old port is closed, a second run changes nothing,
the way back works, `uninstall.sh --purge` leaves nothing). Three variants:
0.2 as installed, 0.2 with its `packrat.env` edited, and 0.1, whose older
schema makes the new service dump and migrate as itself. Run it before
changing anything in `deploy/`.

The UI is plain ES modules and CSS, with no build step and no dependencies;
the binary embeds `static/`, and serves Burrow's shared front end beside it
under `_ui/`: the theme, the title bar and router (`shell.js`), the widgets
and the editable tables. Every address in the UI is relative, so the same
page works at `/` on a port of its own and under `/packrat/` behind the
portal.

```
main.go                    flags, embedded UI, the listener (a unix socket behind the portal, or a port in development)
internal/db/               Packrat's migrations (migrations/*.sql), over Burrow's db package
                           (connection pool, migration runner, pre-migration backup)
internal/store/            data access
    ref.go                 categories (of items, of lists), statuses, items, compartments (one generic implementation)
    storage.go             where items are stored (items.stored_in, items.places): containers and their compartments, no circles
    lists.go               lists: create (empty or from other lists), import other lists, rename, delete
    contents.go            a list's entries, and the rules that keep them a tree
    merge.go               combining lists into a new one, or into one that exists: their union (pure functions)
internal/api/              JSON handlers over the store; who is asking comes from the portal (api.go, me.go)
internal/icons/            the category icons: Material Design Icons 7.4.47 (mdi.txt.gz, from scripts/mdi-import.py; LICENSE)
internal/testdb/           a throwaway pair of schemas per test
cmd/devtool/               reset / load demo data into a scratch database
deploy/                    install.sh, uninstall.sh, the systemd unit, the env example, the portal's registry
                           entry and icon, migrate-to-burrow.sh (0.2 -> 0.3), rehearse.sh
static/                    the UI's own files (embedded); the shared front end is Burrow's, served under _ui/
    js/app.js              what Packrat's pages are, handed to Burrow's shell (startApp)
    js/api.js              the JSON API, on Burrow's fetch wrapper
    js/state.js            the library and statuses, cached and kept current (Burrow's refdata.js)
    js/util.js, widgets.js, refedit.js, icons.js
                           Burrow's modules passed on, with what is Packrat's own added
    js/status.js           status chips and bars
    js/newlist.js          the New list dialog, and the picker of lists to draw from
    js/importlists.js      the Import lists dialog
    js/listcats.js         the categories lists are grouped by: the picker, and the dialog that manages them
    js/itemmarks.js        the signs after an item's name for its warning and its comments
    js/pages/              lists.js, list.js (the list page's controller), library.js, settings.js
    js/list/model.js       entries -> tree (by container and compartment), filtering
    js/list/sort.js        the multi-column sort, its menu and sortable headers (a list's and the Library's)
    js/compartments.js     the editor for a container's compartments, and the box for a new one's
    js/places.js           the "Stored in" picker (the containers, each with its compartments)
    js/caticons.js         the picker of a category's icon (a searchable grid)
    js/list/boxes.js       the view of a list: boxes within boxes, movement by position
    js/list/masonry.js     the boxes of each container in columns, a much taller one across several, its items where there is room
    js/library/hierarchy.js  the Library as a hierarchy: where everything is kept, drawn as a list is
    css/                   app.css (status chips), lists.css, list.css (the boxes; print), config.css, library.css (the hierarchy)
e2e/                       Playwright tests; prefix-proxy.js stands in for the portal
```
