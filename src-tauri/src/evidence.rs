use crate::disk_io::{DiskIo, drive_name};
use crate::monitor::Volume;
use serde::Serialize;
use std::collections::{BTreeMap, VecDeque};

const WINDOW: u64 = 40_000;
const SPAN: u64 = 30_000;
const GAP: u64 = 8_000;
const MIB: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RecommendationPage {
    Processes,
    MemoryProcesses,
    Hardware,
    Startup,
    Toolbox,
    Cleaner,
}

#[derive(Serialize)]
pub struct Observation {
    pub name: &'static str,
    pub status: &'static str,
    pub evidence: String,
    pub action: &'static str,
    pub destination: RecommendationPage,
}

#[derive(Clone)]
pub struct ProcessReading {
    pub pid: u32,
    pub started: u64,
    pub name: String,
    pub memory: u64,
    pub cpu: Option<f32>,
}

type ProcessFrame = (u64, BTreeMap<(u32, u64), ProcessReading>);

#[derive(Default)]
pub struct Evidence {
    disks: BTreeMap<String, VecDeque<(u64, DiskIo)>>,
    processes: VecDeque<ProcessFrame>,
}

fn continuous<T>(samples: &[(u64, T)]) -> bool {
    samples.len() >= 5
        && samples.last().unwrap().0.saturating_sub(samples[0].0) >= SPAN
        && samples.windows(2).all(|pair| {
            let delta = pair[1].0.saturating_sub(pair[0].0);
            (1..=GAP).contains(&delta)
        })
}

pub(crate) fn continuous_span(
    mut newest_first: impl Iterator<Item = u64>,
    minimum: usize,
    max_gap: u64,
) -> Option<u64> {
    let latest = newest_first.next()?;
    let mut oldest = latest;
    let mut count = 1;
    for time in newest_first {
        if time >= oldest || oldest - time > max_gap {
            break;
        }
        oldest = time;
        count += 1;
    }
    (count >= minimum && latest - oldest >= SPAN).then_some(latest - oldest)
}

impl Evidence {
    pub fn disk_sample(&mut self, at: u64, volumes: &[Volume]) {
        self.disks.retain(|key, _| {
            volumes
                .iter()
                .any(|volume| drive_name(&volume.mount).as_ref() == Some(key))
        });
        for (drive, io) in volumes
            .iter()
            .filter_map(|v| drive_name(&v.mount).map(|drive| (drive, v.io)))
        {
            let readings = self.disks.entry(drive).or_default();
            readings.push_back((at, io));
            while readings.len() > 96
                || readings
                    .front()
                    .is_some_and(|item| at.saturating_sub(item.0) > WINDOW)
            {
                readings.pop_front();
            }
        }
    }

    pub fn process_due(&self, at: u64) -> bool {
        self.processes
            .back()
            .is_none_or(|frame| at.saturating_sub(frame.0) >= 5000)
    }

    pub fn process_sample(&mut self, at: u64, values: impl Iterator<Item = ProcessReading>) {
        let frame = values
            .filter(|p| p.pid > 4 && p.started > 0)
            .map(|p| ((p.pid, p.started), p))
            .collect();
        self.processes.push_back((at, frame));
        while self.processes.len() > 10
            || self
                .processes
                .front()
                .is_some_and(|item| at.saturating_sub(item.0) > WINDOW)
        {
            self.processes.pop_front();
        }
    }

    pub fn diagnose(&self, at: u64) -> (bool, Vec<Observation>) {
        let mut findings = Vec::new();
        let mut busy = false;
        for (drive, samples) in &self.disks {
            let mut newer: Option<u64> = None;
            let mut recent: Vec<_> = samples
                .iter()
                .rev()
                .take_while(|(time, io)| {
                    let gap_ok = newer.map_or(at.saturating_sub(*time) <= GAP, |next| {
                        (1..=GAP).contains(&next.saturating_sub(*time))
                    });
                    newer = Some(*time);
                    *time <= at
                        && at.saturating_sub(*time) <= WINDOW
                        && gap_ok
                        && io.active_percent.is_some_and(|n| n >= 90.0)
                })
                .copied()
                .collect();
            recent.reverse();
            let saturated = continuous(&recent);
            if saturated {
                busy = true;
                let slow = recent.iter().all(|(_, io)| {
                    io.read_per_second
                        .zip(io.write_per_second)
                        .is_some_and(|(read, write)| read.saturating_add(write) <= MIB)
                });
                findings.push(Observation {
                    name: "磁盘持续活动",
                    status: "警告",
                    evidence: format!(
                        "{drive} 连续 {} 秒活动率 ≥90%{}",
                        (recent.last().unwrap().0 - recent[0].0) / 1000,
                        if slow {
                            "，合计吞吐连续 ≤1 MiB/s，建议核对小块 I/O 或等待"
                        } else {
                            ""
                        }
                    ),
                    action: "查看硬件监控和进程磁盘活动",
                    destination: RecommendationPage::Hardware,
                });
            }
        }
        let Some((latest, active)) = self.processes.back() else {
            return (busy, findings);
        };
        if *latest > at || at - latest > GAP {
            return (busy, findings);
        }
        let mut growth = Vec::new();
        let mut cpu = Vec::new();
        for (key, process) in active {
            let mut recent: Vec<_> = self
                .processes
                .iter()
                .rev()
                .map_while(|(time, frame)| frame.get(key).map(|p| (*time, p)))
                .take_while(|(time, _)| at.saturating_sub(*time) <= WINDOW)
                .collect();
            recent.reverse();
            let initial = recent[0].1.memory;
            let duration = latest.saturating_sub(recent[0].0) / 1000;
            let delta = process.memory.saturating_sub(initial);
            if continuous(&recent)
                && initial > 0
                && delta >= 64 * MIB
                && delta >= initial / 4
                && recent
                    .windows(2)
                    .all(|pair| pair[1].1.memory >= pair[0].1.memory)
                && recent
                    .windows(2)
                    .filter(|pair| pair[1].1.memory > pair[0].1.memory)
                    .count()
                    >= 3
            {
                growth.push((
                    delta,
                    Observation {
                        name: "进程内存持续增长",
                        status: "警告",
                        evidence: format!(
                            "{}（PID {}）工作集在 {duration} 秒内增长 {:.1} MiB",
                            process.name,
                            process.pid,
                            delta as f64 / MIB as f64
                        ),
                        action: "查看进程工作集和应用活动",
                        destination: RecommendationPage::MemoryProcesses,
                    },
                ));
            }
            if let Some(cpu_span) = continuous_span(
                recent
                    .iter()
                    .rev()
                    .take_while(|(_, p)| p.cpu.is_some_and(|usage| usage >= 85.0))
                    .map(|(time, _)| *time),
                5,
                GAP,
            ) {
                let duration = cpu_span / 1000;
                cpu.push((
                    process.cpu.unwrap_or_default(),
                    Observation {
                        name: "进程持续高 CPU",
                        status: "信息",
                        evidence: format!(
                            "{}（PID {}）连续 {duration} 秒占用至少 85% 的单逻辑核心时间",
                            process.name, process.pid
                        ),
                        action: "核对进程当前工作和 CPU 占用",
                        destination: RecommendationPage::Processes,
                    },
                ));
            }
        }
        growth.sort_by_key(|(delta, _)| std::cmp::Reverse(*delta));
        cpu.sort_by(|a, b| b.0.total_cmp(&a.0));
        findings.extend(growth.into_iter().take(5).map(|(_, finding)| finding));
        findings.extend(cpu.into_iter().take(5).map(|(_, finding)| finding));
        (busy, findings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_continuous_identity_and_several_memory_increases() {
        let mut evidence = Evidence::default();
        for i in 0..=7 {
            evidence.process_sample(
                i * 5000,
                [ProcessReading {
                    pid: 700,
                    started: 1,
                    name: "fixture".into(),
                    memory: (30 + i * 16) * MIB,
                    cpu: Some(if i == 0 { 15. } else { 95. }),
                }]
                .into_iter(),
            );
        }
        assert_eq!(evidence.diagnose(35_000).1.len(), 2);
        assert!(evidence.diagnose(34_999).1.is_empty());
        assert!(evidence.diagnose(44_000).1.is_empty());
        evidence.process_sample(
            40_000,
            [ProcessReading {
                pid: 700,
                started: 2,
                name: "fixture".into(),
                memory: 900 * MIB,
                cpu: Some(99.),
            }]
            .into_iter(),
        );
        assert!(evidence.diagnose(40_000).1.is_empty());
    }
    #[test]
    fn disk_saturation_needs_continuity_and_reports_low_throughput() {
        let mut evidence = Evidence::default();
        let samples = (0..=6)
            .map(|i| {
                (
                    1000 + i * 5000,
                    DiskIo {
                        active_percent: Some(95.),
                        read_per_second: Some(128),
                        write_per_second: Some(0),
                    },
                )
            })
            .collect();
        evidence.disks.insert("C:".into(), samples);
        evidence.disks.get_mut("C:").unwrap().push_front((
            0,
            DiskIo {
                active_percent: Some(12.0),
                ..DiskIo::default()
            },
        ));
        assert!(!evidence.diagnose(30_000).0);
        let (busy, findings) = evidence.diagnose(31_000);
        assert!(busy && findings[0].evidence.contains("≤1 MiB/s"));
        evidence.disks.get_mut("C:").unwrap()[4].1.active_percent = None;
        assert!(!evidence.diagnose(31_000).0);
    }
}
