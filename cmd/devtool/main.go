// Command devtool prepares throwaway databases for development and the
// end-to-end tests. It is not part of the installed service.
//
//	go run ./cmd/devtool reset <database-url>   drop everything in the database and re-apply the migrations
//	go run ./cmd/devtool demo  <database-url>   load scripts/demo-data.sql (made-up users, a library and a few lists)
//
// A scratch database is laid out as the real one is: schema core with the
// portal's tables (the users), as Burrow's own migrations make it, and schema
// packrat with Packrat's. Here one role owns both, so the demo data can put
// its users straight into Core, which in production only the portal can.
//
// Both commands refuse to touch a database whose name does not end in _dev,
// _test or _e2e, so a slip of the hand cannot wipe the real lists.
package main

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lopezec007/burrow/core"

	"packrat/internal/db"
)

// The schemas of a scratch database, as the installed service has them.
const (
	coreSchema = "core"
	appSchema  = "packrat"
)

func main() {
	if len(os.Args) != 3 || (os.Args[1] != "reset" && os.Args[1] != "demo") {
		fmt.Fprintln(os.Stderr, "usage: devtool reset|demo <database-url>")
		os.Exit(2)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, "devtool:", err)
		os.Exit(1)
	}
}

// migrate brings both schemas up to date, creating them when missing: Core
// first, as the portal does it (its schema alone in the search path), then
// Packrat's over the pool given. It returns how many migrations it applied.
func migrate(ctx context.Context, dsn string, pool *pgxpool.Pool) (int, error) {
	for _, schema := range []string{coreSchema, appSchema} {
		if _, err := pool.Exec(ctx, "CREATE SCHEMA IF NOT EXISTS "+schema); err != nil {
			return 0, err
		}
	}
	corePool, err := db.Open(ctx, dsn, coreSchema)
	if err != nil {
		return 0, err
	}
	defer corePool.Close()
	inCore, err := core.Migrate(ctx, corePool)
	if err != nil {
		return 0, fmt.Errorf("the Core schema: %w", err)
	}
	own, err := db.Migrate(ctx, pool)
	if err != nil {
		return 0, err
	}
	return len(inCore) + len(own), nil
}

func run(cmd, dsn string) error {
	ctx := context.Background()
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return err
	}
	name := cfg.ConnConfig.Database
	if !strings.HasSuffix(name, "_dev") && !strings.HasSuffix(name, "_test") && !strings.HasSuffix(name, "_e2e") {
		return fmt.Errorf("refusing to touch database %q: its name must end in _dev, _test or _e2e", name)
	}
	pool, err := db.Open(ctx, dsn, db.SearchPath(appSchema))
	if err != nil {
		return err
	}
	defer pool.Close()

	switch cmd {
	case "reset":
		// public too: a scratch database from before 0.3 has the tables there.
		for _, schema := range []string{appSchema, coreSchema, "public"} {
			if _, err := pool.Exec(ctx, "DROP SCHEMA IF EXISTS "+schema+" CASCADE"); err != nil {
				return err
			}
		}
		if _, err := pool.Exec(ctx, "CREATE SCHEMA public"); err != nil {
			return err
		}
		applied, err := migrate(ctx, dsn, pool)
		if err != nil {
			return err
		}
		fmt.Printf("reset %s (%d migrations applied)\n", name, applied)
	case "demo":
		if _, err := migrate(ctx, dsn, pool); err != nil {
			return err
		}
		sql, err := os.ReadFile("scripts/demo-data.sql")
		if err != nil {
			return fmt.Errorf("%w (run from the repository root)", err)
		}
		conn, err := pool.Acquire(ctx)
		if err != nil {
			return err
		}
		defer conn.Release()
		if _, err := conn.Conn().PgConn().Exec(ctx, string(sql)).ReadAll(); err != nil {
			return fmt.Errorf("scripts/demo-data.sql: %w", err)
		}
		fmt.Printf("loaded demo data into %s\n", name)
	}
	return nil
}
