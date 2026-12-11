package store

// Lists: the packing/equipment lists themselves. What is on a list is in
// contents.go; how lists are combined into a new one, or imported into one
// that exists, is in merge.go; lists that link other lists, in links.go.

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// List is one row of Lists with a summary of its contents.
type List struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// ListCategoryID is the category (List_Categories) the list is in; null
	// = in none.
	ListCategoryID *int64 `json:"list_category_id"`
	// ListStatusID is the list's status (List_Statuses: how far along it is,
	// not the status of any entry on it); null = none.
	ListStatusID *int64 `json:"list_status_id"`
	// RootID is the list's own top-level container: one of its entries, at
	// the top level, whose item is a container. It says the list is that
	// container and what goes in it (a first aid kit), so that where the
	// list is linked the container can be drawn in place of a box for the
	// list. Null = none.
	RootID *int64 `json:"root_id"`
	// Comments is notes about the list as a whole; null = none.
	Comments *string `json:"comments"`
	// Rows is the number of entries on the list: its own List_Contents rows
	// and those of every list it links (directly or through others, each
	// once); StatusCounts splits them by status ID, a linked entry by its
	// status on this list (statuses with no rows are left out).
	Rows         int           `json:"rows"`
	StatusCounts map[int64]int `json:"status_counts"`
	// Links is the lists this list links directly, by ID; LinkedBy is how
	// many lists link it directly (links.go).
	Links    []int64 `json:"links"`
	LinkedBy int     `json:"linked_by"`
}

// Content is one List_Contents row.
type Content struct {
	ID     int64 `json:"id"`
	ListID int64 `json:"list_id"`
	// ParentID is the entry this row is inside (a container's own row on the
	// same list); null = top level. ContainerID is that entry's item.
	ParentID    *int64 `json:"parent_id"`
	ContainerID *int64 `json:"container_id"`
	// CompartmentID is the compartment of that container the row is in; null
	// = in the container, in no particular compartment.
	CompartmentID *int64  `json:"compartment_id"`
	ItemID        int64   `json:"item_id"`
	Quantity      int64   `json:"quantity"`
	Unit          *string `json:"unit"`
	StatusID      int64   `json:"status_id"`
	Notes         *string `json:"notes"`
}

// ListDetail is a list with everything on it: its own entries, and those of
// the lists it links (links.go).
type ListDetail struct {
	List
	Contents []Content    `json:"contents"`
	Linked   []LinkedList `json:"linked"`
}

const contentCols = `ID, List_ID, Parent_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Unit, Status_ID, Notes`

func scanContent(row pgx.Row) (Content, error) {
	var c Content
	err := row.Scan(&c.ID, &c.ListID, &c.ParentID, &c.ContainerID, &c.CompartmentID, &c.ItemID, &c.Quantity, &c.Unit, &c.StatusID, &c.Notes)
	return c, err
}

func queryContents(ctx context.Context, q querier, listID int64) ([]Content, error) {
	rows, err := q.Query(ctx, `SELECT `+contentCols+` FROM List_Contents WHERE List_ID = $1 ORDER BY ID`, listID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Content{}
	for rows.Next() {
		c, err := scanContent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// ListLists returns every list, by name, with its row and status counts.
func (s *Store) ListLists(ctx context.Context) ([]List, error) {
	rows, err := s.Pool.Query(ctx, `SELECT ID, Name, List_Category_ID, List_Status_ID, Root_Content_ID, Comments FROM Lists ORDER BY lower(Name), ID`)
	if err != nil {
		return nil, err
	}
	out := []List{}
	at := map[int64]int{}
	for rows.Next() {
		l := List{StatusCounts: map[int64]int{}, Links: []int64{}}
		if err := rows.Scan(&l.ID, &l.Name, &l.ListCategoryID, &l.ListStatusID, &l.RootID, &l.Comments); err != nil {
			rows.Close()
			return nil, err
		}
		at[l.ID] = len(out)
		out = append(out, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	links, err := s.Pool.Query(ctx, `SELECT List_ID, Source_List_ID FROM List_Links ORDER BY List_ID, Source_List_ID`)
	if err != nil {
		return nil, err
	}
	for links.Next() {
		var listID, sourceID int64
		if err := links.Scan(&listID, &sourceID); err != nil {
			links.Close()
			return nil, err
		}
		if i, ok := at[listID]; ok {
			out[i].Links = append(out[i].Links, sourceID)
		}
		if i, ok := at[sourceID]; ok {
			out[i].LinkedBy++
		}
	}
	links.Close()
	if err := links.Err(); err != nil {
		return nil, err
	}

	// Each list's own entries by status, then the entries it shows from the
	// lists it links by their status on it: null for the default status.
	counts, err := s.Pool.Query(ctx, `
		SELECT List_ID, Status_ID, count(*) FROM List_Contents GROUP BY List_ID, Status_ID
		UNION ALL
		(`+reachAllSQL+`
		SELECT r.List_ID, o.Status_ID, count(*)
		FROM reach r
		JOIN List_Contents c ON c.List_ID = r.Source_ID
		LEFT JOIN List_Link_Entries o ON o.List_ID = r.List_ID AND o.Content_ID = c.ID
		GROUP BY r.List_ID, o.Status_ID)`)
	if err != nil {
		return nil, err
	}
	var atDefault map[int64]int // list ID -> entries at the default status
	for counts.Next() {
		var listID int64
		var statusID *int64
		var n int
		if err := counts.Scan(&listID, &statusID, &n); err != nil {
			counts.Close()
			return nil, err
		}
		i, ok := at[listID]
		if !ok {
			continue
		}
		out[i].Rows += n
		if statusID == nil {
			if atDefault == nil {
				atDefault = map[int64]int{}
			}
			atDefault[listID] += n
		} else {
			out[i].StatusCounts[*statusID] += n
		}
	}
	counts.Close()
	if err := counts.Err(); err != nil || atDefault == nil {
		return out, err
	}
	def, err := defaultStatusID(ctx, s.Pool)
	if err != nil {
		return nil, err
	}
	for listID, n := range atDefault {
		out[at[listID]].StatusCounts[def] += n
	}
	return out, nil
}

func getList(ctx context.Context, q querier, id int64) (*ListDetail, error) {
	if !fitsSmallint(id) {
		return nil, ErrNotFound
	}
	d := &ListDetail{List: List{StatusCounts: map[int64]int{}}}
	err := q.QueryRow(ctx, `SELECT ID, Name, List_Category_ID, List_Status_ID, Root_Content_ID, Comments FROM Lists WHERE ID = $1`, id).Scan(&d.ID, &d.Name, &d.ListCategoryID, &d.ListStatusID, &d.RootID, &d.Comments)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if d.Contents, err = queryContents(ctx, q, id); err != nil {
		return nil, err
	}
	if err := linksOf(ctx, q, &d.List); err != nil {
		return nil, err
	}
	if d.Linked, err = queryLinked(ctx, q, id); err != nil {
		return nil, err
	}
	d.Rows = len(d.Contents)
	for _, c := range d.Contents {
		d.StatusCounts[c.StatusID]++
	}
	for _, l := range d.Linked {
		d.Rows += len(l.Contents)
		for _, c := range l.Contents {
			d.StatusCounts[c.StatusID]++
		}
	}
	return d, nil
}

// GetList returns one list with its contents.
func (s *Store) GetList(ctx context.Context, id int64) (*ListDetail, error) {
	return getList(ctx, s.Pool, id)
}

// ItemList is a list an item is on.
type ItemList struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// ListCategoryID is the category the list is in; null = in none.
	ListCategoryID *int64 `json:"list_category_id"`
	// Entries is how many entries of the item the list has (more than one
	// when it is in several places on it, or in one with different notes).
	Entries int `json:"entries"`
}

// ListsOfItem returns the lists an item is on, by name. (As many as the
// item's list_count.)
func (s *Store) ListsOfItem(ctx context.Context, itemID int64) ([]ItemList, error) {
	if !fitsInt(itemID) {
		return nil, ErrNotFound
	}
	var one int
	err := s.Pool.QueryRow(ctx, `SELECT 1 FROM Items WHERE ID = $1`, itemID).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT l.ID, l.Name, l.List_Category_ID, count(*)::int
		FROM List_Contents lc JOIN Lists l ON l.ID = lc.List_ID
		WHERE lc.Item_ID = $1
		GROUP BY l.ID, l.Name, l.List_Category_ID
		ORDER BY lower(l.Name), l.ID`, itemID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ItemList{}
	for rows.Next() {
		var l ItemList
		if err := rows.Scan(&l.ID, &l.Name, &l.ListCategoryID, &l.Entries); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// NewList is what CreateList needs.
type NewList struct {
	Name           string  `json:"name"`
	ListCategoryID *int64  `json:"list_category_id"` // the category to put it in; null or absent = none
	ListStatusID   *int64  `json:"list_status_id"`   // the status to give it; null or absent = none (not the sources')
	Comments       *string `json:"comments"`         // notes about the list; null, absent or blank = none
	Sources        []int64 `json:"sources"`          // lists to combine into it, in order; empty = start from scratch
}

// listCategoryExists checks that a list can be put in the category. FOR
// SHARE: it cannot be deleted before the list is written.
func listCategoryExists(ctx context.Context, q querier, id int64) error {
	if fitsSmallint(id) {
		var one int
		err := q.QueryRow(ctx, `SELECT 1 FROM List_Categories WHERE ID = $1 FOR SHARE`, id).Scan(&one)
		if err == nil || !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	return Invalid("list_category_id: there is no list category %d", id)
}

// listStatusExists checks that a list can be given the status. FOR SHARE: it
// cannot be deleted before the list is written.
func listStatusExists(ctx context.Context, q querier, id int64) error {
	if fitsSmallint(id) {
		var one int
		err := q.QueryRow(ctx, `SELECT 1 FROM List_Statuses WHERE ID = $1 FOR SHARE`, id).Scan(&one)
		if err == nil || !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	return Invalid("list_status_id: there is no list status %d", id)
}

// maxListComments is the length of Lists.Comments.
const maxListComments = 4000

// listComments tidies a list's comments as sent: trimmed, and none when
// nothing is left.
func listComments(text *string) (*string, error) {
	if text == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*text)
	if s == "" {
		return nil, nil
	}
	if len([]rune(s)) > maxListComments {
		return nil, Invalid("comments is too long (at most %d characters)", maxListComments)
	}
	return &s, nil
}

func checkListName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", Invalid("name is required")
	}
	if len([]rune(name)) > 127 {
		return "", Invalid("name is too long (at most 127 characters)")
	}
	return name, nil
}

// entryOf is a row as merge.go takes it.
func entryOf(c Content) Entry {
	return Entry{ID: c.ID, ParentID: c.ParentID, ContainerID: c.ContainerID, CompartmentID: c.CompartmentID, ItemID: c.ItemID, Quantity: c.Quantity, Unit: c.Unit, StatusID: c.StatusID, Notes: c.Notes}
}

// loadSources reads the source lists (in the order given, repeats dropped)
// and which of the items on them are containers.
func loadSources(ctx context.Context, q querier, ids []int64) ([]Source, map[int64]bool, error) {
	var sources []Source
	seen := map[int64]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		if !fitsSmallint(id) {
			return nil, nil, Invalid("sources: there is no list %d", id)
		}
		var src Source
		// FOR SHARE: the source cannot be deleted while it is being copied.
		var one int
		err := q.QueryRow(ctx, `SELECT 1 FROM Lists WHERE ID = $1 FOR SHARE`, id).Scan(&one)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil, Invalid("sources: there is no list %d", id)
		}
		if err != nil {
			return nil, nil, err
		}
		contents, err := queryContents(ctx, q, id)
		if err != nil {
			return nil, nil, err
		}
		for _, c := range contents {
			src.Rows = append(src.Rows, entryOf(c))
		}
		sources = append(sources, src)
	}

	// Which of the items on the sources are containers. FOR SHARE holds each
	// flag still until the new list is written (guardContainerFlag takes the
	// same rows FOR UPDATE), so an item cannot become a container halfway
	// through and end up on the new list as two copies with the same notes.
	var itemIDs []int64
	onSources := map[int64]bool{}
	for _, src := range sources {
		for _, r := range src.Rows {
			if !onSources[r.ItemID] {
				onSources[r.ItemID] = true
				itemIDs = append(itemIDs, r.ItemID)
			}
		}
	}
	isContainer := map[int64]bool{}
	rows, err := q.Query(ctx, `SELECT ID, Is_Container FROM Items WHERE ID = ANY($1) ORDER BY ID FOR SHARE`, itemIDs)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var is bool
		if err := rows.Scan(&id, &is); err != nil {
			return nil, nil, err
		}
		if is {
			isContainer[id] = true
		}
	}
	return sources, isContainer, rows.Err()
}

// markContainers adds to isContainer the containers among the items of rows
// (a list's own entries, merged with sources whose items loadSources has
// read), holding their flags still as loadSources does. Without them, an
// entry of the list inside a container no source has would look misplaced
// to Merge, and stand in the way of what it should not.
func markContainers(ctx context.Context, q querier, isContainer map[int64]bool, rows []Entry) error {
	var itemIDs []int64
	seen := map[int64]bool{}
	for _, r := range rows {
		if !seen[r.ItemID] {
			seen[r.ItemID] = true
			itemIDs = append(itemIDs, r.ItemID)
		}
	}
	if len(itemIDs) == 0 {
		return nil
	}
	items, err := q.Query(ctx, `SELECT ID, Is_Container FROM Items WHERE ID = ANY($1) ORDER BY ID FOR SHARE`, itemIDs)
	if err != nil {
		return err
	}
	defer items.Close()
	for items.Next() {
		var id int64
		var is bool
		if err := items.Scan(&id, &is); err != nil {
			return err
		}
		if is {
			isContainer[id] = true
		}
	}
	return items.Err()
}

// CreateList makes a list: empty, or the union of other lists (see merge.go).
func (s *Store) CreateList(ctx context.Context, n NewList) (*ListDetail, error) {
	name, err := checkListName(n.Name)
	if err != nil {
		return nil, err
	}
	comments, err := listComments(n.Comments)
	if err != nil {
		return nil, err
	}
	var out *ListDetail
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		var entries []Entry
		var root *int64 // the source's container, when there is one source
		if len(n.Sources) > 0 {
			sources, isContainer, err := loadSources(ctx, tx, n.Sources)
			if err != nil {
				return err
			}
			total := 0
			for _, src := range sources {
				total += len(src.Rows)
			}
			if total > 0 {
				def, err := defaultStatusID(ctx, tx)
				if err != nil {
					return err
				}
				entries = Merge(sources, isContainer, def)
			}
			if len(sources) == 1 {
				// (loadSources has locked it FOR SHARE.)
				if err := tx.QueryRow(ctx, `SELECT Root_Content_ID FROM Lists WHERE ID = $1`, n.Sources[0]).Scan(&root); err != nil {
					return err
				}
			}
		}
		if n.ListCategoryID != nil {
			if err := listCategoryExists(ctx, tx, *n.ListCategoryID); err != nil {
				return err
			}
		}
		if n.ListStatusID != nil {
			if err := listStatusExists(ctx, tx, *n.ListStatusID); err != nil {
				return err
			}
		}
		var id int64
		if err := tx.QueryRow(ctx, `INSERT INTO Lists (Name, List_Category_ID, List_Status_ID, Comments) VALUES ($1, $2, $3, $4) RETURNING ID`,
			name, n.ListCategoryID, n.ListStatusID, comments).Scan(&id); err != nil {
			return err
		}
		newID, err := insertEntries(ctx, tx, id, entries)
		if err != nil {
			return err
		}
		// A copy of one list is the same container: the copy of its entry,
		// still at the top level.
		if root != nil {
			for _, e := range entries {
				if e.ID == *root && e.ParentID == nil {
					if _, err := tx.Exec(ctx, `UPDATE Lists SET Root_Content_ID = $1 WHERE ID = $2`, newID[e.ID], id); err != nil {
						return err
					}
				}
			}
		}
		// What the sources link, the new list links too (links.go).
		if len(n.Sources) > 0 {
			if _, err := copyLinks(ctx, tx, id, n.Sources); err != nil {
				return err
			}
		}
		out, err = getList(ctx, tx, id)
		return err
	})
	if err != nil {
		return nil, TranslateErr(err, "list")
	}
	return out, nil
}

// MergePreview says how many rows a list made from some sources would have,
// and how many lists it would link (the lists the sources link directly).
type MergePreview struct {
	Rows   int `json:"rows"`
	Linked int `json:"linked"`
}

// PreviewMerge counts what CreateList would produce, without creating anything.
func (s *Store) PreviewMerge(ctx context.Context, ids []int64) (*MergePreview, error) {
	p := &MergePreview{}
	if len(ids) == 0 {
		return p, nil
	}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		sources, isContainer, err := loadSources(ctx, tx, ids)
		if err != nil {
			return err
		}
		// The count does not depend on the statuses, so any status will do.
		p.Rows = len(Merge(sources, isContainer, 0))
		p.Linked, err = countCopiedLinks(ctx, tx, 0, ids)
		return err
	})
	if err != nil {
		return nil, err
	}
	return p, nil
}

// Imported is what importing lists into a list did (or, for a preview, would
// do) to it.
type Imported struct {
	Added  int `json:"added"`  // entries the list gained
	Raised int `json:"raised"` // entries it already had whose quantity went up
	Linked int `json:"linked"` // lists it links now that it did not (what the sources link: links.go)
	// List is the list afterwards, with its contents; absent from a preview.
	List *ListDetail `json:"list,omitempty"`
}

// ImportLists adds to a list what other lists have and it does not (see
// Import in merge.go): the list ends up holding everything that is on it or
// on any of the sources. Nothing is taken off it and the sources are not
// changed.
func (s *Store) ImportLists(ctx context.Context, id int64, sources []int64) (*Imported, error) {
	return s.importLists(ctx, id, sources, true)
}

// PreviewImport counts what ImportLists would do, without doing it.
func (s *Store) PreviewImport(ctx context.Context, id int64, sources []int64) (*Imported, error) {
	return s.importLists(ctx, id, sources, false)
}

func (s *Store) importLists(ctx context.Context, id int64, ids []int64, write bool) (*Imported, error) {
	if !fitsSmallint(id) {
		return nil, ErrNotFound
	}
	if len(ids) == 0 {
		return nil, Invalid("sources: name at least one list to import")
	}
	for _, src := range ids {
		if src == id {
			return nil, Invalid("sources: a list cannot be imported into itself")
		}
	}
	out := &Imported{}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		// Every list involved is locked first, in id order, so that two
		// imports going opposite ways (A into B while B goes into A) wait
		// for each other instead of deadlocking. Then the list's own lock,
		// which also says whether it exists.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM Lists WHERE ID = ANY($1) ORDER BY ID FOR UPDATE`, lockable(append([]int64{id}, ids...))); err != nil {
			return err
		}
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		srcs, isContainer, err := loadSources(ctx, tx, ids)
		if err != nil {
			return err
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
		total := 0
		for _, src := range srcs {
			total += len(src.Rows)
		}
		var add []Entry
		var raise map[int]int64
		if total > 0 {
			// The statuses only matter when something is written.
			var def int64
			if write {
				if def, err = defaultStatusID(ctx, tx); err != nil {
					return err
				}
			}
			add, raise = Import(have, srcs, isContainer, def)
		}
		out.Added, out.Raised = len(add), len(raise)
		if !write {
			out.Linked, err = countCopiedLinks(ctx, tx, id, ids)
			return err
		}
		for i, q := range raise {
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Quantity = $1 WHERE ID = $2`, q, contents[i].ID); err != nil {
				return err
			}
		}
		if _, err := insertEntries(ctx, tx, id, add); err != nil {
			return err
		}
		if out.Linked, err = copyLinks(ctx, tx, id, ids); err != nil {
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

// lockable is the ids that can be a list's, for a query over several of them.
func lockable(ids []int64) []int64 {
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if fitsSmallint(id) {
			out = append(out, id)
		}
	}
	return out
}

// insertEntries writes entries to a list as new rows. An entry's ID is the
// row it was taken from, which only serves to say what is inside what: every
// entry gets a new row, and one whose ParentID names another of the entries
// goes inside that one's new row. A ParentID that names none of them is a row
// the list already has (an import puts new things into the list's own
// containers). It returns each entry's new row, by the entry's ID.
func insertEntries(ctx context.Context, tx pgx.Tx, listID int64, entries []Entry) (map[int64]int64, error) {
	if len(entries) == 0 {
		return nil, nil
	}
	// The new rows' ids, taken first so that a row can name its parent
	// whichever of the two is written first.
	newID := make(map[int64]int64, len(entries))
	ids, err := tx.Query(ctx, `SELECT nextval(pg_get_serial_sequence('list_contents', 'id')) FROM generate_series(1, $1)`, len(entries))
	if err != nil {
		return nil, err
	}
	for i := 0; ids.Next(); i++ {
		var id int64
		if err := ids.Scan(&id); err != nil {
			ids.Close()
			return nil, err
		}
		newID[entries[i].ID] = id
	}
	ids.Close()
	if err := ids.Err(); err != nil {
		return nil, err
	}
	if len(newID) != len(entries) {
		return nil, fmt.Errorf("insertEntries: %d entries share an id", len(entries)-len(newID)+1)
	}
	rows := make([][]any, len(entries))
	for i, e := range entries {
		parent := e.ParentID
		if parent != nil {
			if id, ok := newID[*parent]; ok {
				parent = &id
			}
		}
		rows[i] = []any{newID[e.ID], listID, parent, e.ContainerID, e.CompartmentID, e.ItemID, e.Quantity, e.Unit, e.StatusID, e.Notes}
	}
	_, err = tx.CopyFrom(ctx, pgx.Identifier{"list_contents"},
		[]string{"id", "list_id", "parent_id", "container_id", "compartment_id", "item_id", "quantity", "unit", "status_id", "notes"}, pgx.CopyFromRows(rows))
	return newID, err
}

// UpdateList renames a list, puts it in a category, gives it a status,
// changes its comments or says which of its entries is its container
// (fields: name, list_category_id, list_status_id, comments, root_id; null =
// in no category, no status, no comments, no container) and returns it with
// its contents.
func (s *Store) UpdateList(ctx context.Context, id int64, f Fields) (*ListDetail, error) {
	if err := f.only("a list", "name", "list_category_id", "list_status_id", "comments", "root_id"); err != nil {
		return nil, err
	}
	if !fitsSmallint(id) {
		return nil, ErrNotFound
	}
	var out *ListDetail
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if name, ok, err := f.String("name"); err != nil {
			return err
		} else if ok {
			if name, err = checkListName(name); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE Lists SET Name = $1 WHERE ID = $2`, name, id); err != nil {
				return err
			}
		}
		if text, ok, err := optionalText(f, "comments", maxListComments); err != nil {
			return err
		} else if ok {
			if _, err := tx.Exec(ctx, `UPDATE Lists SET Comments = $1 WHERE ID = $2`, text, id); err != nil {
				return err
			}
		}
		if v, isNull, ok, err := f.Int("list_category_id"); err != nil {
			return err
		} else if ok {
			var category *int64
			if !isNull {
				if err := listCategoryExists(ctx, tx, v); err != nil {
					return err
				}
				category = &v
			}
			if _, err := tx.Exec(ctx, `UPDATE Lists SET List_Category_ID = $1 WHERE ID = $2`, category, id); err != nil {
				return err
			}
		}
		if v, isNull, ok, err := f.Int("list_status_id"); err != nil {
			return err
		} else if ok {
			var status *int64
			if !isNull {
				if err := listStatusExists(ctx, tx, v); err != nil {
					return err
				}
				status = &v
			}
			if _, err := tx.Exec(ctx, `UPDATE Lists SET List_Status_ID = $1 WHERE ID = $2`, status, id); err != nil {
				return err
			}
		}
		if v, isNull, ok, err := f.Int("root_id"); err != nil {
			return err
		} else if ok {
			// The list's lock: its entries cannot move meanwhile.
			if err := lockList(ctx, tx, id); err != nil {
				return err
			}
			var root *int64
			if !isNull {
				if err := checkRoot(ctx, tx, id, v); err != nil {
					return err
				}
				root = &v
			}
			if _, err := tx.Exec(ctx, `UPDATE Lists SET Root_Content_ID = $1 WHERE ID = $2`, root, id); err != nil {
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

// checkRoot verifies that an entry can be a list's container (List.RootID):
// an entry of the list, at the top level, whose item is a container (its
// flag held still until the transaction ends: ref.go guardContainerFlag).
func checkRoot(ctx context.Context, tx pgx.Tx, listID, contentID int64) error {
	var parent *int64
	var name string
	var is bool
	err := pgx.ErrNoRows
	if fitsInt(contentID) {
		err = tx.QueryRow(ctx, `
			SELECT c.Parent_ID, i.Name, i.Is_Container FROM List_Contents c JOIN Items i ON i.ID = c.Item_ID
			WHERE c.ID = $1 AND c.List_ID = $2 FOR SHARE OF i`, contentID, listID).Scan(&parent, &name, &is)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return Invalid("root_id: there is no entry %d on this list", contentID)
	}
	if err != nil {
		return err
	}
	if parent != nil {
		return Invalid("root_id: %q is inside another container: only a container at the top level can be the list's container", name)
	}
	if !is {
		return Invalid("root_id: %q is not a container", name)
	}
	return nil
}

// DeleteList removes a list and everything on it. (The library is
// untouched.) Its links go with it, both ways, and so do the statuses and
// notes kept for its entries on the lists that link it, and its own for the
// entries of lists it links (the foreign keys cascade); lists that reached
// others only through it lose what they kept for those (pruneLinkEntries).
func (s *Store) DeleteList(ctx context.Context, id int64) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM List_Contents WHERE List_ID = $1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM Lists WHERE ID = $1`, id); err != nil {
			return err
		}
		return pruneLinkEntries(ctx, tx)
	})
}

// SetAllStatuses gives every row of a list the same status (to start
// packing afresh, say), and every entry it shows from the lists it links
// the same status on it, and returns the list.
func (s *Store) SetAllStatuses(ctx context.Context, id, statusID int64) (*ListDetail, error) {
	var out *ListDetail
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockList(ctx, tx, id); err != nil {
			return err
		}
		if err := statusExists(ctx, tx, statusID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Status_ID = $1 WHERE List_ID = $2 AND Status_ID <> $1`, statusID, id); err != nil {
			return err
		}
		if err := setLinkedStatuses(ctx, tx, id, statusID); err != nil {
			return err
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
