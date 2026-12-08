set -eu

runtime_dir="$(cd ../e2e && pwd)/.tmp/catalog"
venv="$runtime_dir/venv"
mkdir -p "$runtime_dir"
if [ ! -x "$venv/bin/uvicorn" ]; then
  python3 -m venv "$venv"
  "$venv/bin/python" -m pip install -r requirements.txt
fi

export PYTHONDONTWRITEBYTECODE=1
export INVENTORY_ENVIRONMENT=rehearsal
export INVENTORY_DATABASE_ROOT="$runtime_dir/db"
export PYTHONPATH="$PWD:$(cd ../e2e/support && pwd)"
exec "$venv/bin/python" -m uvicorn catalog_app:app --host 127.0.0.1 --port 8001
