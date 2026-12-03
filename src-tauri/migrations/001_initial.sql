CREATE TABLE application_settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
CREATE TABLE performance_history (at INTEGER PRIMARY KEY, cpu REAL, memory REAL NOT NULL);
CREATE TABLE diagnostic_results (at INTEGER PRIMARY KEY, report TEXT NOT NULL);
CREATE TABLE optimization_logs (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE gaming_sessions (id INTEGER PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER, process TEXT NOT NULL, samples TEXT NOT NULL DEFAULT '[]');
PRAGMA user_version=1;
