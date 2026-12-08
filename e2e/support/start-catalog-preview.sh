set -eu

bash ../e2e/support/install-frontend.sh
runtime_dir="../e2e/.tmp/${E2E_PREVIEW_NAME:-catalog}"
mkdir -p "$runtime_dir"
if [ ! -s "$runtime_dir/tls-cert.pem" ] || [ ! -s "$runtime_dir/tls-key.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' \
    -addext 'subjectAltName=IP:127.0.0.1' -keyout "$runtime_dir/tls-key.pem" -out "$runtime_dir/tls-cert.pem"
fi
npm run build -- --outDir "$runtime_dir/preview" --emptyOutDir
exec node ../e2e/support/catalog-preview.mjs
