# Named accounts and sessions

Provision the initial owner from a trusted terminal. From `backend/`, with the
same environment and database root as the API, run:

```sh
python -m domain.users owner "Store Owner"
```

For Compose, use `docker compose run --rm --no-deps api python -m domain.users
owner "Store Owner"` with the deployment's project and environment options.
Enter the password at the two hidden prompts. The command never overrides an
existing owner. Do not pass passwords on command lines or put them in source.

The owner creates and edits staff via `/api/v1/users`. `PUT /api/v1/users/backup`
accepts `{"user_id": <active staff id>}` or `{"user_id": null}` to revoke the
designation. Disabling designated staff revokes it; re-enabling them does not
restore it. The backup keeps the `staff` role and cannot manage accounts. Use
`require_current_count_approver(conn, user_id)` inside the same `BEGIN IMMEDIATE`
transaction that posts a count decision, before any mutation. A session's
`approve_counts` claim is for non-decision checks and can be stale for up to
five minutes.

The auth endpoints return `{user, capabilities, csrf_token}` on successful
login, renewal, and session reads. Keep the CSRF token in tab-scoped
`sessionStorage` if the UI needs to renew after a reload and access expiry, and
send it as `X-CSRF-Token` on authenticated writes, renewal, and logout. Remove
it on logout or session loss. If it is lost and the access JWT has expired,
sign in again. No access or renewal token belongs in script storage. The API
sets both credentials in `Secure`, `HttpOnly`, `SameSite=Strict` cookies; use
same-origin HTTPS for browser authentication.

Run one API worker. The in-memory JWT signing key and rate buckets reset on
restart; outstanding access JWTs cease working, but live sessions can renew.
The clean restore command removes all session rows before publishing the restored
file, preserving accounts, designation and audit history. Both pre-restore
cookies must fail after recovery.

Provisional `INVENTORY_AUTH_` settings pending ARC-OQ-006:

| Suffix | Default | Meaning |
| --- | ---: | --- |
| `RENEWAL_SECONDS` | 28800 | Absolute session lifetime; renewal rotates the secret, not the deadline |
| `LOGIN_WINDOW_SECONDS` | 60 | Login rate window length |
| `LOGIN_PER_USERNAME` | 8 | Attempts per normalized username per window |
| `LOGIN_TOTAL` | 100 | Total attempts per window, including unknown users |
| `MINIMUM_PASSWORD_LENGTH` | 15 | Minimum length for new or reset passwords |
