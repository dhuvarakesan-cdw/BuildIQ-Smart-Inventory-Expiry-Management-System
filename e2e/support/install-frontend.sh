set -eu

mkdir -p ../e2e/.tmp
flock ../e2e/.tmp/frontend-install.lock bash -c 'test -x node_modules/.bin/vite || npm ci'
