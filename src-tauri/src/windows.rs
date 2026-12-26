use crate::{
    cleaner::{Identity, identity, inspect, root_handle},
    startup_evidence::{self, Signature, TargetChecks},
};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    fs,
    os::windows::{
        ffi::OsStrExt,
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Component, Path, PathBuf, Prefix},
    process::{Command, Stdio},
};
use windows_sys::Win32::{
    Storage::FileSystem::{
        DELETE, FILE_READ_ATTRIBUTES, FILE_RENAME_INFO, FileRenameInfo, GetDriveTypeW,
        SetFileInformationByHandle,
    },
    UI::Shell::ShellExecuteW,
};
use winreg::{RegKey, enums::*, types::FromRegValue};

#[path = "scheduled_native.rs"]
mod scheduled_native;

struct Handle(windows_sys::Win32::Foundation::HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[derive(Serialize)]
pub struct PowerScheme {
    pub id: String,
    pub name: Option<String>,
}

pub const HIGH_PERFORMANCE_SCHEME: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

pub(crate) fn valid_power_guid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

pub fn cpu_sensors() -> crate::ResultValue {
    let system = system_directory()?;
    let output = Command::new(system.join(r"WindowsPowerShell\v1.0\powershell.exe"))
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("cpu-sensors.ps1"),
        ])
        .current_dir(system)
        .creation_flags(0x08000000)
        .output()
        .map_err(|error| format!("无法启动 CPU 温度查询（{error}）"))?;
    if !output.status.success() {
        return Err("无法完成 CPU 传感器查询".into());
    }
    let mut result: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "无法解析 CPU 温度")?;
    result["at"] = serde_json::json!(crate::now());
    Ok(result)
}

fn powercfg(args: &[&str]) -> Result<String, String> {
    let output = Command::new(system_directory()?.join("powercfg.exe"))
        .args(args)
        .creation_flags(0x08000000)
        .output()
        .map_err(|error| format!("无法启动 powercfg（{error}）"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(if detail.is_empty() {
            format!("powercfg 退出码 {:?}", output.status.code())
        } else {
            detail
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct BoostState {
    pub original: String,
    temporary: String,
}

impl BoostState {
    pub fn read(path: &std::path::Path) -> Result<Option<Self>, String> {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(reason) if reason.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(reason) => return Err(format!("无法读取 Boost 恢复记录（{reason}）")),
        };
        let state: Self = serde_json::from_slice(&bytes).map_err(
            |_| "Boost 恢复记录损坏，已保留原文件。请检查数据目录中的 boost-power.json。",
        )?;
        state.guid()?;
        Ok(Some(state))
    }

    pub fn new(original: String) -> Result<Self, String> {
        let guid =
            unsafe { ::windows::Win32::System::Com::CoCreateGuid() }.map_err(|e| e.to_string())?;
        Ok(Self {
            original,
            temporary: format!("{guid:?}").to_ascii_lowercase(),
        })
    }
    fn guid(&self) -> Result<windows_sys::core::GUID, String> {
        if !valid_power_guid(&self.original)
            || !valid_power_guid(&self.temporary)
            || self.original.eq_ignore_ascii_case(&self.temporary)
        {
            return Err("Boost 恢复信息无效".into());
        }
        Ok(windows_sys::core::GUID::from_u128(
            u128::from_str_radix(&self.temporary.replace('-', ""), 16)
                .map_err(|e| e.to_string())?,
        ))
    }
    fn label(&self) -> String {
        format!("CyberGame Boost {}", &self.temporary[..8])
    }
    pub fn enable(&self) -> Result<(), String> {
        use windows_sys::Win32::System::{Power::PowerReadACValueIndex, SystemServices::*};
        let scheme = self.guid()?;
        let id = self.temporary.as_str();
        powercfg(&["/duplicatescheme", HIGH_PERFORMANCE_SCHEME, id])?;
        if let Err(e) = powercfg(&["/changename", id, &self.label()]) {
            let _ = powercfg(&["/delete", id]);
            return Err(e);
        }
        for (alias, setting, value) in [
            ("PROCTHROTTLEMIN", GUID_PROCESSOR_THROTTLE_MINIMUM, 100u32),
            ("PERFBOOSTMODE", GUID_PROCESSOR_PERF_BOOST_MODE, 2),
        ] {
            powercfg(&[
                "/setacvalueindex",
                id,
                "SUB_PROCESSOR",
                alias,
                &value.to_string(),
            ])?;
            let mut actual = 0;
            let code = unsafe {
                PowerReadACValueIndex(
                    std::ptr::null_mut(),
                    &scheme,
                    &GUID_PROCESSOR_SETTINGS_SUBGROUP,
                    &setting,
                    &mut actual,
                )
            };
            if code != 0 || actual != value {
                return Err(format!("无法核实 {alias} 设置（Win32 {code}）"));
            }
        }
        if active_power_scheme()?.id != self.original {
            return Err("当前电源计划已变化".into());
        }
        powercfg(&["/setactive", id])?;
        if active_power_scheme()?.id != id {
            return Err("Windows 未启用 Boost 计划".into());
        }
        Ok(())
    }
    pub fn restore(&self) -> Result<(), String> {
        use windows_sys::Win32::System::Power::PowerReadFriendlyName;
        let guid = self.guid()?;
        let mut name = [0u16; 256];
        let mut bytes = std::mem::size_of_val(&name) as u32;
        let code = unsafe {
            PowerReadFriendlyName(
                std::ptr::null_mut(),
                &guid,
                std::ptr::null(),
                std::ptr::null(),
                name.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if code == 2 || code == 1168 {
            return Ok(());
        }
        if code != 0 || String::from_utf16_lossy(&name).trim_end_matches('\0') != self.label() {
            return Err("无法确认临时计划归属，已保留计划和恢复记录".into());
        }
        // Respect a plan explicitly chosen outside CyberGame.
        if active_power_scheme()?.id == self.temporary {
            powercfg(&["/setactive", &self.original])?;
            if active_power_scheme()?.id != self.original {
                return Err("未能恢复原电源计划".into());
            }
        }
        powercfg(&["/delete", &self.temporary])?;
        Ok(())
    }
}

pub fn active_power_scheme() -> Result<PowerScheme, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::{ERROR_SUCCESS, LocalFree},
        System::Power::{PowerGetActiveScheme, PowerReadFriendlyName},
    };

    let mut active = null_mut();
    let status = unsafe { PowerGetActiveScheme(null_mut(), &mut active) };
    if status != ERROR_SUCCESS || active.is_null() {
        return Err(format!("Windows 未返回当前电源方案（Win32 {status}）"));
    }
    let scheme = unsafe { *active };
    unsafe { LocalFree(active.cast()) };
    let [a, b, c, d, e, f, g, h] = scheme.data4;
    let id = format!(
        "{:08x}-{:04x}-{:04x}-{a:02x}{b:02x}-{c:02x}{d:02x}{e:02x}{f:02x}{g:02x}{h:02x}",
        scheme.data1, scheme.data2, scheme.data3
    );

    let read_name = |buffer, bytes| unsafe {
        PowerReadFriendlyName(null_mut(), &scheme, null(), null(), buffer, bytes)
    };
    let mut bytes = 0;
    if read_name(null_mut(), &mut bytes) == ERROR_SUCCESS
        && (2..=32_768).contains(&bytes)
        && bytes % 2 == 0
    {
        let mut wide = vec![0u16; (bytes / 2) as usize];
        if read_name(wide.as_mut_ptr().cast(), &mut bytes) == ERROR_SUCCESS {
            let len = wide
                .iter()
                .position(|&unit| unit == 0)
                .unwrap_or(wide.len());
            let name = String::from_utf16_lossy(&wide[..len]);
            if !name.trim().is_empty() {
                return Ok(PowerScheme {
                    id,
                    name: Some(name.trim().into()),
                });
            }
        }
    }
    Ok(PowerScheme { id, name: None })
}

fn current_process_token() -> Result<Handle, String> {
    use windows_sys::Win32::{
        Security::TOKEN_QUERY,
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err("无法读取当前 Windows 进程令牌".into());
    }
    Ok(Handle(token))
}

pub fn elevated() -> Result<bool, String> {
    use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TokenElevation};
    let token = current_process_token()?;
    let mut result = TOKEN_ELEVATION::default();
    let mut length = 0;
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenElevation,
            (&mut result as *mut TOKEN_ELEVATION).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut length,
        )
    } == 0
    {
        return Err("无法核验当前 Windows 令牌的权限".into());
    }
    Ok(result.TokenIsElevated != 0)
}

pub fn low_integrity() -> Option<bool> {
    use windows::Win32::System::SystemServices::SECURITY_MANDATORY_MEDIUM_RID;
    use windows_sys::Win32::Security::{
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, IsValidSid,
        TOKEN_MANDATORY_LABEL, TokenIntegrityLevel,
    };
    let token = current_process_token().ok()?;
    let mut bytes = 0;
    unsafe {
        GetTokenInformation(
            token.0,
            TokenIntegrityLevel,
            std::ptr::null_mut(),
            0,
            &mut bytes,
        );
    }
    if (bytes as usize) < size_of::<TOKEN_MANDATORY_LABEL>() {
        return None;
    }
    let mut buffer = vec![0usize; (bytes as usize).div_ceil(size_of::<usize>())];
    let data = buffer.as_mut_ptr();
    unsafe {
        if GetTokenInformation(token.0, TokenIntegrityLevel, data.cast(), bytes, &mut bytes) == 0 {
            return None;
        }
        let sid = (*data.cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        if sid.is_null() || IsValidSid(sid) == 0 {
            return None;
        }
        let last = u32::from(*GetSidSubAuthorityCount(sid)).checked_sub(1)?;
        Some(*GetSidSubAuthority(sid, last) < SECURITY_MANDATORY_MEDIUM_RID as u32)
    }
}

pub(crate) fn system_directory() -> Result<PathBuf, String> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = vec![0u16; 32768];
    let count = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if count == 0 || count >= buffer.len() {
        return Err("无法定位 Windows 系统目录".into());
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..count])))
}

pub fn system_drive() -> Option<String> {
    system_directory()
        .ok()?
        .ancestors()
        .find_map(crate::disk_io::drive_name)
}

pub(crate) fn process_image_path(
    handle: windows_sys::Win32::Foundation::HANDLE,
) -> Result<PathBuf, String> {
    use windows_sys::Win32::System::Threading::QueryFullProcessImageNameW;
    let mut path = vec![0u16; 32_768];
    let mut size = path.len() as u32;
    if unsafe { QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut size) } == 0 {
        return Err("无法核验可执行文件路径".into());
    }
    String::from_utf16(&path[..size as usize])
        .map(PathBuf::from)
        .map_err(|error| error.to_string())
}

pub(crate) fn process_started(
    handle: windows_sys::Win32::Foundation::HANDLE,
) -> Result<u64, String> {
    process_times(handle).map(|(started, _)| started)
}

fn process_times(handle: windows_sys::Win32::Foundation::HANDLE) -> Result<(u64, u64), String> {
    use windows_sys::Win32::{Foundation::FILETIME, System::Threading::GetProcessTimes};
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exit, mut kernel, mut user) = (zero, zero, zero, zero);
    if unsafe { GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) } == 0 {
        return Err("无法核验进程创建时间".into());
    }
    let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    let started = ticks(created).saturating_sub(116_444_736_000_000_000) / 10_000_000;
    Ok((started, ticks(kernel).saturating_add(ticks(user))))
}

pub fn process_image(pid: u32, started: u64) -> Option<PathBuf> {
    let handle = process_for_reading(pid, started).ok()?;
    process_image_path(handle.as_raw_handle()).ok()
}

fn process_for_reading(pid: u32, started: u64) -> Result<OwnedHandle, String> {
    use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;
    open_identified_process(pid, started, PROCESS_QUERY_LIMITED_INFORMATION)
}

fn open_identified_process(pid: u32, started: u64, access: u32) -> Result<OwnedHandle, String> {
    use windows_sys::Win32::System::Threading::OpenProcess;
    if pid <= 4 || started == 0 {
        return Err("此进程没有可核验的身份。".into());
    }
    let raw = unsafe { OpenProcess(access, 0, pid) };
    if raw.is_null() {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if process_started(raw)? != started {
        return Err("进程已变化，请刷新列表。".into());
    }
    Ok(handle)
}

pub struct GameProcess {
    handle: OwnedHandle,
    previous: Option<(std::time::Instant, u64)>,
}

fn process_cpu_percent(
    previous: u64,
    current: u64,
    elapsed: std::time::Duration,
    threads: usize,
) -> Option<f64> {
    if threads == 0 || elapsed.is_zero() {
        return None;
    }
    let seconds = current.checked_sub(previous)? as f64 / 10_000_000.0;
    let percent = 100.0 * seconds / (elapsed.as_secs_f64() * threads as f64);
    (percent <= 101.0).then_some(percent.min(100.0))
}

impl GameProcess {
    pub fn open(pid: u32, started: u64) -> Result<Self, String> {
        use windows_sys::Win32::System::Threading::{
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        };
        let process = Self {
            handle: open_identified_process(
                pid,
                started,
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            )?,
            previous: None,
        };
        if process.exited() {
            return Err("所选进程已退出，请刷新进程列表。".into());
        }
        Ok(process)
    }

    pub fn exited(&self) -> bool {
        use windows_sys::Win32::{
            Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject,
        };
        (unsafe { WaitForSingleObject(self.handle.as_raw_handle(), 0) }) == WAIT_OBJECT_0
    }

    pub fn reset_cpu(&mut self) {
        self.previous = None;
    }

    pub fn sample(&mut self, threads: usize) -> (Option<f64>, Option<usize>) {
        use windows_sys::Win32::System::ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        let handle = self.handle.as_raw_handle();
        let previous = self.previous.take();
        let cpu = process_times(handle).ok().and_then(|(_, ticks)| {
            let now = std::time::Instant::now();
            self.previous = Some((now, ticks));
            let (time, baseline) = previous?;
            process_cpu_percent(baseline, ticks, now.duration_since(time), threads)
        });
        let mut memory = PROCESS_MEMORY_COUNTERS::default();
        let size = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = unsafe { K32GetProcessMemoryInfo(handle, &mut memory, size) };
        (cpu, (ok != 0).then_some(memory.WorkingSetSize))
    }
}

#[derive(Serialize)]
pub struct ProcessDetails {
    path: Option<PathBuf>,
    account: Option<String>,
    signature: Option<Signature>,
}

pub fn process_details(pid: u32, started: u64) -> Result<ProcessDetails, String> {
    let handle = process_for_reading(pid, started)?;
    let path = process_image_path(handle.as_raw_handle()).ok();
    let account = TokenUser::read(handle.as_raw_handle())
        .ok()
        .and_then(|user| user.account());
    let signature = path
        .as_deref()
        .and_then(Path::to_str)
        .and_then(local_fixed_path)
        .and_then(startup_evidence::verify);
    Ok(ProcessDetails {
        path,
        account,
        signature,
    })
}

pub fn open_process_location(pid: u32, started: u64) -> Result<String, String> {
    let handle = process_for_reading(pid, started)?;
    let path = process_image_path(handle.as_raw_handle())?;
    let parent = path
        .parent()
        .and_then(Path::to_str)
        .and_then(local_fixed_path)
        .ok_or("此进程没有可打开的本地目录。")?;
    open_local_directory(parent)?;
    Ok("已请求资源管理器打开进程目录。".into())
}

pub fn process_network(
    pid: u32,
    started: u64,
) -> Result<crate::process_network::Endpoints, String> {
    let _process = process_for_reading(pid, started)?;
    Ok(crate::process_network::endpoints(pid))
}

pub fn end_process(pid: u32, started: u64) -> Result<String, String> {
    use windows_sys::Win32::System::Threading::*;
    if pid <= 4 || pid == std::process::id() || started == 0 {
        return Err("禁止结束关键进程或 CyberGame 自身".into());
    }
    let handle = Handle(unsafe {
        OpenProcess(
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    });
    if handle.0.is_null() {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let mut critical = 0;
    if unsafe { IsProcessCritical(handle.0, &mut critical) } == 0 || critical != 0 {
        return Err("关键进程或无法核验进程类型".into());
    }
    let path = process_image_path(handle.0)?;
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let profile = PathBuf::from(std::env::var_os("USERPROFILE").ok_or("找不到当前用户目录")?)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !path.starts_with(profile)
        || path.file_name().is_some_and(|n| {
            n.eq_ignore_ascii_case("nexus-optimize.exe")
                || n.eq_ignore_ascii_case("cybergame.exe")
                || n.eq_ignore_ascii_case("msedgewebview2.exe")
        })
    {
        return Err("仅允许结束当前用户目录中的应用进程".into());
    }
    if !same_owner(handle.0)? {
        return Err("进程不属于当前用户".into());
    }
    if process_started(handle.0)? != started {
        return Err("PID 已变化，请刷新进程清单".into());
    }
    if unsafe { TerminateProcess(handle.0, 1) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    if unsafe { WaitForSingleObject(handle.0, 2500) } != 0 {
        return Err("已请求结束目标，Windows 尚未确认退出".into());
    }
    Ok(format!("已核验 PID {pid} 退出"))
}

/// A background process that the one-click optimization may end. The list is
/// built from the sampled process table and re-validated before termination.
#[derive(Clone, Serialize)]
pub struct BackgroundProcess {
    pub pid: u32,
    pub started: u64,
    pub name: String,
    pub path: PathBuf,
    pub memory: u64,
}

const BACKGROUND_DENY: &[&str] = &[
    "explorer.exe",
    "dwm.exe",
    "ctfmon.exe",
    "textinputhost.exe",
    "startmenuexperiencehost.exe",
    "searchhost.exe",
    "shellexperiencehost.exe",
    "runtimebroker.exe",
    "sihost.exe",
    "taskhostw.exe",
    "conhost.exe",
    "csrss.exe",
    "winlogon.exe",
    "services.exe",
    "lsass.exe",
    "smss.exe",
    "svchost.exe",
    "audiodg.exe",
    "spoolsv.exe",
    "dllhost.exe",
    "fontdrvhost.exe",
    "wmiprvse.exe",
    "taskmgr.exe",
    "msmpeng.exe",
    "nissrv.exe",
    "mpdefendercore.exe",
    "securityhealthservice.exe",
    "securityhealthsystray.exe",
    "cybergame.exe",
    "msedgewebview2.exe",
    "gamepp.exe",
    "wegame.exe",
    "registry",
    "memory compression",
];

const BACKGROUND_DENY_FRAGMENTS: &[&str] = &[
    "windowsapps",
    "webview",
    "rustdesk",
    "sophos",
    "bitdefender",
    "malwarebytes",
    "crowdstrike",
    "defender",
    "huorong",
    "hips",
    "360tray",
    "360safe",
    "avast",
    "avgsvc",
    "avira",
    "kaspersky",
    "nod32",
    "eset",
    "qqpcmgr",
    "nvcontainer",
    "nvdisplay",
    "nvsphelper",
    "amdrsserv",
    "amdfendr",
    "rtkauduservice",
    "audiodg",
    "todesk",
    "sunlogin",
    "anydesk",
    "teamviewer",
    "v2ray",
    "clash",
    "sing-box",
    "proxifier",
    "pwsh",
    "powershell",
    "windowsterminal",
    "cmd.exe",
    "wsl",
    "node.exe",
    "python",
    "bash.exe",
    "chrome",
    "msedge",
    "firefox",
    "brave",
    "vivaldi",
    "chromium",
    "crashpad",
    "wetype",
    "sogou",
    "qqpinyin",
    "baidu",
    "inputmethod",
];

/// Names that are almost certainly background update/assistant components and
/// are safe defaults for the one-click batch; everything else stays unchecked
/// until the user explicitly selects it.
const BACKGROUND_HELPER_HINTS: &[&str] = &[
    "update", "updater", "upgrade", "helper", "cloudsvr", "assist", "preload", "daemon",
];

pub fn recommended_background(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    BACKGROUND_HELPER_HINTS
        .iter()
        .any(|hint| name.contains(hint))
}

fn background_denied(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    BACKGROUND_DENY.iter().any(|deny| name == *deny)
        || BACKGROUND_DENY_FRAGMENTS
            .iter()
            .any(|fragment| name.contains(fragment))
}

fn canonical_root(variable: &str) -> Option<PathBuf> {
    std::env::var_os(variable)
        .map(PathBuf::from)
        .and_then(|root| root.canonicalize().ok())
}

/// Rules shared by preview and execution: only idle, memory-relevant programs
/// installed under Program Files are considered. User-profile programs (editor
/// hosts, sync clients, development tools) stay untouched, and Windows,
/// security and shell components are never touched.
pub(crate) fn eligible_background(
    name: &str,
    path: &Path,
    cpu: Option<f32>,
    memory: u64,
    pid: u32,
    started: u64,
) -> bool {
    if pid <= 4 || pid == std::process::id() || started == 0 || background_denied(name) {
        return false;
    }
    if memory < 30 * 1024 * 1024
        || !cpu.is_some_and(|c| (0.0..=1.5).contains(&c))
        || background_denied(&path.to_string_lossy())
    {
        return false;
    }
    if canonical_root("SystemRoot").is_some_and(|root| path.starts_with(root)) {
        return false;
    }
    let roots = [
        canonical_root("ProgramFiles"),
        canonical_root("ProgramFiles(x86)"),
    ];
    roots.iter().flatten().any(|root| path.starts_with(root))
}

pub fn has_visible_window(pid: u32) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
    };
    struct Context {
        pid: u32,
        found: bool,
    }
    unsafe extern "system" fn visit(window: *mut core::ffi::c_void, param: isize) -> i32 {
        let context = unsafe { &mut *(param as *mut Context) };
        let mut owner = 0_u32;
        unsafe { GetWindowThreadProcessId(window, &mut owner) };
        if owner == context.pid && unsafe { IsWindowVisible(window) } != 0 {
            context.found = true;
            return 0;
        }
        1
    }
    let mut context = Context { pid, found: false };
    let ok = unsafe { EnumWindows(Some(visit), (&mut context as *mut Context) as isize) };
    ok == 0 || context.found
}

fn eligible_process_handle(pid: u32) -> bool {
    use windows_sys::Win32::System::Threading::{
        IsProcessCritical, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if raw.is_null() {
        return false;
    }
    let handle = Handle(raw);
    let mut critical = 0;
    if unsafe { IsProcessCritical(handle.0, &mut critical) } == 0 || critical != 0 {
        return false;
    }
    same_owner(handle.0).unwrap_or(false)
}

pub fn background_candidates(processes: &[crate::monitor::Process]) -> Vec<BackgroundProcess> {
    let mut found = Vec::new();
    if low_integrity() != Some(false) {
        return found;
    }
    for process in processes {
        let Some(path) = process.path.as_ref() else {
            continue;
        };
        let Ok(path) = path.canonicalize() else {
            continue;
        };
        if !eligible_background(
            &process.name,
            &path,
            process.cpu(),
            process.memory(),
            process.pid,
            process.started,
        ) || has_visible_window(process.pid)
            || !eligible_process_handle(process.pid)
        {
            continue;
        }
        found.push(BackgroundProcess {
            pid: process.pid,
            started: process.started,
            name: process.name.clone(),
            path,
            memory: process.memory(),
        });
    }
    found.sort_by_key(|entry| std::cmp::Reverse(entry.memory));
    found.truncate(12);
    found
}

/// Ends a background process after re-checking its identity, owner, critical
/// flag, image path and window state against the previewed candidate.
pub fn end_background_process(pid: u32, started: u64, expected: &Path) -> Result<String, String> {
    use windows_sys::Win32::System::Threading::*;
    if pid <= 4 || pid == std::process::id() || started == 0 {
        return Err("禁止结束关键进程或 CyberGame 自身".into());
    }
    let handle = Handle(unsafe {
        OpenProcess(
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    });
    if handle.0.is_null() {
        return Err(std::io::Error::last_os_error().to_string());
    }
    let mut critical = 0;
    if unsafe { IsProcessCritical(handle.0, &mut critical) } == 0 || critical != 0 {
        return Err("关键进程或无法核验进程类型".into());
    }
    let path = process_image_path(handle.0)?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let expected = expected.canonicalize().map_err(|e| e.to_string())?;
    if path != expected {
        return Err("目标程序已变化，请重新生成优化预览".into());
    }
    if !same_owner(handle.0)? {
        return Err("进程不属于当前用户".into());
    }
    if process_started(handle.0)? != started {
        return Err("进程已变化，请重新生成优化预览".into());
    }
    if has_visible_window(pid) {
        return Err("目标已打开可见窗口，已跳过".into());
    }
    if unsafe { TerminateProcess(handle.0, 1) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    if unsafe { WaitForSingleObject(handle.0, 2500) } != 0 {
        return Err("已请求结束目标，Windows 尚未确认退出".into());
    }
    Ok(format!("已结束后台进程 {pid}"))
}

struct TokenUser(Vec<usize>);

impl TokenUser {
    fn read(process: windows_sys::Win32::Foundation::HANDLE) -> Result<Self, String> {
        use windows_sys::Win32::{Security::*, System::Threading::OpenProcessToken};
        let mut token = std::ptr::null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let token = Handle(token);
        let mut required = 0;
        unsafe {
            GetTokenInformation(token.0, TokenUser, std::ptr::null_mut(), 0, &mut required);
        }
        if required == 0 {
            return Err("无法核验用户令牌".into());
        }
        let mut buffer: Vec<usize> = vec![0; (required as usize).div_ceil(size_of::<usize>())];
        if unsafe {
            GetTokenInformation(
                token.0,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                required,
                &mut required,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(Self(buffer))
    }

    fn sid(&self) -> windows_sys::Win32::Security::PSID {
        use windows_sys::Win32::Security::TOKEN_USER;
        unsafe { (*self.0.as_ptr().cast::<TOKEN_USER>()).User.Sid }
    }

    fn account(&self) -> Option<String> {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::Security::LookupAccountSidW;
        let (mut name_len, mut domain_len, mut kind) = (0, 0, 0);
        unsafe {
            LookupAccountSidW(
                null(),
                self.sid(),
                null_mut(),
                &mut name_len,
                null_mut(),
                &mut domain_len,
                &mut kind,
            )
        };
        if name_len == 0 {
            return None;
        }
        let mut name = vec![0; name_len as usize];
        let mut domain = vec![0; domain_len as usize];
        if unsafe {
            LookupAccountSidW(
                null(),
                self.sid(),
                name.as_mut_ptr(),
                &mut name_len,
                domain.as_mut_ptr(),
                &mut domain_len,
                &mut kind,
            )
        } == 0
        {
            return None;
        }
        let name = String::from_utf16_lossy(&name[..name_len as usize]);
        let domain = String::from_utf16_lossy(&domain[..domain_len as usize]);
        let name = name.trim_end_matches('\0');
        let domain = domain.trim_end_matches('\0');
        Some(if domain.is_empty() {
            name.to_owned()
        } else {
            format!(r"{domain}\{name}")
        })
    }
}

pub(crate) fn same_owner(process: windows_sys::Win32::Foundation::HANDLE) -> Result<bool, String> {
    use windows_sys::Win32::{Security::EqualSid, System::Threading::GetCurrentProcess};
    let ours = TokenUser::read(unsafe { GetCurrentProcess() })?;
    let theirs = TokenUser::read(process)?;
    Ok(unsafe { EqualSid(ours.sid(), theirs.sid()) } != 0)
}

#[derive(Serialize)]
pub struct Startup {
    pub name: String,
    source: &'static str,
    pub target: String,
    pub local_shortcut: bool,
    registry_revision: Option<String>,
    #[serde(skip)]
    is_shortcut: bool,
    pub exists: Option<bool>,
    executable: Option<PathBuf>,
    pub signature: Option<crate::startup_evidence::Signature>,
    activation: StartupActivation,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
enum StartupActivation {
    #[serde(rename = "Windows 记录为启用")]
    Enabled,
    #[serde(rename = "Windows 记录为禁用")]
    Disabled,
    #[serde(rename = "Windows 状态未知")]
    Unknown,
}

fn startup_dir(common: bool) -> Option<PathBuf> {
    std::env::var_os(if common { "ProgramData" } else { "APPDATA" })
        .map(|p| PathBuf::from(p).join(r"Microsoft\Windows\Start Menu\Programs\Startup"))
}

fn approved_key(hive: &RegKey, bucket: &str) -> Option<RegKey> {
    hive.open_subkey_with_flags(
        format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\{bucket}"),
        KEY_READ | KEY_WOW64_64KEY,
    )
    .ok()
}

fn startup_activation(approved: Option<&RegKey>, name: &str) -> StartupActivation {
    let Some(value) = approved.and_then(|key| key.get_raw_value(name).ok()) else {
        return StartupActivation::Unknown;
    };
    if value.vtype != REG_BINARY {
        return StartupActivation::Unknown;
    }
    match value.bytes.as_slice() {
        [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] => StartupActivation::Enabled,
        [3, 0, 0, 0, time @ ..] if time.len() == 8 && time.iter().any(|&byte| byte != 0) => {
            StartupActivation::Disabled
        }
        _ => StartupActivation::Unknown,
    }
}

pub fn startup() -> Vec<Startup> {
    startup_while(&|| true).expect("uninterrupted startup enumeration")
}

fn startup_while(checking: &impl Fn() -> bool) -> Option<Vec<Startup>> {
    let mut entries = Vec::new();
    for (hive, source, access, bucket) in [
        (HKEY_CURRENT_USER, "HKCU Run", KEY_READ, "Run"),
        (
            HKEY_LOCAL_MACHINE,
            "HKLM Run",
            KEY_READ | KEY_WOW64_64KEY,
            "Run",
        ),
        (
            HKEY_LOCAL_MACHINE,
            "HKLM Run（32 位）",
            KEY_READ | KEY_WOW64_32KEY,
            "Run32",
        ),
    ] {
        if !checking() {
            return None;
        }
        let hive = RegKey::predef(hive);
        if let Ok(key) = hive.open_subkey_with_flags(crate::desktop::RUN_PATH, access) {
            let approved = approved_key(&hive, bucket);
            for (name, value) in key.enum_values().flatten() {
                if !checking() {
                    return None;
                }
                if !matches!(value.vtype, REG_SZ | REG_EXPAND_SZ) {
                    continue;
                }
                if let Ok(target) = String::from_reg_value(&value) {
                    let executable = crate::startup_evidence::command_path(
                        &target,
                        matches!(value.vtype, REG_EXPAND_SZ),
                    );
                    let exists = executable
                        .as_deref()
                        .and_then(crate::startup_evidence::exists);
                    entries.push(Startup {
                        activation: startup_activation(approved.as_ref(), &name),
                        registry_revision: (source == "HKCU Run")
                            .then(|| crate::startup_registry::revision(&name, &value))
                            .flatten(),
                        name,
                        source,
                        target,
                        local_shortcut: false,
                        is_shortcut: false,
                        exists,
                        executable,
                        signature: None,
                    });
                }
            }
        }
    }
    for (common, source) in [(false, "当前用户启动文件夹"), (true, "公共启动文件夹")]
    {
        if !checking() {
            return None;
        }
        let Some(dir) = startup_dir(common) else {
            continue;
        };
        let Ok(_guard) = root_handle(&dir) else {
            continue;
        };
        let Ok(files) = fs::read_dir(dir) else {
            continue;
        };
        let hive = if common {
            HKEY_LOCAL_MACHINE
        } else {
            HKEY_CURRENT_USER
        };
        let approved = approved_key(&RegKey::predef(hive), "StartupFolder");
        for file in files.flatten() {
            if !checking() {
                return None;
            }
            let path = file.path();
            let Some(name) = path.file_name().and_then(OsStr::to_str) else {
                continue;
            };
            let shortcut = valid_shortcut(name) && regular(&path);
            if !shortcut
                && !matches!(path.extension().and_then(OsStr::to_str), Some(ext) if ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("url"))
            {
                continue;
            }
            entries.push(Startup {
                name: name.to_owned(),
                source,
                target: path.to_string_lossy().into(),
                local_shortcut: !common && shortcut,
                registry_revision: None,
                is_shortcut: shortcut,
                exists: None,
                executable: if shortcut {
                    None
                } else {
                    crate::startup_evidence::command_path(&format!("\"{}\"", path.display()), false)
                },
                signature: None,
                activation: startup_activation(approved.as_ref(), name),
            });
        }
    }
    entries.sort_by_cached_key(|entry| entry.name.to_lowercase());
    Some(entries)
}

pub fn inspect_startup() -> Vec<Startup> {
    let mut entries = startup();
    let mut checks = TargetChecks::default();
    for entry in &mut entries {
        if entry.is_shortcut {
            entry.executable = startup_evidence::read_link(Path::new(&entry.target));
        }
        if let Some(path) = &entry.executable {
            (entry.exists, entry.signature) = checks.check(path);
        }
    }
    entries
}

#[derive(Default)]
pub struct StartupAssessment {
    pub enabled_valid: usize,
    pub enabled_invalid: usize,
    pub enabled_unchecked: usize,
    pub disabled: usize,
    pub unknown: usize,
    pub unknown_invalid: usize,
    pub duplicates: usize,
}

impl StartupAssessment {
    pub fn invalid_for_score(&self) -> Option<usize> {
        (self.enabled_invalid > 0 || (self.enabled_valid > 0 && self.enabled_unchecked == 0))
            .then_some(self.enabled_invalid)
    }
}

pub fn startup_assessment(checking: impl Fn() -> bool) -> Option<StartupAssessment> {
    let entries = startup_while(&checking)?;
    assess_startup(&entries, checking, |entry| {
        if entry.is_shortcut {
            return startup_evidence::read_link(Path::new(&entry.target))
                .as_deref()
                .and_then(startup_evidence::exists);
        }
        entry.exists
    })
}

fn assess_startup(
    entries: &[Startup],
    checking: impl Fn() -> bool,
    target_exists: impl Fn(&Startup) -> Option<bool>,
) -> Option<StartupAssessment> {
    use StartupActivation::{Disabled, Enabled, Unknown};
    let mut result = StartupAssessment::default();
    let mut commands = std::collections::HashSet::new();
    for entry in entries {
        if !checking() {
            return None;
        }
        match entry.activation {
            Disabled => result.disabled += 1,
            Unknown => {
                result.unknown += 1;
                result.unknown_invalid += usize::from(target_exists(entry) == Some(false));
            }
            Enabled => {
                match target_exists(entry) {
                    Some(true) => result.enabled_valid += 1,
                    Some(false) => result.enabled_invalid += 1,
                    None => result.enabled_unchecked += 1,
                }
                let command = entry.target.trim();
                if !entry.is_shortcut && !command.is_empty() && !commands.insert(command) {
                    result.duplicates += 1;
                }
            }
        }
    }
    Some(result)
}

pub fn open_startup_location(
    source: &str,
    name: &str,
    executable: &Path,
) -> Result<String, String> {
    let entry = startup()
        .into_iter()
        .find(|entry| entry.source == source && entry.name == name)
        .ok_or("启动项已不在当前列表中，请刷新后重试。")?;
    let current = if entry.is_shortcut {
        startup_evidence::read_link(Path::new(&entry.target))
    } else {
        entry.executable
    };
    let path = current
        .filter(|path| path == executable)
        .ok_or("启动项的执行目标已变化或无法读取，请重新核对。")?;
    if startup_evidence::exists(&path) != Some(true) {
        return Err("启动项没有可验证的本地执行文件。".into());
    }
    let parent = path.parent().ok_or("启动项没有可打开的本地目录。")?;
    open_local_directory(parent)?;
    Ok("已请求资源管理器打开启动项目录。".into())
}

#[derive(Deserialize, Serialize)]
pub struct ScheduledStartupTask {
    name: String,
    path: String,
    state: String,
    enabled: Option<bool>,
    triggers: Vec<ScheduledTrigger>,
    actions: Vec<ScheduledAction>,
}

#[derive(Deserialize, Serialize)]
struct ScheduledTrigger {
    kind: String,
    enabled: Option<bool>,
}

#[derive(Deserialize, Serialize)]
struct ScheduledAction {
    kind: String,
    execute: Option<String>,
    working_directory: Option<String>,
    class_id: Option<String>,
    #[serde(skip_deserializing)]
    executable: Option<PathBuf>,
    #[serde(skip_deserializing)]
    exists: Option<bool>,
    #[serde(skip_deserializing)]
    signature: Option<Signature>,
}

#[derive(Deserialize, Serialize)]
pub struct ScheduledStartup {
    tasks: Vec<ScheduledStartupTask>,
    incomplete: bool,
    #[serde(skip_deserializing)]
    source: Option<&'static str>,
}

pub fn inspect_scheduled_startup() -> Result<ScheduledStartup, String> {
    let mut result = scheduled_native::read().or_else(|native_error| {
        let output = Tool::Scheduled.run().map_err(|fallback| {
            format!("{fallback}\nWindows Task Scheduler 原生查询：{native_error}")
        })?;
        let mut result: ScheduledStartup = serde_json::from_str(&output)
            .map_err(|e| format!("无法解析 Windows 计划任务数据（{e}）"))?;
        result.source = Some("powershell");
        Ok::<_, String>(result)
    })?;
    let mut checks = TargetChecks::default();
    for action in result.tasks.iter_mut().flat_map(|task| &mut task.actions) {
        action.executable = action
            .execute
            .as_deref()
            .and_then(startup_evidence::task_action_path);
        if let Some(path) = &action.executable {
            (action.exists, action.signature) = checks.check(path);
        }
    }
    Ok(result)
}

pub(super) fn open_project_page(page: super::ProjectPage) -> Result<(), String> {
    let url = match page {
        super::ProjectPage::Release => {
            windows_sys::core::w!("https://github.com/Yangzhou-Y/CyberGame/releases/latest")
        }
        super::ProjectPage::Feedback => {
            windows_sys::core::w!("https://github.com/Yangzhou-Y/CyberGame/issues/new")
        }
    };
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::core::w!("open"),
            url,
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result as isize <= 32 {
        return Err(format!(
            "Windows 未打开默认浏览器（Shell 错误 {}）。",
            result as isize
        ));
    }
    Ok(())
}

pub fn open_task_scheduler() -> Result<String, String> {
    let system = system_directory()?;
    let console = system.join("taskschd.msc");
    if !console.is_file() {
        return Err("Windows 系统目录中没有任务计划程序控制台。".into());
    }
    let executable = wide(system.join("mmc.exe").as_os_str());
    let directory = wide(system.as_os_str());
    let parameters = wide(OsStr::new(&format!("\"{}\"", console.display())));
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::core::w!("runas"),
            executable.as_ptr(),
            parameters.as_ptr(),
            directory.as_ptr(),
            1,
        )
    };
    if result as isize <= 32 {
        return Err(format!(
            "Windows 未打开任务计划程序（Shell 错误 {}）。",
            result as isize
        ));
    }
    Ok("已请求 Windows 打开任务计划程序。".into())
}

fn valid_shortcut(name: &str) -> bool {
    !name.contains(['/', '\\', ':', '\0'])
        && Path::new(name)
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("lnk"))
}

fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.file_attributes() & 0x400 == 0)
}

fn clean_directory(path: &Path) -> bool {
    path.is_absolute()
        && path
            .ancestors()
            .filter(|p| !p.as_os_str().is_empty())
            .all(|p| {
                fs::symlink_metadata(p)
                    .is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0)
            })
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

pub fn disabled(directory: &Path) -> Vec<String> {
    let Ok(files) = fs::read_dir(directory) else {
        return Vec::new();
    };
    if !clean_directory(directory) {
        return Vec::new();
    }
    files
        .flatten()
        .filter_map(|file| {
            let name = file.file_name().into_string().ok()?;
            (valid_shortcut(&name) && regular(&file.path())).then_some(name)
        })
        .collect()
}

pub struct ShortcutMove {
    pub from: PathBuf,
    pub to: PathBuf,
}

#[derive(PartialEq, Eq)]
pub struct ShortcutRevision(Identity, u64, u64);

fn shortcut_revision(file: &fs::File) -> std::io::Result<ShortcutRevision> {
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & 0x400 != 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "快捷方式不是普通文件",
        ));
    }
    Ok(ShortcutRevision(
        identity(file)?,
        meta.len(),
        meta.last_write_time(),
    ))
}

pub fn inspect_startup_shortcut(directory: &Path, name: &str) -> Result<ShortcutRevision, String> {
    let root = startup_dir(false).ok_or("找不到当前用户启动文件夹")?;
    if !valid_shortcut(name) {
        return Err("只允许当前用户的启动快捷方式".into());
    }
    let _guard = root_handle(&root).map_err(|e| format!("无法核验启动文件夹：{e}"))?;
    let _backup = root_handle(directory).map_err(|e| format!("无法核验备份目录：{e}"))?;
    if directory
        .join(name)
        .try_exists()
        .map_err(|e| format!("无法检查备份位置：{e}"))?
    {
        return Err("已有同名备份。请在恢复中心核对原备份和当前快捷方式。".into());
    }
    inspect(&root.join(name), FILE_READ_ATTRIBUTES)
        .and_then(|file| shortcut_revision(&file))
        .map_err(|e| format!("无法核验快捷方式：{e}"))
}

pub fn move_checked_shortcut(
    directory: &Path,
    name: &str,
    restore: bool,
    expected: Option<&ShortcutRevision>,
) -> Result<ShortcutMove, String> {
    if !valid_shortcut(name) {
        return Err("只允许当前用户启动文件夹中的 .lnk 文件".into());
    }
    let startup = startup_dir(false).ok_or("找不到启动文件夹")?;
    let _startup = root_handle(&startup).map_err(|e| e.to_string())?;
    let _backup = root_handle(directory).map_err(|e| e.to_string())?;
    let (from, to) = if restore {
        (directory.join(name), startup.join(name))
    } else {
        (startup.join(name), directory.join(name))
    };
    let file = inspect(&from, FILE_READ_ATTRIBUTES | DELETE).map_err(|e| e.to_string())?;
    let actual = shortcut_revision(&file).map_err(|e| e.to_string())?;
    if expected.is_some_and(|expected| actual != *expected) {
        return Err("快捷方式在预览后发生变化，请重新检查".into());
    }
    if to.try_exists().map_err(|e| e.to_string())? {
        return Err("目标路径已有文件，快捷方式仍保留在原处".into());
    }
    rename_open_file(&file, &to).map_err(|e| e.to_string())?;
    drop(file);
    if from.try_exists().map_err(|e| e.to_string())?
        || inspect(&to, FILE_READ_ATTRIBUTES)
            .and_then(|file| shortcut_revision(&file))
            .ok()
            != Some(actual)
    {
        return Err("移动完成后状态校验失败，请检查源目录和备份目录".into());
    }
    Ok(ShortcutMove { from, to })
}

pub(crate) fn rename_open_file(file: &fs::File, to: &Path) -> std::io::Result<()> {
    // Win32 consumes a terminated absolute path even though FileNameLength
    // excludes the trailing NUL.
    let destination = wide(to.as_os_str());
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let bytes = offset + destination.len() * size_of::<u16>();
    let mut buffer = vec![
        0_usize;
        bytes
            .max(size_of::<FILE_RENAME_INFO>())
            .div_ceil(size_of::<usize>())
    ];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // The allocation is aligned for FILE_RENAME_INFO. The zeroed flags prevent
    // replacing a destination that appears after the preview.
    let moved = unsafe {
        (*info).FileNameLength = ((destination.len() - 1) * size_of::<u16>()) as u32;
        let name_buffer = buffer.as_mut_ptr().cast::<u8>().add(offset).cast::<u16>();
        std::ptr::copy_nonoverlapping(destination.as_ptr(), name_buffer, destination.len());
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            bytes as u32,
        )
    };
    if moved == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Software {
    pub(crate) name: String,
    pub(crate) version: String,
    publisher: String,
    date: String,
    location: String,
    bytes: Option<u64>,
    source: &'static str,
    registry_source: &'static str,
    installer: SoftwareInstaller,
    msi_product: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum SoftwareInstaller {
    Msi,
    Other,
    Unknown,
}

fn msi_product_code(key: &str) -> bool {
    let bytes = key.as_bytes();
    bytes.len() == 38
        && bytes[0] == b'{'
        && bytes[37] == b'}'
        && bytes[1..37].iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

// A per-user MSI may register its uninstall entry in the machine registry.
// Enumerate contexts once per inventory, without querying other user accounts.
fn msi_contexts() -> std::collections::HashMap<String, i32> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
        System::ApplicationInstallationAndServicing::{MSIINSTALLCONTEXT_ALL, MsiEnumProductsExW},
    };

    let mut contexts = std::collections::HashMap::new();
    for index in 0..u32::MAX {
        let mut code = [0u16; 39];
        let mut context = 0;
        let status = unsafe {
            MsiEnumProductsExW(
                null(),
                null(),
                MSIINSTALLCONTEXT_ALL as u32,
                index,
                code.as_mut_ptr(),
                &mut context,
                null_mut(),
                null_mut(),
            )
        };
        match status {
            ERROR_NO_MORE_ITEMS => break,
            ERROR_SUCCESS => {
                let product = String::from_utf16_lossy(&code[..38]).to_ascii_uppercase();
                contexts
                    .entry(product)
                    .and_modify(|c| *c = 0)
                    .or_insert(context);
            }
            _ => return Default::default(),
        }
    }
    contexts
}

fn msi_scope(registry: &'static str, context: i32) -> &'static str {
    use windows_sys::Win32::System::ApplicationInstallationAndServicing::{
        MSIINSTALLCONTEXT_MACHINE, MSIINSTALLCONTEXT_USERMANAGED, MSIINSTALLCONTEXT_USERUNMANAGED,
    };
    match context {
        MSIINSTALLCONTEXT_MACHINE if registry != "当前用户" => registry,
        MSIINSTALLCONTEXT_USERMANAGED | MSIINSTALLCONTEXT_USERUNMANAGED => "当前用户",
        _ => "范围未核实",
    }
}

pub fn software() -> Vec<Software> {
    let mut apps = Vec::new();
    let contexts = msi_contexts();
    for (hive, flag, registry_source) in [
        (HKEY_CURRENT_USER, KEY_READ, "当前用户"),
        (HKEY_LOCAL_MACHINE, KEY_READ | KEY_WOW64_64KEY, "系统 64 位"),
        (HKEY_LOCAL_MACHINE, KEY_READ | KEY_WOW64_32KEY, "系统 32 位"),
    ] {
        let root = RegKey::predef(hive);
        let Ok(key) = root
            .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Uninstall", flag)
        else {
            continue;
        };
        for key_name in key.enum_keys().flatten() {
            let Ok(app) = key.open_subkey_with_flags(&key_name, flag) else {
                continue;
            };
            if app.get_value::<u32, _>("SystemComponent").unwrap_or(0) == 1 {
                continue;
            }
            let Ok(name) = app.get_value::<String, _>("DisplayName") else {
                continue;
            };
            if name.trim().is_empty() {
                continue;
            }
            let field = |key| app.get_value::<String, _>(key).unwrap_or_default();
            let is_msi = app.get_value::<u32, _>("WindowsInstaller").ok() == Some(1);
            let installer = if is_msi {
                SoftwareInstaller::Msi
            } else if field("UninstallString").trim().is_empty() {
                SoftwareInstaller::Unknown
            } else {
                SoftwareInstaller::Other
            };
            let source = if is_msi {
                let code = key_name.to_ascii_uppercase();
                msi_scope(registry_source, contexts.get(&code).copied().unwrap_or(0))
            } else {
                registry_source
            };
            let msi_product = (is_msi
                && msi_product_code(&key_name)
                && app.get_value::<u32, _>("NoRemove").ok() != Some(1))
            .then_some(key_name);
            apps.push(Software {
                name,
                version: field("DisplayVersion"),
                publisher: field("Publisher"),
                date: field("InstallDate"),
                location: field("InstallLocation"),
                bytes: app
                    .get_value::<u32, _>("EstimatedSize")
                    .ok()
                    .map(|size| u64::from(size) * 1024),
                source,
                registry_source,
                installer,
                msi_product,
            });
        }
    }
    apps.sort_by_key(|app| app.name.to_lowercase());
    apps
}

pub fn find_msi_uninstall(
    product: &str,
    source: &str,
    registry_source: &str,
    name: &str,
    version: &str,
) -> Result<Software, String> {
    if !msi_product_code(product) {
        return Err("Windows Installer 产品代码无效。".into());
    }
    let mut matches = software().into_iter().filter(|app| {
        app.msi_product
            .as_deref()
            .is_some_and(|code| code.eq_ignore_ascii_case(product))
    });
    let Some(entry) = matches.next().filter(|_| matches.next().is_none()) else {
        return Err("无法唯一匹配可卸载的 MSI 软件，请重新打开软件管理。".into());
    };
    if entry.source != source
        || entry.registry_source != registry_source
        || entry.name != name
        || entry.version != version
    {
        return Err("软件登记已更改，请重新打开软件管理并核对。".into());
    }
    verify_installed_msi(&entry, product)?;
    Ok(entry)
}

fn verify_installed_msi(entry: &Software, product: &str) -> Result<(), String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
        System::ApplicationInstallationAndServicing::{
            INSTALLPROPERTY_INSTALLEDPRODUCTNAME, INSTALLPROPERTY_VERSIONSTRING,
            MSIINSTALLCONTEXT_ALL, MsiEnumProductsExW, MsiGetProductInfoExW,
        },
    };
    let product: Vec<_> = product
        .to_ascii_uppercase()
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let enumerate = |index, context| unsafe {
        MsiEnumProductsExW(
            product.as_ptr(),
            null(),
            MSIINSTALLCONTEXT_ALL as u32,
            index,
            null_mut(),
            context,
            null_mut(),
            null_mut(),
        )
    };
    let mut context = 0;
    let mut other_context = 0;
    if enumerate(0, &mut context) != ERROR_SUCCESS
        || enumerate(1, &mut other_context) != ERROR_NO_MORE_ITEMS
        || entry.source == "范围未核实"
        || msi_scope(entry.registry_source, context) != entry.source
    {
        return Err(
            "Windows Installer 无法确认唯一匹配的安装范围。请在 Windows 设置中管理此软件。".into(),
        );
    }
    for (property, expected) in [
        (INSTALLPROPERTY_INSTALLEDPRODUCTNAME, &entry.name),
        (INSTALLPROPERTY_VERSIONSTRING, &entry.version),
    ] {
        let mut buffer = [0u16; 1024];
        let mut len = buffer.len() as u32;
        let status = unsafe {
            MsiGetProductInfoExW(
                product.as_ptr(),
                null(),
                context,
                property,
                buffer.as_mut_ptr(),
                &mut len,
            )
        };
        if status != ERROR_SUCCESS
            || len as usize >= buffer.len()
            || String::from_utf16_lossy(&buffer[..len as usize]) != *expected
        {
            return Err(
                "Windows Installer 无法核对软件名称或版本。请在 Windows 设置中管理此软件。".into(),
            );
        }
    }
    Ok(())
}

pub fn uninstall_msi(entry: Software) -> Result<String, String> {
    let product = entry.msi_product.ok_or("没有可用的 MSI 产品代码。")?;
    let executable = system_directory()?.join("msiexec.exe");
    let status = Command::new(executable)
        .args(["/x", &product, "/norestart"])
        .status()
        .map_err(|error| format!("无法启动 Windows Installer（{error}）"))?;
    match status.code() {
        Some(0) => Ok("Windows Installer 报告卸载完成。".into()),
        Some(3010) => Ok("Windows Installer 报告卸载完成，需要手动重启 Windows。".into()),
        Some(1601) => Err(
            "当前进程无法访问 Windows Installer 服务（1601）。可前往 Windows 已安装的应用重试。"
                .into(),
        ),
        Some(1602) => Err("已在 Windows Installer 中取消卸载（1602）。".into()),
        _ => Err(format!("Windows Installer 未能完成卸载（{status}）。")),
    }
}

fn local_fixed_path(location: &str) -> Option<&Path> {
    let location = location.trim();
    let location = location
        .strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .unwrap_or(location);
    if location.contains(['"', '\0']) {
        return None;
    }
    let path = Path::new(location);
    let mut components = path.components();
    let Component::Prefix(prefix) = components.next()? else {
        return None;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return None;
    };
    if components.next() != Some(Component::RootDir)
        || !components.all(
            |part| matches!(part, Component::Normal(name) if !name.to_string_lossy().contains(':')),
        )
    {
        return None;
    }
    let drive = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
    const DRIVE_FIXED: u32 = 3;
    (unsafe { GetDriveTypeW(drive.as_ptr()) } == DRIVE_FIXED).then_some(path)
}

pub fn open_install_location(location: &str) -> Result<String, String> {
    let path = local_fixed_path(location).ok_or("此记录没有可打开的本地安装目录。")?;
    if !software().iter().any(|entry| entry.location == location) {
        return Err("安装目录已不在当前软件清单中，请重新打开软件管理。".into());
    }
    open_local_directory(path)?;
    Ok("已请求资源管理器打开安装目录。".into())
}

fn open_local_directory(path: &Path) -> Result<(), String> {
    let _guards = root_handle(path).map_err(|error| format!("无法读取目录（{error}）"))?;
    let explorer = system_directory()?.with_file_name("explorer.exe");
    // Explorer misreads quoted arguments with an escaped trailing separator.
    let directory: PathBuf = path.components().collect();
    Command::new(explorer)
        .arg(directory)
        .spawn()
        .map_err(|error| format!("无法启动资源管理器（{error}）"))?;
    Ok(())
}

#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Tool {
    Power,
    Network,
    Dns,
    Sfc,
    Dism,
    Disk,
    Adapters,
    Gpu,
    Nvidia,
    Storage,
    RecycleItems,
    UpdateState,
    Scheduled,
    Apps,
    Update,
}

const SCHEDULED_QUERY: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Read-ComFolder($folder) {
    $states = @('Unknown','Disabled','Queued','Ready','Running')
    try {
        $tasks = $folder.GetTasks(1)
        $script:readFolders += 1
    } catch {
        $script:incomplete = $true
        $tasks = @()
    }
    foreach ($task in $tasks) {
        try { $definition = $task.Definition }
        catch {
            $script:incomplete = $true
            continue
        }
        $triggers = @(foreach ($trigger in $definition.Triggers) {
            switch ([int]$trigger.Type) {
                8 { @{ kind = 'boot'; enabled = $trigger.Enabled } }
                9 { @{ kind = 'logon'; enabled = $trigger.Enabled } }
            }
        })
        if ($triggers.Count -eq 0) { continue }
        $actions = @(foreach ($action in $definition.Actions) {
            switch ([int]$action.Type) {
                0 { @{ kind = 'exec'; execute = $action.Path; working_directory = $action.WorkingDirectory } }
                5 { @{ kind = 'com_handler'; class_id = $action.ClassId } }
                default { @{ kind = 'other' } }
            }
        })
        $path = $task.Path
        @{ name = $task.Name; path = $path.Substring(0, $path.LastIndexOf('\') + 1);
           state = [string]$states[[int]$task.State]; enabled = $task.Enabled;
           triggers = $triggers; actions = $actions }
    }
    try { $children = $folder.GetFolders(0) }
    catch {
        $script:incomplete = $true
        return
    }
    foreach ($child in $children) { Read-ComFolder $child }
}
try {
    $scheduledTasks = @(Get-ScheduledTask)
} catch {
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $script:incomplete = $false
    $script:readFolders = 0
    try { $root = $service.GetFolder('\') }
    catch { throw ('Windows Task Scheduler task folders could not be read: ' + $_.Exception.Message) }
    $rows = @(Read-ComFolder $root | Sort-Object { $_.path },{ $_.name })
    if ($script:readFolders -eq 0) { throw 'Windows Task Scheduler task folders could not be read.' }
    ConvertTo-Json -InputObject @{tasks = $rows; incomplete = $script:incomplete} -Depth 8 -Compress
    return
}
$rows = @(foreach ($task in ($scheduledTasks | Sort-Object TaskPath,TaskName)) {
    $triggers = @(foreach ($trigger in $task.Triggers) {
        switch ($trigger.CimClass.CimClassName) {
            'MSFT_TaskBootTrigger'  { @{ kind = 'boot'; enabled = $trigger.Enabled } }
            'MSFT_TaskLogonTrigger' { @{ kind = 'logon'; enabled = $trigger.Enabled } }
        }
    })
    if ($triggers.Count -eq 0) { continue }
    $actions = @(foreach ($action in $task.Actions) {
        switch ($action.CimClass.CimClassName) {
            'MSFT_TaskExecAction' {
                @{ kind = 'exec'; execute = $action.Execute; working_directory = $action.WorkingDirectory }
            }
            'MSFT_TaskComHandlerAction' { @{ kind = 'com_handler'; class_id = $action.ClassId } }
            default { @{ kind = [string]$action.CimClass.CimClassName } }
        }
    })
    @{ name = $task.TaskName; path = $task.TaskPath; state = [string]$task.State;
       enabled = $task.Settings.Enabled; triggers = $triggers; actions = $actions }
})
ConvertTo-Json -InputObject @{tasks = $rows; incomplete = $false} -Depth 8 -Compress
"#;

const GPU_QUERY: &str = r#"
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$controllers=@(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion)
$memory=$null
$peak=$null
try {
  $memory=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory |
    Where-Object Name -ne '_Total' | Select-Object Name,DedicatedUsage,SharedUsage)
} catch {}
try {
  $engines=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine |
    Where-Object Name -Match '^pid_[0-9]+_')
  $peak=$engines | Group-Object { $_.Name -replace '^pid_[0-9]+_','' } |
    ForEach-Object {
      $load=($_.Group | Measure-Object UtilizationPercentage -Sum).Sum
      [pscustomobject]@{Name=$_.Name;Load=[math]::Min(100,$load)}
    } | Sort-Object Load -Descending | Select-Object -First 1
} catch {}
[pscustomobject]@{controllers=$controllers;memory=$memory;peak=$peak} | ConvertTo-Json -Depth 4 -Compress
"#;

const STORAGE_QUERY: &str = r#"
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$diskNumbers=@(try { Get-Disk | Where-Object { ![string]::IsNullOrWhiteSpace($_.UniqueId) } } catch {})
$physical=@(Get-PhysicalDisk)
$disks=@($physical | ForEach-Object {
    $disk=$_
    $values=$null
    $errorText=$null
    try {
        $values=Get-StorageReliabilityCounter -PhysicalDisk $disk |
            Select-Object -First 1 Temperature,Wear,PowerOnHours,ReadErrorsUncorrected,WriteErrorsUncorrected
    } catch {
        $errorText=$_.Exception.Message
    }
    $matching=@($diskNumbers | Where-Object { $_.UniqueId -eq $disk.UniqueId -and $_.BusType -eq $disk.BusType })
    $mapping=$null
    if ($matching.Count -eq 1 -and @($physical | Where-Object { $_.UniqueId -eq $disk.UniqueId }).Count -eq 1) {
        $mapping=$matching[0]
    }
    $volumes=$null
    $volumeError=$null
    if ($null -ne $mapping -and $mapping.BusType -in @('NVMe','SATA','SAS','ATA','USB','SD','MMC')) {
        try {
            $volumes=@(Get-Partition -DiskNumber $mapping.Number | Where-Object { [string]$_.DriveLetter -match '^[A-Z]$' } | ForEach-Object {
                $volume=Get-Volume -Partition $_
                if ($null -ne $volume -and $volume.Size -gt 0 -and $null -ne $volume.SizeRemaining -and $volume.SizeRemaining -le $volume.Size) {
                    [pscustomobject]@{ drive=[string]$volume.DriveLetter; size=$volume.Size; free=$volume.SizeRemaining }
                }
            } | Sort-Object drive -Unique)
        } catch {
            $volumeError=$_.Exception.Message
        }
    }
    [pscustomobject]@{
        id=[string]$disk.DeviceId; name=$disk.FriendlyName; media=[string]$disk.MediaType; bus=[string]$disk.BusType;
        health=[string]$disk.HealthStatus; size=$disk.Size; reliability=$values; error=$errorText
        nvme_disk_number=if ($null -ne $mapping -and $disk.BusType -eq 'NVMe') { $mapping.Number } else { $null }
        volumes=$volumes; volume_error=$volumeError
    }
})
ConvertTo-Json -InputObject $disks -Depth 4 -Compress
"#;

const RECYCLE_ITEMS_QUERY: &str = r#"
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$shell=New-Object -ComObject Shell.Application
$folder=$shell.NameSpace(10)
if ($null -eq $folder) { throw 'Windows did not expose the Recycle Bin folder' }
$items=$folder.Items()
$rows=@(for ($i=0; $i -lt [Math]::Min(100,$items.Count); $i++) {
    $item=$items.Item($i)
    if ($null -eq $item) { continue }
    $size=$item.ExtendedProperty('System.Size')
    $deleted=$item.ExtendedProperty('System.Recycle.DateDeleted')
    $origin=$item.ExtendedProperty('System.Recycle.DeletedFrom')
    [pscustomobject]@{
        name=[string]$item.Name;
        original=if ($origin -is [string]) { $origin } else { $null };
        bytes=if ($size -is [uint64] -or $size -is [long] -or $size -is [int]) { $size } else { $null };
        deleted=if ($deleted -is [datetime]) { $deleted.ToString('yyyy-MM-dd HH:mm:ss') } else { $null }
    }
})
ConvertTo-Json -InputObject $rows -Depth 3 -Compress
"#;

const UPDATE_STATE_QUERY: &str = r#"
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$pending=$null
$restart=$null
$errorText=$null
try { $info=New-Object -ComObject Microsoft.Update.SystemInfo; $restart=[bool]$info.RebootRequired } catch { $errorText=$_.Exception.Message }
try {
    $session=New-Object -ComObject Microsoft.Update.Session
    $searcher=$session.CreateUpdateSearcher()
    $searcher.Online=$false
    $result=$searcher.Search("IsInstalled=0 and IsHidden=0 and Type='Software'")
    if ($result.ResultCode -eq 2) { $pending=[int]$result.Updates.Count }
    else { $errorText="Windows Update 查询结果代码 $($result.ResultCode)" }
} catch { $errorText=$_.Exception.Message }
[pscustomobject]@{reboot_required=$restart; cached_pending=$pending; error=$errorText} | ConvertTo-Json -Compress
"#;

pub fn recycle_summary() -> Result<(i64, i64), String> {
    use windows_sys::Win32::UI::Shell::{SHQUERYRBINFO, SHQueryRecycleBinW};
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    let result = unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut info) };
    if result < 0 {
        return Err(format!("Windows 回收站查询失败（0x{:08X}）", result as u32));
    }
    Ok((info.i64NumItems, info.i64Size))
}

pub fn open_recycle_bin() -> Result<String, String> {
    open_uri("shell:RecycleBinFolder").map(|_| "已请求打开 Windows 回收站".to_owned())
}

/// Callback that receives streamed lines from a running Windows tool.
type Notify<'a> = &'a (dyn Fn(&str, String) + Sync);

impl Tool {
    pub fn administrator_command(self) -> Option<(&'static str, &'static [&'static str])> {
        match self {
            Self::Sfc => Some(("sfc.exe", &["/verifyonly"])),
            Self::Dism => Some(("Dism.exe", &["/Online", "/Cleanup-Image", "/CheckHealth"])),
            Self::Disk => Some(("chkdsk.exe", &[])),
            Self::Dns => Some(("ipconfig.exe", &["/flushdns"])),
            _ => None,
        }
    }

    pub fn run_elevated(
        self,
        owner: windows_sys::Win32::Foundation::HWND,
    ) -> Result<String, String> {
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
        };
        use windows_sys::Win32::{
            Foundation::ERROR_CANCELLED,
            System::Threading::{GetExitCodeProcess, INFINITE, WaitForSingleObject},
            UI::{
                Shell::{
                    SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
                    SHELLEXECUTEINFOW, ShellExecuteExW,
                },
                WindowsAndMessaging::SW_SHOWNORMAL,
            },
        };
        let (name, args) = self
            .administrator_command()
            .ok_or("此工具不支持请求管理员权限")?;
        let directory = system_directory()?;
        let wide = |value: &OsStr| value.encode_wide().chain(Some(0)).collect::<Vec<_>>();
        let executable = wide(directory.join(name).as_os_str());
        let cwd = wide(directory.as_os_str());
        let parameters = wide(OsStr::new(&args.join(" ")));
        let verb = wide(OsStr::new("runas"));
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }
            .ok()
            .map_err(|error| error.to_string())?;
        let apartment = Apartment;
        let mut launch = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            hwnd: owner,
            lpVerb: verb.as_ptr(),
            lpFile: executable.as_ptr(),
            lpParameters: parameters.as_ptr(),
            lpDirectory: cwd.as_ptr(),
            nShow: SW_SHOWNORMAL,
            ..Default::default()
        };
        if unsafe { ShellExecuteExW(&mut launch) } == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
                return Err("已取消 Windows 管理员授权".into());
            }
            return Err(format!("Windows 未能启动管理员操作（{error}）"));
        }
        drop(apartment);
        let process = Handle(launch.hProcess);
        if process.0.is_null() || unsafe { WaitForSingleObject(process.0, INFINITE) } != 0 {
            return Err("无法确认管理员操作进程的退出状态".into());
        }
        let mut code = 0;
        if unsafe { GetExitCodeProcess(process.0, &mut code) } == 0 {
            return Err("Windows 未返回管理员操作退出码".into());
        }
        if code != 0 {
            return Err(format!(
                "Windows 工具已退出，退出码 {code}。详情由独立控制台显示。"
            ));
        }
        Ok("Windows 工具已退出，退出码 0。详情由独立控制台显示。".into())
    }

    pub fn health_key(self) -> Option<&'static str> {
        match self {
            Self::Sfc => Some("sfc"),
            Self::Dism => Some("dism"),
            Self::Storage => Some("storage"),
            Self::UpdateState => Some("update"),
            Self::Power => Some("power"),
            _ => None,
        }
    }

    pub fn modifies(self) -> bool {
        matches!(self, Self::Dns)
    }

    pub fn run(self) -> Result<String, String> {
        self.run_with_output(None)
    }

    pub fn run_streamed(self, notify: Notify<'_>) -> Result<String, String> {
        self.run_with_output(Some(notify))
    }

    fn run_with_output(self, notify: Option<Notify<'_>>) -> Result<String, String> {
        let administrator = self.administrator_command();
        if administrator.is_some() && !elevated()? {
            return Err(
                "需要 Windows 管理员令牌。可在系统工具箱中为本次操作单独申请管理员权限。".into(),
            );
        }
        let (exe, args): (&str, &[&str]) = match self {
            Self::Power => ("powercfg.exe", &["/getactivescheme"]),
            Self::Network => ("ipconfig.exe", &["/all"]),
            Self::Sfc | Self::Dism | Self::Disk | Self::Dns => {
                administrator.expect("administrator command")
            }
            Self::Adapters => ("getmac.exe", &["/v", "/fo", "list"]),
            Self::Gpu => (
                r"WindowsPowerShell\v1.0\powershell.exe",
                &["-NoProfile", "-NonInteractive", "-Command", GPU_QUERY],
            ),
            Self::Storage => (
                r"WindowsPowerShell\v1.0\powershell.exe",
                &["-NoProfile", "-NonInteractive", "-Command", STORAGE_QUERY],
            ),
            Self::RecycleItems => (
                r"WindowsPowerShell\v1.0\powershell.exe",
                &[
                    "-NoProfile",
                    "-NonInteractive",
                    "-Sta",
                    "-Command",
                    RECYCLE_ITEMS_QUERY,
                ],
            ),
            Self::UpdateState => (
                r"WindowsPowerShell\v1.0\powershell.exe",
                &[
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    UPDATE_STATE_QUERY,
                ],
            ),
            Self::Nvidia => (
                "nvidia-smi.exe",
                &[
                    "--query-gpu=name,temperature.gpu,clocks.current.graphics,utilization.gpu,memory.used,memory.total",
                    "--format=csv,noheader,nounits",
                ],
            ),
            Self::Scheduled => (
                r"WindowsPowerShell\v1.0\powershell.exe",
                &["-NoProfile", "-NonInteractive", "-Command", SCHEDULED_QUERY],
            ),
            Self::Apps => return open_uri("ms-settings:appsfeatures"),
            Self::Update => return open_uri("ms-settings:windowsupdate"),
        };
        let system = system_directory()?;
        let executable = system.join(exe);
        if matches!(self, Self::Nvidia) && !executable.is_file() {
            return Err("Windows 系统目录中没有 NVIDIA 驱动工具，无法读取 NVIDIA 传感器。".into());
        }
        let mut command = Command::new(executable);
        command
            .args(args)
            .current_dir(system)
            .creation_flags(0x08000000);
        let output = match notify {
            Some(notify) => capture_output(&mut command, notify),
            None => command.output(),
        }
        .map_err(|e| e.to_string())?;
        let decoded = format!("{}{}", decode(&output.stdout), decode(&output.stderr));
        let decoded: String = decoded.chars().take(100_000).collect();
        if !output.status.success() {
            return Err(format!("退出状态 {}\n{}", output.status, decoded.trim()));
        }
        if matches!(self, Self::Storage) {
            let mut disks: Vec<serde_json::Map<String, serde_json::Value>> =
                serde_json::from_str(decoded.trim())
                    .map_err(|e| format!("无法解析磁盘清单（{e}）"))?;
            for disk in &mut disks {
                let number = disk
                    .remove("nvme_disk_number")
                    .and_then(|value| value.as_u64());
                if let Some(number) = number.and_then(|number| u32::try_from(number).ok()) {
                    match crate::nvme_health::read(number) {
                        Ok(health) => {
                            disk.insert("nvme".into(), serde_json::json!(health));
                        }
                        Err(error) => {
                            disk.insert("nvme_error".into(), serde_json::json!(error.to_string()));
                        }
                    }
                }
            }
            return serde_json::to_string(&disks).map_err(|e| e.to_string());
        }
        Ok(if decoded.trim().is_empty() {
            "命令执行成功，Windows 未返回文本。".into()
        } else {
            decoded
        })
    }
}

fn capture_output(
    command: &mut Command,
    notify: &(dyn Fn(&str, String) + Sync),
) -> std::io::Result<std::process::Output> {
    use std::io::Read;
    use std::time::{Duration, Instant};

    fn capture(
        mut source: impl Read,
        pipe: &str,
        notify: &(dyn Fn(&str, String) + Sync),
    ) -> std::io::Result<Vec<u8>> {
        const BYTE_LIMIT: usize = 400_000;
        let mut bytes = Vec::new();
        let mut chunk = [0; 4096];
        let mut sent = 0;
        let mut last = None::<Instant>;
        loop {
            let n = match source.read(&mut chunk) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                result => result?,
            };
            let remaining = BYTE_LIMIT - bytes.len();
            bytes.extend_from_slice(&chunk[..n.min(remaining)]);
            if sent < bytes.len()
                && (n == 0 || last.is_none_or(|at| at.elapsed() >= Duration::from_millis(150)))
            {
                notify(pipe, decode(&bytes).chars().take(100_000).collect());
                last = Some(Instant::now());
                sent = bytes.len();
            }
            if n == 0 {
                return Ok(bytes);
            }
        }
    }

    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    std::thread::scope(|threads| {
        let stdout = threads.spawn(|| capture(stdout, "stdout", notify));
        let stderr = threads.spawn(|| capture(stderr, "stderr", notify));
        let status = child.wait()?;
        Ok(std::process::Output {
            status,
            stdout: stdout
                .join()
                .map_err(|_| std::io::Error::other("Windows stdout reader failed"))??,
            stderr: stderr
                .join()
                .map_err(|_| std::io::Error::other("Windows stderr reader failed"))??,
        })
    })
}

fn decode(bytes: &[u8]) -> String {
    if bytes.starts_with(&[255, 254]) || (bytes.get(1) == Some(&0) && bytes.get(3) == Some(&0)) {
        let bytes = bytes.strip_prefix(&[255, 254]).unwrap_or(bytes);
        return String::from_utf16_lossy(
            &bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|n| u16::from_le_bytes(*n))
                .collect::<Vec<_>>(),
        );
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.into();
    }
    // Windows console utilities commonly use the OEM code page.
    unsafe {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MultiByteToWideChar(
                cp: u32,
                flags: u32,
                input: *const u8,
                len: i32,
                out: *mut u16,
                cap: i32,
            ) -> i32;
        }
        let mut wide = vec![0; bytes.len()];
        let count = MultiByteToWideChar(
            1,
            0,
            bytes.as_ptr(),
            bytes.len() as i32,
            wide.as_mut_ptr(),
            wide.len() as i32,
        );
        if count > 0 {
            return String::from_utf16_lossy(&wide[..count as usize]);
        }
    }
    String::from_utf8_lossy(bytes).into()
}

fn open_uri(uri: &str) -> Result<String, String> {
    let uri = wide(OsStr::new(uri));
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            std::ptr::null(),
            uri.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result as isize <= 32 {
        return Err(format!("Windows 设置打开失败（{}）", result as isize));
    }
    Ok("已交给 Windows 设置。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msi_scope_requires_native_evidence_and_never_promotes_a_user_key_to_machine() {
        use windows_sys::Win32::System::ApplicationInstallationAndServicing::*;
        for key in ["系统 64 位", "系统 32 位"] {
            assert_eq!(msi_scope(key, MSIINSTALLCONTEXT_MACHINE), key);
            assert_eq!(msi_scope(key, MSIINSTALLCONTEXT_USERUNMANAGED), "当前用户");
            assert_eq!(msi_scope(key, MSIINSTALLCONTEXT_USERMANAGED), "当前用户");
            assert_eq!(msi_scope(key, 0), "范围未核实");
        }
        assert_eq!(
            msi_scope("当前用户", MSIINSTALLCONTEXT_MACHINE),
            "范围未核实"
        );
    }

    #[test]
    fn game_cpu_uses_delta_and_total_machine_capacity() {
        use std::time::Duration;
        let two = Duration::from_secs(2);
        assert_eq!(process_cpu_percent(7, 20_000_007, two, 4), Some(25.0));
        assert_eq!(process_cpu_percent(8, 8, two, 4), Some(0.0));
        assert_eq!(process_cpu_percent(9, 8, two, 4), None);
        assert_eq!(process_cpu_percent(1, 2, two, 0), None);
        assert_eq!(process_cpu_percent(1, 2, Duration::ZERO, 1), None);
        assert_eq!(process_cpu_percent(0, 40_000_000, two, 1), None);
    }

    #[test]
    fn game_process_reads_the_original_handle_and_resets_after_pause() {
        let pid = std::process::id();
        let handle = unsafe { windows_sys::Win32::System::Threading::GetCurrentProcess() };
        let started = process_started(handle).unwrap();
        assert!(GameProcess::open(pid, started + 1).is_err());
        let mut process = GameProcess::open(pid, started).unwrap();
        let (cpu, working_set) = process.sample(1);
        assert_eq!(cpu, None);
        assert!(working_set.is_some_and(|bytes| bytes > 0));
        process.reset_cpu();
        assert_eq!(process.sample(1).0, None);
    }

    #[test]
    fn startup_score_uses_confirmed_enabled_entries() {
        use StartupActivation::{Disabled, Enabled, Unknown};
        let entry = |activation, target: &str, exists| Startup {
            name: target.into(),
            source: "fixture",
            target: target.into(),
            local_shortcut: false,
            registry_revision: None,
            is_shortcut: false,
            exists,
            executable: None,
            signature: None,
            activation,
        };
        let entries = [
            entry(Enabled, "valid.exe", Some(true)),
            entry(Disabled, "valid.exe", Some(false)),
            entry(Unknown, "missing.exe", Some(false)),
            entry(Enabled, "ambiguous.exe", None),
            entry(Enabled, "missing.exe", Some(false)),
            entry(Enabled, "missing.exe", Some(false)),
        ];
        let check = |item: &Startup| {
            assert!(item.activation != Disabled);
            item.exists
        };
        assert!(
            assess_startup(&entries, || false, |_| panic!("checked after cancellation")).is_none()
        );
        let partial = assess_startup(&entries[..4], || true, check).unwrap();
        assert_eq!(partial.invalid_for_score(), None);
        assert_eq!(partial.disabled, 1);
        assert_eq!(partial.unknown_invalid, 1);
        assert_eq!(partial.duplicates, 0);
        let confirmed = assess_startup(&entries, || true, check).unwrap();
        assert_eq!(confirmed.invalid_for_score(), Some(2));
        assert_eq!(confirmed.duplicates, 1);
    }

    #[test]
    fn emits_windows_output_before_exit_and_keeps_both_pipes() {
        use std::{
            sync::Mutex,
            time::{Duration, Instant},
        };
        let system = system_directory().unwrap();
        let mut command = Command::new(system.join("cmd.exe"));
        command.current_dir(system).creation_flags(0x08000000)
            .args(["/d", "/c"])
            .raw_arg("echo NEXUS_FIRST& ping.exe -n 3 127.0.0.1 >nul& echo NEXUS_LAST& echo NEXUS_ERROR 1>&2");
        let events = Mutex::new(Vec::new());
        let result = capture_output(&mut command, &|pipe, text| {
            events
                .lock()
                .unwrap()
                .push((Instant::now(), pipe.to_owned(), text));
        })
        .unwrap();
        assert!(result.status.success());
        let events = events.into_inner().unwrap();
        let first = events
            .iter()
            .find(|(_, pipe, text)| pipe == "stdout" && text.contains("NEXUS_FIRST"))
            .unwrap();
        let last = events
            .iter()
            .find(|(_, pipe, text)| pipe == "stdout" && text.contains("NEXUS_LAST"))
            .unwrap();
        assert!(!first.2.contains("NEXUS_LAST"));
        assert!(last.0.duration_since(first.0) >= Duration::from_millis(800));
        assert!(decode(&result.stderr).contains("NEXUS_ERROR"));
        assert!(
            events
                .iter()
                .any(|(_, pipe, text)| pipe == "stderr" && text.contains("NEXUS_ERROR"))
        );
    }

    #[test]
    fn startup_shortcut_rejects_external_targets() {
        for name in [
            "../other.lnk",
            r"sub\app.lnk",
            r"C:\test.lnk",
            "app.lnk:ads",
            "app.exe",
        ] {
            assert!(!valid_shortcut(name));
        }
        assert!(valid_shortcut("Example.LNK"));
    }

    #[test]
    fn handle_rename_keeps_exact_names_and_never_overwrites() {
        let root = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!(
                "nexus-rename-test-{}-{}",
                std::process::id(),
                crate::now()
            ));
        fs::create_dir(&root).unwrap();
        for length in 1..=8 {
            let source = root.join("source.lnk");
            let destination = root.join(format!("{}测试.lnk", "x".repeat(length)));
            fs::write(&source, b"original").unwrap();
            fs::write(&destination, b"existing").unwrap();
            let open = inspect(&source, FILE_READ_ATTRIBUTES | DELETE).unwrap();
            assert!(rename_open_file(&open, &destination).is_err());
            assert_eq!(fs::read(&destination).unwrap(), b"existing");
            fs::remove_file(&destination).unwrap();
            rename_open_file(&open, &destination).unwrap();
            drop(open);
            assert!(!source.exists());
            assert_eq!(fs::read(&destination).unwrap(), b"original");
            fs::remove_file(&destination).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn damaged_boost_state_is_never_treated_as_an_absent_plan() {
        let path = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!(
                "boost-state-{}-{}.json",
                std::process::id(),
                crate::now()
            ));
        assert!(BoostState::read(&path).unwrap().is_none());
        for content in [
            "{",
            r#"{"original":"bad","temporary":"bad"}"#,
            r#"{"original":"381b4222-f694-41f0-9685-ff5bb260df2e","temporary":"381b4222-f694-41f0-9685-ff5bb260df2e"}"#,
        ] {
            std::fs::write(&path, content).unwrap();
            assert!(BoostState::read(&path).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
        }
        let plan = BoostState::new("381b4222-f694-41f0-9685-ff5bb260df2e".into()).unwrap();
        std::fs::write(&path, serde_json::to_vec(&plan).unwrap()).unwrap();
        assert!(BoostState::read(&path).unwrap() == Some(plan));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn power_guid_validation_accepts_only_canonical_guids() {
        assert!(valid_power_guid("8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c"));
        assert!(valid_power_guid("89055ef9-89a0-405c-9db8-a4f1ad90bfc8"));
        assert!(!valid_power_guid("8c5e7fda-e8bf-4a96-9a85-a6e23a8c635"));
        assert!(!valid_power_guid("8c5e7fda-e8bf-4a96-9a85-a6e23a8c635z"));
        assert!(!valid_power_guid("; rm -rf /"));
    }
    #[test]
    fn background_selection_only_keeps_idle_user_programs() {
        let program_files = canonical_root("ProgramFiles").expect("Program Files");
        let program = program_files.join("SomeApp").join("helper.exe");
        assert!(!eligible_background(
            "helper.exe",
            &program,
            None,
            64 * 1024 * 1024,
            4242,
            1
        ));
        assert!(eligible_background(
            "helper.exe",
            &program,
            Some(0.1),
            64 * 1024 * 1024,
            4242,
            1
        ));
        assert!(!eligible_background(
            "explorer.exe",
            &program,
            Some(0.1),
            64 * 1024 * 1024,
            4242,
            1
        ));
        assert!(!eligible_background(
            "helper.exe",
            &program,
            Some(40.0),
            64 * 1024 * 1024,
            4242,
            1
        ));
        assert!(!eligible_background(
            "helper.exe",
            &program,
            Some(0.1),
            4 * 1024 * 1024,
            4242,
            1
        ));
        let system = canonical_root("SystemRoot")
            .unwrap()
            .join("System32")
            .join("helper.exe");
        assert!(!eligible_background(
            "helper.exe",
            &system,
            Some(0.1),
            64 * 1024 * 1024,
            4242,
            1
        ));
        assert!(!eligible_background(
            "huorong-tray.exe",
            &program,
            Some(0.1),
            64 * 1024 * 1024,
            4242,
            1
        ));
        let profile = canonical_root("USERPROFILE")
            .unwrap()
            .join("AppData")
            .join("Local")
            .join("SomeApp")
            .join("helper.exe");
        assert!(!eligible_background(
            "helper.exe",
            &profile,
            Some(0.1),
            64 * 1024 * 1024,
            4242,
            1
        ));
    }
}
