//! Windows: give every app window a big icon (`ICON_BIG`) for Alt+Tab and the
//! taskbar (#6304).
//!
//! Tauri hands the default window icon (`icons/icon.ico`) to tao, which sends
//! `WM_SETICON` with `ICON_SMALL` only. tao registers its window class without
//! an icon, and Tauri never sets tao's taskbar icon. Windows then scales the
//! small icon up for Alt+Tab and high-DPI taskbar buttons, which looks blurry.
//! Tauri 2 has no option for it, so this module loads the same `.ico` from the
//! executable's resources at the system's large-icon size and sends it as
//! `ICON_BIG`. `tauri-build` embeds `icon.ico` under
//! [`APP_ICON_RESOURCE_ID`], so the `.ico`'s large frame is picked by Windows.
//!
//! A small Tauri plugin applies it from `on_window_ready`, which Tauri calls
//! on the main thread for every window it creates: the main window from
//! `tauri.conf.json` and every window `open_window` builds.

/// The resource ordinal `tauri-build` embeds the window icon (`icon.ico`)
/// under (`IDI_APPLICATION`'s value, so it is also the executable's icon).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const APP_ICON_RESOURCE_ID: u16 = tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID;

/// The size (width, height) to load the big icon at, from the system's
/// `SM_CXICON` / `SM_CYICON` metrics. A metric of 0 means the call failed;
/// fall back to the classic 32 px large icon.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn big_icon_size(cx_icon: i32, cy_icon: i32) -> (i32, i32) {
    const FALLBACK: i32 = 32;
    let pick = |metric: i32| if metric > 0 { metric } else { FALLBACK };
    (pick(cx_icon), pick(cy_icon))
}

/// The plugin that sets `ICON_BIG` on every window as it is created.
#[cfg(windows)]
pub(crate) fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("termihub-window-big-icon")
        .on_window_ready(|window| match window.hwnd() {
            Ok(hwnd) => win32::set_big_icon(hwnd.0),
            Err(e) => tracing::warn!("big window icon: no HWND for {}: {e}", window.label()),
        })
        .build()
}

#[cfg(windows)]
mod win32 {
    use std::sync::OnceLock;

    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, LoadImageW, SendMessageW, ICON_BIG, IMAGE_ICON, LR_DEFAULTCOLOR,
        SM_CXICON, SM_CYICON, WM_SETICON,
    };

    use super::{big_icon_size, APP_ICON_RESOURCE_ID};

    /// The big icon, loaded once and shared by every window for the life of
    /// the process (it is never destroyed). 0 when loading failed.
    fn big_icon() -> isize {
        static ICON: OnceLock<isize> = OnceLock::new();
        *ICON.get_or_init(|| {
            // SAFETY: plain Win32 calls. A null module name yields this
            // executable's module; the resource name is an ordinal
            // (MAKEINTRESOURCEW), which LoadImageW accepts in place of a string.
            unsafe {
                let module = GetModuleHandleW(std::ptr::null());
                let (cx, cy) =
                    big_icon_size(GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON));
                let name = APP_ICON_RESOURCE_ID as usize as *const u16;
                LoadImageW(module, name, IMAGE_ICON, cx, cy, LR_DEFAULTCOLOR) as isize
            }
        })
    }

    pub(super) fn set_big_icon(hwnd: *mut core::ffi::c_void) {
        let icon = big_icon();
        if icon == 0 {
            tracing::warn!("big window icon: could not load the app icon resource");
            return;
        }
        // SAFETY: `hwnd` is a live window of this process (Tauri just created
        // it, and we are on its thread); `icon` is a valid HICON kept alive for
        // the whole process.
        unsafe {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_the_icon_tauri_build_embeds() {
        // tauri-build embeds icons/icon.ico under this ordinal; the small icon
        // tao sets comes from the same file.
        assert_eq!(APP_ICON_RESOURCE_ID, 32512);
    }

    #[test]
    fn uses_the_system_large_icon_size() {
        assert_eq!(big_icon_size(32, 32), (32, 32));
        // 150% scaling: the system large icon is 48 px.
        assert_eq!(big_icon_size(48, 48), (48, 48));
    }

    #[test]
    fn falls_back_to_32_px_when_the_metric_is_unavailable() {
        assert_eq!(big_icon_size(0, 0), (32, 32));
        assert_eq!(big_icon_size(-1, 40), (32, 40));
    }
}
