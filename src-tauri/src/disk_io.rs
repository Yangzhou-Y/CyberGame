use serde::Serialize;
use std::{collections::BTreeMap, path::Path, ptr::null_mut};
use windows_sys::Win32::System::Performance::*;

// pdh.h flag for formatting without applying the percentage ceiling.
const PDH_FMT_NOCAP100: PDH_FMT = 0x0000_8000;

#[derive(Clone, Copy, Default, Serialize)]
pub struct DiskIo {
    pub read_per_second: Option<u64>,
    pub write_per_second: Option<u64>,
    pub active_percent: Option<f64>,
}

pub struct DiskCounters {
    query: PDH_HQUERY,
    drives: BTreeMap<String, [PDH_HCOUNTER; 3]>,
    primed: bool,
}

// PDH query handles may move between threads. All calls use exclusive access
// through the monitor mutex, including cleanup when the query is replaced.
unsafe impl Send for DiskCounters {}

impl DiskCounters {
    pub fn new(mounts: impl IntoIterator<Item = impl AsRef<Path>>) -> Option<Self> {
        let mut query = null_mut();
        if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } != 0 {
            return None;
        }
        let mut result = Self {
            query,
            drives: BTreeMap::new(),
            primed: false,
        };
        for drive in mounts
            .into_iter()
            .filter_map(|mount| drive_name(mount.as_ref()))
        {
            let counters =
                ["Disk Read Bytes/sec", "Disk Write Bytes/sec", "% Idle Time"].map(|name| {
                    let path = format!(r"\LogicalDisk({drive})\{name}");
                    let path: Vec<_> = path.encode_utf16().chain(Some(0)).collect();
                    let mut counter = null_mut();
                    if unsafe { PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) } != 0
                    {
                        return null_mut();
                    }
                    counter
                });
            result.drives.insert(drive, counters);
        }
        Some(result)
    }

    pub fn collect(&mut self) -> BTreeMap<String, DiskIo> {
        if unsafe { PdhCollectQueryData(self.query) } != 0 {
            self.primed = false;
            return BTreeMap::new();
        }
        if !std::mem::replace(&mut self.primed, true) {
            return BTreeMap::new();
        }
        self.drives
            .iter()
            .map(|(drive, [read, write, idle])| {
                (
                    drive.clone(),
                    DiskIo {
                        read_per_second: counter_value(*read).map(|value| value.round() as u64),
                        write_per_second: counter_value(*write).map(|value| value.round() as u64),
                        active_percent: counter_value(*idle)
                            .filter(|value| *value <= 100.0)
                            .map(|value| 100.0 - value),
                    },
                )
            })
            .collect()
    }

    pub fn reset(&mut self) {
        self.primed = false;
    }
}

impl Drop for DiskCounters {
    fn drop(&mut self) {
        unsafe {
            PdhCloseQuery(self.query);
        }
    }
}

pub fn drive_name(mount: &Path) -> Option<String> {
    let path = mount.to_str()?;
    let bytes = path.as_bytes();
    if bytes.len() != 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\'
    {
        return None;
    }
    Some(path[..2].to_ascii_uppercase())
}

fn counter_value(counter: PDH_HCOUNTER) -> Option<f64> {
    if counter.is_null() {
        return None;
    }
    let mut data = PDH_FMT_COUNTERVALUE::default();
    if unsafe {
        PdhGetFormattedCounterValue(
            counter,
            PDH_FMT_DOUBLE | PDH_FMT_NOCAP100,
            null_mut(),
            &mut data,
        )
    } != 0
        || !matches!(data.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA)
    {
        return None;
    }
    let value = unsafe { data.Anonymous.doubleValue };
    (value.is_finite() && value >= 0.0).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_drive_letter_roots_as_counter_instances() {
        assert_eq!(drive_name(Path::new("d:\\")), Some("D:".into()));
        for invalid in ["C:", r"C:\mounted", r"\\server\share", r"\\?\Volume{123}\"] {
            assert_eq!(drive_name(Path::new(invalid)), None);
        }
    }
}
