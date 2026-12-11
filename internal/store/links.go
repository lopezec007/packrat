package store

// Lists that link other lists (List_Links): what a linked list has is shown
// on the list that links it, as it is on the linked list now, and nothing of
// it is copied. Only where each of those entries stands on the linking list
// is its own: a status and notes, kept apart from the entry
// (List_Link_Entries), so the linked list is not changed from the list that
// links it.
//
// Links are followed further: when A links B and B links C, A shows what B
// has and what C has, each list once, in a group of its own. A list is never
// shown on itself, so links that go round in a circle do no harm.
//
// A linked entry with no row of its own on the linking list (or a row with
// no status) is at the default status, the one a new entry starts with; one
// with no notes of its own shows the entry's notes.
//
// A link has a place on the list that links it (List_Links.Parent_ID and
// Compartment_ID): inside one of that list's own entries whose item is a
// container, optionally in one of the container's compartments, or at the
// top level. A list reached through others is where the list that shows it
// (at the fewest links from the list looking: LinkedList.Via) put it. The
// place is never lost: when its entry goes, the link goes to the top level,
// or to where the container's kept contents go (contents.go DeleteContent).
//
// A link can also be turned into a copy (ConvertLink): the linked list's
// entries become the list's own, where the link was.

import (
	"context"
	"errors"
	"sort"

	"github.com/jackc/pgx/v5"
)

// LinkedList is one of the lists a list links, directly or through others,
// with its entries as the linking list sees them.
type LinkedList struct {
	ListID int64  `json:"list_id"`
	Name   string `json:"name"`
	// Direct says the list links it itself, not only through another list.
	Direct bool `json:"direct"`
	// Via is the list whose link shows it: the list itself for a direct
	// link; for a list reached through others, the one that links it at the
	// fewest links from the list (ties: the lowest id), which is always the
	// list itself or one of the lists it shows.
	Via int64 `json:"via"`
	// ParentID and CompartmentID are where Via's link puts it on Via: inside
	// that entry of Via's own (a container), in that compartment of it; both
	// null for the top level.
	ParentID      *int64 `json:"parent_id"`
	CompartmentID *int64 `json:"compartment_id"`
	// RootID is the linked list's own top-level container (List.RootID).
	RootID   *int64        `json:"root_id"`
	Contents []LinkedEntry `json:"contents"`
}

// LinkPlace is where a link puts the linked list on the list that links it:
// inside ParentID (an entry of the linking list's own whose item is a
// container), in CompartmentID (one of that container's compartments), or
// at the top level (both nil).
type LinkPlace struct {
	ParentID      *int64 `json:"parent_id"`
	CompartmentID *int64 `json:"compartment_id"`
}

// linkPlaceCols read a link's place (k): a compartment with no entry to be
// in (which only the foreign key's backstop can leave) is none.
const linkPlaceCols = `k.Parent_ID, CASE WHEN k.Parent_ID IS NULL THEN NULL ELSE k.Compartment_ID END`

// LinkedEntry is an entry of a linked list as the linking list sees it: the
// entry as it is on its own list, except that StatusID and Notes are the
// linking list's. SourceNotes is the entry's own notes.
type LinkedEntry struct {
	Content
	SourceNotes *string `json:"source_notes"`
}

// reachSQL begins a query about the lists that list $1 links, directly or
// through other lists: linked(ID) is each of them once, without $1 itself.
// (UNION, not UNION ALL, so that links in a circle end.)
const reachSQL = `
	WITH RECURSIVE reach(ID) AS (
	    SELECT Source_List_ID FROM List_Links WHERE List_ID = $1
	    UNION
	    SELECT k.Source_List_ID FROM List_Links k JOIN reach r ON k.List_ID = r.ID
	), linked(ID) AS (
	    SELECT ID FROM reach WHERE ID <> $1
	)`

// reachAllSQL begins a query about every list's links at once: reach(List_ID,
// Source_ID) is each list with each list it links, directly or through
// others, without the list itself.
const reachAllSQL = `
	WITH RECURSIVE walk(List_ID, Source_ID) AS (
	    SELECT List_ID, Source_List_ID FROM List_Links
	    UNION
	    SELECT w.List_ID, k.Source_List_ID FROM walk w JOIN List_Links k ON k.List_ID = w.Source_ID
	), reach(List_ID, Source_ID) AS (
	    SELECT List_ID, Source_ID FROM walk WHERE List_ID <> Source_ID
	)`

// linkedEntryCols are a linked entry's columns: the entry's (c) and the
// linking list's status and notes for it (o; null when it has none).
const linkedEntryCols = `c.ID, c.List_ID, c.Parent_ID, c.Container_ID, c.Compartment_ID, c.Item_ID, c.Quantity, c.Unit, c.Status_ID, c.Notes, o.Status_ID, o.Notes`

// scanLinkedEntry reads linkedEntryCols. When the linking list has no
// status of its own for the entry, StatusID is left 0 and atDefault says so:
// the caller puts in the default status once the rows are read (a
// transaction cannot ask anything else while it is reading them).
func scanLinkedEntry(row pgx.Row) (e LinkedEntry, atDefault bool, err error) {
	var status *int64
	var notes *string
	c := &e.Content
	if err := row.Scan(&c.ID, &c.ListID, &c.ParentID, &c.ContainerID, &c.CompartmentID, &c.ItemID, &c.Quantity, &c.Unit, &c.StatusID, &c.Notes, &status, &notes); err != nil {
		return e, false, err
	}
	e.SourceNotes = c.Notes
	if notes != nil {
		c.Notes = notes
	}
	if status == nil {
		c.StatusID = 0
		return e, true, nil
	}
	c.StatusID = *status
	return e, false, nil
}

// linksOf fills in what a list links directly and how many lists link it.
func linksOf(ctx context.Context, q querier, l *List) error {
	rows, err := q.Query(ctx, `SELECT Source_List_ID FROM List_Links WHERE List_ID = $1 ORDER BY Source_List_ID`, l.ID)
	if err != nil {
		return err
	}
	l.Links = []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		l.Links = append(l.Links, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	return q.QueryRow(ctx, `SELECT count(*) FROM List_Links WHERE Source_List_ID = $1`, l.ID).Scan(&l.LinkedBy)
}

// queryLinked reads every list that a list links, directly or through
// others, with its entries as the list sees them: the lists it links
// directly first, then by name; each list's entries in the order
// queryContents gives.
func queryLinked(ctx context.Context, q querier, listID int64) ([]LinkedList, error) {
	out := []LinkedList{}
	at := map[int64]int{}
	rows, err := q.Query(ctx, reachSQL+`
		SELECT l.ID, l.Name, EXISTS (SELECT 1 FROM List_Links k WHERE k.List_ID = $1 AND k.Source_List_ID = l.ID) AS direct, l.Root_Content_ID
		FROM Lists l WHERE l.ID IN (SELECT ID FROM linked)
		ORDER BY direct DESC, lower(l.Name), l.ID`, listID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		l := LinkedList{Contents: []LinkedEntry{}}
		if err := rows.Scan(&l.ListID, &l.Name, &l.Direct, &l.RootID); err != nil {
			rows.Close()
			return nil, err
		}
		at[l.ListID] = len(out)
		out = append(out, l)
		ids = append(ids, l.ListID)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(ids) == 0 {
		return out, err
	}
	if err := linkedVia(ctx, q, listID, out, at); err != nil {
		return nil, err
	}

	entries, err := q.Query(ctx, `
		SELECT `+linkedEntryCols+`
		FROM List_Contents c LEFT JOIN List_Link_Entries o ON o.List_ID = $1 AND o.Content_ID = c.ID
		WHERE c.List_ID = ANY($2)
		ORDER BY c.ID`, listID, ids)
	if err != nil {
		return nil, err
	}
	type pos struct{ list, entry int }
	var atDefault []pos
	for entries.Next() {
		e, def, err := scanLinkedEntry(entries)
		if err != nil {
			entries.Close()
			return nil, err
		}
		i := at[e.ListID]
		if def {
			atDefault = append(atDefault, pos{i, len(out[i].Contents)})
		}
		out[i].Contents = append(out[i].Contents, e)
	}
	entries.Close()
	if err := entries.Err(); err != nil || len(atDefault) == 0 {
		return out, err
	}
	def, err := defaultStatusID(ctx, q)
	if err != nil {
		return nil, err
	}
	for _, p := range atDefault {
		out[p.list].Contents[p.entry].StatusID = def
	}
	return out, nil
}

// linkedVia fills in, for each list that listID shows (out, at: by list id),
// which list's link shows it and where that link puts it. A walk out from
// listID one link at a time: the lists at each distance are taken in id
// order, so the first to reach a list is the lowest of those at the fewest
// links from listID.
func linkedVia(ctx context.Context, q querier, listID int64, out []LinkedList, at map[int64]int) error {
	type edge struct {
		source int64
		place  LinkPlace
	}
	links := map[int64][]edge{}
	rows, err := q.Query(ctx, reachSQL+`
		SELECT k.List_ID, k.Source_List_ID, `+linkPlaceCols+`
		FROM List_Links k WHERE k.List_ID = $1 OR k.List_ID IN (SELECT ID FROM linked)
		ORDER BY k.List_ID, k.Source_List_ID`, listID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var from int64
		var e edge
		if err := rows.Scan(&from, &e.source, &e.place.ParentID, &e.place.CompartmentID); err != nil {
			rows.Close()
			return err
		}
		links[from] = append(links[from], e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	seen := map[int64]bool{listID: true}
	level := []int64{listID}
	for len(level) > 0 {
		sort.Slice(level, func(i, j int) bool { return level[i] < level[j] })
		var next []int64
		for _, from := range level {
			for _, e := range links[from] {
				if seen[e.source] {
					continue
				}
				seen[e.source] = true
				next = append(next, e.source)
				if i, ok := at[e.source]; ok {
					out[i].Via, out[i].ParentID, out[i].CompartmentID = from, e.place.ParentID, e.place.CompartmentID
				}
			}
		}
		level = next
	}
	return nil
}

// checkLinkPlace verifies a place on a list for a link (LinkPlace): the
// parent is an entry of the list's own whose item is a container (its flag
// held still until the transaction ends, as for an entry put inside it), and
// the compartment one of that container's.
func checkLinkPlace(ctx context.Context, tx pgx.Tx, listID int64, at LinkPlace) error {
	if at.ParentID == nil {
		if at.CompartmentID != nil {
			return Invalid("a linked list at the top level of a list is in no container, so it cannot be in a compartment")
		}
		return nil
	}
	var item int64
	var name string
	var is bool
	err := pgx.ErrNoRows
	if fitsInt(*at.ParentID) {
		err = tx.QueryRow(ctx, `
			SELECT c.Item_ID, i.Name, i.Is_Container FROM List_Contents c JOIN Items i ON i.ID = c.Item_ID
			WHERE c.ID = $1 AND c.List_ID = $2 FOR SHARE OF i`, *at.ParentID, listID).Scan(&item, &name, &is)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return Invalid("parent_id: there is no entry %d on this list", *at.ParentID)
	}
	if err != nil {
		return err
	}
	if !is {
		return Invalid("parent_id: %q is not a container", name)
	}
	return checkCompartment(ctx, tx, at.CompartmentID, spot{parent: at.ParentID, container: &item})
}

// linkedEntry reads one entry of a list that listID links (directly or
// through others) as listID sees it; ErrNotFound when the entry is on none
// of them.
func linkedEntry(ctx context.Context, q querier, listID, contentID int64) (*LinkedEntry, error) {
	e, def, err := scanLinkedEntry(q.QueryRow(ctx, reachSQL+`
		SELECT `+linkedEntryCols+`
		FROM List_Contents c LEFT JOIN List_Link_Entries o ON o.List_ID = $1 AND o.Content_ID = c.ID
		WHERE c.ID = $2 AND c.List_ID IN (SELECT ID FROM linked)`, listID, contentID))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if def {
		if e.StatusID, err = defaultStatusID(ctx, q); err != nil {
			return nil, err
		}
	}
	return &e, nil
}

// LinkLists makes a list link other lists (sources: at least one; repeats,
// and lists it links already, are passed over), each list it newly links in
// the place given (lists it links already stay where they are), and returns
// the list.
func (s *Store) LinkLists(ctx context.Context, id int64, sources []int64, at LinkPlace) (*ListDetail, error) {
	if !fitsSmallint(id) {
		return nil, ErrNotFound
	}
	if len(sources) == 0 {
		return nil, Invalid("sources: name at least one list to link")
	}
	for _, src := range sources {
		if src == id {
			return nil, Invalid("sources: a list cannot link itself")
		}
	}
	var out *ListDetail
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		// Every list involved is locked in id order, as for an import, so
		// that two lists linking each other at once wait instead of
		// deadlocking; and none of the sources can go before the link is
		// written.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM Lists WHERE ID = ANY($1) ORDER BY ID FOR UPDATE`, lockable(append([]int64{id}, sources...))); err != nil {
			return err
		}
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		if err := checkLinkPlace(ctx, tx, id, at); err != nil {
			return err
		}
		seen := map[int64]bool{}
		for _, src := range sources {
			if seen[src] {
				continue
			}
			seen[src] = true
			var one int
			err := pgx.ErrNoRows
			if fitsSmallint(src) {
				err = tx.QueryRow(ctx, `SELECT 1 FROM Lists WHERE ID = $1`, src).Scan(&one)
			}
			if errors.Is(err, pgx.ErrNoRows) {
				return Invalid("sources: there is no list %d", src)
			}
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO List_Links (List_ID, Source_List_ID, Parent_ID, Compartment_ID) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
				id, src, at.ParentID, at.CompartmentID); err != nil {
				return err
			}
		}
		var err error
		out, err = getList(ctx, tx, id)
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "list")
	}
	return out, nil
}

// UnlinkList stops a list linking another directly (ErrNotFound when it does
// not) and returns the list. Statuses and notes that lists kept for entries
// they no longer reach go with the link (pruneLinkEntries).
func (s *Store) UnlinkList(ctx context.Context, id, source int64) (*ListDetail, error) {
	var out *ListDetail
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		if !fitsSmallint(source) {
			return ErrNotFound
		}
		tag, err := tx.Exec(ctx, `DELETE FROM List_Links WHERE List_ID = $1 AND Source_List_ID = $2`, id, source)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		if err := pruneLinkEntries(ctx, tx); err != nil {
			return err
		}
		out, err = getList(ctx, tx, id)
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "list")
	}
	return out, nil
}

// pruneLinkEntries deletes the statuses and notes that lists keep for
// entries of lists they no longer link, directly or through others. A link
// that goes takes away more than the one list (A links B links C: when B
// stops linking C, A no longer shows C either), so every list is looked at.
// Were they kept, they would come back with a link made again some day, and
// meanwhile hold on to statuses no one can see.
func pruneLinkEntries(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, reachAllSQL+`
		DELETE FROM List_Link_Entries o
		USING List_Contents c
		WHERE c.ID = o.Content_ID
		  AND NOT EXISTS (SELECT 1 FROM reach r WHERE r.List_ID = o.List_ID AND r.Source_ID = c.List_ID)`)
	return err
}

// UpdateLinked changes where an entry of a linked list stands on a list that
// links it (fields: status_id, and notes: null or "" shows the entry's own
// notes again) and returns the entry as the list sees it. The entry itself,
// on its own list, is not changed.
func (s *Store) UpdateLinked(ctx context.Context, listID, contentID int64, f Fields) (*LinkedEntry, error) {
	if err := f.only("a linked entry", "status_id", "notes"); err != nil {
		return nil, err
	}
	if !fitsSmallint(listID) || !fitsInt(contentID) {
		return nil, ErrNotFound
	}
	notes, notesSent, err := optionalText(f, "notes", maxNotes)
	if err != nil {
		return nil, err
	}
	status, statusNull, statusSent, err := f.Int("status_id")
	if err != nil {
		return nil, err
	}
	if statusSent && statusNull {
		return nil, Invalid("status_id is required")
	}
	var out *LinkedEntry
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockList(ctx, tx, listID); err != nil {
			return err
		}
		// The entry has to be on a list this one reaches. FOR KEY SHARE: it
		// cannot be taken off its list before its status here is written.
		var one int
		err := tx.QueryRow(ctx, reachSQL+`
			SELECT 1 FROM List_Contents c WHERE c.ID = $2 AND c.List_ID IN (SELECT ID FROM linked) FOR KEY SHARE OF c`, listID, contentID).Scan(&one)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if statusSent {
			if err := statusExists(ctx, tx, status); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO List_Link_Entries (List_ID, Content_ID, Status_ID) VALUES ($1, $2, $3)
				ON CONFLICT (List_ID, Content_ID) DO UPDATE SET Status_ID = EXCLUDED.Status_ID`, listID, contentID, status); err != nil {
				return err
			}
		}
		if notesSent {
			if _, err := tx.Exec(ctx, `
				INSERT INTO List_Link_Entries (List_ID, Content_ID, Notes) VALUES ($1, $2, $3)
				ON CONFLICT (List_ID, Content_ID) DO UPDATE SET Notes = EXCLUDED.Notes`, listID, contentID, notes); err != nil {
				return err
			}
		}
		// A row that says nothing (the default status, the entry's own
		// notes) is no row.
		if _, err := tx.Exec(ctx, `DELETE FROM List_Link_Entries WHERE List_ID = $1 AND Content_ID = $2 AND Status_ID IS NULL AND Notes IS NULL`, listID, contentID); err != nil {
			return err
		}
		out, err = linkedEntry(ctx, tx, listID, contentID)
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "linked entry")
	}
	return out, nil
}

// setLinkedStatuses gives every entry that a list shows from the lists it
// links the status, keeping their notes (SetAllStatuses). FOR KEY SHARE: an
// entry taken off its list meanwhile is passed over.
func setLinkedStatuses(ctx context.Context, tx pgx.Tx, listID, statusID int64) error {
	_, err := tx.Exec(ctx, reachSQL+`
		INSERT INTO List_Link_Entries (List_ID, Content_ID, Status_ID)
		SELECT $1, c.ID, $2 FROM List_Contents c WHERE c.List_ID IN (SELECT ID FROM linked) FOR KEY SHARE OF c
		ON CONFLICT (List_ID, Content_ID) DO UPDATE SET Status_ID = EXCLUDED.Status_ID`, listID, statusID)
	return err
}

// copyLinks gives a list that has just taken the entries of sources (a list
// made from them, or an import into it) a link to every list that any of
// the sources links directly, except itself and lists it links already. It
// says how many links it made.
//
// Each link is placed in the list's entry that corresponds to the entry the
// source's link is placed in, in the same compartment: the copy of the same
// container with the same notes (a copy of a container is known by its item
// and notes on every list: merge.go), which the list now has wherever the
// source had it. With no such entry, or none to look for, the link is at the
// top level. When several sources link one list, the first of them (in the
// order given) says where.
func copyLinks(ctx context.Context, tx pgx.Tx, listID int64, sources []int64) (int, error) {
	tag, err := tx.Exec(ctx, `
		INSERT INTO List_Links (List_ID, Source_List_ID, Parent_ID, Compartment_ID)
		SELECT DISTINCT ON (k.Source_List_ID) $1::smallint, k.Source_List_ID, d.ID, CASE WHEN d.ID IS NULL THEN NULL ELSE k.Compartment_ID END
		FROM List_Links k
		JOIN unnest($2::int[]) WITH ORDINALITY s(ID, N) ON s.ID = k.List_ID
		LEFT JOIN List_Contents p ON p.ID = k.Parent_ID
		LEFT JOIN LATERAL (
		    SELECT min(c.ID) AS ID FROM List_Contents c
		    WHERE c.List_ID = $1 AND c.Item_ID = p.Item_ID AND c.Notes IS NOT DISTINCT FROM p.Notes
		) d ON true
		WHERE k.Source_List_ID <> $1
		ORDER BY k.Source_List_ID, s.N
		ON CONFLICT DO NOTHING`, listID, lockable(sources))
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}

// countCopiedLinks is how many links copyLinks would make (listID 0: for a
// list not made yet).
func countCopiedLinks(ctx context.Context, q querier, listID int64, sources []int64) (int, error) {
	var n int
	err := q.QueryRow(ctx, `
		SELECT count(DISTINCT k.Source_List_ID) FROM List_Links k
		WHERE k.List_ID = ANY($2) AND k.Source_List_ID <> $1
		  AND NOT EXISTS (SELECT 1 FROM List_Links h WHERE h.List_ID = $1 AND h.Source_List_ID = k.Source_List_ID)`,
		listID, lockable(sources)).Scan(&n)
	return n, err
}

// MoveLink changes where a list shows a list it links directly (fields:
// parent_id, compartment_id, either or both, as LinkPlace has them) and
// returns the list; ErrNotFound unless it links source directly. As for an
// entry: parent_id alone, naming another container, takes the link out of
// its compartment; null takes it to the top level, out of any compartment;
// compartment_id alone is a compartment of the container it is in.
func (s *Store) MoveLink(ctx context.Context, id, source int64, f Fields) (*ListDetail, error) {
	if err := f.only("a link", "parent_id", "compartment_id"); err != nil {
		return nil, err
	}
	parent, parentSent, err := idField(f, "parent_id")
	if err != nil {
		return nil, err
	}
	compartment, compartmentSent, err := idField(f, "compartment_id")
	if err != nil {
		return nil, err
	}
	var out *ListDetail
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		if !fitsSmallint(source) {
			return ErrNotFound
		}
		var cur LinkPlace
		err := tx.QueryRow(ctx, `SELECT `+linkPlaceCols+` FROM List_Links k WHERE k.List_ID = $1 AND k.Source_List_ID = $2`, id, source).Scan(&cur.ParentID, &cur.CompartmentID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		to := cur
		if parentSent {
			to.ParentID = parent
		}
		switch {
		case compartmentSent:
			to.CompartmentID = compartment
		case to.ParentID == nil || !sameID(to.ParentID, cur.ParentID):
			to.CompartmentID = nil // (a compartment is part of its container)
		}
		if err := checkLinkPlace(ctx, tx, id, to); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE List_Links SET Parent_ID = $3, Compartment_ID = $4 WHERE List_ID = $1 AND Source_List_ID = $2`,
			id, source, to.ParentID, to.CompartmentID); err != nil {
			return err
		}
		out, err = getList(ctx, tx, id)
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "link")
	}
	return out, nil
}

// ConvertLink turns a list's direct link to source into a copy (ErrNotFound
// unless it links source directly): source's own entries become entries of
// the list, where the link was, and the link goes. In one transaction:
//
//   - The entries are copied as an import copies them (merge.go Import, so
//     a placement the list already has stays, its quantity raised when the
//     units match, and a container the list already has with the same notes
//     stays where it is, taking what the source packs into it), except that
//     the source's top-level entries go into the link's parent entry and
//     compartment (or the list's top level), and that each entry has the
//     status and notes it had on the list as a linked entry: the list's own
//     for it, else the default status and the entry's own notes. Whether two
//     entries are the same is judged on those notes.
//   - The list links, directly, what source links directly (not itself, not
//     twice), each placed in the copied entry that corresponds to where
//     source placed it (the copy of that container with the notes it now
//     has on the list), else where the link was.
//   - The link goes, and with it what lists kept for entries they no longer
//     reach (pruneLinkEntries); what the list kept for entries of lists it
//     still reaches stays. Source itself is not changed.
//
// It says what it did as an import does.
func (s *Store) ConvertLink(ctx context.Context, id, source int64) (*Imported, error) {
	if !fitsSmallint(id) || !fitsSmallint(source) {
		return nil, ErrNotFound
	}
	out := &Imported{}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		// Both lists locked in id order, as for an import.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM Lists WHERE ID = ANY($1) ORDER BY ID FOR UPDATE`, []int64{id, source}); err != nil {
			return err
		}
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		var at LinkPlace
		err := tx.QueryRow(ctx, `SELECT `+linkPlaceCols+` FROM List_Links k WHERE k.List_ID = $1 AND k.Source_List_ID = $2`, id, source).Scan(&at.ParentID, &at.CompartmentID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		def, err := defaultStatusID(ctx, tx)
		if err != nil {
			return err
		}
		srcs, isContainer, err := loadSources(ctx, tx, []int64{source})
		if err != nil {
			return err
		}
		src := srcs[0]
		src.KeepStatus = true

		// Each entry as the list shows it.
		type overlay struct {
			status *int64
			notes  *string
		}
		over := map[int64]overlay{}
		rows, err := tx.Query(ctx, `
			SELECT o.Content_ID, o.Status_ID, o.Notes FROM List_Link_Entries o JOIN List_Contents c ON c.ID = o.Content_ID
			WHERE o.List_ID = $1 AND c.List_ID = $2`, id, source)
		if err != nil {
			return err
		}
		for rows.Next() {
			var content int64
			var o overlay
			if err := rows.Scan(&content, &o.status, &o.notes); err != nil {
				rows.Close()
				return err
			}
			over[content] = o
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		shown := make(map[int64]Entry, len(src.Rows)) // by the source's row id, as the list shows it
		for i := range src.Rows {
			r := &src.Rows[i]
			r.StatusID = def
			if o, ok := over[r.ID]; ok {
				if o.status != nil {
					r.StatusID = *o.status
				}
				if o.notes != nil {
					r.Notes = o.notes
				}
			}
			shown[r.ID] = *r
		}

		contents, err := queryContents(ctx, tx, id)
		if err != nil {
			return err
		}
		have := make([]Entry, len(contents))
		for i, c := range contents {
			have[i] = entryOf(c)
		}
		if err := markContainers(ctx, tx, isContainer, have); err != nil {
			return err
		}
		// What is at the source's top level goes where the link was: the
		// link's parent stands among the source's rows (where, being a copy
		// the list has, it stays as it is), and the top-level rows go
		// inside it, in the link's compartment.
		if at.ParentID != nil {
			var p *Entry
			for i := range have {
				if have[i].ID == *at.ParentID {
					p = &have[i]
				}
			}
			if p != nil {
				for i := range src.Rows {
					if src.Rows[i].ParentID == nil {
						src.Rows[i].ParentID, src.Rows[i].CompartmentID = &p.ID, at.CompartmentID
					}
				}
				src.Rows = append([]Entry{{ID: p.ID, ItemID: p.ItemID, Quantity: p.Quantity, Unit: p.Unit, StatusID: p.StatusID, Notes: p.Notes}}, src.Rows...)
			} else {
				at = LinkPlace{}
			}
		}
		var add []Entry
		var raise map[int]int64
		if len(shown) > 0 {
			add, raise = Import(have, []Source{src}, isContainer, def)
		}
		out.Added, out.Raised = len(add), len(raise)
		for i, q := range raise {
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Quantity = $1 WHERE ID = $2`, q, contents[i].ID); err != nil {
				return err
			}
		}
		if _, err := insertEntries(ctx, tx, id, add); err != nil {
			return err
		}

		// What the source links, placed as it was there.
		type carried struct {
			source int64
			place  LinkPlace
		}
		var carry []carried
		links, err := tx.Query(ctx, `
			SELECT k.Source_List_ID, `+linkPlaceCols+` FROM List_Links k
			WHERE k.List_ID = $1 AND k.Source_List_ID <> $2
			  AND NOT EXISTS (SELECT 1 FROM List_Links h WHERE h.List_ID = $2 AND h.Source_List_ID = k.Source_List_ID)
			ORDER BY k.Source_List_ID`, source, id)
		if err != nil {
			return err
		}
		for links.Next() {
			var c carried
			if err := links.Scan(&c.source, &c.place.ParentID, &c.place.CompartmentID); err != nil {
				links.Close()
				return err
			}
			carry = append(carry, c)
		}
		links.Close()
		if err := links.Err(); err != nil {
			return err
		}
		for _, c := range carry {
			place := at
			if c.place.ParentID != nil {
				if p, ok := shown[*c.place.ParentID]; ok {
					var to int64
					err := tx.QueryRow(ctx, `
						SELECT ID FROM List_Contents WHERE List_ID = $1 AND Item_ID = $2 AND Notes IS NOT DISTINCT FROM $3
						ORDER BY ID LIMIT 1`, id, p.ItemID, p.Notes).Scan(&to)
					if err == nil {
						place = LinkPlace{ParentID: &to, CompartmentID: c.place.CompartmentID}
					} else if !errors.Is(err, pgx.ErrNoRows) {
						return err
					}
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO List_Links (List_ID, Source_List_ID, Parent_ID, Compartment_ID) VALUES ($1, $2, $3, $4)`,
				id, c.source, place.ParentID, place.CompartmentID); err != nil {
				return err
			}
			out.Linked++
		}

		if _, err := tx.Exec(ctx, `DELETE FROM List_Links WHERE List_ID = $1 AND Source_List_ID = $2`, id, source); err != nil {
			return err
		}
		if err := pruneLinkEntries(ctx, tx); err != nil {
			return err
		}
		out.List, err = getList(ctx, tx, id)
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "list")
	}
	return out, nil
}
