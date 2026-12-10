use crate::{
    AppState, ResultValue, cleaner, error, now, quarantine::Mode, storage::AuditEffect, windows,
};
use serde::{Deserialize, Serialize};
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
    Process(windows::BackgroundProcess),
    Suppress(windows::BackgroundProcess),
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProcessAction {
    #[default]
    End,
    Suppress,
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
            Self::Process(process) => (
                "后台进程整理",
                "结束后台进程",
                format!("{} · {}", process.name, process.path.display()),
                "需确认",
                "结束 Program Files 中无窗口且空闲的后台程序；系统、安全与输入法不会被结束，必要时请手动重新打开应用",
                false,
                false,
                0,
            ),
            Self::Suppress(process) => (
                "后台进程整理",
                "压制后台进程",
                format!("{} · {}", process.name, process.path.display()),
                "可恢复",
                "降到空闲优先级并启用效率模式，让出 CPU；可在总览一键恢复，不会丢失程序状态",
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
            Self::Process(process) => {
                return match windows::end_background_process(
                    process.pid,
                    process.started,
                    &process.path,
                ) {
                    Ok(detail) => Outcome::success(detail, 0, true),
                    Err(error) => Outcome::failed(error),
                };
            }
            Self::Suppress(process) => {
                let entry = match crate::background::suppress(
                    process.pid,
                    process.started,
                    &process.name,
                ) {
                    Ok(entry) => entry,
                    Err(error) => return Outcome::failed(error),
                };
                let mut guard = match state.suppressed.lock() {
                    Ok(guard) => guard,
                    Err(_) => return Outcome::failed("无法记录压制状态"),
                };
                if guard
                    .iter()
                    .any(|item| item.pid == entry.pid && item.started == entry.started)
                {
                    return Outcome::success("该进程已在压制中", 0, true);
                }
                guard.push(entry.clone());
                let entries = guard.clone();
                drop(guard);
                if let Err(error) = crate::background::save_journal(&state.data_dir, &entries) {
                    if let Ok(mut guard) = state.suppressed.lock() {
                        guard.retain(|item| {
                            item.pid != entry.pid || item.started != entry.started
                        });
                    }
                    let rollback = crate::background::restore(&entry);
                    return Outcome::failed(match rollback {
                        Ok(()) => format!("写入恢复记录失败，已还原优先级：{error}"),
                        Err(_) => format!("写入恢复记录失败，且无法还原优先级：{error}"),
                    });
                }
                return Outcome::success("已降到空闲优先级，可在总览一键恢复", 0, true);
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
        self.run_plan(app, id, plan, selected, mode)
    }

    /// Collects every cleanable file and every idle background program the
    /// one-click action may handle, and stores the batch for `one_click_run`.
    pub fn one_click_preview(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let scan = cleaner::scan(None);
        let file_count = scan.files.len();
        let file_bytes = scan.files.iter().map(|file| file.size).sum::<u64>();
        let notes = scan.notes.clone();
        let mut items: Vec<Item> = scan.files.into_iter().map(Item::Cleanup).collect();
        let processes =
            windows::background_candidates(&self.monitor.lock().map_err(error)?.processes());
        let process_preview: Vec<_> = processes
            .iter()
            .map(|process| {
                json!({
                    "pid": process.pid,
                    "name": process.name,
                    "memory": process.memory,
                    "path": process.path.to_string_lossy(),
                    "recommended": windows::recommended_background(&process.name),
                })
            })
            .collect();
        items.extend(processes.into_iter().map(Item::Process));
        let mut next = self.optimization.lock().map_err(error)?;
        next.0 = next.0.wrapping_add(1);
        let id = next.0;
        next.1 = Some(Plan {
            id,
            created: Instant::now(),
            items,
        });
        Ok(json!({
            "batch": id,
            "files": {"count": file_count, "bytes": file_bytes},
            "processes": process_preview,
            "notes": notes,
        }))
    }

    pub fn one_click_run(
        &self,
        app: &tauri::AppHandle,
        id: u64,
        pids: Vec<u32>,
        confirmed: bool,
        action: ProcessAction,
    ) -> ResultValue {
        if !confirmed {
            return Err("需要确认一键优化".into());
        }
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut pending = self.optimization.lock().map_err(error)?;
        let plan = pending.1.take().ok_or("请先生成一键优化预览")?;
        if plan.id != id || plan.created.elapsed() >= Duration::from_secs(15 * 60) {
            return Err("一键优化预览已过期，请重新扫描".into());
        }
        drop(pending);
        let plan = match action {
            ProcessAction::End => plan,
            ProcessAction::Suppress => Plan {
                id: plan.id,
                created: plan.created,
                items: plan
                    .items
                    .into_iter()
                    .map(|item| match item {
                        Item::Process(process) => Item::Suppress(process),
                        other => other,
                    })
                    .collect(),
            },
        };
        let pids = pids.into_iter().collect::<BTreeSet<_>>();
        let selected = plan
            .items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| match item {
                Item::Cleanup(_) => Some(index),
                Item::Process(process) | Item::Suppress(process)
                    if pids.contains(&process.pid) =>
                {
                    Some(index)
                }
                _ => None,
            })
            .collect::<BTreeSet<_>>();
        if selected.is_empty() {
            return Err("没有需要执行的项目".into());
        }
        self.run_plan(app, id, plan, selected, Mode::Delete)
    }

    /// Collects all idle background programs for the aggressive Boost mode and
    /// reports the currently active power plan.
    pub fn boost_preview(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let processes =
            windows::background_candidates(&self.monitor.lock().map_err(error)?.processes());
        let preview = processes
            .iter()
            .map(|process| {
                json!({
                    "pid": process.pid,
                    "name": process.name,
                    "memory": process.memory,
                    "path": process.path.to_string_lossy(),
                })
            })
            .collect::<Vec<_>>();
        let power = windows::active_power_scheme().ok();
        let items: Vec<Item> = processes.into_iter().map(Item::Process).collect();
        let mut next = self.optimization.lock().map_err(error)?;
        next.0 = next.0.wrapping_add(1);
        let id = next.0;
        next.1 = Some(Plan {
            id,
            created: Instant::now(),
            items,
        });
        Ok(json!({
            "batch": id,
            "processes": preview,
            "power": {
                "id": power.as_ref().map(|scheme| scheme.id.clone()),
                "name": power.and_then(|scheme| scheme.name),
            },
        }))
    }

    /// Ends the selected idle programs and optionally switches Windows to the
    /// high-performance plan with a 100% minimum processor state.
    pub fn boost_run(
        &self,
        app: &tauri::AppHandle,
        id: u64,
        pids: Vec<u32>,
        power: bool,
        confirmed: bool,
    ) -> ResultValue {
        if !confirmed {
            return Err("需要确认 Boost 模式".into());
        }
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut pending = self.optimization.lock().map_err(error)?;
        let plan = pending.1.take().ok_or("请先生成 Boost 预览")?;
        if plan.id != id || plan.created.elapsed() >= Duration::from_secs(15 * 60) {
            return Err("Boost 预览已过期，请重新扫描".into());
        }
        drop(pending);
        let pids = pids.into_iter().collect::<BTreeSet<_>>();
        let selected = plan
            .items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| match item {
                Item::Process(process) if pids.contains(&process.pid) => Some(index),
                _ => None,
            })
            .collect::<BTreeSet<_>>();
        if selected.is_empty() && !power {
            return Err("没有需要执行的项目".into());
        }
        let mut ended = 0_usize;
        let mut failed = 0_usize;
        if !selected.is_empty() {
            let value = self.run_plan(app, id, plan, selected, Mode::Delete)?;
            if let Some(results) = value["results"].as_array() {
                for entry in results {
                    let background = entry["item"]["category"].as_str() == Some("后台进程整理");
                    let success = entry["outcome"]["status"].as_str() == Some("成功");
                    if background && success {
                        ended += 1;
                    } else if !success {
                        failed += 1;
                    }
                }
            }
        }
        let mut power_result = json!({
            "requested": power,
            "applied": false,
            "original": null,
            "original_name": null,
            "error": null,
        });
        if power {
            match windows::active_power_scheme() {
                Ok(scheme) => match windows::boost_power_on() {
                    Ok(()) => {
                        *self.boost_power.lock().map_err(error)? = Some(scheme.id.clone());
                        if let Err(error) = self.save_boost_state(Some(&scheme.id)) {
                            power_result["error"] =
                                json!(format!("已切换电源计划，但保存恢复信息失败：{error}"));
                        }
                        power_result["applied"] = json!(true);
                        power_result["original"] = json!(scheme.id);
                        power_result["original_name"] = json!(scheme.name);
                    }
                    Err(error) => {
                        power_result["error"] = json!(format!(
                            "切换到高性能电源计划失败（{error}）。如提示拒绝访问，请以管理员身份运行 CyberGame。"
                        ));
                    }
                },
                Err(error) => power_result["error"] = json!(error),
            }
        }
        Ok(json!({"ended": ended, "failed": failed, "power": power_result}))
    }

    fn run_plan(
        &self,
        app: &tauri::AppHandle,
        id: u64,
        plan: Plan,
        selected: BTreeSet<usize>,
        mode: Mode,
    ) -> ResultValue {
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
    fn one_click_process_items_are_confirmed_and_not_reversible() {
        let process = windows::BackgroundProcess {
            pid: 4242,
            started: 7,
            name: "helper.exe".into(),
            path: std::path::PathBuf::from(r"C:\Users\fixture\AppData\Local\helper.exe"),
            memory: 64 * 1024 * 1024,
        };
        let item = Item::Process(process);
        let preview = item.preview(0, Mode::Delete);
        assert_eq!(preview.category, "后台进程整理");
        assert!(preview.target.contains("helper.exe"));
        assert!(!preview.reversible && !preview.safe);
    }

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
