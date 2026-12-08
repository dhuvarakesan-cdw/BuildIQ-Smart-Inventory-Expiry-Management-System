# Product Requirements Document (PRD)

## Document Metadata

- **Product/Application:** Smart Inventory & Expiry Management System
- **Document ID:** PRD-SIEM
- **Version:** TBD
- **Status:** Draft
- **Owner:** TBD
- **Contributors:** TBD
- **Last Updated:** TBD

---

## 1. Executive Summary

The Smart Inventory & Expiry Management System is a web application for managing physical stock, tracking expiry by batch, and reviewing inventory health. The first release targets single-location grocery and convenience stores that carry dated products. It replaces spreadsheet-based stock tracking with a movement history, manual sales entry, and an approval workflow for physical count discrepancies.

The pilot prioritizes inventory accuracy and reconciliation effort. It starts when core workflows pass acceptance testing, not on a fixed date. Expansion requires both the discrepancy rate and reconciliation time to meet targets set from existing records.

## 2. Problem Statement

Store owners and inventory staff use spreadsheets, notebooks, or other manual processes to track stock. Physical counts can disagree with recorded balances, and staff spend time tracing receipts, sales, and removals to reconcile differences. Existing stock counts and staff time logs are the evidence for prioritizing this problem; baseline values have not yet been established for the pilot. Manual tracking also makes it harder to spot stock shortages, expiry risk, overstock, and changes in inventory value.

## 3. Product Vision

Give each store one reliable record of what it holds, what it can sell, why balances changed, and which products need attention. Staff should be able to record movements during daily operations, and owners should be able to trace balances back to transactions and approved count adjustments.

## 4. Goals and Success Measures

### 4.1 Goals

- Reduce discrepancies between physical counts and recorded stock, and reduce the time needed to reconcile them.
- Keep product, supplier, stock movement, and batch expiry records in one place.
- Make low stock, upcoming expiry, and expired inventory visible before they cause avoidable losses or missed sales.
- Give owners purchase history, movement trends, and inventory valuation to support purchasing decisions.

### 4.2 Success Measures

| ID | Measure | Baseline | Target | Measurement Method |
|---|---|---:|---:|---|
| KPI-001 | Share of counted SKUs with discrepancies | TBD | TBD | Use existing count records for the baseline. For comparable pilot counts, divide SKUs with a pre-adjustment mismatch by SKUs counted; count a tracked SKU as discrepant if any counted batch differs (assumption). |
| KPI-002 | Staff time spent reconciling per count | TBD | TBD | Use existing staff time logs for the baseline. Apply the same timing rules to comparable pilot counts; measure staff effort separately from time waiting for approval (assumption). |

Both targets must be met before rollout expands. The owner must settle the baseline, target values, and comparison method in OQ-001 before evaluating pilot results.

## 5. Scope

### 5.1 In Scope

- Single-location grocery and convenience store operations: product and category management, supplier management, user permissions, and store settings.
- Spreadsheet opening-stock import with owner review of invalid rows; receipts, individual manual sales, damage and removals; batch tracking; physical counts and approved adjustments.
- Dashboard, in-app stock and expiry alerts, reorder reminders, and inventory reports, including purchasing history, valuation, and product movement analysis.

### 5.2 Out of Scope

- Pharmacies and other business types as first-release pilot participants; multi-store operations and transfers between locations.
- Point-of-sale integration or import of sales in place of manual entry.
- Barcode and QR scanning, invoice OCR, demand forecasting, intelligent reorder recommendations, and Excel/PDF report export. Basic reorder reminders remain in scope.

## 6. Personas and Users

### PERSONA-001 — Store Owner / Administrator

- **Description:** Manages the store’s catalog, suppliers, settings, users, and inventory oversight.
- **Primary Need:** Trust the balances and understand which discrepancies, expiry risks, or shortages require action.
- **Key Pain Point:** Reconciling physical counts against records spread across spreadsheets or manual logs.

### PERSONA-002 — Inventory Staff

- **Description:** Receives stock, enters individual sales and removals, performs counts, and monitors stock and expiry alerts.
- **Primary Need:** Record what moved, including the batch actually sold, and see current availability.
- **Key Pain Point:** Manual tracking makes it difficult to tell what is available and which batch a movement affected.

### PERSONA-003 — Designated Backup Approver

- **Description:** A user designated by the owner to resolve pending counts when the owner is unavailable.
- **Primary Need:** Review the discrepancy and approve or reject the count so blocked work can resume.
- **Key Pain Point:** A pending count can prevent a sale until an authorized approver acts.

## 7. Assumptions and Dependencies

### Assumptions

- ASM-001 — Exact Must/Should assignments are proposed for the pilot (assumption): inventory integrity, expiry controls, and operational visibility are Must; movement analytics are Should.
- ASM-002 — For low-stock alerts, sellable quantity at or below the configured minimum qualifies (assumption; confirm in OQ-005).
- ASM-003 — For end-of-date expiry, the last eligible local calendar day is the printed expiry date; for start-of-date expiry, it is the preceding day. Undated products are not subject to a batch expiry check (assumption for undated products).

### Dependencies

- DEP-001 — The pilot store provides the opening spreadsheet with stock and batch details and makes an owner available to review invalid rows.
- DEP-002 — Existing count records and staff time logs are available to establish the two pilot baselines and targets.
- DEP-003 — The owner verifies applicable local rules and store policy, configures the store-local expiry cutoff, and designates a backup approver.

## 8. Functional Requirements

### PRD-FR-001 — Product and Category Management

- **Priority:** Must
- **Feature:** FEAT-001
- **Persona:** PERSONA-001

**Requirement**

The system shall let the owner maintain categories and create, view, edit, and deactivate products with a name, SKU, category, description, unit, minimum stock level, purchase price, and selling price. Users with access shall be able to search and filter the catalog.

**Business Rationale**

A consistent product record lets staff find the right SKU and owners set thresholds and review costs.

**Acceptance Criteria**

1. An owner can save and edit the listed fields, find the product by name or SKU, and filter by category and active status.
2. Deactivating a product changes its status without deleting its recorded movements or supplier purchase history.

### PRD-FR-002 — Suppliers and Purchase History

- **Priority:** Must
- **Feature:** FEAT-001
- **Persona:** PERSONA-001

**Requirement**

The system shall let the owner manage supplier names, contact information, and addresses, link suppliers to products and purchase records, and view purchases by supplier.

**Business Rationale**

Supplier history gives owners a record of where stock was purchased.

**Acceptance Criteria**

1. After receipts are posted for two suppliers, viewing one supplier shows its linked purchases and excludes the other supplier’s purchases.
2. Updating a supplier’s contact information does not remove its links to products or previous purchases.

### PRD-FR-003 — User and Approval Permissions

- **Priority:** Must
- **Feature:** FEAT-001
- **Persona:** PERSONA-001

**Requirement**

The system shall let the owner manage users and permissions, including designating a backup approver. Inventory staff shall be able to post permitted movements, submit counts, and view availability and expiry alerts. Count approval and rejection shall be available to the owner and the designated backup approver.

**Business Rationale**

Routine stock entry should not require an owner, but count-related balance changes require authorized review.

**Acceptance Criteria**

1. A staff user can submit a count but cannot approve or reject it or change role assignments through either the interface or the REST API.
2. A designated backup can approve or reject a pending count. Once the designation is revoked, that user cannot resolve counts unless otherwise authorized as the owner.

### PRD-FR-004 — Opening Stock Import and Review

- **Priority:** Must
- **Feature:** FEAT-002
- **Persona:** PERSONA-001

**Requirement**

The system shall post valid spreadsheet balances and batch details as opening stock without requiring a launch-day physical count. It shall hold invalid rows for owner review without changing stock for those rows. The owner shall be able to correct and revalidate each held row or dismiss it with a recorded reason.

**Business Rationale**

The store can start with existing records and reconcile them during the pilot without introducing malformed stock entries.

**Acceptance Criteria**

1. An import containing valid rows, duplicate identifiers, invalid quantities, and a tracked batch without an expiry date posts the valid rows and exposes the held rows with row-level errors. Held rows contribute no stock or value.
2. Correcting a held row and passing revalidation posts only that row, once. Previously posted rows do not change when a held row is corrected or dismissed.
3. A dismissed row remains visible in the review history with its reason and never contributes stock.

### PRD-FR-005 — Stock Movements and Balances

- **Priority:** Must
- **Feature:** FEAT-003
- **Persona:** PERSONA-002

**Requirement**

The system shall record supplier receipts and outgoing stock movements, including damage, waste, and other removals. It shall track dated stock by batch and expiry date, update balances when movements post, and retain movement history. It shall reject outgoing quantities that exceed stock available to that movement.

**Business Rationale**

Every balance change should be traceable, and an outgoing movement must not create negative stock.

**Acceptance Criteria**

1. Posting a receipt increases its SKU balance and, for expiry-tracked stock, the selected batch balance. An expiry-tracked receipt without an expiry date is rejected without changing stock.
2. Posting damage or waste reduces the specified balance and records its movement type, quantity, user, timestamp, and batch where applicable. An expired batch can be removed as waste.
3. An outgoing movement exceeding the applicable balance is rejected without posting any portion. If two concurrent requests together exceed the balance, the committed movements do not produce negative stock.

### PRD-FR-006 — Manual Sales and Batch Selection

- **Priority:** Must
- **Feature:** FEAT-003
- **Persona:** PERSONA-002

**Requirement**

The system shall let staff post individual sales manually as they occur. For expiry-tracked stock, it shall suggest the earliest-expiring eligible batch and require staff to confirm or override the suggestion to match what was sold. It shall enforce expiry, quantity, and count-lock rules when the sale is posted.

**Business Rationale**

A suggestion speeds up entry without substituting a system guess for the batch actually sold.

**Acceptance Criteria**

1. With multiple available, unlocked, unexpired batches, the earliest-expiring batch is suggested. Selecting a different eligible batch deducts from the selected batch, not the suggestion.
2. If the actual batch is expired, locked, or short of stock at submission, the sale does not post. The system identifies the blocking condition and does not silently substitute another batch.
3. A valid sale for an undated SKU updates stock and movement history without requiring an expiry date.

### PRD-FR-007 — Physical Counts and Movement Locks

- **Priority:** Must
- **Feature:** FEAT-003
- **Persona:** PERSONA-002, PERSONA-001, PERSONA-003

**Requirement**

The system shall let staff submit physical counts by SKU and, for tracked stock, by batch. Submission shall preserve the recorded balance and observed quantity for review, lock the counted scope against movements, and leave stock unchanged until approval. The owner or designated backup shall be able to approve or reject the count. Approval shall post the variance; rejection shall leave stock unchanged. Either decision shall release the lock.

**Business Rationale**

A lock keeps the balance being reviewed from changing, while a backup approver gives the store a way to resolve blocked sales.

**Acceptance Criteria**

1. After submission, a receipt, sale, or removal affecting the counted SKU or batch is rejected while movements outside the locked scope can post. The affected user sees that a count is pending and can seek resolution from the owner or designated backup.
2. The approver sees the recorded balance, counted quantity, and variance. Approval posts at most one adjustment linked to the count and releases the lock; rejection releases it without adjusting stock. The decision, approver, and time are retained.
3. The count submission and movement checks are enforced even for concurrent requests; no intervening movement can change a locked balance. After resolution, staff can resubmit a blocked sale, subject to normal validation.

### PRD-FR-008 — Store-Local Expiry Policy

- **Priority:** Must
- **Feature:** FEAT-004
- **Persona:** PERSONA-001

**Requirement**

The system shall let the owner choose whether dated batches become expired at the start or end of the printed expiry date in the store’s local time. Sales shall remain disabled until the owner records verification of the chosen cutoff against local rules and store policy. Expired stock shall remain visible and removable as waste.

**Business Rationale**

Expiry decisions must reflect the store’s verified policy, without hiding expired units that still need disposal.

**Acceptance Criteria**

1. With the start-of-date policy, a batch is ineligible from the start of its printed expiry date. With the end-of-date policy, it remains eligible through that local date and becomes ineligible at the start of the next local date.
2. The sales endpoint rejects expired batches even if an expiry job has not run. An expired batch with positive stock remains visible in the expired list until its balance is removed.
3. Before owner verification is recorded for the selected policy, a sale cannot be posted.

### PRD-FR-009 — Dashboard, Alerts, and Reorder Reminders

- **Priority:** Must
- **Feature:** FEAT-004
- **Persona:** PERSONA-001, PERSONA-002

**Requirement**

The system shall show product totals, available stock, low-stock products, near-expiry and expired batches, recent movements, and inventory value summaries on the dashboard, subject to permissions. It shall surface low-stock, near-expiry, expired-stock, and reorder notifications in the app, with configurable expiry windows such as 7, 15, and 30 days.

**Business Rationale**

Owners and staff need to see what requires attention without manually inspecting every SKU or batch.

**Acceptance Criteria**

1. Given dated, expired, and undated stock, the dashboard shows available stock separately from expired stock still on hand and shows recent posted movements.
2. When a positive-balance batch enters a configured warning window, it appears in near-expiry notifications after a scheduled evaluation. After the cutoff, it appears as expired rather than near expiry.
3. After a scheduled evaluation, a SKU meeting the configured low-stock rule is flagged and surfaces a reorder reminder; replenishment that clears the condition removes the active low-stock flag and reminder.
4. For the same stock snapshot and permissions, the dashboard value matches the inventory valuation report.

### PRD-FR-010 — Operational Reports and Valuation

- **Priority:** Must
- **Feature:** FEAT-005
- **Persona:** PERSONA-001

**Requirement**

The system shall provide current inventory, stock movement, expiry, low-stock, purchase history, and inventory valuation reports. Valuation shall use the recorded receipt cost of remaining units by batch or receipt. Imported opening units with no recorded cost shall use the product purchase price.

**Business Rationale**

Owners need reports they can reconcile with stock records and a value that reflects the cost of inventory still held.

**Acceptance Criteria**

1. For a dataset with receipts, sales, waste, and an approved count adjustment, current inventory agrees with the net posted movements. The movement report shows each posted transaction, the expiry report identifies near-expiry and expired batches, and the low-stock report identifies qualifying SKUs.
2. Purchase history shows supplier-linked receipts without including sales or waste as purchases.
3. With remaining units from receipts at different costs, the report values those units at their respective recorded costs. Opening units without a recorded cost use the product purchase price; units already sold or removed contribute no value.

### PRD-FR-011 — Fast- and Slow-Moving Products

- **Priority:** Should
- **Feature:** FEAT-005
- **Persona:** PERSONA-001

**Requirement**

The system shall report fast- and slow-moving products using the agreed movement measure and reporting window.

**Business Rationale**

Owners need to distinguish products that turn over quickly from products tying up stock.

**Acceptance Criteria**

1. Once the measure and window are agreed, a test dataset with distinct movement rates produces classifications consistent with that rule. The report identifies the measure and period used.

## 9. Non-Functional Requirements

### PRD-NFR-001 — Server-Enforced Access Controls

- **Category:** Security
- **Priority:** Must

**Requirement**

The system shall enforce inventory, reporting, settings, and approval permissions on the backend for all protected operations.

**Acceptance Criteria**

1. Direct REST requests from unauthenticated users or users lacking the required permissions are denied without exposing protected records or changing state.

### PRD-NFR-002 — Expiry Policy Traceability

- **Category:** Compliance
- **Priority:** Must

**Requirement**

The system shall retain the selected store-local expiry cutoff and evidence that the owner verified it before enabling sales.

**Acceptance Criteria**

1. A reviewer can identify the verified cutoff, store time zone, verifying owner, and verification time. A selected cutoff without owner verification does not enable sales.

## 10. User Journeys

### JOURNEY-001 — Initialize Opening Stock

1. The owner loads the opening spreadsheet.
2. Valid rows post as opening stock; invalid rows appear for review and do not affect stock.
3. The owner corrects and revalidates held rows or dismisses them with reasons. Physical reconciliation happens during the pilot.

**Related Requirements:** PRD-FR-004, PRD-FR-007

### JOURNEY-002 — Receive and Sell Dated Stock

1. Staff receive stock against a supplier and record the batch, expiry date, quantity, and receipt cost.
2. For an individual sale, staff confirm the suggested eligible batch or select the batch actually sold.
3. The system validates and posts the sale, then updates stock and movement history. If the batch cannot be sold, it explains why without deducting stock.

**Related Requirements:** PRD-FR-002, PRD-FR-005, PRD-FR-006, PRD-FR-008, PRD-FR-010

### JOURNEY-003 — Resolve a Count That Blocks a Sale

1. Staff submit a physical count and the counted SKU or batch locks.
2. A sale against the locked stock is blocked. If the owner is unavailable, staff contact the designated backup approver.
3. The approver accepts the variance or rejects the count. The lock releases and staff can retry the sale.

**Related Requirements:** PRD-FR-003, PRD-FR-006, PRD-FR-007, PRD-NFR-001

### JOURNEY-004 — Act on Expiry and Reorder Alerts

1. The owner verifies and configures the store’s expiry cutoff and warning windows.
2. Staff review dashboard alerts, identify dated stock needing attention, and remove expired units as waste when appropriate.
3. The owner uses low-stock reminders, supplier history, and inventory reports to review purchasing needs.

**Related Requirements:** PRD-FR-002, PRD-FR-005, PRD-FR-008, PRD-FR-009, PRD-FR-010, PRD-NFR-002

## 11. Feature Breakdown

### FEAT-001 — Catalog, Suppliers, and Access

- **Summary:** Product and category records, supplier relationships, and user permissions.
- **Priority:** Must
- **Related Requirements:** PRD-FR-001, PRD-FR-002, PRD-FR-003, PRD-NFR-001
- **Expected Spec File:** `specs/FEAT-001-catalog-suppliers-and-access.spec.md`

### FEAT-002 — Opening Stock Import

- **Summary:** Spreadsheet migration, row validation, and owner review.
- **Priority:** Must
- **Related Requirements:** PRD-FR-004
- **Expected Spec File:** `specs/FEAT-002-opening-stock-import.spec.md`

### FEAT-003 — Stock Ledger and Reconciliation

- **Summary:** Receipts, sales, removals, batch balances, and count approval with movement locks.
- **Priority:** Must
- **Related Requirements:** PRD-FR-005, PRD-FR-006, PRD-FR-007
- **Expected Spec File:** `specs/FEAT-003-stock-ledger-and-reconciliation.spec.md`

### FEAT-004 — Inventory Health and Expiry

- **Summary:** Store-local expiry policy, dashboard, notifications, and reorder reminders.
- **Priority:** Must
- **Related Requirements:** PRD-FR-008, PRD-FR-009, PRD-NFR-002
- **Expected Spec File:** `specs/FEAT-004-inventory-health-and-expiry.spec.md`

### FEAT-005 — Reporting and Valuation

- **Summary:** Operational inventory reports and receipt-cost valuation, with movement analytics as a Should requirement.
- **Priority:** Must
- **Related Requirements:** PRD-FR-010, PRD-FR-011
- **Expected Spec File:** `specs/FEAT-005-reporting-and-valuation.spec.md`

## 12. Constraints

- CON-001 — The project context is mid-market; the first release serves single-location grocery and convenience stores carrying dated products.
- CON-002 — Use React.js, TypeScript, and CSS/Material UI for the web frontend; Python and FastAPI with REST APIs for the backend; SQLite for storage; and scheduled Python jobs for stock and expiry alerts.
- CON-003 — Before using the application to post sales, the owner must verify that the store-wide cutoff matches applicable local rules and store policy. The application enforces the configured policy; it does not determine which local rule applies.
- CON-004 — There is no fixed pilot date. Start after the core inventory workflows pass acceptance testing. Do not expand until both pilot metrics meet their agreed targets.

## 13. Risks

Impact and likelihood ratings are initial estimates (assumption).

| ID | Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|---|
| RISK-001 | Valid-looking spreadsheet rows may not match physical inventory because opening stock is not physically verified at launch. | High | Medium | Keep imported balances traceable, measure discrepancies before adjustment, and reconcile during the pilot. |
| RISK-002 | Count locks may interrupt sales when neither approver is available. | High | Medium | Designate a backup, make lock reasons visible, and agree on approver coverage before the pilot. Do not bypass the lock. |
| RISK-003 | Incorrect local time or cutoff configuration may block valid sales or allow expired stock to be sold. | High | Medium | Require owner verification and test both local-date boundaries at sale posting. |
| RISK-004 | Staff may omit manual sales or confirm a batch other than the one sold. | High | Medium | Train staff to post sales as they occur and confirm the actual batch; use movement history and count variances to investigate gaps. |
| RISK-005 | Missing costs or undefined cost allocation may lead to misleading valuation. | Medium | Medium | Resolve cost edge cases in OQ-004 and test valuation against known receipt and opening balances. |

## 14. Open Questions

| ID | Question | Owner | Status | Decision/Due Date |
|---|---|---|---|---|
| OQ-001 | What are the baseline values, target improvements, comparison period, counting sample, and staff timing protocol for KPI-001 and KPI-002? | Store Owner | Open | Before pilot measurement |
| OQ-002 | What spreadsheet format and column mappings will be supported, and which identifiers and quantity rules define a valid row, including fractional units? | Store Owner and Delivery Team | Open | Before import specification |
| OQ-003 | How are sales spanning multiple batches, receipts on deactivated SKUs, and corrections to incorrectly posted movements handled? | Store Owner and Delivery Team | Open | Before stock workflow acceptance |
| OQ-004 | How are receipt costs assigned when non-batch units leave stock, how are positive count adjustments valued, and what happens when an opening row lacks both recorded cost and product purchase price? | Store Owner and Delivery Team | Open | Before valuation acceptance |
| OQ-005 | Confirm the low-stock boundary, expiry warning window boundaries, alert refresh cadence, and whether reminders need acknowledgement. | Store Owner | Open | Before alert specification |
| OQ-006 | Which movement types, reporting window, and classification rules define fast and slow movement? | Store Owner | Open | Before movement analytics specification |
| OQ-007 | Who provides backup approval coverage, and what is the escalation plan if both approvers are unavailable without bypassing the lock? | Store Owner | Open | Before pilot start |
| OQ-008 | What delivery budget, deployment and support arrangements, backup and recovery expectations, and measurable performance or accessibility targets apply to the pilot? | Business Sponsor and Delivery Team | Open | Before pilot readiness review |

## 15. Release and Rollout Considerations

- **Target Release:** First single-location grocery and convenience store pilot, with no fixed launch date.
- **Rollout Approach:** Start after core workflow acceptance and owner verification of the expiry policy. Exercise import review, stock posting, batch selection, concurrent movement checks, approval locks, and expiry boundaries before pilot use. Compare both pilot measures with the agreed baselines and targets before expanding.
- **Migration Considerations:** Load valid spreadsheet balances and batch details as supplied. Resolve held rows individually without reposting accepted rows. Use pilot physical counts to reconcile opening balances rather than requiring a physical count before launch.
- **Training/Support Considerations:** Train staff to enter sales as they occur, confirm the batch actually sold, and escalate a blocked sale. Train owners and backups on count review, held-row resolution, dashboard alerts, and expiry policy verification.

## 16. Definition of Product Success

The product is successful when:

- The pilot meets both the discrepancy-rate and reconciliation-time targets before expansion.
- Staff can trace balance changes to recorded movements or approved adjustments, and owners can identify low stock, expiry risk, and inventory value from the same records.
- All Must-priority requirements are accepted.
- Required quality, security, and compliance outcomes are evidenced, including tests for negative-stock prevention, approval permissions, count locks, and enforcement of the owner-verified expiry cutoff.

## 17. Approval

| Role | Name | Decision | Date |
|---|---|---|---|
| Product Owner | TBD | Pending | TBD |
| Business Sponsor | TBD | Pending | TBD |