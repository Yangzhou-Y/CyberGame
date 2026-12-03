use serde::Serialize;
use std::{
    fs::OpenOptions,
    io,
    mem::offset_of,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Storage::{
        FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE},
        Nvme::{NVME_HEALTH_INFO_LOG, NVME_LOG_PAGE_HEALTH_INFO},
    },
    System::{IO::DeviceIoControl, Ioctl::*},
};

#[derive(Serialize)]
pub struct Health {
    temperature_c: Option<i32>,
    percentage_used: u8,
    power_on_hours: String,
    media_errors: String,
    critical_warning: u8,
}

#[repr(C)]
struct Query {
    property: STORAGE_PROPERTY_ID,
    kind: STORAGE_QUERY_TYPE,
    protocol: STORAGE_PROTOCOL_SPECIFIC_DATA,
    payload: [u8; size_of::<NVME_HEALTH_INFO_LOG>()],
}

pub fn read(disk: u32) -> io::Result<Health> {
    let device = OpenOptions::new()
        .access_mode(0)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(format!(r"\\.\PhysicalDrive{disk}"))?;
    let query = Query {
        property: StorageDeviceProtocolSpecificProperty,
        kind: PropertyStandardQuery,
        protocol: STORAGE_PROTOCOL_SPECIFIC_DATA {
            ProtocolType: ProtocolTypeNvme,
            DataType: NVMeDataTypeLogPage as u32,
            ProtocolDataRequestValue: NVME_LOG_PAGE_HEALTH_INFO as u32,
            ProtocolDataOffset: size_of::<STORAGE_PROTOCOL_SPECIFIC_DATA>() as u32,
            ProtocolDataLength: size_of::<NVME_HEALTH_INFO_LOG>() as u32,
            ..Default::default()
        },
        payload: [0; size_of::<NVME_HEALTH_INFO_LOG>()],
    };
    let mut result = [0_u8; size_of::<Query>()];
    let mut written = 0;
    if unsafe {
        DeviceIoControl(
            device.as_raw_handle(),
            IOCTL_STORAGE_QUERY_PROPERTY,
            (&query as *const Query).cast(),
            size_of::<Query>() as u32,
            result.as_mut_ptr().cast(),
            result.len() as u32,
            &mut written,
            null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    decode(&result[..(written as usize).min(result.len())])
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "NVMe 健康日志格式无效"))
}

fn decode(bytes: &[u8]) -> Option<Health> {
    let header = size_of::<STORAGE_PROTOCOL_DATA_DESCRIPTOR>();
    if bytes.len() < header {
        return None;
    }
    // Win32 returns a C descriptor whose fields are all integers.
    let descriptor = unsafe {
        bytes
            .as_ptr()
            .cast::<STORAGE_PROTOCOL_DATA_DESCRIPTOR>()
            .read_unaligned()
    };
    let protocol = descriptor.ProtocolSpecificData;
    if descriptor.Version as usize != header
        || descriptor.Size as usize != header
        || protocol.ProtocolType != ProtocolTypeNvme
        || protocol.DataType != NVMeDataTypeLogPage as u32
        || (protocol.ProtocolDataOffset as usize) < size_of::<STORAGE_PROTOCOL_SPECIFIC_DATA>()
        || (protocol.ProtocolDataLength as usize) < size_of::<NVME_HEALTH_INFO_LOG>()
    {
        return None;
    }
    let start = offset_of!(STORAGE_PROTOCOL_DATA_DESCRIPTOR, ProtocolSpecificData)
        .checked_add(protocol.ProtocolDataOffset as usize)?;
    let end = start.checked_add(protocol.ProtocolDataLength as usize)?;
    let payload = bytes.get(start..end)?;
    let log = unsafe {
        payload
            .as_ptr()
            .cast::<NVME_HEALTH_INFO_LOG>()
            .read_unaligned()
    };
    let temperature_kelvin = u16::from_le_bytes(log.Temperature);
    Some(Health {
        temperature_c: (temperature_kelvin != 0 && temperature_kelvin != u16::MAX)
            .then_some(i32::from(temperature_kelvin) - 273),
        percentage_used: log.PercentageUsed,
        power_on_hours: u128::from_le_bytes(log.PowerOnHours).to_string(),
        media_errors: u128::from_le_bytes(log.MediaErrors).to_string(),
        critical_warning: unsafe { log.CriticalWarning.AsUchar },
    })
}
