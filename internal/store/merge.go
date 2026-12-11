package store

// How a new list is made from other lists, and how lists are imported into
// one that exists. Pure functions over rows already read from the database
// (lists.go does the reading and writing), so the rules can be tested without
// one.
//
// The new list is the union of its sources: everything that is on any of
// them. With a single source that is a copy of it.
//
// A source's rows keep their status when the source is a template (spec.md:
// on a template, Status_ID "serves as the default status"); rows taken from
// an ordinary list start at the default status instead, since "Packed" on
// last year's trip says nothing about this year's.

// Entry is one List_Contents row without its own ID and list.
type Entry struct {
	ContainerID   *int64
	CompartmentID *int64 // a compartment of ContainerID's item, or nil
	ItemID        int64
	Quantity      int64
	Unit          *string
	StatusID      int64
	Notes         *string
}

// Source is one of the lists a new list is made from.
type Source struct {
	IsTemplate bool
	Rows       []Entry
}

// place is what makes a row one placement on a list (UN_List_Contents): an
// item inside a container (0 = top level), with its notes (hasNotes false =
// none). The same item in the same container with other notes is another
// placement.
type place struct {
	container, item int64
	hasNotes        bool
	notes           string
}

func placeOf(e Entry) place {
	p := place{container: containerOf(e), item: e.ItemID}
	if e.Notes != nil {
		p.hasNotes, p.notes = true, *e.Notes
	}
	return p
}

func containerOf(e Entry) int64 {
	if e.ContainerID == nil {
		return 0
	}
	return *e.ContainerID
}

// Merge combines the sources, in the order given, into the rows of a new
// list: every placement (an item in a container, with its notes) found on
// any source.
//
//   - The same placement on several lists is one row, with the largest of
//     their quantities (when they count in the same unit) and the
//     compartment, unit and status of the first list that has it. Entries of
//     an item in the same container with different notes ("wool" socks and
//     "cotton" socks in the suitcase, or socks with notes and socks without)
//     are different placements, and stay separate rows.
//   - A container can only be in one place on a list, so it goes where the
//     first list that has it puts it; what later lists pack into it follows it
//     there.
//
// isContainer says which items are containers; defaultStatus is the status
// given to rows that come from a list that is not a template.
func Merge(sources []Source, isContainer map[int64]bool, defaultStatus int64) []Entry {
	var out []Entry
	at := map[place]int{}
	placed := map[int64]bool{} // containers already on the new list
	for _, src := range sources {
		for _, r := range src.Rows {
			p := placeOf(r)
			if i, ok := at[p]; ok {
				if sameText(out[i].Unit, r.Unit) && r.Quantity > out[i].Quantity {
					out[i].Quantity = r.Quantity
				}
				continue
			}
			if isContainer[r.ItemID] {
				if placed[r.ItemID] {
					continue
				}
				placed[r.ItemID] = true
			}
			e := r
			e.StatusID = statusFor(src, r, defaultStatus)
			at[p] = len(out)
			out = append(out, e)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return sound(out)
}

// Import works out what importing the sources into a list changes on it.
// have is what the list holds now. The outcome is what Merge would make of
// the list followed by the sources, except that the list's own entries stay
// the entries they are:
//
//   - add is the new entries: every placement on a source that the list does
//     not have. They get their statuses as on a new list (a template's are
//     kept, the others start at defaultStatus).
//   - raise gives, by index into have, the new quantity of each entry that a
//     source has in the same placement, in the same unit, with more. Nothing
//     else about the list's entries changes: not their status, compartment or
//     notes, and a container already on the list stays where it is (what the
//     sources pack into it follows it there).
func Import(have []Entry, sources []Source, isContainer map[int64]bool, defaultStatus int64) (add []Entry, raise map[int]int64) {
	// The list goes first, so it wins every disagreement; as a "template" so
	// that Merge leaves its statuses alone (they are not written back anyway).
	all := make([]Source, 0, len(sources)+1)
	all = append(all, Source{IsTemplate: true, Rows: have})
	all = append(all, sources...)
	merged := Merge(all, isContainer, defaultStatus)

	at := map[place]int{}
	onList := map[int64]bool{}
	for i, e := range have {
		at[placeOf(e)] = i
		onList[e.ItemID] = true
	}
	raise = map[int]int64{}
	for _, e := range merged {
		if i, ok := at[placeOf(e)]; ok {
			if e.Quantity > have[i].Quantity {
				raise[i] = e.Quantity
			}
			continue
		}
		// A container the list has is never added a second time. (Merge
		// only moves one of the list's own rows when the list is not a tree,
		// which the store does not let happen; this keeps it harmless.)
		if isContainer[e.ItemID] && onList[e.ItemID] {
			continue
		}
		add = append(add, e)
	}
	return add, raise
}

func statusFor(src Source, e Entry, defaultStatus int64) int64 {
	if src.IsTemplate {
		return e.StatusID
	}
	return defaultStatus
}

// sound makes sure the rows form a tree: a row whose container is not among
// the rows, or that is itself part of a circle of containers, is moved to the
// top level (what hangs from it stays with it). Sound source lists cannot
// produce either; this is the guarantee that what is written to the database
// is navigable whatever went in.
func sound(rows []Entry) []Entry {
	// reachesTop reports whether walking up from a row's container ends at
	// the top level; onCircle whether the walk comes back to the row's item.
	walk := func(parent map[int64]int64, r Entry) (reachesTop, onCircle bool) {
		c := containerOf(r)
		for steps := 0; steps <= len(rows); steps++ {
			if c == 0 {
				return true, false
			}
			if c == r.ItemID {
				return false, true
			}
			next, ok := parent[c]
			if !ok {
				return false, false
			}
			c = next
		}
		return false, false
	}
	// Each pass detaches one row and starts over (the map is then stale):
	// first the rows that are themselves the problem, then, should anything
	// still not reach the top (only possible when a container is in two
	// places), whatever is left hanging.
	for _, hanging := range []bool{false, true} {
		for range len(rows) + 1 {
			parent := map[int64]int64{}
			for _, r := range rows {
				parent[r.ItemID] = containerOf(r)
			}
			changed := false
			for i := range rows {
				c := containerOf(rows[i])
				if c == 0 {
					continue
				}
				_, present := parent[c]
				top, circle := walk(parent, rows[i])
				if !present || circle || (hanging && !top) {
					rows[i].ContainerID, rows[i].CompartmentID = nil, nil // a compartment is part of its container
					changed = true
					break
				}
			}
			if !changed {
				break
			}
		}
	}
	// Moving rows can make two of them the same placement (same container,
	// item and notes): keep the first. Rows whose notes differ stay apart.
	seen := map[place]bool{}
	out := rows[:0]
	for _, r := range rows {
		if r.ContainerID == nil {
			r.CompartmentID = nil // a compartment is part of a container
		}
		p := placeOf(r)
		if seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, r)
	}
	return out
}
