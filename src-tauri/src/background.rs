use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::Threading::{
        GetPriorityClass, GetProcessInformation, IDLE_PRIORITY_CLASS, OpenProcess,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, ProcessPowerThrottling,
        SetPriorityClass, SetProcessInformation,
    },
};

const JOURNAL: &str = "background-suppression.json";

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CloseHandle(self.0) };
        }
    }
}

/// One background program that was lowered to idle priority so the rest of the
/// system can use the CPU. The original priority class (and EcoQoS masks when
/// available) are kept so the change can be undone.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Suppressed {
    pub pid: u32,
    pub started: u64,
    pub name: String,
    path: PathBuf,
    pub priority: u32,
    pub throttling: Option<(u32, u32)>,
}

fn last_error() -> String {
    std::io::Error::last_os_error().to_string()
}

fn open(pid: u32, started: u64) -> Result<Handle, String> {
    if pid <= 4 || started == 0 {
        return Err("进程身份不可用".into());
    }
    let raw = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_INFORMATION,
            0,
            pid,
        )
    };
    if raw.is_null() {
        return Err(last_error());
    }
    let handle = Handle(raw);
    let mut critical = 0;
    if unsafe { windows_sys::Win32::System::Threading::IsProcessCritical(handle.0, &mut critical) }
        == 0
        || critical != 0
    {
        return Err("无法排除关键进程".into());
    }
    if crate::windows::process_started(handle.0)? != started {
        return Err("进程已变化，请重新扫描".into());
    }
    Ok(handle)
}

fn verify_name(handle: &Handle, name: &str) -> Result<PathBuf, String> {
    let path = crate::windows::process_image_path(handle.0)?;
    let file = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !file.eq_ignore_ascii_case(name) {
        return Err("进程已变化，请重新扫描".into());
    }
    Ok(path)
}

fn throttling(handle: HANDLE) -> Option<(u32, u32)> {
    let mut state = PROCESS_POWER_THROTTLING_STATE {
        Version: 1,
        ControlMask: 0,
        StateMask: 0,
    };
    let size = std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32;
    let ok = unsafe {
        GetProcessInformation(
            handle,
            ProcessPowerThrottling,
            (&mut state as *mut PROCESS_POWER_THROTTLING_STATE).cast(),
            size,
        )
    };
    (ok != 0).then_some((state.ControlMask, state.StateMask))
}

fn set_throttling(handle: HANDLE, control: u32, state: u32) -> bool {
    let value = PROCESS_POWER_THROTTLING_STATE {
        Version: 1,
        ControlMask: control,
        StateMask: state,
    };
    let ok = unsafe {
        SetProcessInformation(
            handle,
            ProcessPowerThrottling,
            (&value as *const PROCESS_POWER_THROTTLING_STATE).cast(),
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        )
    };
    ok != 0
}

/// Lowers a background program to idle priority and asks Windows to run it in
/// efficiency mode. Nothing is terminated, so the program keeps its state and
/// can be restored at any time.
pub fn suppress(
    pid: u32,
    started: u64,
    name: &str,
    record: impl FnOnce(&Suppressed) -> Result<(), String>,
) -> Result<Suppressed, String> {
    let handle = open(pid, started)?;
    let path = verify_name(&handle, name)?;
    if !crate::windows::same_owner(handle.0)? {
        return Err("进程不属于当前用户".into());
    }
    if crate::windows::has_visible_window(pid) {
        return Err("目标已打开可见窗口，已跳过".into());
    }
    let priority = unsafe { GetPriorityClass(handle.0) };
    if priority == 0 {
        return Err(last_error());
    }
    let throttling = throttling(handle.0);
    let entry = Suppressed {
        pid,
        started,
        name: name.to_owned(),
        path,
        priority,
        throttling,
    };
    record(&entry)?;
    if unsafe { SetPriorityClass(handle.0, IDLE_PRIORITY_CLASS) } == 0 {
        return Err(last_error());
    }
    if let Some((control, state)) = throttling {
        let speed = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
        let _ = set_throttling(handle.0, control | speed, state | speed);
    }
    Ok(entry)
}

/// Undoes `suppress`; fails when the process already exited or was replaced by
/// a different program with the same PID.
pub fn restore(entry: &Suppressed) -> Result<(), String> {
    let handle = open(entry.pid, entry.started)?;
    if verify_name(&handle, &entry.name)? != entry.path {
        return Err("程序路径已变化，未恢复".into());
    }
    let current = unsafe { GetPriorityClass(handle.0) };
    if current != IDLE_PRIORITY_CLASS && current != entry.priority {
        return Err("优先级已由其他程序变更，已保留外部设置".into());
    }
    if !crate::windows::same_owner(handle.0)? {
        return Err("进程不属于当前用户".into());
    }
    if current != entry.priority && unsafe { SetPriorityClass(handle.0, entry.priority) } == 0 {
        return Err(last_error());
    }
    if let Some((control, state)) = entry.throttling {
        let speed = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;
        let (now_control, now_state) = throttling(handle.0).ok_or("无法读取当前效率模式")?;
        if now_control & now_state & speed != 0 {
            let restore_control = (now_control & !speed) | (control & speed);
            let restore_state = (now_state & !speed) | (state & speed);
            if (restore_control, restore_state) != (now_control, now_state)
                && !set_throttling(handle.0, restore_control, restore_state)
            {
                return Err(last_error());
            }
        }
    }
    Ok(())
}

fn started(pid: u32) -> Result<Option<u64>, String> {
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if raw.is_null() {
        let reason = std::io::Error::last_os_error();
        if reason.raw_os_error()
            == Some(windows_sys::Win32::Foundation::ERROR_INVALID_PARAMETER as i32)
        {
            return Ok(None);
        }
        return Err(reason.to_string());
    }
    let handle = Handle(raw);
    crate::windows::process_started(handle.0).map(Some)
}

pub fn needs_retry(entry: &Suppressed) -> bool {
    // Access denied is not evidence of exit. Keep the record until we can check.
    match started(entry.pid) {
        Ok(time) => time == Some(entry.started),
        Err(_) => true,
    }
}

pub fn journal_path(data_dir: &Path) -> PathBuf {
    data_dir.join(JOURNAL)
}

pub fn load_journal(data_dir: &Path) -> Result<Vec<Suppressed>, String> {
    let bytes = match fs::read(journal_path(data_dir)) {
        Ok(bytes) => bytes,
        Err(reason) if reason.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(reason) => return Err(format!("无法读取后台进程恢复记录（{reason}）")),
    };
    serde_json::from_slice(&bytes).map_err(|_| {
        "后台进程恢复记录损坏，已保留原文件。请检查数据目录中的 background-suppression.json。"
            .into()
    })
}

pub fn check_journal(data_dir: &Path, expected: &[Suppressed]) -> Result<(), String> {
    if load_journal(data_dir)? != expected {
        return Err("后台进程恢复记录已变化，已保留原文件。请重启后复核。".into());
    }
    Ok(())
}

pub fn save_journal(
    data_dir: &Path,
    expected: &[Suppressed],
    entries: &[Suppressed],
) -> Result<(), String> {
    check_journal(data_dir, expected)?;
    let path = journal_path(data_dir);
    if entries.is_empty() {
        if path.exists() {
            fs::remove_file(path).map_err(|error| error.to_string())?;
        }
        return Ok(());
    }
    let text = serde_json::to_vec_pretty(entries).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, text).map_err(|error| error.to_string())?;
    fs::rename(&temporary, &path).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suppression_round_trips_through_the_journal_and_the_process_priority() {
        let data_dir = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("suppression-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data_dir);
        fs::create_dir_all(&data_dir).unwrap();
        let pid = std::process::id();
        let name = std::env::current_exe()
            .unwrap()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let before =
            unsafe { GetPriorityClass(windows_sys::Win32::System::Threading::GetCurrentProcess()) };
        assert!(
            suppress(pid, started(pid).unwrap().unwrap(), &name, |_| Err(
                "journal unavailable".into()
            ))
            .is_err()
        );
        assert_eq!(
            unsafe { GetPriorityClass(windows_sys::Win32::System::Threading::GetCurrentProcess()) },
            before
        );
        let entry = suppress(pid, started(pid).unwrap().unwrap(), &name, |_| Ok(())).unwrap();
        assert_eq!(entry.name, name);
        let mut entries = load_journal(&data_dir).unwrap();
        assert!(entries.is_empty());
        save_journal(&data_dir, &[], std::slice::from_ref(&entry)).unwrap();
        entries = load_journal(&data_dir).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].pid, pid);
        restore(&entry).unwrap();
        assert!(save_journal(&data_dir, &[], &[]).is_err());
        save_journal(&data_dir, &entries, &[]).unwrap();
        assert!(!journal_path(&data_dir).exists());
        fs::write(journal_path(&data_dir), b"{").unwrap();
        assert!(save_journal(&data_dir, &[], &[]).is_err());
        assert_eq!(fs::read(journal_path(&data_dir)).unwrap(), b"{");
        fs::remove_dir_all(data_dir).unwrap();
    }
}
