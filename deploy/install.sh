#!/usr/bin/env bash
# Install or upgrade Packrat as a systemd service on Debian 13, behind the
# Burrow portal.
#
# Burrow has to be installed first (from its own checkout: sudo
# deploy/install.sh there): it does the HTTPS and the logging in, holds the
# database Packrat's tables are a schema of, and supplies the functions
# this script is made of (/usr/local/lib/burrow/install-lib.sh).
#
# Usage (as root):
#   deploy/install.sh                  # build with the local Go toolchain
#   deploy/install.sh dist/packrat     # install a prebuilt binary (e.g. from `make dist`)
#
# What it does:
#   1. creates the system user "packrat", and in Burrow's database the role
#      and schema of the same name (the service logs in over the local socket
#      by peer authentication, so there is no database password);
#   2. on a machine that runs Packrat 0.2 (a database and a port of its own):
#      moves it behind Burrow with deploy/migrate-to-burrow.sh, once. The old
#      database is dumped first and left untouched;
#   3. installs the binary, the systemd unit and /etc/packrat/packrat.env,
#      and registers Packrat with the portal (/etc/burrow/apps.d);
#   4. starts the service, which creates or upgrades its schema itself (an
#      existing one is first dumped to /var/lib/packrat/backups).
#
# It installs no packages: PostgreSQL and its client tools (pg_dump, for the
# dump before a schema upgrade) came with Burrow.
#
# Idempotent: re-running upgrades the binary and unit and restarts the
# service; /etc/packrat/packrat.env and the data are left untouched. If the
# new binary does not start, the previous one is put back. This is also what
# Burrow's Updates page runs.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_DIR="$REPO_DIR/deploy"

LIB=/usr/local/lib/burrow/install-lib.sh
if [[ ! -r "$LIB" ]]; then
    echo "install.sh: Burrow is not installed on this machine ($LIB is missing)." >&2
    echo "Packrat runs behind the Burrow portal: install that first, from a checkout of the" >&2
    echo "burrow repository (sudo deploy/install.sh), then run this again." >&2
    exit 1
fi
# shellcheck source=/dev/null
. "$LIB"

NAME=packrat
SVC_USER=packrat
BIN_DST=/usr/local/bin/packrat
ENV_DIR=/etc/packrat
ENV_DST=$ENV_DIR/packrat.env

burrow_require_root "$@"
burrow_require_burrow
for f in packrat.service packrat.env.example packrat.conf packrat.svg migrate-to-burrow.sh; do
    [[ -f "$DEPLOY_DIR/$f" ]] || die "deploy files not found in $DEPLOY_DIR (missing $f)"
done
case "$REPO_DIR" in
    *\"*|*$'\n'*) die "this checkout's path ($REPO_DIR) contains a quote or a newline; move it" ;;
esac

# --- 1. Obtain the binary ---------------------------------------------------
# First, so a build failure leaves the machine untouched.
TMP=$(mktemp -d)
migrated=0
# Stopping part-way after a 0.2 installation was moved must not pass for
# "nothing happened": say where things stand.
finish() {
    local rc=$?
    rm -rf "$TMP"
    if [[ $rc -ne 0 && $migrated == 1 ]]; then
        echo "install.sh: Packrat 0.2 HAS been moved behind Burrow (its data is in Burrow's database, its old database untouched)," >&2
        echo "    but installing 0.3 did not finish: see above. Packrat may not be running. Fix the cause and run this" >&2
        echo "    installer again; it carries on from here. (Going back to 0.2 instead: README, Upgrading from 0.2.)" >&2
    fi
    exit $rc
}
trap finish EXIT

if [[ $# -ge 1 ]]; then
    BIN_SRC=$1
    [[ -f "$BIN_SRC" ]] || die "prebuilt binary not found: $BIN_SRC"
    [[ -x "$BIN_SRC" ]] || die "prebuilt binary is not executable: $BIN_SRC"
    log "using prebuilt binary $BIN_SRC"
else
    BIN_SRC="$TMP/packrat"
    burrow_build "$REPO_DIR" "$NAME" "$BIN_SRC"
fi
"$BIN_SRC" -version >/dev/null || die "$BIN_SRC does not run on this machine"

# --- 2. System user, database role and schema --------------------------------
burrow_system_user "$SVC_USER" "packrat service"
burrow_db_schema "$NAME"

# --- 3. A Packrat 0.2 installation moves in ---------------------------------
# Its own database into the schema just made, its configuration into the new
# shape. Done once: afterwards there is nothing left for --check to find.
if "$DEPLOY_DIR/migrate-to-burrow.sh" --check; then
    log "this machine has a Packrat 0.2 installation: moving it behind Burrow"
    "$DEPLOY_DIR/migrate-to-burrow.sh"
    migrated=1
fi

# --- 4. Binary ---------------------------------------------------------------
burrow_install_binary "$BIN_SRC" "$BIN_DST"
# After the move, the binary from before is 0.2: it cannot run under the new
# unit and configuration, so it is not what to fall back on if 0.3 does not
# start. It is kept, under another name, for going back by hand
# (migrate-to-burrow.sh says how).
if [[ $migrated == 1 && -f "$BIN_DST.prev" ]]; then
    mv -f "$BIN_DST.prev" "$BIN_DST.pre-burrow"
    log "kept the Packrat 0.2 binary as $BIN_DST.pre-burrow"
fi

# --- 5. Unit and environment file --------------------------------------------
burrow_install_unit "$DEPLOY_DIR/packrat.service"
burrow_install_env "$DEPLOY_DIR/packrat.env.example" "$ENV_DST" "$SVC_USER"

# --- 6. The portal's registry --------------------------------------------------
# REPO is this checkout: what Burrow's Updates page fetches and installs.
conf=$(<"$DEPLOY_DIR/packrat.conf")
printf '%s\n' "${conf//@REPO@/"$REPO_DIR"}" >"$TMP/packrat.conf"
burrow_register_app "$TMP/packrat.conf" "$DEPLOY_DIR/packrat.svg"

# --- 7. Service --------------------------------------------------------------
burrow_restart packrat.service "$BIN_DST"

# --- 8. Report ---------------------------------------------------------------
sock=$(burrow_env_get "$ENV_DST" PACKRAT_ADDR)
sock=${sock:-unix:/run/packrat/packrat.sock}
portal=$(burrow_env_get /etc/burrow/burrow.env BURROW_ADDR)
portal=${portal:-0.0.0.0:443}
host=${portal%:*}
port=${portal##*:}
if [[ -z "$host" || "$host" == "0.0.0.0" || "$host" == "[::]" || "$host" == "::" ]]; then
    host=$(hostname -I 2>/dev/null | awk '{print $1}')
    host=${host:-$(hostname)}
fi
url="https://$host"
[[ "$port" == 443 ]] || url="$url:$port"

echo
echo "$("$BIN_DST" -version) is running, behind Burrow."
echo "  URL:       $url/packrat/   (or the portal's name, if it has one: Packrat is on its launcher)"
echo "  Listening: $sock   (the portal's alone; no port of its own)"
echo "  Login:     at the portal, with Burrow's users. Everyone who can log in packs from the same lists."
echo "  Config:    $ENV_DST   (edit, then: systemctl restart packrat)"
echo "  Database:  schema \"packrat\" of PostgreSQL database \"$BURROW_DB\"   (sudo -u packrat psql $BURROW_DB)"
echo "  Backup:    sudo -u postgres pg_dump -Fc $BURROW_DB > burrow-\$(date +%F).dump   (the portal and every app)"
echo "             (an upgrade that changes Packrat's schema first dumps it to /var/lib/packrat/backups)"
echo "  Logs:      journalctl -u packrat -f"
if [[ $migrated == 1 ]]; then
    echo "  Moved:     this was a Packrat 0.2 installation; what changes for the people using it is"
    echo "             listed above, after the migration's own output."
fi
