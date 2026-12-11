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

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// LinkedList is one of the lists a list links, directly or through others,
// with its entries as the linking list sees them.
type LinkedList struct {
	ListID int64  `json:"list_id"`
	Name   string `json:"name"`
	// Direct says the list links it itself, not only through another list.
	Direct   bool          `json:"direct"`
	Contents []LinkedEntry `json:"contents"`
}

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
		SELECT l.ID, l.Name, EXISTS (SELECT 1 FROM List_Links k WHERE k.List_ID = $1 AND k.Source_List_ID = l.ID) AS direct
		FROM Lists l WHERE l.ID IN (SELECT ID FROM linked)
		ORDER BY direct DESC, lower(l.Name), l.ID`, listID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		l := LinkedList{Contents: []LinkedEntry{}}
		if err := rows.Scan(&l.ListID, &l.Name, &l.Direct); err != nil {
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
// and lists it links already, are passed over) and returns the list.
func (s *Store) LinkLists(ctx context.Context, id int64, sources []int64) (*ListDetail, error) {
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
			if _, err := tx.Exec(ctx, `INSERT INTO List_Links (List_ID, Source_List_ID) VALUES ($1, $2) ON CONFLICT DO NOTHING`, id, src); err != nil {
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
func copyLinks(ctx context.Context, tx pgx.Tx, listID int64, sources []int64) (int, error) {
	tag, err := tx.Exec(ctx, `
		INSERT INTO List_Links (List_ID, Source_List_ID)
		SELECT DISTINCT $1::smallint, Source_List_ID FROM List_Links WHERE List_ID = ANY($2) AND Source_List_ID <> $1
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
