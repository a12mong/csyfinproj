#!/usr/bin/env bash
# Demo data on the dev instance. Runs on the droplet, from the folder of that
# instance; the "Build & Deploy" workflow copies it there and calls it.
#
#   demo-data.sh count     show what is in the database now, change nothing
#   demo-data.sh load      back up, delete the business data, load demo data
#   demo-data.sh restore   put back what was there before demo data came in
#
# See docs/demo-data.md
set -euo pipefail
cd "$(dirname "$0")"

action="${1:-}"
case "$action" in
  count | load | restore) ;;
  *) echo "Use: demo-data.sh count|load|restore" >&2; exit 2 ;;
esac

refuse() {
  echo "Refused: $1" >&2
  exit 1
}
setting() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d "\"'\r"; }

# The live instance runs on the same server: be sure that this folder is the dev one
[ -f .env ] || refuse "there is no .env here"
[ "$(setting COMPOSE_PROJECT_NAME)" = "csyfinproj-dev" ] || refuse "COMPOSE_PROJECT_NAME is not csyfinproj-dev"
[ "$(setting APP_ENV)" = "dev" ] || refuse "APP_ENV is not dev"
[ -z "$(setting DATABASE_URL)" ] || refuse "this instance uses a database of its own"

loader() {
  docker compose run --rm -T -e DEMO_DATA_TARGET=dev api node dist/demo/main.js "$1"
}

# The password stays inside the db container
in_db() {
  docker compose exec -T db sh -c "MYSQL_PWD=\"\$MYSQL_ROOT_PASSWORD\" $1"
}

restore() {
  echo "Restoring $(basename "$1")"
  gzip -t "$1"
  # Empty first: a table made after the backup would be in the way of its migration
  in_db 'mysql -uroot -e "DROP DATABASE \`$MYSQL_DATABASE\`; CREATE DATABASE \`$MYSQL_DATABASE\`"'
  gzip -dc "$1" | in_db 'mysql -uroot --default-character-set=utf8mb4 "$MYSQL_DATABASE"'
  # The version that runs now may be newer than the backup
  docker compose run --rm -T api node prisma/deploy-db.mjs
}

# Demo motorcycles have frame numbers of their own, see apps/api/src/demo/catalog.ts
holds_demo_data() {
  local found
  found="$(in_db 'mysql -uroot -N -e "SELECT COUNT(*) FROM motorcycles WHERE chassis_number LIKE \"MLEDM%\"" "$MYSQL_DATABASE"')"
  [ "$found" -gt 0 ]
}

start_api() {
  docker compose up -d --wait api
}

umask 077
mkdir -p backups

# Goes on by itself when the connection to the server is lost halfway: a half
# loaded database must still be filled or put back. This end only reads along.
if [ "$action" != "count" ] && [ -z "${DEMO_DATA_WORKER:-}" ]; then
  log="backups/last-run.log"
  : > "$log"
  DEMO_DATA_WORKER=1 setsid bash "./$(basename "$0")" "$action" > "$log" 2>&1 < /dev/null &
  worker=$!
  tail -n +1 -f --pid="$worker" "$log" || true
  wait "$worker" && exit 0 || exit $?
fi

case "$action" in
  count)
    loader count
    ;;

  load)
    # Nobody works in the system while its data is replaced
    docker compose stop api
    trap start_api EXIT

    # A second load replaces demo data. Its backup has another name, so that
    # `restore` still finds what was there before the first one
    kind="before-demo"
    if holds_demo_data; then kind="demo"; fi
    backup="backups/$kind-$(date +%Y%m%d-%H%M%S).sql.gz"
    in_db 'mysqldump -uroot --single-transaction --no-tablespaces --default-character-set=utf8mb4 "$MYSQL_DATABASE"' | gzip > "$backup.partial"
    gzip -dc "$backup.partial" | tail -n 1 | grep -q "Dump completed" || refuse "the backup is not complete, nothing was changed"
    mv "$backup.partial" "$backup"
    echo "Backed up to $(basename "$backup") ($(du -h "$backup" | cut -f1))"

    if ! loader load; then
      echo "Loading failed: putting the old data back" >&2
      restore "$backup"
      exit 1
    fi
    ;;

  restore)
    newest="$(find backups -name 'before-demo-*.sql.gz' | sort | tail -n 1)"
    [ -n "$newest" ] || refuse "there is no backup from before demo data"
    docker compose stop api
    trap start_api EXIT
    restore "$newest"
    ;;
esac
