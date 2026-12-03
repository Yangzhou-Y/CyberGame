CREATE INDEX optimization_logs_retention
    ON optimization_logs(at)
    WHERE status IN ('成功','失败','跳过');
PRAGMA user_version=5;
