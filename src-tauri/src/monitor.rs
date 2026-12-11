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
    network_counters: HashMap<String, (u64, u64)>,
    network_bases: HashMap<String, (u64, u64, u64, u64)>,
    network_rates: HashMap<String, (Option<u64>, Option<u64>)>,
    cpu_name: Option<String>,
    threads: usize,
    last: Option<Instant>,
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
            network_bases: HashMap::new(),
            network_rates: HashMap::new(),
            cpu_name: None,
            threads: 0,
            last: None,
            disks_at: None,
            process_at: None,
            process_ready: false,
            cores: System::physical_core_count(),
            current: None,
            cpu_history: VecDeque::with_capacity(96),
            evidence: Evidence::default(),
        }
    }

    pub fn pause(&mut self) {
        self.last = None;
        self.cpu_history.clear();
        self.evidence = Evidence::default();
        self.networks_at = None;
        self.network_counters.clear();
        self.network_bases.clear();
        self.network_rates.clear();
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
        if self
            .networks_at
            .is_none_or(|t| start.duration_since(t) >= NETWORK_ENUM_INTERVAL)
        {
            self.networks.refresh(true);
            self.networks_at = Some(start);
            self.network_bases.clear();
            for (name, data) in self.networks.iter() {
                let base = counters.get(name).copied().unwrap_or_default();
                self.network_bases.insert(
                    name.clone(),
                    (
                        data.total_received(),
                        data.total_transmitted(),
                        base.0,
                        base.1,
                    ),
                );
            }
        }
        if let Some(seconds) = elapsed.filter(|seconds| *seconds > 0.0) {
            self.network_rates.clear();
            for (name, &(rx, tx)) in &counters {
                if let Some(&(last_rx, last_tx)) = self.network_counters.get(name) {
                    self.network_rates.insert(
                        name.clone(),
                        (
                            Some(((rx.saturating_sub(last_rx)) as f64 / seconds) as u64),
                            Some(((tx.saturating_sub(last_tx)) as f64 / seconds) as u64),
                        ),
                    );
                }
            }
        }
        self.network_counters = counters;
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
                    let (rx, tx) = match self.network_bases.get(name) {
                        Some(&(base_rx, base_tx, counter_rx, counter_tx)) => {
                            match self.network_counters.get(name) {
                                Some(&(rx, tx)) => (
                                    base_rx.saturating_add(rx.saturating_sub(counter_rx)),
                                    base_tx.saturating_add(tx.saturating_sub(counter_tx)),
                                ),
                                None => (data.total_received(), data.total_transmitted()),
                            }
                        }
                        None => (data.total_received(), data.total_transmitted()),
                    };
                    let (down, up) = self
                        .network_rates
                        .get(name)
                        .copied()
                        .unwrap_or((None, None));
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

/// Reads cumulative byte counters for every interface from the Windows
/// interface table. This is much cheaper than a full network enumeration with
/// addresses, so it can run on every sample.
fn interface_counters() -> HashMap<String, (u64, u64)> {
    let mut counters = HashMap::new();
    let mut table: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
    if unsafe { GetIfTable2(&mut table) } != 0 {
        return counters;
    }
    if let Some(first) = unsafe { table.as_ref() } {
        let entries =
            unsafe { std::slice::from_raw_parts(first.Table.as_ptr(), first.NumEntries as usize) };
        for entry in entries {
            let length = entry.Alias.iter().position(|unit| *unit == 0).unwrap_or(entry.Alias.len());
            if length == 0 {
                continue;
            }
            if let Ok(name) = String::from_utf16(&entry.Alias[..length]) {
                counters.insert(name, (entry.InOctets, entry.OutOctets));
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
    fn rates_require_two_counter_reads_after_start_and_pause() {
        let mut monitor = Monitor::new();
        for _ in 0..2 {
            let baseline = monitor.sample(1);
            assert!(baseline.cpu.is_none());
            assert!(!baseline.adapters.is_empty());
            for adapter in baseline.adapters {
                assert!(adapter.down.is_none() && adapter.up.is_none());
            }

            std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
            let measured = monitor.sample(2);
            assert!((0.0..=100.0).contains(&measured.cpu.unwrap()));
            assert!(measured.adapters.iter().any(|adapter| {
                adapter.down.is_some() && adapter.up.is_some()
            }));
            monitor.pause();
        }
    }
}
