use crate::desktop::{RUN_PATH, RUN_VALUE};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io;
use winreg::{RegKey, RegValue, enums::*, transaction::Transaction, types::FromRegValue};

const BACKUP_PATH: &str = r"Software\CyberGame\DisabledStartup";
const WRITE_ACCESS: u32 = KEY_QUERY_VALUE | KEY_SET_VALUE;

#[derive(Serialize)]
pub(crate) struct DisabledRun {
    name: String,
    target: String,
    revision: String,
}

fn supported_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.encode_utf16().count() <= 1024
        && !name.contains('\0')
        && !name.eq_ignore_ascii_case(RUN_VALUE)
}

pub(crate) fn revision(name: &str, value: &RegValue) -> Option<String> {
    if !supported_name(name) || value.bytes.is_empty() || value.bytes.len() > 65_536 {
        return None;
    }
    let kind: u8 = match value.vtype {
        REG_SZ => 1,
        REG_EXPAND_SZ => 2,
        _ => return None,
    };
    let mut hash = Sha256::new();
    hash.update([kind]);
    hash.update(&value.bytes);
    const HEX: &[u8] = b"0123456789abcdef";
    let mut text = String::with_capacity(64);
    for &byte in hash.finalize().iter() {
        text.push(HEX[(byte >> 4) as usize] as char);
        text.push(HEX[(byte & 0xf) as usize] as char);
    }
    Some(text)
}

fn read_value(key: &RegKey, name: &str) -> io::Result<Option<RegValue>> {
    match key.get_raw_value(name) {
        Ok(value) => Ok(Some(value)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

fn error(err: io::Error) -> String {
    format!("无法完成当前用户注册表操作（{err}）")
}

pub(crate) fn disabled() -> Result<Vec<DisabledRun>, String> {
    let hive = RegKey::predef(HKEY_CURRENT_USER);
    let key = match hive.open_subkey_with_flags(BACKUP_PATH, KEY_QUERY_VALUE) {
        Ok(key) => key,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(error(err)),
    };
    let mut entries = Vec::new();
    for entry in key.enum_values() {
        let (name, value) = entry.map_err(error)?;
        if let (Some(revision), Ok(target)) = (revision(&name, &value), String::from_reg_value(&value)) {
            entries.push(DisabledRun { name, target, revision });
        }
    }
    entries.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(entries)
}

pub(crate) fn set_disabled(name: &str, expected: &str, restore: bool) -> Result<String, String> {
    if !supported_name(name) || expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效或受保护的当前用户启动项".into());
    }

    let hive = RegKey::predef(HKEY_CURRENT_USER);
    let transaction = Transaction::new().map_err(error)?;
    let run = hive
        .open_subkey_transacted_with_flags(RUN_PATH, &transaction, WRITE_ACCESS)
        .map_err(error)?;
    let backup = if restore {
        hive.open_subkey_transacted_with_flags(BACKUP_PATH, &transaction, WRITE_ACCESS)
    } else {
        hive.create_subkey_transacted_with_flags(BACKUP_PATH, &transaction, WRITE_ACCESS)
            .map(|(key, _)| key)
    }
    .map_err(error)?;
    let (source, destination) = if restore { (&backup, &run) } else { (&run, &backup) };
    let value = read_value(source, name)
        .map_err(error)?
        .ok_or("原启动项或备份已不存在，请刷新后重试")?;
    if revision(name, &value).as_deref() != Some(expected) {
        return Err("启动项在确认前已发生变化，请刷新后重试".into());
    }
    if read_value(destination, name).map_err(error)?.is_some() {
        return Err(if restore {
            "原位置已出现同名启动项，已保留现有项和本次备份"
        } else {
            "存在待恢复的同名备份，请先处理该备份"
        }.into());
    }
    destination.set_raw_value(name, &value).map_err(error)?;
    source.delete_value(name).map_err(error)?;
    transaction.commit().map_err(error)?;
    Ok(if restore {
        "已还原原有的当前用户登录启动登记"
    } else {
        "已备份并禁用当前用户注册表启动项"
    }.into())
}
