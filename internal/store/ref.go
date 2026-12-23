package store

// Generic create/read/update/delete for the library and settings tables:
// Item_Categories, List_Categories, List_Statuses, Statuses, Items and
// Compartments (every table except Lists and List_Contents, which have their
// own files; Item_Storage, the places an item is stored in, is read and
// written with the item: storage.go).
//
// Each table is described once in RefTables below; the SQL is generated from
// that description. Rows travel as JSON objects whose keys are the column
// names in lower case (id, name, item_category_id, ...).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"

	"packrat/internal/icons"
)

// Kind is how a column is validated on the way in and rendered on the way out.
type Kind int

const (
	KString   Kind = iota // text; JSON string
	KInt                  // smallint/int; JSON number
	KBool                 // bool
	KColor                // char(6) hex in the database; "#rrggbb" in JSON (the "#" and upper case are accepted on the way in)
	KShortcut             // char(1): one visible character, stored in lower case
	KIcon                 // varchar: the name of an icon of the set built in (package icons), e.g. "tshirt-crew"
)

// Col describes one column.
type Col struct {
	Name     string // column name as in the schema, e.g. "Item_Category_ID"; the JSON key is its lower case
	Kind     Kind
	MaxLen   int   // KString: varchar length
	Min, Max int64 // KInt: inclusive bounds (both zero = smallint range)
	// Default is used on create when the key is absent (nil = the field is required).
	Default any
	// Fixed columns are set when the row is created and cannot change after.
	Fixed bool
	// Null columns may be empty: null (or "") clears them, and on create an
	// absent one is left empty.
	Null bool
}

func (c Col) key() string { return strings.ToLower(c.Name) }

// Extra is a read-only computed value added to each row: by SQL (Expr), or
// in Go from the row as read (Go).
type Extra struct {
	Key  string // JSON key
	Expr string // SQL expression over the table's columns
	Go   func(Row) any
}

// InsertExpr is a column the store fills in itself when a row is created.
type InsertExpr struct {
	Col  string
	Expr string // SQL
}

// SetField is a field that holds a set of other rows' IDs, kept in a table
// of its own (a many-to-many link) rather than in a column of the row. It
// goes out as a JSON array of numbers and comes in as one (null = empty);
// absent on create, it is empty. (Or as Parse reads it: a set of something
// more than IDs.)
type SetField struct {
	Key  string // JSON key: "stored_in"
	Expr string // SQL expression reading it (over the table's columns): an int[], or what Parse reads
	// Parse reads what the caller sent (not null); nil: a list of IDs, as []int64 without repeats.
	Parse func(raw json.RawMessage, key string) (any, error)
	// Over names another set field that this one says more about: when
	// both are sent this one is stored and the other ignored; when this one
	// is not sent, it is left to the other (on create too).
	Over string
	// Write replaces the row's set with v (what Parse read), in the
	// transaction that creates or changes the row; it checks it first.
	Write func(ctx context.Context, tx pgx.Tx, id int64, v any) error
}

// RefTable describes one reference table.
type RefTable struct {
	Key         string // JSON/URL name: "item_categories"
	Table       string // SQL name: "Item_Categories"
	What        string // singular noun for messages: "item category"
	Cols        []Col  // every column except ID
	Sets        []SetField
	InsertExprs []InsertExpr
	Extras      []Extra
	OrderBy     string
}

var colorRe = regexp.MustCompile(`^[0-9a-f]{6}$`)

func nameCol() Col { return Col{Name: "Name", Kind: KString, MaxLen: 127} }

// iconPath is the drawing of a row's icon (from the set built in), or nil
// when it has none.
func iconPath(r Row) any {
	if name, ok := r["icon"].(string); ok {
		if p := icons.Path(name); p != "" {
			return p
		}
	}
	return nil
}

// RefTables lists the reference tables in dependency order (a table comes
// after the tables it references).
var RefTables = []RefTable{
	// A category's icon and its colour are shown beside the names of its
	// items; icon_path is the icon's drawing (from the set built in), so
	// that a client need not fetch it.
	{Key: "item_categories", Table: "Item_Categories", What: "item category", OrderBy: "lower(Name)",
		Cols: []Col{
			nameCol(),
			{Name: "Icon", Kind: KIcon, MaxLen: 64, Null: true},
			{Name: "Color", Kind: KColor, Null: true},
		},
		Extras: []Extra{
			{Key: "item_count", Expr: "(SELECT count(*) FROM Items i WHERE i.Item_Category_ID = Item_Categories.ID)::int"},
			{Key: "icon_path", Go: iconPath},
		}},
	// The categories the lists are grouped by on the Lists page. A list is in
	// one or in none (Lists.List_Category_ID); deleting a category leaves its
	// lists in none.
	{Key: "list_categories", Table: "List_Categories", What: "list category", OrderBy: "lower(Name)",
		Cols: []Col{nameCol()},
		Extras: []Extra{
			{Key: "list_count", Expr: "(SELECT count(*) FROM Lists l WHERE l.List_Category_ID = List_Categories.ID)::int"},
		}},
	// How far along a list is ("In-Progress", "Final"): not the statuses of
	// its entries (Statuses, below). A list has one or none
	// (Lists.List_Status_ID); deleting one leaves its lists with none. Listed
	// in the order they were made in; an icon and a colour as a category has.
	{Key: "list_statuses", Table: "List_Statuses", What: "list status", OrderBy: "ID",
		Cols: []Col{
			nameCol(),
			{Name: "Icon", Kind: KIcon, MaxLen: 64, Null: true},
			{Name: "Color", Kind: KColor, Null: true},
		},
		Extras: []Extra{
			{Key: "list_count", Expr: "(SELECT count(*) FROM Lists l WHERE l.List_Status_ID = List_Statuses.ID)::int"},
			{Key: "icon_path", Go: iconPath},
		}},
	// Statuses are listed in the order they were created in: the first is the
	// status a newly added item starts with (see defaultStatusID). Their rank
	// (1 = the worst; read-only here, set by OrderStatuses) is the order they
	// are shown and compared in.
	{Key: "statuses", Table: "Statuses", What: "status", OrderBy: "ID",
		Cols: []Col{
			nameCol(),
			{Name: "Color", Kind: KColor},
			{Name: "Shortcut", Kind: KShortcut},
		},
		// A new status goes after the others: the best, until it is moved.
		InsertExprs: []InsertExpr{{Col: "Rank", Expr: "(SELECT COALESCE(max(Rank), 0) + 1 FROM Statuses)"}},
		Extras: []Extra{
			{Key: "rank", Expr: "Rank::int"},
			// How many entries have it: on their own lists, and on lists that
			// link theirs (links.go).
			{Key: "use_count", Expr: "((SELECT count(*) FROM List_Contents lc WHERE lc.Status_ID = Statuses.ID) + (SELECT count(*) FROM List_Link_Entries o WHERE o.Status_ID = Statuses.ID))::int"},
		}},
	{Key: "items", Table: "Items", What: "item", OrderBy: "lower(Name)",
		Cols: []Col{
			{Name: "Item_Category_ID", Kind: KInt},
			nameCol(),
			{Name: "Is_Container", Kind: KBool, Default: false},
			// Anything worth remembering about the item, and something to be
			// careful of wherever it goes ("Prohibited in carry-on baggage"):
			// a list draws an item with a warning in red.
			{Name: "Comments", Kind: KString, MaxLen: 2000, Null: true},
			{Name: "Warnings", Kind: KString, MaxLen: 255, Null: true},
			// Whose it is: one of the portal's users, or nobody in particular.
			{Name: "Owner_ID", Kind: KInt, Null: true},
		},
		// The container items it is stored in when not in use (storage.go), by
		// name; and the same with the compartment of each it is in, if any.
		Sets: []SetField{
			{Key: "stored_in", Write: writeStorage, Expr: `ARRAY(SELECT s.Container_ID FROM Item_Storage s JOIN Items c ON c.ID = s.Container_ID
				WHERE s.Item_ID = Items.ID ORDER BY lower(c.Name), c.ID)`},
			{Key: "places", Over: "stored_in", Parse: parsePlaces, Write: writePlaces, Expr: `COALESCE((
				SELECT json_agg(json_build_object('container_id', s.Container_ID, 'compartment_id', s.Compartment_ID) ORDER BY lower(c.Name), c.ID)
				FROM Item_Storage s JOIN Items c ON c.ID = s.Container_ID WHERE s.Item_ID = Items.ID), '[]'::json)`},
		},
		Extras: []Extra{
			// How many lists the item is on.
			{Key: "list_count", Expr: "(SELECT count(DISTINCT lc.List_ID) FROM List_Contents lc WHERE lc.Item_ID = Items.ID)::int"},
			// How many items are stored in it (a container that is a place).
			{Key: "stored_count", Expr: "(SELECT count(*) FROM Item_Storage s WHERE s.Container_ID = Items.ID)::int"},
		}},
	// A container's compartments, in the order they were created (per item).
	{Key: "compartments", Table: "Compartments", What: "compartment", OrderBy: "Item_ID",
		Cols: []Col{
			{Name: "Item_ID", Kind: KInt, Min: 1, Max: math.MaxInt32, Fixed: true},
			nameCol(),
		},
		Extras: []Extra{
			// How many list entries are in the compartment.
			{Key: "use_count", Expr: "(SELECT count(*) FROM List_Contents lc WHERE lc.Compartment_ID = Compartments.ID)::int"},
			// How many items are stored in it (storage.go).
			{Key: "stored_count", Expr: "(SELECT count(*) FROM Item_Storage s WHERE s.Compartment_ID = Compartments.ID)::int"},
		}},
}

var refByKey = func() map[string]*RefTable {
	m := map[string]*RefTable{}
	for i := range RefTables {
		m[RefTables[i].Key] = &RefTables[i]
	}
	return m
}()

// RefTableByKey returns the description of a reference table, or nil.
func RefTableByKey(key string) *RefTable { return refByKey[key] }

// fitsID reports whether id can be a row of the table at all: Items.ID and
// Compartments.ID are serial, the other tables' smallserial (see fitsSmallint).
func (t *RefTable) fitsID(id int64) bool {
	if t.Key == "items" || t.Key == "compartments" {
		return fitsInt(id)
	}
	return fitsSmallint(id)
}

// Row is one reference row as it goes out in JSON.
type Row = map[string]any

// selectList is the table's output columns, in order: id, the columns, the sets, the extras.
func (t *RefTable) selectList() (exprs []string, keys []string) {
	exprs, keys = []string{"ID"}, []string{"id"}
	for _, c := range t.Cols {
		var e string
		switch c.Kind {
		case KColor:
			e = "'#' || " + c.Name + "::text"
		case KString, KShortcut, KIcon:
			e = c.Name + "::text" // char(n) comes back without its padding
		default:
			e = c.Name
		}
		exprs = append(exprs, e)
		keys = append(keys, c.key())
	}
	for _, x := range t.Sets {
		exprs = append(exprs, x.Expr)
		keys = append(keys, x.Key)
	}
	for _, x := range t.Extras {
		if x.Go == nil {
			exprs = append(exprs, x.Expr)
			keys = append(keys, x.Key)
		}
	}
	return exprs, keys
}

// scan reads rows of the table (as selectList reads them), adding the extras worked out in Go.
func (t *RefTable) scan(rows pgx.Rows, keys []string) ([]Row, error) {
	out, err := scanRows(rows, keys)
	if err != nil {
		return nil, err
	}
	for _, x := range t.Extras {
		if x.Go != nil {
			for _, r := range out {
				r[x.Key] = x.Go(r)
			}
		}
	}
	return out, nil
}

func scanRows(rows pgx.Rows, keys []string) ([]Row, error) {
	defer rows.Close()
	out := []Row{}
	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			return nil, err
		}
		row := make(Row, len(keys))
		for i, k := range keys {
			row[k] = vals[i]
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// ListRef returns every row of one reference table.
func (s *Store) ListRef(ctx context.Context, t *RefTable) ([]Row, error) {
	exprs, keys := t.selectList()
	rows, err := s.Pool.Query(ctx, fmt.Sprintf("SELECT %s FROM %s ORDER BY %s, ID", strings.Join(exprs, ", "), t.Table, t.OrderBy))
	if err != nil {
		return nil, err
	}
	return t.scan(rows, keys)
}

// ListAllRef returns every reference table, keyed by RefTable.Key.
func (s *Store) ListAllRef(ctx context.Context) (map[string][]Row, error) {
	out := make(map[string][]Row, len(RefTables))
	for i := range RefTables {
		rows, err := s.ListRef(ctx, &RefTables[i])
		if err != nil {
			return nil, fmt.Errorf("list %s: %w", RefTables[i].Key, err)
		}
		out[RefTables[i].Key] = rows
	}
	return out, nil
}

// assignment is one column with the value to store in it.
type assignment struct {
	col string
	arg any
}

// ParseColor reads a colour as people write it ("#2E8540", "2e8540") into
// the six lower-case hex digits the database stores.
func ParseColor(v, key string) (string, error) {
	v = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(v), "#"))
	if !colorRe.MatchString(v) {
		return "", Invalid(`%s must be a hex colour such as "#2e8540"`, key)
	}
	return v, nil
}

// ParseShortcut reads a status's key: exactly one visible character, folded
// to lower case (the key is matched whatever the state of Shift).
func ParseShortcut(v, key string) (string, error) {
	r := []rune(strings.ToLower(strings.TrimSpace(v)))
	// IsGraphic leaves out control and format characters (a zero-width space, say).
	if len(r) != 1 || unicode.IsSpace(r[0]) || !unicode.IsGraphic(r[0]) {
		return "", Invalid("%s must be a single character (a letter, digit or symbol)", key)
	}
	return string(r), nil
}

// parseCol validates one incoming value for column c.
func parseCol(c Col, raw json.RawMessage) (a assignment, err error) {
	key := c.key()
	a.col = c.Name
	if IsNull(raw) {
		if c.Null {
			return a, nil
		}
		return a, Invalid("%s is required", key)
	}
	switch c.Kind {
	case KString, KColor, KShortcut, KIcon:
		var v string
		if err := json.Unmarshal(raw, &v); err != nil {
			return a, Invalid("%s must be text", key)
		}
		v = strings.TrimSpace(v)
		if v == "" {
			if c.Null {
				return a, nil
			}
			return a, Invalid("%s is required", key)
		}
		switch c.Kind {
		case KColor:
			if v, err = ParseColor(v, key); err != nil {
				return a, err
			}
		case KIcon:
			if !icons.NameRe.MatchString(v) || len(v) > c.MaxLen || !icons.Has(v) {
				return a, Invalid("%s: there is no icon %q (the names are Material Design Icons', such as \"tshirt-crew\")", key, v)
			}
		case KShortcut:
			if v, err = ParseShortcut(v, key); err != nil {
				return a, err
			}
		default:
			if c.MaxLen > 0 && len([]rune(v)) > c.MaxLen {
				return a, Invalid("%s is too long (at most %d characters)", key, c.MaxLen)
			}
		}
		a.arg = v
	case KInt:
		var v int64
		if err := json.Unmarshal(raw, &v); err != nil {
			return a, Invalid("%s must be a whole number", key)
		}
		lo, hi := c.Min, c.Max
		if lo == 0 && hi == 0 {
			lo, hi = -32768, 32767
		}
		if v < lo || v > hi {
			return a, Invalid("%s is out of range", key)
		}
		a.arg = v
	case KBool:
		var v bool
		if err := json.Unmarshal(raw, &v); err != nil {
			return a, Invalid("%s must be true or false", key)
		}
		a.arg = v
	default:
		return a, fmt.Errorf("parseCol: unexpected kind for %s", c.Name)
	}
	return a, nil
}

// setWrite is a set field's new value: the IDs to store (or what Parse read).
type setWrite struct {
	field *SetField
	v     any
}

// sets reads the set fields the caller sent (on create, every one: absent is
// empty). An ID is a whole number; repeats are ignored.
func (t *RefTable) sets(f Fields, insert bool) ([]setWrite, error) {
	var out []setWrite
	over := map[string]bool{} // fields left alone for one that says more
	for _, x := range t.Sets {
		if _, ok := f[x.Key]; ok && x.Over != "" {
			over[x.Over] = true
		}
	}
	for i := range t.Sets {
		x := &t.Sets[i]
		raw, ok := f[x.Key]
		if over[x.Key] || (!ok && (!insert || x.Over != "")) {
			continue
		}
		if x.Parse != nil {
			var v any = nil
			if ok && !IsNull(raw) {
				var err error
				if v, err = x.Parse(raw, x.Key); err != nil {
					return nil, err
				}
			}
			out = append(out, setWrite{field: x, v: v})
			continue
		}
		ids := []int64{}
		if ok && !IsNull(raw) {
			var vals []int64
			if err := json.Unmarshal(raw, &vals); err != nil {
				return nil, Invalid("%s must be a list of ids (whole numbers)", x.Key)
			}
			seen := map[int64]bool{}
			for _, v := range vals {
				if !seen[v] {
					seen[v] = true
					ids = append(ids, v)
				}
			}
		}
		out = append(out, setWrite{field: x, v: ids})
	}
	return out, nil
}

// assignments turns the fields the caller sent into column assignments.
// Unknown keys are an error; computed keys are ignored (so a client can send
// back a row it was given). Set fields are read by sets.
func (t *RefTable) assignments(f Fields, insert bool) ([]assignment, error) {
	known := map[string]bool{"id": true}
	for _, x := range t.Extras {
		known[x.Key] = true
	}
	for _, x := range t.Sets {
		known[x.Key] = true
	}
	var out []assignment
	for _, c := range t.Cols {
		key := c.key()
		known[key] = true
		raw, ok := f[key]
		if !ok {
			if insert && !c.Null {
				if c.Default == nil {
					return nil, Invalid("%s is required", key)
				}
				out = append(out, assignment{col: c.Name, arg: c.Default})
			}
			continue
		}
		a, err := parseCol(c, raw)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	for k := range f {
		if !known[k] {
			return nil, Invalid("unknown field %q for %s", k, t.Key)
		}
	}
	return out, nil
}

// CreateRef inserts a row and returns it.
func (s *Store) CreateRef(ctx context.Context, t *RefTable, f Fields) (Row, error) {
	as, err := t.assignments(f, true)
	if err != nil {
		return nil, err
	}
	sets, err := t.sets(f, true)
	if err != nil {
		return nil, err
	}
	cols, vals, args := make([]string, len(as)), make([]string, len(as)), make([]any, len(as))
	for i, a := range as {
		cols[i], vals[i], args[i] = a.col, fmt.Sprintf("$%d", i+1), a.arg
	}
	for _, x := range t.InsertExprs {
		cols, vals = append(cols, x.Col), append(vals, x.Expr)
	}
	exprs, keys := t.selectList()
	q := fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s) RETURNING %s",
		t.Table, strings.Join(cols, ", "), strings.Join(vals, ", "), strings.Join(exprs, ", "))
	var out []Row
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		if t.Key == "items" {
			if err := guardOwner(ctx, tx, as); err != nil {
				return err
			}
		}
		if t.Key == "compartments" {
			if err := guardCompartmentItem(ctx, tx, as); err != nil {
				return err
			}
		}
		if t.Key == "statuses" {
			// One at a time, so that two new statuses do not work out the same rank.
			if err := lockStatuses(ctx, tx); err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, q, args...)
		if err != nil {
			return err
		}
		if out, err = t.scan(rows, keys); err != nil || len(sets) == 0 {
			return err
		}
		return t.writeSets(ctx, tx, out[0]["id"], sets, &out)
	})
	if err != nil {
		return nil, TranslateErr(err, t.What)
	}
	return out[0], nil
}

// writeSets stores the set fields of the row with the given id and reads the
// row again into *out (what RETURNING gave was read before they were stored).
func (t *RefTable) writeSets(ctx context.Context, tx pgx.Tx, id any, sets []setWrite, out *[]Row) error {
	var rowID int64
	switch v := id.(type) {
	case int16:
		rowID = int64(v)
	case int32:
		rowID = int64(v)
	case int64:
		rowID = v
	default:
		return fmt.Errorf("writeSets: unexpected id %T", id)
	}
	for _, w := range sets {
		if err := w.field.Write(ctx, tx, rowID, w.v); err != nil {
			return err
		}
	}
	exprs, keys := t.selectList()
	rows, err := tx.Query(ctx, fmt.Sprintf("SELECT %s FROM %s WHERE ID = $1", strings.Join(exprs, ", "), t.Table), rowID)
	if err != nil {
		return err
	}
	*out, err = t.scan(rows, keys)
	return err
}

// guardCompartmentItem checks that a new compartment is given to an item
// that is a container (only a container has compartments), holding the
// item's flag still until the compartment is stored.
func guardCompartmentItem(ctx context.Context, tx pgx.Tx, as []assignment) error {
	for _, a := range as {
		if a.col != "Item_ID" {
			continue
		}
		id := a.arg.(int64)
		name, is, err := itemInfo(ctx, tx, id, "item_id")
		if err != nil {
			return err
		}
		if !is {
			return Invalid("%q is not a container: only a container has compartments", name)
		}
	}
	return nil
}

// guardOwner checks that an item's owner, when one is given, is a user. (The
// row is not held still, which takes a right to change Users that only the
// portal has: a user deleted just now is caught by the foreign key.)
func guardOwner(ctx context.Context, q querier, as []assignment) error {
	for _, a := range as {
		if a.col != "Owner_ID" || a.arg == nil {
			continue
		}
		var one int
		err := q.QueryRow(ctx, `SELECT 1 FROM Users WHERE ID = $1`, a.arg).Scan(&one)
		if errors.Is(err, pgx.ErrNoRows) {
			return Invalid("owner_id: there is no user %d", a.arg)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// dropFixed takes the assignments to fixed columns out of an update, after
// checking that they would not change anything (so a client can send back a
// row it was given, but cannot, say, move a compartment to another item).
func (t *RefTable) dropFixed(ctx context.Context, tx pgx.Tx, id int64, as []assignment) ([]assignment, error) {
	fixed := map[string]bool{}
	for _, c := range t.Cols {
		if c.Fixed {
			fixed[c.Name] = true
		}
	}
	var out []assignment
	for _, a := range as {
		if !fixed[a.col] {
			out = append(out, a)
			continue
		}
		var same bool
		err := tx.QueryRow(ctx, fmt.Sprintf("SELECT %s = $1 FROM %s WHERE ID = $2", a.col, t.Table), a.arg, id).Scan(&same)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		if !same {
			return nil, Invalid("%s cannot be changed once the %s exists", strings.ToLower(a.col), t.What)
		}
	}
	return out, nil
}

// UpdateRef applies a partial update and returns the row as it now is.
func (s *Store) UpdateRef(ctx context.Context, t *RefTable, id int64, f Fields) (Row, error) {
	as, err := t.assignments(f, false)
	if err != nil {
		return nil, err
	}
	sets, err := t.sets(f, false)
	if err != nil {
		return nil, err
	}
	if !t.fitsID(id) {
		return nil, ErrNotFound
	}
	exprs, keys := t.selectList()
	var out []Row
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		if t.Key == "items" {
			if err := guardContainerFlag(ctx, tx, id, as); err != nil {
				return err
			}
			if err := guardOwner(ctx, tx, as); err != nil {
				return err
			}
		}
		as, err := t.dropFixed(ctx, tx, id, as)
		if err != nil {
			return err
		}
		var q string
		args := []any{}
		if len(as) == 0 {
			q = fmt.Sprintf("SELECT %s FROM %s WHERE ID = $1", strings.Join(exprs, ", "), t.Table)
		} else {
			sets := make([]string, len(as))
			for i, a := range as {
				sets[i] = fmt.Sprintf("%s = $%d", a.col, i+1)
				args = append(args, a.arg)
			}
			q = fmt.Sprintf("UPDATE %s SET %s WHERE ID = $%d RETURNING %s",
				t.Table, strings.Join(sets, ", "), len(as)+1, strings.Join(exprs, ", "))
		}
		args = append(args, id)
		rows, err := tx.Query(ctx, q, args...)
		if err != nil {
			return err
		}
		if out, err = t.scan(rows, keys); err != nil || len(out) == 0 || len(sets) == 0 {
			return err
		}
		return t.writeSets(ctx, tx, id, sets, &out)
	})
	if err != nil {
		return nil, TranslateErr(err, t.What)
	}
	if len(out) == 0 {
		return nil, ErrNotFound
	}
	return out[0], nil
}

// guardContainerFlag refuses a change to Items.Is_Container that would leave
// a list's tree unsound: an item holding things cannot stop being a
// container (a linked list placed in it on a list counts: links.go), and an
// item that some list has twice with the same notes cannot become one (the
// copies of a container on a list are told apart by their notes; see
// contents.go). An item that stops being a container stops being any list's
// container (List.RootID) too.
func guardContainerFlag(ctx context.Context, tx pgx.Tx, id int64, as []assignment) error {
	var want, sent bool
	for _, a := range as {
		if a.col == "Is_Container" {
			want, sent = a.arg.(bool), true
		}
	}
	if !sent {
		return nil
	}
	// Lock the item so rows cannot be added to or under it meanwhile (the
	// functions in contents.go read the flag FOR SHARE).
	var is bool
	err := tx.QueryRow(ctx, `SELECT Is_Container FROM Items WHERE ID = $1 FOR UPDATE`, id).Scan(&is)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if is == want {
		return nil
	}
	var list string
	if !want {
		err = tx.QueryRow(ctx, `
			SELECT l.Name FROM List_Contents lc JOIN Lists l ON l.ID = lc.List_ID
			WHERE lc.Container_ID = $1 ORDER BY lower(l.Name) LIMIT 1`, id).Scan(&list)
		if err == nil {
			return Conflict("this item holds other items on the list %q: empty it there before it stops being a container", list)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			var linked string
			err = tx.QueryRow(ctx, `
				SELECT l.Name, s.Name FROM List_Links k
				JOIN List_Contents p ON p.ID = k.Parent_ID
				JOIN Lists l ON l.ID = k.List_ID JOIN Lists s ON s.ID = k.Source_List_ID
				WHERE p.Item_ID = $1 ORDER BY lower(l.Name), l.ID, lower(s.Name), s.ID LIMIT 1`, id).Scan(&list, &linked)
			if err == nil {
				return Conflict("this item holds the linked list %q on the list %q: move it out there before it stops being a container", linked, list)
			}
		}
		if errors.Is(err, pgx.ErrNoRows) {
			// Nor while things are stored in it (storage.go).
			err = guardStoredIn(ctx, tx, id, "it can stop being a container")
		}
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE Lists SET Root_Content_ID = NULL WHERE Root_Content_ID IN (SELECT ID FROM List_Contents WHERE Item_ID = $1)`, id)
			return err
		}
	} else {
		err = tx.QueryRow(ctx, `
			SELECT l.Name FROM List_Contents lc JOIN Lists l ON l.ID = lc.List_ID
			WHERE lc.Item_ID = $1 GROUP BY l.ID, l.Name, lc.Notes HAVING count(*) > 1 ORDER BY lower(l.Name) LIMIT 1`, id).Scan(&list)
		if err == nil {
			return Conflict("this item is on the list %q more than once with the same notes, and the copies of a container on a list are told apart by their notes: give them different notes there before making it a container", list)
		}
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}

// DeleteRef removes a row; a row something still refers to is a ConflictError
// (an item that other items are stored in included: storage.go). (Three
// exceptions, because the thing deleted is only part of something else: an
// item's compartments go with it, and so does the record of where it is
// stored; deleting a compartment leaves what was in it in the container.)
func (s *Store) DeleteRef(ctx context.Context, t *RefTable, id int64) error {
	if !t.fitsID(id) {
		return ErrNotFound
	}
	found := false
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if t.Key == "items" {
			if err := guardStoredIn(ctx, tx, id, "it can be deleted"); err != nil {
				return err
			}
		}
		if t.Key == "compartments" {
			// What is in the compartment stays in the container, in no compartment.
			if _, err := tx.Exec(ctx, `UPDATE List_Contents SET Compartment_ID = NULL WHERE Compartment_ID = $1`, id); err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx, fmt.Sprintf("DELETE FROM %s WHERE ID = $1", t.Table), id)
		found = err == nil && tag.RowsAffected() > 0
		return err
	})
	if err != nil {
		return TranslateErr(err, t.What)
	}
	if !found {
		return ErrNotFound
	}
	return nil
}

// lockStatuses makes the transaction the only one changing the statuses'
// ranks until it ends. (Reading them is not held up.)
func lockStatuses(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `LOCK TABLE Statuses IN SHARE ROW EXCLUSIVE MODE`)
	return err
}

// OrderStatuses ranks the statuses: ids lists every status once, from the
// worst to the best. It returns the statuses as ListRef does.
func (s *Store) OrderStatuses(ctx context.Context, ids []int64) ([]Row, error) {
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockStatuses(ctx, tx); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT ID FROM Statuses`)
		if err != nil {
			return err
		}
		have := map[int64]bool{}
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			have[id] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		seen := map[int64]bool{}
		for _, id := range ids {
			if !have[id] {
				return Invalid("ids: there is no status %d", id)
			}
			if seen[id] {
				return Invalid("ids: status %d is listed twice", id)
			}
			seen[id] = true
		}
		if len(seen) != len(have) {
			return Invalid("ids must list every status once, from the worst to the best (%d of %d given)", len(seen), len(have))
		}
		// (UN_Statuses_Rank is deferred: two statuses may share a rank on the way.)
		for i, id := range ids {
			if _, err := tx.Exec(ctx, `UPDATE Statuses SET Rank = $1 WHERE ID = $2`, i+1, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, TranslateErr(err, "status")
	}
	return s.ListRef(ctx, RefTableByKey("statuses"))
}

// DefaultStatusID is the status a newly added item starts with: the
// lowest-numbered one (on a fresh install, "In Storage Location").
func defaultStatusID(ctx context.Context, q querier) (int64, error) {
	var id int64
	err := q.QueryRow(ctx, `SELECT ID FROM Statuses ORDER BY ID LIMIT 1`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, Conflict("there are no statuses yet: add one under Settings before filling a list")
	}
	return id, err
}

// querier is what the pool and a transaction have in common.
type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}
