use crate::monitor::Snapshot;
use serde::Serialize;
use std::path::PathBuf;

#[derive(Clone, Serialize)]
pub struct Temperature {
    at: u64,
    degrees: i32,
    device: String,
}

impl Temperature {
    pub fn new(at: u64, degrees: i32, device: &str) -> Self {
        Self {
            at,
            degrees,
            device: device.to_owned(),
        }
    }
}

#[derive(Default, Serialize)]
pub struct Notices {
    disk: Vec<PathBuf>,
    cpu: Option<f32>,
    memory: Option<f64>,
    pub temperature: Option<Temperature>,
}

#[derive(Default)]
pub struct Tracker {
    cpu: Sustained,
    memory: Sustained,
    pub current: Notices,
}

#[derive(Default)]
struct Sustained(Option<(u64, u64)>);

impl Sustained {
    fn observe(&mut self, at: u64, high: bool) -> bool {
        if !high {
            self.0 = None;
            return false;
        }
        let first = self
            .0
            .filter(|(_, previous)| at > *previous && at - previous <= 8_000)
            .map_or(at, |(first, _)| first);
        self.0 = Some((first, at));
        at - first >= 10_000
    }
}

impl Tracker {
    pub fn observe(&mut self, sample: &Snapshot, temperature: Option<Temperature>) {
        let memory = (sample.total != 0).then(|| 100.0 * sample.used as f64 / sample.total as f64);
        self.current = Notices {
            disk: sample
                .volumes
                .iter()
                .filter(|volume| {
                    volume.total > 0 && u128::from(volume.free) * 10 < u128::from(volume.total)
                })
                .map(|volume| volume.mount.clone())
                .collect(),
            cpu: sample
                .cpu
                .filter(|cpu| self.cpu.observe(sample.at, *cpu >= 90.0)),
            memory: memory.filter(|memory| self.memory.observe(sample.at, *memory >= 90.0)),
            temperature,
        };
        if sample.cpu.is_none() {
            self.cpu.observe(sample.at, false);
        }
        if memory.is_none() {
            self.memory.observe(sample.at, false);
        }
    }

    pub fn pause(&mut self) {
        self.cpu = Sustained::default();
        self.memory = Sustained::default();
        self.current.cpu = None;
        self.current.memory = None;
        self.current.temperature = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_notifications_require_continuous_high_samples() {
        let mut state = Sustained::default();
        assert!(!state.observe(1_000, true));
        assert!(!state.observe(6_000, true));
        assert!(state.observe(11_000, true));
        assert!(!state.observe(12_000, false));
        assert!(!state.observe(13_000, true));
        assert!(!state.observe(25_000, true));
        assert!(!state.observe(24_000, true));
    }
}
