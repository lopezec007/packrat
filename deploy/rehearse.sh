#!/usr/bin/env bash
# Rehearsal of Packrat's move behind Burrow: everything deploy/ does to a
# machine that runs Packrat 0.2, done as root in a throwaway namespace
# (burrow's deploy/rehearse/rehearse.sh: scratch /etc, /usr/local, /var/lib
# and /run, a PostgreSQL of its own, stand-ins for systemd and apt), with a
# check after each step. Nothing of this machine is touched.
#
# Usage:
#   deploy/rehearse.sh                 # every variant, one after the other
#   deploy/rehearse.sh default         # 0.2 as its installer leaves it (nothing set in packrat.env)
#   deploy/rehearse.sh configured      # 0.2 with a port and PACKRAT_NO_BACKUP set in packrat.env
#   deploy/rehearse.sh from-0.1        # 0.1, whose schema is two versions behind: once moved, the
#                                      # new service dumps its schema and upgrades it, as itself
#   make rehearse                      # the same as the first
#
# Needs the burrow checkout beside this one (../burrow, or BURROW_REPO) and
# the tags v0.2.0 and v0.1.0 in this repository. The binaries (the old
# Packrat from `git archive <tag>`, this working tree, the portal) are built once, outside,
# into a scratch directory, and handed to the installers: nothing is built
# into either checkout's dist/. REHEARSE_BUILD_DIR keeps that directory (and
# reuses the old releases and the portal already built in it);
# REHEARSE_HARNESS is another copy of burrow's deploy/rehearse/rehearse.sh.
#
# What it does, in the namespace:
#   1. the old Packrat with its own installer (database "packrat", plain HTTP on
#      a port), the demo data, a list made through its API, and two storage
#      locations for migration 0005 to make items of: one that no item uses,
#      and one that an item already has the name of (in other letters);
#   2. Burrow with its installer (the port chosen beforehand, no port 80),
#      and the first user, through the portal's API;
#   3. deploy/install.sh of this working tree: the move. Then: every table
#      with every row, the schema upgraded (the storage locations made items,
#      each item stored where it was: checked through the API), the old
#      database untouched, Packrat answering through the portal to a session
#      and to nobody else, the old port closed;
#   4. both installers a second time: nothing moves, nothing is lost;
#   5. the way back, as the README has it: deploy/uninstall.sh, the old
#      packrat.env put back, the 0.2 installer; 0.2 serves what it had;
#   6. forward again (deploy/install.sh): nothing is moved a second time;
#   7. deploy/uninstall.sh --purge: not confirmed, then done.
#
# Each check prints "ok" or "FAIL"; the exit status is the number of
# failures. Ports, all on 127.0.0.1: 28444 the portal, 28110 and 28111 the
# old Packrat (REHEARSE_PORTAL_PORT, REHEARSE_OLD_PORT change them).
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
BURROW_REPO=$(cd "${BURROW_REPO:-$REPO/../burrow}" 2>/dev/null && pwd) \
    || { echo "rehearse.sh: no burrow checkout beside this one (set BURROW_REPO)" >&2; exit 2; }

if [[ -z "${REHEARSAL:-}" ]]; then
    # ------------------------------------------------------------ outside
    HARNESS=${REHEARSE_HARNESS:-$BURROW_REPO/deploy/rehearse/rehearse.sh}
    [[ -x "$HARNESS" ]] || { echo "rehearse.sh: no rehearsal harness at $HARNESS (burrow's deploy/rehearse/rehearse.sh)" >&2; exit 2; }
    go=$(command -v go || echo /usr/local/go/bin/go)
    if [[ -n "${REHEARSE_BUILD_DIR:-}" ]]; then
        out=$REHEARSE_BUILD_DIR; mkdir -p "$out"
    else
        out=$(mktemp -d); trap 'rm -rf "${out:?}"' EXIT
    fi
    chmod 0755 "$out"
    echo "### building into $out: Packrat 0.2 and 0.1, this working tree, the portal"
    for tag in v0.2.0 v0.1.0; do
        [[ ! -x "$out/packrat-$tag" ]] || continue
        rm -rf "${out:?}/${tag:?}" && mkdir -p "$out/$tag"
        git -C "$REPO" archive "$tag" | tar -x -C "$out/$tag" || exit 1
        (cd "$out/$tag" && GOWORK=off CGO_ENABLED=0 "$go" build -ldflags "-X main.build=$tag" -o "$out/packrat-$tag" .) || exit 1
        # The one change to the old release: its unit's default port (8082 on
        # every address) becomes one of the rehearsal's own, on 127.0.0.1.
        # Its installer and everything else are as released.
        sed -i 's|^Environment=PACKRAT_ADDR=.*|Environment=PACKRAT_ADDR=127.0.0.1:'"${REHEARSE_OLD_PORT:-28110}"'|' "$out/$tag/deploy/packrat.service"
    done
    (cd "$REPO" && CGO_ENABLED=0 "$go" build -ldflags "-X main.build=rehearsal" -o "$out/packrat" .) || exit 1
    [[ -x "$out/burrow" ]] || (cd "$BURROW_REPO" && CGO_ENABLED=0 "$go" build -ldflags "-X main.build=rehearsal" -o "$out/burrow" .) || exit 1
    fails=0
    for variant in "${@:-default configured from-0.1}"; do
        for v in $variant; do
            echo; echo "======================================================== variant: $v"
            "$HARNESS" "${BASH_SOURCE[0]}" "$v" "$out"; rc=$?
            echo "======================================================== variant $v: $([[ $rc == 0 ]] && echo "all checks passed" || echo "FAILED ($rc)")"
            fails=$((fails + rc))
        done
    done
    exit $((fails > 250 ? 250 : fails))
fi

# ---------------------------------------------------------------- inside
VARIANT=${1:?rehearse.sh: the variant (default, configured or from-0.1)}
OUT=${2:?rehearse.sh: the directory with the binaries}
OV=0.2.0                     # the release that is moved
OLD_PORT=${REHEARSE_OLD_PORT:-28110}
case $VARIANT in
    default) ;;
    configured) OLD_PORT=$((OLD_PORT + 1)) ;;
    from-0.1) OV=0.1.0 ;;
    *) echo "rehearse.sh: unknown variant '$VARIANT' (default, configured or from-0.1)" >&2; exit 2 ;;
esac
OLD=$OUT/v$OV                # its tree
OLD_BIN=$OUT/packrat-v$OV
NEW_BIN=$OUT/packrat
NV=$(sed -n 's/^\tVersion *= *"\(.*\)"$/\1/p' "$REPO/main.go")   # the release moved in: this working tree's
NS=$(ls "$REPO"/internal/db/migrations/*.sql | wc -l)              # and its schema version
BURROW_BIN=$OUT/burrow
PORT=${REHEARSE_PORTAL_PORT:-28444}
P=https://127.0.0.1:$PORT
O=http://127.0.0.1:$OLD_PORT
JAR=$(mktemp)
LOG=$(mktemp)
PASSWORD='rehearsal-password'
ENVF=/etc/packrat/packrat.env
FAILS=0

step() { echo; echo "################ $*"; }
# ck LABEL CMD...: the command must succeed.
ck() {
    local label=$1 out; shift
    if out=$("$@" 2>&1); then echo "ok    $label"; else echo "FAIL  $label${out:+: $(tail -n 3 <<<"$out")}"; FAILS=$((FAILS + 1)); fi
}
# is LABEL GOT WANT
is() { if [[ "$2" == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1: got '$(head -c 300 <<<"$2")', wanted '$(head -c 300 <<<"$3")'"; FAILS=$((FAILS + 1)); fi; }
# has LABEL TEXT PATTERN (grep -E)
has() { if grep -Eq -- "$3" <<<"$2"; then echo "ok    $1"; else echo "FAIL  $1: no '$3' in: $(tail -n 3 <<<"$2")"; FAILS=$((FAILS + 1)); fi; }
# hasnt LABEL TEXT PATTERN
hasnt() { if grep -Eq -- "$3" <<<"$2"; then echo "FAIL  $1: '$3' in: $(grep -E -- "$3" <<<"$2" | head -n 3)"; FAILS=$((FAILS + 1)); else echo "ok    $1"; fi; }
pg() { runuser -u postgres -- psql -XtA "$@"; }
J() { python3 -c 'import sys, json; d = json.load(sys.stdin); print(eval(sys.argv[1]))' "$1" 2>/dev/null; }
api() { # api METHOD PATH [JSON]: as the logged-in browser
    local method=$1 path=$2 body=${3:-}
    curl -sk -b "$JAR" -c "$JAR" -X "$method" "$P$path" -H "Origin: $P" \
        ${body:+-H 'Content-Type: application/json' -d "$body"}
}
code() { curl -sk -o /dev/null -w '%{http_code}' "$@"; }
mode() { stat -c '%U:%G %a' "$1" 2>/dev/null; }
wait_for() { local _; for _ in $(seq 60); do curl -sk -m 2 "$1" >/dev/null && return 0; sleep 0.25; done; return 1; }
# The old port answers nothing: the connection is refused (curl's exit status 7).
closed() { curl -s -m 2 -o /dev/null "$O/api/version"; [[ $? == 7 ]]; }
# counts DB SCHEMA: "table|rows" for every table of the schema, in name order.
counts() {
    pg -d "$1" -v schema="$2" -f - <<'SQL'
SELECT c.relname,
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = :'schema' AND c.relkind = 'r'
 ORDER BY c.relname COLLATE "C";
SQL
}
# Everything in the old database, as text: any change to it changes this.
# (Without owners: the purge at the end hands the database to postgres.
# Without pg_dump's \restrict lines, which carry a random key.)
old_db_sum() { runuser -u postgres -- pg_dump --no-owner --no-privileges -d packrat | grep -v '^\\\(un\)\?restrict ' | sha256sum | cut -d' ' -f1; }
# Packrat is on the launcher and answers (the portal looks again by itself).
on_launcher() {
    local up="" _
    for _ in $(seq 40); do up=$(api GET /api/session | J "[a['up'] for a in d['apps'] if a['name'] == 'packrat']"); [[ $up == "[True]" ]] && break; sleep 0.3; done
    echo "$up"
}
# What both releases say about the same data, for comparing the two: the
# fields the old release has that this one still has, one by one (later
# releases added fields, and took is_template away: since migration 0011 a
# template is a list in the category "Template"). From 0.2 that includes the
# compartments and the status counts; 0.1 knew no compartments and no ranks,
# so from it only what it had is compared. The library changed in 0.4 (the
# storage locations became items: migration 0005), so n_ref compares the
# statuses, and storage_check the rest.
if [[ $OV == 0.2.0 ]]; then
    n_lists() { J "[(l['id'], l['name'], l['rows'], l['status_counts']) for l in d]"; }
    n_list() { J "(d['name'], d['status_counts'], sorted((c['id'], c['list_id'], c['item_id'], c['container_id'], c['compartment_id'], c['quantity'], c['unit'], c['notes'], c['status_id']) for c in d['contents']))"; }
else
    n_lists() { J "[(l['id'], l['name'], l['rows']) for l in d]"; }
    n_list() { J "(d['name'], sorted((c['id'], c['item_id'], c['container_id'], c['quantity'], c['notes'], c['status_id']) for c in d['contents']))"; }
fi
n_ref() { J "sorted((r['id'], r['name'], r['color'], r['shortcut']) for r in d['statuses'])"; }
# storage_check OLD NEW: GET api/ref before the move and after it, against
# what 0005_storage_items.sql and 0006_places_and_icons.sql say they do.
# Prints "ok", or what is wrong.
storage_check() {
    python3 - "$1" "$2" <<'PY'
import json, sys
old, new = json.loads(sys.argv[1]), json.loads(sys.argv[2])
bad = []
def want(ok, what):
    if not ok: bad.append(what)
want('storage_locations' not in new, 'the storage locations are still a table of their own')
items = {i['id']: i for i in new['items']}
cats = {c['id']: c['name'] for c in new['item_categories']}
old_items = {i['id']: i for i in old['items']}
top = max(old_items, default=0)
# Every category, and every item with its name, category and flag, is where it was.
for c in old['item_categories']:
    want(cats.get(c['id']) == c['name'], f"category {c['id']} {c['name']!r}")
for i in old_items.values():
    n = items.get(i['id'], {})
    want((n.get('name'), n.get('item_category_id')) == (i['name'], i['item_category_id']), f"item {i['id']} {i['name']!r}")
# Each location is an item now: the item of that name (as written, else in any letters, the oldest), else a new container.
place, made = {}, set()
for loc in old['storage_locations']:
    same = sorted((x for x in old_items.values() if x['name'].lower() == loc['name'].lower()), key=lambda x: (x['name'] != loc['name'], x['id']))
    if same:
        place[loc['id']] = same[0]['id']
    else:
        new_ones = [x for x in items.values() if x['id'] > top and x['name'] == loc['name']]
        want(len(new_ones) == 1 and cats.get(new_ones[0]['item_category_id']) == 'Storage Locations', f"location {loc['name']!r} is no new item in Storage Locations")
        if new_ones: place[loc['id']] = new_ones[0]['id']; made.add(new_ones[0]['id'])
want(set(x for x in items if x > top) == made, 'items were made that are not locations')
extra = set(cats) - {c['id'] for c in old['item_categories']}
want([cats[c] for c in extra] == (['Storage Locations'] if made else []), f"categories made: {[cats[c] for c in extra]}")
for p in place.values():
    want(items.get(p, {}).get('is_container') is True, f"place {p} is not a container")
for i in old_items.values():
    if i['id'] not in place.values():
        want(items[i['id']]['is_container'] == i['is_container'], f"{i['name']!r} changed its container flag")
# Each item is stored where it was (unless that is itself), and each place counts what is stored in it.
for i in old_items.values():
    p = place.get(i['storage_location_id'])
    want(items[i['id']]['stored_in'] == ([] if p in (None, i['id']) else [p]), f"{i['name']!r} is stored in {items[i['id']]['stored_in']}")
for p in set(place.values()):
    want(items[p]['stored_count'] == sum(1 for x in items.values() if p in x['stored_in']), f"stored_count of {items[p]['name']!r}")
# 0006_places_and_icons.sql: every place is the whole of its container, and no category has an icon or a colour yet.
for x in items.values():
    want([q['container_id'] for q in x['places']] == x['stored_in'] and all(q['compartment_id'] is None for q in x['places']), f"the places of {x['name']!r}: {x['places']}")
want(all(c['icon'] is None and c['color'] is None for c in new['item_categories']), 'a category came with an icon or a colour')
print('ok' if not bad else '; '.join(bad[:5]))
PY
}
# Rows per table of the tables the old release had that neither the move nor a schema
# upgrade changes: not the migration table, not the library (storage_check has that).
same_tables() { grep -Ev "^(schema_migrations|items|item_categories|storage_locations|item_storage$([[ $OV == 0.2.0 ]] || echo '|compartments'))\|"; }
# What packrat.service wrote since it was last started.
last_start() { journalctl -u packrat | awk '/ start packrat\.service as / {buf = ""} {buf = buf $0 "\n"} END {printf "%s", buf}'; }
show_log() { echo "---- $1"; tail -n "${2:-40}" "$LOG"; echo "----"; }

# ------------------------------------------------------------------ 1. Packrat 0.2
step "1. Packrat $OV, with its own installer ($VARIANT)"
if [[ $VARIANT == configured ]]; then
    # As someone who edited the file: a port of their own, and no dump before schema upgrades.
    install -D -m 0640 "$OLD/deploy/packrat.env.example" "$ENVF"
    printf 'PACKRAT_ADDR=127.0.0.1:%s\nPACKRAT_NO_BACKUP=1\n' "$OLD_PORT" >>"$ENVF"
fi
(cd "$OLD" && PACKRAT_SKIP_PACKAGES=1 deploy/install.sh "$OLD_BIN") >"$LOG" 2>&1; rc=$?
is "the $OV installer exits 0" "$rc" 0
if [[ $rc != 0 ]]; then show_log "the $OV installer" 60; exit 1; fi
ck "Packrat $OV answers on its port" wait_for "$O/api/version"
is "what it says it is" "$(curl -s "$O/api/version" | J "d['version']")" "$OV"
runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d packrat -f - <"$OLD/scripts/demo-data.sql" >"$LOG" 2>&1
is "the demo data loads into database packrat" "$?" 0
# Something made through the app itself, with a name that needs care.
made=$(curl -s -X POST "$O/api/lists" -H 'Content-Type: application/json' -d '{"name":"Zürich — «rehearsal» of old","is_template":false,"sources":[]}')
old_list_id=$(J "d['id']" <<<"$made")
ck "a list is made through its API" test -n "$old_list_id"
item=$(curl -s "$O/api/ref" | J "[i['id'] for i in d['items'] if i['name'] == 'Passport'][0]")
is "and an entry on it" "$(code -X POST "$O/api/lists/$old_list_id/contents" -H 'Content-Type: application/json' -d "{\"item_id\":$item,\"container_id\":null,\"quantity\":2,\"notes\":\"don't forget\"}")" 201
# For migration 0005: a storage location nothing is kept in, and an item with a location's name in other letters.
camp=$(curl -s "$O/api/ref" | J "[c['id'] for c in d['item_categories'] if c['name'] == 'Camp'][0]")
drive=$(curl -s "$O/api/ref" | J "[s['id'] for s in d['storage_locations'] if s['name'] == 'Driveway'][0]")
is "an unused storage location is made" "$(code -X POST "$O/api/ref/storage_locations" -H 'Content-Type: application/json' -d '{"name":"Rehearsal Attic"}')" 201
is "and an item named like a location" "$(code -X POST "$O/api/ref/items" -H 'Content-Type: application/json' -d "{\"name\":\"hall closet\",\"item_category_id\":$camp,\"storage_location_id\":$drive}")" 201
old_lists=$(curl -s "$O/api/lists")
old_ref=$(curl -s "$O/api/ref")
old_list=$(curl -s "$O/api/lists/$old_list_id")
before=$(counts packrat public)
before_sum=$(old_db_sum)
old_schema=$(pg -d packrat -c 'SELECT max(version) FROM public.schema_migrations')
NT=$(wc -l <<<"$before")
is "tables in the old database / its schema version" "$NT/$old_schema" "$([[ $OV == 0.2.0 ]] && echo 8/4 || echo 7/2)"
has "with rows in them" "$before" '^list_contents\|[1-9][0-9]+$'
env_before=$(sha256sum <"$ENVF")

# ------------------------------------------------------------------ 2. Burrow
step "2. Burrow, with its installer, and its first user"
install -D -m 0640 "$BURROW_REPO/deploy/burrow.env.example" /etc/burrow/burrow.env
printf 'BURROW_ADDR=127.0.0.1:%s\nBURROW_HTTP_ADDR=off\n' "$PORT" >>/etc/burrow/burrow.env
(cd "$BURROW_REPO" && deploy/install.sh "$BURROW_BIN") >"$LOG" 2>&1; rc=$?
is "Burrow's installer exits 0" "$rc" 0
if [[ $rc != 0 ]]; then show_log "Burrow's installer" 60; journalctl -u burrow -n 30; exit 1; fi
ck "the portal answers on its port" wait_for "$P/api/version"
is "first-user makes an admin" "$(api POST /api/auth/first-user "{\"name\":\"Robin\",\"password\":\"$PASSWORD\"}" | J "d['user']['is_admin']")" True
uid=$(api GET /api/session | J "d['user']['id']")
is "logged in" "$(api GET /api/session | J "d['user']['name']")" Robin
is "Packrat $OV is still serving, untouched by the portal's arrival" "$(curl -s "$O/api/lists")" "$old_lists"
is "the launcher is empty" "$(api GET /api/session | J "len(d['apps'])")" 0

# ------------------------------------------------------------------ 3. the move
step "3. deploy/install.sh: Packrat $NV moves in behind Burrow"
(cd "$REPO" && deploy/install.sh "$NEW_BIN") >"$LOG" 2>&1; rc=$?
is "install.sh exits 0" "$rc" 0
if [[ $rc != 0 ]]; then show_log "install.sh" 80; journalctl -u packrat -n 30; exit 1; fi
out=$(cat "$LOG")
has "it found the old installation" "$out" 'this machine has a Packrat 0.2 installation: moving it behind Burrow'
has "it says every table arrived" "$out" "all $NT tables arrived with their rows"
has "it reports the new version" "$out" "^packrat ${NV//./\\.} .* is running, behind Burrow"
ck "packrat.service is running" systemctl is-active packrat
ck "the portal answers (it was restarted for its new group)" wait_for "$P/api/version"

echo "  -- the data"
after=$(counts burrow packrat)
is "every table arrived with every row (table|rows, old and new; the library apart)" "$(same_tables <<<"$after")" "$(same_tables <<<"$before")"
is "the old database is untouched (a dump of it is the same, byte for byte)" "$(old_db_sum)" "$before_sum"
is "and still has its rows" "$(counts packrat public)" "$before"
is "the scratch copy is gone" "$(pg -c "SELECT count(*) FROM pg_database WHERE datname = 'packrat_burrow_move'")" 0
is "the tables are in schema packrat, owned by role packrat" "$(pg -d burrow -c "SELECT DISTINCT schemaname || '/' || tableowner FROM pg_tables WHERE schemaname NOT IN ('core', 'pg_catalog', 'information_schema')")" "packrat/packrat"
is "nothing of Packrat's landed in public" "$(pg -d burrow -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'")" 0
# The schema that arrived was behind (0.2's by one version, 0.1's by three):
# the new service, as its own user and database role, dumped it (unless told
# not to) and then upgraded it.
is "the service upgraded the schema it was given" "$(pg -d burrow -c 'SELECT max(version) FROM packrat.schema_migrations')" "$NS"
is "and says which migrations it applied" "$(last_start | grep -c 'applied schema migration 00[0-9][0-9]_')" "$((NS - old_schema))"
has "0005 among them" "$(last_start)" 'applied schema migration 0005_storage_items\.sql'
if [[ $VARIANT == configured ]]; then
    hasnt "without a dump first (PACKRAT_NO_BACKUP)" "$(last_start)" 'backed up to'
else
    has "after dumping it, as itself" "$(last_start)" "schema packrat backed up to /var/lib/packrat/backups/packrat-pre-migration-[0-9]+-[0-9]+-v$old_schema\\.dump"
    pre=$(ls /var/lib/packrat/backups/packrat-pre-migration-*-v"$old_schema".dump 2>/dev/null | head -n1)
    is "that dump is the service's alone" "$(mode "$pre")" "packrat:packrat 600"
    has "holds the schema as it arrived" "$(pg_restore -l "$pre" 2>&1)" 'TABLE DATA packrat storage_locations'
    hasnt "and nothing of Burrow's" "$(pg_restore -l "$pre" 2>&1)" ' core '
fi
is "the new tables are there, the old one gone" "$(pg -d burrow -c "SELECT to_regclass('packrat.compartments') IS NOT NULL, to_regclass('packrat.item_storage') IS NOT NULL, to_regclass('packrat.storage_locations') IS NULL")" "t|t|t"
is "role packrat's search path in database burrow" "$(pg -c "SELECT setconfig FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'packrat'")" "{\"search_path=packrat, core\"}"
dump=$(ls /var/lib/packrat/backups/packrat-pre-burrow-*.dump 2>/dev/null | head -n1)
ck "the way back is kept: a dump of the old database" test -n "$dump"
is "the dump is the service's alone" "$(mode "$dump")" "packrat:packrat 600"
has "and can be read back" "$(pg_restore -l "$dump" 2>&1)" 'TABLE DATA public list_contents'

echo "  -- the service"
is "the unit runs as" "$(ps -o user= -p "$(cat /run/fake-systemd/pid/packrat.service)" | tr -d ' ')" packrat
is "the socket's directory" "$(mode /run/packrat)" "packrat:packrat 750"
is "the socket" "$(mode /run/packrat/packrat.sock)" "packrat:packrat 660"
has "user burrow is in group packrat" "$(id -nG burrow)" '(^| )packrat( |$)'
has "the service says where it listens" "$(last_start)" "packrat ${NV//./\\.} "'\(rehearsal\) listening on unix:/run/packrat/packrat\.sock \(schema packrat\)'
ck "the old port is closed" closed
is "the old binary is kept for the way back" "$(/usr/local/bin/packrat.pre-burrow -version 2>/dev/null | cut -d' ' -f1-2)" "packrat $OV"
ck "and is not what a failed start would fall back on" test ! -e /usr/local/bin/packrat.prev
is "the registry entry" "$(grep -E '^(NAME|SOCKET|ORDER|REPO)=' /etc/burrow/apps.d/packrat.conf | tr '\n' ' ')" "NAME=packrat SOCKET=/run/packrat/packrat.sock REPO=\"$REPO\" ORDER=10 "
hasnt "the registry entry opens nothing to API tokens" "$(cat /etc/burrow/apps.d/packrat.conf)" '^TOKEN_PATHS='
ck "the icon is beside it" test -s /etc/burrow/apps.d/packrat.svg
if [[ $VARIANT == configured ]]; then
    has "the configuration was converted" "$out" 'converting /etc/packrat/packrat.env'
    is "the old packrat.env is kept, for root only" "$(mode $ENVF.pre-burrow)" "root:root 600"
    is "and is the file as it was" "$(sha256sum <$ENVF.pre-burrow)" "$env_before"
    is "the new packrat.env is the service's to read" "$(mode $ENVF)" "root:packrat 640"
    is "what is set in it: no port, and PACKRAT_NO_BACKUP as PACKRAT_BACKUP_DIR=off" "$(grep -E '^[A-Z_]+=' $ENVF | tr '\n' ' ')" "PACKRAT_BACKUP_DIR=off "
else
    is "packrat.env (nothing was set in it) is left as it was" "$(sha256sum <$ENVF)" "$env_before"
    ck "no copy of it was needed" test ! -e $ENVF.pre-burrow
fi
ck "the current example is beside it" cmp -s "$REPO/deploy/packrat.env.example" $ENVF.example

echo "  -- through the portal, with a session"
is "the launcher lists Packrat, and it answers" "$(on_launcher)" "[True]"
is "as version" "$(api GET /api/session | J "[(a['title'], a['version'], a['href']) for a in d['apps']]")" "[('Packrat', '$NV', '/packrat/')]"
is "GET /packrat/api/me is the logged-in user" "$(api GET /packrat/api/me | J "(d['user']['id'], d['user']['name'], d['user']['is_admin'])")" "($uid, 'Robin', True)"
page=$(api GET /packrat/)
has "the page" "$page" '<title>Packrat</title>'
has "links the shared front end relatively" "$page" 'href="_ui/css/base\.css'
hasnt "and nothing from the top of the host" "$page" '(href|src)="/'
for f in _ui/css/tokens.css _ui/css/base.css _ui/js/shell.js _ui/js/refedit.js css/app.css css/list.css js/app.js js/pages/list.js; do
    is "GET /packrat/$f" "$(code -b "$JAR" "$P/packrat/$f")" 200
done
has "the shared files are served as what they are" "$(curl -sk -b "$JAR" -D - -o /dev/null "$P/packrat/_ui/js/shell.js")" '[Cc]ontent-[Tt]ype: (text|application)/javascript'
is "the lists are the ones $OV had" "$(api GET /packrat/api/lists | n_lists)" "$(n_lists <<<"$old_lists")"
is "the statuses too" "$(api GET /packrat/api/ref | n_ref)" "$(n_ref <<<"$old_ref")"
new_ref=$(api GET /packrat/api/ref)
is "the library: every storage location is an item, and every item is stored where it was" "$(storage_check "$old_ref" "$new_ref")" ok
is "the unused location is a container of its own, in the category made for them" \
    "$(J "[(i['is_container'], [c['name'] for c in d['item_categories'] if c['id'] == i['item_category_id']], i['stored_in'], i['stored_count']) for i in d['items'] if i['name'] == 'Rehearsal Attic']" <<<"$new_ref")" \
    "[(True, ['Storage Locations'], [], 0)]"
is "the item with a location's name is that place now, a container, still kept in the driveway" \
    "$(J "[(i['is_container'], [p['name'] for p in d['items'] if p['id'] in i['stored_in']], i['stored_count'] > 0) for i in d['items'] if i['name'].lower() == 'hall closet']" <<<"$new_ref")" \
    "[(True, ['Driveway'], True)]"
is "and what was kept in the hall closet is stored in it" \
    "$(J "sorted(i['name'] for i in d['items'] if [p for p in d['items'] if p['name'] == 'hall closet'][0]['id'] in i['stored_in'])[:2]" <<<"$new_ref")" \
    "['Blue Backpack', 'Daypack']"
is "and the list made through $OV, entry and all" "$(api GET "/packrat/api/lists/$old_list_id" | n_list)" "$(n_list <<<"$old_list")"
has "(something was compared)" "$(n_lists <<<"$old_lists")$(n_list <<<"$old_list")" 'rehearsal.*forget'
new_id=$(api POST /packrat/api/lists '{"name":"Made behind Burrow","sources":[]}' | J "d['id']")
ck "a list is made through the portal, numbered after the old ones (the sequences came along)" test "${new_id:-0}" -gt "$old_list_id"
is "a write from another site is refused" "$(code -b "$JAR" -X POST "$P/packrat/api/lists" -H 'Origin: https://elsewhere.example' -H 'Content-Type: application/json' -d '{"name":"x"}')" 403

echo "  -- and to nobody else"
is "without a session, the API says 401" "$(code "$P/packrat/api/me")" 401
is "and so does the data" "$(code "$P/packrat/api/lists")" 401
is "without a session, a page leads to the login" "$(code "$P/packrat/" -H 'Accept: text/html')" 303
is "a forged identity is not passed on" "$(code "$P/packrat/api/lists" -H 'X-Burrow-Auth: session' -H "X-Burrow-User: $uid")" 401
is "a bearer token opens nothing" "$(code "$P/packrat/api/lists" -H 'Authorization: Bearer 0123456789abcdef0123456789abcdef')" 401
is "the socket is closed to everyone else on the machine" "$(runuser -u postgres -- curl -s -o /dev/null -w '%{http_code}' --unix-socket /run/packrat/packrat.sock http://x/api/lists -H 'X-Burrow-Auth: session' -H "X-Burrow-User: $uid" 2>/dev/null)" 000
is "on the socket itself, a request that names nobody is nobody's" "$(code --unix-socket /run/packrat/packrat.sock http://x/api/lists)" 401
is "but the version is anyone's (the portal asks for it)" "$(curl -s --unix-socket /run/packrat/packrat.sock http://x/api/version | J "d['version']")" "$NV"

# ------------------------------------------------------------------ 4. again
step "4. both installers a second time"
now=$(counts burrow packrat)
(cd "$BURROW_REPO" && deploy/install.sh "$BURROW_BIN") >"$LOG" 2>&1
is "Burrow's installer exits 0 the second time" "$?" 0
ck "the portal answers" wait_for "$P/api/version"
is "still logged in" "$(api GET /api/session | J "d['user']['name']")" Robin
is "Packrat is still on the launcher" "$(on_launcher)" "[True]"
env_now=$(sha256sum <$ENVF)
(cd "$REPO" && deploy/install.sh "$NEW_BIN") >"$LOG" 2>&1; rc=$?
is "install.sh exits 0 the second time" "$rc" 0
[[ $rc == 0 ]] || show_log "install.sh, the second time" 60
out=$(cat "$LOG")
hasnt "nothing is moved again" "$out" 'moving it behind Burrow|converting /etc/packrat'
has "it says what it kept" "$out" 'keeping existing /etc/packrat/packrat.env'
is "migrate-to-burrow.sh --check finds nothing to do" "$("$REPO/deploy/migrate-to-burrow.sh" --check; echo $?)" 1
has "and says so when run by hand" "$("$REPO/deploy/migrate-to-burrow.sh" 2>&1)" 'Nothing to migrate'
ck "packrat.service is running" systemctl is-active packrat
is "packrat.env was not touched" "$(sha256sum <$ENVF)" "$env_now"
is "no row gained or lost" "$(counts burrow packrat)" "$now"
is "the list made through the portal is there" "$(api GET "/packrat/api/lists/$new_id" | J "d['name']")" "Made behind Burrow"
is "one dump of the old database, not two" "$(ls /var/lib/packrat/backups/packrat-pre-burrow-*.dump | wc -l)" 1
ck "the old binary is still kept" test -x /usr/local/bin/packrat.pre-burrow
hasnt "the service did not migrate or dump again" "$(last_start)" 'applied schema migration|backing the schema up'
ck "the old port is still closed" closed
is "the old database is still untouched" "$(old_db_sum)" "$before_sum"

# ------------------------------------------------------------------ 5. the way back
step "5. the way back to $OV (README, Upgrading from 0.2)"
(cd "$REPO" && deploy/uninstall.sh) >"$LOG" 2>&1; rc=$?
is "uninstall.sh exits 0" "$rc" 0
[[ $rc == 0 ]] || show_log "uninstall.sh"
has "it says what it kept" "$(cat "$LOG")" 'Kept: Packrat.s data \(schema "packrat" of the PostgreSQL database "burrow"\)'
ck "packrat.service is stopped" bash -c '! systemctl is-active packrat'
ck "the unit, the binaries and the socket are gone" bash -c '! ls /etc/systemd/system/packrat.service /usr/local/bin/packrat /usr/local/bin/packrat.pre-burrow /run/packrat/packrat.sock 2>/dev/null | grep -q .'
ck "it is off the portal's registry" bash -c '! ls /etc/burrow/apps.d/packrat.* 2>/dev/null | grep -q .'
off=""; for _ in $(seq 40); do off=$(api GET /api/session | J "len(d['apps'])"); [[ $off == 0 ]] && break; sleep 0.3; done
is "and off the launcher" "$off" 0
is "the portal no longer has anything at /packrat/" "$(code -b "$JAR" "$P/packrat/api/me")" 404
is "its data stays in Burrow's database" "$(counts burrow packrat)" "$now"
ck "and its configuration and backups" test -f $ENVF -a -f "$dump"
if [[ $VARIANT == configured ]]; then mv -f $ENVF.pre-burrow $ENVF; fi
(cd "$OLD" && PACKRAT_SKIP_PACKAGES=1 deploy/install.sh "$OLD_BIN") >"$LOG" 2>&1; rc=$?
is "the $OV installer exits 0" "$rc" 0
[[ $rc == 0 ]] || { show_log "the $OV installer"; journalctl -u packrat -n 20; }
ck "Packrat $OV answers on its old port" wait_for "$O/api/version"
is "as $OV" "$(curl -s "$O/api/version" | J "d['version']")" "$OV"
is "with the lists it had at the moment of the move" "$(curl -s "$O/api/lists")" "$old_lists"
is "from the old database, which nothing has changed" "$(old_db_sum)" "$before_sum"

# ------------------------------------------------------------------ 6. forward again
step "6. forward again: deploy/install.sh on a machine already moved"
(cd "$REPO" && deploy/install.sh "$NEW_BIN") >"$LOG" 2>&1; rc=$?
is "install.sh exits 0" "$rc" 0
[[ $rc == 0 ]] || { show_log "install.sh" 60; journalctl -u packrat -n 20; }
out=$(cat "$LOG")
hasnt "the database is not moved a second time" "$out" 'moving the Packrat 0.2 database'
ck "packrat.service is running" systemctl is-active packrat
ck "the portal answers" wait_for "$P/api/version"
is "Packrat is back on the launcher" "$(on_launcher)" "[True]"
is "serving Burrow's copy: the list made through the portal is there" "$(api GET "/packrat/api/lists/$new_id" | J "d['name']")" "Made behind Burrow"
is "no row gained or lost" "$(counts burrow packrat)" "$now"
ck "the old port is closed again" closed
if [[ $VARIANT == configured ]]; then
    is "packrat.env was converted again" "$(grep -E '^[A-Z_]+=' $ENVF | tr '\n' ' ')" "PACKRAT_BACKUP_DIR=off "
fi

# ------------------------------------------------------------------ 7. purge
step "7. deploy/uninstall.sh --purge"
(cd "$REPO" && echo nope | deploy/uninstall.sh --purge) >"$LOG" 2>&1; rc=$?
ck "not confirmed: it stops" test "$rc" != 0
is "and the data is still there" "$(counts burrow packrat)" "$now"
ck "the service's user and configuration too" bash -c "getent passwd packrat >/dev/null && test -f $ENVF"
(cd "$REPO" && deploy/install.sh "$NEW_BIN") >"$LOG" 2>&1
is "installing again brings it back as it was" "$?/$(on_launcher)/$(counts burrow packrat | sha256sum)" "0/[True]/$(sha256sum <<<"$now")"
(cd "$REPO" && echo packrat | deploy/uninstall.sh --purge) >"$LOG" 2>&1; rc=$?
is "confirmed: uninstall.sh --purge exits 0" "$rc" 0
[[ $rc == 0 ]] || show_log "uninstall.sh --purge"
is "schema packrat is gone from Burrow's database" "$(pg -d burrow -c "SELECT count(*) FROM pg_namespace WHERE nspname = 'packrat'")" 0
is "and so is role packrat" "$(pg -c "SELECT count(*) FROM pg_roles WHERE rolname = 'packrat'")" 0
is "the old database is kept, handed to postgres" "$(pg -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = 'packrat'")" postgres
is "with everything in it" "$(old_db_sum)" "$before_sum"
ck "the system user and group are gone" bash -c '! getent passwd packrat >/dev/null && ! getent group packrat >/dev/null'
ck "/etc/packrat, /var/lib/packrat and the binaries are gone" bash -c '! ls -d /etc/packrat /var/lib/packrat /usr/local/bin/packrat* 2>/dev/null | grep -q .'
ck "the portal is still running" wait_for "$P/api/version"
off=""; for _ in $(seq 40); do off=$(api GET /api/session | J "(d['user']['name'], len(d['apps']))"); [[ $off == "('Robin', 0)" ]] && break; sleep 0.3; done
is "with its user, and nothing on the launcher" "$off" "('Robin', 0)"
is "Burrow's own tables are untouched" "$(pg -d burrow -c 'SELECT count(*) FROM core.users')" 1

echo
if [[ $FAILS == 0 ]]; then echo "################ all checks passed ($VARIANT)"; else echo "################ $FAILS check(s) FAILED ($VARIANT)"; fi
exit "$FAILS"
