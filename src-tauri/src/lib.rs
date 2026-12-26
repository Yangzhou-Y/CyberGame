mod background;
mod cleaner;
mod desktop;
mod diagnostics;
mod disk_io;
mod evidence;
mod game_detection;
mod game_sensors;
mod gpu_sensors;
mod health;
mod monitor;
mod network_diagnostics;
mod notifications;
mod nvme_health;
mod optimization;
mod process_network;
mod quarantine;
mod recycle;
mod service_status;
mod startup_evidence;
mod startup_registry;
mod storage;
mod toolbox;
mod windows;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fmt,
    fs::{self, File, OpenOptions},
    io::{BufWriter, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicIsize, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use storage::{GameProfile, Settings, Store};
use tauri::{Emitter, Manager};

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

type ResultValue = Result<Value, String>;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ProjectPage {
    Release,
    Feedback,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Overview,
    PreviousRuns,
    WindowActive,
    Processes,
    ProcessDetails {
        pid: u32,
        started: u64,
    },
    ProcessNetwork {
        pid: u32,
        started: u64,
    },
    OpenProcessLocation {
        pid: u32,
        started: u64,
    },
    GameProcesses,
    CpuSensors,
    GpuSensors,
    HardwareProfile,
    CpuBenchmark,
    MemoryProbe {
        size_mb: u64,
    },
    StressStart {
        duration_secs: u64,
        #[serde(default)]
        workers: Option<usize>,
        #[serde(default)]
        confirmed: bool,
    },
    StressStatus,
    StressStop {
        started_at: u64,
    },
    Diagnostics,
    CancelDiagnosis {
        id: u64,
    },
    Startup,
    StartupInspect,
    OpenStartupLocation {
        source: String,
        name: String,
        executable: PathBuf,
    },
    ScheduledStartup,
    OpenTaskScheduler {
        confirmed: bool,
    },
    Software,
    OpenInstallLocation {
        location: String,
    },
    VerifyMsiUninstall {
        product: String,
        source: String,
        registry_source: String,
        name: String,
        version: String,
    },
    UninstallMsi {
        product: String,
        source: String,
        registry_source: String,
        name: String,
        version: String,
        confirmed: bool,
    },
    Settings,
    GameRetention,
    PreviewGameRetention {
        days: u64,
    },
    SetGameRetention {
        batch: u64,
        confirmed: bool,
    },
    LoginStartup,
    TrayReady,
    SetLoginStartup {
        enabled: bool,
    },
    History,
    DashboardActivity,
    PowerScheme,
    ExportHistory,
    HistoryPage {
        section: storage::HistorySection,
        before: Option<i64>,
    },
    Games,
    GameState,
    GameCatalog {
        before: Option<i64>,
    },
    GameSamples {
        id: i64,
    },
    GameSamplePage {
        id: i64,
        before: Option<i64>,
    },
    OptimizePreview,
    OptimizeRun {
        batch: u64,
        ids: Vec<usize>,
        confirmed: bool,
        #[serde(default)]
        high_risk: optimization::HighRisk,
        #[serde(default)]
        mode: quarantine::Mode,
    },
    OptimizeCancel {
        batch: u64,
    },
    OneClickPreview,
    OneClickRun {
        batch: u64,
        #[serde(default)]
        pids: Vec<u32>,
        #[serde(default)]
        mode: optimization::ProcessAction,
        files: Vec<usize>,
        confirmed: bool,
        #[serde(default)]
        high_risk: optimization::HighRisk,
    },
    RestoreSuppressed,
    BoostPreview,
    BoostRun {
        batch: u64,
        #[serde(default)]
        pids: Vec<u32>,
        #[serde(default)]
        power: bool,
        confirmed: bool,
        #[serde(default)]
        high_risk: optimization::HighRisk,
    },
    BoostRestore,
    SaveSettings {
        value: Settings,
        #[serde(default)]
        confirmed_audit_retention: bool,
        #[serde(default)]
        confirmed_performance_retention: Option<[u64; 2]>,
    },
    Scan {
        group: Option<cleaner::Group>,
    },
    RecoveryOverview,
    SaveFeedback {
        details: String,
    },
    OpenProjectPage {
        page: ProjectPage,
    },
    DiscardCleanupPreview {
        batch: u64,
    },
    Clean {
        batch: u64,
        ids: Vec<usize>,
        confirmed: bool,
        #[serde(default)]
        mode: quarantine::Mode,
    },
    QuarantineList,
    RecycleSummary,
    RecycleScan,
    RecycleDelete {
        batch: u64,
        ids: Vec<usize>,
        confirmed: bool,
    },
    OpenRecycleBin,
    QuarantineManage {
        id: i64,
        purge: bool,
        confirmed: bool,
    },
    CancelClean,
    CancelScan,
    Shortcut {
        name: String,
        restore: bool,
        confirmed: bool,
    },
    StartupRun {
        name: String,
        revision: String,
        restore: bool,
        confirmed: bool,
    },
    EndProcess {
        pid: u32,
        started: u64,
        confirmed: bool,
    },
    Tool {
        tool: windows::Tool,
        confirmed: bool,
        stream: Option<String>,
    },
    SystemInfo,
    NetworkDiagnostics,
    ServiceStatus,
    MaintenanceAccess,
    RunElevated {
        tool: windows::Tool,
        confirmed: bool,
    },
    GameStart {
        pid: u32,
        started: Option<u64>,
    },
    GameProfile {
        pid: u32,
        started: u64,
    },
    SaveGameProfile {
        pid: u32,
        started: u64,
        profile: GameProfile,
    },
    GameStop,
}

#[derive(Serialize)]
struct Response {
    success: bool,
    data: Option<Value>,
    error: Option<Failure>,
    timestamp: u64,
}

#[derive(Serialize)]
struct Failure {
    code: &'static str,
    message: String,
}

struct Game {
    id: i64,
    pid: u32,
    name: String,
    catalog_game: Option<game_detection::CatalogGame>,
    process: windows::GameProcess,
    started: u64,
    paused: bool,
    profile: GameProfile,
    sampling_period: u64,
    last_sample: Option<Instant>,
    buffer: storage::GameBuffer,
}

impl Game {
    fn interrupt_sampling(&mut self) {
        self.sampling_period += 1;
        self.process.reset_cpu();
        self.last_sample = None;
        self.buffer.interrupt();
    }
}

type RecyclePreview = Option<(Instant, Vec<recycle::Entry>)>;
type CleanupPreview = Option<(Instant, cleaner::Scan)>;
const CLEANUP_PREVIEW_LIFETIME: Duration = Duration::from_secs(15 * 60);

struct AppState {
    config: Mutex<Settings>,
    sampling_changed: Condvar,
    monitor: Mutex<monitor::Monitor>,
    storage: Mutex<Store>,
    run_id: Option<i64>,
    _profile_lock: File,
    window_active: AtomicBool,
    window_handle: AtomicIsize,
    scan: Mutex<(u64, CleanupPreview)>,
    diagnostic_runs: diagnostics::progress::Coordinator,
    optimization: Mutex<(u64, Option<optimization::Plan>)>,
    active_optimization: Mutex<Option<optimization::ActiveBatch>>,
    suppressed: Mutex<Vec<background::Suppressed>>,
    boost_power: Mutex<Option<windows::BoostState>>,
    cancel: AtomicBool,
    cancel_scan: AtomicBool,
    action: Mutex<()>,
    data_dir: PathBuf,
    backup: PathBuf,
    quarantine: PathBuf,
    host: Value,
    game: Mutex<Option<Game>>,
    notices: Mutex<notifications::Tracker>,
    recycle_preview: Mutex<(u64, RecyclePreview)>,
    game_retention_preview: Mutex<(u64, Option<storage::game_retention::Review>)>,
    retention_warning: Mutex<Option<String>>,
    storage_warning: Mutex<Option<String>>,
    history_export: Mutex<()>,
}

fn error(e: impl ToString) -> String {
    e.to_string()
}

impl AppState {
    fn mark_exit(&self, finished: bool) {
        if let Some(id) = self.run_id
            && let Ok(store) = self.storage.lock()
            && let Err(failure) = store.mark_exit(id, now(), finished)
        {
            eprintln!("Could not save exit status: {failure}");
        }
    }

    fn restore_suppressed_now(&self) -> Result<(usize, usize), String> {
        let entries = self.suppressed.lock().map_err(error)?.clone();
        if entries.is_empty() {
            return Ok((0, 0));
        }
        background::check_journal(&self.data_dir, &entries)?;
        let mut restored = 0;
        let mut failed = 0;
        let mut remaining = Vec::new();
        for entry in &entries {
            let target = format!("{} · PID {}", entry.name, entry.pid);
            match self.audit("恢复后台进程设置", &target, || {
                background::restore(entry)?;
                Ok("已恢复原优先级，已核对可用的效率模式设置".into())
            }) {
                Ok(_) => restored += 1,
                Err(reason) => {
                    failed += 1;
                    eprintln!("Could not restore {}: {reason}", entry.name);
                    if background::needs_retry(entry) {
                        remaining.push(entry.clone());
                    }
                }
            }
        }
        background::save_journal(&self.data_dir, &entries, &remaining)?;
        *self.suppressed.lock().map_err(error)? = remaining;
        Ok((restored, failed))
    }

    fn restore_journal(&self) {
        let entries = match background::load_journal(&self.data_dir) {
            Ok(entries) => entries,
            Err(reason) => {
                eprintln!("{reason}");
                return;
            }
        };
        if entries.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.suppressed.lock() {
            *guard = entries;
        }
        if let Err(reason) = self.restore_suppressed_now() {
            eprintln!("Background recovery incomplete: {reason}");
        }
    }

    pub(crate) fn restore_suppressed_on_exit(&self) {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Ok(_action) = self.action.try_lock() {
                if let Err(reason) = self.restore_suppressed_now() {
                    eprintln!("Background recovery incomplete: {reason}");
                }
                return;
            }
            if Instant::now() >= deadline {
                eprintln!("Skipped suppression restore on exit: another action is still running");
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn restore_suppressed(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let (restored, failed) = self.restore_suppressed_now()?;
        let remaining = self.suppressed.lock().map(|guard| guard.len()).unwrap_or(0);
        Ok(json!({"restored": restored, "failed": failed, "remaining": remaining}))
    }

    fn boost_state_path(&self) -> PathBuf {
        self.data_dir.join("boost-power.json")
    }

    fn load_boost_state(&self) {
        match windows::BoostState::read(&self.boost_state_path()) {
            Ok(state) => *self.boost_power.lock().expect("boost") = state,
            Err(reason) => eprintln!("{reason}"),
        }
    }

    fn check_boost_state(&self, expected: Option<&windows::BoostState>) -> Result<(), String> {
        if windows::BoostState::read(&self.boost_state_path())?.as_ref() != expected {
            return Err("Boost 恢复记录已变化，请重启后复核。".into());
        }
        Ok(())
    }

    fn enable_boost(&self, original: String) -> Result<String, String> {
        let mut guard = self.boost_power.lock().map_err(error)?;
        let path = self.boost_state_path();
        if guard.is_some() || path.try_exists().map_err(error)? {
            return Err("请先恢复上一次 Boost 电源计划".into());
        }
        let state = windows::BoostState::new(original)?;
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec(&state).map_err(error)?).map_err(error)?;
        fs::rename(tmp, &path).map_err(error)?;
        *guard = Some(state.clone());
        if let Err(e) = state.enable() {
            if let Err(rollback) = state.restore() {
                return Err(format!("{e}，请重试恢复（{rollback}）"));
            }
            fs::remove_file(path).map_err(error)?;
            *guard = None;
            return Err(e);
        }
        Ok("已启用独立高性能计划，接通电源时最低处理器状态 100%，加速策略 2".into())
    }

    pub fn boost_restore(&self) -> ResultValue {
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let mut guard = self.boost_power.lock().map_err(error)?;
        let state = guard.clone().ok_or("没有待恢复的 Boost 电源计划")?;
        self.check_boost_state(Some(&state))?;
        self.audit("恢复 Boost 电源计划", &state.original, || {
            state.restore()?;
            self.check_boost_state(Some(&state))?;
            fs::remove_file(self.boost_state_path()).map_err(error)?;
            *guard = None;
            Ok("已清理临时计划，保留外部切换的电源方案".into())
        })?;
        let scheme = windows::active_power_scheme()?;
        Ok(json!({"restored":true,"scheme":scheme.id,"name":scheme.name}))
    }

    fn dispatch(&self, app: &tauri::AppHandle, request: Request) -> ResultValue {
        match request {
            Request::OpenProjectPage { page } => {
                windows::open_project_page(page)?;
                Ok(json!(true))
            }
            Request::SaveFeedback { details } => {
                let details = details.trim();
                if details.is_empty() || details.encode_utf16().take(4001).count() > 4000 {
                    return Err("请填写 1 至 4000 个字符的反馈。".into());
                }
                let _guards = cleaner::root_handle(&self.data_dir).map_err(error)?;
                let path = self
                    .data_dir
                    .join(format!("CyberGame-feedback-{}.txt", now()));
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&path)
                    .map_err(error)?;
                if let Err(failure) = write!(
                    file,
                    "CyberGame {}\n\n{details}\n",
                    env!("CARGO_PKG_VERSION")
                ) {
                    drop(file);
                    let _ = fs::remove_file(&path);
                    return Err(format!("无法保存反馈文本（{failure}）"));
                }
                Ok(json!(path.to_string_lossy()))
            }
            Request::OptimizePreview => self.optimize_preview(),
            Request::OptimizeRun {
                batch,
                ids,
                confirmed,
                high_risk,
                mode,
            } => self.optimize_run(
                app,
                batch,
                ids,
                optimization::Consent {
                    confirmed,
                    high_risk,
                },
                mode,
            ),
            Request::OptimizeCancel { batch } => self.optimize_cancel(batch),
            Request::OneClickPreview => self.one_click_preview(),
            Request::OneClickRun {
                batch,
                pids,
                mode,
                files,
                confirmed,
                high_risk,
            } => self.one_click_run(
                app,
                batch,
                pids,
                optimization::Consent {
                    confirmed,
                    high_risk,
                },
                mode,
                files,
            ),
            Request::RestoreSuppressed => self.restore_suppressed(),
            Request::BoostPreview => self.boost_preview(),
            Request::BoostRun {
                batch,
                pids,
                power,
                confirmed,
                high_risk,
            } => self.boost_run(
                app,
                batch,
                pids,
                power,
                optimization::Consent {
                    confirmed,
                    high_risk,
                },
            ),
            Request::BoostRestore => self.boost_restore(),
            Request::QuarantineList => self.quarantine_list(),
            Request::RecoveryOverview => {
                let (boost_original, boost_error) = {
                    let guard = self.boost_power.lock().map_err(error)?;
                    (
                        guard.as_ref().map(|s| s.original.clone()),
                        self.check_boost_state(guard.as_ref()).err(),
                    )
                };
                let (suppressed, suppression_error) = {
                    let entries = self.suppressed.lock().map_err(error)?;
                    (
                        entries
                            .iter()
                            .map(|e| json!({"name":e.name,"pid":e.pid}))
                            .collect::<Vec<_>>(),
                        background::check_journal(&self.data_dir, &entries).err(),
                    )
                };
                let pending = {
                    let preview = self.scan.lock().map_err(error)?;
                    preview.1.as_ref().and_then(|(started, scan)| {
                        (started.elapsed() <= CLEANUP_PREVIEW_LIFETIME && !scan.files.is_empty())
                            .then(|| json!({"batch":preview.0,"count":scan.files.len()}))
                    })
                };
                let files = self.quarantine_list()?;
                let operations = self
                    .storage
                    .lock()
                    .map_err(error)?
                    .recovery_operations()
                    .map_err(error)?;
                let (startup_registry, registry_error) = match startup_registry::disabled() {
                    Ok(entries) => (entries, None),
                    Err(error) => (Vec::new(), Some(error)),
                };
                Ok(
                    json!({"pending":pending,"files":files,"shortcuts":windows::disabled(&self.backup),
                        "boost_original":boost_original,"boost_error":boost_error,
                        "suppressed":suppressed,"suppression_error":suppression_error,
                        "startup_registry":startup_registry,"registry_error":registry_error,"operations":operations}),
                )
            }
            Request::DiscardCleanupPreview { batch } => {
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                let mut current = self.scan.lock().map_err(error)?;
                if current.0 != batch
                    || current
                        .1
                        .as_ref()
                        .is_none_or(|(started, _)| started.elapsed() > CLEANUP_PREVIEW_LIFETIME)
                {
                    return Err("扫描结果已变更或过期，请刷新页面。".into());
                }
                current.1 = None;
                Ok(json!("已放弃本次扫描，文件保持原样。"))
            }
            Request::RecycleSummary => windows::recycle_summary()
                .map(|(count, bytes)| json!({"count":count,"bytes":bytes})),
            Request::RecycleScan => {
                let (entries, limited) = recycle::preview()?;
                let mut current = self.recycle_preview.lock().map_err(error)?;
                current.0 = current
                    .0
                    .checked_add(1)
                    .ok_or("回收站批次已用尽，请重启应用。")?;
                let result = json!({"batch":current.0,"items":entries,"limited":limited});
                current.1 = Some((Instant::now(), entries));
                Ok(result)
            }
            Request::RecycleDelete {
                batch,
                ids,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请先确认永久删除所选回收站文件。".into());
                }
                let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                let entries = {
                    let mut current = self.recycle_preview.lock().map_err(error)?;
                    let (_, preview) = current
                        .1
                        .as_ref()
                        .filter(|(at, _)| at.elapsed().as_secs() < 900)
                        .filter(|_| current.0 == batch)
                        .ok_or("回收站扫描已过期，请重新扫描。")?;
                    if ids.is_empty()
                        || ids.len() > preview.len()
                        || ids.iter().copied().collect::<HashSet<_>>().len() != ids.len()
                        || ids
                            .iter()
                            .any(|&id| !preview.get(id).is_some_and(|entry| entry.can_delete))
                    {
                        return Err("存在无效或不可删除的回收站选择。".into());
                    }
                    current.1.take().expect("validated recycle preview").1
                };
                let results = ids
                    .into_iter()
                    .map(|id| {
                        let entry = &entries[id];
                        let target = entry.original.as_deref().map_or_else(
                            || entry.name.clone(),
                            |original| format!("{original}\\{}", entry.name),
                        );
                        let result = self.audit("永久删除回收站文件", &target, || {
                            recycle::delete(entry)
                        });
                        match result {
                            Ok(detail) => json!({"name":entry.name,"deleted":true,"detail":detail}),
                            Err(detail) => {
                                json!({"name":entry.name,"deleted":false,"detail":detail})
                            }
                        }
                    })
                    .collect::<Vec<_>>();
                Ok(json!(results))
            }
            Request::OpenRecycleBin => windows::open_recycle_bin().map(|message| json!(message)),
            Request::QuarantineManage {
                id,
                purge,
                confirmed,
            } => self.manage_quarantine(id, purge, confirmed),
            Request::WindowActive => Ok(json!(self.window_active.load(Ordering::Acquire))),
            Request::PreviousRuns => {
                let id = self.run_id.ok_or("本次启动未能写入运行记录。")?;
                self.storage
                    .lock()
                    .map_err(error)?
                    .previous_runs(id)
                    .map(Value::Array)
                    .map_err(error)
            }
            Request::CpuSensors => windows::cpu_sensors(),
            Request::GpuSensors => gpu_sensors::read().map(|readings| json!(readings)),
            Request::Overview => {
                let (suppressed_count, suppressed_names) = {
                    let guard = self.suppressed.lock().map_err(error)?;
                    (
                        guard.len(),
                        guard
                            .iter()
                            .map(|entry| entry.name.clone())
                            .collect::<Vec<_>>(),
                    )
                };
                let boost = self.boost_power.lock().map_err(error)?.clone();
                let game_warning = self
                    .game
                    .lock()
                    .map_err(error)?
                    .as_ref()
                    .and_then(|game| game.buffer.warning.clone());
                let warning = game_warning
                    .or(self.storage_warning.lock().map_err(error)?.clone())
                    .or(self.retention_warning.lock().map_err(error)?.clone());
                let monitor = self.monitor.lock().map_err(error)?;
                Ok(json!({
                    "host":self.host, "sample":monitor.current, "warmingUp":monitor.warming_up(),
                    "storageWarning":warning,
                    "notices":self.notices.lock().map_err(error)?.current,
                    "suppressed": {"count": suppressed_count, "names": suppressed_names},
                    "boost": {"active": boost.is_some(), "original": boost.map(|s|s.original)}
                }))
            }
            Request::Settings => Ok(json!(*self.config.lock().map_err(error)?)),
            Request::GameRetention => Ok(json!(
                self.storage
                    .lock()
                    .map_err(error)?
                    .game_retention()
                    .map_err(error)?
            )),
            Request::PreviewGameRetention { days } => {
                let mut preview = self.game_retention_preview.lock().map_err(error)?;
                preview.1 = None;
                let review = self
                    .storage
                    .lock()
                    .map_err(error)?
                    .review_game_retention(days, now())?;
                preview.0 += 1;
                let result = json!({"batch":preview.0, "review":review});
                preview.1 = Some(review);
                Ok(result)
            }
            Request::SetGameRetention { batch, confirmed } => {
                let mut preview = self.game_retention_preview.lock().map_err(error)?;
                if batch != preview.0 {
                    return Err("请先预览并确认游戏记录保留期".into());
                }
                let review = preview.1.take().ok_or("请重新预览游戏记录保留期")?;
                if !confirmed {
                    return Err("已取消更改游戏记录保留期".into());
                }
                let days = self
                    .storage
                    .lock()
                    .map_err(error)?
                    .set_game_retention(review, now())?;
                Ok(json!(days))
            }
            Request::LoginStartup => Ok(json!(desktop::login_status()?)),
            Request::TrayReady => Ok(json!(desktop::tray_ready(app))),
            Request::SetLoginStartup { enabled } => {
                let _action = self.action.lock().map_err(error)?;
                self.audit(
                    if enabled {
                        "登记开机启动"
                    } else {
                        "移除开机启动登记"
                    },
                    "CyberGame",
                    || desktop::set_login_start(enabled),
                )?;
                Ok(json!(desktop::login_status()?))
            }
            Request::SaveSettings {
                value,
                confirmed_audit_retention,
                confirmed_performance_retention,
            } => {
                let mut config = self.config.lock().map_err(error)?;
                let mut game = self.game.lock().map_err(error)?;
                let finish = game
                    .as_ref()
                    .filter(|_| !value.record_games)
                    .map(|session| (session.id, now(), session.buffer.pending()));
                self.storage.lock().map_err(error)?.save_settings(
                    &value,
                    finish,
                    confirmed_audit_retention,
                    confirmed_performance_retention,
                    now(),
                )?;
                if finish.is_some() {
                    game.take();
                } else if value.paused != config.paused
                    && let Some(session) = game.as_mut()
                {
                    session.paused = value.paused;
                    if value.paused {
                        session.interrupt_sampling();
                    }
                }
                drop(game);
                if value.paused != config.paused {
                    self.monitor.lock().map_err(error)?.pause();
                }
                *config = value;
                self.sampling_changed.notify_one();
                Ok(json!(*config))
            }
            Request::Processes => Ok(json!(self.monitor.lock().map_err(error)?.processes())),
            Request::ProcessDetails { pid, started } => {
                windows::process_details(pid, started).map(|details| json!(details))
            }
            Request::ProcessNetwork { pid, started } => {
                windows::process_network(pid, started).map(|network| json!(network))
            }
            Request::OpenProcessLocation { pid, started } => {
                windows::open_process_location(pid, started).map(|result| json!(result))
            }
            Request::GameProcesses => {
                let mut processes = self.monitor.lock().map_err(error)?.processes();
                let steam = game_detection::detect(&mut processes);
                let epic = game_detection::detect_epic(&mut processes);
                Ok(json!({"processes":processes,"steam":steam,"epic":epic,
                    "low_integrity":windows::low_integrity()}))
            }
            Request::CancelDiagnosis { id } => Ok(json!(self.diagnostic_runs.cancel(id))),
            Request::Diagnostics => {
                let run = self.diagnostic_runs.start()?;
                let progress = |stage: &str, scan: Option<cleaner::ScanProgress>| {
                    let _ = app.emit(
                        "diagnostic-progress",
                        json!({"id":run.id,"stage":stage,"scan":scan}),
                    );
                };
                progress("health", None);
                let at = now();
                let health = health::review(
                    &self
                        .storage
                        .lock()
                        .map_err(error)?
                        .health(at.saturating_sub(86_400_000))
                        .map_err(error)?,
                );
                let mut observations = health.observations;
                if !run.checking() {
                    return Ok(Value::Null);
                }
                progress("power", None);
                let (status, evidence) = match windows::active_power_scheme() {
                    Ok(scheme) => (
                        "信息",
                        format!(
                            "Windows 当前电源方案：{}（{}）",
                            scheme.name.as_deref().unwrap_or("方案名称不可用"),
                            scheme.id
                        ),
                    ),
                    Err(reason) => ("未知", reason),
                };
                observations.push(evidence::Observation {
                    name: "当前电源方案",
                    status,
                    evidence,
                    action: "在工具箱核对电源方案",
                    destination: evidence::RecommendationPage::Toolbox,
                });
                // A diagnostic snapshot has no cleanup batch and cannot replace a review in progress.
                if !run.checking() {
                    return Ok(Value::Null);
                }
                let Some(temporary) =
                    cleaner::scan_with_progress(Some(cleaner::Group::Temporary), |scan| {
                        if !run.checking() {
                            return false;
                        }
                        if scan.is_some() {
                            progress("temporary", scan);
                        }
                        true
                    })
                else {
                    return Ok(Value::Null);
                };
                let files = temporary.files.len();
                let bytes = temporary
                    .files
                    .iter()
                    .fold(0_u64, |total, file| total.saturating_add(file.size));
                let limits = temporary.notes.len();
                observations.push(evidence::Observation {
                    name: "临时文件扫描",
                    status: match (files, limits) {
                        (0, 0) => "正常",
                        (0, _) => "未知",
                        _ => "建议优化",
                    },
                    evidence: format!(
                        "只读检查用户和 Windows 临时目录的 {} 项，发现 {files} 个候选临时文件，共 {bytes} 字节。{}",
                        temporary.progress.entries_checked,
                        if limits == 0 {
                            String::new()
                        } else {
                            format!("扫描有 {limits} 条限制，结果可能不完整。")
                        }
                    ),
                    action: "到垃圾清理复核并确认处理",
                    destination: evidence::RecommendationPage::Cleaner,
                });
                drop(temporary);
                if !run.checking() {
                    return Ok(Value::Null);
                }
                progress("startup", None);
                let Some(startup) = windows::startup_assessment(|| run.checking()) else {
                    return Ok(Value::Null);
                };
                observations.push(evidence::Observation {
                    name: "启动项启用状态与目标",
                    status: "信息",
                    evidence: format!(
                        "已启用：{} 个目标存在，{} 个目标失效，{} 个目标无法核验。已禁用 {} 项。状态未知 {} 项，其中 {} 个目标失效。",
                        startup.enabled_valid, startup.enabled_invalid, startup.enabled_unchecked,
                        startup.disabled, startup.unknown, startup.unknown_invalid,
                    ),
                    action: "在启动项管理核对启用状态和目标",
                    destination: evidence::RecommendationPage::Startup,
                });
                if startup.duplicates > 0 {
                    observations.push(evidence::Observation {
                        name: "重复启动命令",
                        status: "建议优化",
                        evidence: format!(
                            "已启用的登录项中有 {} 条重复原始命令",
                            startup.duplicates
                        ),
                        action: "在启动项管理核对来源",
                        destination: evidence::RecommendationPage::Startup,
                    });
                }
                if !run.checking() {
                    return Ok(Value::Null);
                }
                progress("performance", None);
                let capacity = monitor::diagnostic_capacity(self.host["system_drive"].as_str());
                let monitor = self.monitor.lock().map_err(error)?;
                if !run.checking() {
                    return Ok(Value::Null);
                }
                // Take the cutoff after the read-only scans, which can span several frames.
                let at = now();
                let (sustained_disk, continuity) = monitor.evidence.diagnose(at);
                observations.extend(continuity);
                if let Some(physical) = capacity
                    .physical
                    .as_ref()
                    .filter(|reading| reading.total - reading.used < 512 * 1024 * 1024)
                {
                    observations.push(evidence::Observation {
                        name: "可用物理内存",
                        status: "警告",
                        evidence: format!(
                            "当前可用内存 {:.1} MiB，低于 512 MiB",
                            (physical.total - physical.used) as f64 / 1048576.0
                        ),
                        action: "查看高内存占用进程",
                        destination: evidence::RecommendationPage::MemoryProcesses,
                    });
                }
                let cpu = monitor.cpu_history.iter().copied().collect::<Vec<_>>();
                drop(monitor);
                let mut report = json!(diagnostics::evaluate(
                    diagnostics::recent_cpu(&cpu, at),
                    capacity
                        .physical
                        .as_ref()
                        .map(monitor::Capacity::used_percent),
                    capacity
                        .commit
                        .as_ref()
                        .map(monitor::Capacity::used_percent),
                    capacity.disk.as_ref().map(monitor::Capacity::free_percent),
                    startup.invalid_for_score(),
                    diagnostics::Extra {
                        sustained_disk,
                        storage_score: health.storage_score,
                        system_score: health.system_score,
                        observations
                    },
                ));
                report["capacity"] = json!(capacity);
                let store = self.storage.lock().map_err(error)?;
                if !run.begin_save() {
                    return Ok(Value::Null);
                }
                progress("saving", None);
                store.diagnosis(at, &report).map_err(error)?;
                Ok(report)
            }
            Request::Startup => Ok(
                json!({"entries":windows::startup(), "disabled":windows::disabled(&self.backup)}),
            ),
            Request::OpenStartupLocation {
                source,
                name,
                executable,
            } => windows::open_startup_location(&source, &name, &executable)
                .map(|result| json!(result)),
            Request::StartupInspect => {
                let entries = windows::inspect_startup();
                let inspected = entries
                    .iter()
                    .filter(|entry| entry.signature.is_some())
                    .count();
                let unverified = entries
                    .iter()
                    .filter_map(|entry| entry.signature.as_ref())
                    .filter(|signature| signature.status != "valid")
                    .count();
                let no_publisher = entries
                    .iter()
                    .filter_map(|entry| entry.signature.as_ref())
                    .filter(|signature| signature.publisher.is_none())
                    .count();
                let status=Ok(json!({"inspected":inspected,"unverified":unverified,"no_publisher":no_publisher,"total":entries.len()}).to_string());
                self.storage
                    .lock()
                    .map_err(error)?
                    .save_health("startup", now(), &status)
                    .map_err(error)?;
                Ok(json!({"entries":entries,"disabled":windows::disabled(&self.backup)}))
            }
            Request::ScheduledStartup => Ok(json!(windows::inspect_scheduled_startup()?)),
            Request::OpenTaskScheduler { confirmed } => {
                if !confirmed {
                    return Err("请先确认打开 Windows 任务计划程序。".into());
                }
                windows::open_task_scheduler().map(|message| json!(message))
            }
            Request::Software => Ok(json!(windows::software())),
            Request::OpenInstallLocation { location } => {
                windows::open_install_location(&location).map(|message| json!(message))
            }
            Request::VerifyMsiUninstall {
                product,
                source,
                registry_source,
                name,
                version,
            } => {
                windows::find_msi_uninstall(&product, &source, &registry_source, &name, &version)?;
                Ok(json!(true))
            }
            Request::UninstallMsi {
                product,
                source,
                registry_source,
                name,
                version,
                confirmed,
            } => {
                if !confirmed {
                    return Err("请确认要通过 Windows Installer 卸载此软件。".into());
                }
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                let entry = windows::find_msi_uninstall(
                    &product,
                    &source,
                    &registry_source,
                    &name,
                    &version,
                )?;
                self.audit(
                    "卸载 MSI 软件",
                    &format!("{} {} · {source} · {product}", entry.name, entry.version),
                    || windows::uninstall_msi(entry),
                )
            }
            Request::History => self
                .storage
                .lock()
                .map_err(error)?
                .history(300)
                .map_err(error),
            Request::DashboardActivity => self
                .storage
                .lock()
                .map_err(error)?
                .dashboard_activity()
                .map_err(error),
            Request::PowerScheme => windows::active_power_scheme().map(|scheme| json!(scheme)),
            Request::ExportHistory => self.export_history(),
            Request::HistoryPage { section, before } => {
                if before.is_some_and(|cursor| !(0..=9_007_199_254_740_991).contains(&cursor)) {
                    return Err("历史分页位置无效。".into());
                }
                self.storage
                    .lock()
                    .map_err(error)?
                    .history_page(section, before)
                    .map_err(error)
            }
            Request::Scan { group } => {
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                self.cancel_scan.store(false, Ordering::Release);
                self.scan.lock().map_err(error)?.1 = None;
                let scan = cleaner::scan_with_progress(group, |progress| {
                    if let Some(progress) = progress {
                        let _ = app.emit("cleanup-scan-progress", progress);
                    }
                    !self.cancel_scan.load(Ordering::Acquire)
                });
                let Some(scan) = scan else {
                    return Ok(json!({"batch":null,"files":[],"notes":[],"progress":null}));
                };
                let mut current = self.scan.lock().map_err(error)?;
                let batch = current
                    .0
                    .checked_add(1)
                    .ok_or("清理批次已用尽，请重启应用。")?;
                let preview = json!({"batch":batch,"files":scan.files,"notes":scan.notes,"progress":scan.progress});
                *current = (batch, Some((Instant::now(), scan)));
                Ok(preview)
            }
            Request::CancelScan => {
                self.cancel_scan.store(true, Ordering::Release);
                Ok(json!(true))
            }
            Request::CancelClean => {
                self.cancel.store(true, Ordering::Release);
                Ok(json!(true))
            }
            Request::Clean {
                batch,
                ids,
                confirmed,
                mode,
            } => {
                if !confirmed || ids.is_empty() || ids.len() > 40_000 {
                    return Err("请确认有效的文件清单".into());
                }
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                let mut previous = self.scan.lock().map_err(error)?;
                let (started, preview) = previous.1.as_ref().ok_or("请先扫描")?;
                if batch != previous.0 || started.elapsed() > CLEANUP_PREVIEW_LIFETIME {
                    return Err("扫描结果已过期，请重新扫描".into());
                }
                let ids: HashSet<_> = ids.into_iter().collect();
                if ids.iter().any(|id| *id >= preview.files.len()) {
                    return Err("无效文件编号".into());
                }
                let (_, preview) = previous.1.take().unwrap();
                drop(previous);
                self.cancel.store(false, Ordering::Release);
                let mut results = Vec::new();
                let mut removed = 0_u64;
                let mut isolated = 0;
                for candidate in preview
                    .files
                    .into_iter()
                    .filter(|file| ids.contains(&file.id))
                {
                    if self.cancel.load(Ordering::Acquire) {
                        break;
                    }
                    let id = self
                        .storage
                        .lock()
                        .map_err(error)?
                        .audit_begin_with_size(
                            now(),
                            if mode == quarantine::Mode::Quarantine {
                                "隔离清理文件"
                            } else {
                                candidate.audit_action()
                            },
                            &candidate.path.to_string_lossy(),
                            Some(candidate.size),
                        )
                        .map_err(error)?;
                    let operation = if mode == quarantine::Mode::Quarantine {
                        self.isolate(&candidate).map(Some)
                    } else {
                        candidate.remove().map(|()| None)
                    };
                    let message = match &operation {
                        Ok(Some(id)) => format!("已隔离，恢复记录 #{id}"),
                        Ok(None) => format!("已移除 {} 字节的文件", candidate.size),
                        Err(error) => error.to_string(),
                    };
                    let status = if operation.is_ok() {
                        if mode == quarantine::Mode::Quarantine {
                            isolated += 1;
                        } else {
                            removed += candidate.size;
                        }
                        "成功"
                    } else {
                        if operation.as_ref().is_err_and(|error| {
                            matches!(
                                error.kind(),
                                std::io::ErrorKind::WouldBlock
                                    | std::io::ErrorKind::InvalidData
                                    | std::io::ErrorKind::NotFound
                            )
                        }) {
                            "跳过"
                        } else {
                            "失败"
                        }
                    };
                    let effect = operation.ok().map(|id| match id {
                        Some(id) => storage::AuditEffect::Isolated(id),
                        None => storage::AuditEffect::Removed,
                    });
                    self.storage
                        .lock()
                        .map_err(error)?
                        .audit_end(id, status, &message, effect)
                        .map_err(error)?;
                    results
                        .push(json!({"path":candidate.path, "status":status, "message":message}));
                    let _ = app.emit(
                        "cleanup-progress",
                        json!({"current":results.len(), "total":ids.len()}),
                    );
                }
                Ok(
                    json!({"skipped":ids.len() - results.len() + results.iter().filter(|result| result["status"] == "跳过").count(), "removed":removed, "isolated":isolated, "results":results}),
                )
            }
            Request::Shortcut {
                name,
                restore,
                confirmed,
            } => {
                if !confirmed || name.len() > 1024 {
                    return Err("需要有效名称与确认".into());
                }
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                self.audit_with_effect(
                    if restore {
                        "恢复启动项"
                    } else {
                        "禁用启动项"
                    },
                    &name,
                    |_| {
                        windows::move_checked_shortcut(&self.backup, &name, restore, None).map(
                            |paths| {
                                (
                                    "已验证快捷方式移动".to_owned(),
                                    Some(storage::AuditEffect::ShortcutMoved(paths)),
                                )
                            },
                        )
                    },
                )
            }
            Request::StartupRun {
                name,
                revision,
                restore,
                confirmed,
            } => {
                if !confirmed || name.len() > 4096 {
                    return Err("需要有效名称与确认".into());
                }
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                self.audit(
                    if restore {
                        "恢复启动项"
                    } else {
                        "禁用启动项"
                    },
                    &format!("HKCU Run · {name}"),
                    || startup_registry::set_disabled(&name, &revision, restore),
                )
            }
            Request::EndProcess {
                pid,
                started,
                confirmed,
            } => {
                if !confirmed {
                    return Err("需要确认结束进程".into());
                }
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                self.audit(
                    "结束用户进程",
                    &format!("PID {pid}, 创建时间 {started}"),
                    || windows::end_process(pid, started),
                )
            }
            Request::MaintenanceAccess => Ok(json!(windows::elevated()?)),
            Request::RunElevated { tool, confirmed } => {
                let (command, _) = tool
                    .administrator_command()
                    .ok_or("此工具不支持请求管理员权限")?;
                if !confirmed {
                    return Err("请确认仅为本次 Windows 操作申请管理员权限".into());
                }
                let origin = app
                    .get_webview_window("main")
                    .ok_or("找不到 CyberGame 主窗口")?;
                let owner = origin.hwnd().map_err(error)?;
                let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                let (action, target) = if tool.modifies() {
                    ("清理 DNS 缓存", "本机 DNS 客户端")
                } else {
                    ("独立管理员检查", command)
                };
                self.audit(action, target, || tool.run_elevated(owner.0))
            }
            Request::SystemInfo => {
                let monitor = self.monitor.lock().map_err(error)?;
                let sample = monitor.current.as_ref().ok_or("正在等待系统采样")?;
                Ok(json!({
                    "computer": self.host["name"],
                    "windows": self.host["os"],
                    "cpu": sample.cpu_name,
                    "cores":sample.cores,
                    "threads": sample.threads,
                    "memory_bytes":sample.total,
                }))
            }
            Request::ServiceStatus => service_status::read()
                .map(|services| json!(services))
                .map_err(|failure| format!("无法读取 Windows 服务控制管理器（{failure}）")),
            Request::NetworkDiagnostics => Ok(json!(network_diagnostics::run())),
            Request::HardwareProfile => toolbox::hardware_profile(),
            Request::CpuBenchmark => toolbox::cpu_benchmark(),
            Request::MemoryProbe { size_mb } => toolbox::memory_probe(size_mb),
            Request::StressStart {
                duration_secs,
                workers,
                confirmed,
            } => toolbox::stress_start(duration_secs, workers, confirmed, || {
                let hwnd = self.window_handle.load(Ordering::Acquire);
                hwnd != 0 && window_state(hwnd) == "visible"
            }),
            Request::StressStatus => toolbox::stress_status(),
            Request::StressStop { started_at } => toolbox::stress_stop(started_at),
            Request::Tool {
                tool,
                confirmed,
                stream,
            } => {
                if stream.as_ref().is_some_and(|id| {
                    id.is_empty()
                        || id.len() > 64
                        || !id
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                }) {
                    return Err("无效的工具输出请求编号".into());
                }
                let run = || {
                    if let Some(id) = stream.as_deref() {
                        tool.run_streamed(&|pipe, output| {
                            let _ = app.emit_to(
                                "main",
                                "tool-output",
                                json!({"id":id, "pipe":pipe, "text":output}),
                            );
                        })
                    } else {
                        tool.run()
                    }
                };
                if tool.modifies() {
                    if !confirmed {
                        return Err("请确认清除 DNS 缓存".into());
                    }
                    let _lock = self.action.try_lock().map_err(|_| "有操作正在执行")?;
                    self.audit("清理 DNS 缓存", "本机 DNS 客户端", run)
                } else {
                    let at = now();
                    let result = run();
                    if let Some(key) = tool.health_key() {
                        self.storage
                            .lock()
                            .map_err(error)?
                            .save_health(key, at, &result)
                            .map_err(error)?;
                    }
                    result.map(|result| json!(result))
                }
            }
            Request::Games => {
                let game = self.game.lock().map_err(error)?;
                let active = game.as_ref();
                Ok(json!({
                    "active":active.map(|session| session.id),
                    "active_pid":active.map(|session| session.pid),
                    "profile":active.map(|session| session.profile),
                    "sessions":self.storage.lock().map_err(error)?.games().map_err(error)?
                }))
            }
            Request::GameState => {
                let game = self.game.lock().map_err(error)?;
                let active = game.as_ref();
                Ok(json!({
                    "active":active.map(|session| session.id),
                    "active_pid":active.map(|session| session.pid),
                    "active_name":active.map(|session| &session.name),
                    "catalog_game":active.and_then(|session| session.catalog_game.as_ref()),
                    "recording_since":active.map(|session| session.started),
                    "paused":active.is_some_and(|session| session.paused),
                    "profile":active.map(|session| session.profile),
                    "latest":active.and_then(|session| session.buffer.latest.as_ref()),
                    "pending":active.map_or(0, |session| session.buffer.pending().len()),
                    "buffer_limit":storage::GAME_BUFFER_LIMIT,
                }))
            }
            Request::GameCatalog { before } => self
                .storage
                .lock()
                .map_err(error)?
                .game_catalog(before)
                .map_err(error),
            Request::GameSamples { id } => Ok(json!(
                self.storage
                    .lock()
                    .map_err(error)?
                    .game_samples(id)
                    .map_err(error)?
            )),
            Request::GameSamplePage { id, before } => self
                .storage
                .lock()
                .map_err(error)?
                .game_sample_page(id, before)
                .map_err(error),
            Request::GameProfile { pid, started } => {
                let process = self.game_process(pid, Some(started))?;
                let store = self.storage.lock().map_err(error)?;
                match process.path.as_deref().and_then(|path| path.to_str()) {
                    Some(path) => Ok(json!(store.game_profile(path).map_err(error)?)),
                    None => Ok(Value::Null),
                }
            }
            Request::SaveGameProfile {
                pid,
                started,
                profile,
            } => {
                let process = self.game_process(pid, Some(started))?;
                let path = process
                    .path
                    .as_deref()
                    .and_then(|path| path.to_str())
                    .ok_or("Windows 未提供可执行文件路径，无法保存专属配置。")?;
                self.storage
                    .lock()
                    .map_err(error)?
                    .save_game_profile(path, profile)?;
                Ok(json!(profile))
            }
            Request::GameStart {
                pid,
                started: identity,
            } => {
                // Read manifests before acquiring locks shared with the sampler.
                let mut process = self.game_process(pid, identity)?;
                let catalog_game = game_detection::identify(&mut process);
                let config = self.config.lock().map_err(error)?;
                if !config.record_games {
                    return Err("请先在设置中开启游戏会话记录".into());
                }
                if config.paused {
                    return Err("请先恢复实时监控".into());
                }
                let mut game = self.game.lock().map_err(error)?;
                if game.is_some() {
                    return Err("已有游戏会话".into());
                }
                let watched = windows::GameProcess::open(pid, process.started)
                    .map_err(|reason| format!("无法跟踪所选游戏进程：{reason}"))?;
                let started = now();
                let store = self.storage.lock().map_err(error)?;
                let profile =
                    if let Some(path) = process.path.as_deref().and_then(|path| path.to_str()) {
                        store.game_profile(path).map_err(error)?
                    } else {
                        GameProfile::default()
                    };
                let id = store
                    .game_start(started, &process.name, catalog_game.as_ref())
                    .map_err(error)?;
                *game = Some(Game {
                    id,
                    pid,
                    name: process.name,
                    catalog_game,
                    process: watched,
                    started,
                    paused: false,
                    profile,
                    sampling_period: 0,
                    last_sample: None,
                    buffer: storage::GameBuffer::default(),
                });
                Ok(json!(id))
            }
            Request::GameStop => {
                if self.finish_game()? {
                    Ok(json!(true))
                } else {
                    Err("没有正在记录的会话".into())
                }
            }
        }
    }

    fn game_process(&self, pid: u32, identity: Option<u64>) -> Result<monitor::Process, String> {
        let mut process = self
            .monitor
            .lock()
            .map_err(error)?
            .processes()
            .into_iter()
            .find(|entry| {
                entry.pid == pid && identity.is_none_or(|started| entry.started == started)
            })
            .ok_or("所选进程已退出或已重新启动，请刷新进程列表")?;
        if process.path.is_none() {
            process.path = windows::process_image(pid, process.started);
        }
        Ok(process)
    }

    fn finish_game(&self) -> Result<bool, String> {
        let mut game = self.game.lock().map_err(error)?;
        self.finish_game_locked(&mut game)
    }

    fn finish_game_locked(&self, game: &mut Option<Game>) -> Result<bool, String> {
        let Some(session) = game.as_ref() else {
            return Ok(false);
        };
        self.storage
            .lock()
            .map_err(error)?
            .game_end(session.id, now(), session.buffer.pending())
            .map_err(error)?;
        game.take();
        Ok(true)
    }

    fn audit(
        &self,
        action: &str,
        target: &str,
        operation: impl FnOnce() -> Result<String, String>,
    ) -> ResultValue {
        self.audit_with_effect(action, target, |_| operation().map(|detail| (detail, None)))
    }

    fn export_history(&self) -> ResultValue {
        use windows_sys::Win32::{Foundation::GENERIC_WRITE, Storage::FileSystem::DELETE};
        let _export = self
            .history_export
            .try_lock()
            .map_err(|_| "已有历史导出正在运行")?;
        let _guards = cleaner::root_handle(&self.data_dir).map_err(error)?;
        let destination = self.data_dir.join(format!(
            "CyberGame-history-{}-{}.json",
            now(),
            std::process::id()
        ));
        let partial = destination.with_extension("partial");
        let file = OpenOptions::new()
            .write(true)
            .access_mode(GENERIC_WRITE | DELETE)
            .create_new(true)
            .share_mode(0)
            .open(partial)
            .map_err(error)?;
        let mut writer = BufWriter::new(file);
        let result = (|| -> Result<(), Box<dyn std::error::Error>> {
            Store::export_history(&self.data_dir.join("nexus.sqlite"), &mut writer)?;
            writer.flush()?;
            writer.get_ref().sync_all()?;
            windows::rename_open_file(writer.get_ref(), &destination)?;
            Ok(())
        })();
        if let Err(failure) = result {
            let _ = cleaner::delete_open_file(writer.get_ref());
            return Err(format!("无法导出历史（{failure}）"));
        }
        Ok(json!(destination.to_string_lossy()))
    }

    fn audit_with_effect(
        &self,
        action: &str,
        target: &str,
        operation: impl FnOnce(i64) -> Result<(String, Option<storage::AuditEffect>), String>,
    ) -> ResultValue {
        let id = self
            .storage
            .lock()
            .map_err(error)?
            .audit_begin(now(), action, target)
            .map_err(error)?;
        let (result, effect) = match operation(id) {
            Ok((detail, effect)) => (Ok(detail), effect),
            Err(detail) => (Err(detail), None),
        };
        let status = if result.is_ok() { "成功" } else { "失败" };
        let detail = match &result {
            Ok(text) | Err(text) => text,
        };
        self.storage
            .lock()
            .map_err(error)?
            .audit_end(id, status, detail, effect)
            .map_err(error)?;
        result.map(|text| json!(text))
    }
}

#[tauri::command]
async fn nexus(app: tauri::AppHandle, request: Request) -> Response {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || state.dispatch(&app, request))
        .await
        .map_err(error)
        .and_then(|result| result);
    match result {
        Ok(data) => Response {
            success: true,
            data: Some(data),
            error: None,
            timestamp: now(),
        },
        Err(message) => Response {
            success: false,
            data: None,
            error: Some(Failure {
                code: "operation_failed",
                message,
            }),
            timestamp: now(),
        },
    }
}

fn window_state(hwnd: isize) -> &'static str {
    use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindowVisible};
    let hwnd = hwnd as *mut core::ffi::c_void;
    if unsafe { IsWindowVisible(hwnd) } == 0 {
        "hidden"
    } else if unsafe { IsIconic(hwnd) } != 0 {
        "minimized"
    } else {
        "visible"
    }
}

fn sample_loop(
    state: Arc<AppState>,
    window: tauri::WebviewWindow,
    mut sensors: game_sensors::Collector,
) {
    let mut record_at = None::<Instant>;
    let mut retention_checked_at = None::<Instant>;
    let mut was_sampling = false;
    let mut interval = 0;
    let mut next_round = Instant::now();
    let mut observed = None;
    let mut next_observation = Instant::now();
    loop {
        let settings = state.config.lock().expect("settings mutex");
        let hwnd = state.window_handle.load(Ordering::Acquire);
        if hwnd == 0 {
            break;
        }
        let visibility = window_state(hwnd);
        let active = visibility == "visible";
        if state.window_active.swap(active, Ordering::AcqRel) != active {
            drop(settings);
            if !active {
                toolbox::stop_on_window_hide();
            }
            // Serialize visibility notifications with WebView teardown. A queued
            // event can outlive the window or a subsequent minimize/restore.
            let target = window.clone();
            let current = state.clone();
            let _ = window.app_handle().run_on_main_thread(move || {
                if current.window_handle.load(Ordering::Acquire) == hwnd
                    && current.window_active.load(Ordering::Acquire) == active
                {
                    let _ = target.emit("monitor-window-active", active);
                }
            });
            continue;
        }
        let sampling = !settings.paused && (settings.background || active);
        let round = Instant::now();
        // Save only transitions and a coarse timestamp during monitoring. Do not
        // write a heartbeat while paused, or hold the settings lock during I/O.
        let observation = (visibility, sampling);
        if let Some(id) = state.run_id
            && (observed != Some(observation) || (sampling && round >= next_observation))
        {
            drop(settings);
            observed = Some(observation);
            next_observation = round + Duration::from_secs(60);
            if let Ok(store) = state.storage.lock()
                && let Err(failure) = store.observe_run(id, now(), visibility, sampling)
            {
                eprintln!("Could not update run status: {failure}");
            }
            continue;
        }
        if sampling == was_sampling
            && settings.interval == interval
            && round < next_round
            // A rapid pause and resume can finish before the worker wakes.
            && !(sampling && state.monitor.lock().expect("monitor mutex").warming_up())
        {
            // Window events and settings wake the worker without creating extra
            // samples. Recheck native visibility if the shell omitted an event.
            let wait = (next_round - round).min(Duration::from_millis(500));
            drop(state.sampling_changed.wait_timeout(settings, wait));
            continue;
        }
        let config = settings.clone();
        interval = config.interval;
        let mut sleep_ms = if sampling { config.interval } else { 500 };
        // Take the monitor in the same order as SaveSettings. A completed pause
        // must never be followed by a sample based on an older settings copy.
        let monitor = sampling.then(|| state.monitor.lock().expect("monitor mutex"));
        drop(settings);
        let sample = monitor.map(|mut monitor| monitor.sample(now()));
        if retention_checked_at.is_none_or(|at| at.elapsed().as_secs() >= 3600) {
            retention_checked_at = Some(Instant::now());
            let mut store = state.storage.lock().expect("storage mutex");
            let mut warnings = Vec::new();
            if config.audit_retention != 0
                && let Err(error) = store.prune_expired_audit(now())
            {
                warnings.push(format!("无法清理过期的操作日志（{error}）"));
            }
            if let Err(error) = store.prune_expired_games(now()) {
                warnings.push(format!("无法清理过期的游戏记录（{error}）"));
            }
            *state
                .retention_warning
                .lock()
                .expect("retention warning mutex") =
                (!warnings.is_empty()).then(|| warnings.join("。"));
        }
        let mut game = state.game.lock().expect("game mutex");
        let game_exited = game
            .as_ref()
            .is_some_and(|session| session.process.exited());
        let close_error = game_exited
            .then(|| state.finish_game_locked(&mut game))
            .and_then(Result::err);
        if !sampling
            && was_sampling
            && let Some(session) = game.as_mut()
        {
            session.interrupt_sampling();
        }
        if let Some(sample) = sample {
            if sample.cpu.is_none() {
                // The first refresh establishes counters. Complete the pair before
                // switching to the user's regular refresh interval.
                sleep_ms = sleep_ms.min(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL.as_millis() as u64);
            }
            let active_game = game
                .as_mut()
                .filter(|game| !game_exited && !game.paused && sample.at >= game.started);
            let period = active_game
                .as_ref()
                .map(|game| (game.id, game.sampling_period));
            let (sensor, cpu_sensor) = if period.is_some() || config.notify_temperature {
                sensors.poll(period, sample.at)
            } else {
                (None, None)
            };
            let temperature = sensor
                .filter(|_| config.notify_temperature)
                .and_then(|reading| {
                    Some(notifications::Temperature::new(
                        reading.at,
                        reading.values.gpu_temperature?,
                        reading.values.temperature_device.as_deref()?,
                    ))
                });
            state
                .notices
                .lock()
                .expect("notifications mutex")
                .observe(&sample, temperature);
            if let Some(game) = active_game.as_ref() {
                sleep_ms = sleep_ms.min(game.profile.interval * 1000);
            }
            let checkpoint_due = active_game.as_ref().is_some_and(|game| {
                game.last_sample
                    .is_none_or(|at| at.elapsed().as_secs() >= game.profile.interval)
            });
            let history_due = record_at.is_none_or(|t| t.elapsed().as_secs() >= 10);
            if sample.total > 0 && (history_due || checkpoint_due) {
                let memory = sample.used as f64 * 100.0 / sample.total as f64;
                let mut store = state.storage.lock().expect("storage mutex");
                if history_due {
                    record_at = Some(Instant::now());
                    let result = store.sample(sample.at, sample.cpu, memory);
                    *state.storage_warning.lock().expect("storage warning mutex") =
                        result.err().map(error);
                }
                if let Some(game) = active_game.filter(|_| checkpoint_due) {
                    game.last_sample = Some(Instant::now());
                    let (process_cpu, working_set) = game.process.sample(sample.threads);
                    let point = json!({
                        "at":sample.at, "cpu":sample.cpu, "memory":memory,
                        "process_cpu":process_cpu, "working_set":working_set,
                        "sensor_at":sensor.map(|reading| reading.at),
                        "cpu_sensor":cpu_sensor,
                        "gpu_load":sensor.and_then(|reading| reading.values.gpu_load),
                        "gpu_temperature":sensor.and_then(|reading| reading.values.gpu_temperature),
                        "temperature_device":sensor.and_then(|reading| reading.values.temperature_device.as_deref()),
                    });
                    game.buffer.checkpoint(&mut store, game.id, point);
                }
            }
        }
        drop(game);
        if let Some(error) = close_error {
            *state.storage_warning.lock().expect("storage warning mutex") = Some(error);
        }
        if !sampling && was_sampling {
            state.monitor.lock().expect("monitor mutex").pause();
            state.notices.lock().expect("notifications mutex").pause();
        }
        was_sampling = sampling;
        let earliest = Instant::now() + Duration::from_millis(16);
        next_round = (round + Duration::from_millis(sleep_ms)).max(earliest);
    }
}

#[derive(Debug)]
enum ProfileOpenError {
    InUse(PathBuf),
    Unavailable(String),
}

impl fmt::Display for ProfileOpenError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InUse(path) => write!(
                formatter,
                "另一 CyberGame 实例正在使用此数据目录。请关闭该实例后重试。\n{}",
                path.display()
            ),
            Self::Unavailable(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for ProfileOpenError {}

fn lock_profile(data: &Path) -> Result<File, ProfileOpenError> {
    use windows_sys::Win32::{
        Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION},
        Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT},
    };
    let path = data.join("profile.lock");
    let unavailable = |e| {
        ProfileOpenError::Unavailable(format!("无法锁定应用数据目录 {}（{e}）", data.display()))
    };
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)
        .map_err(|e| match e.raw_os_error().map(|code| code as u32) {
            Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION) => {
                ProfileOpenError::InUse(data.into())
            }
            _ => unavailable(e),
        })?;
    let metadata = lock.metadata().map_err(unavailable)?;
    if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(ProfileOpenError::Unavailable(format!(
            "应用数据目录的锁文件无效：{}",
            path.display()
        )));
    }
    Ok(lock)
}

#[cfg(test)]
#[test]
fn profile_lock_can_be_reacquired_after_release() {
    let directory = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!(
            "CyberGame-profile-lock-{}-{}",
            std::process::id(),
            now()
        ));
    fs::create_dir(&directory).unwrap();
    let first = lock_profile(&directory).unwrap();
    assert!(matches!(
        lock_profile(&directory),
        Err(ProfileOpenError::InUse(path)) if path == directory
    ));
    drop(first);
    drop(lock_profile(&directory).unwrap());
    fs::remove_file(directory.join("profile.lock")).unwrap();
    fs::remove_dir(directory).unwrap();
}

fn prepare_store(data: &Path) -> Result<(PathBuf, Store, File), ProfileOpenError> {
    let directory_error = |e| {
        ProfileOpenError::Unavailable(format!("无法创建应用数据目录 {}（{e}）", data.display()))
    };
    fs::create_dir_all(data).map_err(directory_error)?;
    let lock = lock_profile(data)?;
    let backup = data.join("disabled-startup");
    fs::create_dir_all(&backup).map_err(directory_error)?;
    let mut store = Store::open(&data.join("nexus.sqlite")).map_err(|e| {
        ProfileOpenError::Unavailable(format!(
            "无法在 {} 打开 SQLite 数据库（{e}）",
            data.display()
        ))
    })?;
    if let Err(failure) = quarantine::reconcile_restores(&mut store, &data.join("quarantine")) {
        eprintln!("CyberGame 无法核对待恢复记录：{failure}");
    }
    Ok((backup, store, lock))
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let first = args.next();
    let use_default = first.is_none();
    let mut data = match first {
        None => app.path().app_local_data_dir()?,
        Some(flag) if flag == "--data-dir" => {
            let path = PathBuf::from(args.next().ok_or("--data-dir 需要一个绝对目录路径。")?);
            if !path.is_absolute() || args.next().is_some() {
                return Err("--data-dir 需要且仅接受一个绝对目录路径。".into());
            }
            path
        }
        Some(_) => return Err("无法识别启动参数。".into()),
    };
    let (backup, mut store, lock) = match prepare_store(&data) {
        Ok(opened) => opened,
        Err(ProfileOpenError::Unavailable(failure)) if use_default => {
            let exe = std::env::current_exe()?;
            let portable = exe.parent().ok_or("无法识别程序目录。")?.join("data");
            if portable == data {
                return Err(failure.into());
            }
            let message = format!(
                "{failure}\n\n是否使用程序旁的 data 目录继续启动？\n{}\n\n此目录的设置和历史单独保存。",
                portable.display()
            );
            if !desktop::confirm_startup_data(&message) {
                eprintln!("CyberGame: {failure}");
                std::process::exit(1);
            }
            data = portable;
            prepare_store(&data)?
        }
        Err(failure) => return Err(failure.into()),
    };
    let run_id = store
        .begin_run(now())
        .inspect_err(|failure| eprintln!("Could not start run history: {failure}"))
        .ok();
    let config = store.settings();
    let background = desktop::startup_background(config.active_theme(), config.appearance.skin);
    let host = json!({
        "name":sysinfo::System::host_name(),
        "os":sysinfo::System::long_os_version(),
        "system_drive":windows::system_drive(),
        "version":env!("CARGO_PKG_VERSION")
    });
    let state = Arc::new(AppState {
        config: Mutex::new(config),
        sampling_changed: Condvar::new(),
        monitor: Mutex::new(monitor::Monitor::new()),
        storage: Mutex::new(store),
        run_id,
        _profile_lock: lock,
        window_active: AtomicBool::new(true),
        window_handle: AtomicIsize::new(0),
        scan: Mutex::new((0, None)),
        diagnostic_runs: diagnostics::progress::Coordinator::default(),
        optimization: Mutex::new((0, None)),
        active_optimization: Mutex::new(None),
        suppressed: Mutex::new(Vec::new()),
        boost_power: Mutex::new(None),
        action: Mutex::new(()),
        cancel: AtomicBool::new(false),
        cancel_scan: AtomicBool::new(false),
        data_dir: data.clone(),
        backup,
        quarantine: data.join("quarantine"),
        host,
        game: Mutex::new(None),
        notices: Mutex::new(notifications::Tracker::default()),
        recycle_preview: Mutex::new((0, None)),
        game_retention_preview: Mutex::new((0, None)),
        retention_warning: Mutex::new(None),
        storage_warning: Mutex::new(None),
        history_export: Mutex::new(()),
    });
    state.restore_journal();
    state.load_boost_state();
    app.manage(state.clone());
    let window = &app.config().app.windows[0];
    let window = tauri::WebviewWindowBuilder::from_config(app.handle(), window)?
        .background_color(background)
        .data_directory(data.join("webview"))
        .build()
        .map_err(|e| format!("Cannot create the Windows WebView2 window: {e:?}"))?;
    state
        .window_handle
        .store(window.hwnd().map_err(error)?.0 as isize, Ordering::Release);
    if let Err(error) = desktop::setup_tray(app) {
        eprintln!("Could not initialize the Windows notification area: {error}");
    }
    let events_window = window.clone();
    let events_state = state.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            events_state.window_handle.store(0, Ordering::Release);
            toolbox::stop_on_window_hide();
            events_state.sampling_changed.notify_one();
            return;
        }
        let config = events_state.config.lock().expect("settings mutex").clone();
        desktop::handle_window(&events_window, event, &config);
        if matches!(
            event,
            tauri::WindowEvent::Resized(_)
                | tauri::WindowEvent::Focused(_)
                | tauri::WindowEvent::CloseRequested { .. }
        ) {
            let hwnd = events_state.window_handle.load(Ordering::Acquire);
            if hwnd == 0 || window_state(hwnd) != "visible" {
                toolbox::stop_on_window_hide();
            }
            events_state.sampling_changed.notify_one();
        }
    });
    let sensors = game_sensors::worker()?;
    std::thread::Builder::new()
        .name("nexus-monitor".into())
        .spawn(move || sample_loop(state, window, sensors))?;
    Ok(())
}

pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            if let Err(error) = setup_app(app) {
                let explanation = format!("CyberGame 无法启动。\n\n{error}");
                eprintln!("{explanation}");
                desktop::show_startup_error(&explanation);
                std::process::exit(1);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![nexus])
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            let explanation = format!("CyberGame 无法初始化。\n\n{error}");
            eprintln!("{explanation}");
            desktop::show_startup_error(&explanation);
            std::process::exit(1);
        }
    };
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let state = app.state::<Arc<AppState>>();
            state.mark_exit(false);
            if let Err(error) = state.finish_game() {
                eprintln!("Could not finish the game session: {error}");
            }
            state.restore_suppressed_on_exit();
            state.mark_exit(true);
        }
    });
}
