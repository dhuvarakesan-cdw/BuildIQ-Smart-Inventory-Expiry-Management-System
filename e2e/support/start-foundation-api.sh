set -eu

source ../e2e/support/install-backend.sh

export INVENTORY_ENVIRONMENT=rehearsal
export INVENTORY_DATABASE_ROOT="$(mktemp -d "$runtime_dir/foundation-db.XXXXXXXX")"
export INVENTORY_OPS_TOKEN_FILE="$runtime_dir/foundation-monitor-token"
(umask 077; "$venv/bin/python" -c 'from secrets import token_hex; print(token_hex(32))' > "$INVENTORY_OPS_TOKEN_FILE")
exec "$venv/bin/python" -m uvicorn api.main:app --host 127.0.0.1 --port 8000
