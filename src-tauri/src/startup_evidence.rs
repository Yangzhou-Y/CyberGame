use crate::cleaner::{inspect, root_handle};
use serde::Serialize;
use std::{
    fs,
    os::windows::{ffi::OsStrExt, fs::MetadataExt, io::AsRawHandle},
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
};
use windows::Win32::{
    System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize, IPersistFile, STGM_READ,
    },
    UI::Shell::{IShellLinkW, SLGP_RAWPATH, ShellLink},
};
use windows::core::{Interface, PCWSTR};
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, TRUST_E_NOSIGNATURE},
    Security::{
        Cryptography::{CERT_NAME_SIMPLE_DISPLAY_TYPE, Catalog::*, CertGetNameStringW},
        WinTrust::*,
    },
    Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW},
};

pub fn command_path(raw: &str, expand: bool) -> Option<PathBuf> {
    let raw = raw.trim();
    let first = if let Some(quoted) = raw.strip_prefix('"') {
        let (target, tail) = quoted.split_once('"')?;
        if !tail.is_empty() && !tail.starts_with(char::is_whitespace) {
            return None;
        }
        target
    } else {
        raw.split_whitespace().next()?
    };
    if expand {
        local_path(&expand_vars(first)?)
    } else {
        local_path(first)
    }
}

pub fn task_action_path(raw: &str) -> Option<PathBuf> {
    let raw = raw.trim();
    let path = raw
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .unwrap_or(raw);
    local_path(&expand_vars(path)?)
}

#[derive(Default)]
pub struct TargetChecks {
    signatures: std::collections::BTreeMap<PathBuf, Option<Signature>>,
}

impl TargetChecks {
    pub fn check(&mut self, path: &Path) -> (Option<bool>, Option<Signature>) {
        let present = exists(path);
        if present != Some(true) {
            return (present, None);
        }
        if let Some(signature) = self.signatures.get(path) {
            return (present, signature.clone());
        }
        if self.signatures.len() >= 128 {
            return (present, None);
        }
        let signature = verify(path);
        self.signatures.insert(path.to_owned(), signature.clone());
        (present, signature)
    }
}

fn expand_vars(value: &str) -> Option<String> {
    let mut pieces = value.split('%');
    let mut result = pieces.next()?.to_owned();
    while let Some(var) = pieces.next() {
        let suffix = pieces.next()?;
        if var.is_empty() {
            return None;
        }
        result.push_str(&std::env::var(var).ok()?);
        result.push_str(suffix);
    }
    Some(result)
}

fn local_path(value: &str) -> Option<PathBuf> {
    let path = Path::new(value);
    if value.contains(['%', '"', '\0']) || !path.is_absolute() {
        return None;
    }
    let mut components = path.components();
    let drive = match components.next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(drive) => drive,
            _ => return None,
        },
        _ => return None,
    };
    if components.next() != Some(Component::RootDir)
        || components.any(
            |part| !matches!(part,Component::Normal(name) if !name.to_string_lossy().contains(':')),
        )
    {
        return None;
    }
    let accepted = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ["exe", "com", "cmd", "bat", "ps1", "dll"]
                .iter()
                .any(|kind| ext.eq_ignore_ascii_case(kind))
        });
    let root = [u16::from(drive), b':' as u16, b'\\' as u16, 0];
    if !accepted || unsafe { GetDriveTypeW(root.as_ptr()) } != 3 {
        return None;
    }
    Some(path.to_owned())
}

pub fn exists(path: &Path) -> Option<bool> {
    if let Err(error) = root_handle(path.parent()?) {
        return (error.kind() == std::io::ErrorKind::NotFound).then_some(false);
    }
    match fs::symlink_metadata(path) {
        Ok(data) if data.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 => {
            Some(data.is_file())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(false),
        _ => None,
    }
}

pub fn read_link(path: &Path) -> Option<PathBuf> {
    let _guard = root_handle(path.parent()?).ok()?;
    let file = inspect(path, GENERIC_READ).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return None;
    }
    let file_path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
    }
    let _apartment = Apartment;
    let link: IShellLinkW =
        unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }.ok()?;
    let persist: IPersistFile = link.cast().ok()?;
    unsafe { persist.Load(PCWSTR(file_path.as_ptr()), STGM_READ) }.ok()?;
    // Do not resolve the link: use the stored filesystem target only.
    let mut buffer = vec![0; 32768];
    unsafe { link.GetPath(&mut buffer, null_mut(), SLGP_RAWPATH.0 as u32) }.ok()?;
    let size = buffer.iter().position(|value| *value == 0)?;
    local_path(&expand_vars(&String::from_utf16(&buffer[..size]).ok()?)?)
}

#[derive(Clone, Serialize)]
pub struct Signature {
    pub status: &'static str,
    pub publisher: Option<String>,
    pub source: Option<&'static str>,
    pub code: Option<String>,
}

pub fn verify(path: &Path) -> Option<Signature> {
    let _guard = root_handle(path.parent()?).ok()?;
    let file = inspect(path, GENERIC_READ).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.len() > 256 * 1024 * 1024
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return None;
    }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut subject = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: name.as_ptr(),
        hFile: file.as_raw_handle(),
        ..Default::default()
    };
    let signed = trust(
        WTD_CHOICE_FILE,
        WINTRUST_DATA_0 {
            pFile: &mut subject,
        },
        "embedded",
    );
    if signed.code.as_deref() != Some("0x800B0100") {
        return Some(signed);
    }
    for algorithm in ["SHA256", "SHA1"] {
        if let Some(catalogue) = catalog(&file, &name, algorithm) {
            return Some(catalogue);
        }
    }
    Some(Signature {
        source: None,
        ..signed
    })
}

fn trust(choice: u32, input: WINTRUST_DATA_0, source: &'static str) -> Signature {
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: choice,
        Anonymous: input,
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE,
        ..Default::default()
    };
    let mut policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let result = unsafe { WinVerifyTrustEx(null_mut(), &mut policy, &mut data) };
    let publisher = unsafe { signer(data.hWVTStateData) };
    if !data.hWVTStateData.is_null() {
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        unsafe {
            WinVerifyTrustEx(null_mut(), &mut policy, &mut data);
        }
    }
    Signature {
        status: match result {
            0 => "valid",
            TRUST_E_NOSIGNATURE => "not_found",
            _ => "unverified",
        },
        publisher,
        source: Some(source),
        code: (result != 0).then(|| format!("0x{:08X}", result as u32)),
    }
}

unsafe fn signer(state: windows_sys::Win32::Foundation::HANDLE) -> Option<String> {
    if state.is_null() {
        return None;
    }
    unsafe {
        let data = WTHelperProvDataFromStateData(state);
        if data.is_null() {
            return None;
        }
        let signer = WTHelperGetProvSignerFromChain(data, 0, 0, 0);
        if signer.is_null() {
            return None;
        }
        let cert = WTHelperGetProvCertFromChain(signer, 0).as_ref()?.pCert;
        if cert.is_null() {
            return None;
        }
        let size = CertGetNameStringW(
            cert,
            CERT_NAME_SIMPLE_DISPLAY_TYPE,
            0,
            null(),
            null_mut(),
            0,
        );
        if !(2..=4096).contains(&size) {
            return None;
        }
        let mut name = vec![0; size as usize];
        let used = CertGetNameStringW(
            cert,
            CERT_NAME_SIMPLE_DISPLAY_TYPE,
            0,
            null(),
            name.as_mut_ptr(),
            size,
        );
        (used > 1 && used <= size).then(|| String::from_utf16_lossy(&name[..used as usize - 1]))
    }
}

struct CatalogHandle(isize, isize);
impl Drop for CatalogHandle {
    fn drop(&mut self) {
        unsafe {
            if self.1 != 0 {
                CryptCATAdminReleaseCatalogContext(self.0, self.1, 0);
            }
            if self.0 != 0 {
                CryptCATAdminReleaseContext(self.0, 0);
            }
        }
    }
}

fn catalog(file: &fs::File, path: &[u16], algorithm: &str) -> Option<Signature> {
    let algo: Vec<u16> = algorithm.encode_utf16().chain(Some(0)).collect();
    let mut handle = CatalogHandle(0, 0);
    if unsafe { CryptCATAdminAcquireContext2(&mut handle.0, null(), algo.as_ptr(), null(), 0) } == 0
    {
        return None;
    }
    let mut hash = [0u8; 64];
    let mut len = hash.len() as u32;
    if unsafe {
        CryptCATAdminCalcHashFromFileHandle2(
            handle.0,
            file.as_raw_handle(),
            &mut len,
            hash.as_mut_ptr(),
            0,
        )
    } == 0
        || !(1..=64).contains(&len)
    {
        return None;
    }
    handle.1 =
        unsafe { CryptCATAdminEnumCatalogFromHash(handle.0, hash.as_ptr(), len, 0, null_mut()) };
    if handle.1 == 0 {
        return None;
    }
    let mut info = CATALOG_INFO {
        cbStruct: size_of::<CATALOG_INFO>() as u32,
        ..Default::default()
    };
    if unsafe { CryptCATCatalogInfoFromContext(handle.1, &mut info, 0) } == 0 {
        return None;
    }
    let tag: Vec<u16> = hash[..len as usize]
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<String>()
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut catalog = WINTRUST_CATALOG_INFO {
        cbStruct: size_of::<WINTRUST_CATALOG_INFO>() as u32,
        pcwszCatalogFilePath: info.wszCatalogFile.as_ptr(),
        pcwszMemberTag: tag.as_ptr(),
        pcwszMemberFilePath: path.as_ptr(),
        hMemberFile: file.as_raw_handle(),
        pbCalculatedFileHash: hash.as_mut_ptr(),
        cbCalculatedFileHash: len,
        hCatAdmin: handle.0,
        ..Default::default()
    };
    Some(trust(
        WTD_CHOICE_CATALOG,
        WINTRUST_DATA_0 {
            pCatalog: &mut catalog,
        },
        "catalog",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scheduled_execute_is_a_path_even_when_unquoted_and_contains_spaces() {
        let target = PathBuf::from(r"C:\Program Files\app.exe");
        assert_eq!(
            task_action_path(r"C:\Program Files\app.exe"),
            Some(target.clone())
        );
        assert_eq!(
            task_action_path(r#""C:\Program Files\app.exe""#),
            Some(target)
        );
        for input in [
            r"app.exe",
            r"\\host\share\app.exe",
            r#""C:\app.exe" --argument"#,
        ] {
            assert_eq!(task_action_path(input), None);
        }
    }

    #[test]
    fn only_unambiguous_local_executable_paths_are_accepted() {
        assert_eq!(
            command_path(r#""C:\Program Files\app.exe" --test"#, false),
            Some(PathBuf::from(r"C:\Program Files\app.exe"))
        );
        for input in [
            r"C:\Program Files\app.exe",
            r"\\host\share\app.exe",
            r"app.exe",
            r"C:\Folder\..\app.exe",
            r#""C:\test.exe"bad"#,
            r"C:\test.exe:bad",
        ] {
            assert_eq!(command_path(input, false), None);
        }
    }
}
