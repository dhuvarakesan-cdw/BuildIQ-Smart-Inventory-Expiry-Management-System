set -eu

source ../e2e/support/install-backend.sh
mkdir -p "$runtime_dir/catalog"

export INVENTORY_ENVIRONMENT=rehearsal
export INVENTORY_DATABASE_ROOT="$runtime_dir/catalog/db"
export PYTHONPATH="$PWD:$(cd ../e2e/support && pwd)"
exec "$venv/bin/python" -m uvicorn catalog_app:app --host 127.0.0.1 --port 8001
