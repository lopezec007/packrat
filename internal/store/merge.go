package store

// How a new list is made from other lists, and how lists are imported into
// one that exists. Pure functions over rows already read from the database
// (lists.go does the reading and writing), so the rules can be tested without
// one.
//
// The new list is the union of its sources: everything that is on any of
// them. With a single source that is a copy of it.
//
// Rows taken from a source start at the default status, since "Packed" on
// last year's trip says nothing about this year's. (Only on Import do the
// list's own entries keep theirs.)

// Entry is one List_Contents row as these functions see it.
//
// ID is the row it was read from. Rows of different lists never share an ID,
// so across the sources an ID still names one row; it is what ParentID of
// the rows inside a container names. The rows these functions return keep
// the ID of the row they were taken from, and each ParentID names another of
// the returned rows (or, from Import, a row the list already has): whoever
// writes them gives them rows of their own (lists.go insertEntries).
type Entry struct {
	ID            int64
	ParentID      *int64 // the entry (a container's) this one is inside; nil = top level
	ContainerID   *int64 // that entry's item
	CompartmentID *int64 // a compartment of ContainerID's item, or nil
	ItemID        int64
	Quantity      int64
	Unit          *string
	StatusID      int64
	Notes         *string
}

// Source is one of the lists a new list is made from. KeepStatus keeps the
// statuses of its rows instead of starting them at the default status: Import
// sets it for the list being imported into, whose entries stay as they are.
type Source struct {
	KeepStatus bool
	Rows       []Entry
}

// A list can hold several copies of a container, told apart by their notes:
// no two copies of one container on a list have the same notes, wherever on
// the list they are. So a copy is known by its item and notes alone, on every
// list: the "wool" packing cube of one list is the "wool" packing cube of
// another. copyKey is that (and of an entry that is not a container, its item
// and notes; item 0 is "no container": the top level).
type copyKey struct {
	item     int64
	hasNotes bool
	notes    string
}

func keyOf(e Entry) copyKey {
	k := copyKey{item: e.ItemID}
	if e.Notes != nil {
		k.hasNotes, k.notes = true, *e.Notes
	}
	return k
}

// place is what makes a row that is not a container one placement on a list
// (UN_List_Contents): an item with its notes, inside a copy of a container
// (or at the top level). The same item in the same copy with other notes is
// another placement, and so is the same item in another copy.
type place struct {
	in   copyKey
	what copyKey
}

// Merge combines the sources, in the order given, into the rows of a new
// list: everything found on any source.
//
//   - A copy of a container (the container with those notes) is on the new
//     list once, where the first list that has it puts it; what later lists
//     pack into that copy follows it there. Copies with different notes are
//     different containers, each with its own contents.
//   - Anything else is one row for each placement: an item, with its notes,
//     inside a copy of a container (or at the top level). Entries of an item
//     in the same copy with different notes ("wool" socks and "cotton" socks
//     in the suitcase, or socks with notes and socks without) are different
//     placements, and stay separate rows.
//   - What several lists have (the same copy, or the same placement) is one
//     row, with the largest of their quantities (when they count in the same
//     unit) and the compartment, unit and status of the first list that has
//     it.
//
// isContainer says which items are containers; defaultStatus is the status
// given to the rows (except those of a source that keeps its statuses).
func Merge(sources []Source, isContainer map[int64]bool, defaultStatus int64) []Entry {
	var out []Entry
	var in []copyKey            // the copy each row of out is inside, as its own list has it
	copies := map[copyKey]int{} // the containers on the new list, by index into out
	at := map[place]int{}       // and everything else
	for _, src := range sources {
		byID := make(map[int64]Entry, len(src.Rows))
		for _, r := range src.Rows {
			byID[r.ID] = r
		}
		for _, r := range src.Rows {
			var parent copyKey
			if r.ParentID != nil {
				// (A parent that is not among the rows leaves the row at the top level.)
				if p, ok := byID[*r.ParentID]; ok {
					parent = keyOf(p)
				}
			}
			var i int
			var dup bool
			if isContainer[r.ItemID] {
				i, dup = copies[keyOf(r)]
			} else {
				i, dup = at[place{parent, keyOf(r)}]
			}
			if dup {
				if sameText(out[i].Unit, r.Unit) && r.Quantity > out[i].Quantity {
					out[i].Quantity = r.Quantity
				}
				continue
			}
			e := r
			e.StatusID = statusFor(src, r, defaultStatus)
			if isContainer[r.ItemID] {
				copies[keyOf(r)] = len(out)
			} else {
				at[place{parent, keyOf(r)}] = len(out)
			}
			out = append(out, e)
			in = append(in, parent)
		}
	}
	if len(out) == 0 {
		return nil
	}
	// Each row goes inside the copy of its container that the new list has.
	for i := range out {
		j, ok := copies[in[i]]
		if in[i].item == 0 || !ok {
			out[i].ParentID, out[i].ContainerID, out[i].CompartmentID = nil, nil, nil // a compartment is part of its container
			continue
		}
		out[i].ParentID, out[i].ContainerID = new(out[j].ID), new(out[j].ItemID)
	}
	return sound(out, isContainer)
}

// Import works out what importing the sources into a list changes on it.
// have is what the list holds now. The outcome is what Merge would make of
// the list followed by the sources, except that the list's own entries stay
// the entries they are:
//
//   - add is the new entries: every copy of a container and every placement
//     on a source that the list does not have. They get their statuses as on
//     a new list: they start at defaultStatus.
//     One that goes inside a container the list already has names that row
//     as its ParentID; one that goes inside another new entry names that.
//   - raise gives, by index into have, the new quantity of each entry that a
//     source has too, in the same unit, with more. Nothing else about the
//     list's entries changes: not their status, compartment or notes, and a
//     container already on the list stays where it is (what the sources pack
//     into it follows it there).
func Import(have []Entry, sources []Source, isContainer map[int64]bool, defaultStatus int64) (add []Entry, raise map[int]int64) {
	// The list goes first, so it wins every disagreement, keeping its
	// statuses so that Merge leaves them alone (they are not written back
	// anyway).
	all := make([]Source, 0, len(sources)+1)
	all = append(all, Source{KeepStatus: true, Rows: have})
	all = append(all, sources...)
	merged := Merge(all, isContainer, defaultStatus)

	own := make(map[int64]int, len(have))
	for i, e := range have {
		own[e.ID] = i
	}
	raise = map[int]int64{}
	for _, e := range merged {
		if i, ok := own[e.ID]; ok {
			if e.Quantity > have[i].Quantity {
				raise[i] = e.Quantity
			}
			continue
		}
		add = append(add, e)
	}
	return add, raise
}

func statusFor(src Source, e Entry, defaultStatus int64) int64 {
	if src.KeepStatus {
		return e.StatusID
	}
	return defaultStatus
}

// sound makes sure the rows are what a list can hold, whatever went in:
//
//   - no two copies of a container have the same notes: the first is kept,
//     and what was inside the others goes inside it;
//   - every row is at the top level or inside a container among the rows
//     that is not its own item, and following the containers up always ends
//     at the top level: a row that breaks this is moved to the top level
//     (what hangs from it stays with it);
//   - no two rows are the same placement (same parent, item and notes): the
//     first is kept.
//
// Each row's ContainerID is set from the row it is inside. Sound source
// lists cannot produce any of this; it is the guarantee that what is written
// to the database is navigable.
func sound(rows []Entry, isContainer map[int64]bool) []Entry {
	// One copy of each container: later ones stand for the first.
	first := map[copyKey]int64{}
	alias := map[int64]int64{}
	kept := rows[:0]
	for _, r := range rows {
		if isContainer[r.ItemID] {
			if id, ok := first[keyOf(r)]; ok {
				alias[r.ID] = id
				continue
			}
			first[keyOf(r)] = r.ID
		}
		kept = append(kept, r)
	}
	rows = kept
	index := make(map[int64]int, len(rows))
	for i := range rows {
		index[rows[i].ID] = i
		if p := rows[i].ParentID; p != nil {
			if id, ok := alias[*p]; ok {
				rows[i].ParentID = new(id)
			}
		}
	}
	top := func(i int) { rows[i].ParentID, rows[i].ContainerID, rows[i].CompartmentID = nil, nil, nil }
	// A parent has to be there, be a container, and be another item.
	for i := range rows {
		p := rows[i].ParentID
		if p == nil {
			top(i) // (no container: no compartment either)
			continue
		}
		j, ok := index[*p]
		if !ok || !isContainer[rows[j].ItemID] || rows[j].ItemID == rows[i].ItemID {
			top(i)
			continue
		}
		rows[i].ContainerID = new(rows[j].ItemID)
	}
	// No circles: a row from which the way up comes back to it is moved to
	// the top level, which opens its circle (what hung from the circle then
	// reaches the top through it).
	onCircle := func(i int) bool {
		at := i
		for steps := 0; steps <= len(rows); steps++ {
			if rows[at].ParentID == nil {
				return false
			}
			at = index[*rows[at].ParentID]
			if at == i {
				return true
			}
		}
		return false
	}
	for i := range rows {
		if onCircle(i) {
			top(i)
		}
	}
	// Moving rows can make two of them the same placement: keep the first.
	// (Only of what is not a container: the copies are already apart.)
	type spot struct {
		parent int64
		what   copyKey
	}
	seen := map[spot]bool{}
	out := rows[:0]
	for _, r := range rows {
		s := spot{what: keyOf(r)}
		if r.ParentID != nil {
			s.parent = *r.ParentID
		}
		if seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, r)
	}
	return out
}
