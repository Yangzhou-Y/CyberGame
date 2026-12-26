use crate::{cleaner, monitor::Process, windows};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::{
    Foundation::GENERIC_READ,
    Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW},
};
use winreg::{RegKey, enums::*};

#[derive(Serialize)]
pub struct Match<Id> {
    pid: u32,
    started: u64,
    title: String,
    app_id: Id,
}

struct Installation<Id> {
    directory: String,
    title: String,
    app_id: Id,
}

#[derive(Serialize)]
pub struct Detection<Id> {
    catalog_read: bool,
    installations: usize,
    matches: Vec<Match<Id>>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
pub struct CatalogGame {
    pub platform: String,
    pub title: String,
    pub app_id: String,
}

// Record only the catalog label, never a path or an identity supplied by the UI.
// Give Steam the same precedence as the game picker for dual registrations.
pub fn identify(process: &mut Process) -> Option<CatalogGame> {
    process.path.as_ref()?;
    let single = std::slice::from_mut(process);
    if let Some(game) = detect(single).matches.pop() {
        return Some(CatalogGame {
            platform: "Steam".into(),
            title: game.title,
            app_id: game.app_id.to_string(),
        });
    }
    detect_epic(single).matches.pop().map(|game| CatalogGame {
        platform: "Epic".into(),
        title: game.title,
        app_id: game.app_id,
    })
}

pub fn detect(processes: &mut [Process]) -> Detection<u32> {
    let steam = [
        (
            HKEY_CURRENT_USER,
            r"Software\Valve\Steam",
            "SteamPath",
            KEY_READ,
        ),
        (
            HKEY_LOCAL_MACHINE,
            r"Software\Valve\Steam",
            "InstallPath",
            KEY_READ | KEY_WOW64_32KEY,
        ),
    ]
    .into_iter()
    .find_map(|(hive, key, name, flags)| {
        RegKey::predef(hive)
            .open_subkey_with_flags(key, flags)
            .ok()?
            .get_value::<String, _>(name)
            .ok()
            .map(PathBuf::from)
            .filter(|path| fixed_drive(path))
    });
    let (catalog_read, installations) =
        steam.map_or_else(|| (false, Vec::new()), |root| scan(&root));
    let matches = match_installations(&installations, processes, false);
    Detection {
        catalog_read,
        installations: installations.len(),
        matches,
    }
}

fn match_installations<Id: Clone>(
    installations: &[Installation<Id>],
    processes: &mut [Process],
    exact: bool,
) -> Vec<Match<Id>> {
    processes
        .iter_mut()
        .filter_map(|process| {
            if installations.is_empty() {
                return None;
            }
            if process.path.is_none() {
                process.path = windows::process_image(process.pid, process.started);
            }
            let target = process.path.as_deref()?;
            if !exact && is_unity_crash_handler(target) {
                return None;
            }
            let key = path_key(target)?;
            let app = installations.iter().find(|app| {
                if exact {
                    key == app.directory
                } else {
                    key.starts_with(&app.directory)
                }
            })?;
            cleaner::root_handle(target.parent()?).ok()?;
            Some(Match {
                pid: process.pid,
                started: process.started,
                title: app.title.clone(),
                app_id: app.app_id.clone(),
            })
        })
        .collect()
}

fn is_unity_crash_handler(target: &Path) -> bool {
    target
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            name.eq_ignore_ascii_case("UnityCrashHandler64.exe")
                || name.eq_ignore_ascii_case("UnityCrashHandler32.exe")
        })
}

pub fn detect_epic(processes: &mut [Process]) -> Detection<String> {
    let (legacy_read, legacy) = std::env::var_os("ProgramData").map_or_else(
        || (false, Vec::new()),
        |base| scan_epic(&PathBuf::from(base).join(r"Epic\EpicGamesLauncher\Data\Manifests")),
    );
    let registered = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Epic Games\EpicGamesLauncher")
        .and_then(|key| key.get_value::<String, _>("AppDataPath"))
        .ok()
        .map(PathBuf::from);
    let standard = std::env::var_os("LOCALAPPDATA")
        .map(|base| PathBuf::from(base).join("com.epicgames.eglv2"));
    let preview = registered
        .into_iter()
        .chain(standard)
        .find_map(|root| scan_epic_preview(&root));
    let catalog_read = legacy_read || preview.is_some();
    // When both catalogs register the same executable, retain the legacy display name.
    let mut by_executable = BTreeMap::new();
    for installation in legacy.into_iter().chain(preview.into_iter().flatten()) {
        by_executable
            .entry(installation.directory.clone())
            .or_insert(installation);
    }
    let installations: Vec<_> = by_executable.into_values().collect();
    Detection {
        catalog_read,
        installations: installations.len(),
        matches: match_installations(&installations, processes, true),
    }
}

#[derive(Deserialize)]
struct EpicPreviewHeader {
    version: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EpicPreviewRecord {
    installation_id: String,
    #[serde(default)]
    complete: bool,
    #[serde(default)]
    deleted: bool,
    dir: Option<PathBuf>,
    platform: Option<String>,
    artifact_id: Option<String>,
    launch_executable: Option<PathBuf>,
}

fn scan_epic_preview(root: &Path) -> Option<Vec<Installation<String>>> {
    if !fixed_drive(root) {
        return None;
    }
    let _guard = cleaner::root_handle(root).ok()?;
    epic_preview_installations(&read_text(&root.join("installations.jsonl"))?)
}

fn epic_preview_installations(input: &str) -> Option<Vec<Installation<String>>> {
    let mut lines = input
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|line| !line.trim().is_empty());
    let header: EpicPreviewHeader = serde_json::from_str(lines.next()?).ok()?;
    if header.version != 1 {
        return None;
    }
    let mut latest = BTreeMap::new();
    for line in lines {
        let record: EpicPreviewRecord = serde_json::from_str(line).ok()?;
        if record.installation_id.trim().is_empty() {
            return None;
        }
        latest.insert(record.installation_id.clone(), record);
    }
    Some(
        latest
            .into_values()
            .filter_map(|record| {
                if !record.complete
                    || record.deleted
                    || !record.platform.as_deref()?.eq_ignore_ascii_case("Windows")
                {
                    return None;
                }
                let install = record.dir?;
                let executable = record.launch_executable?;
                let app_id = record.artifact_id?;
                if app_id.trim().is_empty()
                    || !fixed_drive(&install)
                    || !valid_epic_executable(&executable)
                {
                    return None;
                }
                let title = install.file_name()?.to_str()?.chars().take(200).collect();
                Some(Installation {
                    directory: path_key(&install.join(executable))?,
                    title,
                    app_id: app_id.chars().take(200).collect(),
                })
            })
            .collect(),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct EpicItem {
    app_name: String,
    display_name: String,
    install_location: PathBuf,
    launch_executable: PathBuf,
    #[serde(default, rename = "bIsIncompleteInstall")]
    b_is_incomplete_install: bool,
}

fn scan_epic(root: &Path) -> (bool, Vec<Installation<String>>) {
    if !fixed_drive(root) {
        return (false, Vec::new());
    }
    let Ok(_guard) = cleaner::root_handle(root) else {
        return (false, Vec::new());
    };
    let Ok(entries) = fs::read_dir(root) else {
        return (false, Vec::new());
    };
    let mut installations = BTreeMap::new();
    for entry in entries.take(4096).flatten() {
        let path = entry.path();
        if !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("item"))
        {
            continue;
        }
        let Some(item) = read_text(&path).and_then(|data| {
            serde_json::from_str::<EpicItem>(data.trim_start_matches('\u{feff}')).ok()
        }) else {
            continue;
        };
        if item.b_is_incomplete_install
            || item.app_name.trim().is_empty()
            || item.display_name.trim().is_empty()
            || !fixed_drive(&item.install_location)
            || !valid_epic_executable(&item.launch_executable)
        {
            continue;
        }
        let executable = item.install_location.join(item.launch_executable);
        if let Some(key) = path_key(&executable) {
            installations
                .entry(key.clone())
                .or_insert_with(|| Installation {
                    directory: key,
                    title: item.display_name.chars().take(200).collect(),
                    app_id: item.app_name.chars().take(200).collect(),
                });
        }
    }
    (true, installations.into_values().collect())
}

fn valid_epic_executable(path: &Path) -> bool {
    path.components().all(|part| matches!(part, Component::Normal(value) if !value.to_string_lossy().contains([':', '\0'])))
        && path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
}

fn scan(root: &Path) -> (bool, Vec<Installation<u32>>) {
    let mut libraries = vec![root.to_owned()];
    if let Ok(_root) = cleaner::root_handle(&root.join("steamapps"))
        && let Some(data) = read(&root.join("steamapps").join("libraryfolders.vdf"))
        && let Some(folders) = object_at(&data, "libraryfolders")
    {
        libraries.extend(
            folders
                .iter()
                .filter(|(key, _)| key.parse::<u32>().is_ok())
                .take(31)
                .filter_map(|(_, entry)| match entry {
                    Entry::Text(path) => Some(PathBuf::from(path)),
                    Entry::Object(data) => text_at(data, "path").map(PathBuf::from),
                }),
        );
    }
    let mut installations = BTreeMap::new();
    let mut catalog_read = false;
    for root in libraries {
        if !fixed_drive(&root) {
            continue;
        }
        let apps = root.join("steamapps");
        let Ok(_guard) = cleaner::root_handle(&apps) else {
            continue;
        };
        let Ok(entries) = fs::read_dir(&apps) else {
            continue;
        };
        catalog_read = true;
        for entry in entries.take(4096).flatten() {
            let file = entry.file_name();
            let Some(id) = file
                .to_str()
                .and_then(|name| name.strip_prefix("appmanifest_"))
                .and_then(|name| name.strip_suffix(".acf"))
                .and_then(|id| id.parse::<u32>().ok())
            else {
                continue;
            };
            if id == 228980 {
                continue;
            } // Shared Steamworks redistributables.
            let Some(data) = read(&entry.path()) else {
                continue;
            };
            let Some(app) = object_at(&data, "appstate") else {
                continue;
            };
            if text_at(app, "appid").and_then(|value| value.parse::<u32>().ok()) != Some(id) {
                continue;
            }
            let Some(name) = text_at(app, "name").filter(|name| !name.trim().is_empty()) else {
                continue;
            };
            let Some(install) = text_at(app, "installdir").filter(|value| safe_directory(value))
            else {
                continue;
            };
            let directory = apps.join("common").join(install);
            if let Some(key) = path_key(&directory) {
                installations
                    .entry(key.clone())
                    .or_insert_with(|| Installation {
                        directory: key + "\\",
                        title: name.chars().take(200).collect(),
                        app_id: id,
                    });
            }
        }
    }
    (catalog_read, installations.into_values().collect())
}

fn safe_directory(value: &str) -> bool {
    !value.ends_with([' ', '.'])
        && !value.contains(['/', '\\', ':', '\0'])
        && matches!(
            Path::new(value).components().collect::<Vec<_>>().as_slice(),
            [Component::Normal(_)]
        )
}

fn fixed_drive(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    let drive = [u16::from(letter), u16::from(b':'), u16::from(b'\\'), 0];
    path.is_absolute() && unsafe { GetDriveTypeW(drive.as_ptr()) } == 3
}

fn path_key(path: &Path) -> Option<String> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return None;
    }
    Some(
        path.to_str()?
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase(),
    )
}

type Object = BTreeMap<String, Entry>;
enum Entry {
    Text(String),
    Object(Object),
}

fn text_at<'a>(object: &'a Object, key: &str) -> Option<&'a str> {
    match object.get(key)? {
        Entry::Text(value) => Some(value),
        Entry::Object(_) => None,
    }
}
fn object_at<'a>(object: &'a Object, key: &str) -> Option<&'a Object> {
    match object.get(key)? {
        Entry::Object(value) => Some(value),
        Entry::Text(_) => None,
    }
}

fn read(path: &Path) -> Option<Object> {
    let input = read_text(path)?;
    Parser(input.trim_start_matches('\u{feff}')).object(0)
}

fn read_text(path: &Path) -> Option<String> {
    let file = cleaner::inspect(path, GENERIC_READ).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return None;
    }
    let mut input = String::new();
    file.take(1_048_577).read_to_string(&mut input).ok()?;
    if input.len() > 1_048_576 {
        return None;
    }
    Some(input)
}

struct Parser<'a>(&'a str);
impl Parser<'_> {
    fn skip(&mut self) {
        loop {
            self.0 = self.0.trim_start();
            let Some(comment) = self.0.strip_prefix("//") else {
                break;
            };
            self.0 = comment.split_once('\n').map_or("", |(_, rest)| rest);
        }
    }

    fn quoted(&mut self) -> Option<String> {
        let text = self.0.strip_prefix('"')?;
        let mut chars = text.char_indices();
        let mut output = String::new();
        while let Some((offset, character)) = chars.next() {
            match character {
                '"' => {
                    self.0 = &text[offset + 1..];
                    return Some(output);
                }
                '\\' => {
                    let (_, escaped) = chars.next()?;
                    if !matches!(escaped, '\\' | '"') {
                        output.push('\\');
                    }
                    output.push(escaped);
                }
                _ => output.push(character),
            }
        }
        None
    }

    fn object(&mut self, depth: u8) -> Option<Object> {
        if depth > 16 {
            return None;
        }
        let mut result = BTreeMap::new();
        loop {
            self.skip();
            if let Some(rest) = self.0.strip_prefix('}') {
                self.0 = rest;
                return (depth > 0).then_some(result);
            }
            if self.0.is_empty() {
                return (depth == 0).then_some(result);
            }
            let key = self.quoted()?.to_ascii_lowercase();
            self.skip();
            let entry = if let Some(rest) = self.0.strip_prefix('{') {
                self.0 = rest;
                Entry::Object(self.object(depth + 1)?)
            } else {
                Entry::Text(self.quoted()?)
            };
            if result.insert(key, entry).is_some() {
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_only_current_complete_windows_installs_in_the_epic_preview_log() {
        let log = r#"{"version":1,"entries":0}
{"installationId":"deleted","complete":true,"platform":"Windows","dir":"C:\\Epic\\Deleted","launchExecutable":"Game.exe","artifactId":"Deleted"}
{"installationId":"deleted","deleted":true}
{"installationId":"pending","complete":true,"platform":"Windows","dir":"C:\\Epic\\Pending","launchExecutable":"Game.exe","artifactId":"Pending"}
{"installationId":"pending","complete":false}
{"installationId":"active","complete":false}
{"installationId":"active","complete":true,"platform":"Windows","dir":"C:\\Epic\\Death Stranding","launchExecutable":"bin\\DeathStranding.exe","artifactId":"FixtureArtifact"}
{"installationId":"traversal","complete":true,"platform":"Windows","dir":"C:\\Epic\\Game","launchExecutable":"..\\Other.exe","artifactId":"Traversal"}
{"installationId":"other","complete":true,"platform":"Mac","dir":"C:\\Epic\\Mac","launchExecutable":"Game.exe","artifactId":"Mac"}
"#;
        let installs = epic_preview_installations(log).unwrap();
        assert_eq!(installs.len(), 1);
        assert_eq!(installs[0].title, "Death Stranding");
        assert_eq!(installs[0].app_id, "FixtureArtifact");
        assert_eq!(
            installs[0].directory,
            r"c:\epic\death stranding\bin\deathstranding.exe"
        );
        assert!(epic_preview_installations(&format!("{log}{{")).is_none());
        assert!(epic_preview_installations(r#"{"version":2}"#).is_none());
    }

    #[test]
    fn parses_nested_and_legacy_libraries_and_rejects_ambiguous_install_paths() {
        let data = Parser(r#"// libraries
            "libraryfolders" { "0" "C:\\Steam" "1" { "path" "D:\\Game Library" "apps" { "10" "22" } } }
        "#).object(0).unwrap();
        let folders = object_at(&data, "libraryfolders").unwrap();
        assert_eq!(text_at(folders, "0"), Some(r"C:\Steam"));
        assert_eq!(
            text_at(object_at(folders, "1").unwrap(), "path"),
            Some(r"D:\Game Library")
        );
        assert!(Parser(r#""AppState" { "appid" "7""#).object(0).is_none());
        assert!(safe_directory("My Game"));
        for invalid in ["..", "foo.", "foo ", "../game", r"C:\game", "foo:ads", ""] {
            assert!(!safe_directory(invalid), "{invalid}");
        }
        let key = path_key(Path::new(r"D:\Steam\Common\My Game")).unwrap() + "\\";
        assert!(
            path_key(Path::new(r"d:\steam\common\MY GAME\bin\game.exe"))
                .unwrap()
                .starts_with(&key)
        );
        assert!(
            !path_key(Path::new(r"d:\steam\common\my game old\game.exe"))
                .unwrap()
                .starts_with(&key)
        );
    }

    #[test]
    fn matches_a_running_game_without_its_crash_handler() {
        use std::{os::windows::process::CommandExt, process::Command, time::Duration};
        let root = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!(
                "steam-match-{}-{}",
                std::process::id(),
                crate::now()
            ));
        let primary = root.join("steamapps");
        let alternate = root.join("Other Library");
        let apps = alternate.join("steamapps");
        let common = apps.join("common");
        let install = common.join("Demo");
        fs::create_dir_all(&primary).unwrap();
        fs::create_dir_all(&install).unwrap();
        let libraries = primary.join("libraryfolders.vdf");
        let escaped = alternate.to_string_lossy().replace('\\', "\\\\");
        fs::write(
            &libraries,
            format!(r#""libraryfolders" {{ "1" {{ "path" "{escaped}" }} }}"#),
        )
        .unwrap();
        let manifest = apps.join("appmanifest_123.acf");
        fs::write(
            &manifest,
            r#""AppState" { "appid" "123" "name" "Fixture Demo" "installdir" "Demo" }"#,
        )
        .unwrap();
        let executable = install.join("Fixture.exe");
        let handler = install.join("UNITYCRASHHANDLER64.exe");
        let ping =
            PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\ping.exe");
        fs::copy(&ping, &executable).unwrap();
        fs::copy(&ping, &handler).unwrap();
        let spawn = |path: &Path| {
            Command::new(path)
                .args(["-t", "127.0.0.1"])
                .creation_flags(0x08000000)
                .stdout(std::process::Stdio::null())
                .spawn()
        };
        let mut fixture = spawn(&executable).unwrap();
        let mut helper = spawn(&handler).unwrap_or_else(|failure| {
            let _ = fixture.kill();
            let _ = fixture.wait();
            panic!("could not start the crash-handler fixture: {failure}");
        });
        let (read, installations) = scan(&root);
        let mut matched = false;
        let mut helper_visible = false;
        let mut helper_matched = false;
        for _ in 0..3 {
            let mut processes = crate::monitor::Monitor::new().processes();
            let candidates = match_installations(&installations, &mut processes, false);
            matched |= candidates.iter().any(|candidate| {
                candidate.pid == fixture.id()
                    && candidate.app_id == 123
                    && candidate.title == "Fixture Demo"
            });
            helper_matched |= candidates
                .iter()
                .any(|candidate| candidate.pid == helper.id());
            helper_visible |= processes.iter().any(|process| {
                process.pid == helper.id()
                    && process.path.as_deref().is_some_and(is_unity_crash_handler)
            });
            if matched && helper_visible {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        let _ = fixture.kill();
        let _ = fixture.wait();
        let _ = helper.kill();
        let _ = helper.wait();
        for file in [executable, handler, manifest, libraries] {
            fs::remove_file(file).unwrap();
        }
        for path in [install, common, apps, alternate, primary, root] {
            fs::remove_dir(path).unwrap();
        }
        assert!(read && matched);
        assert!(
            helper_visible,
            "the running helper must remain in the manual list"
        );
        assert!(
            !helper_matched,
            "the helper must not be a Steam game candidate"
        );
    }
}
