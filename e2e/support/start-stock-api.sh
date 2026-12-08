set -eu

source ../e2e/support/install-backend.sh

export INVENTORY_ENVIRONMENT=rehearsal
export INVENTORY_DATABASE_ROOT="$runtime_dir/stock/db"
export PYTHONPATH="$PWD:$(cd ../e2e/support && pwd)"
exec "$venv/bin/python" -m uvicorn stock_app:app --host 127.0.0.1 --port 8002
