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

pub struct Reading {
    pub session: Option<i64>,
    pub at: u64,
    pub values: Sensors,
}

pub struct Collector {
    request: SyncSender<Option<i64>>,
    result: Receiver<Reading>,
    last_request: Option<(Option<i64>, Instant)>,
    latest: Option<Reading>,
}

impl Collector {
    pub fn poll(&mut self, session: Option<i64>, at: u64) -> Option<&Reading> {
        if let Ok(reading) = self.result.try_recv() {
            self.latest = Some(reading);
        }
        if self
            .last_request
            .is_none_or(|(id, sent)| id != session || sent.elapsed().as_secs() >= 10)
            && self.request.try_send(session).is_ok()
        {
            self.last_request = Some((session, Instant::now()));
        }
        self.latest.as_ref().filter(|reading| {
            reading.session == session && reading.at <= at && at - reading.at <= 15_000
        })
    }
}

pub fn worker() -> std::io::Result<Collector> {
    let (request, requests) = sync_channel::<Option<i64>>(1);
    let (results, result) = sync_channel(1);
    std::thread::Builder::new()
        .name("nexus-game-sensors".into())
        .spawn(move || {
            while let Ok(session) = requests.recv() {
                let gpu = session.and_then(|_| Tool::Gpu.run().ok());
                let driver = Tool::Nvidia.run().ok();
                let adapters = gpu_sensors::read().unwrap_or_default();
                let mut values = parse(gpu.as_deref(), driver.as_deref());
                include_windows_temperature(&mut values, adapters);
                let _ = results.try_send(Reading {
                    session,
                    at: crate::now(),
                    values,
                });
            }
        })?;
    Ok(Collector {
        request,
        result,
        last_request: None,
        latest: None,
    })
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
