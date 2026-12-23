package db_test

import (
	"context"
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"packrat/internal/db"
	"packrat/internal/testdb"
)

// These tests stop the migrations part of the way, to see what a later one
// does to a schema that already has data in it.

// migrationFiles lists the migration files, in order.
func migrationFiles(t *testing.T) []string {
	t.Helper()
	entries, err := os.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".sql") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names
}

// scratchSchema is testdb.NewPool without Packrat's migrations: a pool over
// a fresh, empty schema (with the portal's Core beside it, as in production)
// that is dropped when the test ends.
func scratchSchema(t *testing.T) *pgxpool.Pool {
	t.Helper()
	return testdb.EmptyPool(t)
}

// migrateTo applies the first n migrations as Migrate does, and records
// them as Migrate does, so that Migrate carries on from there.
func migrateTo(t *testing.T, pool *pgxpool.Pool, n int) {
	t.Helper()
	ctx := context.Background()
	names := migrationFiles(t)
	if len(names) < n {
		t.Fatalf("%d migrations; want at least %d", len(names), n)
	}
	if _, err := pool.Exec(ctx, `
		CREATE TABLE Schema_Migrations (
		    Version     int          NOT NULL,
		    Name        varchar(127) NOT NULL,
		    Applied_UTC timestamp(0) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
		    CONSTRAINT PK_Schema_Migrations PRIMARY KEY (Version)
		)`); err != nil {
		t.Fatal(err)
	}
	for i, name := range names[:n] {
		sql, err := os.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Conn().PgConn().Exec(ctx, string(sql)).ReadAll(); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO Schema_Migrations (Version, Name) VALUES ($1, $2)`, i+1, name)
			return err
		})
		if err != nil {
			t.Fatalf("migration %s: %v", name, err)
		}
	}
}

// 0004_status_rank.sql on a database that has been in use: whatever statuses
// there are get the ranks 1, 2, 3, ... with those named "Missing" first,
// those named "Packed" last (whatever the case of the name), and the rest
// between them in the order they were made.
func TestStatusRankMigrationRanksTheStatusesThereAre(t *testing.T) {
	const before = 3 // the migrations applied first: 0004 is the next
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0004_status_rank.sql" {
		t.Fatalf("migration %d should be 0004_status_rank.sql: %v", before+1, migs)
	}
	rest := migs[before:]

	cases := []struct {
		name  string
		setup []string // run against schema version 3, which has the seeded statuses 1 to 3
		want  []string // the names, from rank 1 up
	}{
		{"the seeded three", nil,
			[]string{"Missing", "In Storage Location", "Packed"}},
		{"statuses added since",
			[]string{`INSERT INTO Statuses (Name, Color, Shortcut) VALUES
				('Bought', '112233', 'b'), ('PACKED', '112233', 'k'), ('Worn', '112233', 'w'), ('missing', '112233', 'x'), ('Packed Away', '112233', 'y')`},
			[]string{"Missing", "missing", "In Storage Location", "Bought", "Worn", "Packed Away", "Packed", "PACKED"}},
		{"renamed and deleted",
			[]string{
				`DELETE FROM Statuses WHERE ID = 1`,
				`UPDATE Statuses SET Name = 'Lost' WHERE ID = 3`,
				`INSERT INTO Statuses (Name, Color, Shortcut) VALUES ('Bought', '112233', 'b')`,
				`UPDATE Statuses SET Name = 'Done' WHERE ID = 2`,
			},
			[]string{"Done", "Lost", "Bought"}},
		{"only the best is left",
			[]string{`DELETE FROM Statuses WHERE ID <> 2`},
			[]string{"Packed"}},
		{"no statuses at all",
			[]string{`DELETE FROM Statuses`},
			[]string{}},
		// Statuses in use are ranked like any others, and stay in use.
		{"in use on a list",
			[]string{
				`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
				`INSERT INTO Storage_Locations (Name) VALUES ('Garage')`,
				`INSERT INTO Items (Item_Category_ID, Name, Storage_Location_ID, Is_Container) VALUES (1, 'socks', 1, false)`,
				`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false)`,
				`INSERT INTO Statuses (Name, Color, Shortcut) VALUES ('Bought', '112233', 'b')`,
				`INSERT INTO List_Contents (List_ID, Item_ID, Quantity, Status_ID) VALUES (1, 1, 1, 4)`,
			},
			[]string{"Missing", "In Storage Location", "Bought", "Packed"}},
	}
	ctx := context.Background()
	for _, c := range cases {
		pool := scratchSchema(t)
		migrateTo(t, pool, before)
		for _, sql := range c.setup {
			if _, err := pool.Exec(ctx, sql); err != nil {
				t.Fatalf("%s: %s: %v", c.name, sql, err)
			}
		}

		applied, err := db.Migrate(ctx, pool)
		if err != nil || !reflect.DeepEqual(applied, rest) {
			t.Fatalf("%s: Migrate applied %v, %v; want %v", c.name, applied, err, rest)
		}

		rows, err := pool.Query(ctx, `SELECT Name, Rank FROM Statuses ORDER BY Rank, ID`)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		got := []string{}
		for rows.Next() {
			var name string
			var rank int
			if err := rows.Scan(&name, &rank); err != nil {
				t.Fatal(err)
			}
			if rank != len(got)+1 {
				t.Errorf("%s: %q has rank %d, want %d", c.name, name, rank, len(got)+1)
			}
			got = append(got, name)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: from rank 1 up %q, want %q", c.name, got, c.want)
		}

		// The column is finished: a status needs a rank from here on, and
		// the next one (as the store makes it) goes on top.
		if _, err := pool.Exec(ctx, `INSERT INTO Statuses (Name, Color, Shortcut) VALUES ('New', '112233', 'n')`); err == nil {
			t.Errorf("%s: a status without a rank was accepted after the migration", c.name)
		}
		var rank int
		err = pool.QueryRow(ctx, `
			INSERT INTO Statuses (Name, Color, Shortcut, Rank)
			VALUES ('New', '112233', 'n', (SELECT COALESCE(max(Rank), 0) + 1 FROM Statuses)) RETURNING Rank`).Scan(&rank)
		if err != nil || rank != len(c.want)+1 {
			t.Errorf("%s: a new status got rank %d, %v; want %d", c.name, rank, err, len(c.want)+1)
		}
		if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
			t.Errorf("%s: a second Migrate applied %v, %v", c.name, again, err)
		}
	}
}

// 0005_storage_items.sql on a library that has been in use: every storage
// location becomes an item (an existing one of the same name in any case,
// marked as a container, or a new container in the category "Storage
// Locations"), every item is stored in the item its location became, and the
// old column and table are gone. Nothing on a list changes.
func TestStorageMigrationMakesPlacesItems(t *testing.T) {
	const before = 4 // the migrations applied first: 0005 is the next
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0005_storage_items.sql" {
		t.Fatalf("migration %d should be 0005_storage_items.sql: %v", before+1, migs)
	}
	library := []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Gear'), ('Clothing')`,
		// 1 Garage (an item "GARAGE" has its name in other letters), 2 Hall Bathroom (no item has its
		// name), 3 Attic (nothing is kept there, and no item has its name), 4 Bin (an item has exactly
		// its name, and is kept there itself), 5 Shelf (two items "shelf" and "Shelf" have its name).
		`INSERT INTO Storage_Locations (Name) VALUES ('Garage'), ('Hall Bathroom'), ('Attic'), ('Bin'), ('Shelf')`,
		`INSERT INTO Items (Item_Category_ID, Name, Storage_Location_ID, Is_Container)
		SELECT (SELECT ID FROM Item_Categories WHERE Name = v.Category), v.Name, v.Location, v.Container
		FROM (VALUES (1, 'Clothing', 'Socks', 2, false), (2, 'Gear', 'GARAGE', 2, false), (3, 'Gear', 'Bin', 4, false), (4, 'Gear', 'shelf', 1, false),
					 (5, 'Gear', 'Shelf', 1, true), (6, 'Gear', 'Tent', 5, false), (7, 'Clothing', 'Hat', 4, false)) v (N, Category, Name, Location, Container)
		ORDER BY v.N`,
		// A list: the shelf at the top level holding the bin and the tent, the bin at the top level too
		// (an item that is on a list twice and becomes a place), socks at the top level.
		`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false)`,
		`INSERT INTO List_Contents (List_ID, Container_ID, Item_ID, Quantity, Status_ID, Notes) VALUES
			(1, NULL, 5, 1, 1, NULL), (1, 5, 3, 1, 2, 'on the shelf'), (1, 5, 6, 1, 1, NULL), (1, NULL, 3, 2, 3, NULL), (1, NULL, 1, 3, 1, 'wool')`,
	}
	cases := []struct {
		name       string
		setup      []string
		categories []string // afterwards, by ID
		items      []string // afterwards, by ID: "name (category)", "+" when a container
		storage    []string // afterwards: "item in place", by item ID then place name
	}{
		{"a library in use", library,
			[]string{"Gear", "Clothing", "Storage Locations"},
			[]string{"Socks (Clothing)", "GARAGE (Gear) +", "Bin (Gear) +", "shelf (Gear)", "Shelf (Gear) +", "Tent (Gear)", "Hat (Clothing)",
				"Hall Bathroom (Storage Locations) +", "Attic (Storage Locations) +"},
			[]string{"Socks in Hall Bathroom", "GARAGE in Hall Bathroom", "shelf in GARAGE", "Shelf in GARAGE", "Tent in Shelf", "Hat in Bin"}},
		{"a category of that name already", append([]string{`INSERT INTO Item_Categories (Name) VALUES ('storage locations')`}, library...),
			[]string{"storage locations", "Gear", "Clothing"},
			[]string{"Socks (Clothing)", "GARAGE (Gear) +", "Bin (Gear) +", "shelf (Gear)", "Shelf (Gear) +", "Tent (Gear)", "Hat (Clothing)",
				"Hall Bathroom (storage locations) +", "Attic (storage locations) +"},
			[]string{"Socks in Hall Bathroom", "GARAGE in Hall Bathroom", "shelf in GARAGE", "Shelf in GARAGE", "Tent in Shelf", "Hat in Bin"}},
		{"every place already an item",
			[]string{
				`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
				`INSERT INTO Storage_Locations (Name) VALUES ('Garage')`,
				`INSERT INTO Items (Item_Category_ID, Name, Storage_Location_ID, Is_Container) VALUES (1, 'Garage', 1, true), (1, 'Rake', 1, false)`,
			},
			[]string{"Gear"},
			[]string{"Garage (Gear) +", "Rake (Gear)"},
			[]string{"Rake in Garage"}},
		{"items named like each other's locations, in a circle",
			[]string{
				`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
				// Bin is kept in the garage, Garage in the shelf, Shelf in the bin; the rake in the garage.
				`INSERT INTO Storage_Locations (Name) VALUES ('Garage'), ('Shelf'), ('Bin')`,
				`INSERT INTO Items (Item_Category_ID, Name, Storage_Location_ID, Is_Container) VALUES
					(1, 'Bin', 1, true), (1, 'Garage', 2, false), (1, 'Shelf', 3, false), (1, 'Rake', 1, false)`,
			},
			[]string{"Gear"},
			[]string{"Bin (Gear) +", "Garage (Gear) +", "Shelf (Gear) +", "Rake (Gear)"},
			[]string{"Rake in Garage"}},
		{"nothing at all", nil, []string{}, []string{}, []string{}},
	}
	ctx := context.Background()
	for _, c := range cases {
		pool := scratchSchema(t)
		migrateTo(t, pool, before)
		for _, sql := range c.setup {
			if _, err := pool.Exec(ctx, sql); err != nil {
				t.Fatalf("%s: %s: %v", c.name, sql, err)
			}
		}
		entries := func() []string {
			return strings1(t, pool, `SELECT ID || ': ' || coalesce(Container_ID::text, '-') || ' ' || Item_ID || ' x' || Quantity || ' @' || Status_ID || ' ' || coalesce(Notes, '')
				FROM List_Contents ORDER BY ID`)
		}
		lists := entries()

		applied, err := db.Migrate(ctx, pool)
		if err != nil || !reflect.DeepEqual(applied, migs[before:]) {
			t.Fatalf("%s: Migrate applied %v, %v; want %v", c.name, applied, err, migs[before:])
		}

		if got := strings1(t, pool, `SELECT Name FROM Item_Categories ORDER BY ID`); !reflect.DeepEqual(got, c.categories) {
			t.Errorf("%s: categories %q, want %q", c.name, got, c.categories)
		}
		if got := strings1(t, pool, `
			SELECT i.Name || ' (' || c.Name || ')' || CASE WHEN i.Is_Container THEN ' +' ELSE '' END
			FROM Items i JOIN Item_Categories c ON c.ID = i.Item_Category_ID ORDER BY i.ID`); !reflect.DeepEqual(got, c.items) {
			t.Errorf("%s: items %q, want %q", c.name, got, c.items)
		}
		if got := strings1(t, pool, `
			SELECT i.Name || ' in ' || p.Name FROM Item_Storage s JOIN Items i ON i.ID = s.Item_ID JOIN Items p ON p.ID = s.Container_ID
			ORDER BY i.ID, p.Name`); !reflect.DeepEqual(got, c.storage) {
			t.Errorf("%s: storage %q, want %q", c.name, got, c.storage)
		}
		if got := entries(); !reflect.DeepEqual(got, lists) {
			t.Errorf("%s: the list entries changed:\n got  %q\n want %q", c.name, got, lists)
		}
		// The old table, column and index are gone.
		gone := strings1(t, pool, `
			SELECT coalesce(to_regclass('storage_locations')::text, '') || coalesce(to_regclass('ix_items_storage_location_id')::text, '')
			    || (SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'items' AND column_name = 'storage_location_id')`)
		if !reflect.DeepEqual(gone, []string{"0"}) {
			t.Errorf("%s: what should be gone: %q", c.name, gone)
		}
		if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
			t.Errorf("%s: a second Migrate applied %v, %v", c.name, again, err)
		}
	}
}

// strings1 runs a query whose rows are one text column each.
func strings1(t *testing.T, pool *pgxpool.Pool, sql string) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), sql)
	if err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// 0006_places_and_icons.sql on a database that has been in use: every row
// is as it was (what is stored where, the categories, the lists), with the
// new columns empty; and the new rules hold from then on.
func TestPlacesMigrationLeavesTheRowsAsTheyAre(t *testing.T) {
	const before = 5 // 0006 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0006_places_and_icons.sql" {
		t.Fatalf("migration %d should be 0006_places_and_icons.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	for _, sql := range []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Gear'), ('Clothing')`,
		`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'Suitcase', true), (1, 'Closet', true), (2, 'Socks', false), (2, 'Hat', false)`,
		`INSERT INTO Compartments (Item_ID, Name) VALUES (1, 'Mesh Pocket'), (1, 'Main')`,
		`INSERT INTO Item_Storage (Item_ID, Container_ID) VALUES (3, 1), (3, 2), (4, 2), (1, 2)`,
		`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false)`,
		`INSERT INTO List_Contents (List_ID, Container_ID, Item_ID, Quantity, Status_ID, Compartment_ID) VALUES (1, NULL, 1, 1, 1, NULL), (1, 1, 3, 2, 2, 1)`,
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	snapshot := func() []string {
		return append(append(
			strings1(t, pool, `SELECT 'stored ' || Item_ID || ' in ' || Container_ID FROM Item_Storage ORDER BY Item_ID, Container_ID`),
			strings1(t, pool, `SELECT 'category ' || ID || ' ' || Name FROM Item_Categories ORDER BY ID`)...),
			strings1(t, pool, `SELECT 'entry ' || ID || ' ' || coalesce(Container_ID::text, '-') || ' ' || Item_ID || ' ' || coalesce(Compartment_ID::text, '-') FROM List_Contents ORDER BY ID`)...)
	}
	was := snapshot()
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	if got := snapshot(); !reflect.DeepEqual(got, was) {
		t.Errorf("the rows changed:\n got  %q\n want %q", got, was)
	}
	if got := strings1(t, pool, `SELECT count(*) FILTER (WHERE Compartment_ID IS NOT NULL) || ' ' || (SELECT count(*) FROM Item_Categories WHERE Icon IS NOT NULL OR Color IS NOT NULL) FROM Item_Storage`); !reflect.DeepEqual(got, []string{"0 0"}) {
		t.Errorf("the new columns are not empty: %q", got)
	}
	// From here on: in a compartment of the container, not of another; an icon and a colour of the right form.
	exec := func(sql string) error { _, err := pool.Exec(ctx, sql); return err }
	if err := exec(`UPDATE Item_Storage SET Compartment_ID = 1 WHERE Item_ID = 3 AND Container_ID = 1`); err != nil {
		t.Errorf("a compartment of the container: %v", err)
	}
	wantPgError(t, "a compartment of another container", exec(`UPDATE Item_Storage SET Compartment_ID = 1 WHERE Item_ID = 4 AND Container_ID = 2`), foreignKeyViolation, "fk_item_storage_compartment_id")
	wantPgError(t, "an icon of another form", exec(`UPDATE Item_Categories SET Icon = 'T-Shirt' WHERE ID = 1`), checkViolation, "ck_item_categories_icon")
	wantPgError(t, "a colour of another form", exec(`UPDATE Item_Categories SET Color = '#fff' WHERE ID = 1`), checkViolation, "ck_item_categories_color")
	if err := exec(`UPDATE Item_Categories SET Icon = 'tshirt-crew', Color = '1e88e5' WHERE ID = 2`); err != nil {
		t.Errorf("an icon and a colour: %v", err)
	}
	// The compartment deleted: the item stays stored in the suitcase.
	if err := exec(`DELETE FROM Compartments WHERE ID = 1`); err == nil {
		t.Error("a compartment with a list entry in it was deleted (FK_List_Contents_Compartment_ID should refuse)")
	}
	if err := exec(`UPDATE List_Contents SET Compartment_ID = NULL; DELETE FROM Compartments WHERE ID = 1`); err != nil {
		t.Fatal(err)
	}
	if got := strings1(t, pool, `SELECT Item_ID || ' in ' || Container_ID || ' ' || coalesce(Compartment_ID::text, '-') FROM Item_Storage WHERE Item_ID = 3 ORDER BY Container_ID`); !reflect.DeepEqual(got, []string{"3 in 1 -", "3 in 2 -"}) {
		t.Errorf("after the compartment went: %q", got)
	}
}

// 0007_notes_tell_entries_apart.sql on a database that has been in use: the
// entries are as they were, and from then on an item can be in one place more
// than once while the notes differ (exactly as written), but not twice with
// the same notes or twice with none, whatever the compartment.
func TestNotesMigrationLetsNotesTellEntriesApart(t *testing.T) {
	const before = 6 // 0007 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0007_notes_tell_entries_apart.sql" {
		t.Fatalf("migration %d should be 0007_notes_tell_entries_apart.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	// Items: 1 suitcase (a container, with the compartments 1 Mesh Pocket and
	// 2 Main), 2 socks, 3 hat. On the list: the suitcase, socks in it with the
	// notes "wool", the hat at the top level.
	for _, sql := range []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
		`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'Suitcase', true), (1, 'Socks', false), (1, 'Hat', false)`,
		`INSERT INTO Compartments (Item_ID, Name) VALUES (1, 'Mesh Pocket'), (1, 'Main')`,
		`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false)`,
		`INSERT INTO List_Contents (List_ID, Container_ID, Item_ID, Quantity, Status_ID, Compartment_ID, Notes) VALUES
			(1, NULL, 1, 1, 1, NULL, NULL), (1, 1, 2, 2, 2, 1, 'wool'), (1, NULL, 3, 1, 1, NULL, NULL)`,
	} {
		if err := exec(sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	entries := func() []string {
		return strings1(t, pool, `SELECT ID || ': ' || coalesce(Container_ID::text, '-') || ' ' || Item_ID || ' ' || coalesce(Compartment_ID::text, '-') || ' ' || coalesce(Notes, '-')
			FROM List_Contents ORDER BY ID`)
	}
	was := entries()
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	if got := entries(); !reflect.DeepEqual(got, was) {
		t.Errorf("the entries changed:\n got  %q\n want %q", got, was)
	}

	// (Since 0010 an entry is inside its container's own entry: the suitcase is on the list once.)
	const insert = `INSERT INTO List_Contents (List_ID, Parent_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Status_ID, Notes)
		VALUES (1, (SELECT min(ID) FROM List_Contents WHERE Item_ID = $1::int), $1, $2, $3, 1, 1, $4)`
	for _, ok := range []struct {
		what                   string
		container, compartment any
		item                   int
		notes                  any
	}{
		{"socks in the suitcase without notes", 1, nil, 2, nil},
		{"socks in the suitcase as cotton ones", 1, 2, 2, "cotton"},
		{"socks in the suitcase as Wool ones (another case)", 1, nil, 2, "Wool"},
		{"the hat at the top level with notes", nil, nil, 3, "spare"},
	} {
		if err := exec(insert, ok.container, ok.compartment, ok.item, ok.notes); err != nil {
			t.Errorf("%s: %v", ok.what, err)
		}
	}
	for _, clash := range []struct {
		what                   string
		container, compartment any
		item                   int
		notes                  any
	}{
		{"wool socks in the suitcase again", 1, nil, 2, "wool"},
		{"wool socks in the suitcase's other compartment", 1, 2, 2, "wool"},
		{"socks in the suitcase without notes again", 1, 1, 2, nil},
		{"the hat at the top level without notes again", nil, nil, 3, nil},
		{"the hat at the top level as the spare again", nil, nil, 3, "spare"},
	} {
		wantPgError(t, clash.what, exec(insert, clash.container, clash.compartment, clash.item, clash.notes), uniqueViolation, "un_list_contents")
	}
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Errorf("a second Migrate applied %v, %v", again, err)
	}
}

// 0008_list_categories.sql on a database that has been in use: the lists are
// as they were, each in no category; from then on a list can be put in a
// category that exists, and deleting the category leaves the list, in none.
func TestListCategoriesMigration(t *testing.T) {
	const before = 7 // 0008 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0008_list_categories.sql" {
		t.Fatalf("migration %d should be 0008_list_categories.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	// (Neither is a template: since 0011 a template would end up in a
	// category of its own.)
	if err := exec(`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false), ('Camping', false)`); err != nil {
		t.Fatal(err)
	}
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	lists := func() []string {
		return strings1(t, pool, `SELECT ID || ' ' || Name || ' ' || coalesce(List_Category_ID::text, '-') FROM Lists ORDER BY ID`)
	}
	if got, want := lists(), []string{"1 Trip -", "2 Camping -"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the lists after the migration: %q, want %q", got, want)
	}

	for _, sql := range []string{
		`INSERT INTO List_Categories (Name) VALUES ('Trips'), ('Outdoors')`,
		`UPDATE Lists SET List_Category_ID = 1 WHERE ID = 1`,
		`UPDATE Lists SET List_Category_ID = 2 WHERE ID = 2`,
	} {
		if err := exec(sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	wantPgError(t, "a second category of the name", exec(`INSERT INTO List_Categories (Name) VALUES ('Trips')`), uniqueViolation, "un_list_categories")
	wantPgError(t, "a list in a category that is not there", exec(`UPDATE Lists SET List_Category_ID = 9 WHERE ID = 1`), foreignKeyViolation, "fk_lists_list_category_id")
	if err := exec(`DELETE FROM List_Categories WHERE ID = 1`); err != nil {
		t.Fatalf("delete a category in use: %v", err)
	}
	if got, want := lists(), []string{"1 Trip -", "2 Camping 2"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the lists after a category went: %q, want %q", got, want)
	}
}

// Migration 0009 adds the comments of an item and of a list and an item's
// warning: nothing that is there changes, and the new columns start empty.
func TestCommentsAndWarningsMigration(t *testing.T) {
	const before = 8 // 0009 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0009_comments_and_warnings.sql" {
		t.Fatalf("migration %d should be 0009_comments_and_warnings.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	for _, sql := range []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Tools')`,
		`INSERT INTO Items (Name, Item_Category_ID, Is_Container) VALUES ('Knife', 1, false), ('Rope', 1, false)`,
		`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false)`,
	} {
		if err := exec(sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	items := func() []string {
		return strings1(t, pool, `SELECT Name || '|' || coalesce(Warnings, '-') || '|' || coalesce(Comments, '-') FROM Items ORDER BY ID`)
	}
	lists := func() []string {
		return strings1(t, pool, `SELECT Name || '|' || coalesce(Comments, '-') FROM Lists ORDER BY ID`)
	}
	if got, want := items(), []string{"Knife|-|-", "Rope|-|-"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the items after the migration: %q, want %q", got, want)
	}
	if got, want := lists(), []string{"Trip|-"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the lists after the migration: %q, want %q", got, want)
	}
	for _, sql := range []string{
		`UPDATE Items SET Warnings = 'Prohibited in carry-on baggage', Comments = repeat('c', 2000) WHERE ID = 1`,
		`UPDATE Lists SET Comments = repeat('c', 4000) WHERE ID = 1`,
	} {
		if err := exec(sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	if got, want := items()[1], "Rope|-|-"; got != want {
		t.Errorf("an item nothing was written to: %q, want %q", got, want)
	}
	const tooLong = "22001" // string_data_right_truncation
	wantPgError(t, "a warning of 256 characters", exec(`UPDATE Items SET Warnings = repeat('w', 256) WHERE ID = 1`), tooLong, "")
	wantPgError(t, "an item's comments of 2001 characters", exec(`UPDATE Items SET Comments = repeat('c', 2001) WHERE ID = 1`), tooLong, "")
	wantPgError(t, "a list's comments of 4001 characters", exec(`UPDATE Lists SET Comments = repeat('c', 4001) WHERE ID = 1`), tooLong, "")
}

// 0010_container_copies.sql on a database that has been in use: every entry
// is inside the one entry of its container that its list has, and from then
// on a container can be on a list in several copies, each with its own
// contents.
func TestContainerCopiesMigration(t *testing.T) {
	const before = 9 // 0010 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0010_container_copies.sql" {
		t.Fatalf("migration %d should be 0010_container_copies.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	// Items: 1 car, 2 bag, 3 cube (containers), 4 socks, 5 hat. The bag has a
	// lid (compartment 1). Two lists, each with its own bag; on the second
	// the hat says it is in a car that the list does not have (which the
	// store never allowed, and the migration puts right).
	for _, sql := range []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
		`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'car', true), (1, 'bag', true), (1, 'cube', true), (1, 'socks', false), (1, 'hat', false)`,
		`INSERT INTO Compartments (Item_ID, Name) VALUES (2, 'lid')`,
		`INSERT INTO Lists (Name, Is_Template) VALUES ('Trip', false), ('Camp', true)`,
		`INSERT INTO List_Contents (List_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Status_ID, Notes) VALUES
			(1, 2, 1, 4, 2, 1, 'wool'), (1, 1, NULL, 2, 1, 2, NULL), (1, NULL, NULL, 1, 1, 1, NULL), (1, NULL, NULL, 4, 1, 1, NULL),
			(2, NULL, NULL, 2, 1, 1, 'red'), (2, 2, NULL, 4, 3, 1, NULL), (2, 1, NULL, 5, 1, 3, 'sun')`,
	} {
		if err := exec(sql); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	entries := func() []string {
		return strings1(t, pool, `SELECT ID || ': list ' || List_ID || ' in ' || coalesce(Parent_ID::text, '-') || '/' || coalesce(Container_ID::text, '-') || '/' || coalesce(Compartment_ID::text, '-')
			|| ' item ' || Item_ID || ' x' || Quantity || ' @' || Status_ID || ' ' || coalesce(Notes, '-') FROM List_Contents ORDER BY ID`)
	}
	want := []string{
		"1: list 1 in 2/2/1 item 4 x2 @1 wool", "2: list 1 in 3/1/- item 2 x1 @2 -", "3: list 1 in -/-/- item 1 x1 @1 -", "4: list 1 in -/-/- item 4 x1 @1 -",
		"5: list 2 in -/-/- item 2 x1 @1 red", "6: list 2 in 5/2/- item 4 x3 @1 -", "7: list 2 in -/-/- item 5 x1 @3 sun",
	}
	if got := entries(); !reflect.DeepEqual(got, want) {
		t.Fatalf("the entries after the migration:\n got  %q\n want %q", got, want)
	}

	// A second bag on the first list, with socks of its own: the same socks
	// as the first bag's, and no clash.
	const insert = `INSERT INTO List_Contents (List_ID, Parent_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Status_ID, Notes) VALUES ($1, $2, $3, $4, $5, 1, 1, $6)`
	for _, ok := range []struct {
		what                           string
		list                           int
		parent, container, compartment any
		item                           int
		notes                          any
	}{
		{"a second bag, in the car", 1, 3, 1, nil, 2, "blue"},                                 // row 8
		{"wool socks in the second bag's lid", 1, 8, 2, 1, 4, "wool"},                         // 9
		{"socks without notes in the second bag", 1, 8, 2, nil, 4, nil},                       // 10
		{"socks without notes in the first bag", 1, 2, 2, nil, 4, nil},                        // 11
		{"a cube in the second bag", 1, 8, 2, nil, 3, nil},                                    // 12
		{"a second cube, in the first (the store would ask for notes)", 1, 2, 2, nil, 3, nil}, // 13
	} {
		if err := exec(insert, ok.list, ok.parent, ok.container, ok.compartment, ok.item, ok.notes); err != nil {
			t.Fatalf("%s: %v", ok.what, err)
		}
	}
	const fk, ck = "fk_list_contents_parent_id", "ck_list_contents_parent"
	// In one place an item is still there once for each of its notes.
	wantPgError(t, "wool socks in the second bag again", exec(insert, 1, 8, 2, nil, 4, "wool"), uniqueViolation, "un_list_contents")
	wantPgError(t, "socks without notes in the second bag again", exec(insert, 1, 8, 2, 1, 4, nil), uniqueViolation, "un_list_contents")
	wantPgError(t, "socks without notes at the top level again", exec(insert, 1, nil, nil, nil, 4, nil), uniqueViolation, "un_list_contents")
	// The parent is an entry of the same list, and the container is its item.
	wantPgError(t, "inside an entry of another list", exec(insert, 1, 5, 2, nil, 5, nil), foreignKeyViolation, fk)
	wantPgError(t, "inside an entry that is not there", exec(insert, 1, 99, 2, nil, 5, nil), foreignKeyViolation, fk)
	wantPgError(t, "inside the bag, saying it is the car", exec(insert, 1, 2, 1, nil, 5, nil), foreignKeyViolation, fk)
	wantPgError(t, "a container without a parent", exec(insert, 1, nil, 2, nil, 5, nil), checkViolation, ck)
	wantPgError(t, "a parent without a container", exec(insert, 1, 2, nil, nil, 5, nil), checkViolation, ck)
	wantPgError(t, "moved to another bag by the parent alone, into the car", exec(`UPDATE List_Contents SET Parent_ID = 3 WHERE ID = 9`), foreignKeyViolation, fk)
	wantPgError(t, "to the top level by the parent alone", exec(`UPDATE List_Contents SET Parent_ID = NULL WHERE ID = 9`), checkViolation, ck)
	// From one bag to the other, the compartment along: it is the item's.
	if err := exec(`UPDATE List_Contents SET Parent_ID = 2 WHERE ID = 9`); err == nil {
		t.Error("wool socks moved into the first bag, which has some")
	}
	if err := exec(`UPDATE List_Contents SET Parent_ID = 2, Notes = 'thick' WHERE ID = 9`); err != nil {
		t.Errorf("thick socks into the first bag's lid: %v", err)
	}
	// An entry with things inside it cannot go from under them, nor change
	// what it is.
	wantPgError(t, "delete the second bag, which holds things", exec(`DELETE FROM List_Contents WHERE ID = 8`), foreignKeyViolation, fk)
	wantPgError(t, "the second bag becomes a cube", exec(`UPDATE List_Contents SET Item_ID = 3 WHERE ID = 8`), foreignKeyViolation, fk)
	// With what is inside it, in one statement, it can.
	if err := exec(`DELETE FROM List_Contents WHERE ID IN (8, 10, 12)`); err != nil {
		t.Errorf("delete the second bag and what is in it: %v", err)
	}
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Errorf("a second Migrate applied %v, %v", again, err)
	}
}

// 0011_templates_are_a_category.sql on a database that has been in use: every
// list that was a template is in the category "Template" (one already there
// whose name is that in any case, or a new one), whatever category it was in;
// the other lists stay where they were; with no templates no category is
// made; and the column is gone.
func TestTemplatesAreACategoryMigration(t *testing.T) {
	const before = 10 // 0011 is the next
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0011_templates_are_a_category.sql" {
		t.Fatalf("migration %d should be 0011_templates_are_a_category.sql: %v", before+1, migs)
	}
	cases := []struct {
		name       string
		setup      []string // run against schema version 10
		categories []string // afterwards, by ID: "id name"
		lists      []string // afterwards, by ID: "name category" ("-" for none)
	}{
		{"templates in a category and in none",
			[]string{
				`INSERT INTO List_Categories (Name) VALUES ('Trips'), ('Outings')`,
				`INSERT INTO Lists (Name, Is_Template, List_Category_ID) VALUES
					('Paris', false, 1), ('Camping', true, NULL), ('Beach', true, 2), ('Park Day', false, NULL), ('Picnic', false, 2)`,
			},
			[]string{"1 Trips", "2 Outings", "3 Template"},
			[]string{"Paris 1", "Camping 3", "Beach 3", "Park Day -", "Picnic 2"}},
		{"a category of that name already, in other letters",
			[]string{
				`INSERT INTO List_Categories (Name) VALUES ('Trips'), ('template'), ('TEMPLATE')`,
				`INSERT INTO Lists (Name, Is_Template, List_Category_ID) VALUES
					('Camping', true, 1), ('Old', false, 2), ('Beach', true, NULL), ('Shouty', true, 3), ('Paris', false, 1)`,
			},
			[]string{"1 Trips", "2 template", "3 TEMPLATE"},
			[]string{"Camping 2", "Old 2", "Beach 2", "Shouty 2", "Paris 1"}},
		{"no templates",
			[]string{
				`INSERT INTO List_Categories (Name) VALUES ('Trips')`,
				`INSERT INTO Lists (Name, Is_Template, List_Category_ID) VALUES ('Paris', false, 1), ('Park Day', false, NULL)`,
			},
			[]string{"1 Trips"},
			[]string{"Paris 1", "Park Day -"}},
		{"nothing at all", nil, []string{}, []string{}},
	}
	ctx := context.Background()
	for _, c := range cases {
		pool := scratchSchema(t)
		migrateTo(t, pool, before)
		for _, sql := range c.setup {
			if _, err := pool.Exec(ctx, sql); err != nil {
				t.Fatalf("%s: %s: %v", c.name, sql, err)
			}
		}
		// What is on the lists, statuses included, is left as it is.
		if len(c.lists) > 0 {
			for _, sql := range []string{
				`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
				`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'socks', false)`,
				`INSERT INTO List_Contents (List_ID, Item_ID, Quantity, Status_ID) VALUES (1, 1, 1, 2), (2, 1, 3, 3)`,
			} {
				if _, err := pool.Exec(ctx, sql); err != nil {
					t.Fatalf("%s: %s: %v", c.name, sql, err)
				}
			}
		}
		snapshot := func() []string {
			return strings1(t, pool, `SELECT List_ID || ' ' || Item_ID || ' x' || Quantity || ' @' || Status_ID FROM List_Contents ORDER BY ID`)
		}
		entries := snapshot()

		if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
			t.Fatalf("%s: Migrate applied %v, %v; want %v", c.name, applied, err, migs[before:])
		}
		if got := strings1(t, pool, `SELECT ID || ' ' || Name FROM List_Categories ORDER BY ID`); !reflect.DeepEqual(got, c.categories) {
			t.Errorf("%s: categories %q, want %q", c.name, got, c.categories)
		}
		if got := strings1(t, pool, `SELECT Name || ' ' || coalesce(List_Category_ID::text, '-') FROM Lists ORDER BY ID`); !reflect.DeepEqual(got, c.lists) {
			t.Errorf("%s: lists %q, want %q", c.name, got, c.lists)
		}
		if got := snapshot(); !reflect.DeepEqual(got, entries) {
			t.Errorf("%s: the entries changed:\n got  %q\n want %q", c.name, got, entries)
		}
		// The column is gone: a list is a name, a category and comments.
		gone := strings1(t, pool, `
			SELECT count(*)::text FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = 'lists' AND column_name = 'is_template'`)
		if !reflect.DeepEqual(gone, []string{"0"}) {
			t.Errorf("%s: Lists.Is_Template is still there", c.name)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO Lists (Name) VALUES ('New')`); err != nil {
			t.Errorf("%s: a list with a name alone: %v", c.name, err)
		}
		if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
			t.Errorf("%s: a second Migrate applied %v, %v", c.name, again, err)
		}
	}
}

// 0012_list_links.sql on a database that has been in use: nothing that is
// there changes, no list links another, and from then on the two new tables
// hold what they should (no list linking itself, statuses that are there)
// and go with the lists, entries and statuses they name.
func TestListLinksMigration(t *testing.T) {
	const before = 11 // 0012 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0012_list_links.sql" {
		t.Fatalf("migration %d should be 0012_list_links.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	must := func(sql string, args ...any) {
		t.Helper()
		if err := exec(sql, args...); err != nil {
			t.Fatalf("%s %v: %v", sql, args, err)
		}
	}
	// Lists 1 Trip, 2 Kit, 3 Camp; items 1 socks, 2 comb; entries 1 (the
	// trip's socks), 2 and 3 (the kit's socks and comb).
	for _, sql := range []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
		`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'socks', false), (1, 'comb', false)`,
		`INSERT INTO Lists (Name) VALUES ('Trip'), ('Kit'), ('Camp')`,
		`INSERT INTO List_Contents (List_ID, Item_ID, Quantity, Status_ID, Notes) VALUES (1, 1, 2, 2, NULL), (2, 1, 1, 1, 'wool'), (2, 2, 1, 3, NULL)`,
	} {
		must(sql)
	}
	entries := func() []string {
		return strings1(t, pool, `SELECT ID || ': list ' || List_ID || ' item ' || Item_ID || ' x' || Quantity || ' @' || Status_ID || ' ' || coalesce(Notes, '-') FROM List_Contents ORDER BY ID`)
	}
	was := entries()
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	if got := entries(); !reflect.DeepEqual(got, was) {
		t.Errorf("the entries changed:\n got  %q\n want %q", got, was)
	}
	links := func() []string {
		return strings1(t, pool, `SELECT List_ID || '>' || Source_List_ID FROM List_Links ORDER BY List_ID, Source_List_ID`)
	}
	overlays := func() []string {
		return strings1(t, pool, `SELECT List_ID || ':' || Content_ID || ' @' || coalesce(Status_ID::text, '-') || ' ' || coalesce(Notes, '-') FROM List_Link_Entries ORDER BY List_ID, Content_ID`)
	}
	if got := links(); len(got) != 0 {
		t.Errorf("links after the migration: %q", got)
	}

	// The trip and the camp link the kit, and the kit the trip: a circle is
	// the store's business, not the schema's.
	must(`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (1, 2), (3, 2), (2, 1)`)
	wantPgError(t, "a list linking itself", exec(`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (1, 1)`), checkViolation, "ck_list_links_source")
	wantPgError(t, "a link made twice", exec(`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (1, 2)`), uniqueViolation, "pk_list_links")
	wantPgError(t, "a link to a list that is not there", exec(`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (1, 9)`), foreignKeyViolation, "fk_list_links_source_list_id")
	wantPgError(t, "a link from a list that is not there", exec(`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (9, 1)`), foreignKeyViolation, "fk_list_links_list_id")
	wantPgError(t, "a link from no list", exec(`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (NULL, 1)`), notNullViolation, "")

	// A status and notes of the trip's for the kit's entries; either may be
	// left out (the default status; the entry's own notes).
	must(`INSERT INTO List_Link_Entries (List_ID, Content_ID, Status_ID, Notes) VALUES (1, 2, 2, 'blue'), (1, 3, NULL, 'spare'), (3, 2, 3, NULL), (2, 1, NULL, NULL)`)
	wantPgError(t, "a second row for an entry", exec(`INSERT INTO List_Link_Entries (List_ID, Content_ID) VALUES (1, 2)`), uniqueViolation, "pk_list_link_entries")
	wantPgError(t, "a status that is not there", exec(`INSERT INTO List_Link_Entries (List_ID, Content_ID, Status_ID) VALUES (3, 3, 9)`), foreignKeyViolation, "fk_list_link_entries_status_id")
	wantPgError(t, "an entry that is not there", exec(`INSERT INTO List_Link_Entries (List_ID, Content_ID) VALUES (3, 99)`), foreignKeyViolation, "fk_list_link_entries_content_id")
	wantPgError(t, "a list that is not there", exec(`INSERT INTO List_Link_Entries (List_ID, Content_ID) VALUES (9, 2)`), foreignKeyViolation, "fk_list_link_entries_list_id")
	wantPgError(t, "notes of 256 characters", exec(`UPDATE List_Link_Entries SET Notes = repeat('n', 256) WHERE List_ID = 1 AND Content_ID = 2`), "22001", "")
	// A status a row has is in use, even when no entry has it.
	must(`UPDATE List_Contents SET Status_ID = 1 WHERE Status_ID = 3`)
	wantPgError(t, "delete a status only a linked entry has", exec(`DELETE FROM Statuses WHERE ID = 3`), foreignKeyViolation, "fk_list_link_entries_status_id")

	// An entry taken off its list takes its rows.
	must(`DELETE FROM List_Contents WHERE ID = 3`)
	if got, want := overlays(), []string{"1:2 @2 blue", "2:1 @- -", "3:2 @3 -"}; !reflect.DeepEqual(got, want) {
		t.Errorf("after an entry went: %q, want %q", got, want)
	}
	// A list deleted takes its links both ways, its own rows and those for
	// its entries. (Its entries have to go first, as ever.)
	must(`DELETE FROM List_Contents WHERE List_ID = 2`)
	must(`DELETE FROM Lists WHERE ID = 2`)
	if got := links(); len(got) != 0 {
		t.Errorf("links after the kit went: %q", got)
	}
	if got := overlays(); len(got) != 0 {
		t.Errorf("rows after the kit went: %q", got)
	}
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Errorf("a second Migrate applied %v, %v", again, err)
	}
}

// 0013_list_statuses.sql on a database that has been in use: the lists are
// as they were (their categories included), each with no status, and there
// are no list statuses; from then on a list can be given a status that
// exists, a status holds to the forms of an icon and a colour, and deleting
// one leaves its lists, with none.
func TestListStatusesMigration(t *testing.T) {
	const before = 12 // 0013 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0013_list_statuses.sql" {
		t.Fatalf("migration %d should be 0013_list_statuses.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	must := func(sql string, args ...any) {
		t.Helper()
		if err := exec(sql, args...); err != nil {
			t.Fatalf("%s %v: %v", sql, args, err)
		}
	}
	for _, sql := range []string{
		`INSERT INTO List_Categories (Name) VALUES ('Trips')`,
		`INSERT INTO Lists (Name, List_Category_ID, Comments) VALUES ('Trip', 1, 'to Paris'), ('Camping', NULL, NULL), ('Park Day', 1, NULL)`,
	} {
		must(sql)
	}
	lists := func() []string {
		return strings1(t, pool, `SELECT ID || ' ' || Name || ' ' || coalesce(List_Category_ID::text, '-') || ' ' || coalesce(Comments, '-') FROM Lists ORDER BY ID`)
	}
	was := lists()
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	if got := lists(); !reflect.DeepEqual(got, was) {
		t.Errorf("the lists changed:\n got  %q\n want %q", got, was)
	}
	statuses := func() []string {
		return strings1(t, pool, `SELECT Name || ' ' || coalesce(List_Status_ID::text, '-') FROM Lists ORDER BY ID`)
	}
	if got, want := statuses(), []string{"Trip -", "Camping -", "Park Day -"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the lists' statuses after the migration: %q, want %q", got, want)
	}
	if got := strings1(t, pool, `SELECT count(*)::text FROM List_Statuses`); !reflect.DeepEqual(got, []string{"0"}) {
		t.Errorf("list statuses after the migration: %q", got)
	}

	// A status with an icon and a colour, and one with neither.
	must(`INSERT INTO List_Statuses (Name, Icon, Color) VALUES ('In-Progress', 'progress-pencil', 'f57c00'), ('Final', NULL, NULL)`)
	must(`UPDATE Lists SET List_Status_ID = 1 WHERE ID = 1`)
	must(`UPDATE Lists SET List_Status_ID = 2 WHERE ID IN (2, 3)`)
	wantPgError(t, "a second status of the name", exec(`INSERT INTO List_Statuses (Name) VALUES ('Final')`), uniqueViolation, "un_list_statuses")
	wantPgError(t, "a status of no name", exec(`INSERT INTO List_Statuses (Name) VALUES (NULL)`), notNullViolation, "")
	wantPgError(t, "an icon of another form", exec(`UPDATE List_Statuses SET Icon = 'Progress Pencil' WHERE ID = 2`), checkViolation, "ck_list_statuses_icon")
	wantPgError(t, "a colour of another form", exec(`UPDATE List_Statuses SET Color = '#fff' WHERE ID = 2`), checkViolation, "ck_list_statuses_color")
	wantPgError(t, "a colour in capitals", exec(`UPDATE List_Statuses SET Color = 'F57C00' WHERE ID = 2`), checkViolation, "ck_list_statuses_color")
	wantPgError(t, "a list with a status that is not there", exec(`UPDATE Lists SET List_Status_ID = 9 WHERE ID = 1`), foreignKeyViolation, "fk_lists_list_status_id")
	// Deleting a status deletes no list: its lists have none.
	if err := exec(`DELETE FROM List_Statuses WHERE ID = 2`); err != nil {
		t.Fatalf("delete a status in use: %v", err)
	}
	if got, want := statuses(), []string{"Trip 1", "Camping -", "Park Day -"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the lists after a status went: %q, want %q", got, want)
	}
	if got := lists(); !reflect.DeepEqual(got, was) {
		t.Errorf("the lists changed when a status went:\n got  %q\n want %q", got, was)
	}
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Errorf("a second Migrate applied %v, %v", again, err)
	}
}

// 0014_link_places_and_list_container.sql on a database that has been in
// use: the links are as they were, each at the top level of the list that
// links it, and the lists and their entries as they were, each list with no
// container; from then on a link can be placed in an entry of the linking
// list and a list given one of its own entries as its container.
func TestLinkPlacesMigration(t *testing.T) {
	const before = 13 // 0014 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0014_link_places_and_list_container.sql" {
		t.Fatalf("migration %d should be 0014_link_places_and_list_container.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	must := func(sql string, args ...any) {
		t.Helper()
		if err := exec(sql, args...); err != nil {
			t.Fatalf("%s %v: %v", sql, args, err)
		}
	}
	// Lists 1 Trip, 2 Kit, 3 Camp; items 1 bag, 2 socks; entries 1 (the
	// trip's bag), 2 (socks in it), 3 (the kit's socks).
	for _, sql := range []string{
		`INSERT INTO Item_Categories (Name) VALUES ('Gear')`,
		`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'bag', true), (1, 'socks', false)`,
		`INSERT INTO Compartments (Item_ID, Name) VALUES (1, 'lid')`,
		`INSERT INTO Lists (Name, Comments) VALUES ('Trip', 'to Paris'), ('Kit', NULL), ('Camp', NULL)`,
		`INSERT INTO List_Contents (List_ID, Item_ID, Quantity, Status_ID) VALUES (1, 1, 1, 2)`,
		`INSERT INTO List_Contents (List_ID, Parent_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Status_ID, Notes) VALUES (1, 1, 1, 1, 2, 2, 1, 'wool')`,
		`INSERT INTO List_Contents (List_ID, Item_ID, Quantity, Status_ID) VALUES (2, 2, 1, 3)`,
		`INSERT INTO List_Links (List_ID, Source_List_ID) VALUES (1, 2), (3, 2), (2, 1)`,
		`INSERT INTO List_Link_Entries (List_ID, Content_ID, Status_ID, Notes) VALUES (1, 3, 2, 'blue')`,
	} {
		must(sql)
	}
	entries := func() []string {
		return strings1(t, pool, `SELECT ID || ': list ' || List_ID || ' in ' || coalesce(Parent_ID::text, '-') || '/' || coalesce(Compartment_ID::text, '-') || ' item ' || Item_ID || ' x' || Quantity || ' @' || Status_ID || ' ' || coalesce(Notes, '-') FROM List_Contents ORDER BY ID`)
	}
	lists := func() []string {
		return strings1(t, pool, `SELECT ID || ' ' || Name || ' ' || coalesce(Comments, '-') FROM Lists ORDER BY ID`)
	}
	overlays := func() []string {
		return strings1(t, pool, `SELECT List_ID || ':' || Content_ID || ' @' || coalesce(Status_ID::text, '-') || ' ' || coalesce(Notes, '-') FROM List_Link_Entries ORDER BY List_ID, Content_ID`)
	}
	wasEntries, wasLists, wasOverlays := entries(), lists(), overlays()
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}
	if got := entries(); !reflect.DeepEqual(got, wasEntries) {
		t.Errorf("the entries changed:\n got  %q\n want %q", got, wasEntries)
	}
	if got := lists(); !reflect.DeepEqual(got, wasLists) {
		t.Errorf("the lists changed:\n got  %q\n want %q", got, wasLists)
	}
	if got := overlays(); !reflect.DeepEqual(got, wasOverlays) {
		t.Errorf("the linked entries changed:\n got  %q\n want %q", got, wasOverlays)
	}
	links := func() []string {
		return strings1(t, pool, `SELECT List_ID || '>' || Source_List_ID || ' in ' || coalesce(Parent_ID::text, '-') || '/' || coalesce(Compartment_ID::text, '-') FROM List_Links ORDER BY List_ID, Source_List_ID`)
	}
	if got, want := links(), []string{"1>2 in -/-", "2>1 in -/-", "3>2 in -/-"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the links after the migration: %q, want %q", got, want)
	}
	if got, want := strings1(t, pool, `SELECT ID || ' ' || coalesce(Root_Content_ID::text, '-') FROM Lists ORDER BY ID`), []string{"1 -", "2 -", "3 -"}; !reflect.DeepEqual(got, want) {
		t.Errorf("the lists' containers after the migration: %q, want %q", got, want)
	}

	// The trip shows the kit in its bag's lid, and is the bag.
	must(`UPDATE List_Links SET Parent_ID = 1, Compartment_ID = 1 WHERE List_ID = 1 AND Source_List_ID = 2`)
	must(`UPDATE Lists SET Root_Content_ID = 1 WHERE ID = 1`)
	wantPgError(t, "a link in an entry of another list", exec(`UPDATE List_Links SET Parent_ID = 1 WHERE List_ID = 3`), foreignKeyViolation, "fk_list_links_parent_id")
	wantPgError(t, "a container of another list's", exec(`UPDATE Lists SET Root_Content_ID = 3 WHERE ID = 1`), foreignKeyViolation, "fk_lists_root_content_id")
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Errorf("a second Migrate applied %v, %v", again, err)
	}
}

// 0015_owners_pins_and_prefs.sql on a database that has been in use: every
// item is there with no owner, nothing is pinned and nobody has preferences
// of their own; from then on rows point at the portal's users, and none of
// them keeps a user from being deleted.
func TestOwnersPinsAndPrefsMigration(t *testing.T) {
	const before = 14 // 0015 is the next
	ctx := context.Background()
	migs := migrationFiles(t)
	if len(migs) <= before || migs[before] != "0015_owners_pins_and_prefs.sql" {
		t.Fatalf("migration %d should be 0015_owners_pins_and_prefs.sql: %v", before+1, migs)
	}
	pool := scratchSchema(t)
	migrateTo(t, pool, before)
	exec := func(sql string, args ...any) error { _, err := pool.Exec(ctx, sql, args...); return err }
	must := func(sql string, args ...any) {
		t.Helper()
		if err := exec(sql, args...); err != nil {
			t.Fatalf("%s %v: %v", sql, args, err)
		}
	}
	alex, jordan := testdb.AddUser(t, pool, "Alex"), testdb.AddUser(t, pool, "Jordan")
	must(`INSERT INTO Item_Categories (Name) VALUES ('Gear')`)
	must(`INSERT INTO Items (Item_Category_ID, Name, Is_Container) VALUES (1, 'bag', true), (1, 'socks', false)`)
	must(`INSERT INTO Lists (Name) VALUES ('Trip'), ('Kit')`)
	if applied, err := db.Migrate(ctx, pool); err != nil || !reflect.DeepEqual(applied, migs[before:]) {
		t.Fatalf("Migrate applied %v, %v; want %v", applied, err, migs[before:])
	}

	owners := func() []string {
		t.Helper()
		return strings1(t, pool, `SELECT i.Name || ' ' || coalesce(u.Name, '-') FROM Items i LEFT JOIN Users u ON u.ID = i.Owner_ID ORDER BY i.ID`)
	}
	pins := func() []string {
		t.Helper()
		return strings1(t, pool, `SELECT u.Name || ' ' || l.Name FROM List_Pins p JOIN Users u ON u.ID = p.User_ID JOIN Lists l ON l.ID = p.List_ID ORDER BY u.Name, l.Name`)
	}
	prefs := func() []string {
		t.Helper()
		return strings1(t, pool, `SELECT u.Name || ' ' || p.Sticky_Headings::text FROM User_Prefs p JOIN Users u ON u.ID = p.User_ID ORDER BY u.Name`)
	}
	want := func(what string, got []string, want ...string) {
		t.Helper()
		if len(got) != len(want) || (len(want) > 0 && !reflect.DeepEqual(got, want)) {
			t.Fatalf("%s: %q, want %q", what, got, want)
		}
	}
	want("the owners after the migration", owners(), "bag -", "socks -")
	want("the pins after the migration", pins())
	want("the preferences after the migration", prefs())

	must(`UPDATE Items SET Owner_ID = $1 WHERE ID = 1`, alex)
	must(`UPDATE Items SET Owner_ID = $1 WHERE ID = 2`, jordan)
	must(`INSERT INTO List_Pins (User_ID, List_ID) VALUES ($1, 1), ($1, 2), ($2, 1)`, alex, jordan)
	must(`INSERT INTO User_Prefs (User_ID) VALUES ($1), ($2)`, alex, jordan)
	want("the default preferences", prefs(), "Alex true", "Jordan true")
	wantPgError(t, "an owner who is not there", exec(`UPDATE Items SET Owner_ID = 99 WHERE ID = 1`), foreignKeyViolation, "fk_items_owner_id")
	wantPgError(t, "a pin of a user who is not there", exec(`INSERT INTO List_Pins (User_ID, List_ID) VALUES (99, 1)`), foreignKeyViolation, "fk_list_pins_user_id")
	wantPgError(t, "a pin of a list that is not there", exec(`INSERT INTO List_Pins (User_ID, List_ID) VALUES ($1, 99)`, alex), foreignKeyViolation, "fk_list_pins_list_id")
	wantPgError(t, "a second pin of a list", exec(`INSERT INTO List_Pins (User_ID, List_ID) VALUES ($1, 1)`, alex), uniqueViolation, "pk_list_pins")

	// A list goes with its pins, a user with everything but their items.
	must(`DELETE FROM Lists WHERE ID = 1`)
	want("the pins after a list went", pins(), "Alex Kit")
	must(`DELETE FROM Users WHERE ID = $1`, alex)
	want("the owners after a user went", owners(), "bag -", "socks Jordan")
	want("the pins after a user went", pins())
	want("the preferences after a user went", prefs(), "Jordan true")
	if again, err := db.Migrate(ctx, pool); err != nil || len(again) != 0 {
		t.Errorf("a second Migrate applied %v, %v", again, err)
	}
}
