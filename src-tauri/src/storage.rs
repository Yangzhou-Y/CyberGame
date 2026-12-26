use crate::game_detection::CatalogGame;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io::Write, path::Path};

pub mod game_retention;

const GAME_SAMPLE_ROWS: &str = "SELECT payload FROM gaming_samples WHERE session_id=?1 ORDER BY id";

fn catalog_game(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<CatalogGame>> {
    // A malformed optional label must not hide a recording or break export.
    Ok(row
        .get::<_, Option<String>>("catalog_game")?
        .and_then(|raw| serde_json::from_str(&raw).ok()))
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Dark,
    Light,
    System,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Skin {
    #[default]
    Glass,
    Expo,
    Night,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Appearance {
    pub skin: Skin,
    pub expo: Theme,
    pub night: Theme,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            skin: Skin::Glass,
            expo: Theme::Light,
            night: Theme::Dark,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub theme: Theme,
    pub appearance: Appearance,
    pub interval: u64,
    pub retention: u64,
    pub paused: bool,
    pub animations: bool,
    pub background: bool,
    pub minimize_to_tray: bool,
    pub close_to_tray: bool,
    pub record_games: bool,
    pub notify_disk: bool,
    pub notify_resources: bool,
    pub notify_temperature: bool,
    pub audit_retention: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::Dark,
            appearance: Appearance::default(),
            interval: 1000,
            retention: 30,
            paused: false,
            animations: true,
            background: true,
            minimize_to_tray: false,
            close_to_tray: false,
            record_games: true,
            notify_disk: true,
            notify_resources: false,
            notify_temperature: false,
            audit_retention: 0,
        }
    }
}

impl Settings {
    pub fn active_theme(&self) -> Theme {
        match self.appearance.skin {
            Skin::Glass => self.theme,
            Skin::Expo => self.appearance.expo,
            Skin::Night => self.appearance.night,
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.interval, 500 | 1000 | 2000 | 5000) || !(1..=90).contains(&self.retention)
        {
            return Err("刷新频率或保留天数超出支持范围".into());
        }
        if !matches!(self.audit_retention, 0 | 30 | 90 | 365) {
            return Err("操作日志保留期仅支持永久、30 天、90 天和 365 天。".into());
        }
        Ok(())
    }
}

pub struct Store(Connection);
const WRITE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

pub enum AuditEffect {
    Removed,
    Isolated(i64),
    ShortcutMoved(crate::windows::ShortcutMove),
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySection {
    Performance,
    Diagnostics,
    Operations,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GameProfile {
    pub interval: u64,
    pub notifications: bool,
    pub background_hint: bool,
    pub power_hint: bool,
}

impl Default for GameProfile {
    fn default() -> Self {
        Self {
            interval: 10,
            notifications: false,
            background_hint: false,
            power_hint: false,
        }
    }
}

impl GameProfile {
    fn valid(self) -> bool {
        matches!(self.interval, 2 | 5 | 10)
    }
}

pub const GAME_BUFFER_LIMIT: usize = 30;

#[derive(Default)]
pub struct GameBuffer {
    pending: Vec<Value>,
    pub latest: Option<Value>,
    pub warning: Option<String>,
    gap: bool,
}

impl GameBuffer {
    pub fn interrupt(&mut self) {
        self.gap = self.latest.is_some() || !self.pending.is_empty();
    }

    pub fn pending(&self) -> &[Value] {
        &self.pending
    }

    pub fn checkpoint(&mut self, store: &mut Store, id: i64, mut point: Value) {
        // Preserve the oldest unsaved batch. Never overwrite a point or invent a
        // reading for a time when the buffer was full.
        if self.pending.len() < GAME_BUFFER_LIMIT {
            if self.gap {
                point["gap_before"] = json!(true);
                self.gap = false;
            }
            self.pending.push(point);
        } else {
            self.gap = true;
        }
        match store.game_checkpoint(id, &self.pending) {
            Ok(()) => {
                self.latest = self.pending.pop();
                self.pending.clear();
                self.warning = None;
            }
            Err(error) => {
                self.warning = Some(format!(
                    "游戏记录写入失败，{} 条样本尚未保存。退出前请检查磁盘空间和写入权限（{error}）",
                    self.pending.len()
                ));
            }
        }
    }
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let mut db = Connection::open(path)?;
        db.busy_timeout(WRITE_TIMEOUT)?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version: u32 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version == 0 {
            tx.execute_batch(include_str!("../migrations/001_initial.sql"))?;
        }
        if version < 2 {
            tx.execute_batch(include_str!("../migrations/002_quarantine.sql"))?;
        }
        if version < 3 {
            tx.execute_batch(include_str!("../migrations/003_health_checks.sql"))?;
        }
        if version < 4 {
            tx.execute_batch(include_str!("../migrations/004_game_profiles.sql"))?;
        }
        if version < 5 {
            tx.execute_batch(include_str!("../migrations/005_audit_retention.sql"))?;
        }
        if version < 6 {
            tx.execute_batch(include_str!("../migrations/006_file_audit.sql"))?;
        }
        if version < 7 {
            tx.execute_batch(include_str!("../migrations/007_shortcut_audit.sql"))?;
        }
        if version < 8 {
            tx.execute_batch(include_str!("../migrations/008_quarantine_restore.sql"))?;
        }
        if version < 9 {
            tx.execute_batch(include_str!("../migrations/009_game_samples.sql"))?;
        }
        if version < 10 {
            tx.execute_batch(include_str!("../migrations/010_run_history.sql"))?;
        }
        if version < 11 {
            tx.execute_batch(include_str!("../migrations/011_diagnostic_snapshots.sql"))?;
        }
        if version < 12 {
            tx.execute_batch(include_str!("../migrations/012_game_identity.sql"))?;
        }
        if version < 13 {
            tx.execute_batch(include_str!("../migrations/013_temporary_settings.sql"))?;
        }
        if version < 14 {
            tx.execute_batch(include_str!("../migrations/014_game_retention.sql"))?;
        }
        // Older releases strictly validate application_settings. Keep optional visual
        // preferences separate so they can still read the original settings on rollback.
        tx.execute_batch("CREATE TABLE IF NOT EXISTS appearance_settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);")?;
        tx.commit()?;
        Ok(Self(db))
    }

    // Called only after acquiring the exclusive profile lock. Row order remains
    // reliable across clock changes, including two launches in one millisecond.
    pub fn begin_run(&mut self, at: u64) -> rusqlite::Result<i64> {
        let tx = self.0.transaction()?;
        tx.execute(
            "INSERT INTO run_history(version,pid,started) VALUES (?1,?2,?3)",
            params![env!("CARGO_PKG_VERSION"), std::process::id(), at],
        )?;
        let id = tx.last_insert_rowid();
        tx.execute(
            "DELETE FROM run_history WHERE id NOT IN
             (SELECT id FROM run_history ORDER BY id DESC LIMIT 6)",
            [],
        )?;
        tx.commit()?;
        Ok(id)
    }

    // A diagnostic update must not stall sampling or shutdown behind a busy
    // SQLite writer. The store mutex serializes access to this connection.
    fn update_run(&self, sql: &str, values: impl rusqlite::Params) -> rusqlite::Result<()> {
        self.0.busy_timeout(std::time::Duration::ZERO)?;
        let result = self.0.execute(sql, values);
        self.0.busy_timeout(WRITE_TIMEOUT)?;
        result.map(|_| ())
    }

    pub fn observe_run(
        &self,
        id: i64,
        at: u64,
        window: &str,
        sampling: bool,
    ) -> rusqlite::Result<()> {
        self.update_run(
            "UPDATE run_history SET observed=?2, window_state=?3, sampling=?4
             WHERE id=?1 AND exiting IS NULL AND finished IS NULL",
            params![id, at, window, sampling],
        )
    }

    pub fn mark_exit(&self, id: i64, at: u64, finished: bool) -> rusqlite::Result<()> {
        let sql = if finished {
            "UPDATE run_history SET finished=?2 WHERE id=?1 AND finished IS NULL"
        } else {
            "UPDATE run_history SET exiting=?2 WHERE id=?1 AND exiting IS NULL AND finished IS NULL"
        };
        self.update_run(sql, params![id, at])
    }

    pub fn previous_runs(&self, current: i64) -> rusqlite::Result<Vec<Value>> {
        self.0
            .prepare(
                "SELECT version,pid,started,observed,window_state,sampling,exiting,finished
                 FROM run_history WHERE id < ?1 ORDER BY id DESC LIMIT 5",
            )?
            .query_map([current], |row| {
                Ok(json!({
                    "version":row.get::<_, String>(0)?,
                    "pid":row.get::<_, u32>(1)?,
                    "started":row.get::<_, u64>(2)?,
                    "observed":row.get::<_, Option<u64>>(3)?,
                    "window":row.get::<_, Option<String>>(4)?,
                    "sampling":row.get::<_, Option<bool>>(5)?,
                    "exiting":row.get::<_, Option<u64>>(6)?,
                    "finished":row.get::<_, Option<u64>>(7)?,
                }))
            })?
            .collect()
    }

    pub fn settings(&self) -> Settings {
        Self::read_settings(&self.0).unwrap_or_default()
    }

    fn read_settings(connection: &Connection) -> rusqlite::Result<Settings> {
        let value = connection
            .query_row(
                "SELECT value FROM application_settings WHERE id=1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        let Some(value) = value else {
            return Ok(Settings::default());
        };
        // A corrupt policy must never authorize pruning under a shorter default.
        let mut settings: Settings = serde_json::from_str(&value).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })?;
        settings.validate().map_err(|message| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                message.into(),
            )
        })?;
        let appearance: Option<String> = connection
            .query_row(
                "SELECT value FROM appearance_settings WHERE id=1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(raw) = appearance {
            settings.appearance = serde_json::from_str(&raw).unwrap_or_default();
        }
        Ok(settings)
    }

    pub fn save_settings(
        &mut self,
        settings: &Settings,
        finish_game: Option<(i64, u64, &[Value])>,
        confirmed_audit_retention: bool,
        confirmed_performance_retention: Option<[u64; 2]>,
        at: u64,
    ) -> Result<(), String> {
        settings.validate()?;
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let saved = Self::read_settings(&tx).map_err(|e| e.to_string())?;
        let previous = saved.audit_retention;
        let next = settings.audit_retention;
        let shortens = next != 0 && (previous == 0 || next < previous);
        if shortens && !confirmed_audit_retention {
            return Err("缩短操作日志保留期会永久清除过期记录，请先确认。".into());
        }
        let days = settings.retention;
        if days < saved.retention
            && confirmed_performance_retention != Some([saved.retention, days])
        {
            return Err("缩短性能历史保留期会永久清除过期样本，请核对天数并确认。".into());
        }
        if days != saved.retention {
            let removed = if days < saved.retention {
                Self::delete_expired_samples(&tx, at, days).map_err(|e| e.to_string())?
            } else {
                0
            };
            let detail = format!(
                "从 {} 天改为 {days} 天，本次清除 {removed} 条样本",
                saved.retention
            );
            tx.execute(
                "INSERT INTO optimization_logs(at,action,target,status,detail) VALUES (?1,'调整性能历史保留期','性能历史','成功',?2)",
                params![at, detail],
            ).map_err(|e| e.to_string())?;
        }
        let mut base = serde_json::to_value(settings).map_err(|e| e.to_string())?;
        let appearance = base
            .as_object_mut()
            .and_then(|obj| obj.remove("appearance"))
            .ok_or("无法保存主题设置")?;
        tx.execute("INSERT INTO appearance_settings(id,value) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
            [appearance.to_string()]).map_err(|e| e.to_string())?;
        tx.execute("INSERT INTO application_settings(id,value) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
            [base.to_string()]).map_err(|e| e.to_string())?;
        if let Some((id, at, samples)) = finish_game {
            Self::write_game(&tx, id, Some(at), samples).map_err(|e| e.to_string())?;
        }
        if previous != next {
            let removed = if shortens {
                Self::delete_expired_audit(&tx, at, next).map_err(|e| e.to_string())?
            } else {
                0
            };
            let policy = if next == 0 {
                "永久".to_owned()
            } else {
                format!("{next} 天")
            };
            let detail = format!("保留 {policy}，本次清除 {removed} 条已结束记录");
            tx.execute(
                "INSERT INTO optimization_logs(at,action,target,status,detail) VALUES (?1,'调整操作日志保留期','本机审计日志','成功',?2)",
                params![at, detail],
            ).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn prune_expired_audit(&mut self, at: u64) -> rusqlite::Result<usize> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let days = Self::read_settings(&tx)?.audit_retention;
        let removed = Self::delete_expired_audit(&tx, at, days)?;
        tx.commit()?;
        Ok(removed)
    }

    fn delete_expired_audit(
        connection: &Connection,
        at: u64,
        days: u64,
    ) -> rusqlite::Result<usize> {
        if days == 0 {
            return Ok(0);
        }
        connection.execute(
            "DELETE FROM optimization_logs WHERE at < ?1 AND status IN ('成功','失败','跳过')",
            [at.saturating_sub(days * 86_400_000)],
        )
    }

    fn delete_expired_samples(db: &Connection, at: u64, days: u64) -> rusqlite::Result<usize> {
        db.execute(
            "DELETE FROM performance_history WHERE at < ?1",
            [at.saturating_sub(days * 86_400_000)],
        )
    }

    pub fn sample(&mut self, at: u64, cpu: Option<f32>, memory: f64) -> rusqlite::Result<()> {
        let tx = self.0.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO performance_history VALUES (?1,?2,?3)",
            params![at, cpu, memory],
        )?;
        // An in-flight monitor sample may predate an extension of the retention period.
        if let Ok(settings) = Self::read_settings(&tx) {
            Self::delete_expired_samples(&tx, at, settings.retention)?;
        }
        tx.commit()
    }

    pub fn audit_begin(&self, at: u64, action: &str, target: &str) -> rusqlite::Result<i64> {
        self.audit_begin_with_size(at, action, target, None)
    }

    pub fn audit_begin_with_size(
        &self,
        at: u64,
        action: &str,
        target: &str,
        before_bytes: Option<u64>,
    ) -> rusqlite::Result<i64> {
        self.0.execute("INSERT INTO optimization_logs(at,action,target,status,detail,before_bytes) VALUES (?1,?2,?3,'待核对','',?4)", params![at, action, target, before_bytes])?;
        Ok(self.0.last_insert_rowid())
    }

    pub fn audit_end(
        &self,
        id: i64,
        status: &str,
        detail: &str,
        effect: Option<AuditEffect>,
    ) -> rusqlite::Result<()> {
        let (file_effect, recovery_id, shortcut) = match effect {
            Some(AuditEffect::Removed) => (Some("removed"), None, None),
            Some(AuditEffect::Isolated(id)) => (Some("isolated"), Some(id), None),
            Some(AuditEffect::ShortcutMoved(paths)) => (None, None, Some(paths)),
            None => (None, None, None),
        };
        self.0.execute(
            "UPDATE optimization_logs SET status=?2, detail=?3, file_effect=?4, recovery_id=?5, shortcut_from=?6, shortcut_to=?7 WHERE id=?1",
            params![id, status, detail, file_effect, recovery_id,
                shortcut.as_ref().map(|paths| paths.from.to_string_lossy()),
                shortcut.as_ref().map(|paths| paths.to.to_string_lossy())],
        )?;
        Ok(())
    }

    pub(crate) fn reserve_quarantine(
        &self,
        at: u64,
        original: &str,
        fingerprint: &str,
    ) -> rusqlite::Result<i64> {
        self.0.execute(
            "INSERT INTO quarantine(at,original,fingerprint,state) VALUES(?1,?2,?3,'active')",
            params![at, original, fingerprint],
        )?;
        Ok(self.0.last_insert_rowid())
    }

    pub(crate) fn quarantine_records(
        &self,
        id: Option<i64>,
    ) -> rusqlite::Result<Vec<(i64, u64, String, String)>> {
        let mut stmt = self.0.prepare("SELECT id,at,original,fingerprint FROM quarantine WHERE state='active' AND (?1 IS NULL OR id=?1) ORDER BY id DESC")?;
        stmt.query_map([id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect()
    }

    pub(crate) fn finish_quarantine(&self, id: i64, state: &str) -> rusqlite::Result<()> {
        self.0.execute(
            "UPDATE quarantine SET state=?2 WHERE id=?1 AND state='active'",
            params![id, state],
        )?;
        Ok(())
    }

    pub(crate) fn begin_quarantine_restore(&self, id: i64, audit_id: i64) -> rusqlite::Result<()> {
        self.0.execute(
            "INSERT INTO quarantine_restore_intents(quarantine_id,audit_id) VALUES(?1,?2)",
            params![id, audit_id],
        )?;
        Ok(())
    }

    pub(crate) fn pending_quarantine_restores(
        &self,
    ) -> rusqlite::Result<Vec<(i64, String, String)>> {
        self.0
            .prepare(
                "SELECT q.id,q.original,q.fingerprint FROM quarantine AS q
             JOIN quarantine_restore_intents AS i ON i.quarantine_id=q.id WHERE q.state='active'",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect()
    }

    pub(crate) fn settle_quarantine_restore(
        &mut self,
        id: i64,
        restored: bool,
        detail: &str,
    ) -> rusqlite::Result<()> {
        let tx = self.0.transaction()?;
        if restored {
            tx.execute(
                "UPDATE quarantine SET state='restored' WHERE id=?1 AND state='active'",
                [id],
            )?;
        }
        tx.execute(
            "UPDATE optimization_logs SET status=?2,detail=?3
             WHERE id=(SELECT audit_id FROM quarantine_restore_intents WHERE quarantine_id=?1)",
            params![id, if restored { "成功" } else { "失败" }, detail],
        )?;
        tx.execute(
            "DELETE FROM quarantine_restore_intents WHERE quarantine_id=?1",
            [id],
        )?;
        tx.commit()
    }

    pub fn diagnosis(&self, at: u64, report: &Value) -> rusqlite::Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO diagnostic_results VALUES(?1,?2)",
            params![at, report.to_string()],
        )?;
        Ok(())
    }

    pub fn save_health(
        &self,
        name: &str,
        at: u64,
        result: &Result<String, String>,
    ) -> rusqlite::Result<()> {
        let output: String = result
            .as_ref()
            .unwrap_or_else(|error| error)
            .chars()
            .take(100_000)
            .collect();
        self.0.execute("INSERT INTO health_checks VALUES(?1,?2,?3,?4) ON CONFLICT(name) DO UPDATE SET at=excluded.at,completed=excluded.completed,output=excluded.output WHERE excluded.at>=health_checks.at",
            params![name,at,result.is_ok(),output])?;
        Ok(())
    }

    pub fn health(&self, since: u64) -> rusqlite::Result<Vec<(String, bool, String)>> {
        let mut stmt = self
            .0
            .prepare("SELECT name,completed,output FROM health_checks WHERE at>=?1")?;
        stmt.query_map([since], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect()
    }

    pub fn history(&self, limit: u32) -> rusqlite::Result<Value> {
        let performance = self.history_rows(HistorySection::Performance, i64::MAX, limit)?;
        let diagnostics = self.history_rows(HistorySection::Diagnostics, i64::MAX, limit)?;
        let operations = self.history_rows(HistorySection::Operations, i64::MAX, limit)?;
        Ok(json!({"performance":performance,"operations":operations,"diagnostics":diagnostics}))
    }

    pub fn dashboard_activity(&self) -> rusqlite::Result<Value> {
        let diagnosis = self.history_rows(HistorySection::Diagnostics, i64::MAX, 1)?;
        let operations = self.history_rows(HistorySection::Operations, i64::MAX, 5)?;
        Ok(json!({"diagnosis":diagnosis.first(),"operations":operations}))
    }

    pub fn history_page(
        &self,
        section: HistorySection,
        before: Option<i64>,
    ) -> rusqlite::Result<Value> {
        let limit = if matches!(section, HistorySection::Performance) {
            300
        } else {
            50
        };
        let upper = before.map_or(i64::MAX, |cursor| cursor.saturating_sub(1));
        let mut items = self.history_rows(section, upper, limit + 1)?;
        let next = if items.len() > limit as usize {
            items.pop();
            let key = if matches!(section, HistorySection::Operations) {
                "id"
            } else {
                "at"
            };
            items.last().and_then(|item| item[key].as_i64())
        } else {
            None
        };
        Ok(json!({"items":items,"next":next}))
    }

    pub fn export_history(
        database: &Path,
        writer: &mut impl Write,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let reader = Self(Connection::open_with_flags(
            database,
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?);
        reader.0.busy_timeout(std::time::Duration::from_secs(3))?;
        let snapshot = reader.0.unchecked_transaction()?;
        let sections = [
            ("performance", HistorySection::Performance, "at"),
            ("diagnostics", HistorySection::Diagnostics, "at"),
            ("operations", HistorySection::Operations, "id"),
        ];
        writer.write_all(b"{")?;
        for (index, (name, section, key)) in sections.into_iter().enumerate() {
            if index != 0 {
                writer.write_all(b",")?;
            }
            write!(writer, "\n\"{name}\":[")?;
            let mut upper = i64::MAX;
            let mut first = true;
            const BATCH: u32 = 128;
            loop {
                let rows = reader.history_rows(section, upper, BATCH)?;
                for row in &rows {
                    if !first {
                        writer.write_all(b",")?;
                    }
                    serde_json::to_writer(&mut *writer, row)?;
                    first = false;
                }
                if rows.len() < BATCH as usize {
                    break;
                }
                let cursor = rows
                    .last()
                    .and_then(|row| row[key].as_i64())
                    .ok_or("历史记录缺少有效分页位置")?;
                upper = cursor.checked_sub(1).ok_or("历史记录分页位置超出范围")?;
            }
            writer.write_all(b"]")?;
        }
        writer.write_all(b",\n\"gaming_sessions\":[")?;
        reader.export_games(writer)?;
        writer.write_all(b"]")?;
        writer.write_all(b"\n}\n")?;
        snapshot.commit()?;
        Ok(())
    }

    fn export_games(&self, writer: &mut impl Write) -> Result<(), Box<dyn std::error::Error>> {
        let mut session_query = self.0.prepare(
            "SELECT id,started,ended,process,catalog_game FROM gaming_sessions ORDER BY id DESC",
        )?;
        let mut sample_query = self.0.prepare(GAME_SAMPLE_ROWS)?;
        let mut sessions = session_query.query([])?;
        let mut first_session = true;
        while let Some(session) = sessions.next()? {
            let id: i64 = session.get(0)?;
            let started: u64 = session.get(1)?;
            let ended: Option<u64> = session.get(2)?;
            let process: String = session.get(3)?;
            if !first_session {
                writer.write_all(b",")?;
            }
            first_session = false;
            write!(
                writer,
                "{{\"id\":{id},\"started\":{started},\"ended\":{},\"process\":{}",
                serde_json::to_string(&ended)?,
                serde_json::to_string(&process)?,
            )?;
            if let Some(game) = catalog_game(session)? {
                writer.write_all(b",\"catalog_game\":")?;
                serde_json::to_writer(&mut *writer, &game)?;
            }
            writer.write_all(b",\"samples\":[")?;
            let legacy = self.legacy_game_samples(id)?;
            let recorded = sample_query
                .query_map([id], |row| row.get::<_, String>(0))?
                .map(|row| row.map(|payload| serde_json::from_str(&payload).unwrap_or_default()));
            for (index, sample) in legacy.into_iter().map(Ok).chain(recorded).enumerate() {
                if index != 0 {
                    writer.write_all(b",")?;
                }
                serde_json::to_writer(&mut *writer, &sample?)?;
            }
            writer.write_all(b"]}")?;
        }
        Ok(())
    }

    fn history_rows(
        &self,
        section: HistorySection,
        upper: i64,
        limit: u32,
    ) -> rusqlite::Result<Vec<Value>> {
        let bounds = params![upper, limit];
        match section {
            HistorySection::Performance => self.0
                .prepare("SELECT at,cpu,memory FROM performance_history WHERE at<=?1 ORDER BY at DESC LIMIT ?2")?
                .query_map(bounds, |r| Ok(json!({"at":r.get::<_,u64>(0)?,"cpu":r.get::<_,Option<f32>>(1)?,"memory":r.get::<_,f64>(2)?})))?
                .collect(),
            HistorySection::Operations => self.0
                .prepare("SELECT * FROM audit_details WHERE id<=?1 ORDER BY id DESC LIMIT ?2")?
                .query_map(bounds, Self::operation_row)?
                .collect(),
            HistorySection::Diagnostics => self.0
                .prepare("SELECT d.at,d.report,p.measured_at,
                                 s.available_memory-p.available_memory,
                                 s.commit_used-p.commit_used,s.available_disk-p.available_disk
                          FROM diagnostic_results d
                          LEFT JOIN system_snapshots s ON s.diagnostic_at=d.at
                          LEFT JOIN system_snapshots p ON p.diagnostic_at=(
                              SELECT max(diagnostic_at) FROM system_snapshots
                              WHERE diagnostic_at<s.diagnostic_at)
                          WHERE d.at<=?1 ORDER BY d.at DESC LIMIT ?2")?
                .query_map(bounds, |r| {
                    let report = serde_json::from_str::<Value>(&r.get::<_, String>(1)?).unwrap_or_default();
                    let mut item = json!({"at":r.get::<_,u64>(0)?,"report":report});
                    if let Some(previous) = r.get::<_, Option<u64>>(2)? {
                        item["change"] = json!({
                            "previous_at": previous,
                            "available_memory": r.get::<_, Option<i64>>(3)?,
                            "commit_used": r.get::<_, Option<i64>>(4)?,
                            "available_disk": r.get::<_, Option<i64>>(5)?,
                        });
                    }
                    Ok(item)
                })?
                .collect(),
        }
    }

    fn operation_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
        let recovery_id = row.get::<_, Option<i64>>(8)?;
        let recovery_state = row.get::<_, Option<String>>(9)?;
        let shortcut = row
            .get::<_, Option<String>>(10)?
            .zip(row.get::<_, Option<String>>(11)?);
        Ok(json!({
            "id":row.get::<_,i64>(0)?, "at":row.get::<_,u64>(1)?, "action":row.get::<_,String>(2)?,
            "target":row.get::<_,String>(3)?, "status":row.get::<_,String>(4)?, "detail":row.get::<_,String>(5)?,
            "before_bytes":row.get::<_,Option<u64>>(6)?, "file_effect":row.get::<_,Option<String>>(7)?,
            "recovery":recovery_id.map(|id|json!({"id":id,"state":recovery_state})),
            "shortcut_move":shortcut.map(|(from,to)|json!({"from":from,"to":to})),
            "rule_id":row.get::<_,Option<String>>("rule_id")?,
            "risk":row.get::<_,Option<String>>("risk")?,
            "backup_source":row.get::<_,Option<String>>("backup_source")?,
        }))
    }

    pub fn recovery_operations(&self) -> rusqlite::Result<Vec<Value>> {
        self.0.prepare(
            "SELECT * FROM audit_details
             WHERE id IN (SELECT operation_id FROM recovery_records ORDER BY operation_id DESC LIMIT 50)
             ORDER BY id DESC",
        )?.query_map([], Self::operation_row)?.collect()
    }

    pub fn game_start(
        &self,
        at: u64,
        process: &str,
        game: Option<&CatalogGame>,
    ) -> rusqlite::Result<i64> {
        let label = game
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        // A stale history/export link must never resolve to a different game.
        self.0.query_row(
            "INSERT INTO gaming_sessions(id,started,process,catalog_game)
             SELECT MAX(retired_id, COALESCE((SELECT MAX(id) FROM gaming_sessions),0))+1,?1,?2,?3
             FROM game_retention WHERE id=1 RETURNING id",
            params![at, process, label],
            |row| row.get(0),
        )
    }

    pub fn game_profile(&self, executable: &str) -> rusqlite::Result<GameProfile> {
        let profile = self
            .0
            .query_row(
                "SELECT profile FROM game_profiles WHERE executable=?1",
                [executable],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        Ok(profile
            .and_then(|value| serde_json::from_str::<GameProfile>(&value).ok())
            .filter(|profile| profile.valid())
            .unwrap_or_default())
    }

    pub fn save_game_profile(&self, executable: &str, profile: GameProfile) -> Result<(), String> {
        if !profile.valid() {
            return Err("游戏采样频率仅支持 2、5 或 10 秒。".into());
        }
        self.0.execute(
            "INSERT INTO game_profiles(executable,profile) VALUES(?1,?2) ON CONFLICT(executable) DO UPDATE SET profile=excluded.profile",
            params![executable, serde_json::to_string(&profile).map_err(|e| e.to_string())?],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn game_checkpoint(&mut self, id: i64, samples: &[Value]) -> rusqlite::Result<()> {
        let tx = self.0.transaction()?;
        Self::write_game(&tx, id, None, samples)?;
        tx.commit()
    }

    pub fn game_end(&mut self, id: i64, at: u64, samples: &[Value]) -> rusqlite::Result<()> {
        let tx = self.0.transaction()?;
        Self::write_game(&tx, id, Some(at), samples)?;
        tx.commit()
    }

    fn write_game(
        db: &Connection,
        id: i64,
        at: Option<u64>,
        samples: &[Value],
    ) -> rusqlite::Result<()> {
        let open = if let Some(at) = at {
            db.execute(
                "UPDATE gaming_sessions SET ended=?2 WHERE id=?1 AND ended IS NULL AND samples='[]'",
                params![id, at],
            )? == 1
        } else {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM gaming_sessions WHERE id=?1 AND ended IS NULL AND samples='[]')",
                [id], |row| row.get::<_,bool>(0),
            )?
        };
        if !open {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        let mut insert =
            db.prepare_cached("INSERT INTO gaming_samples(session_id,payload) VALUES(?1,?2)")?;
        for sample in samples {
            insert.execute(params![id, sample.to_string()])?;
        }
        Ok(())
    }

    pub fn games(&self) -> rusqlite::Result<Value> {
        let mut stmt = self.0.prepare(
            "SELECT id,started,ended,process,catalog_game FROM gaming_sessions ORDER BY id DESC LIMIT 50",
        )?;
        let games = stmt
            .query_map([], |r| {
                let id = r.get::<_, i64>(0)?;
                Ok(json!({"id":id,"started":r.get::<_,u64>(1)?,
            "ended":r.get::<_,Option<u64>>(2)?,"process":r.get::<_,String>(3)?,
            "catalog_game":catalog_game(r)?,"samples":self.game_sample_page(id,None)?["samples"]}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!(games))
    }

    pub fn game_catalog(&self, before: Option<i64>) -> rusqlite::Result<Value> {
        const PAGE_SIZE: usize = 20;
        let mut stmt = self.0.prepare(
            "SELECT id,started,ended,process,catalog_game,
                CASE WHEN json_valid(samples) THEN COALESCE(json_array_length(samples),0) ELSE 0 END
                + (SELECT count(*) FROM gaming_samples WHERE session_id=gaming_sessions.id)
             FROM gaming_sessions WHERE id < ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let mut sessions = stmt
            .query_map(params![before.unwrap_or(i64::MAX), PAGE_SIZE + 1], |r| {
                let id = r.get::<_, i64>(0)?;
                Ok((
                    id,
                    json!({"id":id,"started":r.get::<_,u64>(1)?,
                    "ended":r.get::<_,Option<u64>>(2)?,"process":r.get::<_,String>(3)?,
                    "catalog_game":catalog_game(r)?,"sample_count":r.get::<_,u64>(5)?}),
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = (sessions.len() > PAGE_SIZE).then(|| sessions[PAGE_SIZE - 1].0);
        sessions.truncate(PAGE_SIZE);
        Ok(
            json!({"sessions":sessions.into_iter().map(|(_, row)| row).collect::<Vec<_>>(),"next":next}),
        )
    }

    pub fn game_samples(&self, id: i64) -> rusqlite::Result<Vec<Value>> {
        let mut samples = self.legacy_game_samples(id)?;
        let mut stmt = self.0.prepare(GAME_SAMPLE_ROWS)?;
        for row in stmt.query_map([id], |row| row.get::<_, String>(0))? {
            samples.push(serde_json::from_str(&row?).unwrap_or_default());
        }
        Ok(samples)
    }

    fn legacy_game_samples(&self, id: i64) -> rusqlite::Result<Vec<Value>> {
        self.0.query_row(
            "SELECT samples FROM gaming_sessions WHERE id=?1",
            [id],
            |r| {
                let samples: String = r.get(0)?;
                Ok(serde_json::from_str(&samples).unwrap_or_default())
            },
        )
    }

    pub fn game_sample_page(&self, id: i64, before: Option<i64>) -> rusqlite::Result<Value> {
        const PAGE_SIZE: usize = 2160;
        let legacy = self.legacy_game_samples(id)?;
        if !legacy.is_empty() {
            let end = before
                .and_then(|cursor| usize::try_from(cursor).ok())
                .unwrap_or(legacy.len())
                .min(legacy.len());
            let start = end.saturating_sub(PAGE_SIZE);
            return Ok(json!({"samples":&legacy[start..end],"next":(start!=0).then_some(start)}));
        }
        let mut stmt = self.0.prepare("SELECT id,payload FROM gaming_samples WHERE session_id=?1 AND id < ?2 ORDER BY id DESC LIMIT ?3")?;
        let mut rows = stmt
            .query_map(
                params![id, before.unwrap_or(i64::MAX), PAGE_SIZE + 1],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let next = (rows.len() > PAGE_SIZE).then(|| rows[PAGE_SIZE - 1].0);
        rows.truncate(PAGE_SIZE);
        let samples: Vec<Value> = rows
            .into_iter()
            .rev()
            .map(|(_, payload)| serde_json::from_str(&payload).unwrap_or_default())
            .collect();
        Ok(json!({"samples":samples,"next":next}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_process_names_keep_distinct_catalog_labels_in_history_and_export() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let legacy = db.game_start(1, "Game.exe", None).unwrap();
        let steam = CatalogGame {
            platform: "Steam".into(),
            title: "星河 \"II\"".into(),
            app_id: "42".into(),
        };
        let epic = CatalogGame {
            platform: "Epic".into(),
            title: "风之谷".into(),
            app_id: "item-7".into(),
        };
        let first = db.game_start(2, "Game.exe", Some(&steam)).unwrap();
        let second = db.game_start(3, "Game.exe", Some(&epic)).unwrap();
        let recent = db.games().unwrap();
        let page = db.game_catalog(Some(second)).unwrap();
        assert_eq!(page["sessions"][0]["id"], first);
        assert_eq!(page["sessions"][0]["catalog_game"], json!(steam));
        assert_eq!(recent[0]["catalog_game"], json!(epic));
        assert_eq!(recent[2]["id"], legacy);
        assert!(recent[2]["catalog_game"].is_null());
        let mut buffer = vec![b'['];
        db.export_games(&mut buffer).unwrap();
        buffer.push(b']');
        let exported: Value = serde_json::from_slice(&buffer).unwrap();
        assert_eq!(exported[0]["catalog_game"], json!(epic));
        assert_eq!(exported[1]["catalog_game"], json!(steam));
        assert!(exported[2].get("catalog_game").is_none());
        db.0.execute(
            "UPDATE gaming_sessions SET catalog_game='invalid' WHERE id=?1",
            [second],
        )
        .unwrap();
        assert!(db.games().unwrap()[0]["catalog_game"].is_null());
    }

    #[test]
    fn diagnostic_changes_use_the_previous_measured_report_across_pages() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let report = |at, used, committed| {
            json!({"capacity":{"at":at,"physical":{"total":100,"used":used},
                "commit":{"used":committed},"disk":null}})
        };
        db.diagnosis(10, &report(9, 80, 40)).unwrap();
        db.diagnosis(20, &json!({"score":70})).unwrap();
        db.diagnosis(30, &report(29, 60, 31)).unwrap();
        let latest = db.history(1).unwrap();
        assert_eq!(
            latest["diagnostics"][0]["change"],
            json!({"previous_at":9,"available_memory":20,"commit_used":-9,"available_disk":null})
        );
        db.diagnosis(10, &json!({})).unwrap();
        let replaced = db.history(1).unwrap();
        assert!(replaced["diagnostics"][0].get("change").is_none());
    }

    #[test]
    fn temporary_settings_appear_in_recovery_with_failure_reasons() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        for name in [
            "启用 Boost 电源计划",
            "恢复 Boost 电源计划",
            "压制后台进程",
            "恢复后台进程设置",
        ] {
            let id = db.audit_begin(1, name, "fixture").unwrap();
            db.audit_end(id, "失败", "已保留外部设置", None).unwrap();
        }
        let rows = db.recovery_operations().unwrap();
        assert_eq!(rows.len(), 4);
        for (row, expected) in rows.iter().zip([
            "process.restore",
            "process.suppress",
            "power.restore",
            "power.boost",
        ]) {
            assert_eq!(row["rule_id"], expected);
            assert_eq!(row["detail"], "已保留外部设置");
        }
        db.0.execute("DELETE FROM optimization_logs", []).unwrap();
        assert!(db.recovery_operations().unwrap().is_empty());
    }

    #[test]
    fn audit_indexes_track_successful_backups_and_expire_with_the_log() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let id = db.audit_begin(1, "禁用启动项", "HKCU Run · Test").unwrap();
        assert!(db.recovery_operations().unwrap()[0]["backup_source"].is_null());
        db.audit_end(id, "成功", "ok", None).unwrap();
        let rows = db.recovery_operations().unwrap();
        assert_eq!(rows[0]["backup_source"], "registry");
        assert_eq!(rows[0]["rule_id"], "startup.disable");
        db.audit_begin(2, "隔离清理文件", "fixture").unwrap();
        db.audit_begin(3, "unknown", "fixture").unwrap();
        let rows = db.recovery_operations().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["rule_id"], "cleanup.isolate");
        db.0.execute("DELETE FROM optimization_logs", []).unwrap();
        assert!(db.recovery_operations().unwrap().is_empty());
        let count: i64 =
            db.0.query_row(
                "SELECT (SELECT count(*) FROM startup_backups)+(SELECT count(*) FROM cleanup_logs)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn failed_observation_restores_the_regular_write_timeout() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let id = db.begin_run(1).unwrap();
        assert!(db.observe_run(id, 2, "invalid", false).is_err());
        let timeout: u64 =
            db.0.pragma_query_value(None, "busy_timeout", |row| row.get(0))
                .unwrap();
        assert_eq!(timeout, 3000);
        db.observe_run(id, 3, "hidden", false).unwrap();
    }

    #[test]
    fn run_history_distinguishes_missing_and_incomplete_exit_from_finished() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let first = db.begin_run(100).unwrap();
        assert!(db.previous_runs(first).unwrap().is_empty());
        db.observe_run(first, 110, "minimized", false).unwrap();
        let second = db.begin_run(100).unwrap();
        db.mark_exit(second, 125, false).unwrap();
        db.observe_run(second, 127, "hidden", true).unwrap();
        let third = db.begin_run(90).unwrap();
        db.observe_run(third, 150, "visible", true).unwrap();
        db.mark_exit(third, 160, false).unwrap();
        db.mark_exit(third, 170, true).unwrap();
        db.observe_run(third, 180, "hidden", false).unwrap();
        let current = db.begin_run(190).unwrap();
        let rows = db.previous_runs(current).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["finished"], 170);
        assert_eq!(rows[0]["window"], "visible");
        assert_eq!(rows[0]["sampling"], true);
        assert_eq!(rows[1]["exiting"], 125);
        assert!(rows[1]["observed"].is_null() && rows[1]["finished"].is_null());
        assert!(rows[2]["exiting"].is_null() && rows[2]["finished"].is_null());
        assert_eq!(rows[2]["window"], "minimized");
        assert_eq!(rows[2]["sampling"], false);
    }

    #[test]
    fn run_history_keeps_only_five_prior_launches_without_touching_audit() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        db.audit_begin(1, "fixture", "fixture").unwrap();
        for at in 0..12 {
            db.begin_run(at).unwrap();
        }
        let current = db.begin_run(12).unwrap();
        let rows = db.previous_runs(current).unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0]["started"], 11);
        assert_eq!(rows[4]["started"], 7);
        let count = |table: &str| {
            db.0.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
        };
        assert_eq!(count("run_history"), 6);
        assert_eq!(count("optimization_logs"), 1);
    }

    #[test]
    fn game_buffer_survives_failed_batches_and_marks_paused_capture() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let id = db.game_start(1, "test.exe", None).unwrap();
        let mut buffer = GameBuffer::default();
        buffer.checkpoint(&mut db, id, json!({"at":1}));
        db.0.execute_batch(
            "CREATE TRIGGER fail_write BEFORE INSERT ON gaming_samples
             WHEN json_extract(NEW.payload, '$.at') = 3
             BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
        )
        .unwrap();
        // Start the backlog with a separate failure, then fail on row two.
        buffer.checkpoint(&mut db, id + 1, json!({"at":2}));
        for at in 3..=500 {
            buffer.checkpoint(&mut db, id, json!({"at":at}));
        }
        assert_eq!(buffer.pending().len(), GAME_BUFFER_LIMIT);
        assert_eq!(buffer.latest, Some(json!({"at":1})));
        assert!(buffer.warning.is_some());
        assert_eq!(db.game_samples(id).unwrap(), vec![json!({"at":1})]);
        db.sample(500, None, 12.0).unwrap();
        assert_eq!(db.history(1).unwrap()["performance"][0]["at"], 500);
        db.0.execute_batch("DROP TRIGGER fail_write").unwrap();
        buffer.checkpoint(&mut db, id, json!({"at":501}));
        assert!(buffer.pending().is_empty() && buffer.warning.is_none());
        buffer.checkpoint(&mut db, id, json!({"at":502}));
        buffer.checkpoint(&mut db, id, json!({"at":503}));
        let mut expected: Vec<_> = (1..=GAME_BUFFER_LIMIT + 1)
            .map(|at| json!({"at":at}))
            .collect();
        expected.push(json!({"at":502,"gap_before":true}));
        expected.push(json!({"at":503}));
        assert_eq!(db.game_samples(id).unwrap(), expected);
    }

    #[test]
    fn full_export_reads_one_snapshot_across_sections() {
        struct ConcurrentWriter<'a> {
            data: Vec<u8>,
            source: &'a Store,
            session: i64,
            inserted: bool,
        }
        impl Write for ConcurrentWriter<'_> {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                if !self.inserted && bytes == b"]" {
                    self.source
                        .audit_begin(2, "new audit", "fixture")
                        .map_err(std::io::Error::other)?;
                    self.source
                        .0
                        .execute(
                            "INSERT INTO gaming_samples(session_id,payload) VALUES(?1,'{\"at\":2}')",
                            [self.session],
                        )
                        .map_err(std::io::Error::other)?;
                    self.inserted = true;
                }
                self.data.write(bytes)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let path = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!(
                "cybergame-export-snapshot-{}-{}.sqlite",
                std::process::id(),
                crate::now()
            ));
        let mut source = Store::open(&path).unwrap();
        source.sample(1, Some(23.0), 40.0).unwrap();
        source
            .0
            .execute(
                "INSERT INTO gaming_sessions(started,process,samples) VALUES(1,'fixture','[{\"at\":1}]')",
                [],
            )
            .unwrap();
        let session = source.0.last_insert_rowid();
        let mut output = ConcurrentWriter {
            data: Vec::new(),
            source: &source,
            session,
            inserted: false,
        };
        Store::export_history(&path, &mut output).unwrap();
        let export: Value = serde_json::from_slice(&output.data).unwrap();
        assert!(output.inserted);
        assert_eq!(export["performance"].as_array().unwrap().len(), 1);
        assert!(export["operations"].as_array().unwrap().is_empty());
        assert_eq!(export["gaming_sessions"][0]["samples"], json!([{"at":1}]));
        assert_eq!(
            source.game_samples(session).unwrap(),
            vec![json!({"at":1}), json!({"at":2})]
        );
        assert_eq!(
            source.history(10).unwrap()["operations"][0]["action"],
            "new audit"
        );
        drop(source);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn new_profiles_start_dark_and_saved_theme_choices_take_precedence() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        assert!(matches!(db.settings().theme, Theme::Dark));
        for theme in [Theme::Light, Theme::System, Theme::Dark] {
            let settings = Settings {
                theme,
                ..db.settings()
            };
            db.save_settings(&settings, None, false, None, 100).unwrap();
            assert_eq!(json!(db.settings().theme), json!(theme));
        }
    }

    #[test]
    fn migration_retains_version_one_settings_and_durable_quarantine() {
        let file = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!(
                "nexus-v1-test-{}-{}.sqlite",
                std::process::id(),
                crate::now()
            ));
        {
            let v1 = Connection::open(&file).unwrap();
            v1.execute_batch(include_str!("../migrations/001_initial.sql"))
                .unwrap();
            v1.execute(
                "INSERT INTO application_settings VALUES(1, ?1)",
                [r#"{"theme":"light","interval":2000,"retention":30,"paused":false,"animations":true}"#],
            )
            .unwrap();
        }
        let id = {
            let store = Store::open(&file).unwrap();
            let settings = store.settings();
            assert_eq!(settings.interval, 2000);
            assert!(matches!(settings.theme, Theme::Light));
            assert!(matches!(settings.appearance.skin, Skin::Glass));
            assert!(settings.background);
            assert!(settings.record_games);
            assert!(!settings.minimize_to_tray && !settings.close_to_tray);
            store
                .reserve_quarantine(1, r"C:\Temp\fixture.tmp", "{}")
                .unwrap()
        };
        {
            let store = Store::open(&file).unwrap();
            assert_eq!(store.quarantine_records(Some(id)).unwrap().len(), 1);
            store.finish_quarantine(id, "restored").unwrap();
            assert!(store.quarantine_records(Some(id)).unwrap().is_empty());
        }
        std::fs::remove_file(file).unwrap();
    }
    #[test]
    fn applies_migration_and_retains_settings_and_audit() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let settings = Settings {
            interval: 500,
            ..Default::default()
        };
        db.save_settings(&settings, None, false, None, 100).unwrap();
        assert_eq!(db.settings().interval, 500);
        let id = db.audit_begin(100, "test", "fixture").unwrap();
        db.audit_end(id, "成功", "done", None).unwrap();
        db.sample(1000, Some(1.5), 17.0).unwrap();
        db.sample(2_592_002_000, None, 20.0).unwrap();
        let history = db.history(20).unwrap();
        assert_eq!(history["performance"].as_array().unwrap().len(), 1);
        assert_eq!(history["operations"][0]["status"], "成功");
    }

    #[test]
    fn settings_keep_each_skin_choice() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        for (skin, expected) in [
            (Skin::Glass, "glass"),
            (Skin::Expo, "expo"),
            (Skin::Night, "night"),
        ] {
            let settings = Settings {
                theme: Theme::System,
                appearance: Appearance {
                    skin,
                    expo: Theme::Dark,
                    night: Theme::Light,
                },
                ..Default::default()
            };
            db.save_settings(&settings, None, false, None, 100).unwrap();
            let saved = db.settings();
            assert_eq!(json!(saved.appearance.skin), expected);
            let mode = match skin {
                Skin::Glass => "system",
                Skin::Expo => "dark",
                Skin::Night => "light",
            };
            assert_eq!(json!(saved.active_theme()), mode);
            let raw: String =
                db.0.query_row(
                    "SELECT value FROM application_settings WHERE id=1",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(!raw.contains("appearance"));
        }
    }

    #[test]
    fn turning_off_game_capture_and_finishing_the_session_commit_together() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let id = db.game_start(1, "test.exe", None).unwrap();
        let samples = [json!({"at":2,"cpu":5,"memory":6})];
        db.game_checkpoint(id, &samples).unwrap();
        assert_eq!(db.games().unwrap()[0]["samples"], json!(samples));
        let settings = Settings {
            record_games: false,
            ..Default::default()
        };
        assert!(
            db.save_settings(&settings, Some((id + 1, 3, &samples)), false, None, 3)
                .is_err()
        );
        assert!(db.settings().record_games);
        assert!(db.games().unwrap()[0]["ended"].is_null());
        db.save_settings(&settings, Some((id, 3, &[])), false, None, 3)
            .unwrap();
        assert!(!db.settings().record_games);
        assert_eq!(db.games().unwrap()[0]["ended"], 3);
        assert!(db.game_end(id, 4, &[]).is_err());
        assert_eq!(db.games().unwrap()[0]["samples"], json!(samples));
    }

    #[test]
    fn game_sample_pages_keep_early_samples_and_read_legacy_sessions() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let old = db.game_start(1, "legacy.exe", None).unwrap();
        let legacy = json!([{"at":2,"cpu":36.962806701660156,"gpu_temperature":null}]);
        db.0.execute(
            "UPDATE gaming_sessions SET ended=3,samples=?1 WHERE id=?2",
            params![legacy.to_string(), old],
        )
        .unwrap();
        assert_eq!(
            db.game_sample_page(old, None).unwrap(),
            json!({"samples":legacy,"next":null})
        );

        let id = db.game_start(3, "long.exe", None).unwrap();
        let points: Vec<_> = (4..2167).map(|at| json!({"at":at,"cpu":5})).collect();
        db.game_checkpoint(id, &points[..2160]).unwrap();
        db.game_end(id, 2167, &points[2160..]).unwrap();
        let newest = db.game_sample_page(id, None).unwrap();
        assert_eq!(newest["samples"], json!(&points[3..]));
        let older = db.game_sample_page(id, newest["next"].as_i64()).unwrap();
        assert_eq!(older, json!({"samples":&points[..3],"next":null}));
        assert_eq!(db.game_samples(id).unwrap(), points);
        assert_eq!(
            db.game_catalog(None).unwrap()["sessions"][0]["sample_count"],
            2163
        );
    }

    #[test]
    fn performance_retention_matches_confirmation_and_rolls_back_on_failure() {
        let day = 86_400_000;
        let at = 40 * day;
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        let settings = Settings {
            retention: 7,
            ..Default::default()
        };
        let expired = at - 7 * day - 1;
        db.sample(expired, None, 20.0).unwrap();
        db.sample(expired + 1, None, 25.0).unwrap();
        let game = db.game_start(1, "fixture", None).unwrap();
        db.game_end(game, 2, &[json!({"at":1})]).unwrap();
        for approval in [None, Some([14, 7]), Some([30, 14])] {
            let result = db.save_settings(&settings, None, true, approval, at);
            assert!(result.is_err());
        }
        let approved = Some([30, 7]);
        let bad_game = Some((game, at, &[][..]));
        let result = db.save_settings(&settings, bad_game, false, approved, at);
        assert!(result.is_err());
        assert_eq!(db.settings().retention, 30);
        let before = db.history(10).unwrap();
        assert_eq!(before["performance"].as_array().unwrap().len(), 2);
        assert_eq!(before["operations"], json!([]));
        db.save_settings(&settings, None, false, approved, at)
            .unwrap();
        let after = db.history(10).unwrap();
        assert_eq!(after["performance"].as_array().unwrap().len(), 1);
        assert_eq!(after["performance"][0]["at"], expired + 1);
        assert_eq!(after["operations"][0]["action"], "调整性能历史保留期");
        assert_eq!(db.game_samples(game).unwrap(), vec![json!({"at":1})]);
        let longer = Settings {
            retention: 90,
            ..settings
        };
        db.save_settings(&longer, None, false, None, at).unwrap();
        db.sample(at + day, None, 30.0).unwrap();
        let history = db.history(10).unwrap();
        assert_eq!(history["performance"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn invalid_settings_do_not_authorize_history_deletion() {
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        db.sample(1, None, 10.0).unwrap();
        db.0.execute_batch("INSERT INTO application_settings VALUES (1, 'broken')")
            .unwrap();
        db.sample(40 * 86_400_000, None, 20.0).unwrap();
        let history = db.history(10).unwrap();
        assert_eq!(history["performance"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn audit_retention_requires_confirmation_and_keeps_pending_records() {
        let day = 86_400_000;
        let at = 40 * day;
        let mut db = Store::open(Path::new(":memory:")).unwrap();
        for (label, time, status) in [
            ("expired success", 10 * day - 1, Some("成功")),
            ("expired failure", 10 * day - 1, Some("失败")),
            ("expired skip", 10 * day - 1, Some("跳过")),
            ("exact boundary", 10 * day, Some("成功")),
            ("pending", 9 * day, None),
        ] {
            let id = db.audit_begin(time, label, "fixture").unwrap();
            if let Some(status) = status {
                db.audit_end(id, status, "fixture", None).unwrap();
            }
        }
        db.reserve_quarantine(1, r"C:\Temp\fixture.tmp", "{}")
            .unwrap();
        let settings = Settings {
            audit_retention: 30,
            ..Default::default()
        };
        assert_eq!(db.prune_expired_audit(at).unwrap(), 0);
        assert!(db.save_settings(&settings, None, false, None, at).is_err());
        assert_eq!(db.settings().audit_retention, 0);
        assert_eq!(
            db.history(20).unwrap()["operations"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        db.save_settings(&settings, None, true, None, at).unwrap();
        let history = db.history(20).unwrap();
        let logs = history["operations"].as_array().unwrap();
        assert_eq!(logs.len(), 3);
        assert!(logs.iter().any(|log| log["action"] == "pending"));
        assert!(logs.iter().any(|log| log["action"] == "exact boundary"));
        assert_eq!(db.quarantine_records(None).unwrap().len(), 1);
        assert_eq!(db.prune_expired_audit(at + 1).unwrap(), 1);
    }
}
