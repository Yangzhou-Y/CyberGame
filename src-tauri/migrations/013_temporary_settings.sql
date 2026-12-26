-- Make earlier temporary power and process changes visible in Recovery.
INSERT INTO optimization_rules(rule_id, action, category, risk, in_recovery)
VALUES ('process.restore', '恢复后台进程设置', '进程', '还原设置', 1);

UPDATE optimization_rules SET in_recovery=1
WHERE rule_id IN ('process.suppress','power.boost','power.restore');

INSERT OR IGNORE INTO recovery_records(operation_id,rule_id)
SELECT l.id,r.rule_id FROM optimization_logs l
JOIN optimization_rules r ON r.action=l.action
WHERE r.rule_id IN ('process.suppress','process.restore','power.boost','power.restore');

PRAGMA user_version=13;
