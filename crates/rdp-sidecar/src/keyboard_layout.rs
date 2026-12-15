//! The host keyboard layout advertised to the RDP server (#6929).
//!
//! RDP sends scancodes and the server applies *its* layout to them. A server
//! that follows the client's layout (the Client Core Data `keyboardLayout`)
//! only gets it right when the client says which layout it has; `0` means
//! "unknown" and leaves the server on its default.
//!
//! The layout id is a Windows keyboard layout id (KLID); for the standard
//! layouts it equals the language id (`0x0407` German, `0x0409` US English).
//! It comes from the OS where that is cheap and safe to ask (Windows
//! `GetKeyboardLayout`, macOS's selected input source), and otherwise from the
//! user's locale.

/// The host keyboard layout id, or `0` when it cannot be determined.
pub(crate) fn host_keyboard_layout() -> u32 {
    platform_layout()
        .or_else(|| sys_locale::get_locale().and_then(|tag| layout_for_locale(&tag)))
        .unwrap_or(0)
}

/// Keyboard layout ids by BCP 47 language-region tag (lowercase), the first
/// entry of a language doubling as its language-only default.
const LOCALE_LAYOUTS: &[(&str, u32)] = &[
    ("en-us", 0x0409),
    ("en-gb", 0x0809),
    ("en-ie", 0x1809),
    ("en-ca", 0x1009),
    ("de-de", 0x0407),
    ("de-at", 0x0C07),
    ("de-ch", 0x0807),
    ("fr-fr", 0x040C),
    ("fr-be", 0x080C),
    ("fr-ch", 0x100C),
    ("fr-ca", 0x0C0C),
    ("es-es", 0x040A),
    ("it-it", 0x0410),
    ("pt-pt", 0x0816),
    ("pt-br", 0x0416),
    ("nl-nl", 0x0413),
    ("nl-be", 0x0813),
    ("sv-se", 0x041D),
    ("da-dk", 0x0406),
    ("nb-no", 0x0414),
    ("nn-no", 0x0414),
    ("fi-fi", 0x040B),
    ("pl-pl", 0x0415),
    ("cs-cz", 0x0405),
    ("sk-sk", 0x041B),
    ("hu-hu", 0x040E),
    ("ru-ru", 0x0419),
    ("uk-ua", 0x0422),
    ("tr-tr", 0x041F),
    ("el-gr", 0x0408),
    ("ja-jp", 0x0411),
    ("ko-kr", 0x0412),
];

/// The layout id for a locale tag such as `de-DE`, `de_DE.UTF-8` or `de`.
pub(crate) fn layout_for_locale(tag: &str) -> Option<u32> {
    let tag = tag
        .split(['.', '@'])
        .next()
        .unwrap_or_default()
        .replace('_', "-")
        .to_ascii_lowercase();
    let mut parts = tag.split('-');
    let language = parts.next().filter(|l| !l.is_empty())?;
    // Skip a script subtag (`zh-Hant-TW`): the region is the 2-letter part.
    let region = parts.find(|p| p.len() == 2);
    if let Some(region) = region {
        let full = format!("{language}-{region}");
        if let Some((_, id)) = LOCALE_LAYOUTS.iter().find(|(t, _)| *t == full) {
            return Some(*id);
        }
    }
    LOCALE_LAYOUTS
        .iter()
        .find(|(t, _)| t.split('-').next() == Some(language))
        .map(|(_, id)| *id)
}

/// macOS keyboard layout names (`com.apple.keylayout.<name>`) and their ids.
///
/// Only `platform_layout` on macOS reads it; the mapping is pure, so the tests
/// cover it on every platform.
#[cfg(any(target_os = "macos", test))]
const MACOS_LAYOUTS: &[(&str, u32)] = &[
    ("ABC", 0x0409),
    ("US", 0x0409),
    ("USExtended", 0x0409),
    ("USInternational-PC", 0x0409),
    ("British", 0x0809),
    ("British-PC", 0x0809),
    ("Irish", 0x1809),
    ("Canadian", 0x1009),
    ("German", 0x0407),
    ("Austrian", 0x0C07),
    ("SwissGerman", 0x0807),
    ("Swiss German", 0x0807),
    ("French", 0x040C),
    ("French-PC", 0x040C),
    ("French-numerical", 0x040C),
    ("Belgian", 0x080C),
    ("SwissFrench", 0x100C),
    ("Swiss French", 0x100C),
    ("Canadian-CSA", 0x0C0C),
    ("Spanish", 0x040A),
    ("Spanish-ISO", 0x040A),
    ("Italian", 0x0410),
    ("Italian-Pro", 0x0410),
    ("Portuguese", 0x0816),
    ("Brazilian", 0x0416),
    ("Brazilian-ABNT2", 0x0416),
    ("Dutch", 0x0413),
    ("Swedish", 0x041D),
    ("Swedish-Pro", 0x041D),
    ("Danish", 0x0406),
    ("Norwegian", 0x0414),
    ("Finnish", 0x040B),
    ("Polish", 0x0415),
    ("PolishPro", 0x0415),
    ("Czech", 0x0405),
    ("Czech-QWERTY", 0x0405),
    ("Slovak", 0x041B),
    ("Hungarian", 0x040E),
    ("Russian", 0x0419),
    ("RussianWin", 0x0419),
    ("Ukrainian", 0x0422),
    ("Turkish", 0x041F),
    ("Turkish-QWERTY-PC", 0x041F),
    ("Greek", 0x0408),
];

/// The layout id for a macOS input source id such as
/// `com.apple.keylayout.German`; `None` for an input method or an unknown
/// layout.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn layout_for_macos_input_source(id: &str) -> Option<u32> {
    let name = id.strip_prefix("com.apple.keylayout.")?;
    MACOS_LAYOUTS
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, layout)| *layout)
}

/// The selected keyboard layout as macOS records it in the HIToolbox defaults.
///
/// Read through `NSUserDefaults`, which is thread-safe; the Text Input Source
/// APIs must run on the main thread, which this sidecar's workers are not.
#[cfg(target_os = "macos")]
fn platform_layout() -> Option<u32> {
    use objc2_foundation::{NSString, NSUserDefaults};

    let defaults = NSUserDefaults::standardUserDefaults();
    let domain = defaults.persistentDomainForName(&NSString::from_str("com.apple.HIToolbox"))?;
    let value = domain.objectForKey(&NSString::from_str(
        "AppleCurrentKeyboardLayoutInputSourceID",
    ))?;
    let id = value.downcast::<NSString>().ok()?;
    layout_for_macos_input_source(&id.to_string())
}

/// The calling thread's input locale (`GetKeyboardLayout`); its low word is the
/// language id, which is the layout id of the language's standard layout.
#[cfg(windows)]
fn platform_layout() -> Option<u32> {
    #[link(name = "user32")]
    extern "system" {
        fn GetKeyboardLayout(thread_id: u32) -> *mut std::ffi::c_void;
    }
    // SAFETY: GetKeyboardLayout only reads the thread's input locale; 0 names
    // the calling thread.
    let hkl = unsafe { GetKeyboardLayout(0) } as usize;
    let language = (hkl & 0xFFFF) as u32;
    (language != 0).then_some(language)
}

/// No cheap, display-independent layout query: the locale decides.
#[cfg(not(any(target_os = "macos", windows)))]
fn platform_layout() -> Option<u32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_tags_map_to_layout_ids() {
        assert_eq!(layout_for_locale("de-DE"), Some(0x0407));
        assert_eq!(layout_for_locale("de_DE.UTF-8"), Some(0x0407));
        assert_eq!(layout_for_locale("de_CH"), Some(0x0807));
        assert_eq!(layout_for_locale("en-US"), Some(0x0409));
        assert_eq!(layout_for_locale("en-GB"), Some(0x0809));
    }

    #[test]
    fn unknown_regions_fall_back_to_the_language() {
        assert_eq!(layout_for_locale("de"), Some(0x0407));
        assert_eq!(layout_for_locale("de-LU"), Some(0x0407));
        assert_eq!(layout_for_locale("en-AU"), Some(0x0409));
    }

    #[test]
    fn unknown_locales_give_none() {
        assert_eq!(layout_for_locale(""), None);
        assert_eq!(layout_for_locale("C"), None);
        assert_eq!(layout_for_locale("xx-YY"), None);
    }

    #[test]
    fn macos_input_sources_map_to_layout_ids() {
        assert_eq!(
            layout_for_macos_input_source("com.apple.keylayout.German"),
            Some(0x0407)
        );
        assert_eq!(
            layout_for_macos_input_source("com.apple.keylayout.ABC"),
            Some(0x0409)
        );
        // An input method is not a layout; the locale decides instead.
        assert_eq!(
            layout_for_macos_input_source("com.apple.inputmethod.Kotoeri.RomajiTyping"),
            None
        );
    }
}
