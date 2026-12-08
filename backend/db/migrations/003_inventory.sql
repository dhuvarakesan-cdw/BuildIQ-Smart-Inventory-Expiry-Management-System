CREATE TABLE stock_product_history_lock (
    product_id INTEGER PRIMARY KEY REFERENCES product(id)
) STRICT;

CREATE TABLE stock_scope (
    id INTEGER PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES product(id),
    normalized_batch_code TEXT,
    printed_expiry_date TEXT,
    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance BETWEEN 0 AND 999999999999999),
    CHECK ((normalized_batch_code IS NULL AND printed_expiry_date IS NULL)
        OR (normalized_batch_code IS NOT NULL AND printed_expiry_date IS NOT NULL)),
    UNIQUE (product_id, normalized_batch_code)
) STRICT;

CREATE UNIQUE INDEX stock_scope_undated ON stock_scope(product_id)
WHERE normalized_batch_code IS NULL;

CREATE TRIGGER stock_scope_identity_immutable
BEFORE UPDATE OF id, product_id, normalized_batch_code, printed_expiry_date ON stock_scope
BEGIN
    SELECT RAISE(ABORT, 'Stock scope identity cannot change');
END;

CREATE TABLE stock_count (
    id INTEGER PRIMARY KEY,
    scope_id INTEGER NOT NULL REFERENCES stock_scope(id),
    recorded_quantity INTEGER NOT NULL CHECK (recorded_quantity BETWEEN 0 AND 999999999999999),
    observed_quantity INTEGER NOT NULL CHECK (observed_quantity BETWEEN 0 AND 999999999999999),
    actor_id INTEGER NOT NULL REFERENCES user_account(id),
    submitted_at TEXT NOT NULL,
    decision TEXT CHECK (decision IN ('approved', 'rejected')),
    decided_by INTEGER REFERENCES user_account(id),
    decided_at TEXT,
    CHECK ((decision IS NULL AND decided_by IS NULL AND decided_at IS NULL)
        OR (decision IS NOT NULL AND decided_by IS NOT NULL AND decided_at IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX stock_count_active_lock ON stock_count(scope_id)
WHERE decision IS NULL;

CREATE TABLE stock_movement (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL CHECK (type IN (
        'opening', 'receipt', 'sale', 'damage', 'waste', 'removal', 'count_variance'
    )),
    scope_id INTEGER NOT NULL REFERENCES stock_scope(id),
    quantity_delta INTEGER NOT NULL CHECK (
        quantity_delta BETWEEN -999999999999999 AND 999999999999999
        AND quantity_delta <> 0
    ),
    unit_cost INTEGER CHECK (unit_cost BETWEEN 0 AND 999999999999999),
    supplier_id INTEGER REFERENCES supplier(id),
    actor_id INTEGER NOT NULL REFERENCES user_account(id),
    posted_at TEXT NOT NULL,
    source_ref TEXT,
    count_id INTEGER UNIQUE REFERENCES stock_count(id),
    CHECK ((type = 'count_variance') = (count_id IS NOT NULL)),
    CHECK ((quantity_delta > 0 AND unit_cost IS NOT NULL)
        OR (quantity_delta < 0 AND unit_cost IS NULL)),
    CHECK ((type IN ('opening', 'receipt') AND quantity_delta > 0)
        OR (type IN ('sale', 'damage', 'waste', 'removal') AND quantity_delta < 0)
        OR type = 'count_variance')
) STRICT;

CREATE INDEX stock_movement_scope ON stock_movement(scope_id, sequence);
CREATE INDEX stock_movement_supplier ON stock_movement(supplier_id, sequence);

CREATE TRIGGER stock_movement_no_update BEFORE UPDATE ON stock_movement
BEGIN
    SELECT RAISE(ABORT, 'Stock movements are immutable');
END;

CREATE TRIGGER stock_movement_no_delete BEFORE DELETE ON stock_movement
BEGIN
    SELECT RAISE(ABORT, 'Stock movements are immutable');
END;

CREATE VIEW stock_movement_detail AS
SELECT movement.*, scope.product_id,
       CASE WHEN scope.normalized_batch_code IS NOT NULL THEN scope.id END AS batch_id
FROM stock_movement AS movement JOIN stock_scope AS scope ON scope.id = movement.scope_id;

CREATE TABLE stock_layer (
    source_sequence INTEGER PRIMARY KEY REFERENCES stock_movement(sequence),
    scope_id INTEGER NOT NULL REFERENCES stock_scope(id),
    remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity BETWEEN 0 AND 999999999999999)
) STRICT;

CREATE INDEX stock_layer_fifo ON stock_layer(scope_id, source_sequence)
WHERE remaining_quantity > 0;

CREATE TABLE stock_allocation (
    outgoing_sequence INTEGER NOT NULL REFERENCES stock_movement(sequence),
    source_sequence INTEGER NOT NULL REFERENCES stock_layer(source_sequence),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 999999999999999),
    PRIMARY KEY (outgoing_sequence, source_sequence)
) STRICT;

CREATE TABLE stock_request (
    actor_id INTEGER NOT NULL REFERENCES user_account(id),
    operation TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    response TEXT NOT NULL,
    PRIMARY KEY (actor_id, operation, request_id)
) STRICT;

CREATE TABLE store_policy_revision (
    revision INTEGER PRIMARY KEY,
    zone TEXT NOT NULL,
    cutoff TEXT NOT NULL CHECK (cutoff IN ('start', 'end')),
    UNIQUE (revision, zone, cutoff)
) STRICT;

CREATE TABLE store_policy_verification (
    revision INTEGER PRIMARY KEY,
    zone TEXT NOT NULL,
    cutoff TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES user_account(id),
    verified_at TEXT NOT NULL,
    FOREIGN KEY (revision, zone, cutoff) REFERENCES store_policy_revision(revision, zone, cutoff)
) STRICT;

CREATE TRIGGER store_policy_verification_no_update
BEFORE UPDATE ON store_policy_verification
BEGIN
    SELECT RAISE(ABORT, 'Store policy verifications are immutable');
END;

CREATE TRIGGER store_policy_verification_no_delete
BEFORE DELETE ON store_policy_verification
BEGIN
    SELECT RAISE(ABORT, 'Store policy verifications are immutable');
END;

CREATE TRIGGER store_policy_revision_no_update
BEFORE UPDATE ON store_policy_revision
BEGIN
    SELECT RAISE(ABORT, 'Store policy revisions are immutable');
END;

CREATE TABLE store_policy (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision INTEGER NOT NULL REFERENCES store_policy_revision(revision),
    verified_revision INTEGER REFERENCES store_policy_verification(revision),
    CHECK (verified_revision IS NULL OR verified_revision = revision)
) STRICT;

INSERT INTO store_policy_revision(revision, zone, cutoff) VALUES (1, 'UTC', 'start');
INSERT INTO store_policy(singleton, revision) VALUES (1, 1);
