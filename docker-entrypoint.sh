#!/bin/sh
set -e

# Where the SQLite database lives. Defaults to the mounted /data volume so it
# survives container restarts and is never baked into the image.
: "${DB_PATH:=/data/finance.db}"
export DB_PATH
data_dir="$(dirname "$DB_PATH")"

# The container does not run as root, so a folder or a file that belongs to another user
# (Docker makes a missing bind mount as root; older images wrote as root) stops it here.
not_writable() {
  echo "Arca cannot write to $1 (it runs as user $(id -u), group $(id -g))." >&2
  echo "Give that user the folder mounted at $data_dir. On the host:" >&2
  echo "  sudo chown -R $(id -u):$(id -g) <the host folder>" >&2
  exit 1
}

mkdir -p "$data_dir" 2>/dev/null || not_writable "$data_dir"
[ -w "$data_dir" ] || not_writable "$data_dir"
for file in "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"; do
  if [ -e "$file" ] && [ ! -w "$file" ]; then not_writable "$file"; fi
done

if [ -f "$DB_PATH" ]; then
  echo "Using existing database at $DB_PATH."
else
  echo "No database at $DB_PATH yet: Arca creates and seeds it on first start."
fi

# The app itself creates the schema on an empty database, applies new columns and
# tables to an existing one, and makes a backup in /data/backups before the first
# start on a new version (src/instrumentation.ts).
exec node server.js
