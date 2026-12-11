//! Tests for the AppImage host environment (#7305), over a synthetic
//! environment: nothing here reads or changes the real one.
//!
//! The environments are POSIX ones (`:`-separated lists, `/`-rooted paths),
//! so the tests that expect an AppImage to be found run on unix only. On
//! Windows the same environments must find none.

use super::*;
#[cfg(unix)]
use std::collections::BTreeMap;

const APPDIR: &str = "/tmp/.mount_termiHabc123";
const EXE: &str = "/tmp/.mount_termiHabc123/usr/bin/termihub";

fn vars(pairs: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
    pairs
        .iter()
        .map(|(name, value)| (OsString::from(name), OsString::from(value)))
        .collect()
}

/// What Tauri's `AppRun` and the GTK hook export, on top of a host
/// environment with a `PATH`, an `XDG_DATA_DIRS` and nothing else of theirs.
fn appimage_env() -> Vec<(OsString, OsString)> {
    let d = APPDIR;
    vars(&[
        ("APPDIR", d),
        ("APPIMAGE", "/home/me/Apps/termiHub.AppImage"),
        ("ARGV0", "./termiHub.AppImage"),
        ("OWD", "/home/me"),
        ("HOME", "/home/me"),
        ("LANG", "de_DE.UTF-8"),
        (
            "PATH",
            &format!("{d}/usr/bin/:{d}/usr/sbin/:{d}/bin/:/usr/local/bin:/usr/bin"),
        ),
        (
            "LD_LIBRARY_PATH",
            &format!("{d}/usr/lib/:{d}/usr/lib/x86_64-linux-gnu/:{d}/lib/:"),
        ),
        ("PYTHONHOME", &format!("{d}/usr/")),
        ("PYTHONPATH", &format!("{d}/usr/share/pyshared/:")),
        (
            "PERLLIB",
            &format!("{d}/usr/share/perl5/:{d}/usr/lib/perl5/:"),
        ),
        ("QT_PLUGIN_PATH", &format!("{d}/usr/lib/qt5/plugins/:")),
        ("GST_PLUGIN_SYSTEM_PATH", &format!("{d}/usr/lib/gstreamer:")),
        (
            "GSETTINGS_SCHEMA_DIR",
            &format!("{d}/usr/share/glib-2.0/schemas/:"),
        ),
        (
            "XDG_DATA_DIRS",
            &format!("{d}/usr/share/:/usr/local/share:/usr/share"),
        ),
        ("GTK_THEME", "Adwaita:dark"),
        ("GTK_PATH", &format!("{d}/usr/lib/gtk-3.0")),
        ("GTK_EXE_PREFIX", &format!("{d}/usr")),
        ("GTK_DATA_PREFIX", d),
        (
            "GTK_IM_MODULE_FILE",
            &format!("{d}/usr/lib/gtk-3.0/3.0.0/immodules.cache"),
        ),
        (
            "GDK_PIXBUF_MODULE_FILE",
            &format!("{d}/usr/lib/gdk-pixbuf-2.0/loaders.cache"),
        ),
        ("GIO_MODULE_DIR", &format!("{d}/usr/lib/gio/modules")),
        ("GI_TYPELIB_PATH", &format!("{d}/usr/lib/girepository-1.0")),
    ])
}

/// The environment a child ends up with: `base` with `host` applied.
#[cfg(unix)]
fn child_env(base: &[(OsString, OsString)], host: &HostEnv) -> BTreeMap<String, String> {
    let mut env: BTreeMap<String, String> = base
        .iter()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.to_string_lossy().into_owned(),
            )
        })
        .collect();
    for (name, value) in host.changes() {
        let name = name.to_string_lossy().into_owned();
        match value {
            Some(value) => env.insert(name, value.to_string_lossy().into_owned()),
            None => env.remove(&name),
        };
    }
    env
}

#[cfg(unix)]
#[test]
fn a_child_of_the_appimage_gets_the_host_environment() {
    let base = appimage_env();
    let host = HostEnv::from_vars(base.clone(), Path::new(EXE));
    let env = child_env(&base, &host);

    let expected: BTreeMap<String, String> = [
        ("HOME", "/home/me"),
        ("LANG", "de_DE.UTF-8"),
        ("PATH", "/usr/local/bin:/usr/bin"),
        ("XDG_DATA_DIRS", "/usr/local/share:/usr/share"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
    assert_eq!(env, expected);
}

#[cfg(unix)]
#[test]
fn nothing_of_the_image_is_left_in_any_value() {
    let base = appimage_env();
    let host = HostEnv::from_vars(base.clone(), Path::new(EXE));
    for (name, value) in child_env(&base, &host) {
        assert!(
            !value.contains(APPDIR),
            "{name}={value} still names the image"
        );
    }
}

#[test]
fn an_install_outside_an_appimage_changes_nothing() {
    let base = vars(&[
        ("HOME", "/home/me"),
        ("PATH", "/usr/local/bin:/usr/bin"),
        ("PYTHONHOME", "/opt/python"),
        ("LD_LIBRARY_PATH", "/opt/lib"),
        ("GTK_THEME", "Breeze"),
    ]);
    let host = HostEnv::from_vars(base, Path::new("/usr/bin/termihub"));
    assert!(host.is_unchanged());
    assert_eq!(host, HostEnv::default());
}

#[test]
fn another_appimages_leaked_appdir_is_not_ours() {
    // A .deb install started from a shell of some other AppImage: APPDIR is
    // set, but this executable is not inside it. The user's own variables
    // (and that image's) are not ours to touch.
    let mut base = appimage_env();
    base.push((OsString::from("EXTRA"), OsString::from("1")));
    let host = HostEnv::from_vars(base, Path::new("/usr/bin/termihub"));
    assert!(host.is_unchanged());
}

#[test]
fn an_empty_appdir_changes_nothing() {
    let base = vars(&[("APPDIR", ""), ("GTK_THEME", "Breeze")]);
    assert!(HostEnv::from_vars(base, Path::new("/usr/bin/termihub")).is_unchanged());
}

#[cfg(unix)]
#[test]
fn the_users_own_values_survive_next_to_the_images() {
    let d = APPDIR;
    let base = vars(&[
        ("APPDIR", d),
        (
            "LD_LIBRARY_PATH",
            &format!("{d}/usr/lib/:{d}/lib/:/opt/cuda/lib64"),
        ),
        (
            "PYTHONPATH",
            &format!("{d}/usr/share/pyshared/:/home/me/py"),
        ),
        ("EDITOR", "vim"),
        ("NOT_A_PATH", "http://example.com:8080/x"),
    ]);
    let host = HostEnv::from_vars(base.clone(), Path::new(EXE));
    let env = child_env(&base, &host);
    assert_eq!(env["LD_LIBRARY_PATH"], "/opt/cuda/lib64");
    assert_eq!(env["PYTHONPATH"], "/home/me/py");
    assert_eq!(env["EDITOR"], "vim");
    assert_eq!(env["NOT_A_PATH"], "http://example.com:8080/x");
}

#[cfg(unix)]
#[test]
fn a_folder_that_only_shares_the_images_prefix_is_kept() {
    let d = APPDIR;
    let base = vars(&[
        ("APPDIR", d),
        ("PATH", &format!("{d}/usr/bin:{d}-tools/bin")),
    ]);
    let host = HostEnv::from_vars(base.clone(), Path::new(EXE));
    assert_eq!(child_env(&base, &host)["PATH"], format!("{d}-tools/bin"));
}

#[cfg(unix)]
#[test]
fn a_saved_original_is_restored_and_its_copy_removed() {
    let d = APPDIR;
    let base = vars(&[
        ("APPDIR", d),
        ("LD_LIBRARY_PATH", &format!("{d}/usr/lib:/opt/lib")),
        ("LD_LIBRARY_PATH_ORIG", "/opt/lib:/opt/other"),
        ("GTK_THEME", "Adwaita:dark"),
        ("APPIMAGE_ORIGINAL_GTK_THEME", "Breeze"),
        ("PYTHONHOME", &format!("{d}/usr/")),
        ("PYTHONHOME_ORIG", ""),
        // Not ours: a variable we do not change keeps its `_ORIG` neighbour.
        ("EDITOR", "vim"),
        ("EDITOR_ORIG", "nano"),
    ]);
    let host = HostEnv::from_vars(base.clone(), Path::new(EXE));
    let env = child_env(&base, &host);
    assert_eq!(env["LD_LIBRARY_PATH"], "/opt/lib:/opt/other");
    assert_eq!(env["GTK_THEME"], "Breeze");
    assert!(!env.contains_key("PYTHONHOME"));
    for gone in [
        "LD_LIBRARY_PATH_ORIG",
        "APPIMAGE_ORIGINAL_GTK_THEME",
        "PYTHONHOME_ORIG",
    ] {
        assert!(!env.contains_key(gone), "{gone} must not reach the child");
    }
    assert_eq!(env["EDITOR"], "vim");
    assert_eq!(env["EDITOR_ORIG"], "nano");
}

#[cfg(unix)]
#[test]
fn an_appdir_named_through_a_symlink_still_counts() {
    let scratch = tempfile::tempdir().expect("scratch dir");
    let real = scratch
        .path()
        .canonicalize()
        .expect("resolve")
        .join("image");
    std::fs::create_dir_all(real.join("usr/bin")).expect("image dir");
    let link = scratch.path().join("link");
    std::os::unix::fs::symlink(&real, &link).expect("symlink");
    let link_text = link.to_string_lossy().into_owned();

    let base = vars(&[
        ("APPDIR", &link_text),
        ("PYTHONHOME", &format!("{link_text}/usr/")),
    ]);
    let host = HostEnv::from_vars(base.clone(), &real.join("usr/bin/termihub"));
    assert!(!child_env(&base, &host).contains_key("PYTHONHOME"));
}

/// The real thing: a child started with the changes applied sees none of the
/// image's variables, and one started without them sees all of them.
#[cfg(unix)]
#[test]
fn a_spawned_child_does_not_see_the_images_variables() {
    let base = appimage_env();
    let host = HostEnv::from_vars(base.clone(), Path::new(EXE));

    let run = |host: Option<&HostEnv>| {
        let mut command = Command::new("/usr/bin/env");
        command.env_clear().envs(base.iter().cloned());
        if let Some(host) = host {
            host.apply(&mut command);
        }
        let out = command.output().expect("run env");
        String::from_utf8_lossy(&out.stdout).into_owned()
    };

    let leaked = run(None);
    assert!(
        leaked.contains("PYTHONHOME="),
        "the control must leak: {leaked}"
    );
    let clean = run(Some(&host));
    for name in [
        "PYTHONHOME=",
        "LD_LIBRARY_PATH=",
        "GTK_",
        "APPDIR=",
        "ARGV0=",
    ] {
        assert!(!clean.contains(name), "{name} reached the child:\n{clean}");
    }
    assert!(clean.contains("PATH=/usr/local/bin:/usr/bin\n"), "{clean}");
    assert!(!clean.contains(APPDIR), "{clean}");
}

#[test]
fn the_test_process_is_no_appimage() {
    // `host_command` must be a plain command here, as on every install that
    // is not an AppImage.
    assert!(HostEnv::current().is_unchanged());
    assert_eq!(host_command("true").get_envs().count(), 0);
}

#[cfg(unix)]
#[test]
fn the_appimage_file_is_named_only_for_the_images_own_program() {
    let file = Path::new("/home/me/Apps/termiHub.AppImage");
    assert_eq!(
        appimage_file_from(appimage_env(), Path::new(EXE)).as_deref(),
        Some(file)
    );
    // Another AppImage's variables, inherited by an installed termiHub.
    assert_eq!(
        appimage_file_from(appimage_env(), Path::new("/usr/bin/termihub")),
        None
    );
    // No AppImage at all.
    let plain = vars(&[("HOME", "/home/me")]);
    assert_eq!(
        appimage_file_from(plain, Path::new("/usr/bin/termihub")),
        None
    );
    // An extracted image started through its AppRun: APPDIR without APPIMAGE.
    let extracted = vars(&[("APPDIR", APPDIR)]);
    assert_eq!(appimage_file_from(extracted, Path::new(EXE)), None);
    // A relative APPIMAGE names nothing once the working folder changes.
    let relative = vars(&[("APPDIR", APPDIR), ("APPIMAGE", "termiHub.AppImage")]);
    assert_eq!(appimage_file_from(relative, Path::new(EXE)), None);
}

#[test]
fn this_test_process_runs_from_no_appimage() {
    assert_eq!(appimage_file(), None);
}

#[cfg(windows)]
#[test]
fn windows_finds_no_appimage_even_in_an_appimage_environment() {
    let host = HostEnv::from_vars(appimage_env(), Path::new(EXE));
    assert!(host.is_unchanged());
    assert_eq!(appimage_file_from(appimage_env(), Path::new(EXE)), None);
}

#[cfg(not(target_os = "linux"))]
#[test]
fn off_linux_the_current_process_is_never_an_appimage() {
    // No environment could change this: the lookup is skipped entirely.
    assert_eq!(HostEnv::current(), &HostEnv::default());
    assert_eq!(appimage_file(), None);
}
