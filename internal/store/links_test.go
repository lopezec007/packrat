package store_test

import (
	"context"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"

	"packrat/internal/store"
)

// link makes a list link others, and has to work.
func (f *fx) link(list int64, sources ...int64) *store.ListDetail {
	f.t.Helper()
	d, err := f.st.LinkLists(context.Background(), list, sources)
	if err != nil {
		f.t.Fatalf("list %d links %v: %v", list, sources, err)
	}
	return d
}

func (f *fx) unlink(list, source int64) *store.ListDetail {
	f.t.Helper()
	d, err := f.st.UnlinkList(context.Background(), list, source)
	if err != nil {
		f.t.Fatalf("list %d stops linking %d: %v", list, source, err)
	}
	return d
}

// setLinked changes a linked entry on a list, and has to work.
func (f *fx) setLinked(list, content int64, js string) *store.LinkedEntry {
	f.t.Helper()
	e, err := f.st.UpdateLinked(context.Background(), list, content, fields(f.t, js))
	if err != nil {
		f.t.Fatalf("linked entry %d on list %d %s: %v", content, list, js, err)
	}
	return e
}

// linkedLines writes what a list shows of the lists it links, one string a
// list: "Name: row, row" (rows as lines writes them, with the list's own
// status and notes for each), "Name (through another): ..." for a list it
// does not link itself.
func (f *fx) linkedLines(d *store.ListDetail) []string {
	f.t.Helper()
	out := []string{}
	for _, l := range d.Linked {
		rows := make([]store.Content, len(l.Contents))
		for i, e := range l.Contents {
			rows[i] = e.Content
			if e.ListID != l.ListID {
				f.t.Fatalf("an entry of list %d among list %d's: %+v", e.ListID, l.ListID, e)
			}
		}
		s := l.Name
		if !l.Direct {
			s += " (through another)"
		}
		out = append(out, s+": "+strings.Join(f.lines(rows), ", "))
	}
	return out
}

func (f *fx) wantLinked(list int64, want ...string) *store.ListDetail {
	f.t.Helper()
	if want == nil {
		want = []string{}
	}
	d := f.get(list)
	if got := f.linkedLines(d); !reflect.DeepEqual(got, want) {
		f.t.Errorf("list %q shows of the lists it links:\n got  %q\n want %q", d.Name, got, want)
	}
	return d
}

// linkEntries counts the rows of List_Link_Entries.
func (f *fx) linkEntries() int {
	f.t.Helper()
	var n int
	if err := f.st.Pool.QueryRow(context.Background(), `SELECT count(*) FROM List_Link_Entries`).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

// A linked list's entries are on the linking list as they are on their own,
// at the default status and with their own notes until the linking list
// says otherwise; they count among its rows, and the summaries say who links
// whom.
func TestLinkListsShowsWhatTheSourceHas(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	toiletries := fx.list("Toiletries", "bag @packed", "comb in bag/lid #travel", "towel x2 @missing")
	trip := fx.list("Trip", "socks @packed")
	other := fx.list("Other")

	d := fx.link(trip, toiletries)
	if !reflect.DeepEqual(d.Links, []int64{toiletries}) || d.LinkedBy != 0 {
		t.Fatalf("the trip's links: %v, linked by %d", d.Links, d.LinkedBy)
	}
	fx.wantLinked(trip, "Toiletries: bag, comb in bag/lid #travel, towel x2")
	// Each entry is the source's row (its id, list, place), with the linking
	// list's status and notes, and the source's notes beside them.
	src := fx.get(toiletries).Contents
	for i, e := range d.Linked[0].Contents {
		want := src[i]
		want.StatusID = fx.stored
		if !reflect.DeepEqual(e.Content, want) || !reflect.DeepEqual(e.SourceNotes, src[i].Notes) {
			t.Errorf("linked entry %d: %+v (source notes %v), want %+v", i, e.Content, e.SourceNotes, want)
		}
	}
	// The own entries are as they were; the counts take in the linked ones.
	fx.want(trip, "socks @packed")
	if d.Rows != 4 || !reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.packed: 1, fx.stored: 3}) {
		t.Errorf("the trip's counts: %d %v", d.Rows, d.StatusCounts)
	}
	// The source is not changed, and knows it is linked.
	s := fx.get(toiletries)
	fx.want(toiletries, "bag @packed", "comb in bag/lid #travel", "towel x2 @missing")
	if s.LinkedBy != 1 || len(s.Links) != 0 || len(s.Linked) != 0 || s.Rows != 3 {
		t.Errorf("the source: links %v, linked by %d, linked %v, rows %d", s.Links, s.LinkedBy, s.Linked, s.Rows)
	}

	// The listing says the same as GetList.
	lists, err := fx.st.ListLists(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range lists {
		if want := fx.get(l.ID).List; !reflect.DeepEqual(l, want) {
			t.Errorf("listing of %q:\n got  %+v\n want %+v", l.Name, l, want)
		}
	}
	if o := fx.get(other); o.Links == nil || len(o.Links) != 0 || o.Linked == nil || len(o.Linked) != 0 {
		t.Errorf("a list with no links: %+v", o)
	}

	// Linking again, or with repeats, changes nothing.
	if d := fx.link(trip, toiletries, toiletries); !reflect.DeepEqual(d.Links, []int64{toiletries}) || len(d.Linked) != 1 {
		t.Errorf("linked again: %v %v", d.Links, fx.linkedLines(d))
	}
}

// Links are followed through other lists, each list once and never the list
// itself, so links in a circle are harmless. The lists linked directly come
// first, then the others, each by name.
func TestLinksAreFollowedAndCirclesAreHarmless(t *testing.T) {
	fx := newFx(t)
	a := fx.list("A", "socks")
	b := fx.list("b", "comb")
	c := fx.list("C", "lamp")
	d := fx.list("D", "towel")
	e := fx.list("e")
	fx.link(a, d, b)
	fx.link(b, c, a) // a circle: A links B, B links A
	fx.link(c, d)
	fx.link(d, b)

	fx.wantLinked(a, "b: comb", "D: towel", "C (through another): lamp")
	fx.wantLinked(b, "A: socks", "C: lamp", "D (through another): towel")
	fx.wantLinked(c, "D: towel", "A (through another): socks", "b (through another): comb")
	fx.wantLinked(e)
	got := fx.get(a)
	if got.Rows != 4 || !reflect.DeepEqual(got.Links, []int64{b, d}) || got.LinkedBy != 1 {
		t.Errorf("A: rows %d, links %v, linked by %d", got.Rows, got.Links, got.LinkedBy)
	}
	if got := fx.get(d); got.LinkedBy != 2 || got.Rows != 4 {
		t.Errorf("D: linked by %d, rows %d", got.LinkedBy, got.Rows)
	}
	lists, err := fx.st.ListLists(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range lists {
		if want := fx.get(l.ID).List; !reflect.DeepEqual(l, want) {
			t.Errorf("listing of %q:\n got  %+v\n want %+v", l.Name, l, want)
		}
	}
}

func TestLinkListsRefused(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip")
	other := fx.list("Other")
	for _, c := range []struct {
		what    string
		sources []int64
		mention string
	}{
		{"nothing", nil, "sources: name at least one list to link"},
		{"an empty list", []int64{}, "sources: name at least one list to link"},
		{"itself", []int64{other, trip}, "sources: a list cannot link itself"},
		{"a list that is not there", []int64{other, 999}, "sources: there is no list 999"},
		{"an id past smallint", []int64{pastSmallint}, "sources: there is no list 40000"},
	} {
		_, err := fx.st.LinkLists(ctx, trip, c.sources)
		wantValidation(t, c.what, err, c.mention)
	}
	_, err := fx.st.LinkLists(ctx, 999, []int64{trip})
	wantNotFound(t, "a list that is not there links", err)
	_, err = fx.st.LinkLists(ctx, pastSmallint, []int64{trip})
	wantNotFound(t, "a list past smallint links", err)
	if d := fx.get(trip); len(d.Links) != 0 || fx.get(other).LinkedBy != 0 {
		t.Errorf("a refused link was made: %v", d.Links)
	}
}

// The linking list has a status and notes of its own for each linked entry;
// the entry itself, and what other lists say of it, stay as they are.
func TestUpdateLinked(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	kit := fx.list("Kit", "bag", "comb in bag #travel", "towel @packed")
	trip := fx.list("Trip", "socks")
	camp := fx.list("Camp")
	fx.link(trip, kit)
	fx.link(camp, kit)
	comb, towel := fx.row(kit, "comb in bag").ID, fx.row(kit, "towel").ID

	e := fx.setLinked(trip, comb, `{"status_id": 2, "notes": "  the blue one  "}`)
	if e.ID != comb || e.ListID != kit || e.StatusID != fx.packed || *e.Notes != "the blue one" || *e.SourceNotes != "travel" {
		t.Fatalf("PATCH a linked entry: %+v", e)
	}
	fx.setLinked(trip, towel, `{"status_id": 3}`)
	fx.wantLinked(trip, "Kit: bag, comb in bag @packed #the blue one, towel @missing")
	fx.wantLinked(camp, "Kit: bag, comb in bag #travel, towel")
	fx.want(kit, "bag", "comb in bag #travel", "towel @packed")
	if d := fx.get(trip); !reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.stored: 2, fx.packed: 1, fx.missing: 1}) {
		t.Errorf("the trip's counts: %v", d.StatusCounts)
	}

	// One field leaves the other alone; "" and null show the entry's own
	// notes again.
	if e := fx.setLinked(trip, comb, `{"notes": "spare"}`); e.StatusID != fx.packed || *e.Notes != "spare" {
		t.Errorf("PATCH the notes alone: %+v", e)
	}
	if e := fx.setLinked(trip, comb, `{"notes": ""}`); e.StatusID != fx.packed || *e.Notes != "travel" {
		t.Errorf("PATCH the notes away: %+v", e)
	}
	fx.setLinked(trip, comb, `{"notes": "x"}`)
	if e := fx.setLinked(trip, comb, `{"notes": null}`); *e.Notes != "travel" {
		t.Errorf("PATCH the notes to null: %+v", e)
	}
	if e := fx.setLinked(trip, comb, `{}`); e.StatusID != fx.packed || *e.Notes != "travel" {
		t.Errorf("PATCH nothing: %+v", e)
	}
	// An entry without notes of its own, given some and then none.
	bag := fx.row(kit, "bag").ID
	if e := fx.setLinked(camp, bag, `{"notes": "big"}`); *e.Notes != "big" || e.SourceNotes != nil || e.StatusID != fx.stored {
		t.Errorf("notes for an entry that has none: %+v", e)
	}
	if e := fx.setLinked(camp, bag, `{"notes": "  "}`); e.Notes != nil {
		t.Errorf("notes away again: %+v", e)
	}
	// Rows that say nothing are not kept: the trip's comb and towel.
	if n := fx.linkEntries(); n != 2 {
		t.Errorf("%d rows of linked entries, want 2", n)
	}

	for _, c := range []struct{ what, js, mention string }{
		{"an unknown field", `{"quantity": 2}`, `unknown field "quantity" for a linked entry`},
		{"an unknown field with a known one", `{"status_id": 1, "item_id": 2}`, `unknown field "item_id"`},
		{"notes too long", `{"notes": "` + strings.Repeat("n", 256) + `"}`, "notes is too long (at most 255 characters)"},
		{"notes not text", `{"notes": 7}`, "notes must be text"},
		{"a status that is not there", `{"status_id": 99}`, "status_id: there is no status 99"},
		{"a status past smallint", `{"status_id": 40000}`, "status_id: there is no status 40000"},
		{"no status", `{"status_id": null}`, "status_id is required"},
		{"a status that is not a number", `{"status_id": "2"}`, "status_id must be a whole number"},
	} {
		_, err := fx.st.UpdateLinked(ctx, trip, comb, fields(t, c.js))
		wantValidation(t, c.what, err, c.mention)
	}
	other := fx.list("Other", "lamp")
	own := fx.row(trip, "socks").ID
	for _, c := range []struct {
		what          string
		list, content int64
	}{
		{"the list's own entry", trip, own},
		{"an entry of a list it does not link", trip, fx.row(other, "lamp").ID},
		{"an entry that is not there", trip, 99999},
		{"an entry past int", trip, pastInt},
		{"a list that is not there", 999, comb},
		{"a list past smallint", pastSmallint, comb},
		{"an entry of the list itself, seen from the list", kit, comb},
	} {
		_, err := fx.st.UpdateLinked(ctx, c.list, c.content, fields(t, `{"status_id": 2}`))
		wantNotFound(t, c.what, err)
	}
	fx.wantLinked(trip, "Kit: bag, comb in bag @packed #travel, towel @missing")
	fx.want(trip, "socks")
}

// The linking list sees every change to a linked list at once, and keeps
// what it said about the entries that are still there.
func TestLinkedListsFollowTheirSource(t *testing.T) {
	fx := newFx(t)
	kit := fx.list("Kit", "bag", "comb in bag", "towel")
	trip := fx.list("Trip")
	fx.link(trip, kit)
	comb, towel := fx.row(kit, "comb in bag").ID, fx.row(kit, "towel").ID
	fx.setLinked(trip, comb, `{"status_id": 2, "notes": "blue"}`)
	fx.setLinked(trip, towel, `{"status_id": 3}`)

	fx.add(kit, "socks in bag x2 #wool")
	fx.patch(comb, `{"quantity": 3, "notes": "travel", "status_id": 3}`)
	fx.del(towel, false)
	fx.wantLinked(trip, "Kit: bag, comb in bag x3 @packed #blue, socks in bag x2 #wool")
	if e := fx.get(trip).Linked[0].Contents[1]; *e.SourceNotes != "travel" {
		t.Errorf("the source's notes: %+v", e)
	}
	// The towel's row went with it.
	if n := fx.linkEntries(); n != 1 {
		t.Errorf("%d rows of linked entries, want 1", n)
	}
	// Moved on its own list, an entry is where it is now.
	fx.add(kit, "lamp")
	if _, err := fx.move(comb, 0); err != nil {
		t.Fatal(err)
	}
	fx.wantLinked(trip, "Kit: bag, comb x3 @packed #blue, socks in bag x2 #wool, lamp")
	// Taking the bag off takes what is in it.
	fx.del(fx.row(kit, "bag").ID, false)
	fx.wantLinked(trip, "Kit: comb x3 @packed #blue, lamp")
	if d := fx.get(trip); d.Rows != 2 || !reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.packed: 1, fx.stored: 1}) {
		t.Errorf("the trip's counts: %d %v", d.Rows, d.StatusCounts)
	}
}

// Unlinking takes away a list linked directly, and with it what the list
// kept for entries it reaches no more, there and on every list that reached
// them through it.
func TestUnlinkList(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	a := fx.list("A")
	b := fx.list("B", "comb")
	c := fx.list("C", "lamp")
	z := fx.list("Z", "towel")
	fx.link(a, b, c, z)
	fx.link(b, c)
	comb, lamp, towel := fx.row(b, "comb").ID, fx.row(c, "lamp").ID, fx.row(z, "towel").ID
	fx.setLinked(a, comb, `{"status_id": 2}`)
	fx.setLinked(a, lamp, `{"status_id": 3}`)
	fx.setLinked(a, towel, `{"notes": "big"}`)
	fx.setLinked(b, lamp, `{"status_id": 2}`)

	// C is still reached through B: what A says of the lamp stays.
	d := fx.unlink(a, c)
	if !reflect.DeepEqual(d.Links, []int64{b, z}) {
		t.Errorf("A's links: %v", d.Links)
	}
	fx.wantLinked(a, "B: comb @packed", "Z: towel #big", "C (through another): lamp @missing")
	if n := fx.linkEntries(); n != 4 {
		t.Errorf("%d rows of linked entries, want 4", n)
	}
	// A list reached only through another is not linked: nothing to unlink.
	fx.link(a, c)
	fx.unlink(b, c)
	_, err := fx.st.UnlinkList(ctx, b, c)
	wantNotFound(t, "unlink a list no longer linked", err)
	fx.unlink(a, c)
	fx.wantLinked(a, "B: comb @packed", "Z: towel #big")
	fx.wantLinked(b)
	// B's lamp and A's went with the links that reached it.
	if n := fx.linkEntries(); n != 2 {
		t.Errorf("%d rows of linked entries, want 2", n)
	}
	// Linked again, the lamp starts afresh.
	fx.link(a, c)
	fx.wantLinked(a, "B: comb @packed", "C: lamp", "Z: towel #big")

	for _, x := range []struct {
		what         string
		list, source int64
	}{
		{"a list it does not link", c, a},
		{"itself", a, a},
		{"a list that is not there", a, 999},
		{"a source past smallint", a, pastSmallint},
		{"from a list that is not there", 999, a},
		{"from a list past smallint", pastSmallint, a},
	} {
		_, err := fx.st.UnlinkList(ctx, x.list, x.source)
		wantNotFound(t, x.what, err)
	}
	if d := fx.get(a); !reflect.DeepEqual(d.Links, []int64{b, c, z}) {
		t.Errorf("A's links after the refused unlinks: %v", d.Links)
	}
}

// Giving every entry of a list a status gives it to the linked entries too,
// on that list alone, and keeps their notes.
func TestSetAllStatusesOfLinkedEntries(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	kit := fx.list("Kit", "bag @missing", "comb in bag")
	more := fx.list("More", "lamp")
	trip := fx.list("Trip", "socks")
	camp := fx.list("Camp")
	fx.link(trip, kit)
	fx.link(kit, more)
	fx.link(camp, kit)
	fx.setLinked(trip, fx.row(kit, "comb in bag").ID, `{"notes": "blue", "status_id": 3}`)

	d, err := fx.st.SetAllStatuses(ctx, trip, fx.packed)
	if err != nil {
		t.Fatal(err)
	}
	if d.Rows != 4 || !reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.packed: 4}) {
		t.Errorf("the trip's counts: %d %v", d.Rows, d.StatusCounts)
	}
	fx.want(trip, "socks @packed")
	fx.wantLinked(trip, "Kit: bag @packed, comb in bag @packed #blue", "More (through another): lamp @packed")
	fx.want(kit, "bag @missing", "comb in bag")
	fx.wantLinked(kit, "More: lamp")
	fx.wantLinked(camp, "Kit: bag, comb in bag", "More (through another): lamp")
	// Back to the default status: the rows stay, saying so.
	if _, err := fx.st.SetAllStatuses(ctx, trip, fx.stored); err != nil {
		t.Fatal(err)
	}
	fx.wantLinked(trip, "Kit: bag, comb in bag #blue", "More (through another): lamp")
}

// A list made from others, or one they are imported into, links what they
// link; what is copied is their own entries, as before, at the default
// status.
func TestCopiesCarryLinks(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	toiletries := fx.list("Toiletries", "comb")
	first := fx.list("First Aid", "lamp")
	deep := fx.list("Deep", "crate")
	fx.link(toiletries, deep)
	camp := fx.list("Camp", "bag", "socks in bag")
	fx.link(camp, toiletries, first)
	city := fx.list("City", "towel @packed")
	fx.link(city, toiletries)
	fx.setLinked(camp, fx.row(toiletries, "comb").ID, `{"status_id": 2}`)

	p, err := fx.st.PreviewMerge(ctx, []int64{camp, city})
	if err != nil || p.Rows != 3 || p.Linked != 2 {
		t.Fatalf("preview: %+v, %v", p, err)
	}
	d, err := fx.st.CreateList(ctx, store.NewList{Name: "Both", Sources: []int64{camp, city}})
	if err != nil {
		t.Fatal(err)
	}
	fx.want(d.ID, "bag", "socks in bag", "towel")
	if !reflect.DeepEqual(d.Links, []int64{toiletries, first}) {
		t.Errorf("the copy's links: %v", d.Links)
	}
	// What the camp list said of the comb is the camp list's.
	fx.wantLinked(d.ID, "First Aid: lamp", "Toiletries: comb", "Deep (through another): crate")
	// A copy of a list that links nothing links nothing.
	if d, err := fx.st.CreateList(ctx, store.NewList{Name: "Plain", Sources: []int64{first}}); err != nil || len(d.Links) != 0 {
		t.Errorf("a copy of a list with no links: %v, %v", d, err)
	}
	if p, err := fx.st.PreviewMerge(ctx, []int64{first}); err != nil || p.Linked != 0 {
		t.Errorf("preview of a list with no links: %+v, %v", p, err)
	}

	// An import adds the links the list lacks, never one to itself.
	trip := fx.list("Trip", "socks")
	fx.link(trip, first)
	fx.link(first, trip) // the first-aid list links the trip back
	pv, err := fx.st.PreviewImport(ctx, trip, []int64{camp, first})
	if err != nil || pv.Added != 3 || pv.Linked != 1 || pv.List != nil {
		t.Fatalf("preview of the import: %+v, %v", pv, err)
	}
	if d := fx.get(trip); !reflect.DeepEqual(d.Links, []int64{first}) {
		t.Fatalf("the preview linked: %v", d.Links)
	}
	im, err := fx.st.ImportLists(ctx, trip, []int64{camp, first})
	if err != nil || im.Added != 3 || im.Linked != 1 {
		t.Fatalf("import: %+v, %v", im, err)
	}
	if !reflect.DeepEqual(im.List.Links, []int64{toiletries, first}) {
		t.Errorf("the trip's links after the import: %v", im.List.Links)
	}
	fx.want(trip, "socks", "bag", "socks in bag", "lamp")
	if again, err := fx.st.ImportLists(ctx, trip, []int64{camp, first}); err != nil || again.Linked != 0 {
		t.Errorf("import again: %+v, %v", again, err)
	}
}

// Deleting a list takes its links, both ways, and what was kept of its
// entries and by it; lists that reached others only through it lose what
// they kept for those.
func TestDeleteListTakesItsLinks(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	a := fx.list("A", "socks")
	b := fx.list("B", "comb")
	c := fx.list("C", "lamp")
	fx.link(a, b)
	fx.link(b, c, a)
	fx.setLinked(a, fx.row(b, "comb").ID, `{"status_id": 2}`)
	fx.setLinked(a, fx.row(c, "lamp").ID, `{"status_id": 2}`)
	fx.setLinked(b, fx.row(c, "lamp").ID, `{"notes": "x"}`)
	fx.setLinked(b, fx.row(a, "socks").ID, `{"status_id": 3}`)

	if err := fx.st.DeleteList(ctx, b); err != nil {
		t.Fatal(err)
	}
	var links int
	if err := fx.st.Pool.QueryRow(ctx, `SELECT count(*) FROM List_Links`).Scan(&links); err != nil || links != 0 {
		t.Errorf("%d links left, %v; want none", links, err)
	}
	if n := fx.linkEntries(); n != 0 {
		t.Errorf("%d rows of linked entries left, want none", n)
	}
	if d := fx.wantLinked(a); d.Rows != 1 || len(d.Links) != 0 || d.LinkedBy != 0 {
		t.Errorf("A after B went: %+v", d)
	}
	if d := fx.get(c); d.LinkedBy != 0 {
		t.Errorf("C after B went: %+v", d)
	}
}

// A status that linked entries have is in use: counted, and not deleted.
func TestStatusInUseOnLinkedEntries(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	statuses := store.RefTableByKey("statuses")
	bought := rowID(newStatus(t, fx.st, "Bought", "b"))
	kit := fx.list("Kit", "comb")
	trip := fx.list("Trip")
	fx.link(trip, kit)
	comb := fx.row(kit, "comb").ID
	fx.setLinked(trip, comb, mustJSON(t, map[string]any{"status_id": bought}))

	useCount := func() int64 {
		t.Helper()
		return num(rowNamed(mustList(t, fx.st, "statuses"), "Bought")["use_count"])
	}
	if n := useCount(); n != 1 {
		t.Errorf("use_count of a status on a linked entry: %d, want 1", n)
	}
	fx.add(kit, "lamp @packed")
	fx.patch(comb, mustJSON(t, map[string]any{"status_id": bought}))
	if n := useCount(); n != 2 {
		t.Errorf("use_count with an entry of its own too: %d, want 2", n)
	}
	fx.patch(comb, `{"status_id": 1}`)
	wantConflict(t, "delete a status that only linked entries have", fx.st.DeleteRef(ctx, statuses, bought),
		"this status is in use on a list, for entries it shows from a list it links: give those entries another status first")
	fx.setLinked(trip, comb, `{"status_id": 1}`)
	if n := useCount(); n != 0 {
		t.Errorf("use_count after: %d, want 0", n)
	}
	if err := fx.st.DeleteRef(ctx, statuses, bought); err != nil {
		t.Errorf("delete the status no one has: %v", err)
	}
}

// Two lists linking each other at the same moment both get their link.
func TestLinkListsBothWaysAtOnce(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	a := fx.list("A", "socks")
	b := fx.list("B", "comb")
	var wg sync.WaitGroup
	errs := make([]error, 20)
	for i := range errs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			from, to := a, b
			if i%2 == 1 {
				from, to = b, a
			}
			_, errs[i] = fx.st.LinkLists(ctx, from, []int64{to})
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("link %d: %v", i, err)
		}
	}
	got := []string{}
	for _, l := range fx.get(a).Linked {
		got = append(got, l.Name)
	}
	for _, l := range fx.get(b).Linked {
		got = append(got, l.Name)
	}
	sort.Strings(got)
	if !reflect.DeepEqual(got, []string{"A", "B"}) {
		t.Errorf("each shows the other: %v", got)
	}
}
