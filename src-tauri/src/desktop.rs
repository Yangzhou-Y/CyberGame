use std::{ffi::OsString, io, path::Path};
use tauri::{
    App, AppHandle, Manager, WebviewWindow, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use winreg::{RegKey, enums::*};

pub(crate) const RUN_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub(crate) const RUN_VALUE: &str = "com.nexus.optimize";
const TRAY_ID: &str = "nexus-tray";
const TRAY_TOOLTIP: &str = "CyberGame";

// Match App.css before WebView2 can paint the dashboard. The system setting
// is a read-only hint for this first frame; matchMedia handles later changes.
pub fn startup_background(theme: crate::storage::Theme) -> tauri::window::Color {
    use crate::storage::Theme;
    use tauri::window::Color;
    let dark = match theme {
        Theme::Dark => true,
        Theme::Light => false,
        Theme::System => RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
            .and_then(|key| key.get_value::<u32, _>("AppsUseLightTheme"))
            .is_ok_and(|value| value == 0),
    };
    if dark {
        Color(26, 19, 35, 255)
    } else {
        Color(246, 240, 252, 255)
    }
}

pub(crate) fn confirm_startup_data(message: &str) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
    };
    startup_dialog(message, MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2) == IDYES
}

pub(crate) fn show_startup_error(message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK};
    startup_dialog(message, MB_OK | MB_ICONERROR);
}

fn startup_dialog(message: &str, flags: u32) -> i32 {
    use windows_sys::{Win32::UI::WindowsAndMessaging::MessageBoxW, core::w};
    let message: Vec<_> = message.encode_utf16().chain(Some(0)).collect();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            w!("CyberGame 启动"),
            flags,
        )
    }
}

fn login_command(executable: &Path) -> Result<OsString, String> {
    let mut command = OsString::from("\"");
    command.push(executable);
    command.push("\"");
    // The Windows Run key accepts commands of up to 260 characters.
    use std::os::windows::ffi::OsStrExt;
    if command.encode_wide().count() > 260 {
        return Err("当前程序路径过长，Windows 无法登记开机启动。".into());
    }
    Ok(command)
}

fn registry_error(error: io::Error) -> String {
    format!("无法访问当前用户的 Windows 启动登记（{error}）")
}

pub fn login_status() -> Result<&'static str, String> {
    let reg = RegKey::predef(HKEY_CURRENT_USER);
    let value = reg
        .open_subkey_with_flags(RUN_PATH, KEY_QUERY_VALUE)
        .and_then(|key| key.get_value::<OsString, _>(RUN_VALUE));
    match value {
        Ok(value) => {
            let current = std::env::current_exe().map_err(registry_error)?;
            Ok(
                if login_command(&current).is_ok_and(|command| command == value) {
                    "current"
                } else {
                    "other"
                },
            )
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok("off"),
        Err(error) => Err(registry_error(error)),
    }
}

pub fn set_login_start(enabled: bool) -> Result<String, String> {
    let reg = RegKey::predef(HKEY_CURRENT_USER);
    if enabled {
        let current = std::env::current_exe().map_err(registry_error)?;
        let command = login_command(&current)?;
        let key = match reg.open_subkey_with_flags(RUN_PATH, KEY_SET_VALUE) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => reg
                .create_subkey_with_flags(RUN_PATH, KEY_SET_VALUE)
                .map(|(key, _)| key),
            result => result,
        }
        .map_err(registry_error)?;
        key.set_value(RUN_VALUE, &command).map_err(registry_error)?;
        Ok("已登记当前程序的开机启动".into())
    } else {
        let result = reg
            .open_subkey_with_flags(RUN_PATH, KEY_SET_VALUE)
            .and_then(|key| key.delete_value(RUN_VALUE));
        match result {
            Ok(()) => Ok("已移除开机启动登记".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok("开机启动未登记".into()),
            Err(error) => Err(registry_error(error)),
        }
    }
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show-window", "打开 CyberGame", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit-app", "退出应用", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &exit])?;
    let icon = app.default_window_icon().cloned().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "CyberGame tray icon is missing",
        )
    })?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .menu(&menu)
        .tooltip(TRAY_TOOLTIP)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show-window" => show_window(app),
            "exit-app" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn tray_ready(app: &AppHandle) -> bool {
    app.tray_by_id(TRAY_ID).is_some_and(|tray| {
        // A registered icon in the closed overflow area may have no screen rectangle.
        // Reapplying the same tooltip asks Windows to confirm the existing registration.
        matches!(tray.rect(), Ok(Some(_))) || tray.set_tooltip(Some(TRAY_TOOLTIP)).is_ok()
    })
}

/// Convert an `#RRGGBB` colour into the `0x00BBGGRR` COLORREF expected by DWM.
pub(crate) fn titlebar_color(value: &str) -> Result<u32, String> {
    let invalid = || "窗口颜色格式无效".to_string();
    let hex = value.trim().strip_prefix('#').ok_or_else(invalid)?;
    if hex.len() != 6 || !hex.is_ascii() {
        return Err(invalid());
    }
    let part =
        |range: std::ops::Range<usize>| u8::from_str_radix(&hex[range], 16).map_err(|_| invalid());
    let red = part(0..2)?;
    let green = part(2..4)?;
    let blue = part(4..6)?;
    Ok(u32::from(red) | (u32::from(green) << 8) | (u32::from(blue) << 16))
}

/// Paint the native Windows caption bar with the active theme's masthead
/// palette. Returns how many DWM attributes Windows accepted. Older Windows
/// versions simply ignore the caption-colour attributes while keeping the
/// standard system title bar.
pub(crate) fn set_window_chrome(
    hwnd: isize,
    caption: &str,
    text: &str,
    border: &str,
    dark: bool,
) -> Result<u8, String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE,
        DwmSetWindowAttribute,
    };
    if hwnd == 0 {
        return Err("窗口尚未就绪".to_string());
    }
    let window = HWND(hwnd as *mut core::ffi::c_void);
    let caption = titlebar_color(caption)?;
    let text = titlebar_color(text)?;
    let border = titlebar_color(border)?;
    let dark_mode = i32::from(dark);
    let mut applied = 0u8;
    unsafe {
        for (attribute, value, size) in [
            (
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark_mode as *const i32).cast::<core::ffi::c_void>(),
                std::mem::size_of::<i32>(),
            ),
            (
                DWMWA_CAPTION_COLOR,
                (&caption as *const u32).cast::<core::ffi::c_void>(),
                std::mem::size_of::<u32>(),
            ),
            (
                DWMWA_TEXT_COLOR,
                (&text as *const u32).cast::<core::ffi::c_void>(),
                std::mem::size_of::<u32>(),
            ),
            (
                DWMWA_BORDER_COLOR,
                (&border as *const u32).cast::<core::ffi::c_void>(),
                std::mem::size_of::<u32>(),
            ),
        ] {
            if DwmSetWindowAttribute(window, attribute, value, size as u32).is_ok() {
                applied += 1;
            }
        }
    }
    Ok(applied)
}

pub fn handle_window(
    window: &WebviewWindow,
    event: &WindowEvent,
    config: &crate::storage::Settings,
) {
    match event {
        WindowEvent::CloseRequested { api, .. }
            if config.close_to_tray && tray_ready(window.app_handle()) =>
        {
            if window.hide().is_ok() {
                api.prevent_close();
            }
        }
        WindowEvent::Resized(_)
            if config.minimize_to_tray
                && matches!(window.is_minimized(), Ok(true))
                && tray_ready(window.app_handle()) =>
        {
            let _ = window.hide();
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_themes_use_the_dashboard_background_before_first_paint() {
        use crate::storage::Theme;
        use tauri::window::Color;
        assert_eq!(startup_background(Theme::Dark), Color(26, 19, 35, 255));
        assert_eq!(startup_background(Theme::Light), Color(246, 240, 252, 255));
    }

    #[test]
    fn quotes_the_entire_login_executable_and_checks_windows_run_limit() {
        let path = Path::new(r"C:\Program Files\CyberGame\cybergame.exe");
        assert_eq!(
            login_command(path).unwrap(),
            r#""C:\Program Files\CyberGame\cybergame.exe""#
        );
        let long = format!(r"C:\{}\cybergame.exe", "测试".repeat(130));
        assert!(login_command(Path::new(&long)).is_err());
    }

    #[test]
    fn titlebar_colours_convert_rgb_to_colorref() {
        assert_eq!(titlebar_color("#1D47B5").unwrap(), 0x00B5471D);
        assert_eq!(titlebar_color("#F4F0E6").unwrap(), 0x00E6F0F4);
        assert!(titlebar_color("blue").is_err());
        assert!(titlebar_color("F4F0E6").is_err());
        assert!(titlebar_color("#12345").is_err());
        assert!(titlebar_color("#GGGGGG").is_err());
    }
}
