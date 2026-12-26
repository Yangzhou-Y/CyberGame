use crate::{
    AppState, ResultValue, cleaner, error, now, quarantine::Mode, storage::AuditEffect, windows,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    time::{Duration, Instant},
};
use tauri::Emitter;

mod rules;
pub use rules::{Consent, HighRisk};
use rules::{Risk, Rule};

#[derive(PartialEq, Eq)]
enum Kind {
    Standard,
    OneClick,
    Boost(Option<String>),
}

pub struct Plan {
    kind: Kind,
    id: u64,
    created: Instant,
    items: Vec<Item>,
}

impl Plan {
    fn is_current(&self, id: u64, at: Instant) -> bool {
        self.id == id
            && at
                .checked_duration_since(self.created)
                .is_some_and(|age| age < Duration::from_secs(15 * 60))
    }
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
    // No file handle, candidate or revision is kept for protected targets.
    Blocked {
        rule: &'static Rule,
        target: String,
        reason: String,
        count: usize,
    },
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProcessAction {
    End,
    #[default]
    Suppress,
}

#[derive(Serialize)]
struct Preview {
    rule_id: &'static str,
    id: usize,
    category: &'static str,
    name: &'static str,
    target: String,
    risk: &'static str,
    effect: &'static str,
    reversible: bool,
    safe: bool,
    bytes: u64,
}

impl Item {
    fn preview(&self, id: usize, mode: Mode) -> Preview {
        let rule = self.rule(mode);
        let (target, effect, bytes) = match self {
            Self::Blocked { target, .. } => (target.clone(), "保留原状", 0),
            Self::System => (
                "本机 Windows".into(),
                "核对 Windows 版本及当前 CPU 与内存配置",
                0,
            ),
            Self::Power => (
                "活动电源计划".into(),
                "显示当前电源计划，便于判断节能或性能取舍",
                0,
            ),
            Self::Processes => (
                "当前运行的进程".into(),
                "汇总可读取的进程数量和活跃进程，可在进程页处理",
                0,
            ),
            Self::Cleanup(file) => (
                file.path.to_string_lossy().into_owned(),
                if mode == Mode::Quarantine {
                    "同卷移动到隔离区。保留数据，暂不释放磁盘空间"
                } else {
                    match file.group {
                        cleaner::Group::Temporary => "删除超过 48 小时的 .tmp 文件",
                        cleaner::Group::Logs => "删除已识别的旧会话日志。应用需完全退出",
                        cleaner::Group::Installer => "删除超过 7 天的已知 NSIS 临时插件",
                        _ => "删除可重新生成的缓存数据。应用需完全退出",
                    }
                },
                if mode == Mode::Delete { file.size } else { 0 },
            ),
            Self::Startup(name, _) => (
                name.clone(),
                "移动到应用备份目录，下次登录时跳过该快捷方式",
                0,
            ),
            Self::Process(process) | Self::Suppress(process) => (
                format!(
                    "{} · PID {} · {}",
                    process.name,
                    process.pid,
                    process.path.display()
                ),
                if matches!(self, Self::Suppress(_)) {
                    "降到空闲优先级并尝试启用效率模式，可在总览恢复"
                } else {
                    "结束已核验的空闲后台程序，未保存的数据可能丢失"
                },
                0,
            ),
        };
        Preview {
            id,
            rule_id: rule.id,
            category: rule.category,
            name: rule.name,
            target,
            risk: match rule.level {
                Risk::Low => "只读",
                Risk::Medium if matches!(self, Self::Suppress(_)) => "可恢复",
                Risk::Medium => "需确认",
                Risk::High => "不可恢复",
                Risk::Blocked => "禁止执行",
            },
            effect,
            reversible: rule.level == Risk::Medium,
            safe: rule.level == Risk::Low,
            bytes,
        }
    }

    fn execute(&self, state: &AppState, mode: Mode) -> Outcome {
        if let Self::Process(p) | Self::Suppress(p) = self {
            let Ok(mut monitor) = state.monitor.lock() else {
                return Outcome::failed("无法复核进程");
            };
            if !monitor.processes().iter().any(|q| {
                q.pid == p.pid
                    && q.started == p.started
                    && q.name == p.name
                    && windows::eligible_background(
                        &q.name,
                        &p.path,
                        q.cpu(),
                        q.memory(),
                        q.pid,
                        q.started,
                    )
            }) {
                return Outcome::skipped("进程已变化或不再空闲");
            }
        }
        let result = match self {
            Self::Blocked { reason, .. } => return Outcome::skipped(reason),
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
                if windows::inspect_startup_shortcut(&state.backup, name)
                    .ok()
                    .as_ref()
                    != Some(revision)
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
                let Ok(mut guard) = state.suppressed.lock() else {
                    return Outcome::failed("无法记录压制状态");
                };
                if guard
                    .iter()
                    .any(|e| e.pid == process.pid && e.started == process.started)
                {
                    return Outcome::skipped("该进程已在压制中");
                }
                let result = crate::background::suppress(
                    process.pid,
                    process.started,
                    &process.name,
                    |entry| {
                        let mut next = guard.clone();
                        next.push(entry.clone());
                        crate::background::save_journal(&state.data_dir, &guard, &next)?;
                        *guard = next;
                        Ok(())
                    },
                );
                return match result {
                    Ok(_) => Outcome::success("已降到空闲优先级，可在总览恢复", 0, true),
                    Err(e) => Outcome::failed(e),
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

fn select_dashboard(plan: &Plan, pids: &[u32], files: &[usize]) -> Result<BTreeSet<usize>, String> {
    let mut selected = BTreeSet::new();
    for id in files {
        if matches!(plan.items.get(*id), Some(Item::Blocked { .. })) {
            return Err("清单包含禁止执行的项目，请重新检查".into());
        }
        if !matches!(plan.items.get(*id), Some(Item::Cleanup(_))) || !selected.insert(*id) {
            return Err("清理文件不在预览中或重复".into());
        }
    }
    for pid in pids {
        let index = plan
            .items
            .iter()
            .position(|item| matches!(item,Item::Process(p) if p.pid==*pid))
            .ok_or("进程不在预览中")?;
        if !selected.insert(index) {
            return Err("进程重复".into());
        }
    }
    Ok(selected)
}

// Each source has one owner policy. Share its process check within this
// preview only, and keep at most one protected row per source.
fn append_cleanup(items: &mut Vec<Item>, files: Vec<cleaner::Candidate>) {
    let mut decisions = BTreeMap::new();
    for file in files {
        let blocked = decisions.entry(file.source).or_insert_with(|| {
            let failure = file.check_owner_closed().err()?;
            let index = items.len();
            items.push(Item::Blocked {
                rule: &rules::PROTECTED_CACHE,
                target: file.source.into(),
                reason: failure.to_string(),
                count: 0,
            });
            Some(index)
        });
        if let Some(index) = *blocked {
            let Item::Blocked { count, .. } = &mut items[index] else {
                unreachable!()
            };
            *count += 1;
        } else {
            items.push(Item::Cleanup(file));
        }
    }
}

fn protected_groups(items: &[Item]) -> Vec<serde_json::Value> {
    items.iter().enumerate().filter_map(|(id,item)| {
        let Item::Blocked { rule, target, reason, count } = item else { return None };
        Some(json!({"id":id, "rule_id":rule.id, "target":target, "reason":reason, "count":count}))
    }).collect()
}

fn verify_plan(
    plan: &Plan,
    id: u64,
    ids: Vec<usize>,
    confirmed: bool,
) -> Result<BTreeSet<usize>, String> {
    verify_plan_at(plan, id, ids, confirmed, Instant::now())
}

fn verify_plan_at(
    plan: &Plan,
    id: u64,
    ids: Vec<usize>,
    confirmed: bool,
    at: Instant,
) -> Result<BTreeSet<usize>, String> {
    if plan.kind != Kind::Standard || !confirmed || ids.is_empty() || ids.len() > plan.items.len() {
        return Err("请确认有效的优化项目清单".into());
    }
    if !plan.is_current(id, at) {
        return Err("优化预览已过期，请重新检查".into());
    }
    let unique: BTreeSet<_> = ids.iter().copied().collect();
    if unique.len() != ids.len() || unique.last().is_some_and(|i| *i >= plan.items.len()) {
        return Err("优化项目编号无效或重复".into());
    }
    Ok(unique)
}

// Send each explanation once, including for scans with thousands of files.
fn catalog(items: &[Item], extras: &[Rule]) -> std::collections::BTreeMap<&'static str, Rule> {
    items
        .iter()
        .map(|item| item.rule(Mode::Delete))
        .chain(extras.iter().copied())
        .map(|rule| (rule.id, rule))
        .collect()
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
        append_cleanup(&mut items, scan.files);
        for entry in windows::startup()
            .into_iter()
            .filter(|entry| entry.local_shortcut)
        {
            items.push(
                match windows::inspect_startup_shortcut(&self.backup, &entry.name) {
                    Ok(revision) => Item::Startup(entry.name, revision),
                    Err(reason) => Item::Blocked {
                        rule: &rules::PROTECTED_STARTUP,
                        target: entry.name,
                        reason,
                        count: 1,
                    },
                },
            );
        }
        let mut next = self.optimization.lock().map_err(error)?;
        next.0 = next.0.wrapping_add(1);
        let id = next.0;
        let preview = json!({
            "batch": id, "notes": scan.notes, "rules": catalog(&items, &[rules::ISOLATE]),
            "blocked": protected_groups(&items),
            "items":items.iter().enumerate().filter(|(_,item)| !matches!(item, Item::Blocked { .. }))
                .map(|(i,item)| item.preview(i, Mode::Delete)).collect::<Vec<_>>(),
        });
        next.1 = Some(Plan {
            kind: Kind::Standard,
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
        consent: Consent,
        mode: Mode,
    ) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut pending = self.optimization.lock().map_err(error)?;
        let pending_plan = pending.1.as_ref().ok_or("请先生成优化预览")?;
        let selected = verify_plan(pending_plan, id, ids, consent.confirmed)?;
        consent.check(pending_plan, &selected, mode, ProcessAction::End)?;
        let plan = pending.1.take().unwrap();
        drop(pending);
        self.run_plan(app, id, plan, selected, mode)
    }

    /// Collects every cleanable file and every idle background program the
    /// one-click action may handle, and stores the batch for `one_click_run`.
    pub fn one_click_preview(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let scan = cleaner::scan(None);
        let mut items = Vec::new();
        append_cleanup(&mut items, scan.files);
        let blocked = protected_groups(&items);
        let mut files = Vec::new();
        let mut file_bytes = 0_u64;
        for (id, item) in items.iter().enumerate() {
            if let Item::Cleanup(f) = item {
                file_bytes = file_bytes.saturating_add(f.size);
                files.push(json!({"id":id,"path":f.path,"size":f.size,"rule_id":rules::deletion(f.group).id}));
            }
        }
        let snapshot = self.monitor.lock().map_err(error)?.processes();
        let processes = windows::background_candidates(&snapshot);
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
        let rules = catalog(&items, &[rules::SUPPRESS, rules::STOP]);
        next.1 = Some(Plan {
            kind: Kind::OneClick,
            id,
            created: Instant::now(),
            items,
        });
        Ok(json!({
            "batch": id,
            "rules":rules, "blocked":blocked, "files": {"count": files.len(), "bytes": file_bytes, "items":files},
            "processes": process_preview,
            "notes": scan.notes,
        }))
    }

    pub fn one_click_run(
        &self,
        app: &tauri::AppHandle,
        id: u64,
        pids: Vec<u32>,
        consent: Consent,
        action: ProcessAction,
        files: Vec<usize>,
    ) -> ResultValue {
        if !consent.confirmed {
            return Err("需要确认一键优化".into());
        }
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut pending = self.optimization.lock().map_err(error)?;
        let plan = pending.1.as_ref().ok_or("请先生成一键优化预览")?;
        if plan.kind != Kind::OneClick || !plan.is_current(id, Instant::now()) {
            return Err("请重新生成一键优化预览".into());
        }
        let selected = select_dashboard(plan, &pids, &files)?;
        consent.check(plan, &selected, Mode::Delete, action)?;
        let mut plan = pending.1.take().unwrap();
        drop(pending);
        if action == ProcessAction::Suppress {
            for item in &mut plan.items {
                if let Item::Process(p) = item {
                    *item = Item::Suppress(p.clone());
                }
            }
        }
        if selected.is_empty() {
            return Err("没有需要执行的项目".into());
        }
        self.run_plan(app, id, plan, selected, Mode::Delete)
    }

    /// Collects all idle background programs for the aggressive Boost mode and
    /// reports the currently active power plan.
    pub fn boost_preview(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let snapshot = self.monitor.lock().map_err(error)?.processes();
        let processes = windows::background_candidates(&snapshot);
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
            kind: Kind::Boost(power.as_ref().map(|s| s.id.clone())),
            id,
            created: Instant::now(),
            items,
        });
        Ok(json!({
            "batch": id,
            "processes": preview, "rules": catalog(&[], &[rules::STOP, rules::BOOST]),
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
        consent: Consent,
    ) -> ResultValue {
        if !consent.confirmed {
            return Err("需要确认 Boost 模式".into());
        }
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut pending = self.optimization.lock().map_err(error)?;
        let plan = pending.1.as_ref().ok_or("请先生成 Boost 预览")?;
        let Kind::Boost(original) = &plan.kind else {
            return Err("请重新生成 Boost 预览".into());
        };
        if !plan.is_current(id, Instant::now()) {
            return Err("Boost 预览已过期".into());
        }
        let selected = select_dashboard(plan, &pids, &[])?;
        consent.check(plan, &selected, Mode::Delete, ProcessAction::End)?;
        let scheme = if power {
            if self.boost_power.lock().map_err(error)?.is_some()
                || self.boost_state_path().try_exists().map_err(error)?
            {
                return Err("请先恢复上一次 Boost 电源计划".into());
            }
            let current = windows::active_power_scheme()?;
            if original.as_ref() != Some(&current.id) {
                return Err("电源计划已变化，请重新预览".into());
            }
            Some(current)
        } else {
            None
        };
        let plan = pending.1.take().unwrap();
        drop(pending);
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
        if let Some(scheme) = scheme {
            match self.audit(rules::BOOST.name, &scheme.id, || {
                self.enable_boost(scheme.id.clone())
            }) {
                Ok(_) => {
                    power_result["applied"] = json!(true);
                    power_result["original"] = json!(scheme.id);
                    power_result["original_name"] = json!(scheme.name);
                }
                Err(e) => power_result["error"] = json!(e),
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
        let plan = Plan {
            kind: Kind::OneClick,
            id: 1,
            created: Instant::now(),
            items: vec![Item::Process(process.clone())],
        };
        assert!(verify_plan(&plan, 1, vec![0], true).is_err());
        assert!(select_dashboard(&plan, &[], &[0]).is_err());
        assert!(select_dashboard(&plan, &[4242, 4242], &[]).is_err());
        assert!(select_dashboard(&plan, &[999], &[]).is_err());
        assert!(select_dashboard(&plan, &[4242], &[]).is_ok());
        let item = Item::Process(process);
        let preview = item.preview(0, Mode::Delete);
        assert_eq!(preview.category, "后台进程整理");
        assert!(preview.target.contains("helper.exe"));
        assert!(!preview.reversible && !preview.safe);
    }

    #[test]
    fn a_batch_requires_confirmation_matching_revision_and_distinct_indices() {
        let plan = Plan {
            kind: Kind::Standard,
            id: 7,
            created: Instant::now(),
            items: vec![Item::System, Item::Power, Item::Processes],
        };
        assert!(verify_plan(&plan, 7, vec![2, 0], true).is_ok());
        assert!(verify_plan(&plan, 7, vec![1], false).is_err());
        assert!(verify_plan(&plan, 8, vec![1], true).is_err());
        assert!(verify_plan(&plan, 7, vec![1, 1], true).is_err());
        assert!(verify_plan(&plan, 7, vec![3], true).is_err());
        // A newly booted machine may have less than 15 minutes on its clock.
        // Advance the review time instead of subtracting from the boot epoch.
        let check = |age| verify_plan_at(&plan, 7, vec![1], true, plan.created + age);
        assert!(check(Duration::from_millis(899_999)).is_ok());
        assert!(check(Duration::from_secs(900)).is_err());
        assert!(check(Duration::from_secs(901)).is_err());
    }
}
