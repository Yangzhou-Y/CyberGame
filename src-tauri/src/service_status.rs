use serde::Serialize;
use std::{io, ptr::null};
use windows_sys::{Win32::System::Services::*, core::w};

struct ServiceHandle(SC_HANDLE);

impl Drop for ServiceHandle {
    fn drop(&mut self) {
        unsafe { CloseServiceHandle(self.0) };
    }
}

impl ServiceHandle {
    fn checked(handle: SC_HANDLE) -> io::Result<Self> {
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }
}

#[derive(Serialize)]
pub struct ServiceReading {
    name: &'static str,
    label: &'static str,
    state: Option<u32>,
    start_type: Option<u32>,
    state_error: Option<String>,
    config_error: Option<String>,
}

pub fn read() -> io::Result<Vec<ServiceReading>> {
    let manager =
        ServiceHandle::checked(unsafe { OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT) })?;
    let services = [
        ("EventLog", "Windows 事件日志", w!("EventLog")),
        ("Schedule", "任务计划程序", w!("Schedule")),
        ("wuauserv", "Windows 更新", w!("wuauserv")),
        ("Dnscache", "DNS 客户端", w!("Dnscache")),
        ("msiserver", "Windows Installer", w!("msiserver")),
        ("WSearch", "Windows 搜索", w!("WSearch")),
    ];
    Ok(services
        .into_iter()
        .map(|(name, label, key)| {
            let open =
                |access| ServiceHandle::checked(unsafe { OpenServiceW(manager.0, key, access) });
            let state = open(SERVICE_QUERY_STATUS).and_then(state);
            let config = open(SERVICE_QUERY_CONFIG).and_then(start_type);
            ServiceReading {
                name,
                label,
                state: state.as_ref().ok().copied(),
                start_type: config.as_ref().ok().copied(),
                state_error: state.err().map(|error| error.to_string()),
                config_error: config.err().map(|error| error.to_string()),
            }
        })
        .collect())
}

fn state(service: ServiceHandle) -> io::Result<u32> {
    let mut status = SERVICE_STATUS_PROCESS::default();
    let mut needed = 0;
    if unsafe {
        QueryServiceStatusEx(
            service.0,
            SC_STATUS_PROCESS_INFO,
            (&mut status as *mut SERVICE_STATUS_PROCESS).cast(),
            size_of::<SERVICE_STATUS_PROCESS>() as u32,
            &mut needed,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(status.dwCurrentState)
}

fn start_type(service: ServiceHandle) -> io::Result<u32> {
    // QueryServiceConfigW documents an 8 KiB maximum. Pointer-sized words
    // provide the alignment required by QUERY_SERVICE_CONFIGW on Windows.
    let mut buffer = [0usize; 8192 / size_of::<usize>()];
    let config = buffer.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
    let mut needed = 0;
    if unsafe { QueryServiceConfigW(service.0, config, size_of_val(&buffer) as u32, &mut needed) }
        == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { (*config).dwStartType })
}
