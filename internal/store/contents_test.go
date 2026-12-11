package store_test

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"

	"packrat/internal/store"
)

// ---------------------------------------------------------------- add

func TestAddContentDefaults(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip")

	// Only the item: one of it, at the top level, with the first status.
	c, err := fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, map[string]any{"item_id": fx.socks})))
	if err != nil {
		t.Fatal(err)
	}
	want := &store.Content{ID: 1, ListID: trip, ItemID: fx.socks, Quantity: 1, StatusID: fx.stored}
	if !reflect.DeepEqual(c, want) {
		t.Fatalf("added %+v, want %+v", c, want)
	}
	// Explicit nulls say the same.
	c, err = fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, map[string]any{
		"item_id": fx.comb, "container_id": nil, "unit": nil, "status_id": nil, "notes": nil,
	})))
	want = &store.Content{ID: 2, ListID: trip, ItemID: fx.comb, Quantity: 1, StatusID: fx.stored}
	if err != nil || !reflect.DeepEqual(c, want) {
		t.Fatalf("added with nulls %+v, %v; want %+v", c, err, want)
	}
	if got := fx.get(trip); !reflect.DeepEqual(got.Contents, []store.Content{
		{ID: 1, ListID: trip, ItemID: fx.socks, Quantity: 1, StatusID: fx.stored},
		{ID: 2, ListID: trip, ItemID: fx.comb, Quantity: 1, StatusID: fx.stored},
	}) {
		t.Fatalf("the list holds %+v", got.Contents)
	}
}

// The status a new row starts with is the lowest-numbered one there is.
func TestAddContentDefaultStatus(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	statuses := store.RefTableByKey("statuses")
	trip := fx.list("Trip")

	// A status made later does not take over, whatever its name.
	mustCreate(t, fx.st, "statuses", `{"name": "A First", "color": "#000000", "shortcut": "a"}`)
	if c := fx.add(trip, "socks"); c.StatusID != fx.stored {
		t.Fatalf("status %d, want %d", c.StatusID, fx.stored)
	}
	fx.del(fx.row(trip, "socks").ID, false)

	if err := fx.st.DeleteRef(ctx, statuses, fx.stored); err != nil {
		t.Fatal(err)
	}
	if c := fx.add(trip, "socks"); c.StatusID != fx.packed {
		t.Fatalf("status %d once the first is gone, want %d", c.StatusID, fx.packed)
	}
	if c := fx.add(trip, "comb @missing"); c.StatusID != fx.missing {
		t.Fatalf("an explicit status: %d", c.StatusID)
	}

	// With no statuses at all nothing can be added, and the message says why.
	fx.del(fx.row(trip, "socks").ID, false)
	fx.del(fx.row(trip, "comb").ID, false)
	for _, r := range mustList(t, fx.st, "statuses") {
		if err := fx.st.DeleteRef(ctx, statuses, rowID(r)); err != nil {
			t.Fatal(err)
		}
	}
	_, err := fx.addErr(trip, "socks")
	wantConflict(t, "add with no statuses", err, "there are no statuses yet")
	fx.want(trip)
}

func TestAddContentFields(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "bag")
	add := func(body map[string]any) (*store.Content, error) {
		return fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, body)))
	}

	// Everything given; text is trimmed.
	c, err := add(map[string]any{"item_id": fx.socks, "container_id": fx.bag, "quantity": 3, "unit": " pairs ", "status_id": fx.packed, "notes": "  wool ones\n"})
	want := &store.Content{ID: 2, ListID: trip, ParentID: fx.parent(trip, fx.bag), ContainerID: &fx.bag, ItemID: fx.socks, Quantity: 3, Unit: new("pairs"), StatusID: fx.packed, Notes: new("wool ones")}
	if err != nil || !reflect.DeepEqual(c, want) {
		t.Fatalf("added %+v, %v; want %+v", c, err, want)
	}
	// Empty and blank text is no text.
	c, err = add(map[string]any{"item_id": fx.comb, "unit": "", "notes": "   "})
	if err != nil || c.Unit != nil || c.Notes != nil {
		t.Fatalf("blank unit and notes should be null: %+v, %v", c, err)
	}
	if got := fx.get(trip).Contents[2]; got.Unit != nil || got.Notes != nil {
		t.Fatalf("blank unit and notes were stored: %+v", got)
	}

	// The limits: 127 characters of unit, 255 of notes, the largest int of quantity.
	c, err = add(map[string]any{"item_id": fx.lamp, "unit": strings.Repeat("ü", 127), "notes": strings.Repeat("ñ", 255), "quantity": 2147483647})
	if err != nil || *c.Unit != strings.Repeat("ü", 127) || *c.Notes != strings.Repeat("ñ", 255) || c.Quantity != 2147483647 {
		t.Fatalf("at the limits: %+v, %v", c, err)
	}
	_, err = add(map[string]any{"item_id": fx.towel, "unit": strings.Repeat("u", 128)})
	wantValidation(t, "unit of 128", err, "unit is too long (at most 127 characters)")
	_, err = add(map[string]any{"item_id": fx.towel, "notes": strings.Repeat("n", 256)})
	wantValidation(t, "notes of 256", err, "notes is too long (at most 255 characters)")
	_, err = add(map[string]any{"item_id": fx.towel, "quantity": 2147483648})
	wantValidation(t, "quantity past int", err, "quantity must be a whole number from 1 up")
	fx.want(trip, "bag", "socks in bag x3 pairs @packed #wool ones", "comb",
		"lamp x2147483647 "+strings.Repeat("ü", 127)+" #"+strings.Repeat("ñ", 255))
}

func TestAddContentValidation(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "bag")
	socks := fmt.Sprint(fx.socks)

	cases := []struct{ body, mention string }{
		{`{}`, "item_id is required"},
		{`{"item_id": null}`, "item_id is required"},
		{`{"quantity": 2}`, "item_id is required"},
		{`{"item_id": "` + socks + `"}`, "item_id must be a whole number"},
		{`{"item_id": 5.5}`, "item_id must be a whole number"},
		{`{"item_id": 999}`, "item_id: there is no item 999"},
		{`{"item_id": 0}`, "item_id: there is no item 0"},
		{`{"item_id": -1}`, "item_id: there is no item -1"},
		{`{"item_id": 3000000000}`, "item_id: there is no item 3000000000"},
		{`{"item_id": ` + socks + `, "container_id": "bag"}`, "container_id must be a whole number"},
		{`{"item_id": ` + socks + `, "container_id": 999}`, "container_id: there is no item 999"},
		{`{"item_id": ` + socks + `, "container_id": 0}`, "container_id: there is no item 0"},
		{`{"item_id": ` + socks + `, "container_id": -3000000000}`, "container_id: there is no item -3000000000"},
		{`{"item_id": ` + socks + `, "quantity": 0}`, "quantity must be a whole number from 1 up"},
		{`{"item_id": ` + socks + `, "quantity": -3}`, "quantity must be a whole number from 1 up"},
		{`{"item_id": ` + socks + `, "quantity": null}`, "quantity must be a whole number from 1 up"},
		{`{"item_id": ` + socks + `, "quantity": 1.5}`, "quantity must be a whole number"},
		{`{"item_id": ` + socks + `, "quantity": "2"}`, "quantity must be a whole number"},
		{`{"item_id": ` + socks + `, "unit": 5}`, "unit must be text"},
		{`{"item_id": ` + socks + `, "notes": ["a"]}`, "notes must be text"},
		{`{"item_id": ` + socks + `, "status_id": 99}`, "status_id: there is no status 99"},
		{`{"item_id": ` + socks + `, "status_id": 0}`, "status_id: there is no status 0"},
		{`{"item_id": ` + socks + `, "status_id": 40000}`, "status_id: there is no status 40000"},
		{`{"item_id": ` + socks + `, "status_id": "p"}`, "status_id must be a whole number"},
		{`{"item_id": ` + socks + `, "list_id": 2}`, `unknown field "list_id" for a list entry`},
		{`{"item_id": ` + socks + `, "id": 7}`, `unknown field "id"`},
		{`{"item_id": ` + socks + `, "note": "x"}`, `unknown field "note"`},
		{`{"item_id": ` + socks + `, "notes": "a\u0000b"}`, "list entry"},
	}
	for _, c := range cases {
		_, err := fx.st.AddContent(ctx, trip, fields(t, c.body))
		wantValidation(t, "add "+c.body, err, c.mention)
	}
	fx.want(trip, "bag")

	// A list that is not there; but a bad body is refused first.
	for _, list := range []int64{999, 0, -1, pastSmallint, pastInt} {
		_, err := fx.st.AddContent(ctx, list, fields(t, `{"item_id": `+socks+`}`))
		wantNotFound(t, fmt.Sprintf("add to list %d", list), err)
	}
	_, err := fx.st.AddContent(ctx, 999, fields(t, `{}`))
	wantValidation(t, "bad body for a missing list", err, "item_id is required")
	if n := fx.count(`SELECT count(*) FROM List_Contents`); n != 1 {
		t.Fatalf("%d rows after the refused adds, want 1", n)
	}
}

// ---------------------------------------------------------------- the three rules

// Rule 1: a row's container is a container item that is itself on the same list.
func TestContentsRule1ContainerIsAContainerOnTheList(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "bag", "socks", "comb in bag")
	fx.list("Other", "kit")

	const notContainer = `"socks" is not a container: mark it as one in the Library first`
	const notHere = `is not on this list, so nothing can be put inside it here`

	_, err := fx.addErr(trip, "lamp in socks")
	wantValidation(t, "add into a non-container", err, notContainer)
	_, err = fx.addErr(trip, "lamp in kit")
	wantValidation(t, "add into a container that is on another list", err, `"kit" `+notHere)
	_, err = fx.addErr(trip, "lamp in crate")
	wantValidation(t, "add into a container that is on no list", err, `"crate" `+notHere)
	_, err = fx.addErr(trip, "crate in crate")
	wantValidation(t, "add a container into itself", err, `"crate" cannot be put inside itself`)
	// The same on a move.
	comb, bag := fx.row(trip, "comb in bag"), fx.row(trip, "bag")
	_, err = fx.move(comb.ID, fx.socks)
	wantValidation(t, "move into a non-container", err, notContainer)
	_, err = fx.move(comb.ID, fx.kit)
	wantValidation(t, "move into a container that is on another list", err, `"kit" `+notHere)
	_, err = fx.move(bag.ID, fx.crate)
	wantValidation(t, "move into a container that is on no list", err, `"crate" `+notHere)
	_, err = fx.move(bag.ID, fx.bag)
	wantValidation(t, "move a container into itself", err, `"bag" cannot be put inside itself`)
	_, err = fx.move(comb.ID, 999)
	wantValidation(t, "move into an item that is not there", err, "container_id: there is no item 999")
	_, err = fx.move(comb.ID, pastInt)
	wantValidation(t, "move into an item that cannot be", err, "container_id: there is no item 3000000000")
	_, err = fx.patchErr(comb.ID, `{"container_id": "bag"}`)
	wantValidation(t, "move into a name", err, "container_id must be a whole number")
	fx.want(trip, "bag", "socks", "comb in bag")

	// Once the kit is on this list too, things can go into it.
	fx.add(trip, "kit in bag")
	fx.add(trip, "lamp in kit")
	if _, err = fx.move(comb.ID, fx.kit); err != nil {
		t.Fatalf("move into a container on the list: %v", err)
	}
	fx.want(trip, "bag", "socks", "comb in kit", "kit in bag", "lamp in kit")
}

// Rule 2: the copies of a container on a list are told apart by their notes,
// wherever on the list they are; anything else can be in several containers.
func TestContentsRule2ContainerCopiesDifferInNotes(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "car", "bag in car", "socks in bag", "kit #spare")

	const none = `is a container and is already on this list with no notes: give this one notes to tell the two apart`
	const same = `is a container and is already on this list with the same notes: give this one different notes to tell the two apart`
	for line, why := range map[string]string{
		"bag": none, "bag in car": none, "bag in kit": none, "bag x2 @packed": none, "car": none, "car in bag": none,
		"kit #spare": same, "kit in bag #spare": same, "kit in car x2 #spare": same,
	} {
		_, err := fx.addErr(trip, line)
		wantConflict(t, "add "+line, err, `"`+strings.Fields(line)[0]+`" `+why)
	}
	fx.want(trip, "car", "bag in car", "socks in bag", "kit #spare")

	// With other notes (exactly: "Spare" is not "spare"), or with none where
	// the one there has some, it is another copy: in the same place or elsewhere.
	fx.add(trip, "bag in car #red")
	fx.add(trip, "bag #blue x2")
	fx.add(trip, "kit")
	fx.add(trip, "kit in car #Spare")
	fx.want(trip, "car", "bag in car", "socks in bag~", "kit #spare", "bag in car #red", "bag x2 #blue", "kit", "kit in car #Spare")

	// Socks in the bag, in the car, in the kit and loose.
	fx.add(trip, "socks in car x2")
	fx.add(trip, "socks in kit~spare x3")
	fx.add(trip, "socks x4")
	fx.want(trip, "car", "bag in car", "socks in bag~", "kit #spare", "bag in car #red", "bag x2 #blue", "kit", "kit in car #Spare",
		"socks in car x2", "socks in kit~spare x3", "socks x4")

	// Another list has its own bag.
	other := fx.list("Other", "bag", "socks in bag")
	_, err := fx.addErr(other, "bag")
	wantConflict(t, "add a second bag to the other list", err, none)
	fx.want(other, "bag", "socks in bag")
}

// Each copy of a container holds its own things: what goes into one is not
// in the other, and the same thing can be in both.
func TestContainerCopiesHoldTheirOwn(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "car", "bag in car #red", "bag #blue")
	red, blue := fx.copyOf(trip, fx.bag, "red"), fx.copyOf(trip, fx.bag, "blue")

	// By the copy's row. The row comes back with both: its parent, and the
	// container's item as ever.
	c := fx.add(trip, "socks in bag~red/lid x2")
	if c.ParentID == nil || *c.ParentID != red || c.ContainerID == nil || *c.ContainerID != fx.bag {
		t.Fatalf("socks in the red bag: %+v", c)
	}
	fx.add(trip, "socks in bag~blue x3")
	fx.add(trip, "comb in bag~blue")
	fx.add(trip, "kit in bag~blue/pocket")
	fx.add(trip, "lamp in kit")
	fx.want(trip, "car", "bag in car #red", "bag #blue", "socks in bag~red/lid x2", "socks in bag~blue x3", "comb in bag~blue", "kit in bag~blue/pocket", "lamp in kit")

	// The item alone does not say which bag: a request has to name the row.
	_, err := fx.addErr(trip, "towel in bag")
	wantValidation(t, "by the item, of two copies", err, `"bag" is on this list more than once: say which one with parent_id (the entry's id)`)
	_, err = fx.move(fx.row(trip, "lamp in kit").ID, fx.bag)
	wantValidation(t, "a move by the item, of two copies", err, `"bag" is on this list more than once`)
	// Both may be sent when they agree; not when they name different things.
	if _, err := fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, map[string]any{"item_id": fx.towel, "parent_id": red, "container_id": fx.bag}))); err != nil {
		t.Fatalf("parent_id with its own container_id: %v", err)
	}
	_, err = fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, map[string]any{"item_id": fx.lamp, "parent_id": red, "container_id": fx.car})))
	wantValidation(t, "parent_id with another container_id", err, "parent_id and container_id name different containers")
	_, err = fx.patchErr(c.ID, mustJSON(t, map[string]any{"parent_id": blue, "container_id": nil}))
	wantValidation(t, "parent_id with a null container_id", err, "parent_id and container_id name different places")
	// A parent has to be a row of this list, and a container.
	other := fx.list("Other", "crate")
	for what, parent := range map[string]int64{"a row of another list": fx.row(other, "crate").ID, "no row": 4242, "no row at all": 1 << 40} {
		_, err = fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, map[string]any{"item_id": fx.lamp, "parent_id": parent})))
		wantValidation(t, what, err, "parent_id: there is no entry")
		_, err = fx.into(c.ID, parent)
		wantValidation(t, what+" (move)", err, "parent_id: there is no entry")
	}
	_, err = fx.st.AddContent(ctx, trip, fields(t, mustJSON(t, map[string]any{"item_id": fx.lamp, "parent_id": c.ID})))
	wantValidation(t, "inside the socks", err, `"socks" is not a container`)

	// The same thing in both is fine; twice in one is a clash, and the
	// message says which bag.
	_, err = fx.addErr(trip, "socks in bag~red x9")
	wantConflict(t, "socks in the red bag again", err, `"socks" is already in "bag" (red) on this list with no notes`)
	// A move from one copy to the other: out of the compartment (unless one
	// is named: they are the same item's), and refused onto the same thing there.
	_, err = fx.into(c.ID, blue)
	wantConflict(t, "socks into the blue bag, which has some", err, `"socks" is already in "bag" (blue) on this list with no notes`)
	comb := fx.row(trip, "comb in bag~blue")
	if got, err := fx.into(comb.ID, red); err != nil || *got.ParentID != red || got.CompartmentID != nil {
		t.Fatalf("comb into the red bag: %+v, %v", got, err)
	}
	if got, err := fx.patchErr(comb.ID, mustJSON(t, map[string]any{"parent_id": blue, "compartment_id": fx.lid})); err != nil || *got.ParentID != blue || *got.CompartmentID != fx.lid {
		t.Fatalf("comb into the blue bag's lid: %+v, %v", got, err)
	}
	// Naming the copy it is in is not a move.
	if got, err := fx.into(comb.ID, blue); err != nil || *got.CompartmentID != fx.lid {
		t.Fatalf("comb into the bag it is in: %+v, %v", got, err)
	}
	fx.want(trip, "car", "bag in car #red", "bag #blue", "socks in bag~red/lid x2", "socks in bag~blue x3", "comb in bag~blue/lid", "kit in bag~blue/pocket", "lamp in kit", "towel in bag~red")

	// A copy's notes are what it is known by: they cannot become another
	// copy's, wherever that is, nor go when another copy has none.
	_, err = fx.patchErr(red, `{"notes": "blue"}`)
	wantConflict(t, "the red bag renamed blue", err, `"bag" is a container and is already on this list with the same notes`)
	fx.add(trip, "bag in car")
	_, err = fx.patchErr(red, `{"notes": null}`)
	wantConflict(t, "the red bag without notes", err, `"bag" is a container and is already on this list with no notes`)
	// Other notes are fine, and what is inside stays inside.
	fx.patch(red, `{"notes": "green"}`)
	// A copy moves with what is in it, to anywhere but into itself, into
	// what it holds, or straight into another copy of its item.
	_, err = fx.into(blue, blue)
	wantValidation(t, "into itself", err, `"bag" cannot be put inside itself`)
	_, err = fx.into(blue, red)
	wantValidation(t, "into another copy of itself", err, `"bag" cannot be put inside itself`)
	_, err = fx.into(blue, fx.row(trip, "kit in bag~blue").ID)
	wantValidation(t, "into the kit inside it", err, `"bag" cannot be moved into "kit", which is inside it`)
	_, err = fx.addErr(trip, "bag in bag~green #nested")
	wantValidation(t, "a new copy inside a copy", err, `"bag" cannot be put inside itself`)
	if _, err := fx.into(blue, fx.row(trip, "car").ID); err != nil {
		t.Fatalf("the blue bag into the car: %v", err)
	}
	// (The kit is in the blue bag, so the red one can go into it.)
	if _, err := fx.into(red, fx.row(trip, "kit in bag~blue").ID); err != nil {
		t.Fatalf("the green bag into the kit: %v", err)
	}
	fx.want(trip, "car", "bag in kit #green", "bag in car #blue", "socks in bag~green/lid x2", "socks in bag~blue x3", "comb in bag~blue/lid", "kit in bag~blue/pocket", "lamp in kit", "towel in bag~green", "bag in car")
	_, err = fx.into(blue, red)
	wantValidation(t, "into a copy of itself that is inside it", err, `"bag" cannot be put inside itself`)
	_, err = fx.into(fx.row(trip, "kit in bag~blue").ID, red)
	wantValidation(t, "the kit into the bag inside it", err, `"kit" cannot be moved into "bag" (green), which is inside it`)

	// Removing a copy takes what is in it, and nothing of the others.
	fx.del(blue, false)
	fx.want(trip, "car", "bag in car")
	fx.add(trip, "bag #x")
	fx.add(trip, "socks in bag~x")
	fx.add(trip, "socks in bag~ #wool")
	fx.add(trip, "kit in bag~x")
	fx.add(trip, "comb in kit")
	// Keeping the contents: they go where the copy was, a container among
	// them with what it holds.
	fx.del(fx.copyOf(trip, fx.bag, "x"), true)
	fx.want(trip, "car", "bag in car", "socks", "socks in bag #wool", "kit", "comb in kit")
}

func TestContentsDuplicatePlacement(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "bag", "socks in bag x2", "socks x3", "kit", "comb in kit")

	const atTop = `"socks" is already at the top level of this list with no notes: change its quantity instead, or give this one notes`
	const inBag = `"socks" is already in "bag" on this list with no notes: change its quantity instead, or give this one notes`
	_, err := fx.addErr(trip, "socks")
	wantConflict(t, "add at the top level again", err, atTop)
	_, err = fx.addErr(trip, "socks in bag x9 pairs @packed")
	wantConflict(t, "add into the bag again", err, inBag)
	// Moving one pile onto the other is the same conflict.
	_, err = fx.move(fx.row(trip, "socks").ID, fx.bag)
	wantConflict(t, "move onto the pile in the bag", err, inBag)
	_, err = fx.move(fx.row(trip, "socks in bag").ID, 0)
	wantConflict(t, "move onto the pile at the top level", err, atTop)
	fx.want(trip, "bag", "socks in bag x2", "socks x3", "kit", "comb in kit")

	// A different place, or another list, is free.
	fx.add(trip, "socks in kit")
	other := fx.list("Other", "bag")
	fx.add(other, "socks in bag")
	fx.add(other, "socks")
	if n := fx.count(`SELECT count(*) FROM List_Contents WHERE Item_ID = $1`, fx.socks); n != 5 {
		t.Fatalf("%d rows of socks, want 5", n)
	}
}

// The notes tell entries of an item in one place apart: the same item can be
// there again with other notes (exactly as written), or with notes beside one
// without, but not with the same notes or with none twice; whatever the
// compartment.
func TestContentsNotesTellEntriesApart(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "bag", "socks in bag/lid #wool", "socks #wool")

	const sameInBag = `"socks" is already in "bag" on this list with the same notes: change its quantity instead, or give this one different notes`
	const noneInBag = `"socks" is already in "bag" on this list with no notes: change its quantity instead, or give this one notes`
	const sameAtTop = `"socks" is already at the top level of this list with the same notes: change its quantity instead, or give this one different notes`
	const noneAtTop = `"socks" is already at the top level of this list with no notes: change its quantity instead, or give this one notes`
	fx.add(trip, "socks in bag x2 #cotton")
	fx.add(trip, "socks in bag/pocket")
	fx.add(trip, "socks in bag #Wool")
	fx.add(trip, "socks x3")
	lines := []string{"bag", "socks in bag/lid #wool", "socks #wool", "socks in bag x2 #cotton", "socks in bag/pocket", "socks in bag #Wool", "socks x3"}
	fx.want(trip, lines...)

	for _, c := range []struct{ line, mention string }{
		{"socks in bag #wool", sameInBag},
		{"socks in bag/pocket x5 #wool", sameInBag},
		{"socks in bag/lid", noneInBag},
		{"socks in bag", noneInBag},
		{"socks #wool", sameAtTop},
		{"socks x2 pairs", noneAtTop},
	} {
		_, err := fx.addErr(trip, c.line)
		wantConflict(t, "add "+c.line, err, c.mention)
	}
	fx.want(trip, lines...)

	// Empty notes are none.
	_, err := fx.st.AddContent(context.Background(), trip, fields(t, mustJSON(t, map[string]any{"item_id": fx.socks, "container_id": fx.bag, "notes": ""})))
	wantConflict(t, "add with empty notes", err, noneInBag)

	// Editing the notes into those of another entry in the same place is the
	// same clash, and changes nothing; into notes of its own, or free ones,
	// it is not.
	cotton := fx.row(trip, "socks in bag #cotton").ID
	for _, c := range []struct{ body, mention string }{
		{`{"notes": "wool"}`, sameInBag},
		{`{"notes": "Wool", "quantity": 9}`, sameInBag},
		{`{"notes": ""}`, noneInBag},
		{`{"notes": null}`, noneInBag},
		{`{"notes": "wool", "compartment_id": null}`, sameInBag},
		{`{"notes": "wool", "container_id": ` + fmt.Sprint(fx.bag) + `}`, sameInBag},
	} {
		_, err := fx.patchErr(cotton, c.body)
		wantConflict(t, "patch "+c.body, err, c.mention)
	}
	_, err = fx.patchErr(fx.row(trip, "socks #wool").ID, `{"notes": null}`)
	wantConflict(t, "notes off at the top level", err, noneAtTop)
	fx.want(trip, lines...)
	fx.patch(cotton, `{"notes": "cotton", "quantity": 4}`)
	fx.patch(cotton, `{"notes": "linen"}`)
	fx.patch(fx.row(trip, "socks in bag #wool").ID, `{"notes": "wool", "compartment_id": `+fmt.Sprint(fx.compartmentID["pocket"])+`}`)
	fx.want(trip, "bag", "socks in bag/pocket #wool", "socks #wool", "socks in bag x4 #linen", "socks in bag/pocket", "socks in bag #Wool", "socks x3")

}

// A move is checked against where the entry ends up, with the notes it ends
// up with: moving next to an entry with the same notes is a clash; moving and
// changing the notes in one go is not, when the new notes are free there.
func TestMoveContentWithNotes(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "bag", "kit", "socks in bag #wool", "socks in bag", "socks #wool", "socks x2", "socks in kit #cotton")
	const sameInBag = `"socks" is already in "bag" on this list with the same notes: change its quantity instead, or give this one different notes`
	const noneInBag = `"socks" is already in "bag" on this list with no notes: change its quantity instead, or give this one notes`
	lines := []string{"bag", "kit", "socks in bag #wool", "socks in bag", "socks #wool", "socks x2", "socks in kit #cotton"}

	_, err := fx.move(fx.row(trip, "socks #wool").ID, fx.bag)
	wantConflict(t, "wool onto wool", err, sameInBag)
	_, err = fx.move(fx.row(trip, "socks #").ID, fx.bag)
	wantConflict(t, "none onto none", err, noneInBag)
	bag := mustJSON(t, fx.bag)
	_, err = fx.patchErr(fx.row(trip, "socks in kit #cotton").ID, `{"container_id": `+bag+`, "notes": ""}`)
	wantConflict(t, "cotton into the bag as none", err, noneInBag)
	_, err = fx.patchErr(fx.row(trip, "socks in kit #cotton").ID, `{"container_id": `+bag+`, "notes": "wool"}`)
	wantConflict(t, "cotton into the bag as wool", err, sameInBag)
	fx.want(trip, lines...)

	// The cotton socks are free in the bag. A move with new notes is checked
	// as a whole: the loose socks without notes can go into the kit as wool
	// ones (though wool socks are loose too), and the loose wool socks into
	// the bag as spare ones (though wool socks are in the bag too).
	if _, err := fx.move(fx.row(trip, "socks in kit #cotton").ID, fx.bag); err != nil {
		t.Fatalf("cotton into the bag: %v", err)
	}
	fx.patch(fx.row(trip, "socks #").ID, `{"container_id": `+mustJSON(t, fx.kit)+`, "notes": "wool"}`)
	fx.patch(fx.row(trip, "socks #wool").ID, `{"container_id": `+bag+`, "notes": "spare"}`)
	fx.want(trip, "bag", "kit", "socks in bag #wool", "socks in bag", "socks in bag #spare", "socks in kit x2 #wool", "socks in bag #cotton")
}

// Rule 3: containers do not hold one another in a circle.
func TestContentsRule3NoCircles(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "car", "bag in car", "kit in bag", "crate in kit", "socks in crate")
	lines := []string{"car", "bag in car", "kit in bag", "crate in kit", "socks in crate"}
	id := func(place string) int64 { return fx.row(trip, place).ID }

	refused := []struct {
		row     string
		into    int64
		mention string
	}{
		{"car", fx.car, `"car" cannot be put inside itself`},
		{"car", fx.bag, `"car" cannot be moved into "bag", which is inside it`},
		{"car", fx.kit, `"car" cannot be moved into "kit", which is inside it`},
		{"car", fx.crate, `"car" cannot be moved into "crate", which is inside it`},
		{"bag in car", fx.kit, `"bag" cannot be moved into "kit", which is inside it`},
		{"bag in car", fx.crate, `"bag" cannot be moved into "crate", which is inside it`},
		{"kit in bag", fx.crate, `"kit" cannot be moved into "crate", which is inside it`},
		{"kit in bag", fx.kit, `"kit" cannot be put inside itself`},
	}
	for _, c := range refused {
		_, err := fx.move(id(c.row), c.into)
		wantValidation(t, fmt.Sprintf("move %q into %s", c.row, fx.itemName[c.into]), err, c.mention)
	}
	fx.want(trip, lines...)

	// What is allowed depends on where things are now: with the crate out
	// of the kit, the kit can go into the crate, and so on round.
	for _, m := range []struct {
		row  string
		into int64
	}{{"crate in kit", fx.car}, {"kit in bag", fx.crate}, {"bag in car", fx.kit}} {
		if _, err := fx.move(id(m.row), m.into); err != nil {
			t.Fatalf("move %q into %s: %v", m.row, fx.itemName[m.into], err)
		}
	}
	fx.want(trip, "car", "bag in kit", "kit in crate", "crate in car", "socks in crate")
	_, err := fx.move(id("crate in car"), fx.bag)
	wantValidation(t, "the circle the other way round", err, `"crate" cannot be moved into "bag", which is inside it`)
	_, err = fx.move(id("car"), fx.bag)
	wantValidation(t, "the car into the bag", err, `"car" cannot be moved into "bag", which is inside it`)
	fx.want(trip, "car", "bag in kit", "kit in crate", "crate in car", "socks in crate")
}

// ---------------------------------------------------------------- move

func TestMoveContent(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "car", "bag in car x2 @packed #blue", "kit in bag", "socks in kit x2", "comb in bag", "crate", "socks in crate")
	bag := fx.row(trip, "bag in car")

	// A container takes what is inside it along: only its own row changes.
	c, err := fx.move(bag.ID, fx.crate)
	want := bag
	want.ParentID, want.ContainerID = fx.parent(trip, fx.crate), &fx.crate
	if err != nil || !reflect.DeepEqual(*c, want) {
		t.Fatalf("moved %+v, %v; want %+v", c, err, want)
	}
	fx.want(trip, "car", "bag in crate x2 @packed #blue", "kit in bag", "socks in kit x2", "comb in bag", "crate", "socks in crate")

	// To the top level with null.
	if c, err = fx.move(bag.ID, 0); err != nil || c.ContainerID != nil {
		t.Fatalf("to the top level: %+v, %v", c, err)
	}
	fx.want(trip, "car", "bag x2 @packed #blue", "kit in bag", "socks in kit x2", "comb in bag", "crate", "socks in crate")

	// Where it already is: nothing to do, at the top level or in a container.
	if c, err = fx.move(bag.ID, 0); err != nil || c.ContainerID != nil {
		t.Fatalf("to the top level again: %+v, %v", c, err)
	}
	kit := fx.row(trip, "kit in bag")
	if c, err = fx.move(kit.ID, fx.bag); err != nil || !reflect.DeepEqual(*c, kit) {
		t.Fatalf("into the bag again: %+v, %v", c, err)
	}

	// A move can come with other changes.
	c = fx.patch(kit.ID, mustJSON(t, map[string]any{"container_id": fx.car, "quantity": 2, "notes": "first aid", "status_id": fx.missing}))
	if c.ID != kit.ID || *c.ContainerID != fx.car || c.Quantity != 2 || *c.Notes != "first aid" || c.StatusID != fx.missing {
		t.Fatalf("moved and changed: %+v", c)
	}
	fx.want(trip, "car", "bag x2 @packed #blue", "kit in car x2 @missing #first aid", "socks in kit x2", "comb in bag", "crate", "socks in crate")

	// Something that is not a container moves on its own, to a free place.
	socks := fx.row(trip, "socks in kit")
	_, err = fx.move(socks.ID, fx.crate)
	wantConflict(t, "onto the socks in the crate", err, `"socks" is already in "crate" on this list with no notes`)
	if c, err = fx.move(socks.ID, fx.bag); err != nil || *c.ContainerID != fx.bag || c.Quantity != 2 {
		t.Fatalf("socks into the bag: %+v, %v", c, err)
	}
	fx.want(trip, "car", "bag x2 @packed #blue", "kit in car x2 @missing #first aid", "socks in bag x2", "comb in bag", "crate", "socks in crate")

	// A refused move takes the rest of the change with it.
	_, err = fx.patchErr(socks.ID, mustJSON(t, map[string]any{"container_id": fx.crate, "quantity": 50}))
	wantConflict(t, "refused move with a quantity", err, "is already in")
	_, err = fx.patchErr(socks.ID, mustJSON(t, map[string]any{"container_id": fx.car, "quantity": 0}))
	wantValidation(t, "move with a bad quantity", err, "quantity must be")
	fx.want(trip, "car", "bag x2 @packed #blue", "kit in car x2 @missing #first aid", "socks in bag x2", "comb in bag", "crate", "socks in crate")
}

// ---------------------------------------------------------------- update

func TestUpdateContentFields(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "bag", "socks in bag x2 pairs @packed #wool")
	row := fx.row(trip, "socks in bag")
	check := func(what string, got *store.Content, want store.Content) {
		t.Helper()
		if !reflect.DeepEqual(*got, want) {
			t.Fatalf("%s:\n got  %s (%+v)\n want %s (%+v)", what, fx.line(*got), *got, fx.line(want), want)
		}
		if stored := fx.row(trip, "socks in bag"); !reflect.DeepEqual(stored, want) {
			t.Fatalf("%s: stored %+v, want %+v", what, stored, want)
		}
	}

	// Each field on its own; what is not sent stays.
	want := row
	want.Quantity = 5
	check("quantity", fx.patch(row.ID, `{"quantity": 5}`), want)
	want.Unit = new("kg")
	check("unit", fx.patch(row.ID, `{"unit": " kg "}`), want)
	want.Notes = new("thick ones")
	check("notes", fx.patch(row.ID, `{"notes": "thick ones  "}`), want)
	want.StatusID = fx.missing
	check("status", fx.patch(row.ID, mustJSON(t, map[string]any{"status_id": fx.missing})), want)
	check("nothing", fx.patch(row.ID, `{}`), want)

	// "" and null both clear unit and notes.
	want.Unit = nil
	check("unit to empty", fx.patch(row.ID, `{"unit": ""}`), want)
	want.Notes = nil
	check("notes to null", fx.patch(row.ID, `{"notes": null}`), want)
	want.Unit, want.Notes = new("l"), new("n")
	check("set again", fx.patch(row.ID, `{"unit": "l", "notes": "n"}`), want)
	want.Unit, want.Notes = nil, nil
	check("unit to null, notes to blank", fx.patch(row.ID, `{"unit": null, "notes": "   "}`), want)

	// The limits.
	want.Unit, want.Notes, want.Quantity = new(strings.Repeat("ü", 127)), new(strings.Repeat("ñ", 255)), 2147483647
	check("at the limits", fx.patch(row.ID, mustJSON(t, map[string]any{"unit": *want.Unit, "notes": *want.Notes, "quantity": want.Quantity})), want)

	bad := []struct{ body, mention string }{
		{`{"unit": "` + strings.Repeat("u", 128) + `"}`, "unit is too long (at most 127 characters)"},
		{`{"notes": "` + strings.Repeat("n", 256) + `"}`, "notes is too long (at most 255 characters)"},
		{`{"unit": 5}`, "unit must be text"},
		{`{"notes": {}}`, "notes must be text"},
		{`{"notes": "a\u0000b"}`, "list entry"},
		{`{"quantity": 0}`, "quantity must be a whole number from 1 up"},
		{`{"quantity": -1}`, "quantity must be a whole number from 1 up"},
		{`{"quantity": null}`, "quantity must be a whole number from 1 up"},
		{`{"quantity": 2147483648}`, "quantity must be a whole number from 1 up"},
		{`{"quantity": 1.5}`, "quantity must be a whole number"},
		{`{"quantity": "many"}`, "quantity must be a whole number"},
		{`{"status_id": null}`, "status_id is required"},
		{`{"status_id": 99}`, "status_id: there is no status 99"},
		{`{"status_id": 40000}`, "status_id: there is no status 40000"},
		{`{"status_id": "p"}`, "status_id must be a whole number"},
		// The item cannot be changed, nor the list.
		{`{"item_id": 1}`, `unknown field "item_id" for a list entry`},
		{`{"list_id": 1}`, `unknown field "list_id"`},
		{`{"id": 1}`, `unknown field "id"`},
		// One bad field refuses the whole change.
		{`{"quantity": 7, "unit": "g", "notes": "x", "status_id": 99}`, "there is no status 99"},
		{`{"container_id": null, "quantity": 0}`, "quantity must be"},
	}
	for _, c := range bad {
		_, err := fx.patchErr(row.ID, c.body)
		wantValidation(t, "patch "+c.body, err, c.mention)
	}
	if stored := fx.row(trip, "socks in bag"); !reflect.DeepEqual(stored, want) {
		t.Fatalf("refused changes changed the row: %+v, want %+v", stored, want)
	}

	// A row that is not there; but an unknown field is refused first.
	for _, id := range []int64{999, 0, -1, pastInt} {
		_, err := fx.patchErr(id, `{"quantity": 2}`)
		wantNotFound(t, fmt.Sprintf("patch row %d", id), err)
	}
	_, err := fx.patchErr(999, `{"item_id": 1}`)
	wantValidation(t, "unknown field for a missing row", err, "unknown field")
	fx.del(row.ID, false)
	_, err = fx.patchErr(row.ID, `{"quantity": 2}`)
	wantNotFound(t, "patch a deleted row", err)
}

// ---------------------------------------------------------------- delete

func TestDeleteContentRemovesWhatIsInside(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip",
		"car", "bag in car", "kit in bag", "crate in kit", "socks in crate", "comb in kit",
		"lamp in car", "towel", "socks in bag", "socks")
	other := fx.list("Other", "bag", "kit in bag", "socks in kit")

	// The bag goes with everything in it, at every depth; what was beside
	// it stays, and so does the bag on the other list.
	fx.del(fx.row(trip, "bag in car").ID, false)
	fx.want(trip, "car", "lamp in car", "towel", "socks")
	fx.want(other, "bag", "kit in bag", "socks in kit")

	// Something with nothing in it goes alone.
	fx.del(fx.row(trip, "lamp in car").ID, false)
	fx.want(trip, "car", "towel", "socks")
	fx.del(fx.row(trip, "car").ID, false)
	fx.want(trip, "towel", "socks")

	// From the top of a tree, the whole tree.
	fx.del(fx.row(other, "bag").ID, false)
	fx.want(other)

	towel := fx.row(trip, "towel").ID
	fx.del(towel, false)
	for _, keep := range []bool{false, true} {
		wantNotFound(t, "delete a deleted row", fx.st.DeleteContent(ctx, towel, keep))
		for _, id := range []int64{999, 0, -1, pastInt} {
			wantNotFound(t, fmt.Sprintf("delete row %d", id), fx.st.DeleteContent(ctx, id, keep))
		}
	}
	fx.want(trip, "socks")
}

func TestDeleteContentKeepingWhatIsInside(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "car", "bag in car", "kit in bag x2 #spare", "socks in kit", "comb in bag x3 @packed", "lamp in car", "towel", "crate in car")

	// What was directly in the bag is now in the car, as it was; what is
	// deeper stays in its own container.
	fx.del(fx.row(trip, "bag in car").ID, true)
	fx.want(trip, "car", "kit in car x2 #spare", "socks in kit", "comb in car x3 @packed", "lamp in car", "towel", "crate in car")

	// From the top level, the contents come up to the top level.
	fx.del(fx.row(trip, "car").ID, true)
	fx.want(trip, "kit x2 #spare", "socks in kit", "comb x3 @packed", "lamp", "towel", "crate")

	// With nothing inside there is nothing to keep.
	fx.del(fx.row(trip, "crate").ID, true)
	fx.del(fx.row(trip, "towel").ID, true)
	fx.want(trip, "kit x2 #spare", "socks in kit", "comb x3 @packed", "lamp")
}

func TestDeleteContentKeepConflict(t *testing.T) {
	fx := newFx(t)
	const clash = `the contents cannot be kept: "socks" is already in the place they would move to, and neither has notes: give one of them notes first`

	// The socks in the bag cannot come up into the car: there are socks there.
	trip := fx.list("Trip", "car", "bag in car", "socks in bag x2", "comb in bag", "socks in car x3")
	lines := []string{"car", "bag in car", "socks in bag x2", "comb in bag", "socks in car x3"}
	err := fx.st.DeleteContent(context.Background(), fx.row(trip, "bag in car").ID, true)
	wantConflict(t, "keep into the car", err, clash)
	fx.want(trip, lines...)

	// The same at the top level.
	day := fx.list("Day", "bag", "socks in bag", "socks", "kit in bag", "lamp in kit")
	err = fx.st.DeleteContent(context.Background(), fx.row(day, "bag").ID, true)
	wantConflict(t, "keep at the top level", err, clash)
	fx.want(day, "bag", "socks in bag", "socks", "kit in bag", "lamp in kit")

	// With the other pile gone, the contents can be kept...
	fx.del(fx.row(trip, "socks in car").ID, false)
	fx.del(fx.row(trip, "bag in car").ID, true)
	fx.want(trip, "car", "socks in car x2", "comb in car")
	// ...and removing them with the container was never in question.
	fx.del(fx.row(day, "bag").ID, false)
	fx.want(day, "socks")

	// Entries with other notes are no clash; with the same notes they are.
	wool := fx.list("Wool", "car", "bag in car", "socks in bag #wool", "socks in bag #cotton", "socks in car #Wool", "socks in car")
	fx.del(fx.row(wool, "bag in car").ID, true)
	fx.want(wool, "car", "socks in car #wool", "socks in car #cotton", "socks in car #Wool", "socks in car")
	fx.add(wool, "bag in car")
	fx.add(wool, "socks in bag #cotton")
	err = fx.st.DeleteContent(context.Background(), fx.row(wool, "bag in car").ID, true)
	wantConflict(t, "keep cotton onto cotton", err,
		`the contents cannot be kept: "socks" is already in the place they would move to, with the same notes: give one of them different notes first`)
}

// Deleting one of several rows of the same item removes that row only.
func TestDeleteContentOfARepeatedItem(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "bag", "kit in bag", "socks in bag x2", "socks in kit x3", "socks x4", "comb in kit")
	other := fx.list("Other", "socks x5")

	fx.del(fx.row(trip, "socks in kit").ID, false)
	fx.want(trip, "bag", "kit in bag", "socks in bag x2", "socks x4", "comb in kit")
	fx.del(fx.row(trip, "socks").ID, true)
	fx.want(trip, "bag", "kit in bag", "socks in bag x2", "comb in kit")
	fx.del(fx.row(trip, "socks in bag").ID, false)
	fx.want(trip, "bag", "kit in bag", "comb in kit")
	fx.want(other, "socks x5")
}

// ---------------------------------------------------------------- at the same time

// Changes to one list do not interleave: of several attempts at once to put
// the same container on a list with the same notes (here none), in different
// places, exactly one succeeds. (The database alone would let them all in:
// that copies differ in their notes list-wide is the store's rule.)
func TestConcurrentAddsKeepAContainerOnce(t *testing.T) {
	fx := newFx(t)
	trip := fx.list("Trip", "car", "bag in car", "crate")
	lines := []string{"kit", "kit in car", "kit in bag", "kit in crate", "kit x2", "kit in car x3", "kit in bag x4", "kit in crate x5"}

	errs := make([]error, len(lines))
	var wg sync.WaitGroup
	for i, line := range lines {
		body := fields(t, mustJSON(t, fx.entry(line)))
		wg.Go(func() {
			_, errs[i] = fx.st.AddContent(context.Background(), trip, body)
		})
	}
	wg.Wait()

	added := 0
	for i, err := range errs {
		switch {
		case err == nil:
			added++
		case !isConflict(err):
			t.Errorf("add %q: want success or a conflict, got %v", lines[i], err)
		}
	}
	if n := fx.count(`SELECT count(*) FROM List_Contents WHERE List_ID = $1 AND Item_ID = $2`, trip, fx.kit); added != 1 || n != 1 {
		t.Fatalf("%d adds succeeded and the kit is on the list %d times; want 1 and 1", added, n)
	}
}
