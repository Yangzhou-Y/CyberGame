use crate::{
    AppState, ResultValue,
    cleaner::{
        Candidate, Fingerprint, delete_open_file, fingerprint, inspect, restore_guards, root_handle,
    },
    error, now,
    storage::Store,
    windows::rename_open_file,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    io,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_READ_ATTRIBUTES};

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Delete,
    Quarantine,
}

pub(crate) fn reconcile_restores(store: &mut Store, quarantine: &Path) -> Result<(), String> {
    let pending = store.pending_quarantine_restores().map_err(error)?;
    if pending.is_empty() {
        return Ok(());
    }
    let _quarantine = root_handle(quarantine).map_err(error)?;
    for (id, original, encoded) in pending {
        let Ok(expected) = serde_json::from_str::<Fingerprint>(&encoded) else {
            continue;
        };
        match inspect(
            &quarantine.join(format!("{id}.qfile")),
            FILE_READ_ATTRIBUTES,
        ) {
            Ok(file) if fingerprint(&file).is_ok_and(|mark| mark == expected) => {
                store
                    .settle_quarantine_restore(id, false, "上次恢复中断，文件仍在隔离区")
                    .map_err(error)?;
            }
            Err(failure) if failure.kind() == io::ErrorKind::NotFound => {
                let original = Path::new(&original);
                let Ok(_original) = restore_guards(original) else {
                    continue;
                };
                if let Ok(file) = inspect(original, FILE_READ_ATTRIBUTES)
                    && fingerprint(&file).is_ok_and(|mark| mark == expected)
                {
                    store
                        .settle_quarantine_restore(id, true, "重启核对确认文件已恢复到原路径")
                        .map_err(error)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

impl AppState {
    fn quarantine_path(&self, id: i64) -> PathBuf {
        self.quarantine.join(format!("{id}.qfile"))
    }

    pub(crate) fn isolate(&self, candidate: &Candidate) -> io::Result<i64> {
        let (_source, open) = candidate.open_for_quarantine()?;
        let original = candidate
            .path
            .to_str()
            .ok_or_else(|| io::Error::other("原路径不能保存到隔离记录"))?;
        let parent = self
            .quarantine
            .parent()
            .ok_or_else(|| io::Error::other("找不到应用数据目录"))?;
        let _data = root_handle(parent)?;
        match std::fs::create_dir(&self.quarantine) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
        let _destination = root_handle(&self.quarantine)?;
        let mark = serde_json::to_string(&fingerprint(&open)?).map_err(io::Error::other)?;
        let id = self
            .storage
            .lock()
            .map_err(|e| io::Error::other(error(e)))?
            .reserve_quarantine(now(), original, &mark)
            .map_err(io::Error::other)?;
        if let Err(failure) = rename_open_file(&open, &self.quarantine_path(id)) {
            if let Ok(store) = self.storage.lock() {
                let _ = store.finish_quarantine(id, "failed");
            }
            if failure.raw_os_error() == Some(17) {
                return Err(io::Error::other(
                    "文件和隔离区位于不同卷，无法隔离，原文件保留",
                ));
            }
            return Err(failure);
        }
        Ok(id)
    }

    pub(crate) fn quarantine_list(&self) -> ResultValue {
        let records = self
            .storage
            .lock()
            .map_err(error)?
            .quarantine_records(None)
            .map_err(error)?;
        if records.is_empty() {
            return Ok(json!([]));
        }
        let guard = root_handle(&self.quarantine);
        let mut results = Vec::with_capacity(records.len());
        for (id, at, original, encoded) in records {
            let mark: Fingerprint = serde_json::from_str(&encoded).map_err(error)?;
            let available = guard.is_ok()
                && inspect(&self.quarantine_path(id), FILE_READ_ATTRIBUTES)
                    .and_then(|file| fingerprint(&file))
                    .is_ok_and(|actual| actual == mark);
            results.push(
                json!({"id":id,"at":at,"original":original,"size":mark.size,"available":available}),
            );
        }
        Ok(json!(results))
    }

    pub(crate) fn manage_quarantine(&self, id: i64, purge: bool, confirmed: bool) -> ResultValue {
        if id <= 0 || !confirmed {
            return Err("请确认有效的隔离文件".into());
        }
        let _action = self.action.try_lock().map_err(|_| "有操作正在执行")?;
        let records = self
            .storage
            .lock()
            .map_err(error)?
            .quarantine_records(Some(id))
            .map_err(error)?;
        let (_, _, original, encoded) = records
            .into_iter()
            .next()
            .ok_or("隔离项目不存在或已经处理")?;
        let expected: Fingerprint = serde_json::from_str(&encoded).map_err(error)?;
        let action = if purge {
            "永久删除隔离文件"
        } else {
            "恢复隔离文件"
        };
        self.audit_with_effect(action, &original, |audit_id| {
            let _quarantine = root_handle(&self.quarantine).map_err(error)?;
            let stored =
                inspect(&self.quarantine_path(id), FILE_READ_ATTRIBUTES | DELETE).map_err(error)?;
            if fingerprint(&stored).map_err(error)? != expected {
                return Err("隔离文件发生变化，操作已拒绝".into());
            }
            if purge {
                delete_open_file(&stored).map_err(error)?;
                drop(stored);
                self.storage
                    .lock()
                    .map_err(error)?
                    .finish_quarantine(id, "purged")
                    .map_err(|failure| {
                        format!("已永久删除隔离文件，但隔离记录状态保存失败：{failure}")
                    })?;
                return Ok(("已永久删除隔离文件".into(), None));
            }
            let original = Path::new(&original);
            let _original = restore_guards(original).map_err(error)?;
            if original.try_exists().map_err(error)? {
                return Err("原路径已有文件，隔离副本仍保留".into());
            }
            self.storage
                .lock()
                .map_err(error)?
                .begin_quarantine_restore(id, audit_id)
                .map_err(error)?;
            if let Err(failure) = rename_open_file(&stored, original) {
                let detail = failure.to_string();
                self.storage
                    .lock()
                    .map_err(error)?
                    .settle_quarantine_restore(id, false, &detail)
                    .map_err(|record_error| {
                        format!("{detail}，恢复记录保存失败：{record_error}")
                    })?;
                return Err(detail);
            }
            drop(stored);
            if !inspect(original, FILE_READ_ATTRIBUTES)
                .and_then(|file| fingerprint(&file))
                .is_ok_and(|mark| mark == expected)
            {
                return Err(
                    "文件已移动，暂时无法核对原路径中的文件身份。请重新启动后查看恢复记录。".into(),
                );
            }
            let message = "已恢复文件到原路径";
            self.storage
                .lock()
                .map_err(error)?
                .settle_quarantine_restore(id, true, message)
                .map_err(|failure| format!("{message}，但隔离记录状态保存失败：{failure}"))?;
            Ok((message.into(), None))
        })
    }
}
