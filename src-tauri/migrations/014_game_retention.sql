-- Keep destructive recording preferences independent from general settings.
CREATE TABLE game_retention (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    days INTEGER NOT NULL DEFAULT 0 CHECK(days IN (0, 30, 90, 365)),
    retired_id INTEGER NOT NULL DEFAULT 0
);
INSERT INTO game_retention(id) VALUES(1);
CREATE INDEX gaming_sessions_ended ON gaming_sessions(ended) WHERE ended IS NOT NULL;
PRAGMA user_version = 14;
