use crate::{gpu_sensors, windows::Tool};
use serde::Serialize;
use serde_json::Value;
use std::{
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    time::Instant,
};

#[derive(Serialize)]
pub struct Sensors {
    pub gpu_load: Option<f64>,
    pub gpu_temperature: Option<i32>,
    pub temperature_device: Option<String>,
}

// A recording can have several sampling periods separated by pauses.
type Session = Option<(i64, u64)>;

#[derive(Serialize)]
pub struct Reading<T> {
    #[serde(skip)]
    session: Session,
    pub at: u64,
    #[serde(flatten)]
    pub values: T,
}

impl<T> Reading<T> {
    fn valid(&self, session: Session, at: u64, lifetime: u64) -> bool {
        self.session == session && self.at <= at && at - self.at <= lifetime
    }
}

#[derive(Serialize)]
pub struct Cpu {
    status: &'static str,
    hottest: Option<CpuTemperature>,
}

#[derive(Serialize)]
struct CpuTemperature {
    provider: String,
    cpu: String,
    name: String,
    celsius: f64,
}

fn cpu_snapshot(value: &Value) -> Cpu {
    let status = match value["status"].as_str() {
        Some("missing") => "missing",
        Some("empty") => "empty",
        Some("denied") => "denied",
        Some("ok") => "ok",
        _ => "error",
    };
    let readings = match (status, value["readings"].as_array()) {
        ("ok", Some(items)) => items.as_slice(),
        _ => &[],
    };
    let hottest = readings
        .iter()
        .filter_map(|sensor| {
            let provider = value["provider"].as_str()?;
            let cpu = sensor["cpu"].as_str()?.trim();
            let name = sensor["name"].as_str()?.trim();
            let celsius = sensor["celsius"].as_f64()?;
            if !matches!(provider, "LibreHardwareMonitor" | "OpenHardwareMonitor")
                || cpu.is_empty()
                || name.is_empty()
                || !(celsius > 0.0 && celsius <= 150.0)
            {
                return None;
            }
            Some(CpuTemperature {
                provider: provider.to_owned(),
                cpu: cpu.to_owned(),
                name: name.to_owned(),
                celsius,
            })
        })
        .max_by(|a, b| a.celsius.total_cmp(&b.celsius));
    let status = if status == "ok" && hottest.is_none() {
        "empty"
    } else {
        status
    };
    Cpu { status, hottest }
}

// Keep a single request in flight per probe. A slow WMI query must not
// hold up native sampling, other sensors, or queue work across sessions.
struct Probe<T> {
    request: SyncSender<Session>,
    result: Receiver<Reading<T>>,
    pending: bool,
    last_request: Option<(Session, Instant)>,
    latest: Option<Reading<T>>,
}

impl<T: Send + 'static> Probe<T> {
    fn spawn(name: &str, read: fn(Session) -> T) -> std::io::Result<Self> {
        let (request, requests) = sync_channel(1);
        let (results, result) = sync_channel(1);
        std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                while let Ok(session) = requests.recv() {
                    let values = read(session);
                    let _ = results.try_send(Reading {
                        session,
                        at: crate::now(),
                        values,
                    });
                }
            })?;
        Ok(Self {
            request,
            result,
            pending: false,
            last_request: None,
            latest: None,
        })
    }

    fn poll(
        &mut self,
        session: Session,
        at: u64,
        unavailable: fn(&T) -> bool,
    ) -> Option<&Reading<T>> {
        if let Ok(reading) = self.result.try_recv() {
            self.latest = Some(reading);
            self.pending = false;
        }
        let backoff = self
            .latest
            .as_ref()
            .is_some_and(|r| r.session == session && unavailable(&r.values));
        let interval = if backoff { 60 } else { 10 };
        if !self.pending
            && self
                .last_request
                .is_none_or(|(id, sent)| id != session || sent.elapsed().as_secs() >= interval)
            && self.request.try_send(session).is_ok()
        {
            self.pending = true;
            self.last_request = Some((session, Instant::now()));
        }
        self.latest
            .as_ref()
            .filter(|r| r.valid(session, at, if backoff { 60_000 } else { 15_000 }))
    }
}

pub struct Collector {
    gpu: Probe<Sensors>,
    cpu: Probe<Cpu>,
}

type Samples<'a> = (Option<&'a Reading<Sensors>>, Option<&'a Reading<Cpu>>);

impl Collector {
    pub fn poll(&mut self, session: Session, at: u64) -> Samples<'_> {
        let gpu = self.gpu.poll(session, at, |_| false);
        let cpu = session.and_then(|_| self.cpu.poll(session, at, |r| r.hottest.is_none()));
        (gpu, cpu)
    }
}

pub fn worker() -> std::io::Result<Collector> {
    let gpu = Probe::spawn("cybergame-gpu", |session| {
        let gpu = session.and_then(|_| Tool::Gpu.run().ok());
        let driver = Tool::Nvidia.run().ok();
        let adapters = gpu_sensors::read().unwrap_or_default();
        let mut values = parse(gpu.as_deref(), driver.as_deref());
        include_windows_temperature(&mut values, adapters);
        values
    })?;
    let cpu = Probe::spawn("cybergame-cpu-temperature", |_| {
        cpu_snapshot(&crate::windows::cpu_sensors().unwrap_or_default())
    })?;
    Ok(Collector { gpu, cpu })
}

fn parse(gpu: Option<&str>, driver: Option<&str>) -> Sensors {
    let gpu_load = gpu
        .and_then(|value| serde_json::from_str::<Value>(value).ok())
        .and_then(|value| value["peak"]["Load"].as_f64())
        .filter(|load| (0.0..=100.0).contains(load));
    let hottest = driver
        .into_iter()
        .flat_map(str::lines)
        .filter_map(|line| {
            // The five trailing columns are numeric or unavailable. A device name may contain commas.
            let mut columns = line.rsplitn(6, ',').map(str::trim);
            let temperature = columns.nth(4)?.parse::<i32>().ok()?;
            let device = columns.next()?.trim_matches('"');
            (!device.is_empty() && (-40..=150).contains(&temperature))
                .then_some((temperature, device.to_owned()))
        })
        .max_by_key(|(temperature, _)| *temperature);
    let (gpu_temperature, temperature_device) = hottest.unzip();
    Sensors {
        gpu_load,
        gpu_temperature,
        temperature_device,
    }
}

fn include_windows_temperature(
    sensors: &mut Sensors,
    adapters: impl IntoIterator<Item = gpu_sensors::Reading>,
) {
    for adapter in adapters {
        let Some(temperature) = adapter.temperature_c else {
            continue;
        };
        let temperature = temperature.trunc() as i32;
        if !adapter.name.is_empty()
            && sensors
                .gpu_temperature
                .is_none_or(|current| temperature > current)
        {
            sensors.gpu_temperature = Some(temperature);
            sensors.temperature_device = Some(adapter.name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_the_hottest_named_cpu_sensor_and_its_source() {
        let mut snapshot = serde_json::json!({
            "provider":"LibreHardwareMonitor", "status":"ok",
            "readings":[
                {"cpu":"cpu/0","name":"Core 1","celsius":51.9},
                {"cpu":"cpu/1","name":"Package","celsius":65.5},
                {"cpu":"cpu/1","name":"Out of range","celsius":151},
                {"cpu":"","name":"Unknown","celsius":95}
            ]
        });
        let reading = Reading {
            session: Some((10, 1)),
            at: 1000,
            values: cpu_snapshot(&snapshot),
        };
        let point = serde_json::to_value(&reading).unwrap();
        assert_eq!(point["hottest"]["celsius"], 65.5);
        assert_eq!(point["hottest"]["cpu"], "cpu/1");
        assert_eq!(point["hottest"]["name"], "Package");
        assert_eq!(point["hottest"]["provider"], "LibreHardwareMonitor");
        assert_eq!(point["at"], 1000);
        assert!(point.get("session").is_none());
        snapshot["status"] = "denied".into();
        assert!(cpu_snapshot(&snapshot).hottest.is_none());
        snapshot["status"] = "ok".into();
        snapshot["provider"] = "unrecognized".into();
        assert_eq!(cpu_snapshot(&snapshot).status, "empty");
        assert_eq!(cpu_snapshot(&Value::Null).status, "error");
    }

    #[test]
    fn ignores_sensor_readings_from_another_period_session_or_clock() {
        let session = Some((5, 1));
        let reading = Reading {
            session,
            at: 1000,
            values: (),
        };
        assert!(reading.valid(session, 16_000, 15_000));
        assert!(!reading.valid(session, 16_001, 15_000));
        assert!(!reading.valid(session, 999, 15_000));
        assert!(!reading.valid(Some((5, 2)), 1100, 15_000));
        assert!(!reading.valid(Some((6, 1)), 1100, 15_000));
        assert!(!reading.valid(None, 1100, 15_000));
    }

    #[test]
    fn preserves_real_zero_and_disregards_unavailable_sensor_fields() {
        let sensors = parse(
            Some(r#"{"peak":{"Load":0}}"#),
            Some("NVIDIA, N/A, 800, 0, 1, 2"),
        );
        assert_eq!(sensors.gpu_load, Some(0.0));
        assert_eq!(sensors.gpu_temperature, None);
        let sensors = parse(
            Some(r#"{"peak":{"Load":101}}"#),
            Some(
                "Board A, 41, 900, 0, 1, 2\n\"Board, B\", 53, 700, 0, 1, 2\nBoard C, 9999, 900, 0, 1, 2",
            ),
        );
        assert_eq!(sensors.gpu_load, None);
        assert_eq!(sensors.gpu_temperature, Some(53));
        assert_eq!(sensors.temperature_device.as_deref(), Some("Board, B"));
    }
}
