package store

// Where an item is kept when it is not in use: the container items it is
// stored in (Item_Storage; migration 0005 made the old storage locations
// into such items). An item can be stored in any number of places, or in
// none. A place is an item flagged Is_Container ("Hall Closet", or a bin
// that is itself kept on a shelf), and the rules are:
//
//  1. Only a container is a place to store things, and a container that
//     things are stored in cannot stop being one. (The database holds to
//     this too: FK_Item_Storage_Container_ID.)
//  2. Nothing is stored in itself, nor in a circle: if the bin is stored in
//     the garage, the garage cannot be stored in the bin (nor in anything
//     stored in the bin).
//  3. An item that others are stored in cannot be deleted: they are stored
//     elsewhere first (or the place is simply taken off them).
//
// Rule 2 spans rows, so it is checked here, with Item_Storage locked against
// other changes to it until the transaction ends. The places are read and
// written as the item's field "stored_in" (ref.go).
//
// This is the library only. A list still puts each entry in one container
// (List_Contents.Container_ID): where things are stored does not say where
// they are packed.

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
)

// writeStorage makes ids the places item id is stored in (replacing what
// they were). It is RefTables' Write for items.stored_in.
func writeStorage(ctx context.Context, tx pgx.Tx, id int64, ids []int64) error {
	// One change to the places at a time, so that two cannot close a circle between them.
	if _, err := tx.Exec(ctx, `LOCK TABLE Item_Storage IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return err
	}
	var itemName string
	if err := tx.QueryRow(ctx, `SELECT Name FROM Items WHERE ID = $1`, id).Scan(&itemName); err != nil {
		return err
	}
	for _, c := range ids {
		if c == id {
			return Invalid("%q cannot be stored in itself", itemName)
		}
		// Rule 1 (the flag is held still until the transaction ends).
		name, is, err := itemInfo(ctx, tx, c, "stored_in")
		if err != nil {
			return err
		}
		if !is {
			return Invalid("%q is not a container: mark it as one in the Library before storing things in it", name)
		}
		// Rule 2: walk up from the place through where it is stored; the item must not be met on the way.
		// (UNION, not UNION ALL, so that even a circle already in the data cannot loop.)
		var circle bool
		err = tx.QueryRow(ctx, `
			WITH RECURSIVE up (ID) AS (
			    SELECT $1::int
			    UNION
			    SELECT s.Container_ID FROM Item_Storage s JOIN up ON s.Item_ID = up.ID
			)
			SELECT EXISTS (SELECT 1 FROM up WHERE ID = $2)`, c, id).Scan(&circle)
		if err != nil {
			return err
		}
		if circle {
			return Invalid("%q cannot be stored in %q: %q is stored in %q already (or in something stored there)", itemName, name, name, itemName)
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM Item_Storage WHERE Item_ID = $1 AND NOT (Container_ID = ANY($2::int[]))`, id, ids); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO Item_Storage (Item_ID, Container_ID)
		SELECT $1, c FROM unnest($2::int[]) c
		ON CONFLICT DO NOTHING`, id, ids)
	return err
}

// guardStoredIn refuses a change to an item that other items are stored in
// (rule 3, and rule 1 for its container flag): `what` says what is being
// done ("it can be deleted"). The message names a few of them.
func guardStoredIn(ctx context.Context, tx pgx.Tx, id int64, what string) error {
	if !fitsInt(id) {
		return nil
	}
	rows, err := tx.Query(ctx, `
		SELECT i.Name, count(*) OVER () FROM Item_Storage s JOIN Items i ON i.ID = s.Item_ID
		WHERE s.Container_ID = $1 ORDER BY lower(i.Name), i.ID LIMIT 3`, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	var names []string
	total := 0
	for rows.Next() {
		var name string
		if err := rows.Scan(&name, &total); err != nil {
			return err
		}
		names = append(names, `"`+name+`"`)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if total == 0 {
		return nil
	}
	list := strings.Join(names, ", ")
	if total > len(names) {
		list += ", …"
	}
	noun := "item is"
	if total > 1 {
		noun = "items are"
	}
	return Conflict("%d %s stored in this item (%s): store them somewhere else first, before %s", total, noun, list, what)
}
