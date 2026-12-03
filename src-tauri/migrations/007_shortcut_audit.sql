ALTER TABLE optimization_logs ADD COLUMN shortcut_from TEXT;
ALTER TABLE optimization_logs ADD COLUMN shortcut_to TEXT;

DROP VIEW operation_history;
CREATE VIEW operation_history AS
SELECT log.id, log.at, log.action, log.target, log.status, log.detail,
       log.before_bytes, log.file_effect, log.recovery_id, quarantine.state AS recovery_state,
       log.shortcut_from, log.shortcut_to
FROM optimization_logs AS log
LEFT JOIN quarantine ON quarantine.id = log.recovery_id;

PRAGMA user_version=7;
