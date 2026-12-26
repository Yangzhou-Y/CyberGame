-- Keep original reports verbatim. Missing measurements remain NULL.
CREATE TABLE system_snapshots (
    diagnostic_at INTEGER PRIMARY KEY REFERENCES diagnostic_results(at) ON DELETE CASCADE,
    measured_at INTEGER NOT NULL,
    available_memory INTEGER,
    commit_used INTEGER,
    available_disk INTEGER
);

CREATE VIEW measured_capacity AS
WITH readings AS (
    SELECT at, CASE WHEN json_valid(report) THEN report ELSE '{}' END AS doc
    FROM diagnostic_results
), amounts AS (
    SELECT at, json_extract(doc, '$.capacity.at') AS measured,
           json_extract(doc, '$.capacity.physical.total') AS memory,
           json_extract(doc, '$.capacity.physical.used') AS used_memory,
           json_extract(doc, '$.capacity.commit.used') AS committed,
           json_extract(doc, '$.capacity.disk.total') AS disk,
           json_extract(doc, '$.capacity.disk.used') AS used_disk
    FROM readings
)
SELECT at AS diagnostic_at, measured AS measured_at,
       CASE WHEN typeof(memory)='integer' AND typeof(used_memory)='integer'
                 AND used_memory BETWEEN 0 AND memory THEN memory-used_memory END AS available_memory,
       CASE WHEN typeof(committed)='integer' AND committed>=0 THEN committed END AS commit_used,
       CASE WHEN typeof(disk)='integer' AND typeof(used_disk)='integer'
                 AND used_disk BETWEEN 0 AND disk THEN disk-used_disk END AS available_disk
FROM amounts WHERE typeof(measured)='integer' AND measured>=0;

INSERT INTO system_snapshots SELECT * FROM measured_capacity;
CREATE TRIGGER snapshot_insert AFTER INSERT ON diagnostic_results BEGIN
    -- INSERT OR REPLACE can reuse a timestamp without firing a DELETE trigger.
    DELETE FROM system_snapshots WHERE diagnostic_at=NEW.at;
    INSERT INTO system_snapshots SELECT * FROM measured_capacity WHERE diagnostic_at=NEW.at;
END;
CREATE TRIGGER snapshot_update AFTER UPDATE ON diagnostic_results BEGIN
    DELETE FROM system_snapshots WHERE diagnostic_at=OLD.at;
    INSERT INTO system_snapshots SELECT * FROM measured_capacity WHERE diagnostic_at=NEW.at;
END;
CREATE TRIGGER snapshot_delete AFTER DELETE ON diagnostic_results BEGIN
    DELETE FROM system_snapshots WHERE diagnostic_at=OLD.at;
END;

-- Descriptive audit metadata only. Execution and confirmation stay in Rust.
CREATE TABLE optimization_rules (
    rule_id TEXT PRIMARY KEY NOT NULL,
    action TEXT UNIQUE NOT NULL,
    category TEXT NOT NULL,
    risk TEXT NOT NULL,
    in_recovery INTEGER NOT NULL DEFAULT 0 CHECK(in_recovery IN (0,1))
);
INSERT INTO optimization_rules VALUES
    ('system.inspect','检查本机配置','系统','只读',0),
    ('power.inspect','读取活动电源策略','电源','只读',0),
    ('process.inspect','检查后台进程','进程','只读',0),
    ('process.stop','结束后台进程','进程','需确认',0),
    ('process.user_stop','结束用户进程','进程','需确认',0),
    ('process.suppress','压制后台进程','进程','需确认',0),
    ('network.flush_dns','清理 DNS 缓存','网络','需确认',0),
    ('system.elevated_check','独立管理员检查','系统','管理员检查',0),
    ('system.uninstall','卸载 MSI 软件','软件','需确认',0),
    ('settings.login_enable','登记开机启动','设置','登录时启动',0),
    ('settings.login_disable','移除开机启动登记','设置','停止登录时启动',0),
    ('settings.performance_retention','调整性能历史保留期','设置','调整保留期',0),
    ('settings.audit_retention','调整操作日志保留期','设置','调整保留期',0),
    ('power.boost','启用 Boost 电源计划','电源','切换电源计划',0),
    ('power.restore','恢复 Boost 电源计划','电源','切换电源计划',0),
    ('startup.disable','禁用启动项','启动项','需确认',1),
    ('startup.shortcut','禁用启动快捷方式','启动项','需确认',1),
    ('startup.restore','恢复启动项','启动项','需确认',1),
    ('cleanup.temp','删除临时文件','清理','不可恢复',0),
    ('cleanup.cache','删除应用缓存','清理','不可恢复',0),
    ('cleanup.browser','删除浏览器缓存','清理','不可恢复',0),
    ('cleanup.log','删除旧应用日志','清理','不可恢复',0),
    ('cleanup.installer','清理安装器临时文件','清理','不可恢复',0),
    ('cleanup.recycle','永久删除回收站文件','清理','不可恢复',0),
    ('cleanup.isolate','隔离清理文件','清理','需确认',1),
    ('cleanup.purge','永久删除隔离文件','清理','不可恢复',1),
    ('quarantine.restore','恢复隔离文件','恢复','需确认',1);

-- Link to the audit row for the outcome, paths, byte counts and quarantine ID.
-- Never store startup command lines or a second copy of backup contents.
CREATE TABLE cleanup_logs (
    operation_id INTEGER PRIMARY KEY REFERENCES optimization_logs(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL REFERENCES optimization_rules(rule_id)
);
CREATE TABLE recovery_records (
    operation_id INTEGER PRIMARY KEY REFERENCES optimization_logs(id) ON DELETE CASCADE,
    rule_id TEXT NOT NULL REFERENCES optimization_rules(rule_id)
);
CREATE TABLE startup_backups (
    operation_id INTEGER PRIMARY KEY REFERENCES optimization_logs(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('shortcut','registry','unknown'))
);

CREATE VIEW recorded_backups AS
SELECT id AS operation_id,
       CASE WHEN (shortcut_from IS NOT NULL AND shortcut_to IS NOT NULL)
                   OR action='禁用启动快捷方式' THEN 'shortcut'
            WHEN target GLOB 'HKCU Run · *' THEN 'registry'
            ELSE 'unknown' END AS source
FROM optimization_logs WHERE action IN ('禁用启动项','禁用启动快捷方式') AND status='成功';

INSERT INTO cleanup_logs SELECT l.id,r.rule_id FROM optimization_logs l
    JOIN optimization_rules r ON r.action=l.action WHERE r.category='清理';
INSERT INTO recovery_records SELECT l.id,r.rule_id FROM optimization_logs l
    JOIN optimization_rules r ON r.action=l.action WHERE r.in_recovery=1;
INSERT INTO startup_backups SELECT * FROM recorded_backups;

-- The action is fixed when an attempt starts. Only successful disables
-- identify a backup, while recovery history includes every attempt.
CREATE TRIGGER record_attempt AFTER INSERT ON optimization_logs BEGIN
    INSERT INTO cleanup_logs SELECT NEW.id,rule_id FROM optimization_rules
        WHERE action=NEW.action AND category='清理';
    INSERT INTO recovery_records SELECT NEW.id,rule_id FROM optimization_rules
        WHERE action=NEW.action AND in_recovery=1;
    INSERT INTO startup_backups SELECT * FROM recorded_backups WHERE operation_id=NEW.id;
END;
CREATE TRIGGER record_backup AFTER UPDATE OF status,shortcut_from,shortcut_to ON optimization_logs
WHEN NEW.action IN ('禁用启动项','禁用启动快捷方式') BEGIN
    DELETE FROM startup_backups WHERE operation_id=NEW.id;
    INSERT INTO startup_backups SELECT * FROM recorded_backups WHERE operation_id=NEW.id;
END;
CREATE TRIGGER expire_attempt AFTER DELETE ON optimization_logs BEGIN
    DELETE FROM cleanup_logs WHERE operation_id=OLD.id;
    DELETE FROM recovery_records WHERE operation_id=OLD.id;
    DELETE FROM startup_backups WHERE operation_id=OLD.id;
END;

CREATE VIEW audit_details AS
SELECT h.*, r.rule_id, r.risk, b.source AS backup_source
FROM operation_history h
LEFT JOIN cleanup_logs c ON c.operation_id=h.id
LEFT JOIN recovery_records a ON a.operation_id=h.id
LEFT JOIN startup_backups b ON b.operation_id=h.id
LEFT JOIN optimization_rules r ON r.rule_id=coalesce(c.rule_id,a.rule_id,
    (SELECT rule_id FROM optimization_rules WHERE action=h.action));

PRAGMA user_version=11;
