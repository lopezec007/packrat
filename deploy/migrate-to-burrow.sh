#!/usr/bin/env bash
# Move a Packrat 0.2 installation behind Burrow (Packrat 0.3).
#
# Packrat 0.2 had a database of its own ("packrat", tables in "public") and
# served plain HTTP itself on a port, to anyone who could reach it. From 0.3
# its tables are a schema of Burrow's database, and the portal does the
# HTTPS and the logging in. Packrat never had users of its own, so there is
# nobody to carry over: whoever can log in to Burrow can use it.
#
# deploy/install.sh runs this once, when it finds a 0.2 installation; it can
# also be run by hand, as root. It does whatever of the following is still
# to do, and nothing when there is nothing left:
#
#   The database (with the service stopped)
#     1. dumps the old database to /var/lib/packrat/backups/
#        packrat-pre-burrow-<UTC time>.dump. The old database itself is
#        never changed: it is the way back.
#     2. copies it, renames the copy's "public" schema to "packrat", and
#        moves that schema into database "burrow", owned by role "packrat";
#        checks that every table arrived with all its rows; drops the copy.
#     If anything fails, the schema in "burrow" is emptied again, the old
#     service is started as it was, and nothing has changed. The script says
#     which of these it did, and what is left to do by hand if one could not
#     be done.
#
#   The configuration
#     3. writes a new /etc/packrat/packrat.env (the old one is kept as
#        packrat.env.pre-burrow, readable by root only), carrying over the
#        backup directory (PACKRAT_NO_BACKUP=1 becomes
#        PACKRAT_BACKUP_DIR=off). The listening address and the database URL
#        are not carried: they are the portal's business now.
#
# Usage (as root):
#   deploy/migrate-to-burrow.sh            # do what is still to do
#   deploy/migrate-to-burrow.sh --check    # exit 0 if there is something to do (and say what), 1 if not
#
# Going back to 0.2 afterwards: install the 0.2 binary and unit again
# (sudo deploy/install.sh from a v0.2.0 checkout) and put
# packrat.env.pre-burrow back as packrat.env. The old database is as it was
# at the moment of the move.
#
# Testing the database part without root (never needed in normal use):
#   MIGRATE_LEGACY_DB=... MIGRATE_TARGET_DB=... MIGRATE_ROLE=$USER MIGRATE_BACKUP_DIR=... \
#       deploy/migrate-to-burrow.sh --database-only
# runs steps 1 and 2 as the current PostgreSQL user between two scratch
# databases (the target having an empty schema to fill).
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_DIR="$REPO_DIR/deploy"

SVC_USER=packrat
UNIT=packrat.service
ENV_DIR=/etc/packrat
ENV_DST=$ENV_DIR/packrat.env
ENV_OLD=$ENV_DIR/packrat.env.pre-burrow
BIN=/usr/local/bin/packrat

LEGACY_DB=${MIGRATE_LEGACY_DB:-packrat}         # the 0.2 database
TARGET_DB=${MIGRATE_TARGET_DB:-burrow}          # Burrow's
SCHEMA=${MIGRATE_SCHEMA:-packrat}               # Packrat's schema in it
ROLE=${MIGRATE_ROLE:-packrat}                   # who owns Packrat's schema
BACKUP_DIR=${MIGRATE_BACKUP_DIR:-/var/lib/packrat/backups}
SCRATCH_DB=${LEGACY_DB}_burrow_move             # the copy that is renamed; dropped afterwards

MODE=all
case "${1:-}" in
    "") ;;
    --check) MODE=check ;;
    --database-only) MODE=database ;;
    *) echo "usage: $0 [--check]" >&2; exit 2 ;;
esac

log()  { echo "==> $*"; }
warn() { echo "migrate-to-burrow.sh: warning: $*" >&2; }
die()  { echo "migrate-to-burrow.sh: $*" >&2; exit 1; }

# These names are written into SQL as they are: plain identifiers only.
for name in "$LEGACY_DB" "$TARGET_DB" "$SCHEMA" "$ROLE"; do
    [[ "$name" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "'$name' is not a plain lower-case database, schema or role name"
done

# PostgreSQL's tools as its superuser (as the current user when not root: the
# unprivileged test).
as_pg() { if [[ $EUID -eq 0 ]]; then runuser -u postgres -- "$@"; else "$@"; fi; }
q() { as_pg env PGOPTIONS='-c client_min_messages=warning' psql -X -v ON_ERROR_STOP=1 -tA "$@"; }

# env_get FILE KEY: the last uncommented KEY= line's value, quotes removed.
env_get() {
    [[ -f "$1" ]] || return 0
    grep -E "^[[:space:]]*$2=" "$1" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'"'" || true
}

# ---------------------------------------------------------------- what is there to do

pg_reachable() { command -v psql >/dev/null && q -d postgres -c 'SELECT 1' >/dev/null 2>&1; }

# The 0.2 database is there (a database of that name with Packrat's
# migration table in "public") and Packrat's schema in Burrow's database has
# not been filled yet.
need_database() {
    pg_reachable || return 1
    [[ $(q -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$LEGACY_DB'") == 1 ]] || return 1
    [[ $(q -d "$LEGACY_DB" -c "SELECT to_regclass('public.schema_migrations') IS NOT NULL AND to_regclass('public.list_contents') IS NOT NULL") == t ]] || return 1
    [[ $(q -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$TARGET_DB'") == 1 ]] || return 0
    [[ $(q -d "$TARGET_DB" -c "SELECT to_regclass('$SCHEMA.schema_migrations') IS NULL") == t ]]
}

# The environment file still has what only 0.2 understood: a TCP address to
# listen on, the switch that turned the backup off, or its own database.
need_env() {
    [[ -f "$ENV_DST" ]] || return 1
    local addr db
    grep -qE '^[[:space:]]*PACKRAT_NO_BACKUP=' "$ENV_DST" && return 0
    addr=$(env_get "$ENV_DST" PACKRAT_ADDR)
    [[ -z "$addr" || "$addr" == unix:* ]] || return 0
    db=$(env_get "$ENV_DST" PACKRAT_DATABASE_URL)
    # ...///packrat or ...///packrat?host=...: the database name, not a user or host of that name.
    if [[ "$LEGACY_DB" != "$TARGET_DB" && "$db" =~ /$LEGACY_DB(\?|$) ]]; then return 0; fi
    # A database somewhere else: not 0.3's either (see remote_database).
    if remote_database; then return 0; fi
    return 1
}

# Packrat 0.2 could be pointed at a database on another machine. That one is
# not this script's to move (it cannot be copied from here as PostgreSQL's
# superuser), and carrying on would start 0.3 on an empty schema. (Only
# while the installed binary is still 0.2's: what 0.3's own configuration
# says about its database is not this script's business.)
remote_database() {
    local db version
    db=$(env_get "$ENV_DST" PACKRAT_DATABASE_URL)
    [[ -n "$db" && "$db" != *"host=/var/run/postgresql"* && "$db" != *"host=%2Fvar%2Frun%2Fpostgresql"* ]] || return 1
    version=$("$BIN" -version 2>/dev/null || true)
    [[ "$version" =~ ^packrat\ 0\.[012]\. ]]
}

if [[ $MODE == check ]]; then
    found=1
    if need_database; then echo "to move: the Packrat 0.2 database \"$LEGACY_DB\" (into schema $SCHEMA of database $TARGET_DB)"; found=0; fi
    if need_env; then echo "to convert: $ENV_DST (it has Packrat 0.2's listening, backup or database settings)"; found=0; fi
    exit $found
fi

if [[ $MODE == all ]]; then
    [[ $EUID -eq 0 ]] || die "must be run as root (try: sudo $0)"
fi

# ---------------------------------------------------------------- the database

WORK=""
was_active=0   # 1 when this script stopped the running 0.2 service
moving=0       # 1 while Packrat's schema in the target database may be half filled
db_started=0   # 1 once the move of the database has begun ...
db_done=0      # ... and 1 once it is complete (every table arrived with its rows)
config_started=0   # 1 once the configuration (the environment file) is being converted

# Every way out of this script goes through here. Whatever went wrong, what
# is said last is true of the machine as it is left.
cleanup() {
    local rc=$?
    trap - EXIT
    set +e
    if [[ $rc -ne 0 && $db_started == 1 && $db_done == 0 ]]; then
        # The move did not complete. The old database was never written to;
        # put back what was touched: the target schema, the copy, the service.
        local undone=1
        echo "migrate-to-burrow.sh: the move of the database did not complete; undoing it" >&2
        if [[ $moving == 1 ]]; then
            # Packrat's schema back to empty, as the installer made it.
            if ! q -d "$TARGET_DB" -c "DROP SCHEMA IF EXISTS $SCHEMA CASCADE" -c "CREATE SCHEMA $SCHEMA AUTHORIZATION $ROLE" >/dev/null 2>&1; then
                undone=0
                echo "migrate-to-burrow.sh: could not empty schema $SCHEMA in database $TARGET_DB again. Before running the installer again, do it by hand:" >&2
                echo "    sudo -u postgres psql $TARGET_DB -c 'DROP SCHEMA $SCHEMA CASCADE' -c 'CREATE SCHEMA $SCHEMA AUTHORIZATION $ROLE'" >&2
            fi
        fi
        q -d postgres -c "DROP DATABASE IF EXISTS $SCRATCH_DB" >/dev/null 2>&1 \
            || echo "migrate-to-burrow.sh: could not drop the scratch copy $SCRATCH_DB (sudo -u postgres dropdb $SCRATCH_DB)" >&2
        if [[ $undone == 1 ]]; then
            echo "migrate-to-burrow.sh: nothing has been moved: database \"$LEGACY_DB\" is as it was, and Burrow's has none of it" >&2
        else
            echo "migrate-to-burrow.sh: database \"$LEGACY_DB\" is as it was" >&2
        fi
        if [[ $was_active == 1 ]]; then
            if systemctl start "$UNIT"; then
                echo "migrate-to-burrow.sh: $UNIT (0.2) has been started again and serves as before" >&2
            else
                echo "migrate-to-burrow.sh: $UNIT (0.2) was stopped for the move and could NOT be started again: systemctl start $UNIT; journalctl -u $UNIT" >&2
            fi
        fi
    elif [[ $rc -ne 0 && $db_done == 1 ]]; then
        # The data is over; the configuration is not (all of it). Starting
        # 0.2 again now would let people enter into a database that is no
        # longer the one in use.
        echo "migrate-to-burrow.sh: the database HAS been moved into Burrow's, but converting the configuration did not finish." >&2
        echo "    $UNIT is not running, and is deliberately left stopped: what 0.2 would write now would be left behind." >&2
        echo "    Fix what the message above says and run deploy/install.sh again: it carries on from here." >&2
    elif [[ $rc -ne 0 && $config_started == 1 ]]; then
        echo "migrate-to-burrow.sh: converting Packrat 0.2's configuration did not finish (the database was not touched by this run)." >&2
        echo "    Fix what the message above says and run deploy/install.sh again: it carries on from here." >&2
    fi
    [[ -z "$WORK" ]] || rm -rf "$WORK"
    exit $rc
}
trap cleanup EXIT

# table_counts DB SCHEMA: "table|rows" for every table of the schema, in name order.
table_counts() {
    q -d "$1" -v schema="$2" -f - <<'SQL'
SELECT c.relname,
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = :'schema' AND c.relkind = 'r'
 ORDER BY c.relname COLLATE "C";
SQL
}

migrate_database() {
    local ts dump before after

    command -v pg_dump >/dev/null && command -v pg_restore >/dev/null || die "pg_dump / pg_restore not found (apt install postgresql-client)"
    [[ $(q -d postgres -c "SELECT 1 FROM pg_database WHERE datname = '$TARGET_DB'") == 1 ]] \
        || die "database $TARGET_DB does not exist: install Burrow first"
    [[ $(q -d "$TARGET_DB" -c "SELECT 1 FROM pg_namespace WHERE nspname = '$SCHEMA'") == 1 ]] \
        || die "schema $SCHEMA does not exist in database $TARGET_DB (deploy/install.sh creates it before calling this)"
    [[ $(q -d "$TARGET_DB" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '$SCHEMA'") == 0 ]] \
        || die "schema $SCHEMA in database $TARGET_DB is not empty, but has no Schema_Migrations: a move that was interrupted? Empty it (DROP SCHEMA $SCHEMA CASCADE; CREATE SCHEMA $SCHEMA AUTHORIZATION $ROLE) and run this again"
    [[ $(q -d postgres -c "SELECT 1 FROM pg_roles WHERE rolname = '$ROLE'") == 1 ]] || die "database role $ROLE does not exist"

    log "moving the Packrat 0.2 database \"$LEGACY_DB\" into schema $SCHEMA of database $TARGET_DB"

    # Scratch space: root's own, and inside it a place PostgreSQL's user can
    # read and write (what it dumps for the move, and reads back).
    WORK=$(mktemp -d)
    # mktemp makes it root's alone, and PostgreSQL's user has to pass through
    # it to reach its own directory: passing through is all anyone else may
    # do (no listing, and root's files in it are root's alone).
    chmod 0711 "$WORK"
    mkdir -m 0700 "$WORK/pg"
    if [[ $EUID -eq 0 ]]; then chown postgres "$WORK/pg"; fi

    # Where the way back is kept. The directory is the service user's, so
    # nothing in it is trusted: it is not followed if it is a link, and the
    # dump is made elsewhere and only then put there.
    [[ ! -L "$BACKUP_DIR" && ! -L "$(dirname "$BACKUP_DIR")" ]] || die "$BACKUP_DIR (or the directory it is in) is a symbolic link; refusing to write the dump through it"
    if [[ $EUID -eq 0 ]]; then
        [[ -d "$(dirname "$BACKUP_DIR")" ]] || install -d -m 0700 -o "$SVC_USER" -g "$SVC_USER" "$(dirname "$BACKUP_DIR")"
        [[ -d "$BACKUP_DIR" ]] || install -d -m 0700 -o "$SVC_USER" -g "$SVC_USER" "$BACKUP_DIR"
    else
        mkdir -p "$BACKUP_DIR"
    fi
    ts=$(date -u +%Y%m%dT%H%M%SZ)
    dump=$BACKUP_DIR/packrat-pre-burrow-$ts.dump
    [[ ! -e "$dump" && ! -L "$dump" ]] || die "$dump already exists; refusing to replace it"

    db_started=1
    if [[ $EUID -eq 0 ]] && systemctl is-active --quiet "$UNIT"; then
        was_active=1
        log "stopping $UNIT (0.2); if the move does not complete it is started again"
        systemctl stop "$UNIT"
    fi

    # --- 1. the way back --------------------------------------------------------
    log "dumping database \"$LEGACY_DB\" to $dump"
    (umask 077; as_pg pg_dump -Fc -d "$LEGACY_DB" >"$WORK/pre-burrow.dump") || die "pg_dump of \"$LEGACY_DB\" failed"
    # Read it back: a dump that cannot be listed is no backup.
    pg_restore -l "$WORK/pre-burrow.dump" >/dev/null || die "the dump of \"$LEGACY_DB\" cannot be read back"
    if [[ $EUID -eq 0 ]]; then
        install -T -m 0600 -o "$SVC_USER" -g "$SVC_USER" "$WORK/pre-burrow.dump" "$dump"
    else
        install -T -m 0600 "$WORK/pre-burrow.dump" "$dump"
    fi
    rm -f "$WORK/pre-burrow.dump"

    # --- 2. the tables, under their new schema ------------------------------------
    # Renaming "public" has to happen somewhere other than the old database
    # (which stays as it is) and before the tables arrive in Burrow's (whose
    # own "public" is not ours to rename): in a copy.
    q -d postgres -c "DROP DATABASE IF EXISTS $SCRATCH_DB" >/dev/null
    log "copying \"$LEGACY_DB\" to rename its schema"
    q -d postgres -c "CREATE DATABASE $SCRATCH_DB TEMPLATE $LEGACY_DB" >/dev/null \
        || die "could not copy database \"$LEGACY_DB\": something is still connected to it (a psql session? close it and run the installer again)"
    moving=1
    q -d "$SCRATCH_DB" -c "ALTER SCHEMA public RENAME TO $SCHEMA" >/dev/null
    as_pg pg_dump -Fc --no-owner --no-privileges -n "$SCHEMA" -d "$SCRATCH_DB" -f "$WORK/pg/move.dump"
    # Everything but the schema itself, which is already there (empty, the
    # installer made it, owned by the service's role).
    as_pg pg_restore -l "$WORK/pg/move.dump" \
        | grep -vE "^[0-9]+; [0-9]+ [0-9]+ (SCHEMA - $SCHEMA|COMMENT - SCHEMA $SCHEMA) " \
        | as_pg tee "$WORK/pg/move.list" >/dev/null
    log "restoring into database $TARGET_DB, schema $SCHEMA (owner $ROLE)"
    as_pg pg_restore -d "$TARGET_DB" --no-owner --no-privileges --role="$ROLE" \
        --single-transaction --exit-on-error -L "$WORK/pg/move.list" "$WORK/pg/move.dump" \
        || die "restoring into database $TARGET_DB failed"

    # Every table, with every row. The tables' names never leave SQL: each
    # database counts its own (format's %I quotes them) and the two lists,
    # "table|rows" a line, have to be the same.
    before=$(table_counts "$LEGACY_DB" public)
    after=$(table_counts "$TARGET_DB" "$SCHEMA")
    [[ -n "$before" ]] || die "database \"$LEGACY_DB\" has no tables"
    if [[ "$before" != "$after" ]]; then
        echo "migrate-to-burrow.sh: tables and their rows, in \"$LEGACY_DB\" (<) and as they arrived in $TARGET_DB.$SCHEMA (>):" >&2
        diff <(printf '%s\n' "$before") <(printf '%s\n' "$after") >&2 || true
        die "not everything arrived in database $TARGET_DB"
    fi
    log "all $(wc -l <<<"$before") tables arrived with their rows"
    q -d postgres -c "DROP DATABASE $SCRATCH_DB" >/dev/null

    moving=0
    db_done=1
    log "the database is moved. \"$LEGACY_DB\" is untouched and no longer used; once all is well it can go:"
    echo "        sudo -u postgres dropdb $LEGACY_DB      (a dump of it: $dump)"
}

# ---------------------------------------------------------------- the configuration

migrate_env() {
    local backup no_backup keep
    backup=$(env_get "$ENV_DST" PACKRAT_BACKUP_DIR)
    no_backup=$(env_get "$ENV_DST" PACKRAT_NO_BACKUP)
    # 0.2 had a switch for "no dump before a schema upgrade"; 0.3 says it
    # with the directory's name.
    [[ -z "$no_backup" ]] || backup=off

    keep=$ENV_OLD
    [[ ! -e "$keep" ]] || keep=$ENV_OLD.$(date -u +%Y%m%dT%H%M%SZ)
    log "converting $ENV_DST (the old one is kept as $keep)"
    # The new file is made whole beside the old one, the old one copied
    # aside, and only then replaced: stopped anywhere before that last step,
    # the old file is still what is there, and a second run starts over.
    install -m 0640 -o root -g "$SVC_USER" "$DEPLOY_DIR/packrat.env.example" "$ENV_DST.new"
    if [[ -n "$backup" ]]; then
        {
            echo
            echo "# Carried over from Packrat 0.2 ($(basename "$keep")) by deploy/migrate-to-burrow.sh."
            echo "PACKRAT_BACKUP_DIR=$backup"
        } >>"$ENV_DST.new"
    fi
    install -m 0600 -o root -g root "$ENV_DST" "$keep"   # root only: it may hold a database password
    install -m 0644 "$DEPLOY_DIR/packrat.env.example" "$ENV_DST.example"
    mv -f "$ENV_DST.new" "$ENV_DST"
}

# ---------------------------------------------------------------- do it

did=0

if [[ $MODE == database ]]; then
    need_database || die "nothing to move: no 0.2 database \"$LEGACY_DB\", or schema $SCHEMA in database $TARGET_DB is already filled"
    migrate_database
    exit 0
fi

pg_reachable || die "cannot connect to PostgreSQL as the postgres user"
if remote_database && ! need_database; then
    die "Packrat 0.2 here keeps its data in a database that is not on this machine's socket (PACKRAT_DATABASE_URL in $ENV_DST).
    Only a local database \"$LEGACY_DB\" can be moved. Restore a dump of that one here first, then run the installer again:
        sudo -u postgres createdb -O $ROLE $LEGACY_DB && sudo -u postgres pg_restore --no-owner --role=$ROLE -d $LEGACY_DB packrat.dump
    Nothing has been changed; Packrat 0.2 is running as before."
fi
if need_database; then migrate_database; did=1; fi
if need_env; then config_started=1; migrate_env; did=1; fi

if [[ $did == 0 ]]; then
    echo "Nothing to migrate: this is not a Packrat 0.2 installation (any more)."
    exit 0
fi

echo
echo "Packrat's move behind Burrow is prepared; deploy/install.sh now installs and starts 0.3. Afterwards:"
echo "  - Packrat is at https://<the portal's name>/packrat/ and on the portal's launcher. It no longer"
echo "    listens on a port of its own (a firewall rule that opened 8082 can go; old bookmarks to"
echo "    http://<server>:8082/ need the new address)."
echo "  - It now takes a login: everyone who has a Burrow user sees the same lists as before."
echo "  - What a browser remembered per list (closed containers, the sort order) starts afresh at the new address."
