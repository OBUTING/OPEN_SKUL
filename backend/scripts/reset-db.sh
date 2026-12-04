#!/bin/bash
# Local development convenience only — never point this at a production database.
# Reads DB name/user from DATABASE_URL in .env.
# Assumes `psql -U postgres` can connect without a password (typical default local install).
# If your setup differs (e.g. WSL2/Ubuntu with peer auth), run the dropdb/createdb lines
# yourself first, e.g.: sudo -u postgres dropdb --if-exists <db_name>
set -e
cd "$(dirname "$0")/.."
source .env

DB_NAME=$(echo "$DATABASE_URL" | sed -E 's#.*/([^/?]+).*#\1#')
DB_USER=$(echo "$DATABASE_URL" | sed -E 's#postgres://([^:]+):.*#\1#')

echo "Resetting database '$DB_NAME' (owner: $DB_USER)..."
psql -U postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
dropdb -U postgres --if-exists "$DB_NAME"
createdb -U postgres -O "$DB_USER" "$DB_NAME"

npm run migrate
npm run seed
echo "Done — fresh demo database ready."
