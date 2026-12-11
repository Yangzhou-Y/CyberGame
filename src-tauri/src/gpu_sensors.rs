use serde::Serialize;
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, DXGI_ADAPTER_DESC1, DXGI_ADAPTER_FLAG_REMOTE, DXGI_ADAPTER_FLAG_SOFTWARE,
    DXGI_ERROR_NOT_FOUND, IDXGIFactory1,
};
use windows_sys::{
    Wdk::Graphics::Direct3D::{
        D3DKMT_ADAPTER_PERFDATA, D3DKMT_ADAPTERTYPE, D3DKMT_CLOSEADAPTER,
        D3DKMT_OPENADAPTERFROMLUID, D3DKMT_PHYSICAL_ADAPTER_COUNT, D3DKMT_QUERYADAPTERINFO,
        D3DKMTCloseAdapter, D3DKMTOpenAdapterFromLuid, D3DKMTQueryAdapterInfo,
        KMTQAITYPE_ADAPTERPERFDATA, KMTQAITYPE_ADAPTERTYPE, KMTQAITYPE_PHYSICALADAPTERCOUNT,
        KMTQUERYADAPTERINFOTYPE,
    },
    Win32::Foundation::LUID,
};

#[derive(Serialize)]
pub struct Reading {
    luid: String,
    physical_index: u32,
    pub name: String,
    pub temperature_c: Option<f64>,
    memory_clock_mhz: Option<f64>,
}

pub fn read() -> Result<Vec<Reading>, String> {
    let factory =
        unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }.map_err(|error| error.to_string())?;
    let mut readings = Vec::new();
    for index in 0.. {
        let adapter = match unsafe { factory.EnumAdapters1(index) } {
            Ok(adapter) => adapter,
            Err(error) if error.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(error) => return Err(error.to_string()),
        };
        let Ok(desc) = (unsafe { adapter.GetDesc1() }) else {
            continue;
        };
        if desc.Flags & (DXGI_ADAPTER_FLAG_REMOTE.0 | DXGI_ADAPTER_FLAG_SOFTWARE.0) as u32 == 0 {
            readings.extend(read_adapter(&desc));
        }
    }
    Ok(readings)
}

fn read_adapter(desc: &DXGI_ADAPTER_DESC1) -> Vec<Reading> {
    let name = String::from_utf16_lossy(
        desc.Description
            .split(|part| *part == 0)
            .next()
            .unwrap_or_default(),
    );
    let luid = format!(
        "{:08x}:{:08x}",
        desc.AdapterLuid.HighPart, desc.AdapterLuid.LowPart
    );
    let adapter = Adapter::open(LUID {
        HighPart: desc.AdapterLuid.HighPart,
        LowPart: desc.AdapterLuid.LowPart,
    });
    let mut kind = D3DKMT_ADAPTERTYPE::default();
    if adapter.as_ref().is_some_and(|adapter| {
        adapter.query(KMTQAITYPE_ADAPTERTYPE, &mut kind)
            && is_virtual_adapter(unsafe { kind.Anonymous.Value })
    }) {
        return Vec::new();
    }
    let mut count = D3DKMT_PHYSICAL_ADAPTER_COUNT::default();
    let count = adapter
        .as_ref()
        .filter(|adapter| adapter.query(KMTQAITYPE_PHYSICALADAPTERCOUNT, &mut count))
        .map_or(1, |_| count.Count.max(1));
    (0..count)
        .map(|physical_index| {
            let mut data = D3DKMT_ADAPTER_PERFDATA {
                PhysicalAdapterIndex: physical_index,
                ..Default::default()
            };
            let data = adapter
                .as_ref()
                .filter(|adapter| adapter.query(KMTQAITYPE_ADAPTERPERFDATA, &mut data))
                .map(|_| data);
            Reading {
                luid: luid.clone(),
                physical_index,
                name: name.clone(),
                temperature_c: data.and_then(|data| temperature_c(data.Temperature)),
                memory_clock_mhz: data
                    .filter(|data| data.MemoryFrequency > 0)
                    .map(|data| data.MemoryFrequency as f64 / 1_000_000.0),
            }
        })
        .collect()
}

fn temperature_c(raw: u32) -> Option<f64> {
    // Unimplemented drivers can return a zero-filled response with a success status.
    (1..=1500).contains(&raw).then(|| f64::from(raw) / 10.0)
}

fn is_virtual_adapter(bits: u32) -> bool {
    // SoftwareDevice, IndirectDisplayDevice and Paravirtualized in D3DKMT_ADAPTERTYPE.
    bits & ((1 << 2) | (1 << 6) | (1 << 7)) != 0
}

struct Adapter(u32);

impl Adapter {
    fn open(luid: LUID) -> Option<Self> {
        let mut request = D3DKMT_OPENADAPTERFROMLUID {
            AdapterLuid: luid,
            hAdapter: 0,
        };
        let status = unsafe { D3DKMTOpenAdapterFromLuid(&mut request) };
        (status == 0).then_some(Self(request.hAdapter))
    }

    fn query<T>(&self, kind: KMTQUERYADAPTERINFOTYPE, data: &mut T) -> bool {
        let mut request = D3DKMT_QUERYADAPTERINFO {
            hAdapter: self.0,
            Type: kind,
            pPrivateDriverData: std::ptr::from_mut(data).cast(),
            PrivateDriverDataSize: size_of::<T>() as u32,
        };
        (unsafe { D3DKMTQueryAdapterInfo(&mut request) }) == 0
    }
}

impl Drop for Adapter {
    fn drop(&mut self) {
        unsafe { D3DKMTCloseAdapter(&D3DKMT_CLOSEADAPTER { hAdapter: self.0 }) };
    }
}

#[cfg(test)]
mod tests {
    use super::{is_virtual_adapter, temperature_c};

    #[test]
    fn converts_tenths_and_preserves_unavailable_values() {
        assert_eq!(temperature_c(497), Some(49.7));
        assert_eq!(temperature_c(0), None);
        assert_eq!(temperature_c(u32::MAX), None);
    }

    #[test]
    fn excludes_indirect_display_aliases_exposed_by_dxgi_as_hardware() {
        assert!(!is_virtual_adapter(0x31b));
        assert!(is_virtual_adapter(0x342));
        assert!(is_virtual_adapter(0x105));
        assert!(is_virtual_adapter(1 << 7));
    }
}
