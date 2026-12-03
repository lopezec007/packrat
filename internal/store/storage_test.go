package store_test

import (
	"context"
	"reflect"
	"testing"

	"packrat/internal/store"
)

// storedIn reads an item's stored_in as IDs (pgx gives an int[] as a list of values).
func storedIn(t *testing.T, row store.Row) []int64 {
	t.Helper()
	out := []int64{}
	switch v := row["stored_in"].(type) {
	case []any:
		for _, x := range v {
			out = append(out, num(x))
		}
	case []int32:
		for _, x := range v {
			out = append(out, int64(x))
		}
	case []int64:
		out = append(out, v...)
	default:
		t.Fatalf("stored_in is %T: %v", row["stored_in"], row["stored_in"])
	}
	return out
}

// store puts an item in the places given, failing the test if it cannot.
func (f *fx) store(item int64, places ...int64) store.Row {
	f.t.Helper()
	if places == nil {
		places = []int64{}
	}
	return mustUpdate(f.t, f.st, "items", item, mustJSON(f.t, map[string]any{"stored_in": places}))
}

// An item can be stored in several places, in none, and a place can be
// stored in another one; but never in a circle.
func TestStorageNoCircles(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	items := store.RefTableByKey("items")
	try := func(item int64, places ...int64) error {
		_, err := fx.st.UpdateRef(ctx, items, item, fields(t, mustJSON(t, map[string]any{"stored_in": places})))
		return err
	}

	// The crate is kept in the car, the bag in the crate and the kit in the bag and the car.
	fx.store(fx.crate, fx.car)
	fx.store(fx.bag, fx.crate)
	if got := storedIn(t, fx.store(fx.kit, fx.bag, fx.car)); !reflect.DeepEqual(got, []int64{fx.bag, fx.car}) {
		t.Fatalf("kit stored in %v", got)
	}

	// Each step back towards the start would close a circle, however long.
	wantValidation(t, "car in crate", try(fx.car, fx.crate), `"car" cannot be stored in "crate": "crate" is stored in "car" already`)
	wantValidation(t, "car in bag", try(fx.car, fx.bag), `"car" cannot be stored in "bag"`)
	wantValidation(t, "car in kit", try(fx.car, fx.kit), `"car" cannot be stored in "kit"`)
	wantValidation(t, "crate in kit", try(fx.crate, fx.kit), `"crate" cannot be stored in "kit"`)
	wantValidation(t, "crate in itself", try(fx.crate, fx.crate), `"crate" cannot be stored in itself`)
	// A circle among several places is refused as a whole: nothing changes.
	wantValidation(t, "car in two places, one of them in it", try(fx.car, fx.crate, fx.kit), `"car" cannot be stored in "crate"`)
	if got := storedIn(t, rowNamed(mustList(t, fx.st, "items"), "car")); len(got) != 0 {
		t.Fatalf("a refused change stored the car in %v", got)
	}

	// Side by side is not a circle: two items in the same place, and one item in two places that are in one another.
	fx.store(fx.socks, fx.bag, fx.crate)
	fx.store(fx.comb, fx.bag, fx.kit)
	// Taking a step out breaks the chain, and then the other way round is allowed.
	fx.store(fx.bag)
	fx.store(fx.kit, fx.car)
	if row := fx.store(fx.crate, fx.bag); !reflect.DeepEqual(storedIn(t, row), []int64{fx.bag}) {
		t.Fatalf("crate stored in %v", storedIn(t, row))
	}
	wantValidation(t, "bag in crate now", try(fx.bag, fx.crate), `"bag" cannot be stored in "crate"`)
}

// Only a container is a place to store things, and it stays one while
// things are stored in it; it cannot be deleted then either. Deleting an item
// takes it out of the places it was stored in.
func TestStoragePlacesAreContainers(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	st := fx.st
	items := store.RefTableByKey("items")

	_, err := st.UpdateRef(ctx, items, fx.towel, fields(t, mustJSON(t, map[string]any{"stored_in": []int64{fx.socks}})))
	wantValidation(t, "stored in a plain item", err, `"socks" is not a container: mark it as one in the Library before storing things in it`)
	_, err = st.CreateRef(ctx, items, fields(t, mustJSON(t, map[string]any{"name": "hat", "item_category_id": fx.category, "stored_in": []int64{fx.crate, fx.comb}})))
	wantValidation(t, "created in a plain item", err, `"comb" is not a container`)
	if rowNamed(mustList(t, st, "items"), "hat") != nil {
		t.Fatal("a refused create made the item")
	}
	// Made a container, it can be a place.
	mustUpdate(t, st, "items", fx.socks, `{"is_container": true}`)
	fx.store(fx.towel, fx.socks)
	fx.store(fx.lamp, fx.socks, fx.crate)
	fx.store(fx.comb, fx.socks)

	_, err = st.UpdateRef(ctx, items, fx.socks, fields(t, `{"is_container": false}`))
	wantConflict(t, "unflag a place", err, `3 items are stored in this item ("comb", "lamp", "towel"): store them somewhere else first, before it can stop being a container`)
	wantConflict(t, "delete a place", st.DeleteRef(ctx, items, fx.socks), `3 items are stored in this item ("comb", "lamp", "towel"): store them somewhere else first, before it can be deleted`)
	for _, name := range []string{"comb", "lamp", "towel"} {
		fx.store(fx.itemID[name], fx.car)
	}
	fx.store(fx.bag, fx.car)
	wantConflict(t, "four in the car", st.DeleteRef(ctx, items, fx.car), `4 items are stored in this item ("bag", "comb", "lamp", …)`)
	if got := num(rowNamed(mustList(t, st, "items"), "car")["stored_count"]); got != 4 {
		t.Fatalf("stored_count of the car %d, want 4", got)
	}

	// Empty again, the place can stop being a container or be deleted.
	if got := mustUpdate(t, st, "items", fx.socks, `{"is_container": false}`); got["is_container"] != false {
		t.Fatalf("socks %v", got)
	}
	// Deleting an item takes it out of its places (here the lamp out of the car and the crate).
	if err := st.DeleteRef(ctx, items, fx.lamp); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]int64{"car": 3, "crate": 0} {
		if got := num(rowNamed(mustList(t, st, "items"), name)["stored_count"]); got != want {
			t.Errorf("stored_count of %s after the lamp went: %d, want %d", name, got, want)
		}
	}
	if err := st.DeleteRef(ctx, items, fx.crate); err != nil {
		t.Errorf("an empty place: %v", err)
	}
}

// The database holds to the rules that are its to keep, whatever writes to it.
func TestStorageDatabaseRules(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	pool := fx.st.Pool
	fx.store(fx.socks, fx.bag)
	for _, c := range []struct {
		what, sql string
		args      []any
	}{
		{"a plain item as a place", `INSERT INTO Item_Storage (Item_ID, Container_ID) VALUES ($1, $2)`, []any{fx.towel, fx.comb}},
		{"in itself", `INSERT INTO Item_Storage (Item_ID, Container_ID) VALUES ($1, $1)`, []any{fx.crate}},
		{"the flag forced", `INSERT INTO Item_Storage (Item_ID, Container_ID, Is_Container) VALUES ($1, $2, false)`, []any{fx.towel, fx.bag}},
		{"a place unflagged", `UPDATE Items SET Is_Container = false WHERE ID = $1`, []any{fx.bag}},
		{"a place deleted", `DELETE FROM Items WHERE ID = $1`, []any{fx.bag}},
	} {
		if _, err := pool.Exec(ctx, c.sql, c.args...); err == nil {
			t.Errorf("%s: accepted", c.what)
		}
	}
	// (The same statements are fine where the rules allow them.)
	if _, err := pool.Exec(ctx, `INSERT INTO Item_Storage (Item_ID, Container_ID) VALUES ($1, $2)`, fx.towel, fx.crate); err != nil {
		t.Errorf("a plain insert: %v", err)
	}
	// What happens when a place goes all the same is what the store says.
	_, err := pool.Exec(ctx, `DELETE FROM Items WHERE ID = $1`, fx.bag)
	if got := store.TranslateErr(err, "item"); got == nil || got.Error() != "other items are stored in this item: store them somewhere else first" {
		t.Errorf("translated %v", got)
	}
}

// places reads an item's places as "container" or "container/compartment", by name.
func (f *fx) places(row store.Row) []string {
	f.t.Helper()
	out := []string{}
	list, ok := row["places"].([]any)
	if !ok {
		f.t.Fatalf("places is %T: %v", row["places"], row["places"])
	}
	for _, x := range list {
		p := x.(map[string]any)
		s := f.itemName[num(p["container_id"])]
		if k := p["compartment_id"]; k != nil {
			s += "/" + f.compartmentName[num(k)]
		}
		out = append(out, s)
	}
	return out
}

// An item can be stored in a compartment of a container: one per container.
func TestStorageInCompartments(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	items, compartments := store.RefTableByKey("items"), store.RefTableByKey("compartments")
	put := func(item int64, js string) (store.Row, error) {
		return fx.st.UpdateRef(ctx, items, item, fields(t, js))
	}
	row, err := put(fx.socks, mustJSON(t, map[string]any{"places": []map[string]any{
		{"container_id": fx.bag, "compartment_id": fx.pocket}, {"container_id": fx.car, "compartment_id": nil}, {"container_id": fx.bag, "compartment_id": fx.pocket},
	}}))
	if err != nil {
		t.Fatal(err)
	}
	if got := fx.places(row); !reflect.DeepEqual(got, []string{"bag/pocket", "car"}) {
		t.Fatalf("places %v", got)
	}
	if got := storedIn(t, row); !reflect.DeepEqual(got, []int64{fx.bag, fx.car}) {
		t.Fatalf("stored_in %v", got)
	}
	// The compartment can change; stored_in keeps it while the container stays, and drops what is left out.
	row, _ = put(fx.socks, mustJSON(t, map[string]any{"places": []map[string]any{{"container_id": fx.bag, "compartment_id": fx.lid}, {"container_id": fx.car}}}))
	if got := fx.places(row); !reflect.DeepEqual(got, []string{"bag/lid", "car"}) {
		t.Fatalf("places after a change %v", got)
	}
	if got := fx.places(fx.store(fx.socks, fx.bag, fx.kit)); !reflect.DeepEqual(got, []string{"bag/lid", "kit"}) {
		t.Fatalf("places after stored_in %v", got)
	}
	// The rules.
	wantValidation(t, "another container's compartment", second(put(fx.socks, mustJSON(t, map[string]any{"places": []map[string]any{{"container_id": fx.bag, "compartment_id": fx.boot}}}))), `"boot" is not a compartment of "bag"`)
	wantValidation(t, "two compartments of one container", second(put(fx.socks, mustJSON(t, map[string]any{"places": []map[string]any{{"container_id": fx.bag, "compartment_id": fx.lid}, {"container_id": fx.bag, "compartment_id": fx.pocket}}}))), "once, in one of its compartments at most")
	wantValidation(t, "a container and one of its compartments", second(put(fx.socks, mustJSON(t, map[string]any{"places": []map[string]any{{"container_id": fx.bag}, {"container_id": fx.bag, "compartment_id": fx.pocket}}}))), "once, in one of its compartments at most")
	wantValidation(t, "no such compartment", second(put(fx.socks, mustJSON(t, map[string]any{"places": []map[string]any{{"container_id": fx.bag, "compartment_id": 9999}}}))), "there is no compartment 9999")
	wantValidation(t, "no container", second(put(fx.socks, `{"places": [{"compartment_id": 1}]}`)), "container_id is required")
	wantValidation(t, "not a list", second(put(fx.socks, `{"places": [3]}`)), "must be a list of places")
	fx.store(fx.kit, fx.bag)
	wantValidation(t, "a circle through a compartment", second(put(fx.bag, mustJSON(t, map[string]any{"places": []map[string]any{{"container_id": fx.kit, "compartment_id": fx.mesh}}}))), `"bag" cannot be stored in "kit"`)
	if got := fx.places(mustGetItem(t, fx, fx.socks)); !reflect.DeepEqual(got, []string{"bag/lid", "kit"}) {
		t.Fatalf("a refused change changed the places: %v", got)
	}
	// Created with places (stored_in absent), and the counts.
	row = mustCreate(t, fx.st, "items", mustJSON(t, map[string]any{"name": "map", "item_category_id": fx.category,
		"places": []map[string]any{{"container_id": fx.bag, "compartment_id": fx.lid}}}))
	if got := fx.places(row); !reflect.DeepEqual(got, []string{"bag/lid"}) {
		t.Fatalf("created with places %v", got)
	}
	lid := rowNamed(mustList(t, fx.st, "compartments"), "lid")
	if num(lid["stored_count"]) != 2 {
		t.Fatalf("lid stored_count %v", lid["stored_count"])
	}
	// Renamed, a compartment is the same place; deleted, what was stored in it is stored in the container.
	mustUpdate(t, fx.st, "compartments", fx.lid, `{"name": "top lid"}`)
	fx.compartmentName[fx.lid] = "top lid"
	if got := fx.places(mustGetItem(t, fx, fx.socks)); !reflect.DeepEqual(got, []string{"bag/top lid", "kit"}) {
		t.Fatalf("after a rename %v", got)
	}
	if err := fx.st.DeleteRef(ctx, compartments, fx.lid); err != nil {
		t.Fatal(err)
	}
	if got := fx.places(mustGetItem(t, fx, fx.socks)); !reflect.DeepEqual(got, []string{"bag", "kit"}) {
		t.Fatalf("after the compartment went %v", got)
	}
	// The database holds to rule 4 too.
	for _, c := range []struct {
		what, sql string
		args      []any
	}{
		{"another container's compartment", `UPDATE Item_Storage SET Compartment_ID = $2 WHERE Item_ID = $1 AND Container_ID = $3`, []any{fx.socks, fx.boot, fx.bag}},
		{"a container twice", `INSERT INTO Item_Storage (Item_ID, Container_ID, Compartment_ID) VALUES ($1, $2, $3)`, []any{fx.socks, fx.bag, fx.pocket}},
	} {
		if _, err := fx.st.Pool.Exec(ctx, c.sql, c.args...); err == nil {
			t.Errorf("%s: accepted", c.what)
		}
	}
}

func second(_ store.Row, err error) error { return err }

func mustGetItem(t *testing.T, fx *fx, id int64) store.Row {
	t.Helper()
	for _, r := range mustList(t, fx.st, "items") {
		if num(r["id"]) == id {
			return r
		}
	}
	t.Fatalf("no item %d", id)
	return nil
}
