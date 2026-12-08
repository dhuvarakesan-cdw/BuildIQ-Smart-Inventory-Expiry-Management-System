# Pilot release evidence

Use one restricted record per release candidate. This checklist defines the
evidence to collect, not a passing result. No pilot drill or release sign-off is
recorded for the deployment scaffold. Store sanitized evidence outside Git and
link to artifacts by opaque ID or access-controlled reference.

## Release gates

| Gate | Required evidence |
|---|---|
| Reproducible release | Commit, immutable release ID, frontend/backend image digests and base image versions, Compose/edge revisions, migration heads, environment separation, supported host and runtime versions (ARC-OQ-002). |
| Build and static checks | Frontend build and types, backend build/import, ESLint and Ruff results, reviewed configuration, and trusted HTTPS/same-origin smoke. |
| Test levels | Unit, API/database integration, concurrency and invariants, and browser end-to-end results for all Must workflows; attach failures, reruns and disposition. |
| Supply chain | Versioned SBOM for application dependencies and runtime images, dependency and image scanner/date/results. Block promotion for any unresolved High or Critical finding. Rebuild/rescan after fixes. |
| Operational checks | Pre-upgrade backup and rollback rehearsal; actual lost-host RPO/RTO and notification evidence per runbook. Confirm retention, custody, restore-hook command, stale-backup detection, and approved support and alternate coverage (ARC-OQ-007). |
| Representative usage | Owner-confirmed store SKU, history, concurrency and workload mix on the representative host. Capture posting/report latencies, job duration, contention and resource headroom. Document keyboard-only, focus, screen-reader and contrast checks. Agree measurable performance and accessibility targets with the sponsor/owner and engineering before testing (ARC-OQ-008); no assumed pass threshold. |
| Business readiness | Owner signs off on expiry time zone, local cutoff/boundary verification, thresholds and applicable approval policy; record approver and backup designation, effective authority and coverage without bypassing count locks or using shared credentials. |

## Must workflow evidence

Attach a test/evidence ID, sanitized result, and reviewer for each Must workflow
in the release's PRD traceability list. Include named login and role enforcement,
opening import review/disposition/posting, batches and stock movements including
actual-batch sales and expiry blocking, count lock and approved resolution,
ledger/cost reconciliation, dashboards/reports/alert evaluation, audit history,
and operational recovery. Include denial and failure paths: denied role or
revoked approver, duplicate or concurrent postings, unverified expiry policy,
and partial/invalid spreadsheet lines. Do not mark absent features as verified.

## Drill record

Record fault scenario and UTC fault/reopen times; isolated host/project and image
digests; last committed and last recovered business write (opaque IDs and UTC
times); actual loss/elapsed restore time versus **1 hour RPO** and **4 hours
RTO**; archive ID and validation outcomes; restored login, permitted posting,
balances, lock checks and old-session rejection. Include separate off-host
notification send/receive/ack times and escalation for host loss, stopped alert
evaluation, and failed transfer with receipt unchanged. Mark each scenario pass,
fail or pending; attach remediation and reruns before owner approval.

## Pilot KPI and Sign-off

- The owner sets comparable count samples (tracked SKUs, batches, cadence and
  inclusion/exclusion rules) and records pre-pilot baselines and numeric targets
  for both KPIs before measurement. Count a tracked SKU as discrepant if any
  counted batch differs; measure discrepant tracked SKUs divided by tracked SKUs
  counted using the same protocol in the baseline and pilot.
- Measure active staff effort for the comparable count/reconciliation workflow
  with named timing rules and units; exclude approval waiting time, not active
  work. Record baseline, target, observed values, sample dates and limitations
  for both KPIs. Agree backup approver availability and escalation without
  bypassing authorization or locks (ARC-OQ-009).
- Record Engineering Lead and Store Owner approvals with date, residual issues,
  expiry verification and rollback decision. Do not open the pilot before all
  Must gates pass. Do not expand until both KPI targets are met.
