use serde::Serialize;
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream},
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_ACCESS_DENIED, ERROR_NOT_FOUND, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
    },
    NetworkManagement::IpHelper::{
        GetBestRoute, ICMP_ECHO_REPLY, ICMPV6_ECHO_REPLY_LH, IP_REQ_TIMED_OUT, IP_SUCCESS,
        Icmp6CreateFile, Icmp6SendEcho2, IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho,
        MIB_IPFORWARDROW,
    },
    Networking::WinSock::{AF_INET6, IN6_ADDR, IN6_ADDR_0, SOCKADDR_IN6},
};

const REQUEST: &[u8] = b"CyberGame";
const TIMEOUT_MS: u32 = 1200;

struct EchoHandle(HANDLE);

impl Drop for EchoHandle {
    fn drop(&mut self) {
        unsafe { IcmpCloseHandle(self.0) };
    }
}

// Windows writes the reply header followed by data and bookkeeping. The buffer
// retains native header alignment and has room for the payload, error and status.
#[repr(C)]
#[derive(Default)]
struct Reply<T> {
    header: T,
    extra: [usize; 16],
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case", tag = "status")]
enum Outcome {
    Reply { round_trip_ms: u32 },
    Timeout { code: u32 },
    Error { code: u32 },
    LocalConnection { elapsed_ms: u128, icmp_code: u32 },
    LocalConnectionError { code: Option<i32>, icmp_code: u32 },
    NoGateway,
}

#[derive(Serialize)]
pub struct Check {
    kind: &'static str,
    target: Option<String>,
    #[serde(flatten)]
    outcome: Outcome,
}

fn result(code: u32, round_trip_ms: Option<u32>) -> Outcome {
    match (code, round_trip_ms) {
        (IP_SUCCESS, Some(round_trip_ms)) => Outcome::Reply { round_trip_ms },
        (IP_REQ_TIMED_OUT, _) => Outcome::Timeout { code },
        _ => Outcome::Error { code },
    }
}

fn ipv4(target: Ipv4Addr) -> Outcome {
    let handle = unsafe { IcmpCreateFile() };
    if handle == INVALID_HANDLE_VALUE {
        return result(unsafe { GetLastError() }, None);
    }
    let handle = EchoHandle(handle);
    let mut reply = Reply::<ICMP_ECHO_REPLY>::default();
    let replies = unsafe {
        IcmpSendEcho(
            handle.0,
            u32::from_ne_bytes(target.octets()),
            REQUEST.as_ptr().cast(),
            REQUEST.len() as u16,
            null(),
            (&mut reply as *mut Reply<ICMP_ECHO_REPLY>).cast(),
            size_of::<Reply<ICMP_ECHO_REPLY>>() as u32,
            TIMEOUT_MS,
        )
    };
    if replies == 0 {
        return result(unsafe { GetLastError() }, None);
    }
    result(reply.header.Status, Some(reply.header.RoundTripTime))
}

fn ipv6_loopback() -> Outcome {
    let handle = unsafe { Icmp6CreateFile() };
    if handle == INVALID_HANDLE_VALUE {
        return result(unsafe { GetLastError() }, None);
    }
    let handle = EchoHandle(handle);
    let loopback = SOCKADDR_IN6 {
        sin6_family: AF_INET6,
        sin6_addr: IN6_ADDR {
            u: IN6_ADDR_0 {
                Byte: Ipv6Addr::LOCALHOST.octets(),
            },
        },
        ..Default::default()
    };
    let mut reply = Reply::<ICMPV6_ECHO_REPLY_LH>::default();
    let replies = unsafe {
        Icmp6SendEcho2(
            handle.0,
            null_mut(),
            None,
            null(),
            &loopback,
            &loopback,
            REQUEST.as_ptr().cast(),
            REQUEST.len() as u16,
            null(),
            (&mut reply as *mut Reply<ICMPV6_ECHO_REPLY_LH>).cast(),
            size_of::<Reply<ICMPV6_ECHO_REPLY_LH>>() as u32,
            TIMEOUT_MS,
        )
    };
    if replies == 0 {
        return result(unsafe { GetLastError() }, None);
    }
    result(reply.header.Status, Some(reply.header.RoundTripTime))
}

fn check_loopback(kind: &'static str, address: IpAddr, echo: Outcome) -> Check {
    let outcome = match echo {
        Outcome::Error {
            code: ERROR_ACCESS_DENIED,
        } => {
            let start = Instant::now();
            let connection = TcpListener::bind(SocketAddr::new(address, 0)).and_then(|listener| {
                TcpStream::connect_timeout(
                    &listener.local_addr()?,
                    Duration::from_millis(u64::from(TIMEOUT_MS)),
                )
            });
            match connection {
                Ok(_) => Outcome::LocalConnection {
                    elapsed_ms: start.elapsed().as_millis(),
                    icmp_code: ERROR_ACCESS_DENIED,
                },
                Err(error) => Outcome::LocalConnectionError {
                    code: error.raw_os_error(),
                    icmp_code: ERROR_ACCESS_DENIED,
                },
            }
        }
        other => other,
    };
    Check {
        kind,
        target: Some(address.to_string()),
        outcome,
    }
}

fn default_gateway() -> Check {
    let mut route = MIB_IPFORWARDROW::default();
    // This lookup does not send traffic. Only a default route's next hop can be probed.
    let status = unsafe { GetBestRoute(0, 0, &mut route) };
    let (target, outcome) = match status {
        0 if route.dwForwardDest == 0
            && route.dwForwardMask == 0
            && route.dwForwardNextHop != 0 =>
        {
            let gateway = Ipv4Addr::from(route.dwForwardNextHop.to_ne_bytes());
            (Some(gateway.to_string()), ipv4(gateway))
        }
        0 | ERROR_NOT_FOUND => (None, Outcome::NoGateway),
        code => (None, Outcome::Error { code }),
    };
    Check {
        kind: "gateway_ipv4",
        target,
        outcome,
    }
}

pub fn run() -> [Check; 3] {
    [
        check_loopback(
            "loopback_ipv4",
            Ipv4Addr::LOCALHOST.into(),
            ipv4(Ipv4Addr::LOCALHOST),
        ),
        check_loopback("loopback_ipv6", Ipv6Addr::LOCALHOST.into(), ipv6_loopback()),
        default_gateway(),
    ]
}
