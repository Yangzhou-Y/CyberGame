ALTER TABLE optimization_logs ADD COLUMN before_bytes INTEGER;
ALTER TABLE optimization_logs ADD COLUMN file_effect TEXT CHECK(file_effect IN ('removed', 'isolated'));
ALTER TABLE optimization_logs ADD COLUMN recovery_id INTEGER;

CREATE VIEW operation_history AS
SELECT log.id, log.at, log.action, log.target, log.status, log.detail,
       log.before_bytes, log.file_effect, log.recovery_id, quarantine.state AS recovery_state
FROM optimization_logs AS log
LEFT JOIN quarantine ON quarantine.id = log.recovery_id;

PRAGMA user_version=6;
