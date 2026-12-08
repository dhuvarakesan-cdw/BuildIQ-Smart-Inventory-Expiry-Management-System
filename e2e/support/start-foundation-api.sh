set -eu

runtime_dir="$(cd ../e2e && pwd)/.tmp"
venv="$runtime_dir/foundation-venv"
mkdir -p "$runtime_dir"
if [ ! -x "$venv/bin/uvicorn" ]; then
  python3 -m venv "$venv"
  "$venv/bin/python" -m pip install -r requirements.txt
fi

export INVENTORY_ENVIRONMENT=rehearsal
export INVENTORY_DATABASE_ROOT="$(mktemp -d "$runtime_dir/foundation-db.XXXXXXXX")"
export INVENTORY_OPS_TOKEN_FILE="$runtime_dir/foundation-monitor-token"
(umask 077; "$venv/bin/python" -c 'from secrets import token_hex; print(token_hex(32))' > "$INVENTORY_OPS_TOKEN_FILE")
exec "$venv/bin/python" -m uvicorn api.main:app --host 127.0.0.1 --port 8000
