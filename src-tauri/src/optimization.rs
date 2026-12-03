use crate::{
    AppState, ResultValue, cleaner, error, now, quarantine::Mode, storage::AuditEffect, windows,
};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::BTreeSet,
    time::{Duration, Instant},
};
use tauri::Emitter;

pub struct Plan {
    id: u64,
    created: Instant,
    items: Vec<Item>,
}

pub struct ActiveBatch {
    id: u64,
    cancel_requested: bool,
}

enum Item {
    System,
    Power,
    Processes,
    Cleanup(cleaner::Candidate),
    Startup(String, windows::ShortcutRevision),
}

#[derive(Serialize)]
struct Preview<'a> {
    id: usize,
    category: &'static str,
    name: &'a str,
    target: String,
    risk: &'static str,
    effect: &'static str,
    reversible: bool,
    safe: bool,
    bytes: u64,
}

impl Item {
    fn cleanup_category(file: &cleaner::Candidate) -> &'static str {
        match file.group {
            cleaner::Group::AppCache | cleaner::Group::BrowserCache => "应用缓存清理",
            _ => "磁盘空间优化",
        }
    }

    fn preview(&self, id: usize, mode: Mode) -> Preview<'_> {
        let (category, name, target, risk, effect, reversible, safe, bytes) = match self {
            Self::System => (
                "系统配置检查",
                "检查本机配置",
                "本机 Windows".into(),
                "只读",
                "核对 Windows 版本及当前 CPU 与内存配置",
                false,
                true,
                0,
            ),
            Self::Power => (
                "电源策略检查",
                "读取活动电源策略",
                "活动电源计划".into(),
                "只读",
                "显示当前电源计划，便于判断节能或性能取舍",
                false,
                true,
                0,
            ),
            Self::Processes => (
                "后台进程管理",
                "检查后台进程",
                "当前运行的进程".into(),
                "只读",
                "汇总可读取的进程数量和活跃进程，可在进程页处理",
                false,
                true,
                0,
            ),
            Self::Cleanup(file) if mode == Mode::Quarantine => (
                Self::cleanup_category(file),
                "隔离清理文件",
                file.path.to_string_lossy().into_owned(),
                "需确认",
                "同卷移动到隔离区。保留数据，暂不释放磁盘空间",
                true,
                false,
                0,
            ),
            Self::Cleanup(file) => (
                Self::cleanup_category(file),
                file.audit_action(),
                file.path.to_string_lossy().into_owned(),
                "不可恢复",
                match file.group {
                    cleaner::Group::Temporary => "删除超过 48 小时的 .tmp 文件",
                    cleaner::Group::Logs => "删除已识别的旧会话日志。应用需完全退出",
                    cleaner::Group::Installer => "删除超过 7 天的已知 NSIS 临时插件",
                    _ => "删除可重新生成的缓存数据。应用需完全退出",
                },
                false,
                false,
                file.size,
            ),
            Self::Startup(name, _) => (
                "启动项优化",
                "禁用启动快捷方式",
                name.clone(),
                "需确认",
                "移动到应用备份目录，下次登录时跳过该快捷方式",
                true,
                false,
                0,
            ),
        };
        Preview {
            id,
            category,
            name,
            target,
            risk,
            effect,
            reversible,
            safe,
            bytes,
        }
    }

    fn execute(&self, state: &AppState, mode: Mode) -> Outcome {
        let result = match self {
            Self::System => state.monitor.lock().map_err(error).and_then(|monitor| {
                let sample = monitor.current.as_ref().ok_or("暂无系统采样")?;
                let os = state.host["os"].as_str().unwrap_or("Windows");
                Ok(format!(
                    "{os} · {} 逻辑线程 · {:.1} GiB 物理内存",
                    sample.threads,
                    sample.total as f64 / 1073741824.0
                ))
            }),
            Self::Power => windows::Tool::Power.run(),
            Self::Processes => state.monitor.lock().map_err(error).map(|mut monitor| {
                let processes = monitor.processes();
                let names: Vec<_> = processes
                    .iter()
                    .take(5)
                    .map(|process| process.name.as_str())
                    .collect();
                format!(
                    "检测到 {} 个进程。当前列表前列为 {}",
                    processes.len(),
                    names.join("、")
                )
            }),
            Self::Startup(name, revision) => {
                if windows::inspect_startup_shortcut(&state.backup, name).as_ref() != Some(revision)
                {
                    return Outcome::skipped("快捷方式已变更或备份位置不可用");
                }
                return match windows::move_checked_shortcut(
                    &state.backup,
                    name,
                    false,
                    Some(revision),
                ) {
                    Ok(paths) => {
                        let mut outcome =
                            Outcome::success("快捷方式已移动，可在恢复中心还原", 0, true);
                        outcome.shortcut_move = Some(paths);
                        outcome
                    }
                    Err(error) => Outcome::failed(error),
                };
            }
            Self::Cleanup(file) => {
                let operation = if mode == Mode::Quarantine {
                    state.isolate(file).map(Some)
                } else {
                    file.remove().map(|()| None)
                };
                return match operation {
                    Ok(Some(id)) => {
                        let mut outcome =
                            Outcome::success(format!("已隔离，恢复记录 #{id}"), 0, true);
                        outcome.quarantine_id = Some(id);
                        outcome
                    }
                    Ok(None) => Outcome::success("已按预览删除文件", file.size, true),
                    Err(error)
                        if matches!(
                            error.kind(),
                            std::io::ErrorKind::NotFound
                                | std::io::ErrorKind::InvalidData
                                | std::io::ErrorKind::WouldBlock
                        ) =>
                    {
                        Outcome::skipped(error.to_string())
                    }
                    Err(error) => Outcome::failed(error.to_string()),
                };
            }
        };
        match result {
            Ok(detail) => Outcome::success(detail, 0, false),
            Err(error) => Outcome::failed(error),
        }
    }
}

#[derive(Serialize)]
struct Outcome {
    status: &'static str,
    detail: String,
    bytes: u64,
    changed: bool,
    audit_error: Option<String>,
    quarantine_id: Option<i64>,
    #[serde(skip)]
    shortcut_move: Option<windows::ShortcutMove>,
}

impl Outcome {
    fn success(detail: impl Into<String>, bytes: u64, changed: bool) -> Self {
        Self {
            status: "成功",
            detail: detail.into(),
            bytes,
            changed,
            audit_error: None,
            quarantine_id: None,
            shortcut_move: None,
        }
    }
    fn failed(detail: impl Into<String>) -> Self {
        Self {
            status: "失败",
            detail: detail.into(),
            bytes: 0,
            changed: false,
            audit_error: None,
            quarantine_id: None,
            shortcut_move: None,
        }
    }
    fn skipped(detail: impl Into<String>) -> Self {
        Self {
            status: "跳过",
            detail: detail.into(),
            bytes: 0,
            changed: false,
            audit_error: None,
            quarantine_id: None,
            shortcut_move: None,
        }
    }
}

fn verify_plan(
    plan: &Plan,
    id: u64,
    ids: Vec<usize>,
    confirmed: bool,
) -> Result<BTreeSet<usize>, String> {
    if !confirmed || ids.is_empty() || ids.len() > plan.items.len() {
        return Err("请确认有效的优化项目清单".into());
    }
    if plan.id != id || plan.created.elapsed() >= Duration::from_secs(15 * 60) {
        return Err("优化预览已过期，请重新检查".into());
    }
    let unique: BTreeSet<_> = ids.iter().copied().collect();
    if unique.len() != ids.len() || unique.last().is_some_and(|i| *i >= plan.items.len()) {
        return Err("优化项目编号无效或重复".into());
    }
    Ok(unique)
}

impl AppState {
    pub fn optimize_cancel(&self, id: u64) -> ResultValue {
        let mut active = self.active_optimization.lock().map_err(error)?;
        let Some(batch) = active.as_mut().filter(|batch| batch.id == id) else {
            return Ok(json!(false));
        };
        batch.cancel_requested = true;
        Ok(json!(true))
    }

    pub fn optimize_preview(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let scan = cleaner::scan(None);
        let mut items = vec![Item::System, Item::Power, Item::Processes];
        items.extend(scan.files.into_iter().map(Item::Cleanup));
        items.extend(
            windows::startup()
                .into_iter()
                .filter(|entry| entry.local_shortcut)
                .filter_map(|entry| {
                    windows::inspect_startup_shortcut(&self.backup, &entry.name)
                        .map(|revision| Item::Startup(entry.name, revision))
                }),
        );
        let mut next = self.optimization.lock().map_err(error)?;
        next.0 = next.0.wrapping_add(1);
        let id = next.0;
        let preview = json!({
            "batch": id, "notes": scan.notes,
            "items":items.iter().enumerate().map(|(i,item)| item.preview(i, Mode::Delete)).collect::<Vec<_>>(),
        });
        next.1 = Some(Plan {
            id,
            created: Instant::now(),
            items,
        });
        Ok(preview)
    }

    pub fn optimize_run(
        &self,
        app: &tauri::AppHandle,
        id: u64,
        ids: Vec<usize>,
        confirmed: bool,
        mode: Mode,
    ) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut pending = self.optimization.lock().map_err(error)?;
        let selected = verify_plan(
            pending.1.as_ref().ok_or("请先生成优化预览")?,
            id,
            ids,
            confirmed,
        )?;
        let plan = pending.1.take().unwrap();
        drop(pending);
        *self.active_optimization.lock().map_err(error)? = Some(ActiveBatch {
            id,
            cancel_requested: false,
        });
        let mut results = Vec::with_capacity(selected.len());
        let mut removed = 0_u64;
        let mut isolated = 0;
        let total = selected.len();
        for index in selected {
            if self
                .active_optimization
                .lock()
                .map_err(error)?
                .as_ref()
                .is_some_and(|batch| batch.cancel_requested)
            {
                break;
            }
            let item = &plan.items[index];
            let preview = item.preview(index, mode);
            let _ = app.emit(
                "optimization-progress",
                json!({"batch":id,"current":results.len(),"total":total,"target":preview.target}),
            );
            let audit = self.storage.lock().map_err(error).and_then(|store| {
                let before = match item {
                    Item::Cleanup(file) => Some(file.size),
                    _ => None,
                };
                store
                    .audit_begin_with_size(now(), preview.name, &preview.target, before)
                    .map_err(error)
            });
            let outcome = match audit {
                Ok(log_id) => {
                    let mut outcome = item.execute(self, mode);
                    let effect = if matches!(item, Item::Cleanup(_)) && outcome.changed {
                        Some(
                            outcome
                                .quarantine_id
                                .map_or(AuditEffect::Removed, AuditEffect::Isolated),
                        )
                    } else {
                        outcome.shortcut_move.take().map(AuditEffect::ShortcutMoved)
                    };
                    outcome.audit_error = self
                        .storage
                        .lock()
                        .map_err(error)
                        .and_then(|store| {
                            store
                                .audit_end(log_id, outcome.status, &outcome.detail, effect)
                                .map_err(error)
                        })
                        .err();
                    outcome
                }
                Err(error) => Outcome::failed(format!("写入审计失败，未执行项目：{error}")),
            };
            removed = removed.saturating_add(outcome.bytes);
            isolated += usize::from(outcome.quarantine_id.is_some());
            results.push(json!({"item":preview,"outcome":outcome}));
        }
        *self.active_optimization.lock().map_err(error)? = None;
        let current = results.len();
        let _ = app.emit(
            "optimization-progress",
            json!({"batch":id,"current":current,"total":total,"target":null}),
        );
        Ok(
            json!({"removed":removed,"isolated":isolated,"cancelled":total-current,"results":results}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_batch_requires_confirmation_matching_revision_and_distinct_indices() {
        let plan = Plan {
            id: 7,
            created: Instant::now(),
            items: vec![Item::System, Item::Power, Item::Processes],
        };
        assert!(verify_plan(&plan, 7, vec![2, 0], true).is_ok());
        assert!(verify_plan(&plan, 7, vec![1], false).is_err());
        assert!(verify_plan(&plan, 8, vec![1], true).is_err());
        assert!(verify_plan(&plan, 7, vec![1, 1], true).is_err());
        assert!(verify_plan(&plan, 7, vec![3], true).is_err());
        let expired = Plan {
            created: Instant::now() - Duration::from_secs(901),
            ..plan
        };
        assert!(verify_plan(&expired, 7, vec![1], true).is_err());
    }
}
