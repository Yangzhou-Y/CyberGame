use serde::Serialize;
use std::path::Path;
use windows::{
    Win32::{
        Foundation::PROPERTYKEY,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
                CoTaskMemFree, CoUninitialize,
            },
            SystemServices::{SFGAO_CANDELETE, SFGAO_FOLDER, SFGAO_LINK},
        },
        UI::Shell::{
            BHID_EnumItems, FOF_NO_CONNECTED_ELEMENTS, FOF_NOCONFIRMATION, FOF_NOERRORUI,
            FOF_NORECURSEREPARSE, FOF_NORECURSION, FOF_SILENT, FOLDERID_RecycleBinFolder,
            FileOperation, IEnumShellItems, IFileOperation, IShellItem, IShellItem2,
            KF_FLAG_DEFAULT, PropertiesSystem::PSGetPropertyKeyFromName, SHGetKnownFolderItem,
            SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_NORMALDISPLAY,
        },
    },
    core::{Interface, PCWSTR, PWSTR, w},
};

const PREVIEW_LIMIT: usize = 100;
const LOOKUP_LIMIT: usize = 1000;

#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub name: String,
    pub original: Option<String>,
    pub bytes: Option<u64>,
    pub deleted: Option<u64>,
    pub can_delete: bool,
    #[serde(skip)]
    identity: Option<String>,
}

struct Apartment;

impl Apartment {
    fn open() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn enumerator() -> windows::core::Result<IEnumShellItems> {
    let folder: IShellItem =
        unsafe { SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None)? };
    unsafe { folder.BindToHandler(None, &BHID_EnumItems) }
}

fn next(enumeration: &IEnumShellItems) -> windows::core::Result<Option<IShellItem>> {
    let mut slot = [None];
    unsafe {
        enumeration.Next(&mut slot, None)?;
    }
    Ok(slot[0].take())
}

fn string(value: windows::core::Result<PWSTR>) -> Option<String> {
    let pointer = value.ok()?;
    if pointer.is_null() {
        return None;
    }
    let value = unsafe { pointer.to_string().ok() };
    unsafe { CoTaskMemFree(Some(pointer.0.cast())) };
    value.filter(|value| !value.is_empty())
}

fn property(name: PCWSTR) -> Option<PROPERTYKEY> {
    let mut key = PROPERTYKEY::default();
    unsafe {
        PSGetPropertyKeyFromName(name, &mut key).ok()?;
    }
    Some(key)
}

struct Properties {
    deleted: Option<PROPERTYKEY>,
    origin: Option<PROPERTYKEY>,
    size: Option<PROPERTYKEY>,
}

impl Properties {
    fn new() -> Self {
        Self {
            deleted: property(w!("System.Recycle.DateDeleted")),
            origin: property(w!("System.Recycle.DeletedFrom")),
            size: property(w!("System.Size")),
        }
    }

    fn entry(&self, item: &IShellItem) -> Option<Entry> {
        let display = string(unsafe { item.GetDisplayName(SIGDN_NORMALDISPLAY) })?;
        let path = Path::new(&display);
        let name = if path.is_absolute() {
            path.file_name()?.to_str()?.to_owned()
        } else {
            display
        };
        let identity = string(unsafe { item.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING) });
        let properties: Option<IShellItem2> = item.cast().ok();
        let original = properties
            .as_ref()
            .zip(self.origin.as_ref())
            .and_then(|(item, key)| string(unsafe { item.GetString(key) }));
        let bytes = properties
            .as_ref()
            .zip(self.size.as_ref())
            .and_then(|(item, key)| unsafe { item.GetUInt64(key).ok() });
        let deleted = properties
            .as_ref()
            .zip(self.deleted.as_ref())
            .and_then(|(item, key)| unsafe { item.GetFileTime(key).ok() })
            .and_then(|time| {
                let filetime = u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime);
                filetime
                    .checked_sub(116_444_736_000_000_000)
                    .map(|ticks| ticks / 10_000)
            });
        let mask = SFGAO_CANDELETE | SFGAO_FOLDER | SFGAO_LINK;
        let eligible =
            unsafe { item.GetAttributes(mask) }.is_ok_and(|flags| flags == SFGAO_CANDELETE);
        let can_delete = eligible
            && identity.is_some()
            && original.is_some()
            && bytes.is_some()
            && deleted.is_some();
        Some(Entry {
            name,
            original,
            bytes,
            deleted,
            can_delete,
            identity,
        })
    }
}

pub fn preview() -> Result<(Vec<Entry>, bool), String> {
    let operation = || -> windows::core::Result<(Vec<Entry>, bool)> {
        let _apartment = Apartment::open()?;
        let list = enumerator()?;
        let keys = Properties::new();
        let mut entries = Vec::new();
        for _ in 0..LOOKUP_LIMIT {
            let Some(item) = next(&list)? else {
                break;
            };
            if let Some(entry) = keys.entry(&item) {
                entries.push(entry);
            }
        }
        let above_limit = next(&list)?.is_some();
        entries.sort_by(|left, right| {
            right
                .deleted
                .cmp(&left.deleted)
                .then(left.name.cmp(&right.name))
        });
        let limited = above_limit || entries.len() > PREVIEW_LIMIT;
        entries.truncate(PREVIEW_LIMIT);
        if above_limit {
            for entry in &mut entries {
                entry.can_delete = false;
            }
        }
        Ok((entries, limited))
    };
    operation().map_err(|error| format!("Windows 回收站无法枚举（{error}）"))
}

fn lookup(expected: &Entry, keys: &Properties) -> Result<Option<IShellItem>, String> {
    let list = enumerator().map_err(crate::error)?;
    let mut matched = None;
    for _ in 0..LOOKUP_LIMIT {
        let Some(item) = next(&list).map_err(crate::error)? else {
            return Ok(matched);
        };
        if string(unsafe { item.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING) }) != expected.identity
        {
            continue;
        }
        if matched.is_some() || keys.entry(&item).as_ref() != Some(expected) {
            return Err("回收站项目已变化或无法唯一核对，请重新扫描。".into());
        }
        matched = Some(item);
    }
    if next(&list).map_err(crate::error)?.is_some() {
        return Err("回收站项目过多，无法在安全范围内核对目标。".into());
    }
    Ok(matched)
}

pub fn delete(expected: &Entry) -> Result<String, String> {
    if !expected.can_delete {
        return Err("此项目缺少可核验的文件信息。".into());
    }
    let _apartment = Apartment::open().map_err(crate::error)?;
    let keys = Properties::new();
    let item = lookup(expected, &keys)?.ok_or("回收站项目已不存在，请重新扫描。")?;
    let operation: IFileOperation =
        unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER) }
            .map_err(crate::error)?;
    unsafe {
        operation
            .SetOperationFlags(
                FOF_NOCONFIRMATION
                    | FOF_NOERRORUI
                    | FOF_NORECURSION
                    | FOF_NORECURSEREPARSE
                    | FOF_NO_CONNECTED_ELEMENTS
                    | FOF_SILENT,
            )
            .map_err(crate::error)?;
        operation.DeleteItem(&item, None).map_err(crate::error)?;
        operation.PerformOperations().map_err(crate::error)?;
        if operation
            .GetAnyOperationsAborted()
            .map_err(crate::error)?
            .as_bool()
        {
            return Err("Windows 未完成删除。".into());
        }
    }
    if lookup(expected, &keys)?.is_some() {
        return Err("Windows 回收站仍返回该项目，无法确认删除。".into());
    }
    Ok("Windows 回收站已移除此项目".into())
}
