package store_test

import (
	"context"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"packrat/internal/store"
	"packrat/internal/testdb"
)

// fx is a store with a small library to pack: four containers and four
// things that are not, all in one category and stored nowhere. Three
// of the containers have compartments: the bag a lid and a pocket, the car a
// boot, the kit a mesh.
type fx struct {
	t  *testing.T
	st *store.Store

	category                 int64
	car, bag, kit, crate     int64 // containers
	socks, comb, lamp, towel int64 // not containers
	lid, pocket, boot, mesh  int64 // compartments: of the bag, the bag, the car, the kit
	stored, packed, missing  int64 // the seeded statuses; stored is the one new rows start with

	itemID          map[string]int64
	itemName        map[int64]string
	compartmentID   map[string]int64
	compartmentName map[int64]string
	statusID        map[string]int64
	statusName      map[int64]string
}

func newFx(t *testing.T) *fx {
	t.Helper()
	st := testdb.New(t)
	f := &fx{t: t, st: st, itemID: map[string]int64{}, itemName: map[int64]string{},
		compartmentID: map[string]int64{}, compartmentName: map[int64]string{}}
	f.category = rowID(mustCreate(t, st, "item_categories", `{"name": "Gear"}`))
	item := func(name string, container bool) int64 {
		id := rowID(mustCreate(t, st, "items", mustJSON(t, map[string]any{
			"name": name, "item_category_id": f.category, "is_container": container,
		})))
		f.itemID[name], f.itemName[id] = id, name
		return id
	}
	f.car, f.bag, f.kit, f.crate = item("car", true), item("bag", true), item("kit", true), item("crate", true)
	f.socks, f.comb, f.lamp, f.towel = item("socks", false), item("comb", false), item("lamp", false), item("towel", false)
	compartment := func(container int64, name string) int64 {
		id := rowID(mustCreate(t, st, "compartments", mustJSON(t, map[string]any{"item_id": container, "name": name})))
		f.compartmentID[name], f.compartmentName[id] = id, name
		return id
	}
	f.lid, f.pocket, f.boot, f.mesh = compartment(f.bag, "lid"), compartment(f.bag, "pocket"), compartment(f.car, "boot"), compartment(f.kit, "mesh")
	f.stored, f.packed, f.missing = 1, 2, 3
	f.statusID = map[string]int64{"stored": f.stored, "packed": f.packed, "missing": f.missing}
	f.statusName = map[int64]string{f.stored: "stored", f.packed: "packed", f.missing: "missing"}
	return f
}

// Rows are written as one line each, as in merge_test.go:
//
//	item [in container[~notes][/compartment]] [xQUANTITY] [unit] [@status] [#notes]
//
// e.g. "socks in bag/lid x2 pairs @packed #wool". entry turns a line into the
// body AddContent takes, sending only what the line says; lines writes rows
// back the same way, leaving out a quantity of 1 and the status "stored".
//
// "in bag" names the container by its item (container_id), which is enough
// while the list has one bag. "in bag~red" is the bag whose notes are "red"
// and "in bag~" the one without notes: entry then needs the list, to send
// that copy's row (parent_id); lines says "~red" when the list has several
// bags.
func (f *fx) entry(line string, list ...int64) map[string]any {
	f.t.Helper()
	id := func(name string) int64 {
		id, ok := f.itemID[name]
		if !ok {
			f.t.Fatalf("row %q: no item %q", line, name)
		}
		return id
	}
	tok := strings.Fields(line)
	body := map[string]any{"item_id": id(tok[0])}
	tok = tok[1:]
	if len(tok) >= 2 && tok[0] == "in" {
		container, compartment, has := strings.Cut(tok[1], "/")
		if name, notes, copy := strings.Cut(container, "~"); copy {
			if len(list) == 0 {
				f.t.Fatalf("row %q: which list's %s?", line, name)
			}
			body["parent_id"] = f.copyOf(list[0], id(name), notes)
		} else {
			body["container_id"] = id(container)
		}
		if has {
			c, ok := f.compartmentID[compartment]
			if !ok {
				f.t.Fatalf("row %q: no compartment %q", line, compartment)
			}
			body["compartment_id"] = c
		}
		tok = tok[2:]
	}
	for _, w := range tok {
		switch {
		case w[0] == 'x' && len(w) > 1 && strings.Trim(w[1:], "0123456789") == "":
			body["quantity"], _ = strconv.ParseInt(w[1:], 10, 64)
		case w[0] == '@':
			s, ok := f.statusID[w[1:]]
			if !ok {
				f.t.Fatalf("row %q: no status %q", line, w[1:])
			}
			body["status_id"] = s
		case w[0] == '#':
			body["notes"] = w[1:]
		default:
			body["unit"] = w
		}
	}
	return body
}

// copyOf is the row of a container on a list that has the given notes ("" =
// none).
func (f *fx) copyOf(list, item int64, notes string) int64 {
	f.t.Helper()
	for _, c := range f.get(list).Contents {
		if c.ItemID == item && (c.Notes == nil && notes == "" || c.Notes != nil && *c.Notes == notes) {
			return c.ID
		}
	}
	f.t.Fatalf("list %d has no %s with the notes %q", list, f.itemName[item], notes)
	return 0
}

// parent is the row of an item's only copy on a list, as a row inside it has
// it (Content.ParentID).
func (f *fx) parent(list, item int64) *int64 {
	f.t.Helper()
	var id *int64
	for _, c := range f.get(list).Contents {
		if c.ItemID == item {
			if id != nil {
				f.t.Fatalf("list %d has more than one %s", list, f.itemName[item])
			}
			id = &c.ID
		}
	}
	if id == nil {
		f.t.Fatalf("list %d has no %s", list, f.itemName[item])
	}
	return id
}

// line writes a row without saying which copy of its container it is in.
func (f *fx) line(c store.Content) string { return f.lineAmong(c, nil) }

// lineAmong writes a row of a list as one line; rows is the list's rows, from
// which it says which copy of its container the row is in when there are
// several.
func (f *fx) lineAmong(c store.Content, rows []store.Content) string {
	s := f.itemName[c.ItemID]
	if c.ContainerID != nil {
		s += " in " + f.itemName[*c.ContainerID]
		copies := 0
		var in *store.Content
		for i, r := range rows {
			if r.ItemID == *c.ContainerID {
				copies++
			}
			if c.ParentID != nil && r.ID == *c.ParentID {
				in = &rows[i]
			}
		}
		if copies > 1 && in != nil {
			s += "~"
			if in.Notes != nil {
				s += *in.Notes
			}
		}
	}
	if c.CompartmentID != nil {
		name, ok := f.compartmentName[*c.CompartmentID]
		if !ok {
			name = strconv.FormatInt(*c.CompartmentID, 10)
		}
		s += "/" + name
	}
	if c.Quantity != 1 {
		s += fmt.Sprintf(" x%d", c.Quantity)
	}
	if c.Unit != nil {
		s += " " + *c.Unit
	}
	if c.StatusID != f.stored {
		name, ok := f.statusName[c.StatusID]
		if !ok {
			name = strconv.FormatInt(c.StatusID, 10)
		}
		s += " @" + name
	}
	if c.Notes != nil {
		s += " #" + *c.Notes
	}
	return s
}

func (f *fx) lines(rows []store.Content) []string {
	out := []string{}
	for _, c := range rows {
		out = append(out, f.lineAmong(c, rows))
	}
	return out
}

// addErr puts a row (a line of the notation) on a list.
func (f *fx) addErr(list int64, line string) (*store.Content, error) {
	f.t.Helper()
	return f.st.AddContent(context.Background(), list, fields(f.t, mustJSON(f.t, f.entry(line, list))))
}

// add is addErr for a row that has to go on.
func (f *fx) add(list int64, line string) *store.Content {
	f.t.Helper()
	c, err := f.addErr(list, line)
	if err != nil {
		f.t.Fatalf("add %q: %v", line, err)
	}
	return c
}

// list makes a list holding the given rows, added one by one.
func (f *fx) list(name string, lines ...string) int64 {
	f.t.Helper()
	return f.newList(store.NewList{Name: name}, lines...)
}

func (f *fx) newList(n store.NewList, lines ...string) int64 {
	f.t.Helper()
	d, err := f.st.CreateList(context.Background(), n)
	if err != nil {
		f.t.Fatalf("create list %q: %v", n.Name, err)
	}
	for _, l := range lines {
		f.add(d.ID, l)
	}
	return d.ID
}

func (f *fx) get(list int64) *store.ListDetail {
	f.t.Helper()
	d, err := f.st.GetList(context.Background(), list)
	if err != nil {
		f.t.Fatalf("get list %d: %v", list, err)
	}
	return d
}

// want checks a list's rows, in the order they were made, against lines of
// the notation.
func (f *fx) want(list int64, lines ...string) {
	f.t.Helper()
	if lines == nil {
		lines = []string{}
	}
	d := f.get(list)
	if got := f.lines(d.Contents); !reflect.DeepEqual(got, lines) {
		f.t.Errorf("list %q:\n got  %q\n want %q", d.Name, got, lines)
	}
}

// row finds a row of a list by its place: "socks in bag" (whatever the
// compartment; "socks in bag~red" when the list has several bags), or "bag"
// for the top level; the first such row, unless the place ends in notes
// ("socks in bag #wool") or in "#" for none.
func (f *fx) row(list int64, place string) store.Content {
	f.t.Helper()
	place, notes, byNotes := strings.Cut(place, " #")
	rows := f.get(list).Contents
	for _, c := range rows {
		at, _, _ := strings.Cut(f.lineAmong(store.Content{ItemID: c.ItemID, ParentID: c.ParentID, ContainerID: c.ContainerID, Quantity: 1, StatusID: f.stored}, rows), "/")
		if at == place && (!byNotes || (c.Notes == nil && notes == "") || (c.Notes != nil && *c.Notes == notes)) {
			return c
		}
	}
	f.t.Fatalf("list %d has no row %q", list, place)
	return store.Content{}
}

func (f *fx) patchErr(id int64, js string) (*store.Content, error) {
	f.t.Helper()
	return f.st.UpdateContent(context.Background(), id, fields(f.t, js))
}

// patch is patchErr for a change that has to work.
func (f *fx) patch(id int64, js string) *store.Content {
	f.t.Helper()
	c, err := f.patchErr(id, js)
	if err != nil {
		f.t.Fatalf("patch %d %s: %v", id, js, err)
	}
	return c
}

// into puts a row inside another row (a container's copy).
func (f *fx) into(id, parent int64) (*store.Content, error) {
	f.t.Helper()
	return f.patchErr(id, mustJSON(f.t, map[string]any{"parent_id": parent}))
}

// move puts a row into a container (0 = the top level).
func (f *fx) move(id, container int64) (*store.Content, error) {
	f.t.Helper()
	if container == 0 {
		return f.patchErr(id, `{"container_id": null}`)
	}
	return f.patchErr(id, mustJSON(f.t, map[string]any{"container_id": container}))
}

func (f *fx) del(id int64, keepContents bool) {
	f.t.Helper()
	if err := f.st.DeleteContent(context.Background(), id, keepContents); err != nil {
		f.t.Fatalf("delete row %d: %v", id, err)
	}
}

// count runs a scalar count query.
func (f *fx) count(sql string, args ...any) int {
	f.t.Helper()
	var n int
	if err := f.st.Pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

func listNames(lists []store.List) []string {
	out := []string{}
	for _, l := range lists {
		out = append(out, l.Name)
	}
	return out
}

// ---------------------------------------------------------------- create

func TestCreateListFromScratch(t *testing.T) {
	st := testdb.New(t)
	ctx := context.Background()

	d, err := st.CreateList(ctx, store.NewList{Name: "  Park Day "})
	if err != nil {
		t.Fatal(err)
	}
	if d.ID != 1 || d.Name != "Park Day" || d.ListCategoryID != nil || d.Rows != 0 {
		t.Fatalf("created %+v", d)
	}
	if d.Contents == nil || len(d.Contents) != 0 || d.StatusCounts == nil || len(d.StatusCounts) != 0 {
		t.Fatalf("an empty list should have empty, non-nil contents and status counts: %+v", d)
	}
	// An empty set of sources is from scratch too.
	weekend, err := st.CreateList(ctx, store.NewList{Name: "Weekend", Sources: []int64{}})
	if err != nil || weekend.ID != 2 || weekend.Rows != 0 {
		t.Fatalf("no sources: %+v, %v", weekend, err)
	}
	if _, err := st.CreateList(ctx, store.NewList{Name: strings.Repeat("é", 127)}); err != nil {
		t.Fatalf("a name of 127 characters: %v", err)
	}

	bad := []struct {
		n       store.NewList
		mention string
	}{
		{store.NewList{}, "name is required"},
		{store.NewList{Name: "   "}, "name is required"},
		{store.NewList{Name: strings.Repeat("n", 128)}, "name is too long (at most 127 characters)"},
	}
	for _, c := range bad {
		_, err := st.CreateList(ctx, c.n)
		wantValidation(t, fmt.Sprintf("create %+v", c.n), err, c.mention)
	}
	for _, name := range []string{"Park Day", " Park Day  ", "Weekend"} {
		_, err := st.CreateList(ctx, store.NewList{Name: name})
		wantConflict(t, "duplicate "+name, err, "there is already a list with that name")
	}
	lists, err := st.ListLists(ctx)
	if err != nil || len(lists) != 3 {
		t.Fatalf("%d lists after the refused creates, want 3 (%v)", len(lists), err)
	}
}

func TestCreateListFromSources(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	campLines := []string{"car @packed", "bag in car @packed", "socks in bag x2 pairs @missing #wool", "lamp in car", "towel in bag"}
	cityLines := []string{"bag @packed", "socks in bag x4 pairs @packed", "comb in bag @packed", "kit in bag", "towel in kit x2"}
	campReset := []string{"car", "bag in car", "socks in bag x2 pairs #wool", "lamp in car", "towel in bag"}
	camp := fx.list("Camping", campLines...)
	city := fx.list("City Break", cityLines...)

	create := func(name string, sources ...int64) *store.ListDetail {
		t.Helper()
		d, err := fx.st.CreateList(ctx, store.NewList{Name: name, Sources: sources})
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		return d
	}

	cases := []struct {
		name    string
		sources []int64
		want    []string
	}{
		// Everything on either. The bag stays in the car, where the first
		// list has it, and what the second packs into it follows; the socks
		// in it are two rows, since only one pair has notes (with the same
		// notes they would be one). Every row starts at the default status,
		// whatever status it has on its list.
		{"Both", []int64{camp, city},
			append(append([]string{}, campReset...), "socks in bag x4 pairs", "comb in bag", "kit in bag", "towel in kit x2")},
		{"Both, city first", []int64{city, camp},
			[]string{"bag", "socks in bag x4 pairs", "comb in bag", "kit in bag", "towel in kit x2",
				"car", "socks in bag x2 pairs #wool", "lamp in car", "towel in bag"}},
		// One source is a copy, with its statuses reset.
		{"Copy of camping", []int64{camp}, campReset},
		{"Copy of a list", []int64{city},
			[]string{"bag", "socks in bag x4 pairs", "comb in bag", "kit in bag", "towel in kit x2"}},
		// A list named twice counts once.
		{"Repeated", []int64{city, city, city},
			[]string{"bag", "socks in bag x4 pairs", "comb in bag", "kit in bag", "towel in kit x2"}},
		{"Both, repeated", []int64{camp, city, camp, city},
			append(append([]string{}, campReset...), "socks in bag x4 pairs", "comb in bag", "kit in bag", "towel in kit x2")},
	}
	for _, c := range cases {
		d := create(c.name, c.sources...)
		if got := fx.lines(d.Contents); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s:\n got  %q\n want %q", c.name, got, c.want)
		}
		// What CreateList returns is what GetList then finds: rows of the new
		// list, with its counts.
		if again := fx.get(d.ID); !reflect.DeepEqual(again, d) {
			t.Errorf("%s: GetList differs from what CreateList returned:\n %+v\n %+v", c.name, again, d)
		}
		counts := map[int64]int{}
		for _, row := range d.Contents {
			if row.ListID != d.ID {
				t.Errorf("%s: row %d belongs to list %d", c.name, row.ID, row.ListID)
			}
			counts[row.StatusID]++
		}
		if d.Rows != len(c.want) || !reflect.DeepEqual(d.StatusCounts, counts) {
			t.Errorf("%s: rows %d, status counts %v", c.name, d.Rows, d.StatusCounts)
		}
	}

	// The sources are as they were, and the new list is its own: changing
	// it leaves them alone.
	both := fx.get(3)
	fx.patch(both.Contents[0].ID, `{"quantity": 9}`)
	fx.del(fx.row(both.ID, "bag in car").ID, false)
	fx.want(both.ID, "car x9", "lamp in car")
	fx.want(camp, campLines...)
	fx.want(city, cityLines...)

	// Empty sources make an empty list, and add nothing to another.
	empty := fx.list("Empty")
	if d := create("Of nothing", empty); d.Rows != 0 || len(d.Contents) != 0 {
		t.Errorf("copy of an empty list: %v", fx.lines(d.Contents))
	}
	if d := create("Of nothing and something", empty, city); d.Rows != 5 {
		t.Errorf("an empty list and another: %v", fx.lines(d.Contents))
	}
	if d := create("Of something and nothing", city, empty); d.Rows != 5 {
		t.Errorf("a list and an empty one: %v", fx.lines(d.Contents))
	}
}

func TestCreateListRefused(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	camp := fx.list("Camping", "car", "bag in car", "socks in bag")
	lists := fx.count(`SELECT count(*) FROM Lists`)
	rows := fx.count(`SELECT count(*) FROM List_Contents`)

	bad := []struct {
		n       store.NewList
		mention string
	}{
		{store.NewList{Name: "New", Sources: []int64{999}}, "sources: there is no list 999"},
		{store.NewList{Name: "New", Sources: []int64{camp, 999}}, "sources: there is no list 999"},
		{store.NewList{Name: "New", Sources: []int64{0}}, "sources: there is no list 0"},
		{store.NewList{Name: "New", Sources: []int64{-1}}, "sources: there is no list -1"},
		{store.NewList{Name: "New", Sources: []int64{pastSmallint}}, "sources: there is no list 40000"},
		{store.NewList{Name: "New", Sources: []int64{camp, pastInt}}, "sources: there is no list 3000000000"},
		{store.NewList{Name: "", Sources: []int64{camp}}, "name is required"},
	}
	for _, c := range bad {
		_, err := fx.st.CreateList(ctx, c.n)
		wantValidation(t, fmt.Sprintf("create %+v", c.n), err, c.mention)
	}
	// A taken name is found out after the rows are merged; nothing stays behind.
	_, err := fx.st.CreateList(ctx, store.NewList{Name: "Camping", Sources: []int64{camp}})
	wantConflict(t, "duplicate name with sources", err, "there is already a list with that name")

	if a, b := fx.count(`SELECT count(*) FROM Lists`), fx.count(`SELECT count(*) FROM List_Contents`); a != lists || b != rows {
		t.Fatalf("refused creates left %d lists and %d rows, want %d and %d", a, b, lists, rows)
	}
}

func TestPreviewMerge(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	camp := fx.list("Camping", "car", "bag in car", "kit in bag", "socks in bag x2", "socks in kit", "comb in kit", "lamp in car", "towel in car")
	city := fx.list("City Break", "bag", "socks in bag x4", "comb in bag", "towel")
	beach := fx.list("Beach", "crate", "towel in crate", "socks in crate", "bag in crate", "lamp in bag")
	empty := fx.list("Empty")

	cases := []struct {
		sources []int64
		rows    int
	}{
		{nil, 0},
		{[]int64{}, 0},
		{[]int64{empty}, 0},
		{[]int64{camp}, 8},
		{[]int64{city}, 4},
		{[]int64{camp, camp}, 8},
		// The city list adds the comb in the bag and the loose towel; its bag
		// and the socks in it are there already.
		{[]int64{camp, city}, 10},
		{[]int64{city, camp}, 10},
		{[]int64{camp, empty}, 8},
		{[]int64{empty, camp, empty}, 8},
		// The beach list adds the crate and what is in it, bar the bag, and
		// the lamp in the bag.
		{[]int64{camp, city, beach}, 14},
		{[]int64{beach, city, camp}, 14},
		{[]int64{beach, camp}, 12},
	}
	lists := fx.count(`SELECT count(*) FROM Lists`)
	for i, c := range cases {
		p, err := fx.st.PreviewMerge(ctx, c.sources)
		if err != nil {
			t.Fatalf("preview %v: %v", c.sources, err)
		}
		if p.Rows != c.rows {
			t.Errorf("preview %v: %d rows, want %d", c.sources, p.Rows, c.rows)
		}
		// The preview made nothing...
		if n := fx.count(`SELECT count(*) FROM Lists`); n != lists {
			t.Fatalf("preview %v left %d lists, want %d", c.sources, n, lists)
		}
		// ...and CreateList makes exactly as many rows as it promised.
		d, err := fx.st.CreateList(ctx, store.NewList{Name: fmt.Sprintf("Case %d", i), Sources: c.sources})
		if err != nil {
			t.Fatalf("create from %v: %v", c.sources, err)
		}
		if d.Rows != p.Rows || len(d.Contents) != p.Rows {
			t.Errorf("from %v: created %d rows, previewed %d", c.sources, d.Rows, p.Rows)
		}
		if err := fx.st.DeleteList(ctx, d.ID); err != nil {
			t.Fatal(err)
		}
	}

	for _, ids := range [][]int64{{999}, {camp, 999}, {pastSmallint}, {0}} {
		_, err := fx.st.PreviewMerge(ctx, ids)
		wantValidation(t, fmt.Sprintf("preview %v", ids), err, "sources: there is no list")
	}
}

// ---------------------------------------------------------------- the lists an item is on

func TestListsOfItem(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	tpl := rowID(mustCreate(t, fx.st, "list_categories", `{"name": "Template"}`))
	zoo := fx.list("zoo trip", "bag", "socks in bag", "socks in bag #wool", "socks")
	camp := fx.newList(store.NewList{Name: "Camping", ListCategoryID: &tpl}, "car", "bag in car", "socks in bag x4")
	alps := fx.list("Alps", "socks x2", "comb")
	fx.list("Empty")

	of := func(item int64) []string {
		t.Helper()
		lists, err := fx.st.ListsOfItem(ctx, item)
		if err != nil {
			t.Fatal(err)
		}
		if lists == nil {
			t.Fatal("no lists should be an empty list, not nil")
		}
		out := []string{}
		for _, l := range lists {
			in := "-"
			if l.ListCategoryID != nil {
				in = fmt.Sprint(*l.ListCategoryID)
			}
			out = append(out, fmt.Sprintf("%d %s in %s x%d", l.ID, l.Name, in, l.Entries))
		}
		return out
	}
	// The lists by name (whatever the case), each with its category and
	// once, however many entries of the item it has.
	want := []string{
		fmt.Sprintf("%d Alps in - x1", alps), fmt.Sprintf("%d Camping in %d x1", camp, tpl), fmt.Sprintf("%d zoo trip in - x3", zoo),
	}
	if got := of(fx.socks); !reflect.DeepEqual(got, want) {
		t.Errorf("lists of the socks:\n got  %q\n want %q", got, want)
	}
	// A container counts where it is itself an entry.
	if got, want := of(fx.bag), []string{fmt.Sprintf("%d Camping in %d x1", camp, tpl), fmt.Sprintf("%d zoo trip in - x1", zoo)}; !reflect.DeepEqual(got, want) {
		t.Errorf("lists of the bag: %q, want %q", got, want)
	}
	if got := of(fx.towel); len(got) != 0 {
		t.Errorf("lists of the towel, which is on none: %q", got)
	}
	// It agrees with the item's list_count.
	for _, r := range mustList(t, fx.st, "items") {
		if n := len(of(rowID(r))); int64(n) != num(r["list_count"]) {
			t.Errorf("%v: on %d lists, list_count %v", r["name"], n, r["list_count"])
		}
	}
	for _, id := range []int64{9999, 0, -1, pastInt} {
		_, err := fx.st.ListsOfItem(ctx, id)
		wantNotFound(t, fmt.Sprintf("lists of item %d", id), err)
	}
}

// ---------------------------------------------------------------- categories

func TestListCategories(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	cats := store.RefTableByKey("list_categories")
	trips := rowID(mustCreate(t, fx.st, "list_categories", `{"name": "  Trips "}`))
	work := rowID(mustCreate(t, fx.st, "list_categories", `{"name": "work"}`))
	_, err := fx.st.CreateRef(ctx, cats, fields(t, `{"name": "Trips"}`))
	wantConflict(t, "a second category of the name", err, "there is already a list category with that name")
	if got := rowNames(mustList(t, fx.st, "list_categories")); !reflect.DeepEqual(got, []string{"Trips", "work"}) {
		t.Fatalf("list categories: %v", got)
	}
	category := func(d *store.ListDetail) int64 {
		if d.ListCategoryID == nil {
			return 0
		}
		return *d.ListCategoryID
	}
	update := func(id int64, js string) (*store.ListDetail, error) { return fx.st.UpdateList(ctx, id, fields(t, js)) }

	// A list is made in a category, or in none.
	paris, err := fx.st.CreateList(ctx, store.NewList{Name: "Paris", ListCategoryID: &trips})
	if err != nil || category(paris) != trips {
		t.Fatalf("create in a category: %+v, %v", paris, err)
	}
	camp := fx.list("Camping", "bag", "socks in bag")
	if d := fx.get(camp); d.ListCategoryID != nil {
		t.Fatalf("a list made without a category is in %d", *d.ListCategoryID)
	}
	// One made from other lists is in the category it is given, not theirs.
	if d, err := fx.st.CreateList(ctx, store.NewList{Name: "From Paris", Sources: []int64{paris.ID}}); err != nil || d.ListCategoryID != nil {
		t.Fatalf("a copy: %+v, %v", d, err)
	}
	fromCamp, err := fx.st.CreateList(ctx, store.NewList{Name: "From camp", Sources: []int64{camp}, ListCategoryID: &work})
	if err != nil || category(fromCamp) != work || fromCamp.Rows != 2 {
		t.Fatalf("a copy into a category: %+v, %v", fromCamp, err)
	}
	for _, id := range []int64{99, 0, -1, pastSmallint, pastInt} {
		_, err := fx.st.CreateList(ctx, store.NewList{Name: "Nowhere", ListCategoryID: &id})
		wantValidation(t, fmt.Sprintf("create in category %d", id), err, fmt.Sprintf("list_category_id: there is no list category %d", id))
	}
	if n := fx.count(`SELECT count(*) FROM Lists WHERE Name = 'Nowhere'`); n != 0 {
		t.Fatalf("a refused create left %d lists", n)
	}

	// It is moved, taken out, and left alone by the other fields.
	d, err := update(camp, fmt.Sprintf(`{"list_category_id": %d}`, work))
	if err != nil || category(d) != work || d.Name != "Camping" || d.Rows != 2 {
		t.Fatalf("move: %+v, %v", d, err)
	}
	if d, err = update(camp, `{"name": "Camp"}`); err != nil || category(d) != work {
		t.Fatalf("rename: %+v, %v", d, err)
	}
	if d, err = update(camp, fmt.Sprintf(`{"list_category_id": %d, "comments": "for the roof box"}`, trips)); err != nil || category(d) != trips || d.Name != "Camp" {
		t.Fatalf("move with another field: %+v, %v", d, err)
	}
	for body, mention := range map[string]string{
		`{"list_category_id": 99}`:              "list_category_id: there is no list category 99",
		`{"list_category_id": 40000}`:           "list_category_id: there is no list category 40000",
		`{"list_category_id": "Trips"}`:         "list_category_id",
		`{"list_category_id": 1.5}`:             "list_category_id",
		`{"name": "X", "list_category_id": 99}`: "list_category_id: there is no list category 99",
		`{"list_category_id": 1, "name": ""}`:   "name is required",
	} {
		_, err := update(camp, body)
		wantValidation(t, "update "+body, err, mention)
	}
	if d := fx.get(camp); category(d) != trips || d.Name != "Camp" {
		t.Fatalf("after the refused updates: %+v", d)
	}
	// The listing carries it, and the categories count their lists.
	in := map[string]int64{}
	lists, err := fx.st.ListLists(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range lists {
		if l.ListCategoryID != nil {
			in[l.Name] = *l.ListCategoryID
		}
	}
	if !reflect.DeepEqual(in, map[string]int64{"Paris": trips, "Camp": trips, "From camp": work}) {
		t.Fatalf("categories in the listing: %v", in)
	}
	counts := map[string]int64{}
	for _, r := range mustList(t, fx.st, "list_categories") {
		counts[r["name"].(string)] = num(r["list_count"])
	}
	if !reflect.DeepEqual(counts, map[string]int64{"Trips": 2, "work": 1}) {
		t.Fatalf("list counts: %v", counts)
	}
	if d, err = update(camp, `{"list_category_id": null}`); err != nil || d.ListCategoryID != nil {
		t.Fatalf("out of its category: %+v, %v", d, err)
	}

	// Deleting a category deletes no list: its lists are in none.
	if err := fx.st.DeleteRef(ctx, cats, trips); err != nil {
		t.Fatal(err)
	}
	if d := fx.get(paris.ID); d.ListCategoryID != nil || d.Name != "Paris" {
		t.Fatalf("the list after its category was deleted: %+v", d)
	}
	wantNotFound(t, "a second delete", fx.st.DeleteRef(ctx, cats, trips))
	// Deleting a list leaves its category.
	if err := fx.st.DeleteList(ctx, fromCamp.ID); err != nil {
		t.Fatal(err)
	}
	if got := rowNames(mustList(t, fx.st, "list_categories")); !reflect.DeepEqual(got, []string{"work"}) {
		t.Fatalf("list categories at the end: %v", got)
	}
}

// ---------------------------------------------------------------- list statuses

// A list's own status (how far along it is), not that of its entries: a
// reference table with an icon and a colour, as an item category has.
func TestListStatuses(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	sts := store.RefTableByKey("list_statuses")
	// Listed in the order they were made, not by name.
	wip := mustCreate(t, fx.st, "list_statuses", `{"name": "  In-Progress ", "icon": " progress-pencil ", "color": "#F57C00"}`)
	if wip["name"] != "In-Progress" || wip["icon"] != "progress-pencil" || wip["color"] != "#f57c00" ||
		!strings.HasPrefix(wip["icon_path"].(string), "M") || num(wip["list_count"]) != 0 {
		t.Fatalf("created %v", wip)
	}
	if got := rowKeys(wip); !reflect.DeepEqual(got, []string{"color", "icon", "icon_path", "id", "list_count", "name"}) {
		t.Fatalf("keys of a list status: %v", got)
	}
	inProgress := rowID(wip)
	final := rowID(mustCreate(t, fx.st, "list_statuses", `{"name": "Final"}`))
	draft := rowID(mustCreate(t, fx.st, "list_statuses", `{"name": "draft"}`))
	if got := rowNames(mustList(t, fx.st, "list_statuses")); !reflect.DeepEqual(got, []string{"In-Progress", "Final", "draft"}) {
		t.Fatalf("list statuses: %v", got)
	}
	_, err := fx.st.CreateRef(ctx, sts, fields(t, `{"name": "Final"}`))
	wantConflict(t, "a second status of the name", err, "there is already a list status with that name")
	_, err = fx.st.CreateRef(ctx, sts, fields(t, `{"name": " "}`))
	wantValidation(t, "a status with no name", err, "name is required")

	// The icon and the colour: both optional, partial, cleared by null or "".
	plain := mustList(t, fx.st, "list_statuses")[1]
	if plain["icon"] != nil || plain["color"] != nil || plain["icon_path"] != nil {
		t.Fatalf("a status with neither: %v", plain)
	}
	if row := mustUpdate(t, fx.st, "list_statuses", final, `{"icon": "check-decagram", "color": "2e7d32"}`); row["icon"] != "check-decagram" || row["color"] != "#2e7d32" || row["name"] != "Final" {
		t.Fatalf("icon and colour given: %v", row)
	}
	if row := mustUpdate(t, fx.st, "list_statuses", draft, `{"color": "abcdef"}`); row["icon"] != nil || row["color"] != "#abcdef" {
		t.Fatalf("colour alone: %v", row)
	}
	if row := mustUpdate(t, fx.st, "list_statuses", draft, `{"color": null, "icon": ""}`); row["icon"] != nil || row["color"] != nil || row["icon_path"] != nil {
		t.Fatalf("cleared: %v", row)
	}
	// A row sent back as it was read (the extras included) is fine.
	if _, err := fx.st.UpdateRef(ctx, sts, draft, fields(t, `{"name": "Draft", "icon": "pencil-outline", "color": null, "icon_path": "M0", "list_count": 0}`)); err != nil {
		t.Fatalf("a row sent back: %v", err)
	}
	for js, mention := range map[string]string{
		`{"icon": "no-such-icon-at-all"}`: `there is no icon "no-such-icon-at-all"`,
		`{"icon": "Progress Pencil"}`:     "there is no icon",
		`{"icon": 7}`:                     "icon must be text",
		`{"color": "orange"}`:             "must be a hex colour",
		`{"name": "In-Progress"}`:         "there is already a list status with that name",
		`{"lists": 1}`:                    `unknown field "lists"`,
	} {
		_, err := fx.st.UpdateRef(ctx, sts, draft, fields(t, js))
		if strings.Contains(mention, "already") {
			wantConflict(t, js, err, mention)
		} else {
			wantValidation(t, js, err, mention)
		}
	}
	// The database holds to the forms too.
	for _, sql := range []string{
		`UPDATE List_Statuses SET Icon = 'Bad Name' WHERE ID = $1`,
		`UPDATE List_Statuses SET Color = 'XYZ123' WHERE ID = $1`,
	} {
		if _, err := fx.st.Pool.Exec(ctx, sql, draft); err == nil {
			t.Errorf("%s: accepted", sql)
		}
	}

	status := func(d *store.ListDetail) int64 {
		if d.ListStatusID == nil {
			return 0
		}
		return *d.ListStatusID
	}
	update := func(id int64, js string) (*store.ListDetail, error) { return fx.st.UpdateList(ctx, id, fields(t, js)) }

	// A list is made with a status, or with none.
	paris, err := fx.st.CreateList(ctx, store.NewList{Name: "Paris", ListStatusID: &inProgress})
	if err != nil || status(paris) != inProgress || paris.ListCategoryID != nil {
		t.Fatalf("create with a status: %+v, %v", paris, err)
	}
	camp := fx.list("Camping", "bag", "socks in bag")
	if d := fx.get(camp); d.ListStatusID != nil {
		t.Fatalf("a list made without a status has %d", *d.ListStatusID)
	}
	// One made from other lists has the status it is given, not theirs.
	if d, err := fx.st.CreateList(ctx, store.NewList{Name: "From Paris", Sources: []int64{paris.ID}}); err != nil || d.ListStatusID != nil {
		t.Fatalf("a copy: %+v, %v", d, err)
	}
	fromCamp, err := fx.st.CreateList(ctx, store.NewList{Name: "From camp", Sources: []int64{camp}, ListStatusID: &final})
	if err != nil || status(fromCamp) != final || fromCamp.Rows != 2 {
		t.Fatalf("a copy with a status: %+v, %v", fromCamp, err)
	}
	for _, id := range []int64{99, 0, -1, pastSmallint, pastInt} {
		_, err := fx.st.CreateList(ctx, store.NewList{Name: "Nowhere", ListStatusID: &id})
		wantValidation(t, fmt.Sprintf("create with status %d", id), err, fmt.Sprintf("list_status_id: there is no list status %d", id))
	}
	if n := fx.count(`SELECT count(*) FROM Lists WHERE Name = 'Nowhere'`); n != 0 {
		t.Fatalf("a refused create left %d lists", n)
	}

	// It is set, changed, and left alone by the other fields (the category
	// included, and the other way round).
	d, err := update(camp, fmt.Sprintf(`{"list_status_id": %d}`, final))
	if err != nil || status(d) != final || d.Name != "Camping" || d.Rows != 2 {
		t.Fatalf("set: %+v, %v", d, err)
	}
	trips := rowID(mustCreate(t, fx.st, "list_categories", `{"name": "Trips"}`))
	if d, err = update(camp, fmt.Sprintf(`{"name": "Camp", "list_category_id": %d}`, trips)); err != nil || status(d) != final || d.ListCategoryID == nil {
		t.Fatalf("rename and categorise: %+v, %v", d, err)
	}
	if d, err = update(camp, fmt.Sprintf(`{"list_status_id": %d, "comments": "for the roof box"}`, inProgress)); err != nil ||
		status(d) != inProgress || d.Name != "Camp" || d.ListCategoryID == nil || *d.ListCategoryID != trips {
		t.Fatalf("change with another field: %+v, %v", d, err)
	}
	for body, mention := range map[string]string{
		`{"list_status_id": 99}`:              "list_status_id: there is no list status 99",
		`{"list_status_id": 40000}`:           "list_status_id: there is no list status 40000",
		`{"list_status_id": "Final"}`:         "list_status_id",
		`{"list_status_id": 1.5}`:             "list_status_id",
		`{"name": "X", "list_status_id": 99}`: "list_status_id: there is no list status 99",
		`{"list_status_id": 1, "name": ""}`:   "name is required",
		`{"list_status": 1}`:                  `list_status`,
	} {
		_, err := update(camp, body)
		wantValidation(t, "update "+body, err, mention)
	}
	if d := fx.get(camp); status(d) != inProgress || d.Name != "Camp" {
		t.Fatalf("after the refused updates: %+v", d)
	}

	// An import does not take the sources' statuses either.
	fresh := fx.list("Fresh")
	if in, err := fx.st.ImportLists(ctx, fresh, []int64{paris.ID, camp}); err != nil || in.List.ListStatusID != nil || in.List.Rows != 2 {
		t.Fatalf("import: %+v, %v", in, err)
	}

	// The listing carries it, and the statuses count their lists.
	has := map[string]int64{}
	lists, err := fx.st.ListLists(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range lists {
		if l.ListStatusID != nil {
			has[l.Name] = *l.ListStatusID
		}
	}
	if !reflect.DeepEqual(has, map[string]int64{"Paris": inProgress, "Camp": inProgress, "From camp": final}) {
		t.Fatalf("statuses in the listing: %v", has)
	}
	counts := map[string]int64{}
	for _, r := range mustList(t, fx.st, "list_statuses") {
		counts[r["name"].(string)] = num(r["list_count"])
	}
	if !reflect.DeepEqual(counts, map[string]int64{"In-Progress": 2, "Final": 1, "Draft": 0}) {
		t.Fatalf("list counts: %v", counts)
	}
	if d, err = update(camp, `{"list_status_id": null}`); err != nil || d.ListStatusID != nil || d.ListCategoryID == nil {
		t.Fatalf("status cleared: %+v, %v", d, err)
	}

	// Deleting a status in use deletes no list: its lists have none.
	if err := fx.st.DeleteRef(ctx, sts, inProgress); err != nil {
		t.Fatalf("delete a status a list has: %v", err)
	}
	if d := fx.get(paris.ID); d.ListStatusID != nil || d.Name != "Paris" {
		t.Fatalf("the list after its status was deleted: %+v", d)
	}
	wantNotFound(t, "a second delete", fx.st.DeleteRef(ctx, sts, inProgress))
	_, err = fx.st.UpdateList(ctx, paris.ID, fields(t, fmt.Sprintf(`{"list_status_id": %d}`, inProgress)))
	wantValidation(t, "the deleted status", err, fmt.Sprintf("list_status_id: there is no list status %d", inProgress))
	// Deleting a list leaves its status.
	if err := fx.st.DeleteList(ctx, fromCamp.ID); err != nil {
		t.Fatal(err)
	}
	if got := rowNames(mustList(t, fx.st, "list_statuses")); !reflect.DeepEqual(got, []string{"Final", "Draft"}) {
		t.Fatalf("list statuses at the end: %v", got)
	}
}

// ---------------------------------------------------------------- import

func TestImportLists(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	campLines := []string{"car @packed", "bag in car @packed", "socks in bag x5 pairs @missing", "lamp in car @packed", "kit in bag/pocket", "comb in kit"}
	cityLines := []string{"bag @packed", "socks in bag x4 pairs @packed", "socks in bag @packed #wool", "comb in bag x2 @packed", "towel x3 @missing"}
	camp := fx.list("Camping", campLines...)
	city := fx.list("City Break", cityLines...)
	trip := fx.list("Trip", "crate @packed", "bag in crate @missing", "socks in bag/lid x2 pairs @packed", "comb in bag x9 @packed", "towel x1")
	before := fx.get(trip).Contents

	// The preview says what would happen, and changes nothing.
	p, err := fx.st.PreviewImport(ctx, trip, []int64{camp, city})
	if err != nil || p.Added != 5 || p.Raised != 2 || p.List != nil {
		t.Fatalf("preview: %+v, %v", p, err)
	}
	fx.want(trip, "crate @packed", "bag in crate @missing", "socks in bag/lid x2 pairs @packed", "comb in bag x9 @packed", "towel")

	got, err := fx.st.ImportLists(ctx, trip, []int64{camp, city})
	if err != nil {
		t.Fatal(err)
	}
	if got.Added != 5 || got.Raised != 2 {
		t.Errorf("import: added %d, raised %d, want 5 and 2", got.Added, got.Raised)
	}
	// The trip's own entries are the rows they were: the bag still in the
	// crate, the socks in its lid and packed, with the most any list has;
	// the towels as many as the city list's. What the others pack into the
	// bag is in it, at the default status whatever status it has on its
	// list.
	want := []string{"crate @packed", "bag in crate @missing", "socks in bag/lid x5 pairs @packed", "comb in bag x9 @packed", "towel x3",
		"car", "lamp in car", "kit in bag/pocket", "comb in kit", "socks in bag #wool"}
	// (The city list's comb in the bag is there already, with more.)
	if lines := fx.lines(got.List.Contents); !reflect.DeepEqual(lines, want) {
		t.Errorf("import:\n got  %q\n want %q", lines, want)
	}
	if again := fx.get(trip); !reflect.DeepEqual(again, got.List) || got.List.Rows != len(want) || got.List.Name != "Trip" {
		t.Errorf("GetList differs from what ImportLists returned:\n %+v\n %+v", again, got.List)
	}
	for i, c := range before {
		if got.List.Contents[i].ID != c.ID {
			t.Errorf("row %d of the list is no longer row %d", i, c.ID)
		}
	}
	// The sources are as they were.
	fx.want(camp, campLines...)
	fx.want(city, cityLines...)

	// A second import of the same lists finds nothing to do, in any order
	// and however often a list is named.
	for _, sources := range [][]int64{{camp, city}, {city, camp, city}, {camp}} {
		again, err := fx.st.ImportLists(ctx, trip, sources)
		if err != nil || again.Added != 0 || again.Raised != 0 || !reflect.DeepEqual(again.List, got.List) {
			t.Errorf("import of %v again: %+v, %v", sources, again, err)
		}
	}

	// Into an empty list: what a new list made from the sources holds.
	fresh := fx.list("Fresh")
	made, err := fx.st.CreateList(ctx, store.NewList{Name: "Made", Sources: []int64{city, camp}})
	if err != nil {
		t.Fatal(err)
	}
	in, err := fx.st.ImportLists(ctx, fresh, []int64{city, camp})
	if err != nil || in.Added != made.Rows || in.Raised != 0 || !reflect.DeepEqual(fx.lines(in.List.Contents), fx.lines(made.Contents)) {
		t.Errorf("into an empty list: %+v, %v\n got  %q\n want %q", in, err, fx.lines(in.List.Contents), fx.lines(made.Contents))
	}
	// An empty list brings nothing.
	empty := fx.list("Empty")
	if in, err := fx.st.ImportLists(ctx, city, []int64{empty}); err != nil || in.Added != 0 || in.Raised != 0 || in.List.Rows != len(cityLines) {
		t.Errorf("import of an empty list: %+v, %v", in, err)
	}
	// Into one of the sources: the same rules (its own statuses kept, the
	// city list's reset).
	if in, err := fx.st.ImportLists(ctx, camp, []int64{city}); err != nil || in.Added != 3 || in.Raised != 0 {
		t.Errorf("into a source: %+v, %v", in, err)
	} else {
		fx.want(camp, append(append([]string{}, campLines...), "socks in bag #wool", "comb in bag x2", "towel x3")...)
	}
}

// Copies of a container are the same copy across lists when their notes are
// the same: a new list from several, and an import, pack each copy with what
// every list packs into the copy with those notes, and keep the others apart.
func TestListsWithContainerCopiesCombineAndImport(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	camp := fx.list("Camping", "car", "bag in car @packed #red", "socks in bag x2", "bag #blue", "comb in bag~blue")
	city := fx.list("City Break", "bag #red", "socks in bag x5", "towel in bag", "bag", "lamp in bag~", "kit in bag~red", "comb in kit")
	trip := fx.list("Trip", "crate", "bag in crate #red", "socks in bag")

	both, err := fx.st.CreateList(ctx, store.NewList{Name: "Both", Sources: []int64{camp, city}})
	if err != nil {
		t.Fatal(err)
	}
	// The red bag is one (in the car, where the first list has it) with the
	// most socks either has and the second list's towel and kit; the blue
	// one and the one without notes are their own.
	want := []string{"car", "bag in car #red", "socks in bag~red x5", "bag #blue", "comb in bag~blue",
		"towel in bag~red", "bag", "lamp in bag~", "kit in bag~red", "comb in kit"}
	if got := fx.lines(both.Contents); !reflect.DeepEqual(got, want) {
		t.Errorf("both:\n got  %q\n want %q", got, want)
	}
	fx.want(both.ID, want...)
	// Every row inside something is inside a row of the new list, of the item it names.
	rows := map[int64]store.Content{}
	for _, c := range both.Contents {
		rows[c.ID] = c
	}
	for _, c := range both.Contents {
		if (c.ParentID == nil) != (c.ContainerID == nil) {
			t.Errorf("row %+v has a parent or a container, not both", c)
		} else if c.ParentID != nil {
			if p, ok := rows[*c.ParentID]; !ok || p.ItemID != *c.ContainerID {
				t.Errorf("row %+v is inside %+v", c, p)
			}
		}
	}

	p, err := fx.st.PreviewImport(ctx, trip, []int64{city})
	if err != nil || p.Added != 5 || p.Raised != 1 {
		t.Fatalf("preview: %+v, %v", p, err)
	}
	got, err := fx.st.ImportLists(ctx, trip, []int64{city})
	if err != nil || got.Added != 5 || got.Raised != 1 {
		t.Fatalf("import: %+v, %v", got, err)
	}
	// The trip's red bag stays in the crate and takes what the city list
	// packs into its red bag; the bag without notes comes along as another.
	fx.want(trip, "crate", "bag in crate #red", "socks in bag~red x5", "towel in bag~red", "bag", "lamp in bag~", "kit in bag~red", "comb in kit")
	// Again adds nothing; the sources are as they were.
	if again, err := fx.st.ImportLists(ctx, trip, []int64{city, camp}); err != nil || again.Raised != 0 {
		t.Fatalf("a second import: %+v, %v", again, err)
	}
	fx.want(trip, "crate", "bag in crate #red", "socks in bag~red x5", "towel in bag~red", "bag", "lamp in bag~", "kit in bag~red", "comb in kit",
		"car", "bag #blue", "comb in bag~blue")
	fx.want(city, "bag #red", "socks in bag~red x5", "towel in bag~red", "bag", "lamp in bag~", "kit in bag~red", "comb in kit")
	// And what is added afterwards gets an id of its own.
	fx.add(trip, "lamp in bag~blue")
}

func TestImportListsRefused(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	camp := fx.list("Camping", "car", "bag in car", "socks in bag")
	city := fx.list("City Break", "bag", "comb in bag")
	rows := fx.count(`SELECT count(*) FROM List_Contents`)

	for _, do := range []func(context.Context, int64, []int64) (*store.Imported, error){fx.st.ImportLists, fx.st.PreviewImport} {
		bad := []struct {
			sources []int64
			mention string
		}{
			{nil, "sources: name at least one list to import"},
			{[]int64{}, "sources: name at least one list to import"},
			{[]int64{city}, "sources: a list cannot be imported into itself"},
			{[]int64{camp, city}, "sources: a list cannot be imported into itself"},
			{[]int64{999}, "sources: there is no list 999"},
			{[]int64{camp, 999}, "sources: there is no list 999"},
			{[]int64{0}, "sources: there is no list 0"},
			{[]int64{pastSmallint}, "sources: there is no list 40000"},
			{[]int64{camp, pastInt}, "sources: there is no list 3000000000"},
		}
		for _, c := range bad {
			_, err := do(ctx, city, c.sources)
			wantValidation(t, fmt.Sprintf("import %v", c.sources), err, c.mention)
		}
		for _, id := range []int64{999, 0, -1, pastSmallint, pastInt} {
			_, err := do(ctx, id, []int64{camp})
			wantNotFound(t, fmt.Sprintf("import into list %d", id), err)
		}
	}
	if n := fx.count(`SELECT count(*) FROM List_Contents`); n != rows {
		t.Fatalf("refused imports left %d rows, want %d", n, rows)
	}
	fx.want(city, "bag", "comb in bag")
}

// Two imports going opposite ways at once both get through: each list ends
// up with everything the other had.
func TestImportListsBothWaysAtOnce(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	a := fx.list("A", "car", "socks in car")
	b := fx.list("B", "bag", "comb in bag")
	for range 20 {
		errs := make(chan error, 2)
		go func() { _, err := fx.st.ImportLists(ctx, a, []int64{b}); errs <- err }()
		go func() { _, err := fx.st.ImportLists(ctx, b, []int64{a}); errs <- err }()
		for range 2 {
			if err := <-errs; err != nil {
				t.Fatal(err)
			}
		}
	}
	fx.want(a, "car", "socks in car", "bag", "comb in bag")
	fx.want(b, "bag", "comb in bag", "car", "socks in car")
}

// ---------------------------------------------------------------- read

func TestListListsAndGetList(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()

	lists, err := fx.st.ListLists(ctx)
	if err != nil || lists == nil || len(lists) != 0 {
		t.Fatalf("no lists should be an empty, non-nil slice: %v, %v", lists, err)
	}

	paris := fx.list("paris 2027", "bag @packed", "socks in bag @packed", "comb in bag", "towel @missing")
	park := fx.list("Park Day")
	alps := fx.list("Alps", "car", "lamp in car")
	zoo := fx.list("Zoo", "socks @missing")

	lists, err = fx.st.ListLists(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// By name, without regard to case; statuses nothing has are left out.
	want := []store.List{
		{ID: alps, Name: "Alps", Rows: 2, StatusCounts: map[int64]int{fx.stored: 2}, Links: []int64{}},
		{ID: paris, Name: "paris 2027", Rows: 4, StatusCounts: map[int64]int{fx.stored: 1, fx.packed: 2, fx.missing: 1}, Links: []int64{}},
		{ID: park, Name: "Park Day", Rows: 0, StatusCounts: map[int64]int{}, Links: []int64{}},
		{ID: zoo, Name: "Zoo", Rows: 1, StatusCounts: map[int64]int{fx.missing: 1}, Links: []int64{}},
	}
	if !reflect.DeepEqual(lists, want) {
		t.Fatalf("lists:\n got  %+v\n want %+v", lists, want)
	}

	// GetList has the same summary, and the rows in the order they were added.
	d := fx.get(paris)
	if !reflect.DeepEqual(d.List, want[1]) {
		t.Fatalf("detail summary %+v, want %+v", d.List, want[1])
	}
	wantRows := []store.Content{
		{ID: 1, ListID: paris, ItemID: fx.bag, Quantity: 1, StatusID: fx.packed},
		{ID: 2, ListID: paris, ParentID: new(int64(1)), ContainerID: &fx.bag, ItemID: fx.socks, Quantity: 1, StatusID: fx.packed},
		{ID: 3, ListID: paris, ParentID: new(int64(1)), ContainerID: &fx.bag, ItemID: fx.comb, Quantity: 1, StatusID: fx.stored},
		{ID: 4, ListID: paris, ItemID: fx.towel, Quantity: 1, StatusID: fx.missing},
	}
	if !reflect.DeepEqual(d.Contents, wantRows) {
		t.Fatalf("contents:\n got  %+v\n want %+v", d.Contents, wantRows)
	}
	if d := fx.get(park); d.Contents == nil || len(d.Contents) != 0 {
		t.Fatalf("empty list: %+v", d)
	}

	for _, id := range []int64{999, 0, -1, pastSmallint, pastInt} {
		_, err := fx.st.GetList(ctx, id)
		wantNotFound(t, fmt.Sprintf("get list %d", id), err)
	}
}

// ---------------------------------------------------------------- update

func TestUpdateList(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "bag", "socks in bag x2 @packed")
	other := fx.list("Other")
	update := func(id int64, js string) (*store.ListDetail, error) {
		return fx.st.UpdateList(ctx, id, fields(t, js))
	}

	// Each field on its own leaves the other; the list comes back whole.
	d, err := update(trip, `{"name": "  Road Trip "}`)
	if err != nil || d.Name != "Road Trip" || d.ID != trip {
		t.Fatalf("rename: %+v, %v", d, err)
	}
	if got := fx.lines(d.Contents); !reflect.DeepEqual(got, []string{"bag", "socks in bag x2 @packed"}) || d.Rows != 2 ||
		!reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.stored: 1, fx.packed: 1}) {
		t.Fatalf("rename should return the list with its contents: %+v", d)
	}
	if d, err = update(trip, `{"name": "Trip", "comments": "for the 14th"}`); err != nil || d.Name != "Trip" || d.Comments == nil || *d.Comments != "for the 14th" {
		t.Fatalf("both: %+v, %v", d, err)
	}
	if d, err = update(trip, `{}`); err != nil || d.Name != "Trip" || d.Comments == nil || d.Rows != 2 {
		t.Fatalf("nothing: %+v, %v", d, err)
	}
	// Its own name is not a duplicate.
	if _, err = update(trip, `{"name": "Trip"}`); err != nil {
		t.Fatalf("rename to its own name: %v", err)
	}
	if _, err = update(trip, mustJSON(t, map[string]any{"name": strings.Repeat("é", 127)})); err != nil {
		t.Fatalf("a name of 127 characters: %v", err)
	}
	if _, err = update(trip, `{"name": "Trip"}`); err != nil {
		t.Fatal(err)
	}

	bad := []struct{ body, mention string }{
		{`{"name": ""}`, "name is required"},
		{`{"name": "  "}`, "name is required"},
		{`{"name": null}`, "name is required"},
		{`{"name": 7}`, "name must be text"},
		{`{"name": "` + strings.Repeat("n", 128) + `"}`, "name is too long"},
		// There is no template flag: a list is a template by its category.
		{`{"is_template": true}`, `unknown field "is_template" for a list`},
		{`{"is_template": false}`, `unknown field "is_template" for a list`},
		{`{"name": "Trip", "contents": []}`, `unknown field "contents" for a list`},
		{`{"id": 9}`, `unknown field "id"`},
		// One bad field refuses the whole change.
		{`{"name": "Renamed", "list_category_id": 99}`, "list_category_id: there is no list category 99"},
	}
	for _, c := range bad {
		_, err := update(trip, c.body)
		wantValidation(t, "update "+c.body, err, c.mention)
	}
	_, err = update(trip, `{"name": " Other "}`)
	wantConflict(t, "rename to a taken name", err, "there is already a list with that name")
	_, err = update(trip, `{"comments": "renamed", "name": "Other"}`)
	wantConflict(t, "rename to a taken name with another field", err, "there is already a list with that name")

	if d := fx.get(trip); d.Name != "Trip" || d.Comments == nil || *d.Comments != "for the 14th" {
		t.Fatalf("refused updates changed the list: %+v", d.List)
	}
	if d := fx.get(other); d.Name != "Other" || d.Comments != nil {
		t.Fatalf("the other list changed: %+v", d.List)
	}

	for _, id := range []int64{999, pastSmallint, pastInt} {
		for _, body := range []string{`{"name": "Nowhere"}`, `{"comments": "x"}`, `{}`} {
			_, err := update(id, body)
			wantNotFound(t, fmt.Sprintf("update list %d %s", id, body), err)
		}
	}
}

// ---------------------------------------------------------------- delete

func TestDeleteList(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "car", "bag in car", "kit in bag", "socks in kit", "socks in bag", "comb")
	other := fx.list("Other", "bag", "socks in bag")
	items := len(mustList(t, fx.st, "items"))

	if err := fx.st.DeleteList(ctx, trip); err != nil {
		t.Fatal(err)
	}
	_, err := fx.st.GetList(ctx, trip)
	wantNotFound(t, "get the deleted list", err)
	if n := fx.count(`SELECT count(*) FROM List_Contents WHERE List_ID = $1`, trip); n != 0 {
		t.Fatalf("%d rows of the deleted list are left", n)
	}
	// The other list and the library are untouched.
	fx.want(other, "bag", "socks in bag")
	if lists, _ := fx.st.ListLists(ctx); !reflect.DeepEqual(listNames(lists), []string{"Other"}) {
		t.Fatalf("lists left: %v", listNames(lists))
	}
	if n := len(mustList(t, fx.st, "items")); n != items {
		t.Fatalf("%d items in the library, want %d", n, items)
	}
	if row := rowNamed(mustList(t, fx.st, "items"), "kit"); row == nil || num(row["list_count"]) != 0 {
		t.Fatalf("the kit should be in the library, on no list: %v", row)
	}
	// What was only on that list can now leave the library.
	if err := fx.st.DeleteRef(ctx, store.RefTableByKey("items"), fx.kit); err != nil {
		t.Fatalf("delete an item that was on the deleted list: %v", err)
	}

	wantNotFound(t, "second delete", fx.st.DeleteList(ctx, trip))
	for _, id := range []int64{999, 0, pastSmallint, pastInt} {
		wantNotFound(t, fmt.Sprintf("delete list %d", id), fx.st.DeleteList(ctx, id))
	}
	// The name is free again.
	if again := fx.list("Trip"); again == trip {
		t.Fatalf("the new list reuses id %d", again)
	}
	// An empty list goes just the same.
	if err := fx.st.DeleteList(ctx, fx.list("Empty")); err != nil {
		t.Fatal(err)
	}
}

// ---------------------------------------------------------------- statuses

func TestSetAllStatuses(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "car @packed", "bag in car x2 @missing #blue", "socks in bag x3 pairs", "socks in car @packed")
	other := fx.list("Other", "bag @packed", "socks in bag")

	d, err := fx.st.SetAllStatuses(ctx, trip, fx.missing)
	if err != nil {
		t.Fatal(err)
	}
	// Every row, and nothing but the status.
	want := []string{"car @missing", "bag in car x2 @missing #blue", "socks in bag x3 pairs @missing", "socks in car @missing"}
	if got := fx.lines(d.Contents); !reflect.DeepEqual(got, want) {
		t.Fatalf("returned rows %q, want %q", got, want)
	}
	if d.ID != trip || d.Name != "Trip" || d.Rows != 4 || !reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.missing: 4}) {
		t.Fatalf("returned list %+v", d.List)
	}
	fx.want(trip, want...)
	fx.want(other, "bag @packed", "socks in bag")

	// Back to the start, and a status the rows already have.
	for range 2 {
		if d, err = fx.st.SetAllStatuses(ctx, trip, fx.stored); err != nil || !reflect.DeepEqual(d.StatusCounts, map[int64]int{fx.stored: 4}) {
			t.Fatalf("reset: %+v, %v", d, err)
		}
	}
	fx.want(trip, "car", "bag in car x2 #blue", "socks in bag x3 pairs", "socks in car")

	// An empty list has nothing to change.
	empty := fx.list("Empty")
	if d, err = fx.st.SetAllStatuses(ctx, empty, fx.packed); err != nil || d.Rows != 0 || len(d.StatusCounts) != 0 {
		t.Fatalf("empty list: %+v, %v", d, err)
	}

	for _, status := range []int64{99, 0, -1, pastSmallint, pastInt} {
		_, err := fx.st.SetAllStatuses(ctx, trip, status)
		wantValidation(t, fmt.Sprintf("status %d", status), err, fmt.Sprintf("status_id: there is no status %d", status))
	}
	for _, list := range []int64{999, 0, pastSmallint, pastInt} {
		_, err := fx.st.SetAllStatuses(ctx, list, fx.packed)
		wantNotFound(t, fmt.Sprintf("list %d", list), err)
	}
	fx.want(trip, "car", "bag in car x2 #blue", "socks in bag x3 pairs", "socks in car")
}

// ---------------------------------------------------------------- the list's container

// A list can say which of its top-level containers it is (a first aid kit):
// set, cleared and checked by PATCH, cleared when that entry moves into a
// container, goes or stops being a container, and taken by a copy of the
// list alone.
func TestListRoot(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	aid := fx.list("First Aid", "kit", "lamp in kit/mesh", "bag", "comb in bag", "crate in bag", "towel")
	kit, bag, crate, comb, towel := fx.row(aid, "kit").ID, fx.row(aid, "bag").ID, fx.row(aid, "crate in bag").ID, fx.row(aid, "comb in bag").ID, fx.row(aid, "towel").ID
	update := func(js string) (*store.ListDetail, error) { return fx.st.UpdateList(ctx, aid, fields(t, js)) }
	root := func() *int64 { t.Helper(); return fx.get(aid).RootID }
	if r := root(); r != nil {
		t.Fatalf("a new list's container: %v", *r)
	}

	d, err := update(mustJSON(t, map[string]any{"root_id": kit}))
	if err != nil || d.RootID == nil || *d.RootID != kit || d.Rows != 6 {
		t.Fatalf("set the container: %+v, %v", d, err)
	}
	if r := root(); r == nil || *r != kit {
		t.Fatalf("the container after PATCH: %v", r)
	}
	lists, err := fx.st.ListLists(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range lists {
		if want := fx.get(l.ID).List; !reflect.DeepEqual(l, want) {
			t.Errorf("listing of %q:\n got  %+v\n want %+v", l.Name, l, want)
		}
	}

	other := fx.list("Other", "car")
	car := fx.row(other, "car").ID
	for _, c := range []struct{ what, js, mention string }{
		{"an entry of another list", mustJSON(t, map[string]any{"root_id": car}), fmt.Sprintf("root_id: there is no entry %d on this list", car)},
		{"an entry that is not there", `{"root_id": 99999}`, "root_id: there is no entry 99999 on this list"},
		{"an entry past int", `{"root_id": 3000000000}`, "root_id: there is no entry 3000000000 on this list"},
		{"a container inside another", mustJSON(t, map[string]any{"root_id": crate}), `root_id: "crate" is inside another container: only a container at the top level can be the list's container`},
		{"something that is not a container", mustJSON(t, map[string]any{"root_id": towel}), `root_id: "towel" is not a container`},
		{"something inside that is not a container", mustJSON(t, map[string]any{"root_id": comb}), `root_id: "comb" is inside another container`},
		{"not a number", `{"root_id": "1"}`, "root_id must be a whole number"},
		{"with a good field", mustJSON(t, map[string]any{"name": "Renamed", "root_id": towel}), `root_id: "towel" is not a container`},
	} {
		_, err := update(c.js)
		wantValidation(t, c.what, err, c.mention)
	}
	if d := fx.get(aid); d.Name != "First Aid" || d.RootID == nil || *d.RootID != kit {
		t.Fatalf("after the refused updates: %+v", d.List)
	}
	for _, id := range []int64{999, pastSmallint} {
		_, err := fx.st.UpdateList(ctx, id, fields(t, mustJSON(t, map[string]any{"root_id": kit})))
		wantNotFound(t, fmt.Sprintf("the container of list %d", id), err)
	}

	// What else changes about the entry, or the list, leaves it.
	fx.patch(kit, `{"notes": "red", "quantity": 2}`)
	fx.add(aid, "socks in kit")
	if _, err := update(`{"name": "Aid", "comments": "the big one"}`); err != nil {
		t.Fatal(err)
	}
	if r := root(); r == nil || *r != kit {
		t.Fatalf("the container after other changes: %v", r)
	}
	// null clears it.
	if d, err := update(`{"root_id": null}`); err != nil || d.RootID != nil {
		t.Fatalf("clear the container: %+v, %v", d, err)
	}

	// Moved into a container, it is no longer the list's.
	if _, err := update(mustJSON(t, map[string]any{"root_id": bag})); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.into(bag, kit); err != nil {
		t.Fatal(err)
	}
	if r := root(); r != nil {
		t.Fatalf("the container moved into another is still the list's: %v", *r)
	}
	// Taken off the list (keeping what is in it), the same.
	if _, err := update(mustJSON(t, map[string]any{"root_id": kit})); err != nil {
		t.Fatal(err)
	}
	fx.del(kit, true)
	if r := root(); r != nil {
		t.Fatalf("the container taken off the list is still the list's: %v", *r)
	}
	fx.want(aid, "lamp", "bag", "comb in bag", "crate in bag", "towel", "socks")

	// An item that stops being a container stops being a list's container.
	box := fx.list("Box", "crate")
	if _, err := fx.st.UpdateList(ctx, box, fields(t, mustJSON(t, map[string]any{"root_id": fx.row(box, "crate").ID}))); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.st.UpdateRef(ctx, store.RefTableByKey("items"), fx.crate, fields(t, `{"is_container": false}`)); err != nil {
		t.Fatalf("un-flag the crate: %v", err)
	}
	if d := fx.get(box); d.RootID != nil {
		t.Fatalf("the box's container after the crate stopped being one: %v", *d.RootID)
	}
}

// A copy of one list is the same container; a list made from several, and
// an import, take none. The lists that link it see it.
func TestListRootCopiedAndLinked(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	aid := fx.list("First Aid", "towel", "kit #red", "lamp in kit")
	kit := fx.row(aid, "kit").ID
	if _, err := fx.st.UpdateList(ctx, aid, fields(t, mustJSON(t, map[string]any{"root_id": kit}))); err != nil {
		t.Fatal(err)
	}
	more := fx.list("More", "bag")

	d, err := fx.st.CreateList(ctx, store.NewList{Name: "Copy", Sources: []int64{aid, aid}})
	if err != nil {
		t.Fatal(err)
	}
	if want := fx.row(d.ID, "kit").ID; d.RootID == nil || *d.RootID != want || want == kit {
		t.Fatalf("the copy's container: %v, want its own kit %d", d.RootID, want)
	}
	if d, err := fx.st.CreateList(ctx, store.NewList{Name: "Both", Sources: []int64{aid, more}}); err != nil || d.RootID != nil {
		t.Fatalf("a list made from two: %+v, %v", d, err)
	}
	if d, err := fx.st.CreateList(ctx, store.NewList{Name: "Plain", Sources: []int64{more}}); err != nil || d.RootID != nil {
		t.Fatalf("a copy of a list with no container: %+v, %v", d, err)
	}
	im, err := fx.st.ImportLists(ctx, more, []int64{aid})
	if err != nil || im.List.RootID != nil {
		t.Fatalf("an import: %+v, %v", im, err)
	}

	trip := fx.list("Trip")
	fx.link(trip, aid, more)
	l := fx.get(trip).Linked
	if l[0].ListID != aid || l[0].RootID == nil || *l[0].RootID != kit || l[1].RootID != nil {
		t.Fatalf("the linked lists' containers: %+v", l)
	}
	// Deleting the list deletes it all.
	if err := fx.st.DeleteList(ctx, aid); err != nil {
		t.Fatal(err)
	}
}

// An import into a list with an entry inside a container that no source
// has still adds what the sources have elsewhere.
func TestImportBesideAContainerNoSourceHas(t *testing.T) {
	fx := newFx(t)
	ctx := context.Background()
	trip := fx.list("Trip", "crate", "socks in crate")
	src := fx.list("Src", "socks")
	im, err := fx.st.ImportLists(ctx, trip, []int64{src})
	if err != nil || im.Added != 1 || im.Raised != 0 {
		t.Fatalf("import: %+v, %v", im, err)
	}
	fx.want(trip, "crate", "socks in crate", "socks")
}
