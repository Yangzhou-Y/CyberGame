CREATE TABLE health_checks (
    name TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    completed INTEGER NOT NULL,
    output TEXT NOT NULL
);
PRAGMA user_version=3;
