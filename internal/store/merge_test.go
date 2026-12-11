package store

import (
	"fmt"
	"math/rand/v2"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// The merge tests need no database: they pack these items. The first three
// are containers; "ghost" is an item no list ever has a row for.
const (
	car int64 = iota + 1
	bag
	kit
	socks
	comb
	lamp
	towel
	ghost
)

// Compartments: the bag has a lid and a pocket, the car a boot, the kit a
// mesh. (Merge and sound only carry the IDs: which container a compartment
// belongs to is the database's business.)
const (
	lid int64 = iota + 101
	pocket
	boot
	mesh
)

var (
	mergeNames        = map[int64]string{car: "car", bag: "bag", kit: "kit", socks: "socks", comb: "comb", lamp: "lamp", towel: "towel", ghost: "ghost"}
	mergeCompartments = map[int64]string{lid: "lid", pocket: "pocket", boot: "boot", mesh: "mesh"}
	mergeContainers   = map[int64]bool{car: true, bag: true, kit: true}
	mergeStatuses     = []string{1: "stored", 2: "packed", 3: "missing"} // 1 is the default status
)

const (
	stored int64 = iota + 1
	packed
	missing
)

// Rows are written as one line each:
//
//	item [in container[~notes][/compartment]] [xQUANTITY] [unit] [@status] [#notes]
//
// e.g. "socks in bag/lid x2 pairs @packed #wool". The quantity is 1 and the
// status "stored" unless the line says otherwise; show leaves both out again
// when they are just that. "in bag~red" is inside the bag whose notes are
// "red" (show says so when the rows hold more than one bag); "in bag" inside
// the bag that has no notes, or failing that the first bag among the lines. A container that has no row among
// the lines ("in ghost") makes the row an orphan: it names a parent that is
// not there.
type parsedRow struct {
	Entry
	in      int64 // the container's item, or 0
	inNotes *string
}

func parseRow(line string) parsedRow {
	find := func(names map[int64]string, what, name string) int64 {
		for id, n := range names {
			if n == name {
				return id
			}
		}
		panic(fmt.Sprintf("row %q: no %s %q", line, what, name))
	}
	id := func(name string) int64 { return find(mergeNames, "item", name) }
	tok := strings.Fields(line)
	e := parsedRow{Entry: Entry{ItemID: id(tok[0]), Quantity: 1, StatusID: stored}}
	tok = tok[1:]
	if len(tok) >= 2 && tok[0] == "in" {
		container, compartment, has := strings.Cut(tok[1], "/")
		if name, notes, copy := strings.Cut(container, "~"); copy {
			container, e.inNotes = name, &notes
		}
		e.in = id(container)
		if has {
			e.CompartmentID = new(find(mergeCompartments, "compartment", compartment))
		}
		tok = tok[2:]
	}
	for _, w := range tok {
		switch {
		case w[0] == 'x' && len(w) > 1 && strings.Trim(w[1:], "0123456789") == "":
			e.Quantity, _ = strconv.ParseInt(w[1:], 10, 64)
		case w[0] == '@':
			e.StatusID = 0
			for i, n := range mergeStatuses {
				if n == w[1:] {
					e.StatusID = int64(i)
				}
			}
			if e.StatusID == 0 {
				panic(fmt.Sprintf("row %q: no status %q", line, w[1:]))
			}
		case w[0] == '#':
			e.Notes = new(w[1:])
		default:
			e.Unit = new(w)
		}
	}
	return e
}

// Every row the tests make has an ID of its own, as every row in the
// database does, whichever list it is on.
var lastRowID int64

func nextRowID() int64 { lastRowID++; return lastRowID }

// noRow is the ID of a row that is on no list: an orphan's parent.
const noRow int64 = -1

func rows(lines ...string) []Entry {
	parsed := make([]parsedRow, len(lines))
	for i, l := range lines {
		parsed[i] = parseRow(l)
		parsed[i].ID = nextRowID()
	}
	out := make([]Entry, len(lines))
	for i, p := range parsed {
		if p.in != 0 {
			p.ParentID, p.ContainerID = new(noRow), new(p.in)
			for _, q := range parsed {
				if q.ItemID != p.in {
					continue
				}
				if p.inNotes != nil && sameText(q.Notes, p.inNotes) || p.inNotes == nil && q.Notes == nil {
					p.ParentID = new(q.ID)
					break
				}
				if p.inNotes == nil && *p.ParentID == noRow {
					p.ParentID = new(q.ID)
				}
			}
		}
		out[i] = p.Entry
	}
	return out
}

// list is a source list; keeping is one that keeps its statuses, as Import
// has the list being imported into.
func list(lines ...string) Source    { return Source{Rows: rows(lines...)} }
func keeping(lines ...string) Source { return Source{KeepStatus: true, Rows: rows(lines...)} }

// containerOf is the item a row is inside, or 0 at the top level.
func containerOf(e Entry) int64 {
	if e.ContainerID == nil {
		return 0
	}
	return *e.ContainerID
}

func show(rows []Entry) []string {
	byID := map[int64]Entry{}
	times := map[int64]int{}
	for _, e := range rows {
		byID[e.ID] = e
		times[e.ItemID]++
	}
	out := []string{}
	for _, e := range rows {
		s := mergeNames[e.ItemID]
		if c := containerOf(e); c != 0 {
			s += " in " + mergeNames[c]
			if p, ok := byID[*e.ParentID]; ok && times[p.ItemID] > 1 && p.Notes != nil {
				s += "~" + *p.Notes
			}
		}
		if e.CompartmentID != nil {
			s += "/" + mergeCompartments[*e.CompartmentID]
		}
		if e.Quantity != 1 {
			s += fmt.Sprintf(" x%d", e.Quantity)
		}
		if e.Unit != nil {
			s += " " + *e.Unit
		}
		if e.StatusID != stored {
			s += " @" + mergeStatuses[e.StatusID]
		}
		if e.Notes != nil {
			s += " #" + *e.Notes
		}
		out = append(out, s)
	}
	return out
}

// wantRows checks rows, in order, against lines in the notation above.
func wantRows(t *testing.T, what string, got []Entry, lines ...string) {
	t.Helper()
	if lines == nil {
		lines = []string{}
	}
	if s := show(got); !reflect.DeepEqual(s, lines) {
		t.Errorf("%s:\n got  %q\n want %q", what, s, lines)
	}
}

func merge(sources ...Source) []Entry {
	return Merge(sources, mergeContainers, stored)
}

// ---------------------------------------------------------------- several sources

func TestMergeSamePlacement(t *testing.T) {
	a := list("bag", "socks in bag x2", "comb in bag x3 #mine", "lamp x4 l", "towel x2 kg")
	b := list("bag x2", "socks in bag x5", "comb in bag #mine", "lamp x6 l", "towel x9 lb")
	// One row per placement: the larger quantity when both count in the same
	// unit (none, or the same one); otherwise the first list's row stands.
	// The unit is the first list's.
	wantRows(t, "a+b", merge(a, b),
		"bag x2", "socks in bag x5", "comb in bag x3 #mine", "lamp x6 l", "towel x2 kg")
	wantRows(t, "b+a", merge(b, a),
		"bag x2", "socks in bag x5", "comb in bag x3 #mine", "lamp x6 l", "towel x9 lb")

	// A unit on one side only is a different unit.
	wantRows(t, "unit against none", merge(list("socks x2"), list("socks x5 pairs")), "socks x2")
	wantRows(t, "none against unit", merge(list("socks x2 pairs"), list("socks x5")), "socks x2 pairs")
}

// The notes are part of the placement: the same item in the same container
// with other notes (or with notes and without) is another row, on one list or
// across several; with the same notes, exactly as written, it is one.
func TestMergeNotesTellPlacementsApart(t *testing.T) {
	a := list("bag", "socks in bag #wool", "socks in bag x2 #cotton", "socks in bag", "comb #mine")
	b := list("bag", "socks in bag x3 #wool", "socks in bag #Wool", "socks in bag x4", "comb #yours", "comb")
	wantRows(t, "a", merge(a), "bag", "socks in bag #wool", "socks in bag x2 #cotton", "socks in bag", "comb #mine")
	wantRows(t, "a+b", merge(a, b),
		"bag", "socks in bag x3 #wool", "socks in bag x2 #cotton", "socks in bag x4", "comb #mine", "socks in bag #Wool", "comb #yours", "comb")
	wantRows(t, "b+a", merge(b, a),
		"bag", "socks in bag x3 #wool", "socks in bag #Wool", "socks in bag x4", "comb #yours", "comb", "socks in bag x2 #cotton", "comb #mine")

	// Compartments still do not tell placements apart: the first list's stands.
	wantRows(t, "compartments", merge(list("bag", "socks in bag/lid #wool", "socks in bag/pocket"), list("bag", "socks in bag/pocket x2 #wool", "socks in bag/lid #cotton")),
		"bag", "socks in bag/lid x2 #wool", "socks in bag/pocket", "socks in bag/lid #cotton")

}

// The copies of a container are told apart by their notes, on one list and
// across several: the bag with the notes "red" is one bag wherever it is, and
// the "blue" bag another, each with what is packed into it.
func TestMergeContainerCopies(t *testing.T) {
	// Two lists with a bag each, under other notes: two bags.
	wantRows(t, "other notes", merge(list("bag #red", "socks in bag"), list("bag #blue", "comb in bag")),
		"bag #red", "socks in bag~red", "bag #blue", "comb in bag~blue")
	// A list with two bags is copied bag for bag, the same socks in each.
	two := []string{"car", "bag in car #red", "bag #blue", "socks in bag~red x2", "socks in bag~blue x3", "kit in bag~blue", "comb in kit"}
	wantRows(t, "a copy", merge(list(two...)), two...)
	// The same copy on two lists is one container: where the first list has
	// it, with what both pack into it; a placement inside it on both is one
	// row. The other list's copies stay their own.
	a := list("car", "bag in car x2 #red", "socks in bag x2", "bag #blue", "comb in bag~blue")
	b := list("bag x3 #red", "socks in bag~red x5", "comb in bag~red", "bag", "socks in bag", "bag @packed #blue", "lamp in bag~blue", "comb in bag~blue x4")
	wantRows(t, "a+b", merge(a, b),
		"car", "bag in car x3 #red", "socks in bag~red x5", "bag #blue", "comb in bag~blue x4", "comb in bag~red", "bag", "socks in bag", "lamp in bag~blue")
	wantRows(t, "b+a", merge(b, a),
		"bag x3 #red", "socks in bag~red x5", "comb in bag~red", "bag", "socks in bag", "bag #blue", "lamp in bag~blue", "comb in bag~blue x4", "car")
	// Notes are compared exactly: "Red" is not "red".
	wantRows(t, "case", merge(list("bag #red", "socks in bag"), list("bag #Red", "socks in bag")),
		"bag #red", "socks in bag~red", "bag #Red", "socks in bag~Red")
	// A copy inside another container's copy: each level is matched by its own notes.
	wantRows(t, "nested", merge(list("car", "bag in car #red", "kit in bag #a", "comb in kit"), list("bag #red", "kit in bag #b", "comb in kit", "kit #a", "lamp in kit~a")),
		"car", "bag in car #red", "kit in bag #a", "comb in kit~a", "kit in bag #b", "comb in kit~b", "lamp in kit~a")
}

func TestMergeEverythingOnAnyList(t *testing.T) {
	a := list("bag", "socks in bag", "towel")
	b := list("kit", "comb in kit", "towel", "lamp")
	c := list("lamp x3", "car")
	wantRows(t, "a+b+c", merge(a, b, c),
		"bag", "socks in bag", "towel", "kit", "comb in kit", "lamp x3", "car")

	// The same thing in two containers is two rows: socks in the bag and
	// socks in the kit.
	wantRows(t, "two places", merge(list("bag", "socks in bag x2"), list("kit", "socks in kit x3"), list("socks")),
		"bag", "socks in bag x2", "kit", "socks in kit x3", "socks")
}

func TestMergeContainerStaysWhereTheFirstListPutsIt(t *testing.T) {
	a := list("car", "bag in car", "socks in bag")
	b := list("bag x2", "comb in bag", "kit in bag", "lamp in kit", "towel")
	// The bag is in the car (a had it first); what b packs into the bag
	// follows it there. Of b's own row for the bag only the quantity counts,
	// as for anything both lists have.
	wantRows(t, "a+b", merge(a, b),
		"car", "bag in car x2", "socks in bag", "comb in bag", "kit in bag", "lamp in kit", "towel")
	// The other way round the bag stays at the top level.
	wantRows(t, "b+a", merge(b, a),
		"bag x2", "comb in bag", "kit in bag", "lamp in kit", "towel", "car", "socks in bag")

	// Lists that nest two containers opposite ways cannot make a circle.
	x := list("car", "bag in car", "socks in bag")
	y := list("bag", "car in bag", "comb in car")
	wantRows(t, "x+y", merge(x, y), "car", "bag in car", "socks in bag", "comb in car")
	wantRows(t, "y+x", merge(y, x), "bag", "car in bag", "comb in car", "socks in bag")
}

func TestMergeStatuses(t *testing.T) {
	a := list("bag @packed", "socks in bag @missing", "towel")
	old := list("bag @missing", "comb in bag @packed", "socks in bag @packed")
	// Every row taken from a list starts at the default status, whatever
	// status it has there.
	wantRows(t, "a+old", merge(a, old), "bag", "socks in bag", "towel", "comb in bag")
	wantRows(t, "old+a", merge(old, a), "bag", "comb in bag", "socks in bag", "towel")

	// A source that keeps its statuses (Import's list itself) keeps them. A
	// placement on it and on another list takes the first list's.
	kept := keeping("bag @packed", "socks in bag @missing", "towel")
	wantRows(t, "kept first", merge(kept, old),
		"bag @packed", "socks in bag @missing", "towel", "comb in bag")
	wantRows(t, "kept second", merge(old, kept),
		"bag", "comb in bag", "socks in bag", "towel")

	// The default is whatever the caller says it is.
	got := Merge([]Source{old, a}, mergeContainers, missing)
	wantRows(t, "default missing", got, "bag @missing", "comb in bag @missing", "socks in bag @missing", "towel @missing")
}

// ---------------------------------------------------------------- compartments

func TestMergeCompartments(t *testing.T) {
	// A copy keeps every row in its compartment.
	lines := []string{"car", "bag in car/boot", "socks in bag/lid x2", "kit in bag/pocket", "comb in kit/mesh", "towel in bag", "lamp in car"}
	wantRows(t, "copy of a list", merge(list(lines...)), lines...)

	// The same placement in different compartments is still one row: the
	// first list's compartment stands (and "none" is a compartment like any
	// other), while the quantity is the larger as ever.
	a := list("bag", "socks in bag/lid x2", "comb in bag", "towel in bag/pocket x3", "lamp in bag/lid")
	b := list("bag", "socks in bag/pocket x5", "comb in bag/lid x4", "towel in bag", "lamp in bag/lid x2")
	wantRows(t, "a+b", merge(a, b), "bag", "socks in bag/lid x5", "comb in bag x4", "towel in bag/pocket x3", "lamp in bag/lid x2")
	wantRows(t, "b+a", merge(b, a), "bag", "socks in bag/pocket x5", "comb in bag/lid x4", "towel in bag x3", "lamp in bag/lid x2")

	// A container goes where the first list has it, compartment included;
	// what a later list packs into its compartments follows it there, since
	// a compartment belongs to the container, wherever that is.
	x := list("car", "bag in car/boot", "socks in bag/lid")
	y := list("bag", "comb in bag/pocket", "kit in bag/lid", "lamp in kit/mesh", "socks in bag/pocket")
	wantRows(t, "x+y", merge(x, y), "car", "bag in car/boot", "socks in bag/lid", "comb in bag/pocket", "kit in bag/lid", "lamp in kit/mesh")
	wantRows(t, "y+x", merge(y, x), "bag", "comb in bag/pocket", "kit in bag/lid", "lamp in kit/mesh", "socks in bag/pocket", "car")

	// Something in two containers keeps the compartment it has in each.
	wantRows(t, "two places", merge(list("bag", "socks in bag/lid"), list("kit", "socks in kit/mesh", "socks")),
		"bag", "socks in bag/lid", "kit", "socks in kit/mesh", "socks")
}

// ---------------------------------------------------------------- one source, no sources

func TestMergeSingleSourceIsACopy(t *testing.T) {
	lines := []string{"car x2", "bag in car @packed", "socks in bag x2 pairs @missing #wool", "socks in car", "towel x3 kg #big", "kit in bag"}
	reset := []string{"car x2", "bag in car", "socks in bag x2 pairs #wool", "socks in car", "towel x3 kg #big", "kit in bag"}
	// A list is copied with every status back at the default; one that keeps
	// its statuses, as it is.
	wantRows(t, "a list", merge(list(lines...)), reset...)
	wantRows(t, "a list keeping its statuses", merge(keeping(lines...)), lines...)
	// Twice the same list is that list.
	wantRows(t, "a list and itself", merge(list(lines...), list(lines...)), reset...)
	wantRows(t, "a list keeping its statuses and itself", merge(keeping(lines...), keeping(lines...)), lines...)
}

func TestMergeEmptySources(t *testing.T) {
	a := list("bag", "socks in bag")
	if got := Merge(nil, mergeContainers, stored); got != nil {
		t.Errorf("no lists: %v", show(got))
	}
	if got := merge(list()); len(got) != 0 {
		t.Errorf("an empty list: %v", show(got))
	}
	if got := merge(list(), keeping()); len(got) != 0 {
		t.Errorf("two empty lists: %v", show(got))
	}
	wantRows(t, "a list and an empty one", merge(a, list()), "bag", "socks in bag")
	wantRows(t, "an empty list and another", merge(list(), a), "bag", "socks in bag")
	wantRows(t, "a list between empty ones", merge(keeping(), a, list()), "bag", "socks in bag")
}

func TestMergeLeavesItsSourcesAlone(t *testing.T) {
	lines := [][]string{
		{"car", "bag in car", "kit in bag", "socks in kit x2", "socks in bag x3", "comb in ghost"},
		{"kit", "bag in kit", "socks in bag x9", "towel @packed"},
	}
	sources := []Source{list(lines[0]...), keeping(lines[1]...)}
	merge(sources...)
	for i, src := range sources {
		wantRows(t, fmt.Sprintf("source %d afterwards", i), src.Rows, lines[i]...)
	}
}

// ---------------------------------------------------------------- sound

func TestSound(t *testing.T) {
	cases := []struct {
		name     string
		in, want []string
	}{
		{"nothing", nil, nil},
		{"a sound list is left as it is",
			[]string{"socks in bag x2", "car", "bag in car", "socks x3", "kit in bag", "comb in kit"},
			[]string{"socks in bag x2", "car", "bag in car", "socks x3", "kit in bag", "comb in kit"}},
		// A container that is not on the list: the row goes to the top level...
		{"orphan",
			[]string{"socks in ghost", "bag", "comb in bag"},
			[]string{"socks", "bag", "comb in bag"}},
		// ...and takes what it holds along, whichever of the two rows comes first.
		{"orphaned container",
			[]string{"kit in ghost", "comb in kit x2", "socks"},
			[]string{"kit", "comb in kit x2", "socks"}},
		{"orphaned container, contents listed first",
			[]string{"comb in kit x2", "kit in ghost", "socks"},
			[]string{"comb in kit x2", "kit", "socks"}},
		// What hangs from a circle stays where it is while the circle is opened.
		{"contents of a circle, listed first",
			[]string{"comb in kit", "bag in kit", "kit in bag"},
			[]string{"comb in kit", "bag", "kit in bag"}},
		{"inside itself",
			[]string{"bag in bag", "socks in bag"},
			[]string{"bag", "socks in bag"}},
		// A circle is opened at its first row; the rest still hangs together.
		{"circle of two",
			[]string{"socks", "bag in kit", "kit in bag"},
			[]string{"socks", "bag", "kit in bag"}},
		{"circle of three",
			[]string{"car in kit", "bag in car", "kit in bag", "comb in kit"},
			[]string{"car", "bag in car", "kit in bag", "comb in kit"}},
		{"orphan and circle",
			[]string{"towel in ghost", "bag in kit", "kit in bag", "car", "lamp in car"},
			[]string{"towel", "bag", "kit in bag", "car", "lamp in car"}},
		// A repair can land a row on a placement that is taken: the first stays.
		{"repair makes a duplicate",
			[]string{"socks x2", "socks in ghost x5", "comb"},
			[]string{"socks x2", "comb"}},
		{"duplicate placements",
			[]string{"bag", "socks in bag x2", "socks in bag x3 pairs", "socks"},
			[]string{"bag", "socks in bag x2", "socks"}},
		// Notes tell placements apart: only a repair onto the same notes is a duplicate.
		{"repair onto other notes",
			[]string{"socks #wool", "socks in ghost #cotton", "socks in ghost x2", "socks in ghost x3 #wool", "comb in ghost #mine", "comb #mine"},
			[]string{"socks #wool", "socks #cotton", "socks x2", "comb #mine"}},
		{"same item, same container, other notes",
			[]string{"bag", "socks in bag/lid #wool", "socks in bag/lid #cotton", "socks in bag", "socks in bag/pocket #wool"},
			[]string{"bag", "socks in bag/lid #wool", "socks in bag/lid #cotton", "socks in bag"}},
		// Compartments are left alone in a sound list...
		{"sound, with compartments",
			[]string{"car", "bag in car/boot", "socks in bag/lid", "kit in bag/pocket", "comb in kit/mesh"},
			[]string{"car", "bag in car/boot", "socks in bag/lid", "kit in bag/pocket", "comb in kit/mesh"}},
		// ...but a row that is moved to the top level is in no container, so
		// in no compartment; what hangs from it keeps its own.
		{"orphan in a compartment",
			[]string{"socks in ghost/lid", "bag", "comb in bag/pocket"},
			[]string{"socks", "bag", "comb in bag/pocket"}},
		{"orphaned container in a compartment",
			[]string{"comb in kit/mesh x2", "kit in ghost/boot", "socks in kit"},
			[]string{"comb in kit/mesh x2", "kit", "socks in kit"}},
		{"circle through compartments",
			[]string{"comb in kit/mesh", "bag in kit/mesh", "kit in bag/lid", "socks in bag/pocket"},
			[]string{"comb in kit/mesh", "bag", "kit in bag/lid", "socks in bag/pocket"}},
		{"inside itself, in a compartment",
			[]string{"bag in bag/lid", "socks in bag/lid"},
			[]string{"bag", "socks in bag/lid"}},
		// Same placement twice, in two compartments: the first stays.
		{"duplicate placements in two compartments",
			[]string{"bag", "socks in bag/lid x2", "socks in bag/pocket x3"},
			[]string{"bag", "socks in bag/lid x2"}},
		{"repair lands on a taken placement",
			[]string{"socks x2", "socks in ghost/lid x5"},
			[]string{"socks x2"}},
		// Copies of a container with other notes are each their own; two with
		// the same notes are one, the first, which takes in what the other held
		// (and of what both held, the first's).
		{"copies of a container",
			[]string{"bag #red", "bag #blue", "socks in bag~red", "socks in bag~blue", "kit in bag~blue", "comb in kit"},
			[]string{"bag #red", "bag #blue", "socks in bag~red", "socks in bag~blue", "kit in bag~blue", "comb in kit"}},
		{"two copies with the same notes",
			[]string{"bag", "socks in bag x2", "car", "bag in car x3", "comb in bag"},
			[]string{"bag", "socks in bag x2", "car", "comb in bag"}},
		// A container does not go inside a copy of itself.
		{"inside a copy of itself",
			[]string{"bag #red", "bag in bag~red #blue", "socks in bag~blue"},
			[]string{"bag #red", "bag #blue", "socks in bag~blue"}},
		// Nothing is inside what is not a container.
		{"inside something that is not a container",
			[]string{"socks", "comb in socks", "bag in socks"},
			[]string{"socks", "comb", "bag"}},
	}
	for _, c := range cases {
		got := sound(rows(c.in...), mergeContainers)
		wantRows(t, c.name, got, c.want...)
		if err := checkTree(got); err != nil {
			t.Errorf("%s: %v", c.name, err)
		}
		for _, e := range got {
			if e.ContainerID == nil && e.CompartmentID != nil {
				t.Errorf("%s: %s is at the top level and in a compartment", c.name, mergeNames[e.ItemID])
			}
		}
	}
}

// Merge repairs whatever it is given.
func TestMergeOfUnsoundLists(t *testing.T) {
	a := list("socks in ghost", "bag in kit", "kit in bag", "comb in kit")
	b := list("kit", "bag in kit", "socks", "comb in bag")
	wantRows(t, "a", merge(a), "socks", "bag", "kit in bag", "comb in kit")
	wantRows(t, "a+b", merge(a, b), "socks", "bag", "kit in bag", "comb in kit", "comb in bag")
	wantRows(t, "b+a", merge(b, a), "kit", "bag in kit", "socks", "comb in bag", "comb in kit")

	// Rows that are detached lose their compartment on the way.
	c := list("socks in ghost/lid", "bag in kit/mesh", "kit in bag/pocket", "comb in kit/mesh")
	wantRows(t, "c", merge(c), "socks", "bag", "kit in bag/pocket", "comb in kit/mesh")
	wantRows(t, "b+c", merge(b, c), "kit", "bag in kit", "socks", "comb in bag", "comb in kit/mesh")
}

// ---------------------------------------------------------------- properties

// checkTree reports the first way in which rows fail to be a tree: a row
// inside a row that is not among them (or with a ContainerID that is not that
// row's item), a placement (parent, item and notes) that is there twice, or
// rows that hold one another in a circle.
func checkTree(rows []Entry) error {
	byID := map[int64]Entry{}
	for _, r := range rows {
		if _, dup := byID[r.ID]; dup {
			return fmt.Errorf("two rows have the id %d", r.ID)
		}
		byID[r.ID] = r
	}
	type spot struct {
		parent int64
		what   copyKey
	}
	seen := map[spot]bool{}
	for _, r := range rows {
		if (r.ParentID == nil) != (r.ContainerID == nil) {
			return fmt.Errorf("item %d has a parent or a container, but not both", r.ItemID)
		}
		s := spot{what: keyOf(r)}
		if r.ParentID != nil {
			p, ok := byID[*r.ParentID]
			if !ok {
				return fmt.Errorf("item %d is inside row %d, which is not among the rows", r.ItemID, *r.ParentID)
			}
			if p.ItemID != *r.ContainerID {
				return fmt.Errorf("item %d is inside a row of item %d, but says its container is %d", r.ItemID, p.ItemID, *r.ContainerID)
			}
			s.parent = p.ID
		}
		if seen[s] {
			return fmt.Errorf("item %d is in container %d twice with the same notes", r.ItemID, containerOf(r))
		}
		seen[s] = true
	}
	// Walking up from any row must end at the top level.
	for _, r := range rows {
		at := r
		for steps := 0; at.ParentID != nil; steps++ {
			if steps > len(rows) {
				return fmt.Errorf("item %d is in a circle of containers", r.ItemID)
			}
			at = byID[*at.ParentID]
		}
	}
	return nil
}

// The random lists give container c the compartments 10c+1 and 10c+2.
// checkCompartments reports a row that is in a compartment without being in
// that compartment's container.
func checkCompartments(rows []Entry) error {
	for _, r := range rows {
		if r.CompartmentID != nil && *r.CompartmentID/10 != containerOf(r) {
			return fmt.Errorf("item %d is in container %d and in compartment %d, which is not one of that container's", r.ItemID, containerOf(r), *r.CompartmentID)
		}
	}
	return nil
}

// checkRules is checkTree and checkCompartments plus the rules of
// contents.go: only containers hold things, never a copy of themselves, and
// no two copies of a container on the list have the same notes.
func checkRules(rows []Entry, isContainer map[int64]bool) error {
	if err := checkTree(rows); err != nil {
		return err
	}
	if err := checkCompartments(rows); err != nil {
		return err
	}
	copies := map[copyKey]bool{}
	for _, r := range rows {
		if c := containerOf(r); c != 0 && !isContainer[c] {
			return fmt.Errorf("item %d is inside %d, which is not a container", r.ItemID, c)
		} else if c == r.ItemID {
			return fmt.Errorf("item %d is inside a copy of itself", r.ItemID)
		}
		if r.Quantity < 1 {
			return fmt.Errorf("item %d has quantity %d", r.ItemID, r.Quantity)
		}
		if isContainer[r.ItemID] {
			if copies[keyOf(r)] {
				return fmt.Errorf("container %d is on the list twice with the same notes", r.ItemID)
			}
			copies[keyOf(r)] = true
		}
	}
	return nil
}

// The random lists draw on 6 containers (items 1 to 6) and 10 other items
// (7 to 16).
const (
	randContainers = 6
	randItems      = 16
)

var randIsContainer = func() map[int64]bool {
	m := map[int64]bool{}
	for id := int64(1); id <= randContainers; id++ {
		m[id] = true
	}
	return m
}()

// randomRow makes a row of item inside the row in (nil = at the top level).
func randomRow(r *rand.Rand, in *Entry, item int64) Entry {
	e := Entry{ID: nextRowID(), ItemID: item, Quantity: 1 + r.Int64N(5), StatusID: 1 + r.Int64N(3)}
	if in != nil {
		e.ParentID, e.ContainerID = new(in.ID), new(in.ItemID)
		if n := r.Int64N(4); n < 2 { // half the rows in a container are in one of its compartments
			e.CompartmentID = new(in.ItemID*10 + 1 + n)
		}
	}
	if u := []string{"", "", "kg", "pairs"}[r.IntN(4)]; u != "" {
		e.Unit = &u
	}
	// Few notes, so that lists share some, an item can be in one place with
	// each, and a container can be on a list in several copies.
	if n := []string{"", "", "", "", "wool", "cotton", "Wool"}[r.IntN(7)]; n != "" {
		e.Notes = &n
	}
	return e
}

// randomList makes a list that keeps the rules of contents.go, as every list
// in the database does: some of the containers, some of them in several
// copies with different notes, nested in one another without a circle and
// never directly inside a copy of themselves, and the other items scattered
// over them (some of them in several places, some in one place more than once
// with other notes, never twice with the same). The rows are in no particular
// order.
func randomList(r *rand.Rand) Source {
	var rows []Entry
	var places []*Entry // the containers placed so far (nil stands for the top level)
	anywhere := func(not int64) *Entry {
		for {
			i := r.IntN(len(places) + 1)
			if i == len(places) {
				return nil
			}
			if places[i].ItemID != not {
				return places[i]
			}
		}
	}
	for _, c := range r.Perm(randContainers) {
		id := int64(c + 1)
		copies := map[copyKey]bool{}
		for range []int{0, 1, 1, 1, 2, 3}[r.IntN(6)] {
			e := randomRow(r, anywhere(id), id)
			if copies[keyOf(e)] {
				continue
			}
			copies[keyOf(e)] = true
			rows = append(rows, e)
			places = append(places, &e)
		}
	}
	for item := int64(randContainers + 1); item <= randItems; item++ {
		type spot struct {
			parent int64
			what   copyKey
		}
		taken := map[spot]bool{}
		for range r.IntN(5) {
			e := randomRow(r, anywhere(0), item)
			s := spot{what: keyOf(e)}
			if e.ParentID != nil {
				s.parent = *e.ParentID
			}
			if !taken[s] {
				taken[s] = true
				rows = append(rows, e)
			}
		}
	}
	r.Shuffle(len(rows), func(i, j int) { rows[i], rows[j] = rows[j], rows[i] })
	return Source{KeepStatus: r.IntN(2) == 0, Rows: rows}
}

// where says what a row is on its list whichever list that is: a copy of a
// container (its item and notes), or an item with its notes inside a copy of
// a container (or at the top level). Two lists that have a row with the same
// "where" have the same thing in the same place.
type where struct {
	in   copyKey // of what is not a container: the copy it is inside (item 0 = top level)
	what copyKey
}

// wheres gives the where of every row, and of every container also the copy
// it is inside (item 0 = top level).
func wheres(rows []Entry, isContainer map[int64]bool) (at []where, inside []copyKey) {
	byID := map[int64]Entry{}
	for _, r := range rows {
		byID[r.ID] = r
	}
	at, inside = make([]where, len(rows)), make([]copyKey, len(rows))
	for i, r := range rows {
		if r.ParentID != nil {
			inside[i] = keyOf(byID[*r.ParentID])
		}
		at[i] = where{what: keyOf(r)}
		if !isContainer[r.ItemID] {
			at[i].in = inside[i]
		}
	}
	return at, inside
}

func itemSet(rows []Entry) map[int64]bool {
	m := map[int64]bool{}
	for _, r := range rows {
		m[r.ItemID] = true
	}
	return m
}

func copySources(in []Source) []Source {
	out := make([]Source, len(in))
	for i, s := range in {
		out[i] = Source{KeepStatus: s.KeepStatus, Rows: append([]Entry(nil), s.Rows...)}
	}
	return out
}

// Whatever sound lists go in, what comes out is a sound list holding exactly
// what is on any of them.
func TestMergeOfRandomListsIsATree(t *testing.T) {
	const defaultStatus = 9 // not a status any source row has
	for seed := range uint64(1500) {
		r := rand.New(rand.NewPCG(seed, 1))
		sources := make([]Source, 1+r.IntN(4))
		for i := range sources {
			sources[i] = randomList(r)
		}
		before := copySources(sources)
		for i, src := range sources {
			if err := checkRules(src.Rows, randIsContainer); err != nil {
				t.Fatalf("seed %d: the generator made an unsound list %d: %v", seed, i, err)
			}
		}

		got := Merge(sources, randIsContainer, defaultStatus)
		fail := func(format string, args ...any) {
			t.Helper()
			t.Errorf("seed %d, %d lists: %s\n sources %v\n got     %v", seed, len(sources), fmt.Sprintf(format, args...), before, got)
		}
		if !reflect.DeepEqual(sources, before) {
			t.Fatalf("seed %d: Merge changed its sources", seed)
		}
		if err := checkRules(got, randIsContainer); err != nil {
			fail("%v", err)
			continue
		}

		// The items: those of every source, and no others.
		want := map[int64]bool{}
		for _, src := range sources {
			for id := range itemSet(src.Rows) {
				want[id] = true
			}
		}
		if items := itemSet(got); !reflect.DeepEqual(items, want) {
			fail("items %v, want %v", items, want)
		}

		// What is there: every row that came out is on some source, and
		// everything on any source came out (a copy of a container once,
		// inside what the first list with it has it inside; anything else
		// once for each place and notes); each holds at least as many as any
		// source counting in its unit.
		gotAt, gotInside := wheres(got, randIsContainer)
		at := map[where]int{}
		for i, w := range gotAt {
			at[w] = i
		}
		onSources := map[where]bool{}
		firstCompartment := map[where]*int64{}   // the compartment a row has on the first list that has it
		firstInside := map[where]copyKey{}       // and what it is inside there
		keptStatus := map[int64]map[int64]bool{} // item -> the statuses it has on sources that keep theirs
		for i, src := range sources {
			srcAt, srcInside := wheres(src.Rows, randIsContainer)
			for k, r := range src.Rows {
				w := srcAt[k]
				if !onSources[w] {
					firstCompartment[w], firstInside[w] = r.CompartmentID, srcInside[k]
				}
				onSources[w] = true
				if src.KeepStatus {
					if keptStatus[r.ItemID] == nil {
						keptStatus[r.ItemID] = map[int64]bool{}
					}
					keptStatus[r.ItemID][r.StatusID] = true
				}
				j, ok := at[w]
				switch {
				case !ok:
					fail("list %d's item %d in %d is missing", i, r.ItemID, containerOf(r))
				case i == 0 && !sameText(got[j].Unit, r.Unit):
					fail("the first list's item %d in %d changed its unit", r.ItemID, containerOf(r))
				case sameText(got[j].Unit, r.Unit) && got[j].Quantity < r.Quantity:
					fail("list %d's item %d in %d (x%d) came out as x%d", i, r.ItemID, containerOf(r), r.Quantity, got[j].Quantity)
				}
			}
		}
		if len(at) != len(got) {
			fail("%d rows for %d different things", len(got), len(at))
		}
		for i, e := range got {
			w := gotAt[i]
			if !onSources[w] {
				fail("item %d in %d is on no source", e.ItemID, containerOf(e))
			}
			if gotInside[i] != firstInside[w] {
				fail("item %d is inside %v, and the first list with it has it inside %v", e.ItemID, gotInside[i], firstInside[w])
			}
			if !sameID(e.CompartmentID, firstCompartment[w]) {
				fail("item %d in %d is not in the compartment the first list with it has it in", e.ItemID, containerOf(e))
			}
			if e.StatusID != defaultStatus && !keptStatus[e.ItemID][e.StatusID] {
				fail("item %d has status %d, which is neither the default nor one a source keeping its statuses has", e.ItemID, e.StatusID)
			}
		}

		if len(sources) == 1 {
			// A copy: the same rows in the same order, statuses aside.
			want := append([]Entry(nil), sources[0].Rows...)
			if !sources[0].KeepStatus {
				for i := range want {
					want[i].StatusID = defaultStatus
				}
			}
			if !reflect.DeepEqual(got, want) {
				fail("not a copy of the only source")
			}
		}
	}
}

// randomMess makes rows that break the rules every way a list of rows can:
// rows inside rows that are missing, that are not containers, that are
// themselves or copies of themselves, or in circles; copies of a container
// with the same notes; and placements repeated (with the same notes, or
// other ones).
func randomMess(r *rand.Rand) []Entry {
	var rows []Entry
	for id := int64(1); id <= randContainers; id++ {
		for range []int{0, 1, 1, 2}[r.IntN(4)] {
			rows = append(rows, randomRow(r, nil, id))
		}
	}
	for range r.IntN(8) {
		rows = append(rows, randomRow(r, nil, int64(randContainers+1+r.IntN(4))))
	}
	// Then each row goes anywhere: the top level, inside any of the rows
	// (itself included), or inside a row that is not there.
	ghost := Entry{ID: noRow, ItemID: 99}
	for i := range rows {
		var in *Entry
		switch n := r.IntN(len(rows) + 4); {
		case n < len(rows):
			in = &rows[n]
		case n == len(rows):
			in = &ghost
		}
		e := randomRow(r, in, rows[i].ItemID)
		e.ID = rows[i].ID
		rows[i] = e
	}
	r.Shuffle(len(rows), func(i, j int) { rows[i], rows[j] = rows[j], rows[i] })
	return rows
}

func TestSoundOfRandomRowsIsATree(t *testing.T) {
	for seed := range uint64(3000) {
		r := rand.New(rand.NewPCG(seed, 2))
		in := randomMess(r)
		before := append([]Entry(nil), in...)
		wasSound := checkRules(before, randIsContainer) == nil

		got := sound(append([]Entry(nil), in...), randIsContainer)
		if err := checkRules(got, randIsContainer); err != nil {
			t.Errorf("seed %d: %v\n in  %v\n got %v", seed, err, before, got)
			continue
		}
		if !reflect.DeepEqual(itemSet(got), itemSet(before)) {
			t.Errorf("seed %d: sound lost an item\n in  %v\n got %v", seed, before, got)
		}
		if wasSound && !reflect.DeepEqual(got, before) {
			t.Errorf("seed %d: sound changed rows that were sound already\n in  %v\n got %v", seed, before, got)
		}
		if again := sound(append([]Entry(nil), got...), randIsContainer); !reflect.DeepEqual(again, got) {
			t.Errorf("seed %d: sound of its own output changed it\n first  %v\n second %v", seed, got, again)
		}

		// And through Merge, as the only source or with a sound list.
		for _, sources := range [][]Source{
			{{Rows: append([]Entry(nil), in...)}},
			{{Rows: append([]Entry(nil), in...)}, randomList(r)},
			{randomList(r), {Rows: append([]Entry(nil), in...)}},
		} {
			got := Merge(sources, randIsContainer, 1)
			if err := checkRules(got, randIsContainer); err != nil {
				t.Errorf("seed %d: merge of %d lists: %v\n sources %v", seed, len(sources), err, sources)
			}
		}
	}
}

// ---------------------------------------------------------------- importing

func TestImportAddsWhatTheListLacks(t *testing.T) {
	have := []string{"car @packed", "bag in car/boot @packed", "socks in bag x2 pairs @missing", "comb in bag x3", "towel x4"}
	sources := []Source{
		// This list's bag is somewhere else, with other socks in it; its kit
		// and what is in the kit are new.
		list("bag @missing", "socks in bag/lid x5 pairs @packed", "comb in bag", "kit in bag/pocket @packed", "towel in kit"),
		// Another: the same socks again (fewer than the first's), other socks
		// (with notes, and loose), a comb counted another way.
		list("lamp @packed", "bag", "socks in bag x4 pairs", "socks in bag #wool", "socks x9 pairs @missing", "comb in bag x7 pcs", "towel x2"),
	}
	before := rows(have...)
	add, raise := Import(before, sources, mergeContainers, stored)
	// What is new, in the order the sources have it, at the default status
	// whatever status it has there.
	wantRows(t, "added", add, "kit in bag/pocket", "towel in kit", "lamp", "socks in bag #wool", "socks x9 pairs")
	// Only the socks in the bag go up: to the most any source has. The comb
	// is counted in another unit there, and the list has more towels already.
	if want := map[int]int64{2: 5}; !reflect.DeepEqual(raise, want) {
		t.Errorf("raised %v, want %v", raise, want)
	}
	// The list's own rows were not touched: the bag is where it was, the
	// socks in no compartment and still missing.
	wantRows(t, "the list afterwards", before, have...)
}

func TestImportIntoAnEmptyListAndOfNothing(t *testing.T) {
	// Into an empty list: what a new list made from the sources would hold.
	a, b := list("bag @packed", "socks in bag x2"), list("car", "bag in car", "socks in bag x3", "comb in bag @missing")
	add, raise := Import(nil, []Source{a, b}, mergeContainers, stored)
	wantRows(t, "into an empty list", add, show(merge(a, b))...)
	if len(raise) != 0 {
		t.Errorf("into an empty list: raised %v", raise)
	}
	// Nothing, an empty list, or the list's own rows over again: no change.
	have := rows("car", "bag in car", "socks in bag x3 #wool")
	for what, sources := range map[string][]Source{
		"no sources": nil, "an empty source": {list()}, "itself": {list("car", "bag in car", "socks in bag x3 #wool")},
		"less of the same": {list("bag", "socks in bag x2 #wool")},
	} {
		if add, raise := Import(have, sources, mergeContainers, stored); len(add) != 0 || len(raise) != 0 {
			t.Errorf("%s: added %v, raised %v", what, show(add), raise)
		}
	}
}

// Importing gives the list what a new list made from it and the sources, the
// list first, would hold: its own rows first, as they were but for the
// quantities, then the new ones.
func TestImportOfRandomListsIsTheMergeWithTheListFirst(t *testing.T) {
	const defaultStatus = 9
	for seed := range uint64(1500) {
		r := rand.New(rand.NewPCG(seed, 3))
		have := randomList(r).Rows
		sources := make([]Source, 1+r.IntN(3))
		for i := range sources {
			sources[i] = randomList(r)
		}
		haveBefore, sourcesBefore := append([]Entry(nil), have...), copySources(sources)

		add, raise := Import(have, sources, randIsContainer, defaultStatus)
		if !reflect.DeepEqual(have, haveBefore) || !reflect.DeepEqual(sources, sourcesBefore) {
			t.Fatalf("seed %d: Import changed what it was given", seed)
		}
		after := append([]Entry(nil), have...)
		for i, q := range raise {
			if q <= after[i].Quantity {
				t.Errorf("seed %d: row %d goes from x%d to x%d, which is no more", seed, i, after[i].Quantity, q)
			}
			after[i].Quantity = q
		}
		after = append(after, add...)
		if err := checkRules(after, randIsContainer); err != nil {
			t.Errorf("seed %d: %v\n list    %v\n sources %v\n after   %v", seed, err, haveBefore, sourcesBefore, after)
			continue
		}
		want := Merge(append([]Source{{KeepStatus: true, Rows: have}}, sources...), randIsContainer, defaultStatus)
		if !reflect.DeepEqual(after, want) {
			t.Errorf("seed %d: not the merge with the list first\n list    %v\n sources %v\n after   %v\n want    %v", seed, haveBefore, sourcesBefore, after, want)
		}
		// Importing the same lists again changes nothing more.
		if add, raise := Import(after, sources, randIsContainer, defaultStatus); len(add) != 0 || len(raise) != 0 {
			t.Errorf("seed %d: a second import added %v and raised %v", seed, add, raise)
		}
	}
}
