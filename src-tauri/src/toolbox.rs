//! Local read-only CIM inventory, microbenchmarks and bounded CPU load.

use serde::Serialize;
use serde_json::{Value, json};
use std::{
    cmp::min,
    hint::black_box,
    os::windows::process::CommandExt,
    process::Command,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const HARDWARE_PROFILE_SCRIPT: &str = include_str!("hardware-profile.ps1");

fn logical_threads() -> usize {
    thread::available_parallelism()
        .map(usize::from)
        .unwrap_or(1)
        .clamp(1, 64)
}

fn milliseconds(duration: Duration) -> f64 {
    (duration.as_secs_f64() * 1000.0 * 100.0).round() / 100.0
}

/// Read the CPU / board / firmware / OS / memory modules / adapters / monitors /
/// battery identity through CIM. The PowerShell script is embedded in the
/// executable, never reads a user-supplied path, and does not return serials.
pub fn hardware_profile() -> Result<Value, String> {
    static INVENTORY: Mutex<()> = Mutex::new(());
    let _guard = INVENTORY
        .try_lock()
        .map_err(|_| "硬件档案正在读取，请稍后刷新")?;
    let system = crate::windows::system_directory()?;
    let mut command = Command::new(system.join(r"WindowsPowerShell\v1.0\powershell.exe"));
    command.current_dir(system);
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            HARDWARE_PROFILE_SCRIPT,
        ])
        .creation_flags(0x08000000);
    let output = command
        .output()
        .map_err(|error| format!("无法启动 Windows PowerShell 读取硬件档案（{error}）"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail: String = stderr.trim().chars().take(360).collect();
        return Err(if detail.is_empty() {
            format!("读取硬件档案失败：PowerShell 退出状态 {}", output.status)
        } else {
            format!("读取硬件档案失败：{detail}")
        });
    }
    let start = stdout.find('{').ok_or("Windows 未返回可解析的硬件档案")?;
    let value: Value = serde_json::from_str(&stdout[start..])
        .map_err(|error| format!("无法解析 Windows 返回的硬件档案（{error}）"))?;
    Ok(value)
}

// ---------------------------------------------------------------------------
// CPU micro benchmark (Super PI / wPrime-style quick reference, not a claim of
// equivalence with professional benchmark suites).
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct CpuBenchmark {
    iterations: u64,
    threads: usize,
    single_ms: f64,
    multi_ms: f64,
    single_mops: f64,
    multi_mops: f64,
    scaling: f64,
}

fn cpu_work(iterations: u64) -> u64 {
    let mut x = 0x9E37_79B9_7F4A_7C15u64;
    let mut acc = 0u64;
    for index in 0..iterations {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        acc = acc.wrapping_add(x ^ index);
    }
    black_box(acc);
    x
}

fn cpu_bench_run(iterations: u64, threads: usize) -> Duration {
    let start = Instant::now();
    thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(move || {
                cpu_work(iterations);
            });
        }
    });
    start.elapsed()
}

/// A short deterministic integer workload. Calibrates to roughly 120 ms on one
/// thread, then measures one thread and all logical CPUs with identical work.
pub fn cpu_benchmark() -> Result<Value, String> {
    static CPU_BENCH: Mutex<()> = Mutex::new(());
    let _guard = CPU_BENCH.try_lock().map_err(|_| "CPU 微基准正在运行")?;
    let threads = logical_threads();
    let mut iterations = 10_000_000u64;
    loop {
        let elapsed = cpu_bench_run(iterations, 1);
        if elapsed >= Duration::from_millis(120) || iterations >= 2_000_000_000 {
            break;
        }
        iterations = iterations.saturating_mul(2);
    }
    let single = cpu_bench_run(iterations, 1);
    let multi = cpu_bench_run(iterations, threads);
    if single.is_zero() || multi.is_zero() {
        return Err("CPU 微基准耗时过短，无法给出可靠结果".into());
    }
    let single_mops = iterations as f64 / single.as_secs_f64() / 1_000_000.0;
    let multi_mops = iterations as f64 * threads as f64 / multi.as_secs_f64() / 1_000_000.0;
    let scaling = if single_mops > 0.0 {
        multi_mops / single_mops
    } else {
        0.0
    };
    Ok(json!(CpuBenchmark {
        iterations,
        threads,
        single_ms: milliseconds(single),
        multi_ms: milliseconds(multi),
        single_mops: (single_mops * 10.0).round() / 10.0,
        multi_mops: (multi_mops * 10.0).round() / 10.0,
        scaling: (scaling * 100.0).round() / 100.0,
    }))
}

// ---------------------------------------------------------------------------
// Quick memory pattern check + sequential copy bandwidth.
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct MemoryProbe {
    size_mb: u64,
    passes: u32,
    errors: u64,
    passed: bool,
    test_ms: f64,
    copy_ms: f64,
    bandwidth_gbs: f64,
}

fn memory_buffer(words: usize, value: u64) -> Result<Vec<u64>, String> {
    let mut buffer = Vec::new();
    buffer
        .try_reserve_exact(words)
        .map_err(|_| "可用内存不足，请降低测试容量")?;
    buffer.resize(words, value);
    Ok(buffer)
}

pub fn memory_probe(size_mb: u64) -> Result<Value, String> {
    if !(32..=512).contains(&size_mb) {
        return Err("内存自检容量须在 32–512 MiB 之间".into());
    }
    let bytes = (size_mb as usize)
        .checked_mul(1024 * 1024)
        .ok_or("内存自检容量过大")?;
    let words = bytes / 8;
    static MEMORY: Mutex<()> = Mutex::new(());
    let _guard = MEMORY.try_lock().map_err(|_| "内存自检正在运行")?;
    let mut buffer = memory_buffer(words, 0)?;
    let mut errors = 0u64;
    let start = Instant::now();
    let patterns = [
        0x5555_5555_5555_5555u64,
        0xAAAA_AAAA_AAAA_AAAAu64,
        0xFFFF_0000_FFFF_0000u64,
    ];
    for pattern in patterns {
        for chunk in buffer.chunks_mut(65_536) {
            chunk.fill(pattern);
        }
        black_box(&buffer);
        for &word in &buffer {
            errors += u64::from(word != pattern);
        }
    }
    // Address-dependent pattern: catches stuck address lines that a repeated
    // byte pattern cannot distinguish.
    for (index, word) in buffer.iter_mut().enumerate() {
        *word = (index as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xA5A5_A5A5_A5A5_A5A5;
    }
    black_box(&buffer);
    for (index, &word) in buffer.iter().enumerate() {
        let expected = (index as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xA5A5_A5A5_A5A5_A5A5;
        errors += u64::from(word != expected);
    }
    let test = start.elapsed();
    drop(buffer);

    // Copy bandwidth uses its own 64 MiB pair (read + write = 128 MiB per copy).
    let bandwidth_bytes = 64 * 1024 * 1024usize;
    let bandwidth_words = bandwidth_bytes / 8;
    let source = memory_buffer(bandwidth_words, 0xA5A5_5A5A_5A5A_A5A5)?;
    let mut destination = memory_buffer(bandwidth_words, 0)?;
    let mut best = Duration::MAX;
    for _ in 0..3 {
        let copy_start = Instant::now();
        destination.copy_from_slice(&source);
        black_box(&destination);
        best = min(best, copy_start.elapsed());
    }
    let copy_ms = milliseconds(best);
    let bandwidth_gbs = if best.is_zero() {
        0.0
    } else {
        2.0 * bandwidth_bytes as f64 / best.as_secs_f64() / 1_000_000_000.0
    };
    let passed = errors == 0;
    Ok(json!(MemoryProbe {
        size_mb,
        passes: 4,
        errors,
        passed,
        test_ms: milliseconds(test),
        copy_ms,
        bandwidth_gbs: (bandwidth_gbs * 10.0).round() / 10.0,
    }))
}

// ---------------------------------------------------------------------------
// Bounded CPU stress test (a lightweight in-process alternative to a "烤机").
// ---------------------------------------------------------------------------

struct StressRun {
    stop: Arc<AtomicBool>,
    started: Instant,
    stopped_after: Option<Duration>,
    started_at: u64,
    duration_ms: u64,
    workers: usize,
}

impl StressRun {
    fn request_stop(&mut self) {
        let elapsed = self.started.elapsed();
        if self.stopped_after.is_none() && elapsed < Duration::from_millis(self.duration_ms) {
            self.stopped_after = Some(elapsed);
            self.stop.store(true, Ordering::Relaxed);
        }
    }
}

#[derive(Serialize)]
struct StressStatus {
    running: bool,
    started_at: u64,
    duration_ms: u64,
    workers: usize,
    logical_cpus: usize,
    elapsed_ms: u64,
    remaining_ms: u64,
    stop_requested: bool,
}

fn stress_slot() -> &'static Mutex<Option<StressRun>> {
    static SLOT: OnceLock<Mutex<Option<StressRun>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn stress_status_of(run: Option<&StressRun>, logical_cpus: usize) -> StressStatus {
    let Some(run) = run else {
        return StressStatus {
            running: false,
            started_at: 0,
            duration_ms: 0,
            workers: 0,
            logical_cpus,
            elapsed_ms: 0,
            remaining_ms: 0,
            stop_requested: false,
        };
    };
    let elapsed_ms = run
        .stopped_after
        .unwrap_or_else(|| run.started.elapsed())
        .as_millis() as u64;
    let stop_requested = run.stop.load(Ordering::Relaxed);
    let running = !stop_requested && elapsed_ms < run.duration_ms;
    StressStatus {
        running,
        started_at: run.started_at,
        duration_ms: run.duration_ms,
        workers: run.workers,
        logical_cpus,
        elapsed_ms: min(elapsed_ms, run.duration_ms),
        remaining_ms: if running {
            run.duration_ms.saturating_sub(elapsed_ms)
        } else {
            0
        },
        stop_requested,
    }
}

pub fn stress_status() -> Result<Value, String> {
    let logical_cpus = logical_threads();
    let guard = stress_slot().lock().map_err(|_| "无法读取 CPU 压测状态")?;
    Ok(json!(stress_status_of(guard.as_ref(), logical_cpus)))
}

pub fn stress_stop(started_at: u64) -> Result<Value, String> {
    let logical_cpus = logical_threads();
    let mut guard = stress_slot().lock().map_err(|_| "无法停止 CPU 压测")?;
    if let Some(run) = guard.as_mut().filter(|run| run.started_at == started_at) {
        run.request_stop();
    }
    Ok(json!(stress_status_of(guard.as_ref(), logical_cpus)))
}

// A minimized WebView may suspend before React can send its cleanup request.
pub fn stop_on_window_hide() {
    let mut guard = stress_slot().lock().unwrap_or_else(|err| err.into_inner());
    if let Some(run) = guard.as_mut() {
        run.request_stop();
    }
}

pub fn stress_start(
    duration_secs: u64,
    workers: Option<usize>,
    confirmed: bool,
    window_visible: impl FnOnce() -> bool,
) -> Result<Value, String> {
    if !confirmed {
        return Err("请先确认了解 CPU 压测会升高温度与功耗".into());
    }
    if !(5..=300).contains(&duration_secs) {
        return Err("CPU 压测时长须在 5–300 秒之间".into());
    }
    let logical_cpus = logical_threads();
    let workers = workers.unwrap_or(logical_cpus).clamp(1, logical_cpus);
    let duration_ms = duration_secs.checked_mul(1000).ok_or("压测时长无效")?;
    let mut guard = stress_slot().lock().map_err(|_| "无法开始 CPU 压测")?;
    // Check under the same lock as stop_on_window_hide so a queued start
    // cannot outlive the window that confirmed it.
    if !window_visible() {
        return Err("请先还原 CyberGame 窗口，再开始 CPU 压测".into());
    }
    if let Some(previous) = guard.as_ref() {
        let elapsed = previous.started.elapsed().as_millis() as u64;
        if !previous.stop.load(Ordering::Relaxed) && elapsed < previous.duration_ms {
            return Err("已有 CPU 压测正在运行，请先停止或等待它结束".into());
        }
        previous.stop.store(true, Ordering::Relaxed);
    }
    let stop = Arc::new(AtomicBool::new(false));
    let started = Instant::now();
    let duration = Duration::from_millis(duration_ms);
    for worker in 0..workers {
        let worker_stop = stop.clone();
        let spawn = thread::Builder::new()
            .name(format!("cybergame-stress-{worker}"))
            .spawn(move || {
                let deadline = started + duration;
                let mut x =
                    0x9E37_79B9_7F4A_7C15u64 ^ (worker as u64).wrapping_mul(0xD1B5_4A32_D192_ED03);
                while !worker_stop.load(Ordering::Relaxed) {
                    let now = Instant::now();
                    if now >= deadline {
                        break;
                    }
                    // Check the stop flag and clock at most every ~4096 mix
                    // iterations so the UI "stop" control stays responsive.
                    let slice_end = min(deadline, now + Duration::from_millis(12));
                    let mut acc = 0u64;
                    while !worker_stop.load(Ordering::Relaxed) && Instant::now() < slice_end {
                        for _ in 0..4096 {
                            x ^= x << 13;
                            x ^= x >> 7;
                            x ^= x << 17;
                            acc = acc.wrapping_add(x);
                        }
                    }
                    black_box(acc);
                }
            });
        if let Err(error) = spawn {
            stop.store(true, Ordering::Relaxed);
            return Err(format!("无法创建压测线程（{error}）"));
        }
    }
    *guard = Some(StressRun {
        stop,
        started,
        stopped_after: None,
        started_at: crate::now().max(guard.as_ref().map_or(0, |run| run.started_at + 1)),
        duration_ms,
        workers,
    });
    Ok(json!(stress_status_of(guard.as_ref(), logical_cpus)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_work_is_deterministic() {
        assert_eq!(cpu_work(1_000), cpu_work(1_000));
        assert_ne!(cpu_work(1_000), cpu_work(1_001));
    }

    #[test]
    fn cpu_benchmark_returns_positive_results() {
        let value = cpu_benchmark().unwrap();
        assert!(value["threads"].as_u64().unwrap() >= 1);
        assert!(value["single_mops"].as_f64().unwrap() > 0.0);
        assert!(value["multi_mops"].as_f64().unwrap() > 0.0);
        assert!(value["iterations"].as_u64().unwrap() >= 10_000_000);
    }

    #[test]
    fn memory_probe_validates_bounds() {
        assert!(memory_probe(0).is_err());
        assert!(memory_probe(31).is_err());
        assert!(memory_probe(513).is_err());
        assert!(memory_probe(u64::MAX).is_err());
    }

    #[test]
    fn memory_probe_passes_and_reports_bandwidth() {
        let value = memory_probe(32).unwrap();
        assert_eq!(value["passed"], json!(true));
        assert_eq!(value["errors"], json!(0));
        assert_eq!(value["size_mb"], json!(32));
        assert!(value["bandwidth_gbs"].as_f64().unwrap() > 0.0);
    }

    #[test]
    fn stress_requires_confirmation_and_sane_duration() {
        assert!(stress_start(30, Some(1), false, || true).is_err());
        assert!(stress_start(1, Some(1), true, || true).is_err());
        assert!(stress_start(301, Some(1), true, || true).is_err());
        assert!(stress_start(5, Some(1), true, || false).is_err());
        let started = stress_start(5, Some(0), true, || true).unwrap();
        let id = started["started_at"].as_u64().unwrap();
        assert_eq!(started["workers"], 1);
        assert!(stress_start(5, Some(1), true, || true).is_err());
        assert_eq!(stress_stop(id - 1).unwrap()["running"], true);
        stress_stop(id).unwrap();
        // Clamping workers means a caller can never request zero workers.
        let status = stress_status().unwrap();
        assert_eq!(status["running"], json!(false));
        let next = stress_start(5, Some(1), true, || true).unwrap();
        assert_ne!(next["started_at"], id);
        assert_eq!(stress_stop(id).unwrap()["running"], true);
        stop_on_window_hide();
        let stopped = stress_status().unwrap();
        assert_eq!(stopped["running"], false);
        assert_eq!(stopped["stop_requested"], true);
        assert_eq!(stopped["remaining_ms"], 0);
        thread::sleep(Duration::from_millis(10));
        stop_on_window_hide();
        assert_eq!(stress_status().unwrap(), stopped);
    }

    #[test]
    fn a_late_window_event_does_not_turn_completion_into_cancellation() {
        let mut run = StressRun {
            stop: Arc::new(AtomicBool::new(false)),
            started: Instant::now(),
            stopped_after: None,
            started_at: 1,
            duration_ms: 1,
            workers: 1,
        };
        thread::sleep(Duration::from_millis(2));
        run.request_stop();
        let status = stress_status_of(Some(&run), 1);
        assert!(!status.running && !status.stop_requested);
        assert_eq!(status.elapsed_ms, 1);
        assert_eq!(status.remaining_ms, 0);
    }
}
