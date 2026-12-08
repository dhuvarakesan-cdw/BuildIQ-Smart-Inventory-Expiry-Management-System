# Architecture Requirements Document (ARD)

## Document Metadata

- **Product/Application:** Smart Inventory & Expiry Management System
- **Document ID:** ARD-SIEM
- **Version:** TBD (ARC-OQ-001)
- **Status:** Draft
- **Architecture Owner:** TBD (ARC-OQ-001)
- **Contributors:** TBD (ARC-OQ-001)
- **Last Updated:** TBD (ARC-OQ-001)
- **Reference PRD:** `PRD.md`

---

## 1. Architecture Summary

The pilot is a single-store web application operated by the store owner on one Docker Compose host with a public HTTPS endpoint. React presents store workflows, FastAPI enforces business rules and permissions, SQLite is the system of record, and scheduled Python jobs maintain in-app alerts. The stock ledger is append-only. Each posted movement updates balances and receipt-cost allocations in the same SQLite transaction, so staff can trust current stock and the owner can trace how it changed.

The design prioritizes reconciliation accuracy, prevention of negative stock, count locks, and owner-verified expiry enforcement. A host outage interrupts online operations; recovery uses encrypted SQLite backups on a separate owner-managed device at another location. The pilot starts after core acceptance tests pass, not on a fixed date. Expansion requires both reconciliation KPIs to meet the owner’s agreed targets.

## 2. Architecture Drivers

- PRD-FR-001, PRD-FR-002, PRD-FR-003 — Manage catalog, suppliers, named users, and backup approval authority without losing historical links.
- PRD-FR-004 — Post valid opening rows without a launch-day physical count; isolate invalid rows and prevent duplicate posting during correction.
- PRD-FR-005, PRD-FR-006, PRD-FR-007 — Post individual sales and other movements without negative balances, honor staff-confirmed batches, and prevent movements against stock locked by a pending count.
- PRD-FR-008, PRD-FR-009, PRD-NFR-002 — Enforce a verified store-local expiry policy on sale posting independently of scheduled alerts; keep expired stock visible and removable as waste.
- PRD-FR-010, PRD-FR-011 — Produce consistent operational reports and receipt-cost valuation; movement analytics are Should priority and depend on an agreed classification rule.
- PRD-NFR-001 — Enforce permissions on the server, including when the API is called directly.
- CON-001, CON-002, CON-003, CON-004 — Single-location grocery and convenience pilot, mandated stack, owner verification before sales, and acceptance- and KPI-based rollout gates.

## 3. Architecture Principles

1. Treat the posted movement ledger as authoritative stock history; treat balances and remaining cost layers as transactionally maintained state.
2. Enforce stock, expiry, and approval rules at the point of the write. Neither a browser suggestion nor a scheduled job can authorize a sale.
3. Reuse established repository and platform patterns where appropriate.
4. Keep presentation, orchestration, domain, integration, and persistence concerns separated.
5. Prefer a deployment the store owner can operate, restore, and rehearse over an architecture that requires multiple application hosts.

## 4. System Context

### 4.1 Actors

- **Store owner / administrator:** Operates the host, provisions users, designates a backup approver, verifies the expiry cutoff, reviews imports, resolves counts, and views reports.
- **Inventory staff:** Record receipts, individual sales, damage and removals; submit counts; monitor availability and expiry.
- **Designated backup approver:** Resolves pending counts when the owner is unavailable; designation does not itself grant general administrative access.
- **Store owner as recovery operator:** Maintains the off-host backup device, separately held recovery key, and independent monitoring; performs recovery drills.

### 4.2 External Systems

| ID | System | Purpose | Interface | Owner |
|---|---|---|---|---|
| EXT-001 | Store opening spreadsheet | Supply opening SKU and batch balances without a launch-day physical count | Owner uploads file over HTTPS; format and mapping TBD (ARC-OQ-003) | Store owner |
| EXT-002 | Off-site backup device | Retain encrypted SQLite backup files independently of the application host | Authenticated file transfer; protocol and schedule TBD (ARC-OQ-007) | Store owner |
| EXT-003 | Off-host monitor | Detect public endpoint downtime, stale alert evaluations, and missing or stale backups | HTTPS health probe and authenticated freshness checks (assumption); mechanism and notification delivery TBD (ARC-OQ-007) | Store owner |

No POS, external identity provider, or multi-store service is part of the pilot. Existing count records and timing logs are inputs to pilot evaluation, not required runtime integrations.

## 5. Technology Stack

| Layer | Technology | Version/Constraint | Rationale |
|---|---|---|---|
| Frontend | React, TypeScript, CSS / Material UI | Repository-supported React stack; exact versions TBD (ARC-OQ-002) | Standard frontend technology stack; typed forms and consistent controls for daily workflows. |
| Backend | Python, FastAPI, REST | Repository-supported FastAPI stack; exact versions TBD (ARC-OQ-002) | Standard backend API technology stack; one server-side entry point for validation and authorization. |
| Data | SQLite | Persistent local storage on the application host; runtime version TBD (ARC-OQ-002) | Atomic stock writes and an owner-operable backup and restore model for one store. |
| Background processing | Scheduled Python jobs | Same host; exact alert schedule TBD (ARC-OQ-005) | Evaluate stock and expiry alerts without putting the scheduler in the sale-posting path. |
| Hosting | Docker Compose on one store-managed host | Public HTTPS; host and edge software versions TBD (ARC-OQ-002) | Reproducible self-hosted deployment with a single local SQLite database. |

## 6. Logical Architecture

### 6.1 Components

| ID | Component | Responsibility | Inputs | Outputs | Dependencies | Repository Area |
|---|---|---|---|---|---|---|
| COMP-001 | Web UI | Present role-appropriate forms, count review, dashboard, and reports | User actions and REST responses | Validated input requests and visible outcomes | COMP-002 | TBD (ARC-OQ-002) |
| COMP-002 | FastAPI application | Route REST requests; authenticate and authorize; orchestrate catalog, supplier, import, settings, and reporting workflows | HTTPS requests, session credentials, opening files | Typed results and actionable errors | COMP-003, COMP-004, COMP-005 | TBD (ARC-OQ-002) |
| COMP-003 | Inventory and reconciliation domain | Enforce batch eligibility, posting, count locks, variance adjustments, and cost allocation | Validated commands, current records, store-local policy | Posted events, balance and cost updates, or a rejection | COMP-004 | TBD (ARC-OQ-002) |
| COMP-004 | SQLite persistence | Persist business records, audit history, identity/session state, and alert projections; provide transaction boundaries and consistent reads | Queries and transactional write sets | Committed records, snapshots, and constraint conflicts | Local persistent volume | TBD (ARC-OQ-002) |
| COMP-005 | Inventory health and reporting | Share stock, expiry, and valuation definitions across dashboard and reports; run scheduled alert evaluation | Stock snapshots, policy, thresholds, reporting filters | Dashboard and reports, current alert state, scheduler freshness | COMP-004 | TBD (ARC-OQ-002) |
| COMP-006 | Deployment, backup, and health tooling | Terminate public HTTPS, expose minimal health signals, and produce and transfer recoverable backups | HTTPS traffic, configuration, SQLite snapshots, job status | Proxied traffic, encrypted off-site files, and health signals | COMP-002, COMP-004, COMP-005, EXT-002, EXT-003 | TBD (ARC-OQ-002) |

### 6.2 Data Flow

1. The browser loads the app over HTTPS and calls the REST API. FastAPI validates the session token and permissions before returning protected data or dispatching a command.
2. An opening upload creates a reviewable import. Valid rows post through the inventory domain; held rows do not affect stock or valuation. Correcting a held row revalidates and posts it at most once; dismissing it preserves the reason without posting.
3. For a dated sale, the API suggests the earliest-expiring eligible batch. Staff confirm or override it with the batch actually sold. The posting transaction rechecks verification, expiry, lock, and quantity for that selection; it does not substitute another batch. Ledger, balances, and cost allocations commit together or not at all.
4. A submitted count captures recorded and observed quantities and locks the counted scope in one transaction. Every stock-changing path, including later import posting, respects the lock. The owner or authorized backup approves or rejects; approval posts the variance at most once, and either decision releases the lock atomically. Unrelated scopes can continue operating.
5. Dashboard and reports read consistent snapshots and share valuation and eligibility rules. The scheduler persists advisory alert state; stale alert state never overrides live expiry enforcement. Expired positive stock remains visible and may be posted as waste, subject to movement locks.
6. Backup tooling creates a consistent SQLite snapshot, encrypts it before transfer, and records successful delivery to the off-site device. The off-host monitor checks service and job freshness independently of the application host.

## 7. Architecture Decisions

### ARD-DEC-001 — Single-host deployment with separated application modules

- **Status:** Accepted for the host and deployment model; module boundaries are proposed in Section 6.
- **Related Requirements:** PRD-FR-005, PRD-FR-009, PRD-FR-010, PRD-NFR-001

**Decision:** Run the web app, FastAPI, scheduled jobs, and SQLite on one store-managed Docker Compose host with public HTTPS. Keep the inventory domain distinct from API and persistence code; SQLite remains on local persistent storage.

**Rationale:** Supports the mandated stack and owner-operated pilot without a second application host or a network database.

**Consequences:** The host is a single point of service interruption, and SQLite writers serialize. Monitor contention and test on the actual pilot host before launch.

**Alternatives Considered:** Delivery-team hosting and store-network-only access were not selected. Separate domain services are not needed to meet the agreed pilot scope (assumption).

### ARD-DEC-002 — Append-only ledger and atomic inventory writes

- **Status:** Accepted
- **Related Requirements:** PRD-FR-004, PRD-FR-005, PRD-FR-006, PRD-FR-007, PRD-FR-010

**Decision:** Append a stock movement and update balances and cost allocations in the same SQLite write transaction. Read the authoritative state for lock, quantity, and eligibility checks within the posting boundary, not before it. Capture a count’s balance and lock atomically. Resolve its decision, variance, and unlock atomically. Use database uniqueness for one posting per accepted opening row and at most one adjustment per count (implementation assumption).

**Rationale:** Prevents partial postings, overselling under concurrency, and divergence between history, balances, and valuation.

**Consequences:** Keep write transactions short; reject or retry transient contention without duplicate effects. Reconcile ledger, balances, and remaining layers in integrity tests.

**Alternatives Considered:** Replaying the ledger for every balance read was not selected; maintained balances make daily reads simpler while the ledger remains available for reconciliation.

### ARD-DEC-003 — Staff-confirmed batch selection and FIFO cost allocation

- **Status:** Accepted
- **Related Requirements:** PRD-FR-006, PRD-FR-008, PRD-FR-010

**Decision:** Suggest the earliest-expiring eligible batch; deduct only from the staff-confirmed eligible batch. Separately, consume the oldest receipt-cost layer first within the undated SKU or selected dated batch. Use recorded receipt and opening costs; imported units without recorded cost use the product purchase price. Cost capture timing and other unresolved cost cases are in ARC-OQ-004.

**Rationale:** Batch selection reflects the stock actually sold; FIFO determines which costs remain without requiring staff to select accounting layers.

**Consequences:** Preserve remaining quantity and cost per layer. A batch choice does not authorize consumption from any other batch. A deterministic order for equal receipt timestamps is an implementation assumption; use a stable posting sequence.

**Alternatives Considered:** Automatic batch substitution conflicts with actual-batch tracking. Newest-first costing and manual layer selection were not selected.

### ARD-DEC-004 — Named accounts and short-lived browser JWTs

- **Status:** Accepted, subject to the approved count-approval rule in ARD-SEC-002.
- **Related Requirements:** PRD-FR-003, PRD-FR-007, PRD-NFR-001

**Decision:** Use application-managed named password accounts, rate-limited sign-in, and five-minute JWT access tokens in secure HttpOnly browser cookies. Check account status and role at renewal. For count decisions, require current approval authority when posting the decision: a revoked backup cannot resolve a count unless still authorized as owner.

**Rationale:** Supports owner-managed accounts without an external provider and bounds stale claims without weakening the approved count-approval guard.

**Consequences:** Other access based on previously issued claims may persist until token expiry, up to five minutes. Password-only public access leaves residual account-takeover risk. Renewal policy and sign-in limits are TBD (ARC-OQ-006).

**Alternatives Considered:** Live account and role checks on every protected request and MFA during the pilot were not selected. The live count check is required by PRD-FR-003, not a general replacement for the agreed JWT policy.

### ARD-DEC-005 — Scheduled alerts and live expiry enforcement

- **Status:** Accepted
- **Related Requirements:** PRD-FR-008, PRD-FR-009, PRD-NFR-002

**Decision:** Evaluate sale eligibility server-side against the current owner-verified store time zone and cutoff. Use scheduled Python jobs for in-app alerts and reorder reminders. Use shared expiry and stock definitions, and a shared valuation calculation for dashboard and reports.

**Rationale:** A delayed job may postpone a notification but cannot permit an expired sale or change the meaning of valuation.

**Consequences:** Monitor job freshness separately; the exact warning and evaluation rules remain open in ARC-OQ-005.

**Alternatives Considered:** Using cached alert status to authorize sales was rejected because it cannot reliably enforce the local-date boundary.

### ARD-DEC-006 — Off-site recovery and rehearsed upgrades

- **Status:** Accepted
- **Related Requirements:** PRD-FR-004, PRD-FR-005, PRD-FR-007, PRD-NFR-002

**Decision:** Automate encrypted SQLite backup files to a separate owner-managed device at another location. Keep the recovery key separate from both devices. Version-control Compose configuration, rehearse upgrades in an isolated test environment, and take a verified pre-upgrade backup for schema-changing releases.

**Rationale:** A host failure must not destroy the only recoverable copy, and schema rollback must not depend on a new application image being backward compatible.

**Consequences:** The owner must maintain off-site storage, credentials, key access, restore instructions, and monitoring. A rollback from a snapshot loses writes after that snapshot; use a maintenance window with writes paused for schema changes (assumption).

**Alternatives Considered:** Owner-managed cloud object storage and unrehearsed in-place upgrades were not selected. Copying a live SQLite file without a consistent snapshot is not a recovery strategy.

### ARD-DEC-007 — Pilot retention and release evidence

- **Status:** Accepted
- **Related Requirements:** PRD-FR-004, PRD-FR-005, PRD-FR-007, PRD-NFR-001, PRD-NFR-002

**Decision:** Keep the stock ledger and business audit history for the full pilot without automatic deletion. Configure separate retention limits for encrypted backups, operational logs, and original import files. Require the release checks in Section 14.

**Rationale:** Reconciliation and policy review need complete business history; operational artifacts do not need the same lifecycle.

**Consequences:** Track storage growth and set retention limits before pilot readiness (ARC-OQ-007). Preserve row-level business audit evidence independently of original file retention.

**Alternatives Considered:** Expiring business history during the pilot and retaining every operational artifact indefinitely were not selected.

## 8. API and Integration Architecture

REST resource names and the `/api/v1` prefix below are proposed contracts (assumption); schemas and final paths are TBD (ARC-OQ-002). For state-changing requests, use structured validation errors and distinguish authorization failures, business conflicts, and temporary service contention. Retryable stock commands carry a stable request ID: an identical retry returns the original outcome; reuse with a different payload is rejected (assumption).

### ARD-API-001 — Identity, catalog, suppliers, and settings

- **Type:** REST
- **Operation/Topic:** `/api/v1/auth`, `/api/v1/products`, `/api/v1/categories`, `/api/v1/suppliers`, `/api/v1/users`, `/api/v1/settings`
- **Provider:** COMP-002
- **Consumers:** COMP-001
- **Authentication:** Rate-limited credential sign-in; secure session cookies on protected calls. Management and verification require owner permission.
- **Versioning:** Proposed REST version prefix and published OpenAPI contract.

**Request/Input Contract:** Named credentials and session lifecycle requests; typed catalog and supplier records, role changes, thresholds, and store time zone and expiry verification.

**Response/Output Contract:** Session outcome, authorized resource records, or role and policy update confirmation.

**Error Handling:** Avoid revealing account existence at sign-in; deny unauthorized access without state change. Reject invalid policy or catalog input with actionable field details.

### ARD-API-002 — Opening stock and row review

- **Type:** REST / File
- **Operation/Topic:** `POST /api/v1/opening-imports`; review, correct, or dismiss rows under `/api/v1/opening-imports`
- **Provider:** COMP-002
- **Consumers:** COMP-001, EXT-001 via owner upload
- **Authentication:** Owner session and permission.
- **Versioning:** REST version prefix and versioned import mapping (assumption); file contract TBD (ARC-OQ-003).

**Request/Input Contract:** Opening file, import identity, row correction or dismissal reason.

**Response/Output Contract:** Import record and row-level posted, held, or dismissed outcomes, with error details and links to posted movements.

**Error Handling:** Invalid rows do not post; corrected rows revalidate and post once. Retry after interruption does not repost accepted rows. Whole-file parsing failures are distinct from held row errors.

### ARD-API-003 — Movements and reconciliation

- **Type:** REST
- **Operation/Topic:** `/api/v1/movements`, `/api/v1/sale-batch-suggestions`, `/api/v1/counts` and count decision operations
- **Provider:** COMP-002, backed by COMP-003
- **Consumers:** COMP-001
- **Authentication:** Session and operation-specific role; current owner or backup authority for count decisions.
- **Versioning:** Proposed REST version prefix and published OpenAPI contract.

**Request/Input Contract:** Movement type, SKU, quantity, actual batch when applicable, supplier and receipt cost for receipts, and request identity. Counts carry observed quantities and counted scopes; decisions identify the pending count and disposition.

**Response/Output Contract:** Eligible batch suggestion, committed movement and resulting balance, or count state and authorized decision details.

**Error Handling:** Return distinct reasons for insufficient stock, a count lock, expiry, missing verification, or an already resolved count. No partial posting or silent batch substitution. Recheck normal conditions when a blocked sale is retried.

### ARD-API-004 — Dashboard, alerts, and reports

- **Type:** REST
- **Operation/Topic:** `GET /api/v1/dashboard`, `GET /api/v1/alerts`, `GET /api/v1/reports/{report}`
- **Provider:** COMP-002, backed by COMP-005
- **Consumers:** COMP-001
- **Authentication:** Session with report- or dashboard-specific permissions.
- **Versioning:** Proposed REST version prefix and published OpenAPI contract.

**Request/Input Contract:** Relevant report, SKU, supplier, batch, and period filters; fast/slow analytics criteria TBD (ARC-OQ-005).

**Response/Output Contract:** Authorized stock and movement records, alert state, and valuation computed from a consistent snapshot per response. Distinguish available stock from expired stock on hand.

**Error Handling:** Invalid filters return validation details; forbidden fields or reports are not exposed. Expose stale alert evaluation status without using it as a stock authorization decision (assumption).

### ARD-API-005 — Backup transfer and health signals

- **Type:** File / REST
- **Operation/Topic:** Encrypted snapshot transfer to EXT-002; `GET /health/live` and restricted freshness signals for EXT-003 (assumption)
- **Provider:** COMP-006; EXT-002 receives encrypted files and supplies delivery evidence.
- **Consumers:** EXT-002, EXT-003, store owner
- **Authentication:** Dedicated authenticated transfer and restricted monitor credentials; any public probe exposes minimal liveness only (assumption).
- **Versioning:** Backup format, schema compatibility metadata, and monitor signal contract documented in the operating runbook (assumption); details TBD (ARC-OQ-007).

**Request/Input Contract:** Consistent SQLite snapshot, backup creation timestamp and integrity metadata; monitor probes and backup-delivery freshness checks.

**Response/Output Contract:** Confirmed encrypted file delivery plus operational status and last-success signals; no inventory or identity records in health output.

**Error Handling:** A failed transfer cannot advance backup freshness. Failed probes and stale jobs or backups must surface in off-host alerts. Verify backup integrity during recovery drills.

## 9. Data Architecture

Live business records and session state reside in SQLite. Alert and report read models are derived, not alternate stock systems of record. Classification labels below are architecture assumptions pending owner and security review (ARC-OQ-006).

| ID | Entity | Purpose | System of Record | Classification | Retention | Key Relationships |
|---|---|---|---|---|---|---|
| DATA-001 | Products, categories, and suppliers | Identify SKUs, thresholds, prices, and supplier links | SQLite | Confidential | Preserve records and historical links used by pilot transactions; lifecycle TBD (ARC-OQ-007) | Products link to categories, suppliers, batches, and movements |
| DATA-002 | Batches, balances, movements, and receipt-cost layers | Record stock history and maintain current quantities and valuation | SQLite; ledger is authoritative for posted movements | Confidential | Ledger retained throughout pilot without automatic deletion; retain related records needed to explain it | Batch belongs to SKU; layers link to receipt, opening, or other valued additions; movement links to actor and source |
| DATA-003 | Physical counts, locks, and decisions | Capture observed and recorded stock and authorize adjustments | SQLite | Confidential | Retain count and decision history throughout pilot; active locks end on resolution | Count links to SKU or batch, submitter, approver, and any adjustment |
| DATA-004 | Import and row-review records | Trace accepted, held, corrected, and dismissed opening rows | SQLite for row business evidence; original file is a separate artifact | Confidential | Business history retained throughout pilot; original file retention configured separately (ARC-OQ-007) | Row links to import, review actor, and at most one opening movement |
| DATA-005 | Accounts, privileges, and sessions | Authenticate named users and enforce permissions | SQLite | Restricted | Session expiry and account lifecycle TBD (ARC-OQ-006); preserve identities needed by business audit | Actor links to movements and decisions; user links to privileges and renewable session state |
| DATA-006 | Expiry policy and business audit events | Evidence settings, verification, and protected business decisions | SQLite | Confidential | Full pilot; no automatic deletion of business audit history | Verification links cutoff, time zone, verifying owner, and timestamp |
| DATA-007 | Alert projections and job status | Supply in-app notifications and freshness evidence | SQLite for persisted projections; source records remain authoritative | Internal | Recompute derived state as needed; operational history retention TBD (ARC-OQ-007) | Alerts link to SKU or batch and evaluation time |
| DATA-008 | Encrypted backup artifacts and operational logs | Recover SQLite and diagnose service issues | EXT-002 for off-site backups; host logging for operations | Restricted backups; Internal sanitized logs | Separate configurable limits TBD (ARC-OQ-007) | Backups link to creation and delivery evidence; logs use correlation IDs |

### Data Migration

- **Required:** Yes.
- **Approach:** The owner uploads the opening spreadsheet. Persist the import identity and row decisions; post valid balances and batch details as supplied, without requiring a launch-day count. Hold duplicate or otherwise invalid rows without stock or value effects. Allow the owner to correct and revalidate individual rows or dismiss them with a reason. Preserve posting links after original file expiry. Reconcile balances through physical counts during the pilot. Source mapping, duplicate identifiers, fractional units, and import sequencing are TBD (ARC-OQ-003).

## 10. Security Architecture

### ARD-SEC-001 — Public HTTPS and named browser sessions

- **Related Requirements:** PRD-FR-003, PRD-NFR-001

The implementation must:

- Terminate public traffic over HTTPS and prevent direct public access to SQLite and internal services. Use named password accounts, sign-in rate limiting, and five-minute access JWTs in `Secure`, `HttpOnly` cookies; protect cookie-authenticated writes against CSRF (implementation assumption).
- Validate token signature and expiry server-side; recheck account eligibility and role on renewal. Apply role checks before returning protected data or changing state.

The implementation must not:

- Expose JWTs to browser scripts or store them in browser local storage; log credentials, tokens, or signing keys; or add MFA as a pilot requirement contrary to the sign-in decision.

### ARD-SEC-002 — Approval authority and auditability

- **Related Requirements:** PRD-FR-003, PRD-FR-004, PRD-FR-007, PRD-NFR-001

The implementation must:

- Authorize approval and rejection against current owner or backup authority when the decision posts. Record the decision, actor, time, and linkage to any adjustment. Retain import review, role changes, and other business audit events for the full pilot.

The implementation must not:

- Let staff bypass a count lock or allow a revoked backup to resolve a count merely because the access JWT still carries the former role.

### ARD-SEC-003 — Verified expiry policy

- **Related Requirements:** PRD-FR-008, PRD-FR-009, PRD-NFR-002

The implementation must:

- Require the owner to verify that the store-wide cutoff matches applicable local rules and store policy before enabling sales. Retain the cutoff, store time zone, verifying owner, and verification timestamp. Verification must match the current policy; changing the cutoff or time zone requires verification for the new policy.
- Check the store-local boundary at sale posting. For start-of-date, block from the start of the printed date; for end-of-date, block from the start of the following local date. Retain visibility and waste removal for expired stock, subject to count locks.

The implementation must not:

- Infer the applicable law, enable sales on unverified policy, or use a stale job result to permit a sale.

### ARD-SEC-004 — Backup confidentiality and release integrity

- **Related Requirements:** PRD-NFR-001, PRD-NFR-002

The implementation must:

- Encrypt backup files before off-site transfer and keep the recovery key separately from both devices. Produce an SBOM and scan dependencies and runtime images for each release candidate; block unresolved High and Critical findings.

The implementation must not:

- Put production credentials, recovery keys, or unencrypted backup artifacts in source control or on the off-site backup device.

### Security Controls

- **Authentication:** Named passwords for all roles, adaptive password hashing (implementation assumption), sign-in rate limiting, five-minute access JWTs, and checked renewal. No MFA during the pilot.
- **Authorization:** Server-enforced roles on REST operations; live approval authority for count resolution. UI restrictions are not a security boundary.
- **Secrets Management:** Provide signing, transfer, and monitoring secrets through restricted runtime configuration outside version control (assumption); keep the recovery key separately. Provisioning and key rotation details TBD (ARC-OQ-006).
- **Encryption:** Public HTTPS and authenticated encrypted backup transfer; off-site files encrypted before transfer. Live SQLite volume protection and backup cryptographic tooling TBD (ARC-OQ-006, ARC-OQ-007).
- **Audit Logging:** Record role and backup designation changes, expiry verification, import dispositions, movements, and count decisions. Distinguish business audit records from operational logs.
- **Dependency/CVE Scanning:** Scan dependencies and runtime images. Unresolved High and Critical findings block release.
- **SBOM:** Required for the release candidate; retain it with scan results and versioned release artifacts (assumption).

## 11. Reliability, Performance, and Scalability

| ID | Quality Attribute | Target | Validation Method |
|---|---|---|---|
| ARD-OPS-001 | Recovery point | At most one hour of committed data loss after host failure | Restore an encrypted off-site backup on a clean host; compare the most recent recovered business write with the simulated failure point. Exercise a failed or delayed transfer and check that monitoring reports stale backups. |
| ARD-OPS-002 | Recovery time | Restore service within four hours after host failure | Time a clean-host drill through retrieving the backup and separately stored key, deploying Compose, restoring SQLite, and verifying sign-in, representative balances, count state, and a permitted test movement. |
| ARD-OPS-003 | Performance envelope | Workload and response-time limits TBD after measuring SKU count, transaction history, and peak simultaneous use (ARC-OQ-008) | Measure the store baseline; agree workload and response-time metrics; load-test the store-managed host with representative sales, reports, and scheduled jobs. Record latencies and write contention. |
| ARD-OPS-004 | Inventory consistency | Zero negative balances, partial failed postings, duplicate accepted opening postings, or duplicate count adjustments in invariant tests; no writes to a scope locked by a pending count except its authorized resolution | Exercise concurrent oversell, movement versus count submission, repeated decision and import requests, and transaction rollback. Compare ledger totals with balances and remaining cost layers. |
| ARD-OPS-005 | Access and expiry correctness | Five-minute maximum access-token lifetime; zero unauthorized count resolutions or sales that violate the current verified cutoff in test cases | Use a controlled clock to test expiry and renewal, account disable and role change, revoked backup decisions, unverified settings, both local-date boundaries, and sales while the alert job is stopped. |
| ARD-OPS-006 | Operational detection | Owner receives an off-host alert for downtime, stale scheduled evaluations, and missing or stale backups; timing thresholds TBD (ARC-OQ-007) | Simulate each failure independently and confirm notification reaches the owner without relying on the application host to send it. |

Scale the pilot within the single-host model. Check SQLite write contention and read costs against measured usage before expanding the rollout. This ARD does not claim multi-host failover, offline sales, or an availability percentage.

## 12. Observability

- **Logging:** Structured logs for requests, denials, stock command outcomes, scheduler runs, and backup jobs; business decisions remain in SQLite audit records.
- **Metrics:** Capture request duration and failures, SQLite contention, last successful alert evaluation, and age of the latest confirmed off-site backup (implementation assumption). Keep diagnostic and freshness details restricted.
- **Tracing:** Correlate REST requests, stock commands, import rows, and job runs via identifiers; no distributed tracing dependency for the single-host pilot (assumption).
- **Alerting:** Use owner-managed off-host monitoring for downtime, stale alert jobs, and missing backups. Delivery channel, thresholds, and escalation remain TBD (ARC-OQ-007).
- **Sensitive Data Restrictions:** Do not log passwords, tokens, secrets, full spreadsheet rows, supplier contact fields, or backup contents. Prefer internal IDs over personal data in operational diagnostics.

## 13. Deployment Architecture

- **Environments:** Development, isolated test/rehearsal, and store pilot production; separate credentials and database volumes (assumption). Whether a separate staging environment is needed is TBD (ARC-OQ-002).
- **Deployment Model:** One store-managed Docker Compose host, public HTTPS, local persistent SQLite storage, and scheduled Python jobs. Off-site backup and monitoring stay independent of the application host.
- **Configuration Management:** Version-control nonsecret Compose and environment configuration; supply secrets separately. Persist store time zone, verification, and inventory settings in SQLite. Record image and schema versions for restore compatibility (assumption).
- **Rollback:** Rehearse upgrades in isolation. For schema changes, verify a pre-upgrade backup and coordinate a write freeze (assumption). If the prior version is incompatible with the upgraded schema, restore the pre-upgrade snapshot with the prior application and verify integrity before reopening writes. Restore procedures must not revive stale sessions or revoked access (implementation assumption; ARC-OQ-006).
- **Infrastructure as Code:** Version-controlled Docker Compose configuration and documented host, TLS, off-site backup, monitoring, and restore setup. Exact host prerequisites and supporting tools TBD (ARC-OQ-002, ARC-OQ-007).

## 14. Testing Architecture

Required test levels:

- **Unit tests:** Quantity validation, batch eligibility and expiry boundaries, FIFO layer consumption, count variance, and role rules.
- **Integration tests:** Real SQLite commit and rollback, concurrent movement and count writes, duplicate import recovery, valuation consistency, and backup snapshot integrity.
- **Contract tests:** REST request, response, and error schemas; permission enforcement independently of UI; import mapping once agreed.
- **End-to-end tests:** Opening upload and row correction; receipt and dated sale with batch confirmation and override; blocked sale resolved by backup approval; expired waste removal; dashboard and report agreement.
- **Security tests:** Authentication and renewal, cookie/CSRF controls, sign-in rate limiting, direct API authorization, backup approver revocation, and protected data exposure checks.
- **Performance tests, where applicable:** Store-representative workload once ARC-OQ-008 is settled; recovery and monitoring drills per Section 11.

Minimum quality expectations:

- **Coverage Threshold:** Exercise every identified stock, count-lock, expiry, and authorization invariant; no numerical code-coverage threshold was agreed. Map each invariant to test evidence.
- **Blocking Security Severity:** Unresolved High and Critical dependency or runtime-image findings block release. Generate an SBOM.
- **Required Build/Lint Checks:** Successful frontend and backend builds, lint and type checks, and all required test suites. Record results against the candidate to be installed.
- **Pilot Acceptance:** All Must workflows, recovery drills, and owner verification must pass before pilot use. The owner sets both KPI baselines, target values, and measurement protocol; do not expand until both targets are met.

## 15. Architecture Constraints

- ARC-CON-001 — Follow the mandated stack in Section 5: React with TypeScript and CSS / Material UI, Python FastAPI REST, SQLite, and Python scheduled jobs. Source: CON-002.
- ARC-CON-002 — The pilot is a single-location grocery and convenience deployment on one owner-operated Docker Compose host with public HTTPS. No POS integration, multi-store operations, scanning, OCR, forecasting, intelligent reorder recommendations, or Excel/PDF report export in this release. Source: CON-001 and approved scope.
- ARC-CON-003 — Sales require owner verification that the configured cutoff matches applicable local rules and store policy. Keep the verification evidence and enforce the selected policy server-side in store-local time. The application does not determine applicable legal rules. Source: CON-003, PRD-FR-008, PRD-NFR-002.
- ARC-CON-004 — No fixed pilot launch date. Start after core workflow acceptance and policy verification; require both KPI targets before expansion. Source: CON-004.
- ARC-CON-005 — Use encrypted off-site backups held on an owner-managed remote device, with a separately held recovery key. Meet and test the one-hour recovery point and four-hour recovery time objectives.
- ARC-CON-006 — Retain pilot ledger and business audit history without automatic deletion. Configure distinct retention for encrypted backups, operational logs, and original imports.
- ARC-CON-007 — Use named password accounts with sign-in rate limiting and no pilot MFA. Use five-minute access JWTs and renewal revalidation, without weakening the current-authority check for count decisions.

## 16. Risks and Trade-offs

| ID | Risk/Trade-off | Impact | Mitigation |
|---|---|---|---|
| ARC-RISK-001 | Single-host failure or store internet interruption | Staff cannot post online movements while service is unreachable | Off-host monitoring, tested off-site restore, and an owner-approved interruption runbook (ARC-OQ-007). |
| ARC-RISK-002 | Public password-only sign-in and temporary stale token claims | Account compromise or continued use of old privileges until expiry | Enforce sign-in limits, secure browser cookies and CSRF controls, five-minute access tokens, and live authority for count decisions. |
| ARC-RISK-003 | SQLite writer contention | Peak usage, imports, or alert jobs may delay daily posting | Short write transactions, retry-safe command handling, and representative host load tests. |
| ARC-RISK-004 | A pending count blocks a legitimate sale while both approvers are unavailable | Staff cannot post the affected sale | Show the locked scope and escalation route; agree backup coverage and escalation without bypassing the lock. |
| ARC-RISK-005 | Valid-looking spreadsheet stock or manual sale entry differs from physical stock | Incorrect opening balances or batch deductions | Preserve import traceability, require actual-batch confirmation, and use pilot counts and both KPIs to evaluate reconciliation. |
| ARC-RISK-006 | Incorrect time zone, cutoff configuration, or delayed jobs | Incorrect eligibility or late alerts | Record owner verification, test local boundaries, enforce eligibility at posting, and monitor scheduler freshness independently. |
| ARC-RISK-007 | Undefined cost edge cases | Dashboard and valuation report could agree yet misstate inventory cost | Resolve ARC-OQ-004 and test against known receipt, import, and adjustment cases. |
| ARC-RISK-008 | Backup transfer succeeds but recovery material is unavailable or incompatible | Recovery targets may be missed | Verify clean-host restore with the separately stored key and versioned application configuration; test alerting on failed delivery. |

## 17. Open Architecture Questions

| ID | Question | Owner | Status | Decision/Due Date |
|---|---|---|---|---|
| ARC-OQ-001 | Set document version and update date; assign architecture owner, contributors, and approval signatories and dates. | Business Sponsor and Solution Architect | Open | Before ARD approval; calendar date TBD |
| ARC-OQ-002 | Confirm supported versions, repository areas, host and HTTPS edge requirements, final REST paths and schemas, and whether staging is separate. Proposed REST routes, module boundaries, and baseline environment separation are assumptions. | Engineering Lead and Store Owner | Open | Before implementation baseline |
| ARC-OQ-003 | Confirm spreadsheet format, columns, duplicate rules, SKU and batch identification, unit precision, and correction workflow sequencing (OQ-002). | Store Owner and Delivery Team | Open | Before import specification |
| ARC-OQ-004 | Set multi-batch sale and deactivated-SKU rules, movement correction behavior, positive-adjustment costing, fallback purchase-price capture timing, and missing-cost treatment (OQ-003, OQ-004). FIFO within the selected scope is already settled. | Store Owner and Delivery Team | Open | Before stock and valuation acceptance |
| ARC-OQ-005 | Confirm low-stock boundary, warning windows, alert cadence and acknowledgment, and fast/slow criteria (OQ-005, OQ-006). Using sellable quantity at or below the configured minimum is a PRD assumption pending confirmation. | Store Owner | Open | Before alert and analytics specifications |
| ARC-OQ-006 | Finalize session renewal lifetime and rotation, password and rate-limit parameters, secret rotation and account recovery, live SQLite volume protection, restore-time session invalidation, and classification review. | Security Reviewer and Engineering Lead | Open | Before security acceptance |
| ARC-OQ-007 | Finalize backup cadence, retention per artifact class, secure transfer and encryption tooling, key custody, monitor thresholds and delivery, interruption and restore runbooks, and owner support arrangements (OQ-008). Cadence must allow for transfer time while meeting the agreed recovery point. | Store Owner and Engineering Lead | Open | Before recovery drill and pilot readiness |
| ARC-OQ-008 | Measure workload, set performance and accessibility acceptance criteria, and confirm host and delivery budget (OQ-008). No response-time or capacity target is assumed. | Business Sponsor, Store Owner, and Engineering Lead | Open | Before pilot performance and readiness testing |
| ARC-OQ-009 | Confirm KPI baselines, target improvements, comparable sample and timing protocol, and approver coverage and escalation (OQ-001, OQ-007). Do not bypass count locks or infer KPI values. | Store Owner | Open | Coverage before pilot start; measurement protocol before pilot measurement |

## 18. Feature Mapping

| Feature | Relevant Components | Decision IDs | Interface IDs | Security IDs |
|---|---|---|---|---|
| FEAT-001 | COMP-001, COMP-002, COMP-004 | ARD-DEC-001, ARD-DEC-004 | ARD-API-001, ARD-API-004 | ARD-SEC-001, ARD-SEC-002 |
| FEAT-002 | COMP-001, COMP-002, COMP-003, COMP-004 | ARD-DEC-002, ARD-DEC-006, ARD-DEC-007 | ARD-API-002, ARD-API-005 | ARD-SEC-001, ARD-SEC-002, ARD-SEC-004 |
| FEAT-003 | COMP-001, COMP-002, COMP-003, COMP-004 | ARD-DEC-002, ARD-DEC-003, ARD-DEC-004, ARD-DEC-005 | ARD-API-003 | ARD-SEC-001, ARD-SEC-002, ARD-SEC-003 |
| FEAT-004 | COMP-001, COMP-002, COMP-003, COMP-004, COMP-005, COMP-006 | ARD-DEC-005, ARD-DEC-006 | ARD-API-001, ARD-API-004, ARD-API-005 | ARD-SEC-001, ARD-SEC-003, ARD-SEC-004 |
| FEAT-005 | COMP-001, COMP-002, COMP-003, COMP-004, COMP-005 | ARD-DEC-002, ARD-DEC-003, ARD-DEC-005 | ARD-API-004 | ARD-SEC-001 |

## 19. Approval

| Role | Name | Decision | Date |
|---|---|---|---|
| Solution Architect | TBD (ARC-OQ-001) | Pending | TBD (ARC-OQ-001) |
| Security Reviewer | TBD (ARC-OQ-001) | Pending | TBD (ARC-OQ-001) |
| Engineering Lead | TBD (ARC-OQ-001) | Pending | TBD (ARC-OQ-001) |