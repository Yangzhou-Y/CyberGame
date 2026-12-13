use crate::disk_io::{DiskCounters, DiskIo, drive_name};
use crate::evidence::{Evidence, ProcessReading};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    time::{Duration, Instant},
};
use sysinfo::{Disks, Networks, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use windows_sys::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_TABLE2};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

/// Windows address enumeration is the expensive part of a network refresh, so
/// names and addresses are refreshed on this cadence while traffic counters are
/// read from the interface table on every sample.
const NETWORK_ENUM_INTERVAL: Duration = Duration::from_secs(10);

#[derive(Clone, Serialize)]
pub struct Volume {
    pub name: String,
    pub mount: PathBuf,
    pub kind: String,
    pub total: u64,
    pub free: u64,
    pub io: DiskIo,
}

#[derive(Clone, Serialize)]
pub struct Adapter {
    name: String,
    addresses: Vec<String>,
    rx: u64,
    tx: u64,
    down: Option<u64>,
    up: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct Snapshot {
    pub at: u64,
    pub sampling_period: u64,
    pub cpu: Option<f32>,
    pub cpu_name: Option<String>,
    pub cores: Option<usize>,
    pub threads: usize,
    pub mhz: Option<u64>,
    pub used: u64,
    pub total: u64,
    pub available: u64,
    pub commit: Option<u64>,
    pub commit_limit: Option<u64>,
    pub uptime: u64,
    pub volumes: Vec<Volume>,
    pub adapters: Vec<Adapter>,
}

#[derive(Serialize)]
pub struct Process {
    pub(crate) pid: u32,
    pub(crate) started: u64,
    pub name: String,
    cpu: Option<f32>,
    memory: u64,
    pub(crate) path: Option<PathBuf>,
    read: u64,
    written: u64,
}
impl Process {
    pub(crate) fn cpu(&self) -> Option<f32> {
        self.cpu
    }

    pub(crate) fn memory(&self) -> u64 {
        self.memory
    }
}

pub struct Monitor {
    system: System,
    disks: Disks,
    counters: Option<DiskCounters>,
    disk_mounts: Vec<PathBuf>,
    networks: Networks,
    networks_at: Option<Instant>,
    network_counters: HashMap<String, Traffic>,
    cpu_name: Option<String>,
    threads: usize,
    last: Option<Instant>,
    sampling_period: u64,
    disks_at: Option<Instant>,
    process_at: Option<Instant>,
    process_ready: bool,
    cores: Option<usize>,
    pub current: Option<Snapshot>,
    pub cpu_history: VecDeque<(u64, f32)>,
    pub evidence: Evidence,
}

impl Monitor {
    pub fn new() -> Self {
        Self {
            system: System::new(),
            disks: Disks::new(),
            counters: None,
            disk_mounts: Vec::new(),
            networks: Networks::new(),
            networks_at: None,
            network_counters: HashMap::new(),
            cpu_name: None,
            threads: 0,
            last: None,
            sampling_period: 0,
            disks_at: None,
            process_at: None,
            process_ready: false,
            cores: System::physical_core_count(),
            current: None,
            cpu_history: VecDeque::with_capacity(96),
            evidence: Evidence::default(),
        }
    }

    pub fn warming_up(&self) -> bool {
        self.last.is_none()
    }

    pub fn pause(&mut self) {
        if self.last.take().is_some() {
            self.sampling_period += 1;
        }
        self.cpu_history.clear();
        self.evidence = Evidence::default();
        self.networks_at = None;
        self.network_counters.clear();
        if let Some(counters) = self.counters.as_mut() {
            counters.reset();
        }
    }

    pub fn sample(&mut self, at: u64) -> Snapshot {
        let start = Instant::now();
        let elapsed = self
            .last
            .replace(start)
            .map(|t| start.duration_since(t).as_secs_f64());
        self.system.refresh_cpu_usage();
        let counters = interface_counters();
        // Re-enumerate immediately when the native table cannot account for a
        // known adapter. Never present a cached total as a fresh measurement.
        if self
            .networks_at
            .is_none_or(|t| start.duration_since(t) >= NETWORK_ENUM_INTERVAL)
            || self
                .networks
                .iter()
                .any(|(name, _)| !counters.contains_key(name))
        {
            self.networks.refresh(true);
            self.networks_at = Some(start);
        }
        let previous = std::mem::replace(&mut self.network_counters, counters);
        let memory = memory_bytes();
        if self.disks_at.is_none_or(|t| t.elapsed().as_secs() >= 10) {
            self.disks.refresh(true);
            let mut mounts: Vec<_> = self
                .disks
                .iter()
                .map(|disk| disk.mount_point().to_owned())
                .collect();
            mounts.sort();
            if self.counters.is_none() || mounts != self.disk_mounts {
                self.counters = DiskCounters::new(&mounts);
                self.disk_mounts = mounts;
            }
            self.system.refresh_cpu_frequency();
            self.disks_at = Some(start);
        }
        let cpu = elapsed.map(|_| self.system.global_cpu_usage());
        let (commit, commit_limit) = commit_bytes().unzip();
        let disk_io = self
            .counters
            .as_mut()
            .map(DiskCounters::collect)
            .unwrap_or_default();
        if let Some(cpu) = cpu {
            self.cpu_history.push_back((at, cpu));
            if self.cpu_history.len() > 96 {
                self.cpu_history.pop_front();
            }
        }
        if self.cpu_name.is_none() {
            self.cpu_name = self
                .system
                .cpus()
                .first()
                .map(|cpu| cpu.brand().trim().to_owned())
                .filter(|name| !name.is_empty());
        }
        if self.threads == 0 {
            self.threads = self.system.cpus().len();
        }
        let (used, total, available) = match memory {
            Some((total, available)) => (total.saturating_sub(available), total, available),
            None => {
                self.system.refresh_memory();
                (
                    self.system.used_memory(),
                    self.system.total_memory(),
                    self.system.available_memory(),
                )
            }
        };
        let snapshot = Snapshot {
            at,
            sampling_period: self.sampling_period,
            cpu,
            cpu_name: self.cpu_name.clone(),
            cores: self.cores,
            threads: self.threads,
            mhz: self
                .system
                .cpus()
                .first()
                .map(|cpu| cpu.frequency())
                .filter(|hz| *hz > 0),
            used,
            total,
            available,
            commit,
            commit_limit,
            uptime: System::uptime(),
            volumes: self
                .disks
                .iter()
                .map(|disk| Volume {
                    name: disk.name().to_string_lossy().into(),
                    mount: disk.mount_point().into(),
                    kind: format!("{:?}", disk.kind()),
                    total: disk.total_space(),
                    free: disk.available_space(),
                    io: drive_name(disk.mount_point())
                        .and_then(|drive| disk_io.get(&drive).copied())
                        .unwrap_or_default(),
                })
                .collect(),
            adapters: self
                .networks
                .iter()
                .map(|(name, data)| {
                    let current = self.network_counters.get(name);
                    // Both sysinfo and GetIfTable2 expose the same cumulative octets.
                    // Adding a delta to a separately sampled total double-counts traffic.
                    let (rx, tx) = current
                        .map(|t| (t.rx, t.tx))
                        .unwrap_or_else(|| (data.total_received(), data.total_transmitted()));
                    let (down, up) = traffic_rates(previous.get(name), current, elapsed);
                    Adapter {
                        name: name.clone(),
                        addresses: data.ip_networks().iter().map(ToString::to_string).collect(),
                        rx,
                        tx,
                        down,
                        up,
                    }
                })
                .collect(),
        };
        self.evidence.disk_sample(at, &snapshot.volumes);
        if self.evidence.process_due(at) {
            self.refresh_process_table();
            self.evidence.process_sample(
                at,
                self.system.processes().values().map(|p| ProcessReading {
                    pid: p.pid().as_u32(),
                    started: p.start_time(),
                    name: p.name().to_string_lossy().into(),
                    memory: p.memory(),
                    cpu: self.process_ready.then(|| p.cpu_usage()),
                }),
            );
        }
        self.current = Some(snapshot.clone());
        snapshot
    }

    fn refresh_process_table(&mut self) {
        if self
            .process_at
            .is_none_or(|t| t.elapsed().as_millis() >= 950)
        {
            self.system.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing()
                    .with_cpu()
                    .with_memory()
                    .with_disk_usage()
                    .with_exe(UpdateKind::OnlyIfNotSet),
            );
            self.process_ready = self.process_at.replace(Instant::now()).is_some();
        }
    }

    pub fn processes(&mut self) -> Vec<Process> {
        self.refresh_process_table();
        let threads = self.system.cpus().len().max(1) as f32;
        let mut entries: Vec<_> = self
            .system
            .processes()
            .values()
            .map(|p| Process {
                pid: p.pid().as_u32(),
                started: p.start_time(),
                name: p.name().to_string_lossy().into(),
                cpu: self.process_ready.then(|| p.cpu_usage() / threads),
                memory: p.memory(),
                path: p.exe().map(PathBuf::from),
                read: p.disk_usage().read_bytes,
                written: p.disk_usage().written_bytes,
            })
            .collect();
        entries.sort_by(|a, b| {
            b.cpu
                .unwrap_or_default()
                .total_cmp(&a.cpu.unwrap_or_default())
                .then(b.memory.cmp(&a.memory))
        });
        entries
    }
}

#[derive(Serialize)]
pub struct Capacity {
    pub used: u64,
    pub total: u64,
}

impl Capacity {
    fn from_free((total, free): (u64, u64)) -> Option<Self> {
        let used = total.checked_sub(free)?;
        (total > 0).then_some(Self { used, total })
    }

    pub fn used_percent(&self) -> f64 {
        self.used as f64 * 100.0 / self.total as f64
    }

    pub fn free_percent(&self) -> f64 {
        (self.total - self.used) as f64 * 100.0 / self.total as f64
    }
}

#[derive(Serialize)]
pub struct DiagnosticCapacity {
    pub at: u64,
    pub physical: Option<Capacity>,
    pub commit: Option<Capacity>,
    pub disk: Option<Capacity>,
}

/// A manual diagnosis must not reuse the last dashboard frame or resume monitoring.
pub fn diagnostic_capacity(system_drive: Option<&str>) -> DiagnosticCapacity {
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let disk = system_drive.and_then(|drive| {
        let root: Vec<u16> = format!("{drive}\\\0").encode_utf16().collect();
        let (mut free, mut total) = (0, 0);
        let path = root.as_ptr();
        let ok = unsafe { GetDiskFreeSpaceExW(path, &mut free, &mut total, std::ptr::null_mut()) };
        if ok == 0 {
            return None;
        }
        Capacity::from_free((total, free))
    });
    let physical = memory_bytes().and_then(Capacity::from_free);
    let commit = commit_bytes().and_then(|(used, total)| {
        if total == 0 {
            return None;
        }
        Some(Capacity { used, total })
    });
    DiagnosticCapacity {
        at: crate::now(),
        physical,
        commit,
        disk,
    }
}

fn commit_bytes() -> Option<(u64, u64)> {
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    let mut info = PERFORMANCE_INFORMATION::default();
    if unsafe { GetPerformanceInfo(&mut info, size_of::<PERFORMANCE_INFORMATION>() as u32) } == 0 {
        return None;
    }
    Some((
        (info.CommitTotal as u64).checked_mul(info.PageSize as u64)?,
        (info.CommitLimit as u64).checked_mul(info.PageSize as u64)?,
    ))
}

#[derive(Clone, Copy)]
struct Traffic {
    index: u32,
    rx: u64,
    tx: u64,
}

fn traffic_rates(
    before: Option<&Traffic>,
    after: Option<&Traffic>,
    seconds: Option<f64>,
) -> (Option<u64>, Option<u64>) {
    let (Some(a), Some(b), Some(dt)) = (before, after, seconds) else {
        return (None, None);
    };
    if dt <= 0.0 || !dt.is_finite() || a.index != b.index {
        return (None, None);
    }
    let rate = |new: u64, old| new.checked_sub(old).map(|n| (n as f64 / dt) as u64);
    (rate(b.rx, a.rx), rate(b.tx, a.tx))
}

/// Reads cumulative byte counters for every interface from the Windows
/// interface table. This is much cheaper than a full network enumeration with
/// addresses, so it can run on every sample.
fn interface_counters() -> HashMap<String, Traffic> {
    let mut counters = HashMap::new();
    let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
    if unsafe { GetIfTable2(&mut table) } != 0 {
        return counters;
    }
    if !table.is_null() {
        // Windows allocates NumEntries rows after the variable-length header.
        let entries = unsafe {
            let rows = std::ptr::addr_of!((*table).Table)
                .cast::<windows_sys::Win32::NetworkManagement::IpHelper::MIB_IF_ROW2>();
            std::slice::from_raw_parts(rows, (*table).NumEntries as usize)
        };
        for entry in entries {
            let length = entry
                .Alias
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(entry.Alias.len());
            if length == 0 {
                continue;
            }
            if let Ok(name) = String::from_utf16(&entry.Alias[..length]) {
                counters.insert(
                    name,
                    Traffic {
                        index: entry.InterfaceIndex,
                        rx: entry.InOctets,
                        tx: entry.OutOctets,
                    },
                );
            }
        }
    }
    unsafe { FreeMibTable(table as *const core::ffi::c_void) };
    counters
}

/// Physical memory in bytes, measured directly so the monitor does not pay for
/// a full sysinfo memory refresh on every sample.
fn memory_bytes() -> Option<(u64, u64)> {
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    (unsafe { GlobalMemoryStatusEx(&mut status) } != 0)
        .then_some((status.ullTotalPhys, status.ullAvailPhys))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capacity_rejects_impossible_totals_and_preserves_boundary_values() {
        assert!(Capacity::from_free((0, 0)).is_none());
        assert!(Capacity::from_free((100, 101)).is_none());
        let capacity = Capacity::from_free((200, 10)).unwrap();
        assert_eq!(capacity.used_percent(), 95.0);
        assert_eq!(capacity.free_percent(), 5.0);
        assert_eq!(Capacity::from_free((100, 0)).unwrap().free_percent(), 0.0);
    }

    #[test]
    fn traffic_requires_matching_interfaces_and_monotonic_counters() {
        let first = Traffic {
            index: 3,
            rx: 900,
            tx: 1200,
        };
        let next = Traffic {
            index: 3,
            rx: 1100,
            tx: 1200,
        };
        let rates = |b: &Traffic| traffic_rates(Some(&first), Some(b), Some(0.5));
        assert_eq!(rates(&next), (Some(400), Some(0)));
        assert_eq!(rates(&Traffic { index: 8, ..next }), (None, None));
        assert_eq!(rates(&Traffic { rx: 5, ..next }), (None, Some(0)));
        assert_eq!(traffic_rates(None, Some(&next), Some(1.0)), (None, None));
        assert_eq!(traffic_rates(Some(&first), None, Some(1.0)), (None, None));
        assert_eq!(
            traffic_rates(Some(&first), Some(&next), Some(0.0)),
            (None, None)
        );
    }

    #[test]
    fn rates_require_two_counter_reads_after_start_and_pause() {
        let mut monitor = Monitor::new();
        for period in 0..2 {
            assert!(monitor.warming_up());
            let baseline = monitor.sample(1);
            assert_eq!(baseline.sampling_period, period);
            assert!(baseline.cpu.is_none());
            assert!(!baseline.adapters.is_empty());
            for adapter in baseline.adapters {
                assert!(adapter.down.is_none() && adapter.up.is_none());
            }

            std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
            let measured = monitor.sample(2);
            assert_eq!(measured.sampling_period, period);
            assert!((0.0..=100.0).contains(&measured.cpu.unwrap()));
            assert!(
                measured
                    .adapters
                    .iter()
                    .any(|adapter| { adapter.down.is_some() && adapter.up.is_some() })
            );
            monitor.pause();
            monitor.pause();
            assert_eq!(monitor.current.as_ref().unwrap().sampling_period, period);
        }
    }
}
