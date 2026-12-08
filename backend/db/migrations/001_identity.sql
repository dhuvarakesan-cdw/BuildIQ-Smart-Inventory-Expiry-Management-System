CREATE TABLE user_account (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    password_hash TEXT NOT NULL
);

CREATE UNIQUE INDEX user_account_single_owner
ON user_account (role) WHERE role = 'owner';

CREATE TABLE identity_session (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES user_account (id),
    renewal_digest TEXT NOT NULL UNIQUE,
    csrf_token TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX identity_session_user ON identity_session (user_id);
CREATE INDEX identity_session_expiry ON identity_session (expires_at);

CREATE TABLE backup_designation (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    user_id INTEGER REFERENCES user_account (id)
);

INSERT INTO backup_designation (singleton) VALUES (1);

CREATE TABLE identity_audit (
    id INTEGER PRIMARY KEY,
    event TEXT NOT NULL,
    actor_id INTEGER NOT NULL REFERENCES user_account (id),
    subject_id INTEGER REFERENCES user_account (id),
    old_grantee_id INTEGER REFERENCES user_account (id),
    new_grantee_id INTEGER REFERENCES user_account (id),
    old_state TEXT,
    new_state TEXT,
    occurred_at INTEGER NOT NULL
);
