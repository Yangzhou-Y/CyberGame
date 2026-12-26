use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_NO_MORE_FILES, GetLastError, HANDLE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::*,
    System::Diagnostics::ToolHelp::*,
};

const REPARSE: u32 = FILE_ATTRIBUTE_REPARSE_POINT;
const MIN_AGE: Duration = Duration::from_secs(48 * 3600);
const MAX_ROOT_ENTRIES: usize = 20_000;
const MAX_CANDIDATES: usize = 40_000;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Group {
    Temporary,
    AppCache,
    BrowserCache,
    Logs,
    Installer,
}

#[derive(Clone, Copy)]
enum Source {
    Temporary,
    Code,
    Edge,
    Chrome,
    Brave,
    Vivaldi,
    Firefox,
    CodeLogs,
    Nsis,
}

impl Source {
    fn group(self) -> Group {
        match self {
            Self::Temporary => Group::Temporary,
            Self::Code => Group::AppCache,
            Self::Edge | Self::Chrome | Self::Brave | Self::Vivaldi | Self::Firefox => {
                Group::BrowserCache
            }
            Self::CodeLogs => Group::Logs,
            Self::Nsis => Group::Installer,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Temporary => "临时文件",
            Self::Code => "Visual Studio Code",
            Self::Edge => "Microsoft Edge",
            Self::Chrome => "Google Chrome",
            Self::Brave => "Brave",
            Self::Vivaldi => "Vivaldi",
            Self::Firefox => "Mozilla Firefox",
            Self::CodeLogs => "Visual Studio Code 会话日志",
            Self::Nsis => "NSIS 临时插件",
        }
    }

    fn executable(self) -> Option<&'static str> {
        match self {
            Self::Temporary | Self::Nsis => None,
            Self::Code | Self::CodeLogs => Some("Code.exe"),
            Self::Edge => Some("msedge.exe"),
            Self::Chrome => Some("chrome.exe"),
            Self::Brave => Some("brave.exe"),
            Self::Vivaldi => Some("vivaldi.exe"),
            Self::Firefox => Some("firefox.exe"),
        }
    }

    fn min_age(self) -> Duration {
        match self {
            Self::CodeLogs | Self::Nsis => Duration::from_secs(7 * 24 * 3600),
            _ => MIN_AGE,
        }
    }

    fn filename_allowed(self, path: &Path) -> bool {
        if self.group() == Group::Temporary {
            return path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("tmp"));
        }
        if matches!(self, Self::CodeLogs | Self::Nsis) {
            let allowed: &[&str] = match self {
                Self::CodeLogs => &[
                    "main.log",
                    "sharedprocess.log",
                    "ptyhost.log",
                    "terminal.log",
                    "network-shared.log",
                ],
                _ => &["System.dll", "nsis_tauri_utils.dll"],
            };
            return path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    allowed
                        .iter()
                        .any(|candidate| name.eq_ignore_ascii_case(candidate))
                });
        }
        if matches!(self, Self::Firefox) {
            return path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.len() == 40
                        && name
                            .bytes()
                            .all(|byte| byte.is_ascii_digit() || (b'A'..=b'F').contains(&byte))
                });
        }
        // Standalone Chromium disk-cache data only. Shared block files, index
        // files, application databases and unknown names are excluded.
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                let hex = |value: &str| value.bytes().all(|byte| byte.is_ascii_hexdigit());
                name.strip_prefix("f_")
                    .is_some_and(|tail| tail.len() == 6 && hex(tail))
                    || name.split_once('_').is_some_and(|(key, stream)| {
                        key.len() == 16 && hex(key) && matches!(stream, "0" | "1" | "s")
                    })
            })
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Identity(u32, u32, u32);

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Fingerprint {
    identity: Identity,
    pub size: u64,
    modified: u64,
}

pub(crate) fn fingerprint(file: &File) -> io::Result<Fingerprint> {
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & REPARSE != 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "文件包含重解析点或不属于普通文件",
        ));
    }
    Ok(Fingerprint {
        identity: identity(file)?,
        size: meta.len(),
        modified: meta.last_write_time(),
    })
}

#[derive(Serialize)]
pub struct Candidate {
    pub id: usize,
    pub path: PathBuf,
    pub size: u64,
    pub modified: u64,
    pub group: Group,
    pub source: &'static str,
    #[serde(skip)]
    policy: Source,
    root: PathBuf,
    #[serde(skip)]
    identity: Identity,
}

#[derive(Serialize)]
pub struct Scan {
    pub files: Vec<Candidate>,
    pub notes: Vec<String>,
    pub progress: ScanProgress,
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct ScanProgress {
    pub roots_done: usize,
    pub roots_total: usize,
    pub entries_checked: usize,
    pub candidates: usize,
}

pub(crate) fn identity(file: &File) -> io::Result<Identity> {
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle() as HANDLE, &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.nNumberOfLinks != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "文件具有多个硬链接",
        ));
    }
    Ok(Identity(
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn allowed(
    source: Source,
    path: &Path,
    metadata: &Metadata,
    min_age: Duration,
    now: SystemTime,
) -> bool {
    metadata.is_file()
        && metadata.file_attributes() & REPARSE == 0
        && source.filename_allowed(path)
        && metadata
            .modified()
            .is_ok_and(|modified| now.duration_since(modified).is_ok_and(|age| age >= min_age))
}

pub(crate) fn root_handle(root: &Path) -> io::Result<Vec<File>> {
    if !root.is_absolute()
        || root
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "目录需要绝对路径且不能包含上级跳转",
        ));
    }
    let ancestors: Vec<_> = root
        .ancestors()
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    let mut guards = Vec::with_capacity(ancestors.len());
    for parent in ancestors.into_iter().rev() {
        let handle = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(parent)?;
        let meta = handle.metadata()?;
        if !meta.is_dir() || meta.file_attributes() & REPARSE != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "目录包含重解析点",
            ));
        }
        guards.push(handle);
    }
    Ok(guards)
}

pub(crate) fn inspect(path: &Path, access: u32) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

fn standard_profile(name: &str) -> bool {
    name == "Default"
        || name.strip_prefix("Profile ").is_some_and(|number| {
            !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
        })
}

fn firefox_profile(name: &str) -> bool {
    name.split_once('.').is_some_and(|(salt, label)| {
        salt.len() == 8
            && salt
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
            && !label.is_empty()
            && label
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    })
}

fn code_session(name: &str) -> bool {
    name.split_once('T').is_some_and(|(date, time)| {
        date.len() == 8
            && time.len() == 6
            && date
                .bytes()
                .chain(time.bytes())
                .all(|byte| byte.is_ascii_digit())
    })
}

fn nsis_directory(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let Some(stem) = name
        .strip_prefix("ns")
        .and_then(|name| name.strip_suffix(".tmp"))
    else {
        return false;
    };
    let mut bytes = stem.bytes();
    (2..=5).contains(&stem.len())
        && bytes.next().is_some_and(|byte| byte.is_ascii_lowercase())
        && bytes.all(|byte| byte.is_ascii_hexdigit())
}

fn child_directories(root: &Path, accept: fn(&str) -> bool) -> Vec<PathBuf> {
    let Ok(_guard) = root_handle(root) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| {
            entry.file_type().is_ok_and(|kind| kind.is_dir())
                && entry.file_name().to_str().is_some_and(accept)
        })
        .map(|entry| entry.path())
        .collect()
}

fn roots(group: Option<Group>) -> Vec<(Source, PathBuf)> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let mut roots = Vec::new();
    if group.is_none_or(|group| group == Group::Logs)
        && let Some(roaming) = std::env::var_os("APPDATA")
    {
        roots.extend(
            child_directories(&PathBuf::from(roaming).join(r"Code\logs"), code_session)
                .into_iter()
                .map(|path| (Source::CodeLogs, path)),
        );
    }
    if group.is_none_or(|group| group == Group::Installer)
        && let Some(local) = &local
    {
        roots.extend(
            child_directories(&local.join("Temp"), nsis_directory)
                .into_iter()
                .map(|path| (Source::Nsis, path)),
        );
    }
    if group.is_none_or(|group| group == Group::Temporary) {
        roots.extend(
            [
                local.as_ref().map(|path| path.join("Temp")),
                std::env::var_os("SystemRoot").map(|path| PathBuf::from(path).join("Temp")),
            ]
            .into_iter()
            .flatten()
            .map(|root| (Source::Temporary, root)),
        );
    }
    if group.is_none_or(|group| group == Group::AppCache)
        && let Some(roaming) = std::env::var_os("APPDATA")
    {
        roots.push((
            Source::Code,
            PathBuf::from(roaming).join(r"Code\Cache\Cache_Data"),
        ));
    }
    if group.is_none_or(|group| group == Group::BrowserCache)
        && let Some(local) = local
    {
        for (source, relative) in [
            (Source::Edge, r"Microsoft\Edge\User Data"),
            (Source::Chrome, r"Google\Chrome\User Data"),
            (Source::Brave, r"BraveSoftware\Brave-Browser\User Data"),
            (Source::Vivaldi, r"Vivaldi\User Data"),
        ] {
            let base = local.join(relative);
            let Ok(_guard) = root_handle(&base) else {
                continue;
            };
            if let Ok(profiles) = fs::read_dir(base) {
                roots.extend(
                    profiles
                        .flatten()
                        .filter(|entry| entry.file_name().to_str().is_some_and(standard_profile))
                        .map(|entry| (source, entry.path().join(r"Cache\Cache_Data"))),
                );
            }
        }
        roots.extend(
            child_directories(&local.join(r"Mozilla\Firefox\Profiles"), firefox_profile)
                .into_iter()
                .map(|profile| (Source::Firefox, profile.join(r"cache2\entries"))),
        );
    }
    roots
}

pub fn scan(group: Option<Group>) -> Scan {
    scan_with_progress(group, |_| true).expect("uninterrupted scan")
}

pub fn scan_with_progress(
    group: Option<Group>,
    mut keep_scanning: impl FnMut(Option<ScanProgress>) -> bool,
) -> Option<Scan> {
    let mut scan = scan_roots(roots(group), &mut keep_scanning)?;
    if scan
        .files
        .iter()
        .any(|file| file.policy.executable().is_some())
        && crate::windows::low_integrity() != Some(false)
    {
        scan.notes
            .push("当前 Windows 令牌无法确认应用已退出，相关缓存和日志仅供预览。".into());
    }
    Some(scan)
}

fn scan_roots(
    roots: Vec<(Source, PathBuf)>,
    mut keep_scanning: impl FnMut(Option<ScanProgress>) -> bool,
) -> Option<Scan> {
    let mut scan = Scan {
        files: Vec::new(),
        notes: Vec::new(),
        progress: ScanProgress {
            roots_total: roots.len(),
            ..ScanProgress::default()
        },
    };
    let mut last_update = Instant::now();
    if !keep_scanning(Some(scan.progress)) {
        return None;
    }
    for (policy, root) in roots {
        scan_root(
            policy,
            &root,
            &mut scan,
            &mut last_update,
            &mut keep_scanning,
        )?;
        scan.progress.roots_done += 1;
        if !keep_scanning(Some(scan.progress)) {
            return None;
        }
        if scan.files.len() >= MAX_CANDIDATES {
            scan.notes
                .push("扫描达到单次 40,000 个候选的上限，可按类别重新扫描。".into());
            break;
        }
    }
    scan.files.sort_by_key(|f| std::cmp::Reverse(f.size));
    keep_scanning(None).then_some(scan)
}

fn scan_root(
    policy: Source,
    root: &Path,
    scan: &mut Scan,
    last_update: &mut Instant,
    keep_scanning: &mut impl FnMut(Option<ScanProgress>) -> bool,
) -> Option<()> {
    let _guard = match root_handle(root) {
        Ok(guard) => guard,
        Err(e) => {
            if e.kind() != io::ErrorKind::NotFound || policy.group() == Group::Temporary {
                scan.notes.push(format!("{} · {e}", root.display()));
            }
            return Some(());
        }
    };
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) => {
            scan.notes.push(format!("{} · {e}", root.display()));
            return Some(());
        }
    };
    for (index, entry) in entries.enumerate() {
        if scan.files.len() >= MAX_CANDIDATES {
            break;
        }
        if index == MAX_ROOT_ENTRIES {
            scan.notes.push(format!(
                "{} · 此目录仅检查前 20,000 项，扫描结果不完整。",
                root.display()
            ));
            break;
        }
        let report = last_update.elapsed() >= Duration::from_millis(150);
        if !keep_scanning(report.then_some(scan.progress)) {
            return None;
        }
        if report {
            *last_update = Instant::now();
        }
        let Ok(entry) = entry else { continue };
        scan.progress.entries_checked += 1;
        let path = entry.path();
        if policy.filename_allowed(&path)
            && let Ok(file) = inspect(&path, FILE_READ_ATTRIBUTES)
            && let Ok(meta) = file.metadata()
            && allowed(policy, &path, &meta, policy.min_age(), SystemTime::now())
            && let Ok(identity) = identity(&file)
        {
            scan.files.push(Candidate {
                id: scan.files.len(),
                size: meta.len(),
                modified: meta.last_write_time(),
                group: policy.group(),
                source: policy.label(),
                policy,
                path,
                root: root.to_owned(),
                identity,
            });
            scan.progress.candidates += 1;
        }
    }
    Some(())
}

impl Candidate {
    // For previews only. open_validated repeats this check on the actual file.
    pub(crate) fn check_owner_closed(&self) -> io::Result<()> {
        require_closed(self.policy)
    }

    pub fn audit_action(&self) -> &'static str {
        match self.group {
            Group::Temporary => "删除临时文件",
            Group::AppCache => "删除应用缓存",
            Group::BrowserCache => "删除浏览器缓存",
            Group::Logs => "删除旧应用日志",
            Group::Installer => "清理安装器临时文件",
        }
    }

    pub fn remove(&self) -> io::Result<()> {
        self.remove_with_age(self.policy.min_age())
    }

    fn remove_with_age(&self, min_age: Duration) -> io::Result<()> {
        let (_guard, file) = self.open_validated(min_age)?;
        delete_open_file(&file)
    }

    pub(crate) fn open_for_quarantine(&self) -> io::Result<(Vec<File>, File)> {
        self.open_validated(self.policy.min_age())
    }

    fn open_validated(&self, min_age: Duration) -> io::Result<(Vec<File>, File)> {
        let _guard = root_handle(&self.root)?;
        if self.path.parent() != Some(self.root.as_path()) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "文件超出扫描范围",
            ));
        }
        let file = inspect(&self.path, FILE_READ_ATTRIBUTES | DELETE)?;
        let meta = file.metadata()?;
        if !allowed(self.policy, &self.path, &meta, min_age, SystemTime::now())
            || identity(&file)? != self.identity
            || meta.len() != self.size
            || meta.last_write_time() != self.modified
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "文件在扫描后发生变化",
            ));
        }
        self.check_owner_closed()?;
        Ok((_guard, file))
    }
}

pub(crate) fn restore_guards(path: &Path) -> io::Result<Vec<File>> {
    let (policy, root) = roots(None)
        .into_iter()
        .find(|(policy, root)| path.parent() == Some(root) && policy.filename_allowed(path))
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::PermissionDenied, "原路径已超出当前清理范围")
        })?;
    require_closed(policy)?;
    root_handle(&root)
}

fn require_closed(source: Source) -> io::Result<()> {
    let Some(executable) = source.executable() else {
        return Ok(());
    };
    if process_running(executable)? {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            format!("{} 正在运行，请完全退出后重试", source.label()),
        ));
    }
    if crate::windows::low_integrity() != Some(false) {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            format!(
                "无法确认 {} 已退出，当前 Windows 令牌限制了进程读取。",
                source.label()
            ),
        ));
    }
    Ok(())
}

pub(crate) fn delete_open_file(file: &File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as HANDLE,
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

struct SnapshotHandle(HANDLE);

impl Drop for SnapshotHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn process_running(name: &str) -> io::Result<bool> {
    let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = SnapshotHandle(raw);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snapshot.0, &mut entry) } == 0 {
        return Err(io::Error::last_os_error());
    }
    loop {
        let len = entry
            .szExeFile
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(entry.szExeFile.len());
        if String::from_utf16_lossy(&entry.szExeFile[..len]).eq_ignore_ascii_case(name) {
            return Ok(true);
        }
        if unsafe { Process32NextW(snapshot.0, &mut entry) } == 0 {
            return if unsafe { GetLastError() } == ERROR_NO_MORE_FILES {
                Ok(false)
            } else {
                Err(io::Error::last_os_error())
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_scan_does_not_visit_remaining_directories() {
        let roots = vec![
            (Source::Temporary, PathBuf::from(r"C:\missing-scan-fixture")),
            (
                Source::Temporary,
                PathBuf::from(r"C:\unvisited-scan-fixture"),
            ),
        ];
        let mut reported = Vec::new();
        let result = scan_roots(roots, |progress| {
            if let Some(progress) = progress {
                assert_eq!(progress.roots_total, 2);
                reported.push(progress.roots_done);
                return progress.roots_done == 0;
            }
            true
        });
        assert!(result.is_none());
        assert_eq!(reported, [0, 1]);
    }

    #[test]
    fn refuses_replaced_paths_and_preserves_document_files() {
        let root = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("nexus-clean-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("sample.tmp");
        let retained = root.join("original.tmp");
        let doc = root.join("document.txt");
        fs::write(&path, "old").unwrap();
        fs::write(&doc, "keep").unwrap();
        assert!(!allowed(
            Source::Temporary,
            &doc,
            &fs::metadata(&doc).unwrap(),
            Duration::ZERO,
            SystemTime::now()
        ));
        let file = inspect(&path, FILE_READ_ATTRIBUTES).unwrap();
        let meta = file.metadata().unwrap();
        let candidate = Candidate {
            id: 0,
            path: path.clone(),
            size: meta.len(),
            modified: meta.last_write_time(),
            group: Group::Temporary,
            source: Source::Temporary.label(),
            policy: Source::Temporary,
            root: root.clone(),
            identity: identity(&file).unwrap(),
        };
        drop(file);
        fs::rename(&path, &retained).unwrap();
        fs::write(&path, "new").unwrap();
        assert!(candidate.remove_with_age(Duration::ZERO).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        fs::remove_file(&path).unwrap();
        fs::rename(&retained, &path).unwrap();
        candidate.remove_with_age(Duration::ZERO).unwrap();
        assert!(!path.exists());
        assert!(doc.exists());
        fs::remove_file(doc).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn cache_policy_accepts_only_standalone_data_in_standard_profiles() {
        for invalid in [
            "Cookies",
            "Login Data",
            "Preferences",
            "data_0",
            "index",
            "f_000001.sqlite",
            "0123456789abcdef_2",
            "0123456789abcdef_0.tmp",
        ] {
            assert!(!Source::Edge.filename_allowed(Path::new(invalid)));
        }
        assert!(Source::Edge.filename_allowed(Path::new("f_000001")));
        assert!(Source::Code.filename_allowed(Path::new("0123456789abcdef_0")));
        assert!(standard_profile("Default"));
        assert!(standard_profile("Profile 12"));
        assert!(!standard_profile("Profile ../Default"));
        assert!(firefox_profile("a1b2c3d4.default-release"));
        assert!(!firefox_profile("a1b2c3d4."));
        assert!(!firefox_profile("a1b2c3d4.default.exe"));
        assert!(
            Source::Firefox.filename_allowed(Path::new("0123456789ABCDEF0123456789ABCDEF01234567"))
        );
        assert!(
            !Source::Firefox
                .filename_allowed(Path::new("0123456789abcdef0123456789abcdef01234567"))
        );
        assert!(!Source::Firefox.filename_allowed(Path::new("cookies.sqlite")));
    }

    #[test]
    fn known_logs_and_installer_residue_use_fixed_roots_names_and_age() {
        assert!(code_session("20260102T123456"));
        assert!(!code_session("20260102T12"));
        assert!(nsis_directory("nsa03AB.tmp"));
        for name in ["nstuff.tmp", "ns.tmp", "nsa01234.tmp", "nsa99.tmp.exe"] {
            assert!(!nsis_directory(name));
        }
        assert!(Source::CodeLogs.filename_allowed(Path::new("sharedprocess.log")));
        assert!(!Source::CodeLogs.filename_allowed(Path::new("userDataSync.log")));
        assert!(Source::Nsis.filename_allowed(Path::new("nsis_tauri_utils.dll")));
        assert!(!Source::Nsis.filename_allowed(Path::new("installer.exe")));
        assert!(Source::CodeLogs.min_age() > MIN_AGE && Source::Nsis.min_age() > MIN_AGE);
    }
}
