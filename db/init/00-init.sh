#!/bin/sh
set -eu

run_sql_dir() {
  dir="$1"
  if [ ! -d "$dir" ]; then
    echo "[init] Directory not found, skipping: $dir"
    return 0
  fi

  for f in "$dir"/*.sql; do
    [ -e "$f" ] || continue
    echo "[init] Applying $f"
    psql -v ON_ERROR_STOP=1 \
      --username "$POSTGRES_USER" \
      --dbname "$POSTGRES_DB" \
      -f "$f"
  done
}

run_sql_dir /init/migrations
run_sql_dir /init/seeds
