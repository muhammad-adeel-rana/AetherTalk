#!/usr/bin/env bash
# Starts a private, project-local PostgreSQL on port 5433 (no sudo, no Docker).
# Data lives in ~/.aethertalk-pg. Safe to run repeatedly.
set -euo pipefail
PGBIN="${PGBIN:-/usr/lib/postgresql/14/bin}"
DATA="${AETHERTALK_PGDATA:-$HOME/.aethertalk-pg}"
PORT="${AETHERTALK_PGPORT:-5433}"
SOCK="$DATA/sock"

if [ ! -d "$DATA/base" ]; then
  echo "Initialising database cluster in $DATA"
  "$PGBIN/initdb" -D "$DATA" -U aethertalk --auth=trust >/dev/null
fi
mkdir -p "$SOCK"

if ! "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
  "$PGBIN/pg_ctl" -D "$DATA" -o "-p $PORT -k $SOCK -c listen_addresses=127.0.0.1" -l "$DATA/server.log" -w start >/dev/null
  echo "PostgreSQL started on 127.0.0.1:$PORT"
else
  echo "PostgreSQL already running"
fi

for db in aethertalk aethertalk_test; do
  "$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U aethertalk -d postgres -Atc "select 1 from pg_database where datname='$db'" | grep -q 1 \
    || "$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U aethertalk "$db"
done
echo "Databases ready: aethertalk, aethertalk_test"
echo "DATABASE_URL=postgres://aethertalk@127.0.0.1:$PORT/aethertalk"
