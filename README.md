# Smart Inventory & Expiry Management System

## Local preview

This baseline uses Node.js 20.19+ within the 20.x line (or Node.js 22.12+),
npm, React 19, TypeScript 5.9, Vite 8, and Python 3.12+ with a WAL-capable
SQLite build. These are engineering defaults pending ARC-OQ-002, not the
approved store-host specification.

Start the API in one terminal:

```sh
cd backend
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn api.main:app
```

In a second terminal, run `cd frontend`, `npm ci`, and `npm run dev`.
Open the URL printed by Vite. The page reports API availability through the
same-origin proxy; set `API_PROXY_TARGET` if the API is not on `127.0.0.1:8000`.
Use `npm run build` to produce the static frontend bundle. A deployment edge
must serve the frontend and proxy `/api/` and `/health/live` on the same HTTPS
origin; the Vite dev server is not a production edge. The pilot targets one
Docker Compose host with writable local volumes (not network storage) and
same-host Python jobs. This task does not provision the deployment or jobs.

## API and persistence

- `/api/health` and `/health/live` report process liveness only. The OpenAPI
  contract is at `/api/openapi.json`; enable interactive docs with
  `INVENTORY_DOCS_ENABLED=true`.
- Errors use `code` and `message`, with optional `field_errors`, `details`, and
  `request_id`. Use 401 for missing authentication, 403 for denied permissions,
  422 for invalid input, 409 for domain conflicts, and 503 with `Retry-After`
  for SQLite contention. The browser client accepts a session-supplied
  `csrfToken` option and sends `X-CSRF-Token` on writes.
- Startup applies the Alembic revisions. Run `python -m db.migrate` from
  `backend` to apply them separately. Use `write_transaction` for atomic writes
  and `read_snapshot` for related reads; do not commit inside either helper.
  Connections enable foreign keys and WAL and wait at most one second per
  SQLite busy wait.
- `INVENTORY_ENVIRONMENT` selects `development` (default), `rehearsal`, or
  `production`. SQLite files live under `<root>/<environment>/inventory.sqlite3`.
  Development defaults to `backend/data`; rehearsal and production require an
  absolute `INVENTORY_DATABASE_ROOT` pointing to their own writable local
  volume. Keep rehearsal and production volumes and credentials separate. No
  secrets are required by this scaffold; supply future secrets separately from
  the repository and data volumes. Tests use isolated temporary databases.
