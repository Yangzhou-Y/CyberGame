CREATE TABLE game_profiles (
    executable TEXT PRIMARY KEY COLLATE NOCASE,
    profile TEXT NOT NULL
);
PRAGMA user_version=4;
