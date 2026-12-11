use crate::desktop::{RUN_PATH, RUN_VALUE};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{io, ptr};
use windows_sys::Win32::Security::Cryptography::{
    BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
};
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
    Some(hex(hash.finalize().as_slice()))
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8] = b"0123456789abcdef";
    let mut text = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        text.push(HEX[(byte >> 4) as usize] as char);
        text.push(HEX[(byte & 0xf) as usize] as char);
    }
    text
}

fn guard_name() -> Result<String, String> {
    let mut random = [0_u8; 16];
    let status = unsafe {
        BCryptGenRandom(
            ptr::null_mut(),
            random.as_mut_ptr(),
            random.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status != 0 {
        return Err(format!(
            "无法准备注册表事务（NTSTATUS 0x{:08X}）",
            status as u32
        ));
    }
    Ok(format!("CyberGame.Transaction.{}", hex(&random)))
}

fn write_guard(key: &RegKey, name: &str) -> io::Result<()> {
    key.set_raw_value(
        name,
        &RegValue {
            vtype: REG_BINARY,
            bytes: vec![0],
        },
    )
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
        if let (Some(revision), Ok(target)) =
            (revision(&name, &value), String::from_reg_value(&value))
        {
            entries.push(DisabledRun {
                name,
                target,
                revision,
            });
        }
    }
    entries.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(entries)
}

pub(crate) fn set_disabled(name: &str, expected: &str, restore: bool) -> Result<String, String> {
    if !supported_name(name)
        || expected.len() != 64
        || !expected.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("无效或受保护的当前用户启动项".into());
    }

    let guard = guard_name()?;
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
    // A transacted read by itself can see a stale value. Take a write on
    // each key before reading either entry, so a subsequent outside write
    // invalidates the transaction. The markers never reach committed state.
    write_guard(&run, &guard).map_err(error)?;
    write_guard(&backup, &guard).map_err(error)?;
    let (source, destination) = if restore {
        (&backup, &run)
    } else {
        (&run, &backup)
    };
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
        }
        .into());
    }
    destination.set_raw_value(name, &value).map_err(error)?;
    source.delete_value(name).map_err(error)?;
    backup.delete_value(&guard).map_err(error)?;
    run.delete_value(&guard).map_err(error)?;
    transaction.commit().map_err(error)?;
    Ok(if restore {
        "已还原原有的当前用户登录启动登记"
    } else {
        "已备份并禁用当前用户注册表启动项"
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestKey {
        hive: RegKey,
        path: String,
    }

    impl Drop for TestKey {
        fn drop(&mut self) {
            let _ = self.hive.delete_subkey_all(&self.path);
        }
    }

    #[test]
    fn outside_write_blocks_commit_after_review_and_preserves_both_keys() {
        let id = guard_name().unwrap();
        let fixture = TestKey {
            hive: RegKey::predef(HKEY_CURRENT_USER),
            path: format!(r"Software\CyberGame-QA-{id}"),
        };
        let current_path = format!("{}\\Current", fixture.path);
        let backup_path = format!("{}\\Backup", fixture.path);
        let (current, _) = fixture.hive.create_subkey(&current_path).unwrap();
        let (backup, _) = fixture.hive.create_subkey(&backup_path).unwrap();
        let name = "fixture";
        let initial = "original";
        let later = "replacement";
        current.set_value(name, &initial).unwrap();

        let open = |path: &str, tx: &Transaction| {
            fixture
                .hive
                .open_subkey_transacted_with_flags(path, tx, WRITE_ACCESS)
                .unwrap()
        };
        let guard = guard_name().unwrap();
        {
            let tx = Transaction::new().unwrap();
            let from = open(&current_path, &tx);
            let to = open(&backup_path, &tx);
            write_guard(&to, &guard).unwrap();
            current.set_value(name, &later).unwrap();
            write_guard(&from, &guard).unwrap();
            assert_eq!(from.get_value::<String, _>(name).unwrap(), later);
            tx.rollback().unwrap();
        }
        assert!(read_value(&current, &guard).unwrap().is_none());
        assert!(read_value(&backup, &guard).unwrap().is_none());

        backup.set_value(name, &initial).unwrap();
        current.delete_value(name).unwrap();
        {
            let tx = Transaction::new().unwrap();
            let from = open(&backup_path, &tx);
            let to = open(&current_path, &tx);
            write_guard(&to, &guard).unwrap();
            write_guard(&from, &guard).unwrap();
            let reviewed = read_value(&from, name).unwrap().unwrap();
            assert!(read_value(&to, name).unwrap().is_none());
            current.set_value(name, &later).unwrap();
            let restore = to
                .set_raw_value(name, &reviewed)
                .and_then(|()| from.delete_value(name));
            if restore.is_ok() {
                assert!(tx.commit().is_err());
            }
        }
        assert_eq!(current.get_value::<String, _>(name).unwrap(), later);
        assert_eq!(backup.get_value::<String, _>(name).unwrap(), initial);
        assert!(read_value(&current, &guard).unwrap().is_none());
        assert!(read_value(&backup, &guard).unwrap().is_none());
    }
}
