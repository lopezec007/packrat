package store_test

import (
	"context"
	"reflect"
	"testing"

	"packrat/internal/store"
	"packrat/internal/testdb"
)

// Pins are each user's own, pinning twice is pinning once, and a list or a
// user that goes takes its pins along.
func TestPinList(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	alex, jordan := testdb.AddUser(t, fx.st.Pool, "Alex"), testdb.AddUser(t, fx.st.Pool, "Jordan")
	trip, park := fx.list("Trip"), fx.list("Park")
	pin := func(user, list int64, pinned bool) {
		t.Helper()
		if err := fx.st.PinList(ctx, user, list, pinned); err != nil {
			t.Fatalf("PinList(%d, %d, %v): %v", user, list, pinned, err)
		}
	}
	want := func(user int64, lists ...int64) {
		t.Helper()
		m := map[int64]bool{}
		for _, id := range lists {
			m[id] = true
		}
		if got, err := fx.st.PinnedLists(ctx, user); err != nil || !reflect.DeepEqual(got, m) {
			t.Fatalf("user %d has pinned %v, %v; want %v", user, got, err, m)
		}
	}

	want(alex)
	pin(alex, trip, true)
	pin(alex, trip, true)
	pin(alex, park, true)
	pin(jordan, park, true)
	want(alex, trip, park)
	want(jordan, park)
	pin(alex, park, false)
	pin(alex, park, false)
	want(alex, trip)
	want(jordan, park)

	for _, id := range []int64{999, pastSmallint, pastInt} {
		wantNotFound(t, "pin a list that is not there", fx.st.PinList(ctx, alex, id, true))
		wantNotFound(t, "unpin a list that is not there", fx.st.PinList(ctx, alex, id, false))
	}

	if err := fx.st.DeleteList(ctx, trip); err != nil {
		t.Fatalf("delete a pinned list: %v", err)
	}
	want(alex)
	if _, err := fx.st.Pool.Exec(ctx, `DELETE FROM Users WHERE ID = $1`, jordan); err != nil {
		t.Fatalf("delete a user with a pin: %v", err)
	}
	want(jordan)
}

// A user who has changed nothing has the defaults; what they change is their
// own, and goes with them.
func TestPrefs(t *testing.T) {
	st := testdb.New(t)
	ctx := context.Background()
	alex, jordan := testdb.AddUser(t, st.Pool, "Alex"), testdb.AddUser(t, st.Pool, "Jordan")
	want := func(user int64, sticky bool) {
		t.Helper()
		if got, err := st.UserPrefs(ctx, user); err != nil || got != (store.Prefs{StickyHeadings: sticky}) {
			t.Fatalf("user %d: %+v, %v; want sticky headings %v", user, got, err, sticky)
		}
	}
	update := func(js string, sticky bool) {
		t.Helper()
		if got, err := st.UpdatePrefs(ctx, alex, fields(t, js)); err != nil || got.StickyHeadings != sticky {
			t.Fatalf("UpdatePrefs %s: %+v, %v; want sticky headings %v", js, got, err, sticky)
		}
	}

	want(alex, true)
	update(`{}`, true)
	update(`{"sticky_headings": false}`, false)
	update(`{}`, false)
	want(alex, false)
	want(jordan, true)
	for js, mention := range map[string]string{
		`{"sticky_headings": null}`:                    "sticky_headings must be true or false",
		`{"sticky_headings": "yes"}`:                   "sticky_headings must be true or false",
		`{"sticky_headings": 1}`:                       "sticky_headings must be true or false",
		`{"sticky_headings": true, "dark_mode": true}`: `unknown field "dark_mode"`,
	} {
		_, err := st.UpdatePrefs(ctx, alex, fields(t, js))
		wantValidation(t, "preferences "+js, err, mention)
	}
	want(alex, false)
	update(`{"sticky_headings": true}`, true)

	if _, err := st.Pool.Exec(ctx, `DELETE FROM Users WHERE ID = $1`, alex); err != nil {
		t.Fatalf("delete a user with preferences: %v", err)
	}
	var n int
	if err := st.Pool.QueryRow(ctx, `SELECT count(*) FROM User_Prefs`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d rows of preferences left, %v; want none", n, err)
	}
}

// An item's owner is one of the portal's users or nobody; a user who is
// deleted leaves their items behind, with no owner.
func TestItemOwner(t *testing.T) {
	st := testdb.New(t)
	ctx := context.Background()
	items := store.RefTableByKey("items")
	alex, jordan := testdb.AddUser(t, st.Pool, "Alex"), testdb.AddUser(t, st.Pool, "Jordan")
	gear := rowID(mustCreate(t, st, "item_categories", `{"name": "Gear"}`))

	lamp := mustCreate(t, st, "items", mustJSON(t, map[string]any{"name": "lamp", "item_category_id": gear}))
	if lamp["owner_id"] != nil {
		t.Fatalf("an item made without an owner: %v", lamp)
	}
	tent := mustCreate(t, st, "items", mustJSON(t, map[string]any{"name": "tent", "item_category_id": gear, "owner_id": alex}))
	if num(tent["owner_id"]) != alex {
		t.Fatalf("an item made with an owner: %v", tent)
	}
	id := rowID(tent)
	if got := mustUpdate(t, st, "items", id, `{"name": "Tent"}`); num(got["owner_id"]) != alex {
		t.Fatalf("renamed, the owner should stay: %v", got)
	}
	if got := mustUpdate(t, st, "items", id, mustJSON(t, map[string]any{"owner_id": jordan})); num(got["owner_id"]) != jordan || got["name"] != "Tent" {
		t.Fatalf("given to another: %v", got)
	}
	if got := mustUpdate(t, st, "items", id, `{"owner_id": null}`); got["owner_id"] != nil {
		t.Fatalf("taken from its owner: %v", got)
	}
	mustUpdate(t, st, "items", id, mustJSON(t, map[string]any{"owner_id": jordan}))

	for js, mention := range map[string]string{
		`{"owner_id": 999}`:      "owner_id: there is no user 999",
		`{"owner_id": 0}`:        "owner_id: there is no user 0",
		`{"owner_id": 40000}`:    "owner_id is out of range",
		`{"owner_id": "Jordan"}`: "owner_id must be a whole number",
	} {
		_, err := st.UpdateRef(ctx, items, id, fields(t, js))
		wantValidation(t, "update "+js, err, mention)
	}
	_, err := st.CreateRef(ctx, items, fields(t, mustJSON(t, map[string]any{"name": "stove", "item_category_id": gear, "owner_id": 999})))
	wantValidation(t, "create with an owner who is not there", err, "owner_id: there is no user 999")
	if got := rowNamed(mustList(t, st, "items"), "Tent"); num(got["owner_id"]) != jordan {
		t.Fatalf("after the refused requests: %v", got)
	}

	if _, err := st.Pool.Exec(ctx, `DELETE FROM Users WHERE ID = $1`, jordan); err != nil {
		t.Fatalf("delete an owner: %v", err)
	}
	if got := rowNamed(mustList(t, st, "items"), "Tent"); got == nil || got["owner_id"] != nil {
		t.Fatalf("the item of a deleted user: %v", got)
	}
}
