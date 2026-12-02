// Package testdb gives tests a migrated, empty (but for the seeded statuses) Packrat database.
//
// Tests need a PostgreSQL server: set PACKRAT_TEST_DATABASE_URL to a
// database the tests may create schemas in (they skip when it is unset), e.g.
//
//	PACKRAT_TEST_DATABASE_URL=postgres:///packrat_test?host=/var/run/postgresql go test ./...
//
// Every call to New works in its own throwaway pair of schemas, dropped when
// the test ends, so tests can run in parallel against one database: one
// holds Packrat's tables and the other the portal's Core schema (Users),
// with the search path Packrat has in production under other names (Burrow's
// testdb package sets them up).
package testdb

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	burrow "github.com/lopezec007/burrow/testdb"

	"packrat/internal/db"
	"packrat/internal/store"
)

// EnvVar names the environment variable holding the test database's URL.
const EnvVar = "PACKRAT_TEST_DATABASE_URL"

// New returns a store over a fresh schema with all migrations applied.
func New(t testing.TB) *store.Store {
	t.Helper()
	return store.New(NewPool(t))
}

// EmptyPool is NewPool before Packrat's migrations: the Core schema is
// there, Packrat's own is empty (for tests of the migrations themselves).
func EmptyPool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	return burrow.New(t, burrow.Options{EnvVar: EnvVar, App: db.Options("").App})
}

// NewPool is New without the store wrapper.
func NewPool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	pool := EmptyPool(t)
	if _, err := db.Migrate(context.Background(), pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return pool
}

// URL is the test database's URL (the test is skipped when it is not set).
func URL(t testing.TB) string {
	t.Helper()
	return burrow.URL(t, burrow.Options{EnvVar: EnvVar})
}

// AddUser adds a user to the Core schema (a person, as the portal would)
// and returns their id.
func AddUser(t testing.TB, pool *pgxpool.Pool, name string) int64 {
	t.Helper()
	return burrow.AddUser(t, pool, name)
}
