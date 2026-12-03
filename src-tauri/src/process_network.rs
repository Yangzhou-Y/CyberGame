use serde::Serialize;
use std::{ffi::c_void, mem::offset_of, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    NetworkManagement::IpHelper::*,
    Networking::WinSock::{AF_INET, AF_INET6},
};

#[derive(Default, Serialize)]
pub struct TcpCounts {
    listening: usize,
    established: usize,
}

#[derive(Serialize)]
pub struct Endpoints {
    tcp_v4: Option<TcpCounts>,
    tcp_v6: Option<TcpCounts>,
    udp_v4: Option<usize>,
    udp_v6: Option<usize>,
}

pub fn endpoints(pid: u32) -> Endpoints {
    let tcp = |family, ptr, len| unsafe {
        GetExtendedTcpTable(ptr, len, 0, u32::from(family), TCP_TABLE_OWNER_PID_ALL, 0)
    };
    let udp = |family, ptr, len| unsafe {
        GetExtendedUdpTable(ptr, len, 0, u32::from(family), UDP_TABLE_OWNER_PID, 0)
    };
    Endpoints {
        tcp_v4: read_table(
            |ptr, len| tcp(AF_INET, ptr, len),
            offset_of!(MIB_TCPTABLE_OWNER_PID, table),
            |rows: &[MIB_TCPROW_OWNER_PID]| {
                count_tcp(rows.iter().map(|row| (row.dwOwningPid, row.dwState)), pid)
            },
        ),
        tcp_v6: read_table(
            |ptr, len| tcp(AF_INET6, ptr, len),
            offset_of!(MIB_TCP6TABLE_OWNER_PID, table),
            |rows: &[MIB_TCP6ROW_OWNER_PID]| {
                count_tcp(rows.iter().map(|row| (row.dwOwningPid, row.dwState)), pid)
            },
        ),
        udp_v4: read_table(
            |ptr, len| udp(AF_INET, ptr, len),
            offset_of!(MIB_UDPTABLE_OWNER_PID, table),
            |rows: &[MIB_UDPROW_OWNER_PID]| {
                rows.iter().filter(|row| row.dwOwningPid == pid).count()
            },
        ),
        udp_v6: read_table(
            |ptr, len| udp(AF_INET6, ptr, len),
            offset_of!(MIB_UDP6TABLE_OWNER_PID, table),
            |rows: &[MIB_UDP6ROW_OWNER_PID]| {
                rows.iter().filter(|row| row.dwOwningPid == pid).count()
            },
        ),
    }
}

fn count_tcp(rows: impl Iterator<Item = (u32, u32)>, pid: u32) -> TcpCounts {
    let mut counts = TcpCounts::default();
    for (_, state) in rows.filter(|(owner, _)| *owner == pid) {
        match state as i32 {
            MIB_TCP_STATE_LISTEN => counts.listening += 1,
            MIB_TCP_STATE_ESTAB => counts.established += 1,
            _ => {}
        }
    }
    counts
}

fn read_table<Row, Output>(
    call: impl Fn(*mut c_void, *mut u32) -> u32,
    offset: usize,
    summarize: impl FnOnce(&[Row]) -> Output,
) -> Option<Output> {
    let mut size = 0;
    if call(null_mut(), &mut size) != ERROR_INSUFFICIENT_BUFFER {
        return None;
    }
    for _ in 0..3 {
        if !(size_of::<u32>() as u32..=32 * 1024 * 1024).contains(&size) {
            return None;
        }
        let capacity = size as usize;
        let mut buffer = vec![0_u32; capacity.div_ceil(size_of::<u32>())];
        match call(buffer.as_mut_ptr().cast(), &mut size) {
            ERROR_INSUFFICIENT_BUFFER => continue,
            ERROR_SUCCESS => {
                let len = (buffer[0] as usize).checked_mul(size_of::<Row>())?;
                if offset.checked_add(len)? > capacity
                    || align_of::<Row>() > align_of::<u32>()
                    || !offset.is_multiple_of(align_of::<Row>())
                {
                    return None;
                }
                // The four Win32 row types contain only integer fields and inline arrays.
                // Use the SDK table's member offset because the row array can be padded.
                let rows = unsafe {
                    let start = buffer.as_ptr().cast::<u8>().add(offset).cast::<Row>();
                    std::slice::from_raw_parts(start, buffer[0] as usize)
                };
                return Some(summarize(rows));
            }
            _ => return None,
        }
    }
    None
}
