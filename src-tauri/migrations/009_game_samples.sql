CREATE TABLE gaming_samples (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES gaming_sessions(id),
    payload TEXT NOT NULL
);
CREATE INDEX gaming_samples_session_id ON gaming_samples(session_id, id);
PRAGMA user_version = 9;
