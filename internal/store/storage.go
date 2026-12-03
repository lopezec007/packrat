package store

// Where an item is kept when it is not in use: the container items it is
// stored in (Item_Storage; migration 0005 made the old storage locations
// into such items). An item can be stored in any number of places, or in
// none. A place is an item flagged Is_Container ("Hall Closet", or a bin
// that is itself kept on a shelf), and within one, if it has compartments,
// one of them ("Suitcase › Mesh Pocket"; migration 0006). The rules are:
//
//  1. Only a container is a place to store things, and a container that
//     things are stored in cannot stop being one. (The database holds to
//     this too: FK_Item_Storage_Container_ID.)
//  2. Nothing is stored in itself, nor in a circle: if the bin is stored in
//     the garage, the garage cannot be stored in the bin (nor in anything
//     stored in the bin).
//  3. An item that others are stored in cannot be deleted: they are stored
//     elsewhere first (or the place is simply taken off them).
//  4. An item is stored in a container once, in at most one of its
//     compartments, which must be one of that container's (the database
//     holds to both: PK_Item_Storage, FK_Item_Storage_Compartment_ID). A
//     compartment that is deleted leaves what was stored in it stored in the
//     container.
//
// Rule 2 spans rows, so it is checked here, with Item_Storage locked against
// other changes to it until the transaction ends. The places are read and
// written as the item's fields "stored_in" (the containers) and "places"
// (the containers with their compartments; ref.go).
//
// This is the library only. A list still puts each entry in one container
// (List_Contents.Container_ID): where things are stored does not say where
// they are packed.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Place is one place an item is stored in: a container, and one of its
// compartments or none (nil).
type Place struct {
	Container   int64  `json:"container_id"`
	Compartment *int64 `json:"compartment_id"`
}

// parsePlaces reads the field "places": [{"container_id": 7, "compartment_id": 3 or null}, ...].
// The same place twice is taken once; one container twice with two compartments is refused (rule 4).
func parsePlaces(raw json.RawMessage, key string) (any, error) {
	var in []Place
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return nil, Invalid(`%s must be a list of places such as {"container_id": 7, "compartment_id": null}`, key)
	}
	out := []Place{}
	seen := map[int64]*int64{}
	for _, p := range in {
		if p.Container <= 0 {
			return nil, Invalid("%s: container_id is required", key)
		}
		if k, ok := seen[p.Container]; ok {
			if (k == nil) != (p.Compartment == nil) || (k != nil && *k != *p.Compartment) {
				return nil, Invalid("%s: an item is stored in a container once, in one of its compartments at most (container %d is given twice)", key, p.Container)
			}
			continue
		}
		seen[p.Container] = p.Compartment
		out = append(out, p)
	}
	return out, nil
}

// writeStorage makes ids the containers item id is stored in (replacing what
// they were); in a container it was stored in already, it stays in the same
// compartment. It is RefTables' Write for items.stored_in.
func writeStorage(ctx context.Context, tx pgx.Tx, id int64, v any) error {
	ids := v.([]int64)
	places := make([]Place, len(ids))
	for i, c := range ids {
		places[i] = Place{Container: c}
	}
	return storePlaces(ctx, tx, id, places, true)
}

// writePlaces makes places (nil: none) the places item id is stored in. It
// is RefTables' Write for items.places.
func writePlaces(ctx context.Context, tx pgx.Tx, id int64, v any) error {
	places, _ := v.([]Place)
	return storePlaces(ctx, tx, id, places, false)
}

// storePlaces checks places against the rules and stores them as where item
// id is kept. keep: the compartments are not given (stored_in); an existing
// row keeps its own.
func storePlaces(ctx context.Context, tx pgx.Tx, id int64, places []Place, keep bool) error {
	// One change to the places at a time, so that two cannot close a circle between them.
	if _, err := tx.Exec(ctx, `LOCK TABLE Item_Storage IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return err
	}
	var itemName string
	if err := tx.QueryRow(ctx, `SELECT Name FROM Items WHERE ID = $1`, id).Scan(&itemName); err != nil {
		return err
	}
	ids := make([]int64, len(places))
	comps := make([]*int64, len(places))
	for i, p := range places {
		c := p.Container
		ids[i], comps[i] = c, p.Compartment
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
		// Rule 4: the compartment is one of this container's.
		if k := p.Compartment; k != nil {
			var owner int64
			var kname string
			err := errNoRow
			if fitsInt(*k) {
				err = tx.QueryRow(ctx, `SELECT Item_ID, Name FROM Compartments WHERE ID = $1 FOR SHARE`, *k).Scan(&owner, &kname)
			}
			if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, errNoRow) {
				return Invalid("compartment_id: there is no compartment %d", *k)
			}
			if err != nil {
				return err
			}
			if owner != c {
				return Invalid("%q is not a compartment of %q", kname, name)
			}
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM Item_Storage WHERE Item_ID = $1 AND NOT (Container_ID = ANY($2::int[]))`, id, ids); err != nil {
		return err
	}
	if keep {
		_, err := tx.Exec(ctx, `
			INSERT INTO Item_Storage (Item_ID, Container_ID)
			SELECT $1, c FROM unnest($2::int[]) c
			ON CONFLICT DO NOTHING`, id, ids)
		return err
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO Item_Storage (Item_ID, Container_ID, Compartment_ID)
		SELECT $1, p.c, p.k FROM unnest($2::int[], $3::int[]) AS p (c, k)
		ON CONFLICT (Item_ID, Container_ID) DO UPDATE SET Compartment_ID = EXCLUDED.Compartment_ID
		WHERE Item_Storage.Compartment_ID IS DISTINCT FROM EXCLUDED.Compartment_ID`, id, ids, comps)
	return err
}

// errNoRow stands for a row that cannot exist (an ID out of the column's range).
var errNoRow = errors.New("no such row")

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
