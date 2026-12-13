CREATE TABLE run_history (
    id INTEGER PRIMARY KEY,
    version TEXT NOT NULL,
    pid INTEGER NOT NULL,
    started INTEGER NOT NULL,
    observed INTEGER,
    window_state TEXT CHECK(window_state IN ('visible', 'minimized', 'hidden')),
    sampling INTEGER CHECK(sampling IN (0, 1)),
    exiting INTEGER,
    finished INTEGER
);
PRAGMA user_version = 10;
