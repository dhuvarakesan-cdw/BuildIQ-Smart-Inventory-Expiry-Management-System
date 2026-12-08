set -eu

runtime_dir="$(cd ../e2e && pwd)/.tmp"
venv="$runtime_dir/foundation-venv"
mkdir -p "$runtime_dir"
(
  flock 9
  if [ ! -x "$venv/bin/python" ]; then
    python3 -m venv "$venv"
  fi
  if [ ! -x "$venv/bin/uvicorn" ] || ! "$venv/bin/python" -c 'from importlib.metadata import version; version("smart-inventory-backend")' 2>/dev/null; then
    "$venv/bin/python" -m pip install -r requirements.txt
  fi
) 9>"$runtime_dir/backend-install.lock"

export PYTHONDONTWRITEBYTECODE=1
