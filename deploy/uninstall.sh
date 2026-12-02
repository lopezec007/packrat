#!/usr/bin/env bash
# Remove the Packrat service from this machine.
#
# Usage (as root):
#   deploy/uninstall.sh            # stop and remove the service, unit and binary, and take
#                                  # Packrat off the portal's launcher; KEEP its data (its
#                                  # schema in Burrow's database), /etc/packrat,
#                                  # /var/lib/packrat and the system user
#   deploy/uninstall.sh --purge    # also DROP Packrat's schema and database role, and remove
#                                  # /etc/packrat, /var/lib/packrat and the system user (asks first)
#
# The database itself is Burrow's and stays, as do Burrow's users. A Packrat
# 0.2 database left from before the move behind Burrow ("packrat") is not
# dropped either: --purge hands it to the postgres role, so that Packrat's
# role can go.
#
# PostgreSQL and Burrow are left installed either way.
set -euo pipefail

NAME=packrat
SVC_USER=packrat
DB_NAME=burrow
LEGACY_DB=packrat
APPS_DIR=/etc/burrow/apps.d
PURGE=0
[[ "${1:-}" == "--purge" ]] && PURGE=1

die() { echo "uninstall.sh: $*" >&2; exit 1; }
log() { echo "==> $*"; }
pg() { runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -tA "$@"; }

[[ $EUID -eq 0 ]] || die "must be run as root (try: sudo $0 $*)"

if systemctl list-unit-files packrat.service >/dev/null 2>&1; then
    log "stopping and disabling packrat.service"
    systemctl disable --now packrat.service >/dev/null 2>&1 || true
fi
rm -f /etc/systemd/system/packrat.service
systemctl daemon-reload
log "removing /usr/local/bin/packrat"
rm -f /usr/local/bin/packrat /usr/local/bin/packrat.prev /usr/local/bin/packrat.pre-burrow

# Off the portal's launcher; the portal notices by itself.
if [[ -e "$APPS_DIR/$NAME.conf" || -e "$APPS_DIR/$NAME.svg" ]]; then
    log "unregistering packrat from Burrow ($APPS_DIR/$NAME.conf)"
    rm -f "$APPS_DIR/$NAME.conf" "$APPS_DIR/$NAME.svg"
fi
rm -rf /var/lib/burrow/update/status/$NAME.json /var/lib/burrow/update/log/$NAME.log

if [[ $PURGE -eq 0 ]]; then
    echo
    echo "Service removed. Kept: Packrat's data (schema \"$NAME\" of the PostgreSQL database \"$DB_NAME\"),"
    echo "/etc/packrat, /var/lib/packrat (backups) and the system user."
    echo "Re-run with --purge to delete those too."
    exit 0
fi

echo
echo "--purge will permanently DELETE the schema \"$NAME\" of the PostgreSQL database"
echo "\"$DB_NAME\": every list, the whole item library and the statuses, and the dumps"
echo "of it in /var/lib/packrat. There is no undo. (Burrow's users are not touched.)"
read -r -p "Type the schema name to confirm: " answer
[[ "$answer" == "$NAME" ]] || die "not confirmed; nothing more was deleted"

if command -v psql >/dev/null && runuser -u postgres -- psql -X -tAc 'SELECT 1' >/dev/null 2>&1; then
    if [[ $(pg -c "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'") == 1 ]]; then
        log "dropping schema $NAME from database $DB_NAME"
        pg -d "$DB_NAME" -c "DROP SCHEMA IF EXISTS $NAME CASCADE"
        if [[ $(pg -c "SELECT 1 FROM pg_roles WHERE rolname = '$SVC_USER'") == 1 ]]; then
            pg -d "$DB_NAME" -c "DROP OWNED BY $SVC_USER"
        fi
    fi
    if [[ $(pg -c "SELECT 1 FROM pg_roles WHERE rolname = '$SVC_USER'") == 1 ]]; then
        if [[ $(pg -c "SELECT 1 FROM pg_database WHERE datname = '$LEGACY_DB'") == 1 ]]; then
            log "a Packrat 0.2 database \"$LEGACY_DB\" is still here: keeping it, now owned by postgres"
            echo "        to delete it too: sudo -u postgres dropdb $LEGACY_DB"
            pg -c "ALTER DATABASE $LEGACY_DB OWNER TO postgres"
            pg -d "$LEGACY_DB" -c "REASSIGN OWNED BY $SVC_USER TO postgres"
        fi
        log "dropping database role $SVC_USER"
        pg -c "DROP ROLE $SVC_USER"
    fi
else
    echo "uninstall.sh: warning: PostgreSQL is not reachable; schema and role not dropped" >&2
fi
log "removing /etc/packrat and /var/lib/packrat"
rm -rf /etc/packrat /var/lib/packrat
if getent passwd burrow >/dev/null && getent group "$SVC_USER" >/dev/null; then
    gpasswd -d burrow "$SVC_USER" >/dev/null 2>&1 || true
fi
if getent passwd "$SVC_USER" >/dev/null; then
    log "removing system user $SVC_USER"
    userdel "$SVC_USER" || true
fi
getent group "$SVC_USER" >/dev/null && groupdel "$SVC_USER" >/dev/null 2>&1 || true
echo "Purged."
