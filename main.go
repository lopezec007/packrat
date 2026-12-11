// Command packrat serves the Packrat packing-list web application.
//
// Usage:
//
//	packrat [-addr unix:/run/packrat/packrat.sock] [-db postgres:///burrow?host=/var/run/postgresql] [-schema packrat]
//	        [-backup-dir DIR] [-static DIR] [-dev-user NAME]
//	packrat -version
//
// The flags default to the environment variables PACKRAT_ADDR,
// PACKRAT_DATABASE_URL, PACKRAT_SCHEMA, PACKRAT_BACKUP_DIR,
// PACKRAT_STATIC_DIR and PACKRAT_DEV_USER.
//
// Packrat is an app behind the Burrow portal (github.com/lopezec007/burrow).
// The portal does the HTTPS and the logging in, and passes each request on
// over a unix socket, saying whom it is from; Packrat serves plain HTTP on
// that socket (-addr unix:...), which only the portal can reach, and has
// neither a certificate nor passwords of its own. Its pages and API are
// written relative, so they are the same under the portal's /packrat/ as at
// the root of a port of its own.
//
// Without a portal, for development and the end-to-end tests, -addr takes a
// TCP address and -dev-user the name of a user every request is then taken
// to be from (make run: -addr 127.0.0.1:8082 -dev-user Alex). On a TCP
// address without -dev-user the portal's headers are still believed, from
// anyone who can reach the port: the log says so.
//
// The data is in a schema of its own (-schema) of the database it shares
// with the portal, whose Core schema has the users. On start the schema is
// brought up to date from the migrations embedded in the binary
// (internal/db/migrations). A schema that already holds data is first dumped
// with pg_dump into the backup directory (-backup-dir, PACKRAT_BACKUP_DIR;
// default $STATE_DIRECTORY/backups under systemd, else ./backups); if the
// dump fails the schema is left alone and the service does not start.
// -backup-dir off migrates without a dump, for when a backup has been taken
// some other way.
package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/lopezec007/burrow/app"
	"github.com/lopezec007/burrow/core"
	"github.com/lopezec007/burrow/ui"
	"github.com/lopezec007/burrow/web"

	"packrat/internal/api"
	"packrat/internal/db"
	"packrat/internal/store"
)

//go:embed static
var staticFS embed.FS

// Version is the semantic version of this release and VersionDate the day it
// was cut. build is the git description, set via -ldflags "-X main.build=...".
const (
	Version     = "0.10.0"
	VersionDate = "2026-12-11"
)

var build = "dev"

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// defaultBackupDir is where pre-migration backups go when nothing says
// otherwise: under the state directory systemd gives the service
// (/var/lib/packrat), else ./backups.
func defaultBackupDir() string {
	if dir, _, _ := strings.Cut(os.Getenv("STATE_DIRECTORY"), ":"); dir != "" {
		return filepath.Join(dir, "backups")
	}
	return "backups"
}

// schemaRE is what a schema name may be: it goes into the search path as it is.
var schemaRE = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)

// devUser finds the Core user every request is to be taken as (-dev-user).
// A name that is no one's is an error that lists who there is.
func devUser(ctx context.Context, pool *pgxpool.Pool, name string) (core.User, error) {
	u, err := core.UserByName(ctx, pool, name)
	if !errors.Is(err, core.ErrNoUser) {
		return u, err
	}
	users, err := core.Users(ctx, pool)
	if err != nil {
		return core.User{}, err
	}
	if len(users) == 0 {
		return core.User{}, fmt.Errorf("there is no user %q: the Core schema has no users yet (make demo loads some)", name)
	}
	names := make([]string, len(users))
	for i, u := range users {
		names[i] = u.Name
	}
	return core.User{}, fmt.Errorf("there is no user %q; the users are: %s", name, strings.Join(names, ", "))
}

func main() {
	addr := flag.String("addr", envOr("PACKRAT_ADDR", "unix:/run/packrat/packrat.sock"), `listen address: "unix:PATH" for the socket the Burrow portal reaches Packrat on, or "host:port" (development)`)
	dsn := flag.String("db", envOr("PACKRAT_DATABASE_URL", "postgres:///burrow?host=/var/run/postgresql"), "PostgreSQL connection URL")
	schema := flag.String("schema", envOr("PACKRAT_SCHEMA", "packrat"), "the schema holding Packrat's tables (the portal's users are in schema core)")
	backupDir := flag.String("backup-dir", envOr("PACKRAT_BACKUP_DIR", defaultBackupDir()), `where the schema is dumped before a migration ("off" = migrate without a backup)`)
	staticDir := flag.String("static", envOr("PACKRAT_STATIC_DIR", ""), "serve the UI from this directory instead of the copy built into the binary (for development)")
	devName := flag.String("dev-user", envOr("PACKRAT_DEV_USER", ""), "take every request to be from this user (a name in the Core schema) instead of asking the portal's headers: development and tests only")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("packrat %s (%s, build %s)\n", Version, VersionDate, build)
		return
	}
	if !schemaRE.MatchString(*schema) {
		log.Fatalf("-schema (PACKRAT_SCHEMA) %q is not a schema name (lower-case letters, digits and _)", *schema)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, *dsn, db.SearchPath(*schema))
	if err != nil {
		log.Fatalf("connect to database: %v", err)
	}
	defer pool.Close()

	// A schema already in use is dumped to a file before it is changed;
	// without the dump there is no migration.
	applied, err := db.MigrateWith(ctx, pool, func(ctx context.Context, current, target int) error {
		if *backupDir == "off" {
			log.Printf("migrating the schema from version %d to %d WITHOUT a backup (the backup directory is \"off\")", current, target)
			return nil
		}
		log.Printf("schema version %d is behind this build's %d: backing the schema up before migrating", current, target)
		path, err := db.Backup(ctx, *dsn, *backupDir, *schema, current)
		if err != nil {
			return fmt.Errorf("backup before migration failed, so nothing was changed: %w (fix this, or set PACKRAT_BACKUP_DIR=off to migrate without a backup)", err)
		}
		log.Printf("schema %s backed up to %s (restore with pg_restore; see README)", *schema, path)
		return nil
	})
	if err != nil {
		log.Fatalf("migrate database: %v", err)
	}
	for _, name := range applied {
		log.Printf("applied schema migration %s", name)
	}

	var dev core.User
	if *devName != "" {
		if dev, err = devUser(ctx, pool, *devName); err != nil {
			log.Fatalf("-dev-user (PACKRAT_DEV_USER): %v", err)
		}
	}

	// The UI: Packrat's own files, with the front end it shares with the
	// portal and the other apps under _ui/.
	var static fs.FS
	if *staticDir != "" {
		static = os.DirFS(*staticDir)
		log.Printf("serving the UI from %s", *staticDir)
	} else if static, err = fs.Sub(staticFS, "static"); err != nil {
		log.Fatal(err)
	}
	static = web.Mount(static, map[string]fs.FS{"_ui": ui.FS})

	srv := &api.Server{
		St:      store.New(pool),
		Info:    api.Info{Version: Version, Date: VersionDate, Build: build},
		DevUser: dev.ID,
	}
	mux := http.NewServeMux()
	mux.Handle("/api/", web.Gzip(srv.Handler()))
	mux.Handle("/", web.Static(static, *staticDir != ""))

	ln, err := app.Listen(*addr)
	if err != nil {
		log.Fatal(err)
	}
	switch {
	case dev.ID != 0:
		log.Printf("WARNING: -dev-user: every request is taken to be from %s, with no login at all (development and tests only)", dev.Name)
	case !app.IsUnix(ln):
		log.Printf("WARNING: listening on a TCP address without -dev-user: whatever can reach %s can claim to be any user. Behind the Burrow portal Packrat listens on a unix socket (PACKRAT_ADDR=unix:/run/packrat/packrat.sock)", ln.Addr())
	}

	log.Printf("packrat %s (%s) listening on %s (schema %s)", Version, build, *addr, *schema)
	if err := app.Serve(ctx, ln, app.SecurityHeaders(mux)); err != nil {
		log.Fatal(err)
	}
}
