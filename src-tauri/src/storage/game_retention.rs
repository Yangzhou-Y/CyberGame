use super::Store;
use crate::error;
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Serialize;

const DAY: u64 = 86_400_000;
const PREVIEW_TTL: u64 = 5 * 60_000;

#[derive(Debug, PartialEq)]
struct Target {
    id: i64,
    started: u64,
    ended: u64,
    process: String,
    game: Option<String>,
    legacy: u64,
    rows: u64,
}

#[derive(Serialize)]
pub struct Review {
    pub previous: u64,
    pub days: u64,
    pub sessions: usize,
    pub samples: u64,
    pub cutoff: u64,
    #[serde(skip)]
    at: u64,
    #[serde(skip)]
    targets: Vec<Target>,
}

fn retention(db: &Connection) -> rusqlite::Result<u64> {
    db.query_row("SELECT days FROM game_retention WHERE id=1", [], |r| {
        r.get(0)
    })
}

// Keep incomplete recordings and malformed dates. Count both formats without
// reading the potentially large sample payloads into the app.
fn targets(db: &Connection, cutoff: u64) -> rusqlite::Result<Vec<Target>> {
    if cutoff == 0 {
        return Ok(Vec::new());
    }
    let mut stmt = db.prepare(
        "SELECT id,started,ended,process,catalog_game,json_array_length(samples),
            (SELECT count(*) FROM gaming_samples WHERE session_id=gaming_sessions.id)
         FROM gaming_sessions
         WHERE ended > 0 AND ended < ?1 AND started > 0 AND started <= ended
           AND CASE WHEN json_valid(samples) THEN json_type(samples)='array' ELSE 0 END
         ORDER BY ended,id",
    )?;
    stmt.query_map([cutoff], |r| {
        Ok(Target {
            id: r.get(0)?,
            started: r.get(1)?,
            ended: r.get(2)?,
            process: r.get(3)?,
            game: r.get(4)?,
            legacy: r.get(5)?,
            rows: r.get(6)?,
        })
    })?
    .collect()
}

fn review(db: &Connection, previous: u64, days: u64, at: u64) -> rusqlite::Result<Review> {
    // A longer retention period never removes data during confirmation.
    // A scheduled pass uses the current period (previous == days).
    let cutoff = if days == 0 || (previous != 0 && days > previous) {
        0
    } else {
        at.saturating_sub(days * DAY)
    };
    let targets = targets(db, cutoff)?;
    Ok(Review {
        previous,
        days,
        at,
        cutoff,
        sessions: targets.len(),
        samples: targets.iter().map(|t| t.legacy + t.rows).sum(),
        targets,
    })
}

fn apply(db: &Connection, plan: &Review, at: u64) -> Result<(), String> {
    let changed = plan.previous != plan.days;
    if !changed && plan.targets.is_empty() {
        return Ok(());
    }
    let last_id = plan.targets.iter().map(|t| t.id).max().unwrap_or(0);
    if db.execute(
        "UPDATE game_retention SET days=?1, retired_id=MAX(retired_id,?2) WHERE id=1 AND days=?3",
        params![plan.days, last_id, plan.previous],
    ).map_err(error)? != 1 {
        return Err("游戏记录保留期已更改，请重新预览".into());
    }
    let mut samples = db
        .prepare("DELETE FROM gaming_samples WHERE session_id=?1")
        .map_err(error)?;
    let mut sessions = db
        .prepare("DELETE FROM gaming_sessions WHERE id=?1 AND ended=?2")
        .map_err(error)?;
    for t in &plan.targets {
        if samples.execute([t.id]).map_err(error)? as u64 != t.rows
            || sessions.execute(params![t.id, t.ended]).map_err(error)? != 1
        {
            return Err("游戏记录已变化，请重新预览".into());
        }
    }
    let action = if changed {
        "调整游戏记录保留期"
    } else {
        "清理过期游戏记录"
    };
    let policy = if plan.days == 0 {
        "永久".to_string()
    } else {
        format!("{} 天", plan.days)
    };
    let detail = format!(
        "保留 {policy}，本次清除 {} 次会话、{} 条采样",
        plan.sessions, plan.samples
    );
    db.execute(
        "INSERT INTO optimization_logs(at,action,target,status,detail) VALUES(?1,?2,'游戏记录','成功',?3)",
        params![at, action, detail],
    ).map_err(error)?;
    Ok(())
}

impl Store {
    pub fn game_retention(&self) -> rusqlite::Result<u64> {
        retention(&self.0)
    }

    pub fn review_game_retention(&self, days: u64, at: u64) -> Result<Review, String> {
        let previous = self.game_retention().map_err(error)?;
        if !matches!(days, 0 | 30 | 90 | 365) || days == previous {
            return Err("请选择新的游戏记录保留期".into());
        }
        review(&self.0, previous, days, at).map_err(error)
    }

    pub fn set_game_retention(&mut self, plan: Review, at: u64) -> Result<u64, String> {
        if at < plan.at || at - plan.at > PREVIEW_TTL {
            return Err("游戏记录预览已过期，请重新预览".into());
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        // Use the frozen cutoff so time spent reading the dialog cannot add
        // newly expired recordings to the user's selection.
        if retention(&tx).map_err(error)? != plan.previous
            || targets(&tx, plan.cutoff).map_err(error)? != plan.targets
        {
            return Err("游戏记录或保留期已变化，请重新预览".into());
        }
        apply(&tx, &plan, at)?;
        tx.commit().map_err(error)?;
        Ok(plan.days)
    }

    pub fn prune_expired_games(&mut self, at: u64) -> Result<usize, String> {
        if self.game_retention().map_err(error)? == 0 {
            return Ok(0);
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        let days = retention(&tx).map_err(error)?;
        let plan = review(&tx, days, days, at).map_err(error)?;
        apply(&tx, &plan, at)?;
        tx.commit().map_err(error)?;
        Ok(plan.sessions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    const NOW: u64 = 100 * DAY;

    fn fixture() -> Store {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let id = store.game_start(DAY, "fixture.exe", None).unwrap();
        store.game_end(id, 2 * DAY, &[json!({"at":DAY})]).unwrap();
        store
    }

    #[test]
    fn retention_counts_both_formats_and_keeps_unfinished_and_boundary_sessions() {
        let mut db = fixture();
        db.0.execute_batch(
            "INSERT INTO gaming_sessions(started, ended, process, samples) VALUES
             (1,2,'legacy','[{},{}]'),(1,NULL,'interrupted','[{}]'),
             (3,2,'invalid','[]'),(1,2,'broken','bad json')",
        )
        .unwrap();
        let ongoing = db.game_start(DAY, "ongoing", None).unwrap();
        db.game_checkpoint(ongoing, &[json!(1)]).unwrap();
        let boundary = db.game_start(DAY, "boundary", None).unwrap();
        db.game_end(boundary, NOW - 30 * DAY, &[json!(2)]).unwrap();
        assert_eq!(db.game_retention().unwrap(), 0);
        assert_eq!(db.prune_expired_games(NOW).unwrap(), 0);
        let plan = db.review_game_retention(30, NOW).unwrap();
        assert_eq!((plan.sessions, plan.samples), (2, 3));
        assert_eq!(db.set_game_retention(plan, NOW + 1).unwrap(), 30);
        assert_eq!(db.games().unwrap().as_array().unwrap().len(), 5);
        assert_eq!(db.game_samples(ongoing).unwrap(), [json!(1)]);
        assert_eq!(db.game_samples(boundary).unwrap(), [json!(2)]);
        assert_eq!(db.prune_expired_games(NOW).unwrap(), 0);
        assert_eq!(db.prune_expired_games(NOW + 1).unwrap(), 1);
        assert_eq!(db.prune_expired_games(NOW + 2).unwrap(), 0);
        let next = db.game_start(NOW, "new", None).unwrap();
        assert!(next > boundary);
        assert!(db.game_samples(boundary).is_err());
        db.game_end(ongoing, NOW, &[json!(3)]).unwrap();
        assert_eq!(db.game_samples(ongoing).unwrap(), [json!(1), json!(3)]);
    }

    #[test]
    fn review_rejects_changed_targets_even_with_identical_counts() {
        let mut db = fixture();
        for days in [0, 1, 31, u64::MAX] {
            assert!(db.review_game_retention(days, NOW).is_err());
        }
        for time in [NOW - 1, NOW + PREVIEW_TTL + 1] {
            let plan = db.review_game_retention(30, NOW).unwrap();
            assert!(db.set_game_retention(plan, time).is_err());
        }
        let plan = db.review_game_retention(30, NOW).unwrap();
        db.0.execute("UPDATE gaming_sessions SET process='other.exe'", [])
            .unwrap();
        assert!(db.set_game_retention(plan, NOW).is_err());
        assert_eq!(db.game_retention().unwrap(), 0);
        assert_eq!(db.game_samples(1).unwrap().len(), 1);
    }

    #[test]
    fn failure_to_log_rolls_back_samples_session_and_policy() {
        let mut db = fixture();
        db.0.execute_batch(
            "CREATE TRIGGER fail_audit BEFORE INSERT ON optimization_logs
            BEGIN SELECT raise(ABORT,'fixture'); END;",
        )
        .unwrap();
        let plan = db.review_game_retention(30, NOW).unwrap();
        assert!(db.set_game_retention(plan, NOW).is_err());
        assert_eq!(db.game_retention().unwrap(), 0);
        assert_eq!(db.game_samples(1).unwrap().len(), 1);
        assert_eq!(
            db.0.query_row("SELECT retired_id FROM game_retention", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn extending_or_disabling_retention_does_not_delete_recordings() {
        let mut db = fixture();
        for (days, at) in [(30, 3 * DAY), (90, NOW), (365, NOW), (0, NOW)] {
            let plan = db.review_game_retention(days, at).unwrap();
            assert_eq!(plan.sessions, 0);
            assert_eq!(db.set_game_retention(plan, at).unwrap(), days);
        }
        assert_eq!(db.prune_expired_games(NOW + 500 * DAY).unwrap(), 0);
        assert_eq!(db.game_samples(1).unwrap().len(), 1);
    }
}
