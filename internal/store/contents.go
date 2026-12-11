package store

// What is on a list: adding, moving, editing and removing List_Contents rows.
//
// A row puts an item on a list inside a container, and says which by the
// container's own row on that list (List_Contents.Parent_ID); Container_ID,
// the container's item as spec.md has it, goes with it (the database holds
// the two together). For the rows to describe a tree, every function here
// keeps three rules, checked inside the transaction that makes the change
// (the list's row in Lists is locked first, so two changes to one list cannot
// interleave):
//
//  1. A row's parent is a row of the same list whose item is flagged
//     Is_Container.
//  2. A container can be on a list several times (two packing cubes), each
//     copy holding its own things, but the copies are told apart by their
//     notes: no two rows of one container on a list have the same notes,
//     wherever on the list they are. So "the packing cube with the notes
//     'wool'" means one place on a list.
//  3. Containers do not hold one another in a circle, and a container is
//     not put inside a copy of itself.
//
// And the rule behind UN_List_Contents, checked first so as to say what is
// wrong: anything that is not a container is in one place (inside one row, or
// at the top level) once for each of its notes. Wool socks and cotton socks
// can both be in the suitcase, or socks with notes and socks without; two
// entries of socks there with the same notes, or both with none, cannot. The
// compartment does not tell entries apart.
//
// A row can also say which compartment of its container it is in
// (Compartment_ID, optional). The compartment must be one of that container's
// item; the database enforces that with a two-column foreign key, and the
// functions here check it first so as to say what is wrong.
//
// Items.Is_Container can only change while that keeps the rules (ref.go
// guardContainerFlag).

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

const (
	maxQuantity = 2147483647
	maxUnit     = 127
	maxNotes    = 255
)

// lockList takes the list's row lock, which serialises changes to its contents.
func lockList(ctx context.Context, tx pgx.Tx, id int64) error {
	if !fitsSmallint(id) {
		return ErrNotFound
	}
	var one int
	err := tx.QueryRow(ctx, `SELECT 1 FROM Lists WHERE ID = $1 FOR UPDATE`, id).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func statusExists(ctx context.Context, q querier, id int64) error {
	if !fitsSmallint(id) {
		return Invalid("status_id: there is no status %d", id)
	}
	var one int
	err := q.QueryRow(ctx, `SELECT 1 FROM Statuses WHERE ID = $1`, id).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return Invalid("status_id: there is no status %d", id)
	}
	return err
}

// itemInfo reads an item's name and container flag, holding the flag still
// until the transaction ends (see guardContainerFlag).
func itemInfo(ctx context.Context, tx pgx.Tx, id int64, field string) (name string, isContainer bool, err error) {
	if !fitsInt(id) {
		return "", false, Invalid("%s: there is no item %d", field, id)
	}
	err = tx.QueryRow(ctx, `SELECT Name, Is_Container FROM Items WHERE ID = $1 FOR SHARE`, id).Scan(&name, &isContainer)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, Invalid("%s: there is no item %d", field, id)
	}
	return name, isContainer, err
}

// spot is where a row is, or is to go: inside a container's row, or at the
// top level (parent and container nil).
type spot struct {
	parent    *int64 // the container's row
	container *int64 // its item
	label     string // the container as messages name it: "Bag", or "Bag" (wool) for a copy with notes
}

// copyLabel names a row in messages: the item's name, with the row's notes
// when it has some (which is what tells the copies of a container apart).
func copyLabel(name string, notes *string) string {
	if notes == nil {
		return fmt.Sprintf("%q", name)
	}
	return fmt.Sprintf("%q (%s)", name, *notes)
}

// resolveSpot works out the place a request names with parent_id (a row of
// the list) and container_id (an item), and verifies rule 1 for it. Either
// alone will do; container_id alone has to name a container that is on the
// list once (which copy would it be otherwise?). Both nil is the top level.
func resolveSpot(ctx context.Context, tx pgx.Tx, listID int64, parentID, containerID *int64) (spot, error) {
	if parentID == nil && containerID == nil {
		return spot{}, nil
	}
	var sp spot
	var notes *string
	if parentID != nil {
		var item int64
		err := pgx.ErrNoRows
		if fitsInt(*parentID) {
			err = tx.QueryRow(ctx, `SELECT Item_ID, Notes FROM List_Contents WHERE ID = $1 AND List_ID = $2`, *parentID, listID).Scan(&item, &notes)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return spot{}, Invalid("parent_id: there is no entry %d on this list", *parentID)
		}
		if err != nil {
			return spot{}, err
		}
		if containerID != nil && *containerID != item {
			return spot{}, Invalid("parent_id and container_id name different containers: send one of them")
		}
		sp.parent, sp.container = parentID, &item
	} else {
		sp.container = containerID
	}
	name, is, err := itemInfo(ctx, tx, *sp.container, "container_id")
	if err != nil {
		return spot{}, err
	}
	if !is {
		return spot{}, Invalid("%q is not a container: mark it as one in the Library first", name)
	}
	if sp.parent == nil {
		rows, err := tx.Query(ctx, `SELECT ID, Notes FROM List_Contents WHERE List_ID = $1 AND Item_ID = $2 ORDER BY ID LIMIT 2`, listID, *sp.container)
		if err != nil {
			return spot{}, err
		}
		defer rows.Close()
		n := 0
		for ; rows.Next(); n++ {
			var id int64
			var nt *string
			if err := rows.Scan(&id, &nt); err != nil {
				return spot{}, err
			}
			if n == 0 {
				sp.parent, notes = &id, nt
			}
		}
		if err := rows.Err(); err != nil {
			return spot{}, err
		}
		switch n {
		case 0:
			return spot{}, Invalid("%q is not on this list, so nothing can be put inside it here", name)
		case 1:
		default:
			return spot{}, Invalid("%q is on this list more than once: say which one with parent_id (the entry's id)", name)
		}
	}
	sp.label = copyLabel(name, notes)
	return sp, nil
}

// spotOf is the place a row is in now.
func spotOf(ctx context.Context, tx pgx.Tx, c Content) (spot, error) {
	if c.ParentID == nil {
		return spot{}, nil
	}
	var name string
	var notes *string
	err := tx.QueryRow(ctx, `SELECT i.Name, p.Notes FROM List_Contents p JOIN Items i ON i.ID = p.Item_ID WHERE p.ID = $1`, *c.ParentID).Scan(&name, &notes)
	if err != nil {
		return spot{}, err
	}
	return spot{parent: c.ParentID, container: c.ContainerID, label: copyLabel(name, notes)}, nil
}

// checkFree refuses a row that would be the same as another: with a message
// a person can act on, ahead of UN_List_Contents and of rule 2. notes are
// the notes the row is to have (nil = none); except is the row being moved
// or edited, or 0.
//
// A container is the same as another row of its item anywhere on the list
// with the same notes (rule 2); anything else, as another row of its item in
// the same place with the same notes.
func checkFree(ctx context.Context, tx pgx.Tx, listID int64, to spot, itemID int64, isContainer bool, notes *string, except int64, itemName string) error {
	var one int
	var err error
	if isContainer {
		err = tx.QueryRow(ctx, `
			SELECT 1 FROM List_Contents
			WHERE List_ID = $1 AND Item_ID = $2 AND Notes IS NOT DISTINCT FROM $3 AND ID <> $4 LIMIT 1`,
			listID, itemID, notes, except).Scan(&one)
	} else {
		err = tx.QueryRow(ctx, `
			SELECT 1 FROM List_Contents
			WHERE List_ID = $1 AND Parent_ID IS NOT DISTINCT FROM $2 AND Item_ID = $3
			  AND Notes IS NOT DISTINCT FROM $4 AND ID <> $5`,
			listID, to.parent, itemID, notes, except).Scan(&one)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if isContainer {
		if notes == nil {
			return Conflict("%q is a container and is already on this list with no notes: give this one notes to tell the two apart", itemName)
		}
		return Conflict("%q is a container and is already on this list with the same notes: give this one different notes to tell the two apart", itemName)
	}
	where := "at the top level of this list"
	if to.parent != nil {
		where = fmt.Sprintf("in %s on this list", to.label)
	}
	if notes == nil {
		return Conflict("%q is already %s with no notes: change its quantity instead, or give this one notes", itemName, where)
	}
	return Conflict("%q is already %s with the same notes: change its quantity instead, or give this one different notes", itemName, where)
}

// optionalText reads a nullable text field: "" and null both store null.
func optionalText(f Fields, key string, max int) (val *string, ok bool, err error) {
	s, ok, err := f.String(key)
	if err != nil || !ok {
		return nil, ok, err
	}
	if s == "" {
		return nil, true, nil
	}
	if len([]rune(s)) > max {
		return nil, true, Invalid("%s is too long (at most %d characters)", key, max)
	}
	return &s, true, nil
}

func quantityField(f Fields) (val int64, ok bool, err error) {
	v, isNull, ok, err := f.Int("quantity")
	if err != nil || !ok {
		return 0, ok, err
	}
	if isNull || v < 1 || v > maxQuantity {
		return 0, true, Invalid("quantity must be a whole number from 1 up")
	}
	return v, true, nil
}

// idField reads an optional id: sent says whether the field was there at all,
// and val is nil when it was not or was null.
func idField(f Fields, key string) (val *int64, sent bool, err error) {
	v, isNull, ok, err := f.Int(key)
	if err != nil || !ok || isNull {
		return nil, ok, err
	}
	return &v, true, nil
}

// AddContent puts an item on a list. Fields: item_id (required); where it
// goes: parent_id (the entry of the container to put it in) or container_id
// (that container's item, when the list has it once), both absent or null =
// the top level; compartment_id (a compartment of that container; absent or
// null = none), quantity (default 1), unit, status_id (default: the first
// status) and notes.
func (s *Store) AddContent(ctx context.Context, listID int64, f Fields) (*Content, error) {
	if err := f.only("a list entry", "item_id", "parent_id", "container_id", "compartment_id", "quantity", "unit", "status_id", "notes"); err != nil {
		return nil, err
	}
	itemID, isNull, ok, err := f.Int("item_id")
	if err != nil {
		return nil, err
	}
	if !ok || isNull {
		return nil, Invalid("item_id is required")
	}
	parent, _, err := idField(f, "parent_id")
	if err != nil {
		return nil, err
	}
	container, _, err := idField(f, "container_id")
	if err != nil {
		return nil, err
	}
	compartment, _, err := idField(f, "compartment_id")
	if err != nil {
		return nil, err
	}
	quantity := int64(1)
	if v, ok, err := quantityField(f); err != nil {
		return nil, err
	} else if ok {
		quantity = v
	}
	unit, _, err := optionalText(f, "unit", maxUnit)
	if err != nil {
		return nil, err
	}
	notes, _, err := optionalText(f, "notes", maxNotes)
	if err != nil {
		return nil, err
	}
	statusID, statusNull, statusSent, err := f.Int("status_id")
	if err != nil {
		return nil, err
	}

	var out Content
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockList(ctx, tx, listID); err != nil {
			return err
		}
		itemName, isContainer, err := itemInfo(ctx, tx, itemID, "item_id")
		if err != nil {
			return err
		}
		if container != nil && *container == itemID {
			return Invalid("%q cannot be put inside itself", itemName)
		}
		to, err := resolveSpot(ctx, tx, listID, parent, container)
		if err != nil {
			return err
		}
		if to.container != nil && *to.container == itemID {
			return Invalid("%q cannot be put inside itself", itemName)
		}
		// (A new row has nothing inside it, so it cannot close a circle.)
		if err := checkFree(ctx, tx, listID, to, itemID, isContainer, notes, 0, itemName); err != nil {
			return err
		}
		if err := checkCompartment(ctx, tx, compartment, to); err != nil {
			return err
		}
		if !statusSent || statusNull {
			if statusID, err = defaultStatusID(ctx, tx); err != nil {
				return err
			}
		} else if err := statusExists(ctx, tx, statusID); err != nil {
			return err
		}
		out, err = scanContent(tx.QueryRow(ctx, `
			INSERT INTO List_Contents (List_ID, Parent_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Unit, Status_ID, Notes)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING `+contentCols,
			listID, to.parent, to.container, compartment, itemID, quantity, unit, statusID, notes))
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "list entry")
	}
	return &out, nil
}

// lockContent finds a row and locks its list. (The list is read first,
// unlocked, then locked, then the row is read again under the lock.)
func lockContent(ctx context.Context, tx pgx.Tx, id int64) (Content, error) {
	if !fitsInt(id) {
		return Content{}, ErrNotFound
	}
	var listID int64
	err := tx.QueryRow(ctx, `SELECT List_ID FROM List_Contents WHERE ID = $1`, id).Scan(&listID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Content{}, ErrNotFound
	}
	if err != nil {
		return Content{}, err
	}
	if err := lockList(ctx, tx, listID); err != nil {
		return Content{}, err
	}
	c, err := scanContent(tx.QueryRow(ctx, `SELECT `+contentCols+` FROM List_Contents WHERE ID = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Content{}, ErrNotFound
	}
	return c, err
}

// UpdateContent changes a row. Fields: where it is, as for AddContent
// (parent_id or container_id; null = top level; a container takes what is
// inside it along), compartment_id (a compartment of the container the row
// is, or is being put, in; null = none), quantity, unit, status_id and notes.
// Moving a row to another container takes it out of its compartment unless
// one of the new container's is given. The item itself cannot be changed:
// remove the row and add another. A row whose notes change, or that moves,
// must not end up the same as another row (checkFree): what is checked is
// where it ends up, with the notes it ends up with.
func (s *Store) UpdateContent(ctx context.Context, id int64, f Fields) (*Content, error) {
	if err := f.only("a list entry", "parent_id", "container_id", "compartment_id", "quantity", "unit", "status_id", "notes"); err != nil {
		return nil, err
	}
	var out Content
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := lockContent(ctx, tx, id)
		if err != nil {
			return err
		}
		parent, parentSent, err := idField(f, "parent_id")
		if err != nil {
			return err
		}
		container, containerSent, err := idField(f, "container_id")
		if err != nil {
			return err
		}
		compartment, compartmentSent, err := idField(f, "compartment_id")
		if err != nil {
			return err
		}
		notes, notesSent, err := optionalText(f, "notes", maxNotes)
		if err != nil {
			return err
		}
		if !notesSent {
			notes = cur.Notes
		}
		if parentSent && containerSent && (parent == nil) != (container == nil) {
			return Invalid("parent_id and container_id name different places: send one of them")
		}
		if parentSent || containerSent || compartmentSent || !sameText(notes, cur.Notes) {
			itemName, isContainer, err := itemInfo(ctx, tx, cur.ItemID, "item_id")
			if err != nil {
				return err
			}
			// Where the row ends up: the place asked for, else where it is.
			var to spot
			if parentSent || containerSent {
				to, err = resolveSpot(ctx, tx, cur.ListID, parent, container)
			} else {
				to, err = spotOf(ctx, tx, cur)
			}
			if err != nil {
				return err
			}
			moved := !sameID(to.parent, cur.ParentID)
			if moved && to.parent != nil {
				if err := checkNoCircle(ctx, tx, cur, to, itemName); err != nil {
					return err
				}
			}
			// A container is told from its other copies by its notes
			// wherever it is, so only other notes can make it clash;
			// anything else also by where it is.
			if !sameText(notes, cur.Notes) || (moved && !isContainer) {
				if err := checkFree(ctx, tx, cur.ListID, to, cur.ItemID, isContainer, notes, cur.ID, itemName); err != nil {
					return err
				}
			}
			// The compartment asked for; else none after a move to another
			// container (the old one's compartments are not the new one's);
			// else the one it is in.
			var in *int64
			switch {
			case compartmentSent && compartment != nil:
				in = compartment
			case compartmentSent, moved:
				in = nil
			default:
				in = cur.CompartmentID
			}
			if err := checkCompartment(ctx, tx, in, to); err != nil {
				return err
			}
			// The columns in one statement: together they must name a row of
			// the list, its item and one of that item's compartments, and the
			// place and notes must be free (with the old notes in the new
			// place, or the new notes in the old one, the row could clash on
			// the way). What is inside a container moves with it: its
			// contents name its row, which stays the row it is.
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Parent_ID = $1, Container_ID = $2, Compartment_ID = $3, Notes = $4 WHERE ID = $5`,
				to.parent, to.container, in, notes, id); err != nil {
				return err
			}
			// Only a container at the top level is a list's container
			// (lists.go List.RootID): moved inside another, it is no longer.
			if to.parent != nil {
				if _, err := tx.Exec(ctx, `UPDATE Lists SET Root_Content_ID = NULL WHERE Root_Content_ID = $1`, id); err != nil {
					return err
				}
			}
		}
		if v, ok, err := quantityField(f); err != nil {
			return err
		} else if ok {
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Quantity = $1 WHERE ID = $2`, v, id); err != nil {
				return err
			}
		}
		if v, ok, err := optionalText(f, "unit", maxUnit); err != nil {
			return err
		} else if ok {
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Unit = $1 WHERE ID = $2`, v, id); err != nil {
				return err
			}
		}
		if v, isNull, ok, err := f.Int("status_id"); err != nil {
			return err
		} else if ok {
			if isNull {
				return Invalid("status_id is required")
			}
			if err := statusExists(ctx, tx, v); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Status_ID = $1 WHERE ID = $2`, v, id); err != nil {
				return err
			}
		}
		out, err = scanContent(tx.QueryRow(ctx, `SELECT `+contentCols+` FROM List_Contents WHERE ID = $1`, id))
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "list entry")
	}
	return &out, nil
}

func sameID(a, b *int64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// sameText says whether two nullable texts are the same (null only equals null).
func sameText(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// checkCompartment verifies that a compartment (nil = none) is one of the
// container's that the row is (to be) in.
func checkCompartment(ctx context.Context, tx pgx.Tx, compartment *int64, to spot) error {
	if compartment == nil {
		return nil
	}
	if to.container == nil {
		return Invalid("an entry at the top level of a list is in no container, so it cannot be in a compartment")
	}
	if !fitsInt(*compartment) {
		return Invalid("compartment_id: there is no compartment %d", *compartment)
	}
	var itemID int64
	var name string
	err := tx.QueryRow(ctx, `SELECT Item_ID FROM Compartments WHERE ID = $1`, *compartment).Scan(&itemID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Invalid("compartment_id: there is no compartment %d", *compartment)
	}
	if err != nil {
		return err
	}
	if itemID != *to.container {
		if name, _, err = itemInfo(ctx, tx, *to.container, "container_id"); err != nil {
			return err
		}
		return Invalid("that compartment is not one of %q's", name)
	}
	return nil
}

// checkNoCircle verifies rule 3 for a row about to move into `to` (a
// container's row): the destination is not the row itself, a copy of its
// item, or anything inside the row.
func checkNoCircle(ctx context.Context, tx pgx.Tx, cur Content, to spot, itemName string) error {
	if *to.parent == cur.ID || *to.container == cur.ItemID {
		return Invalid("%q cannot be put inside itself", itemName)
	}
	rows, err := queryContents(ctx, tx, cur.ListID)
	if err != nil {
		return err
	}
	parent := make(map[int64]*int64, len(rows))
	for _, r := range rows {
		parent[r.ID] = r.ParentID
	}
	// Walk up from the destination: every row has one parent.
	at := to.parent
	for steps := 0; at != nil && steps <= len(rows); steps++ {
		if *at == cur.ID {
			return Invalid("%q cannot be moved into %s, which is inside it", itemName, to.label)
		}
		at = parent[*at]
	}
	return nil
}

// DeleteContent takes a row off its list. When the row is a container with
// things inside it, keepContents says what becomes of them: false removes
// them too (everything inside, at every depth); true moves what was directly
// inside to where the container was.
//
// A linked list placed in the container is never lost with it (links.go):
// when the contents go too, the links placed in the container or in anything
// inside it go to the top level of the list; when the contents are kept, the
// links placed in the container go where they go (the container's own place,
// in no compartment). A list whose container (List.RootID) the row is has
// none from then on (the foreign key sees to that).
func (s *Store) DeleteContent(ctx context.Context, id int64, keepContents bool) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		cur, err := lockContent(ctx, tx, id)
		if err != nil {
			return err
		}
		if !keepContents {
			// (The list is locked: nothing can be put inside meanwhile.)
			if _, err := tx.Exec(ctx, `
				WITH RECURSIVE sub AS (
				    SELECT ID FROM List_Contents WHERE ID = $1
				    UNION
				    SELECT c.ID FROM List_Contents c JOIN sub ON c.Parent_ID = sub.ID
				)
				UPDATE List_Links SET Parent_ID = NULL, Compartment_ID = NULL WHERE Parent_ID IN (SELECT ID FROM sub)`, id); err != nil {
				return err
			}
			// In one statement, so that no row is left naming a parent that
			// is gone. UNION (not UNION ALL) so that even an unsound list
			// cannot loop.
			_, err := tx.Exec(ctx, `
				WITH RECURSIVE sub AS (
				    SELECT ID FROM List_Contents WHERE ID = $1
				    UNION
				    SELECT c.ID FROM List_Contents c JOIN sub ON c.Parent_ID = sub.ID
				)
				DELETE FROM List_Contents WHERE ID IN (SELECT ID FROM sub)`, id)
			return err
		}
		// Keep the contents: they take the removed container's place, unless
		// one of them is already there with the same notes. (They cannot clash
		// with one another: they were apart in the container. And a container
		// among them is told from its other copies by its notes wherever it
		// is.)
		var clash string
		var noNotes bool
		err = tx.QueryRow(ctx, `
			SELECT i.Name, child.Notes IS NULL FROM List_Contents child
			JOIN List_Contents other ON other.List_ID = child.List_ID AND other.Item_ID = child.Item_ID
			     AND other.Parent_ID IS NOT DISTINCT FROM $2 AND other.Notes IS NOT DISTINCT FROM child.Notes
			     AND other.ID <> child.ID
			JOIN Items i ON i.ID = child.Item_ID
			WHERE child.Parent_ID = $1
			ORDER BY lower(i.Name) LIMIT 1`, id, cur.ParentID).Scan(&clash, &noNotes)
		if err == nil {
			if noNotes {
				return Conflict("the contents cannot be kept: %q is already in the place they would move to, and neither has notes: give one of them notes first", clash)
			}
			return Conflict("the contents cannot be kept: %q is already in the place they would move to, with the same notes: give one of them different notes first", clash)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		// (Out of the removed container's compartments too: they are not the new container's.)
		if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Parent_ID = $1, Container_ID = $2, Compartment_ID = NULL WHERE Parent_ID = $3`,
			cur.ParentID, cur.ContainerID, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE List_Links SET Parent_ID = $1, Compartment_ID = NULL WHERE Parent_ID = $2`, cur.ParentID, id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM List_Contents WHERE ID = $1`, id)
		return err
	})
}
