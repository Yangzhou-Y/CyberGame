CREATE TABLE quarantine_restore_intents (
    quarantine_id INTEGER PRIMARY KEY REFERENCES quarantine(id),
    audit_id INTEGER NOT NULL
);
PRAGMA user_version=8;
