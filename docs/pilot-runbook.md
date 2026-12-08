# Pilot deployment and recovery

**Readiness gate:** The defaults below are proposals for ARC-OQ-002 and
ARC-OQ-007. The Store Owner and Engineering Lead must confirm the supported
versions, host and separate rehearsal environment, tools, custody, schedules,
retention, notification, interruption procedure, and support coverage before the
recovery drill. Final drills require all Must features. Do not open the pilot
until the owner signs the actual evidence, including both RPO and RTO.

## Deploy on one host

1. Provision an owner-managed Linux host with Docker Engine and Compose v2,
   BuildKit, local WAL-capable storage (not NFS), encrypted disks, synchronized
   UTC clocks, DNS, and a trusted TLS certificate. Allow ingress on 443 only;
   use a separate authenticated administrative path. Allow backup SFTP egress
   to the verified receiver. The edge serves the Vite build and proxies the API
   on the same origin. API and job containers publish no host ports.
2. From the repository root, build release candidates with
   `docker build -f frontend/Dockerfile -t inventory-edge:<release> .` and
   `docker build -f backend/Dockerfile -t inventory-backend:<release> .`.
   Baseline image families are Node 22, Nginx stable and Python 3.13 Bookworm.
   Record resolved versions, image digests, source commit, Compose/edge config
   revision and Alembic heads in the release record. Push approved immutable
   images to an owner-accessible registry and keep rollback images available.
3. Create a restricted Compose env file **outside Git** per environment. Set
   `INVENTORY_ENVIRONMENT` to `production` or `rehearsal`, `INVENTORY_RELEASE`
   to the recorded immutable release ID, and `EDGE_IMAGE` and `BACKEND_IMAGE`
   to their matching digest references. Set `TLS_DIR`, `OPS_TOKEN_FILE`, and
   `BACKUP_CONFIG_DIR` to absolute host paths outside Git. The edge reads
   `fullchain.pem` and `privkey.pem` from `TLS_DIR`; replace and reload before
   expiry. Use separate project names, DNS/certificates, credentials (including
   application/session secrets), volumes, receiver inboxes, and monitor channels.
   Run rehearsal on a separate host if production already owns port 443.
4. Create a random 32-byte hex bearer token (e.g. `openssl rand -hex 32`) for
   each monitor and provision copies to the corresponding API and off-host
   monitor only. The API runs as UID/GID 10001; make the mounted token and
   backup config readable by that UID, not world-readable. Compose's file-backed
   secrets use host file permissions. Do not use a token as an application
   credential. Rotate by replacing the files on both systems and recreating
   the API container to remount the Compose secret.
5. Use `docker compose --env-file "$ENV_FILE" -p "$PROJECT" config -q`, then
   `docker compose --env-file "$ENV_FILE" -p "$PROJECT" up -d api edge`.
   Confirm `https://<host>/`, `/health/live` and `/api/health` externally.
   Public health returns exactly `{"status":"ok"}` and does not indicate
   readiness. An unauthenticated request to `/api/v1/ops/freshness` returns
   a generic 401. Check trusted HTTPS and verify no backend port is published.

## Encrypted backup and schedules

- The owner maintains an OpenSSH SFTP device at another location, on a separate
  failure domain. Give each environment a dedicated chrooted SFTP-only account
  with a restricted key and a dedicated writable inbox as its initial directory
  (e.g. `internal-sftp -d /incoming`). No shell or forwarding. Verify the host key
  fingerprint out of band. In `BACKUP_CONFIG_DIR` supply an `ssh_config` with a
  `Host backup-target` entry, `HostName`, `User`, `IdentityFile /run/backup/identity`,
  `UserKnownHostsFile /run/backup/known_hosts`, `StrictHostKeyChecking yes`,
  `BatchMode yes`, and `IdentitiesOnly yes`. Keep `identity` owner-only for UID
  10001. Never use the SSH auth key as the recovery key.
- Generate an `age` key pair under owner control. Only the public recipient
  belongs in `BACKUP_CONFIG_DIR/recipient.txt`. Keep the recovery identity in a
  separate owner-controlled vault with an offline emergency copy, **not** on the
  pilot host, monitor or receiving device. Document authorized custodians and
  emergency retrieval (including absence cover); test access during the drill.
  Keep old recovery identities until every artifact encrypted to them expires.
- Schedule the following one-shot command using a host systemd timer at minute
  `00`, `20` and `40` UTC (set `Persistent=true`, no randomized delay, service
  timeout 16 minutes). The Compose service imposes its own 15-minute limit;
  overlapping backups fail closed. Check logs and retry promptly after repair.

  ```sh
  docker compose --env-file "$ENV_FILE" -p "$PROJECT" run --rm --no-deps -T backup
  ```

- Budget at most 15 minutes total, including up to 10 minutes for transfer;
  one missed 20-minute slot then gives a worst-case age near 55 minutes if the
  next delivery meets budget. This is not a guarantee under repeated failures.
  Size `BACKUP_TMPFS_SIZE` for at least three times the largest database plus
  overhead, vet memory/swap (disable or encrypt swap), and measure both timings
  under representative writes. The backup takes a SQLite snapshot and checks
  integrity/FKs; the encrypted archive includes creation time, format, release,
  schema revisions, environment and database digest. No plaintext is mounted on
  or transmitted to the receiver. Require a receiver supporting SFTP file fsync;
  verify successful upload/rename acknowledgments and receiver storage durability
  in rehearsal. Only then use the `.age` filename as a recoverable artifact;
  `.partial` files are never candidates. Failed transfers leave the marker
  unchanged. Plaintext staging stays on container tmpfs and is removed before
  upload; removing the container also removes staging after abrupt failure.
- Record the encrypted artifact ID/run ID, receiver confirmation, elapsed
  transfer and integrity outcome without storing payloads in logs. Rehearse
  decrypt, digest/revision/integrity/FK checks on an isolated inventory volume
  monthly and before each release. Provision redundant receiver storage and
  verify retention and nonzero disk headroom; do not erase the latest known-good
  backup during pruning.

## Independent monitoring and retention

- Run `backend/ops/monitor.py` (stdlib Python) on an owner-managed host outside
  the store/network via its own systemd timer every five minutes, with a two-minute
  service timeout. Set `PILOT_ORIGIN` to the trusted HTTPS origin without a path,
  `MONITOR_TOKEN_FILE` to its restricted bearer file, and `NOTIFY_URL` and
  `NOTIFY_TOKEN_FILE` to a separate HTTPS notification service (e.g. a private,
  write-authorized ntfy topic and its scoped access token). Subscribe the owner
  and designated alternate on their independent devices. Never put tokens in
  command arguments, URLs, evidence or logs.
- Check public HTTPS and authenticated freshness separately on each run.
  Alert on downtime, failed auth/probe, missing data, invalid clock readings,
  alert evaluation age ≥15 minutes, receipt age ≥60 minutes or confirmed
  snapshot age ≥50 minutes (leave room for the next poll before the RPO).
  FEAT-004 schedules same-host Python evaluations every five minutes and calls
  `ops.state.record_alert_evaluation` only after success commits. No fabricated
  heartbeat: until FEAT-004 is wired, expect a missing evaluation alert.
- Repeat unresolved alerts each poll. The owner acknowledges within 10 minutes;
  the alternate calls if unacknowledged and contacts Engineering Lead for
  immediate response on outage or RPO risk. Monitor the off-host timer and
  notification channel independently (dead-man alert or provider health check),
  and record acknowledgement/alternate calls in the drill. If store connectivity
  fails, stop online posting, use the owner's approved interruption procedure,
  and reconcile queued manual records against actual batches and active locks
  after reopening; no offline posting or policy bypass.
- Proposed schedule on the receiver: 7 days all confirmed ciphertexts, then
  one verified daily copy for 30 days, and staged partials for at most 24 hours
  (never prune in-flight uploads). Protect release rollback snapshots until the
  owner signs off. Retain sanitized operational logs 14 days in restricted owner
  storage, ship before the local 5 × 10 MB per-container ring rotates. Retain
  restricted original imports 30 days unless owner policy calls for longer;
  never send their contents to logs. Keep evidence/SBOMs with release records.
  **Never automatically purge ledger or business audit records.**
- Edge/API share a generated `X-Request-ID`; correlate request duration/status,
  denials and SQLite contention. For FEAT-004 and stock handlers, emit fixed
  event/outcome labels with `run_id` or `request.state.request_id`, and use only
  opaque operation IDs. Backup logs track stage/outcome by `run_id`. Do not log
  headers, query strings, credentials, raw spreadsheet data, supplier contacts,
  arbitrary exception messages or user-input identifiers. Restrict access to logs.

## Lost-host recovery and evidence

1. Simulate host loss in rehearsal. Note UTC failure time, last committed
   representative write and notification time; block production ingress/writes
   until reopening is authorized. Start the RTO clock at simulated failure.
2. On a clean host, select the last confirmed `.age` artifact and deploy the
   **matching** immutable images and configuration for its original environment.
   Keep the edge and API stopped. For a drill use an isolated network/project
   and suppress all outbound business notifications. If using a production
   artifact, use the original environment value in this *isolated* project to
   pass the archive check; do not reuse production credentials. Retrieve the
   owner-held key independently. Mount ciphertext and the temporary identity
   directory read-only, readable by UID 10001. Restore into a new local volume:

   ```sh
   docker compose --env-file "$ENV_FILE" -p "$PROJECT" run --rm --no-deps -T \
     -v "$ARTIFACT_DIR:/recovery/artifacts:ro" \
     -v "$IDENTITY_DIR:/recovery/identity:ro" \
     restore python -m ops.restore /recovery/artifacts/<confirmed-file>.age \
     --identity /recovery/identity/age-key.txt
   ```

   Stage the temporary key on protected memory-backed storage if possible;
   unmount and remove it immediately after the restore. The restore refuses an
   existing database, WAL, journal, or old freshness state and checks the
   digest, release, environment, schema heads, SQLite integrity and FKs before
   publishing. Preserve damaged or incompatible volumes for investigation;
   never remove them to reuse a project volume in place.
3. Keep the edge and API stopped until `ops.restore` succeeds. It removes all
   restored session rows before publishing the database; the restarted API also
   generates a new JWT signing key. Verify that pre-restore cookies cannot access
   or renew a session. If restore or either check fails, keep normal ingress
   closed.
4. Before starting the API and edge, restrict TCP 443 at the upstream network
   firewall (before Docker port forwarding). Allow only the recovery operator's
   dedicated source address. Deny all other IPv4 and IPv6 sources and keep any
   alternate ingress paths closed. If that isolation is unavailable, do not
   start the edge. From the recovery operator's workstation, verify trusted TLS
   on the configured hostname after startup; from a non-allowlisted network,
   verify the port is unreachable. Stop the edge if either check fails.

   ```sh
   docker compose --env-file "$ENV_FILE" -p "$PROJECT" up -d api edge
   ```

   While ingress is restricted, verify that both old token types are rejected.
   Check SQLite integrity, representative SKU/batch balances against ledger and
   costing, pending count locks and authorized resolution, and the last recovered
   business write. Verify a fresh login and one permitted posting, and reject a
   blocked write. Start the jobs and confirm new freshness readings; never copy
   historical heartbeat markers into the fresh volume. Keep the restriction in
   place until the owner approves reopening based on signed evidence. Only then
   restore normal ingress and record elapsed time through service readiness and
   reopening approval. For an isolated drill, leave ingress restricted.
5. Run separate failure scenarios: HTTPS unavailable, evaluator stopped,
   and receiver unreachable while API remains up (observe unchanged receipt
   and stale snapshot). Capture off-host notifications reaching owner and alternate
   without the app host sending them; restore normal operation and verify signals.

Record one row per drill in restricted release evidence. Do not put record
payloads, identities, keys, customer/supplier data or original imports here.

| Evidence field | Required observation |
|---|---|
| Failure simulated | Scenario, UTC fault/reopen time, isolated project, release digest and archive ID |
| Recovery point | Last pre-failure committed write and last recovered write (UTC and opaque refs); loss window ≤1 hour, using timed sentinel writes in rehearsal |
| Recovery time | Elapsed from fault to restored, verified service ≤4 hours, including key retrieval, restore and login/posting |
| Restored functionality | SQLite/FKs and revisions, sample balances and count locks, access/renewal rejection, permitted posting and blocked posting |
| Independent notification | Off-host monitor run, condition, send/receive/ack times and channel for each scenario; alternate escalation outcome |
| Approval | Operator, restricted evidence links, owner sign-off and remediation for any failure |

## Schema changes and rollback

Restore a recent encrypted backup in isolation at the old release and rehearse
the migration to the candidate, checking the data and workflows above. At rollout
freeze ingress writes and stop scheduled writers; create and verify a new off-site
backup from the old release, including a restore integrity check, **before**
starting an image that applies migrations on startup. Keep the service frozen
through smoke and owner approval. If the migration is incompatible or fails,
stop all writers, preserve the candidate volume, return to both old image digests
and config, restore the verified pre-upgrade snapshot into a fresh volume, and
repeat session invalidation and recovery checks. If post-upgrade writes occurred,
reconcile separately with the owner before rollback or reopening; never silently
discard them.
