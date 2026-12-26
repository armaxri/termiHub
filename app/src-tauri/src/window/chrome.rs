//! Window chrome that follows the app theme on every platform (#7187, #9053).
//!
//! The native title bar knows nothing about the app theme. Windows defaults it
//! to light, so the default dark termiHub got a white title bar; macOS follows
//! the OS appearance, so a light theme on a dark-mode Mac got a black one.
//! Two things fix that:
//!
//! * **At runtime** the frontend tells each window its resolved color scheme
//!   and background whenever the theme changes, through
//!   `commands::window::set_window_appearance` ([`parse_color_scheme`],
//!   [`parse_hex_color`]).
//! * **At startup**, before the frontend has loaded, the window gets the title
//!   bar theme and background colour of the *saved* theme
//!   ([`startup_appearance`]), so a light theme does not flash dark first. A
//!   new window (New window, tear-off) is built with the same values.
//!
//! On macOS the title bar theme is the window's own `NSAppearance`
//! ([`apply_window_theme`]), not Tauri's `set_theme`: tao sets that on
//! `NSApp`, which is app-wide, and windows can show different workspaces with
//! different theme overrides. "System" clears the appearance, so the window
//! follows the OS again.
//!
//! The page background is the other half (#7229, every platform):
//! [`boot_theme_plugin`] injects [`boot_theme_script`], which paints `app/index.html`
//! in the theme the page last applied (kept in `localStorage` by
//! `app/src/themes/bootTheme.ts`) or, before that, the saved theme
//! ([`boot_theme_hint`]). A brand-new profile follows the OS from the very first
//! frame, so a light system never flashes dark.

use tauri::window::Color;
use tauri::Theme;

use crate::connection::settings::AppSettings;

/// One built-in theme: its setting id, color scheme and `bgPrimary`.
///
/// Mirrors `app/src/themes/*.ts`; `app/src/utils/windowChrome.test.ts` checks the two
/// stay in step.
struct BuiltinTheme {
    id: &'static str,
    dark: bool,
    background: &'static str,
}

/// The built-in themes (`app/src/themes/customThemes.ts` `BASE_THEMES`).
const BUILTIN_THEMES: [BuiltinTheme; 6] = [
    BuiltinTheme {
        id: "dark",
        dark: true,
        background: "#0f1117",
    },
    BuiltinTheme {
        id: "light",
        dark: false,
        background: "#ffffff",
    },
    BuiltinTheme {
        id: "solarized-dark",
        dark: true,
        background: "#002b36",
    },
    BuiltinTheme {
        id: "solarized-light",
        dark: false,
        background: "#fdf6e3",
    },
    BuiltinTheme {
        id: "high-contrast-dark",
        dark: true,
        background: "#000000",
    },
    BuiltinTheme {
        id: "high-contrast-light",
        dark: false,
        background: "#ffffff",
    },
];

/// Prefix of a user-defined theme's setting (`app/src/themes/customThemes.ts`).
const CUSTOM_THEME_PREFIX: &str = "custom:";

/// What a window's native chrome should look like.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowAppearance {
    /// Title bar theme; `None` follows the OS (the "System" app theme).
    pub theme: Option<Theme>,
    /// Window and webview background, painted before the page has loaded.
    pub background: Color,
}

fn builtin(id: &str) -> Option<&'static BuiltinTheme> {
    BUILTIN_THEMES.iter().find(|t| t.id == id)
}

/// The theme the frontend falls back to for an unknown setting: dark, the
/// first entry of [`BUILTIN_THEMES`].
fn fallback() -> &'static BuiltinTheme {
    &BUILTIN_THEMES[0]
}

fn scheme(dark: bool) -> Theme {
    if dark {
        Theme::Dark
    } else {
        Theme::Light
    }
}

/// The macOS `NSAppearance` name for a title bar theme (#9053): Aqua for
/// light, Dark Aqua for dark, and `None` for "System", which clears the
/// window's appearance so it follows the OS.
///
/// Only macOS uses it; the tests check the mapping on every platform.
#[cfg(any(target_os = "macos", test))]
pub fn macos_appearance_name(theme: Option<Theme>) -> Option<&'static str> {
    match theme {
        Some(Theme::Light) => Some("NSAppearanceNameAqua"),
        Some(Theme::Dark) => Some("NSAppearanceNameDarkAqua"),
        _ => None,
    }
}

/// Give `window` the title bar theme `theme` (`None` follows the OS).
///
/// Windows and Linux use Tauri's per-window `set_theme`. On macOS that would
/// set the appearance of the whole app, so the window's own `NSAppearance` is
/// set instead, on the main thread (#9053).
pub fn apply_window_theme<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    theme: Option<Theme>,
) -> tauri::Result<()> {
    #[cfg(not(target_os = "macos"))]
    {
        window.set_theme(theme)
    }
    #[cfg(target_os = "macos")]
    {
        let target = window.clone();
        window.run_on_main_thread(move || set_ns_window_appearance(&target, theme))
    }
}

/// Set the `NSAppearance` of `window`'s `NSWindow`. Must run on the main
/// thread.
#[cfg(target_os = "macos")]
fn set_ns_window_appearance<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    theme: Option<Theme>,
) {
    use objc2_app_kit::{NSAppearance, NSAppearanceCustomization, NSWindow};
    use objc2_foundation::NSString;

    let ptr = match window.ns_window() {
        Ok(ptr) if !ptr.is_null() => ptr,
        Ok(_) => return,
        Err(e) => {
            tracing::warn!("No NSWindow to set the title bar appearance on: {e}");
            return;
        }
    };
    // SAFETY: `ns_window` returns the window's live `NSWindow *`, which the
    // window keeps alive while `window` exists; this runs on the main thread
    // (`run_on_main_thread`), where AppKit objects may be used.
    let ns_window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
    let appearance = macos_appearance_name(theme)
        .and_then(|name| NSAppearance::appearanceNamed(&NSString::from_str(name)));
    ns_window.setAppearance(appearance.as_deref());
}

/// Parse a `#rrggbb` colour (the form every theme colour takes). Anything else
/// is `None`.
pub fn parse_hex_color(value: &str) -> Option<Color> {
    let hex = value.trim().strip_prefix('#')?;
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some(Color(channel(0)?, channel(2)?, channel(4)?, 255))
}

/// Map a resolved color scheme from the frontend to a title bar theme:
/// `"dark"` / `"light"`, and `None` (the "System" theme) follows the OS.
pub fn parse_color_scheme(value: Option<&str>) -> Result<Option<Theme>, String> {
    match value {
        None => Ok(None),
        Some("dark") => Ok(Some(Theme::Dark)),
        Some("light") => Ok(Some(Theme::Light)),
        Some(other) => Err(format!("Unknown color scheme: {other}")),
    }
}

/// A user-defined theme's color scheme and background, read from the stored
/// `customThemes` list. A missing colour falls back to the theme's base, like
/// `resolveCustomTheme` in the frontend.
fn custom_appearance(id: &str, custom_themes: Option<&serde_json::Value>) -> Option<(bool, Color)> {
    let theme = custom_themes?
        .as_array()?
        .iter()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id))?;
    let base = theme
        .get("baseTheme")
        .and_then(|v| v.as_str())
        .and_then(builtin)
        .unwrap_or_else(fallback);
    let dark = match theme.get("colorScheme").and_then(|v| v.as_str()) {
        Some("light") => false,
        Some("dark") => true,
        _ => base.dark,
    };
    let background = theme
        .get("colors")
        .and_then(|c| c.get("bgPrimary"))
        .and_then(|v| v.as_str())
        .and_then(parse_hex_color)
        .or_else(|| parse_hex_color(base.background))?;
    Some((dark, background))
}

/// The window chrome for the saved theme, before the frontend has loaded.
///
/// `os_dark` is the OS theme, used for the "System" app theme (whose title bar
/// then follows the OS). A custom theme uses its own colour scheme and
/// background; a plugin theme, whose palette is not known until its plugin
/// loads, and an unknown setting use the dark default like the frontend does.
pub fn startup_appearance(settings: Option<&AppSettings>, os_dark: bool) -> WindowAppearance {
    let setting = settings.and_then(|s| s.theme.as_deref());
    if setting == Some("system") {
        let base = builtin(if os_dark { "dark" } else { "light" }).unwrap_or_else(fallback);
        return WindowAppearance {
            theme: None,
            background: parse_hex_color(base.background).unwrap_or(Color(0, 0, 0, 255)),
        };
    }
    if let Some(id) = setting.and_then(|s| s.strip_prefix(CUSTOM_THEME_PREFIX)) {
        if let Some((dark, background)) =
            custom_appearance(id, settings.and_then(|s| s.custom_themes.as_ref()))
        {
            return WindowAppearance {
                theme: Some(scheme(dark)),
                background,
            };
        }
    }
    let theme = setting.and_then(builtin).unwrap_or_else(fallback);
    WindowAppearance {
        theme: Some(scheme(theme.dark)),
        background: parse_hex_color(theme.background).unwrap_or(Color(0, 0, 0, 255)),
    }
}

/// The saved settings, read without recovering a damaged file (boot's own load
/// reports that). A brand-new profile reads as its first-run settings, whose
/// theme is System (#7229). `None` when there is no readable settings file.
fn saved_settings() -> Option<AppSettings> {
    crate::connection::settings::SettingsStorage::new_standalone()
        .ok()
        .and_then(|s| s.peek_or_first_run())
}

fn hex(color: Color) -> String {
    let Color(r, g, b, _) = color;
    format!("#{r:02x}{g:02x}{b:02x}")
}

/// The page's startup theme for the saved settings (#7229), as the JSON the
/// boot script reads; the same shape `app/src/themes/bootTheme.ts` stores.
///
/// * System: `{"setting":"system"}`; the script asks the OS.
/// * A built-in theme (an unset theme is Dark): its `setting`, `background`
///   and `scheme`, so the frontend can apply the whole theme before React.
/// * A custom, plugin or unknown theme: `background` and `scheme` only.
pub fn boot_theme_hint(settings: Option<&AppSettings>) -> serde_json::Value {
    let setting = settings.and_then(|s| s.theme.as_deref());
    if setting == Some("system") {
        return serde_json::json!({ "setting": "system" });
    }
    let appearance = startup_appearance(settings, true);
    let scheme = if appearance.theme == Some(Theme::Light) {
        "light"
    } else {
        "dark"
    };
    let mut hint = serde_json::json!({
        "background": hex(appearance.background),
        "scheme": scheme,
    });
    let builtin_id = match setting {
        None => Some(fallback().id),
        Some(s) => builtin(s).map(|t| t.id),
    };
    if let Some(id) = builtin_id {
        hint["setting"] = serde_json::json!(id);
    }
    hint
}

/// The script that paints the page in its startup theme before `app/index.html`
/// renders (#7229).
///
/// It prefers the theme the page last applied (`localStorage`, current across
/// windows and restarts) and falls back to `fallback` ([`boot_theme_hint`]).
/// It sets `--boot-bg` (the `app/index.html` background) and `--bg-primary` (the
/// app background before the theme engine runs), the color scheme, and
/// `window.__TERMIHUB_BOOT_THEME__` for `app/src/themes/bootTheme.ts`.
pub fn boot_theme_script(fallback: &serde_json::Value) -> String {
    format!(
        r#"(function () {{
  try {{
    var hint = {fallback};
    try {{
      var stored = JSON.parse(window.localStorage.getItem("{BOOT_THEME_STORAGE_KEY}") || "null");
      if (stored && typeof stored === "object") hint = stored;
    }} catch (e) {{}}
    if (hint.setting === "system") {{
      var dark = !window.matchMedia || window.matchMedia("(prefers-color-scheme: dark)").matches;
      hint = {{ setting: "system", background: dark ? "{DARK_BG}" : "{LIGHT_BG}", scheme: dark ? "dark" : "light" }};
    }}
    window.__TERMIHUB_BOOT_THEME__ = hint;
    var bg = hint.background;
    if (typeof bg !== "string" || !/^#[0-9a-fA-F]{{6}}$/.test(bg)) return;
    var paint = function () {{
      var root = document.documentElement;
      if (!root) return false;
      root.style.setProperty("--boot-bg", bg);
      root.style.setProperty("--bg-primary", bg);
      if (hint.scheme === "dark" || hint.scheme === "light") root.style.colorScheme = hint.scheme;
      return true;
    }};
    if (!paint()) {{
      var observer = new MutationObserver(function () {{
        if (paint()) observer.disconnect();
      }});
      observer.observe(document, {{ childList: true }});
    }}
  }} catch (e) {{}}
}})();"#,
        DARK_BG = BUILTIN_THEMES[0].background,
        LIGHT_BG = BUILTIN_THEMES[1].background,
    )
}

/// `localStorage` key of the page's last applied theme
/// (`BOOT_THEME_STORAGE_KEY` in `app/src/themes/bootTheme.ts`).
pub const BOOT_THEME_STORAGE_KEY: &str = "termihub.bootTheme";

/// The plugin that injects [`boot_theme_script`] into every webview, with the
/// saved theme as its fallback (#7229).
pub fn boot_theme_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let hint = boot_theme_hint(saved_settings().as_ref());
    tauri::plugin::Builder::new("termihub-boot-theme")
        .js_init_script(boot_theme_script(&hint))
        .build()
}

/// The window chrome for a window being created now (New window, tear-off).
pub fn appearance_for_new_window(os_dark: bool) -> WindowAppearance {
    startup_appearance(saved_settings().as_ref(), os_dark)
}

/// Give the config-created main window the saved theme's title bar and
/// background (every platform, #7187 / #9053). Runs from `setup`, before the
/// event loop paints the window.
pub fn apply_startup_appearance<R: tauri::Runtime>(app: &tauri::App<R>) {
    use tauri::Manager;
    let Some(window) = app.get_webview_window(super::MAIN_WINDOW_LABEL) else {
        return;
    };
    let os_dark = window.theme().map(|t| t == Theme::Dark).unwrap_or(true);
    let appearance = startup_appearance(saved_settings().as_ref(), os_dark);
    if let Err(e) = apply_window_theme(&window, appearance.theme) {
        tracing::warn!("Failed to set the window theme at startup: {e}");
    }
    if let Err(e) = window.set_background_color(Some(appearance.background)) {
        tracing::warn!("Failed to set the window background at startup: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(theme: Option<&str>, custom: Option<serde_json::Value>) -> AppSettings {
        AppSettings {
            theme: theme.map(str::to_string),
            custom_themes: custom,
            ..AppSettings::default()
        }
    }

    #[test]
    fn hex_colours_parse_and_junk_does_not() {
        assert_eq!(
            parse_hex_color("#0f1117"),
            Some(Color(0x0f, 0x11, 0x17, 255))
        );
        assert_eq!(
            parse_hex_color(" #FFFFFF "),
            Some(Color(255, 255, 255, 255))
        );
        assert_eq!(parse_hex_color("0f1117"), None);
        assert_eq!(parse_hex_color("#fff"), None);
        assert_eq!(parse_hex_color("#gg0000"), None);
        assert_eq!(parse_hex_color("rgb(0,0,0)"), None);
    }

    #[test]
    fn title_bar_themes_map_to_macos_appearances() {
        assert_eq!(
            macos_appearance_name(Some(Theme::Light)),
            Some("NSAppearanceNameAqua")
        );
        assert_eq!(
            macos_appearance_name(Some(Theme::Dark)),
            Some("NSAppearanceNameDarkAqua")
        );
        assert_eq!(macos_appearance_name(None), None);
    }

    #[test]
    fn every_built_in_theme_gets_a_macos_appearance_from_its_scheme() {
        for theme in &BUILTIN_THEMES {
            let s = settings(Some(theme.id), None);
            let appearance = startup_appearance(Some(&s), true);
            let expected = if theme.dark {
                "NSAppearanceNameDarkAqua"
            } else {
                "NSAppearanceNameAqua"
            };
            assert_eq!(
                macos_appearance_name(appearance.theme),
                Some(expected),
                "{}",
                theme.id
            );
        }
        let system = startup_appearance(Some(&settings(Some("system"), None)), true);
        assert_eq!(macos_appearance_name(system.theme), None);
    }

    #[test]
    fn color_schemes_map_to_title_bar_themes() {
        assert_eq!(parse_color_scheme(Some("dark")), Ok(Some(Theme::Dark)));
        assert_eq!(parse_color_scheme(Some("light")), Ok(Some(Theme::Light)));
        assert_eq!(parse_color_scheme(None), Ok(None));
        assert!(parse_color_scheme(Some("sepia")).is_err());
    }

    #[test]
    fn no_saved_theme_starts_dark() {
        let a = startup_appearance(None, false);
        assert_eq!(a.theme, Some(Theme::Dark));
        assert_eq!(a.background, Color(0x0f, 0x11, 0x17, 255));
        assert_eq!(startup_appearance(Some(&settings(None, None)), false), a);
    }

    #[test]
    fn a_light_theme_starts_light() {
        let a = startup_appearance(Some(&settings(Some("light"), None)), true);
        assert_eq!(a.theme, Some(Theme::Light));
        assert_eq!(a.background, Color(255, 255, 255, 255));
        let a = startup_appearance(Some(&settings(Some("solarized-light"), None)), true);
        assert_eq!(a.theme, Some(Theme::Light));
        assert_eq!(a.background, Color(0xfd, 0xf6, 0xe3, 255));
    }

    #[test]
    fn the_system_theme_follows_the_os() {
        let dark = startup_appearance(Some(&settings(Some("system"), None)), true);
        assert_eq!(dark.theme, None);
        assert_eq!(dark.background, Color(0x0f, 0x11, 0x17, 255));
        let light = startup_appearance(Some(&settings(Some("system"), None)), false);
        assert_eq!(light.theme, None);
        assert_eq!(light.background, Color(255, 255, 255, 255));
    }

    #[test]
    fn a_custom_theme_uses_its_own_scheme_and_background() {
        let custom = serde_json::json!([
            { "id": "a", "colorScheme": "light", "baseTheme": "light",
              "colors": { "bgPrimary": "#eeeeee" } },
        ]);
        let a = startup_appearance(Some(&settings(Some("custom:a"), Some(custom))), true);
        assert_eq!(a.theme, Some(Theme::Light));
        assert_eq!(a.background, Color(0xee, 0xee, 0xee, 255));
    }

    #[test]
    fn a_custom_theme_without_a_background_falls_back_to_its_base() {
        let custom =
            serde_json::json!([{ "id": "b", "baseTheme": "solarized-dark", "colors": {} }]);
        let a = startup_appearance(Some(&settings(Some("custom:b"), Some(custom))), false);
        assert_eq!(a.theme, Some(Theme::Dark));
        assert_eq!(a.background, Color(0x00, 0x2b, 0x36, 255));
    }

    #[test]
    fn the_boot_hint_for_a_fresh_profile_follows_the_os() {
        let first_run = AppSettings::first_run();
        assert_eq!(
            boot_theme_hint(Some(&first_run)),
            serde_json::json!({ "setting": "system" })
        );
    }

    #[test]
    fn the_boot_hint_for_an_unset_theme_is_dark() {
        let dark = serde_json::json!({
            "setting": "dark", "background": "#0f1117", "scheme": "dark",
        });
        assert_eq!(boot_theme_hint(Some(&settings(None, None))), dark);
        assert_eq!(boot_theme_hint(None), dark);
    }

    #[test]
    fn the_boot_hint_names_an_explicit_built_in_theme() {
        assert_eq!(
            boot_theme_hint(Some(&settings(Some("solarized-light"), None))),
            serde_json::json!({
                "setting": "solarized-light", "background": "#fdf6e3", "scheme": "light",
            })
        );
    }

    #[test]
    fn the_boot_hint_for_a_custom_theme_carries_only_its_colours() {
        let custom = serde_json::json!([
            { "id": "a", "colorScheme": "light", "baseTheme": "light",
              "colors": { "bgPrimary": "#eeeeee" } },
        ]);
        assert_eq!(
            boot_theme_hint(Some(&settings(Some("custom:a"), Some(custom)))),
            serde_json::json!({ "background": "#eeeeee", "scheme": "light" })
        );
    }

    #[test]
    fn the_boot_script_embeds_the_fallback_and_the_storage_key() {
        let script = boot_theme_script(&serde_json::json!({ "setting": "system" }));
        assert!(script.contains(r#"var hint = {"setting":"system"};"#));
        assert!(script.contains("\"termihub.bootTheme\""));
        assert!(script.contains(r##"dark ? "#0f1117" : "#ffffff""##));
        assert!(script.contains("/^#[0-9a-fA-F]{6}$/"));
    }

    #[test]
    fn a_missing_custom_or_plugin_theme_starts_dark() {
        let dark = startup_appearance(None, false);
        let missing = startup_appearance(Some(&settings(Some("custom:gone"), None)), false);
        assert_eq!(missing, dark);
        let plugin = startup_appearance(Some(&settings(Some("plugin:p:t"), None)), false);
        assert_eq!(plugin, dark);
    }
}
