#!/usr/bin/env bash
# Full server backup into one dated tar.gz (docs/SERVER_BACKUP_AND_MIGRATION.md 2-3):
#   db/<db>_<stamp>.sql   mysqldump of the whole database (consistent snapshot, no locks)
#   server/.env           the app's .env
#   server/app/...        files git status shows as server-only (untracked, ignored, locally
#                         modified), without node_modules/, logs/, artifacts/
#   server/local_changes.patch   git diff of locally modified tracked files
#   pm2/dump.pm2          after `pm2 save`
#   artifacts/            the app's artifacts/
#   old-backups/          existing ~/backup_full_*.sql
#   meta/                 versions, git state, file list, dump log
#
# The DB password is never typed or printed: a mode-600 client option file is written by
# scripts/write_mysql_client_config.cjs from .env and removed on exit (also on failure).
# The archive contains secrets (.env, user data): mode 600, keep it encrypted off the server.
#
# Usage (on the server): bash scripts/ops/backup_all.sh
# Overrides (defaults in brackets): APP_DIR [$HOME/LITCUT_Backend], BACKUP_DIR [$HOME/backups],
#   BACKUP_DB_NAME [login_db], MYSQLDUMP [mysqldump], MYSQL [mysql], PM2 [pm2], NODE [node].
set -Eeuo pipefail
umask 077

APP_DIR=${APP_DIR:-"$HOME/LITCUT_Backend"}
BACKUP_DIR=${BACKUP_DIR:-"$HOME/backups"}
DB_NAME=${BACKUP_DB_NAME:-login_db}
MYSQLDUMP=${MYSQLDUMP:-mysqldump}
MYSQL=${MYSQL:-mysql}
PM2=${PM2:-pm2}
NODE=${NODE:-node}

STAMP=$(date +%Y%m%d_%H%M%S)
NAME="litcut_backup_${STAMP}"
WORK="$BACKUP_DIR/$NAME"
ARCHIVE="$BACKUP_DIR/$NAME.tar.gz"
CNF="$BACKUP_DIR/.${NAME}.cnf"
FAILED=0

log() { printf '[backup] %s\n' "$*"; }
warn() { printf '[backup] WARNING: %s\n' "$*" >&2; }
die() { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }

cleanup() {
  # The option file holds the DB password: always removed.
  rm -f "$CNF"
  # The staging directory only holds copies/hard links; the archive (if made) is kept.
  if [[ -d "$WORK" ]]; then rm -rf "$WORK"; fi
}
trap cleanup EXIT

[[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]] || die "BACKUP_DB_NAME must be letters, digits or _"
[[ -d "$APP_DIR/.git" ]] || die "APP_DIR is not a git checkout: $APP_DIR"
[[ -f "$APP_DIR/.env" ]] || die ".env not found in $APP_DIR"
[[ -f "$APP_DIR/scripts/write_mysql_client_config.cjs" ]] || die "scripts/write_mysql_client_config.cjs not found in $APP_DIR"
for tool in "$MYSQLDUMP" "$MYSQL" "$NODE" tar gzip sha256sum git; do
  command -v "$tool" >/dev/null 2>&1 || die "command not found: $tool"
done
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
[[ ! -e "$WORK" && ! -e "$ARCHIVE" ]] || die "already exists: $WORK"
mkdir -p "$WORK"/{db,server/app,pm2,old-backups,meta}
log "app: $APP_DIR | db: $DB_NAME | output: $ARCHIVE"

# Same file system: hard link (no extra space), otherwise copy. Keeps the relative path.
stage() { # stage <source root> <relative path> <target root>
  local src="$1/$2" dest="$3/$2"
  mkdir -p "$(dirname "$dest")"
  if [[ -d "$src" && ! -L "$src" ]]; then
    cp -al "$src" "$dest" 2>/dev/null || cp -a "$src" "$dest"
  else
    ln "$src" "$dest" 2>/dev/null || cp -a "$src" "$dest"
  fi
}

# 1. Database ---------------------------------------------------------------------------------
"$NODE" "$APP_DIR/scripts/write_mysql_client_config.cjs" "$CNF" >/dev/null
DUMP="$WORK/db/${DB_NAME}_${STAMP}.sql"
log "dumping $DB_NAME ..."
if ! "$MYSQLDUMP" --defaults-extra-file="$CNF" \
    --single-transaction --quick \
    --no-tablespaces --set-gtid-purged=OFF \
    --routines --triggers --events \
    --hex-blob --default-character-set=utf8mb4 \
    --databases "$DB_NAME" \
    --result-file="$DUMP" 2>"$WORK/meta/mysqldump.log"; then
  sed -e 's/password[^ ]*/password=***/Ig' "$WORK/meta/mysqldump.log" >&2 || true
  die "mysqldump failed (see the message above)"
fi
DB_TABLES=$("$MYSQL" --defaults-extra-file="$CNF" -N -B -e \
  "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='${DB_NAME}' AND TABLE_TYPE='BASE TABLE'" 2>>"$WORK/meta/mysqldump.log" | tr -d '\r' || echo "?")
rm -f "$CNF"

if tail -n 1 "$DUMP" | grep -q -- '-- Dump completed'; then DUMP_DONE=yes; else DUMP_DONE=no; FAILED=1; fi
DUMP_TABLES=$(grep -c '^CREATE TABLE' "$DUMP" || true)
if [[ "$DB_TABLES" != "$DUMP_TABLES" ]]; then FAILED=1; fi
log "dump: completed=$DUMP_DONE tables in dump=$DUMP_TABLES tables in DB=$DB_TABLES size=$(du -h "$DUMP" | cut -f1)"

# 2. .env and server-only files (git status) ---------------------------------------------------
cp -p "$APP_DIR/.env" "$WORK/server/.env"
git -C "$APP_DIR" status --porcelain=v1 -z --untracked-files=all --ignored=matching \
  | while IFS= read -r -d '' entry; do
      code=${entry:0:2}; path=${entry:3}
      # Renames carry the old path as the next field; only the new one is kept.
      if [[ "$code" == R* || "$code" == C* ]]; then IFS= read -r -d '' _ || true; fi
      case "$path" in
        .env|node_modules|node_modules/*|*/node_modules/*|logs|logs/*|artifacts|artifacts/*) continue ;;
      esac
      [[ "$code" == ' D' || "$code" == 'D ' ]] && continue
      [[ -e "$APP_DIR/$path" ]] || continue
      printf '%s %s\n' "$code" "$path" >> "$WORK/meta/server_files.txt"
      stage "$APP_DIR" "$path" "$WORK/server/app"
    done
git -C "$APP_DIR" diff > "$WORK/server/local_changes.patch"
SERVER_FILES=$( [[ -f "$WORK/meta/server_files.txt" ]] && wc -l < "$WORK/meta/server_files.txt" || echo 0)
log "server-only files from git status: $SERVER_FILES (list in meta/server_files.txt)"

# 3. pm2 -----------------------------------------------------------------------------------------
if command -v "$PM2" >/dev/null 2>&1; then
  "$PM2" save >/dev/null 2>&1 || warn "pm2 save failed"
  PM2_HOME_DIR=${PM2_HOME:-"$HOME/.pm2"}
  if [[ -f "$PM2_HOME_DIR/dump.pm2" ]]; then cp -p "$PM2_HOME_DIR/dump.pm2" "$WORK/pm2/dump.pm2"; log "pm2: dump.pm2 saved"
  else warn "pm2 dump.pm2 not found in $PM2_HOME_DIR"; fi
  "$PM2" -v > "$WORK/meta/pm2_version.txt" 2>/dev/null || true
else
  warn "pm2 not found; pm2 settings skipped"
fi

# 4. artifacts/ and existing backups ------------------------------------------------------------
if [[ -d "$APP_DIR/artifacts" ]]; then stage "$APP_DIR" artifacts "$WORK"; log "artifacts/: $(find "$WORK/artifacts" -type f | wc -l) files"; fi
OLD=0
shopt -s nullglob
for old in "$HOME"/backup_full_*.sql; do
  stage "$HOME" "$(basename "$old")" "$WORK/old-backups"; OLD=$((OLD + 1))
done
shopt -u nullglob
log "existing backups (~/backup_full_*.sql): $OLD"

# 5. Meta and archive ----------------------------------------------------------------------------
{
  echo "stamp=$STAMP"
  echo "db=$DB_NAME dump_completed=$DUMP_DONE dump_tables=$DUMP_TABLES db_tables=$DB_TABLES"
  echo "git=$(git -C "$APP_DIR" log --oneline -1)"
  echo "branch=$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
  echo "node=$("$NODE" -v 2>/dev/null)"
  echo "mysqldump=$("$MYSQLDUMP" --version 2>/dev/null)"
} > "$WORK/meta/backup_info.txt"
git -C "$APP_DIR" status --short --branch > "$WORK/meta/git_status.txt" 2>&1 || true

# Relative names inside BACKUP_DIR: the .sha256 checks with `sha256sum -c` wherever it is copied.
( cd "$BACKUP_DIR" && tar -czf "$NAME.tar.gz" "$NAME" && chmod 600 "$NAME.tar.gz" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256" )
gzip -t "$ARCHIVE" || die "archive check failed"

log "archive: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1)), sha256 in $(basename "$ARCHIVE").sha256"
if [[ "$FAILED" -ne 0 ]]; then
  warn "dump check failed: completed=$DUMP_DONE, tables in dump $DUMP_TABLES vs DB $DB_TABLES. Do not rely on this archive."
  exit 2
fi
log "done: Dump completed, $DUMP_TABLES tables"
