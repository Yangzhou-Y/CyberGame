-- Existing sessions cannot be matched reliably from an executable name alone.
ALTER TABLE gaming_sessions ADD COLUMN catalog_game TEXT;
PRAGMA user_version=12;
