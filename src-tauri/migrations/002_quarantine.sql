CREATE TABLE quarantine (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    original TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('active','restored','purged','failed'))
);
CREATE INDEX quarantine_active ON quarantine(state,id);
PRAGMA user_version=2;
