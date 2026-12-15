//! Tests for the in-app update install decisions (#5758).

use super::*;

/// A stable, keyed, installed macOS arm64 `.app` — the in-place baseline.
fn ctx() -> InstallContext {
    InstallContext {
        channel: UpdateChannel::Stable,
        updater_configured: true,
        install_kind: Some(InstallKind::App),
        portable: false,
        identity_vars: Vec::new(),
        installer_keeps_identity: false,
        os: "macos".into(),
        arch: "aarch64".into(),
    }
}

fn with(f: impl FnOnce(&mut InstallContext)) -> InstallContext {
    let mut c = ctx();
    f(&mut c);
    c
}

// ── per-platform routes ─────────────────────────────────────────────────────

#[test]
fn macos_app_updates_in_place_on_both_architectures() {
    assert_eq!(install_route(&ctx()), Ok("darwin-aarch64-app".into()));
    let intel = with(|c| c.arch = "x86_64".into());
    assert_eq!(install_route(&intel), Ok("darwin-x86_64-app".into()));
}

#[test]
fn windows_msi_updates_in_place() {
    let c = with(|c| {
        c.os = "windows".into();
        c.arch = "x86_64".into();
        c.install_kind = Some(InstallKind::Msi);
    });
    assert_eq!(install_route(&c), Ok("windows-x86_64-msi".into()));
}

#[test]
fn windows_nsis_is_not_published_so_it_keeps_the_release_page() {
    let c = with(|c| {
        c.os = "windows".into();
        c.arch = "x86_64".into();
        c.install_kind = Some(InstallKind::Nsis);
    });
    assert_eq!(
        install_route(&c),
        Err(ReleasePageReason::UnsupportedInstall)
    );
}

#[test]
fn linux_appimage_updates_in_place() {
    let c = with(|c| {
        c.os = "linux".into();
        c.arch = "x86_64".into();
        c.install_kind = Some(InstallKind::AppImage);
    });
    assert_eq!(install_route(&c), Ok("linux-x86_64-appimage".into()));
}

#[test]
fn package_manager_installs_keep_the_release_page() {
    for kind in [InstallKind::Deb, InstallKind::Rpm, InstallKind::Pacman] {
        for arch in ["x86_64", "aarch64"] {
            let c = with(|c| {
                c.os = "linux".into();
                c.arch = arch.into();
                c.install_kind = Some(kind);
            });
            assert_eq!(
                install_route(&c),
                Err(ReleasePageReason::PackageManager),
                "{kind:?} on {arch}"
            );
        }
    }
}

#[test]
fn an_unpublished_architecture_keeps_the_release_page() {
    // No AppImage is built for Linux ARM64 (linuxdeploy is x86_64-only).
    let c = with(|c| {
        c.os = "linux".into();
        c.install_kind = Some(InstallKind::AppImage);
    });
    assert_eq!(
        install_route(&c),
        Err(ReleasePageReason::UnsupportedInstall)
    );
}

#[test]
fn an_unknown_bundle_keeps_the_release_page() {
    let c = with(|c| {
        c.os = "linux".into();
        c.install_kind = None;
    });
    assert_eq!(
        install_route(&c),
        Err(ReleasePageReason::UnsupportedInstall)
    );
}

// ── fallbacks ───────────────────────────────────────────────────────────────

#[test]
fn a_build_without_an_updater_key_keeps_the_release_page() {
    let c = with(|c| c.updater_configured = false);
    assert_eq!(install_route(&c), Err(ReleasePageReason::NoUpdaterKey));
}

#[test]
fn develop_and_unchecked_builds_keep_the_release_page() {
    for channel in [UpdateChannel::Develop, UpdateChannel::None] {
        let c = with(|c| c.channel = channel);
        assert_eq!(install_route(&c), Err(ReleasePageReason::NotStableChannel));
    }
}

#[test]
fn a_portable_copy_keeps_the_release_page() {
    let c = with(|c| c.portable = true);
    assert_eq!(install_route(&c), Err(ReleasePageReason::Portable));
}

#[test]
fn an_isolated_instance_is_not_restarted_by_the_windows_installer() {
    let isolated = vec!["TERMIHUB_CONFIG_DIR".to_string()];
    let windows = with(|c| {
        c.os = "windows".into();
        c.arch = "x86_64".into();
        c.install_kind = Some(InstallKind::Msi);
        c.identity_vars = isolated.clone();
    });
    assert_eq!(
        install_route(&windows),
        Err(ReleasePageReason::IsolatedInstance)
    );
    // macOS / Linux relaunch through utils::relaunch, which keeps the profile.
    let mac = with(|c| c.identity_vars = isolated);
    assert!(install_route(&mac).is_ok());
}

fn isolated_windows_msi(installer_keeps_identity: bool) -> InstallContext {
    with(|c| {
        c.os = "windows".into();
        c.arch = "x86_64".into();
        c.install_kind = Some(InstallKind::Msi);
        c.identity_vars = vec!["TERMIHUB_TEST_BRIDGE_PORT".to_string()];
        c.installer_keeps_identity = installer_keeps_identity;
    })
}

#[test]
fn a_release_build_still_refuses_the_isolated_windows_instance() {
    let c = isolated_windows_msi(false);
    assert_eq!(install_route(&c), Err(ReleasePageReason::IsolatedInstance));
    assert_eq!(installer_restart_properties(&c), None);
}

#[test]
fn a_build_that_carries_the_identity_updates_the_isolated_windows_instance() {
    let c = isolated_windows_msi(true);
    assert_eq!(install_route(&c), Ok("windows-x86_64-msi".into()));
}

#[test]
fn only_an_isolated_windows_instance_gets_its_own_restart_properties() {
    // The plugin's own restart stays in charge everywhere else.
    let plain_windows = with(|c| {
        c.os = "windows".into();
        c.install_kind = Some(InstallKind::Msi);
        c.installer_keeps_identity = true;
    });
    assert_eq!(installer_restart_properties(&plain_windows), None);
    let isolated_mac = with(|c| {
        c.identity_vars = vec!["TERMIHUB_CONFIG_DIR".to_string()];
        c.installer_keeps_identity = true;
    });
    assert_eq!(installer_restart_properties(&isolated_mac), None);
}

/// The seam is the test-bridge feature, nothing else: release builds keep the
/// isolation rule (#6298).
#[test]
fn only_test_bridge_builds_carry_the_identity_through_the_installer() {
    assert_eq!(
        INSTALLER_RESTART_KEEPS_IDENTITY,
        cfg!(feature = "test-bridge")
    );
}

#[cfg(feature = "test-bridge")]
#[test]
fn a_test_bridge_build_restarts_with_this_processes_identity() {
    let props = installer_restart_properties(&isolated_windows_msi(true))
        .expect("restart properties for an isolated Windows instance");
    assert_eq!(props[0], "AUTOLAUNCHAPP=True");
    assert!(props[1].starts_with("LAUNCHAPPARGS=\""), "{props:?}");
    // Exactly what the seam builds from this process (its content is tested in
    // utils::installer_identity).
    let env: Vec<_> = std::env::vars_os().collect();
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    assert_eq!(
        props,
        crate::utils::installer_identity::msi_restart_properties(&env, &args)
    );
}

#[test]
fn route_summary_maps_to_the_frontend_fields() {
    assert_eq!(
        route_summary(&Ok("darwin-aarch64-app".into())),
        (UpdateInstallMethod::InApp, None)
    );
    assert_eq!(
        route_summary(&Err(ReleasePageReason::PackageManager)),
        (
            UpdateInstallMethod::ReleasePage,
            Some(ReleasePageReason::PackageManager)
        )
    );
}

// ── config ──────────────────────────────────────────────────────────────────

#[test]
fn updater_key_must_be_present_and_non_empty() {
    use serde_json::json;
    assert!(!updater_pubkey_configured(None));
    assert!(!updater_pubkey_configured(Some(&json!({}))));
    assert!(!updater_pubkey_configured(Some(&json!({ "pubkey": "" }))));
    assert!(!updater_pubkey_configured(Some(&json!({ "pubkey": "  " }))));
    assert!(!updater_pubkey_configured(Some(&json!({ "pubkey": 1 }))));
    assert!(updater_pubkey_configured(Some(
        &json!({ "pubkey": "dW50cnVzdGVk" })
    )));
}

#[test]
fn the_base_config_has_no_updater_key() {
    // Dev and CI builds must never offer an in-place update: the key lives only
    // in the release fragment.
    let base: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert!(base["plugins"].get("updater").is_none());
    assert!(base["bundle"].get("createUpdaterArtifacts").is_none());
}

#[test]
fn the_release_fragment_enforces_signed_versions_and_points_at_latest_json() {
    let fragment: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.updater.conf.json")).unwrap();
    let platforms: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../scripts/internal/updater-platforms.json"
    ))
    .unwrap();
    let updater = &fragment["plugins"]["updater"];
    // The bundler must not sign (#5761): `createUpdaterArtifacts` would make
    // `tauri build` demand TAURI_SIGNING_PRIVATE_KEY in a job that runs
    // third-party build code. release.yml's sign-updater job signs instead.
    assert!(fragment["bundle"].get("createUpdaterArtifacts").is_none());
    assert_eq!(updater["requireSignedVersion"], true);
    assert_ne!(updater["allowDowngrades"], true);
    assert_eq!(
        updater["endpoints"],
        serde_json::json!([platforms["endpoint"]])
    );
    assert!(updater["pubkey"].is_string());
}

#[test]
fn published_targets_match_the_release_manifest_platforms() {
    let platforms: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../scripts/internal/updater-platforms.json"
    ))
    .unwrap();
    let mut from_json: Vec<String> = platforms["platforms"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["target"].as_str().unwrap().to_string())
        .collect();
    let mut from_rust: Vec<String> = PUBLISHED_TARGETS.iter().map(|t| t.to_string()).collect();
    from_json.sort();
    from_rust.sort();
    assert_eq!(from_json, from_rust);
}

// ── downgrade policy ────────────────────────────────────────────────────────

#[test]
fn a_newer_offered_version_matching_the_check_is_accepted() {
    assert_eq!(check_offered_version("0.1.0", "0.2.0", "0.2.0"), Ok(()));
    assert_eq!(check_offered_version("0.1.0", "0.1.1", "v0.1.1"), Ok(()));
}

#[test]
fn downgrades_and_reinstalls_are_refused() {
    assert!(check_offered_version("0.2.0", "0.1.0", "0.1.0")
        .unwrap_err()
        .contains("never downgrades"));
    assert!(check_offered_version("0.2.0", "0.2.0", "0.2.0").is_err());
}

#[test]
fn a_manifest_version_other_than_the_checked_one_is_refused() {
    let err = check_offered_version("0.1.0", "0.3.0", "0.2.0").unwrap_err();
    assert!(err.contains("not the v0.2.0"), "{err}");
}

#[test]
fn unparseable_versions_are_refused() {
    assert!(check_offered_version("x", "0.2.0", "0.2.0").is_err());
    assert!(check_offered_version("0.1.0", "y", "0.2.0").is_err());
}

#[test]
fn bundle_types_map_to_install_kinds() {
    use tauri::utils::config::BundleType;
    assert_eq!(
        InstallKind::from_bundle_type(BundleType::Dmg),
        InstallKind::App
    );
    assert_eq!(
        InstallKind::from_bundle_type(BundleType::AppImage),
        InstallKind::AppImage
    );
    assert_eq!(
        InstallKind::from_bundle_type(BundleType::Deb),
        InstallKind::Deb
    );
    assert_eq!(
        InstallKind::from_bundle_type(BundleType::Pacman),
        InstallKind::Pacman
    );
}

// ── error kinds (#6898) ─────────────────────────────────────────────────────

/// A throwaway key pair and the signature of the payload `test` (signed for
/// version 2.0.0), the updater plugin's own offline test vector.
const PUBLIC_KEY: &str = "untrusted comment: minisign public key: A49EF4746FA6E6D7\nRWTX5qZvdPSepDGWg2bz8n6ArQnBMwgQK1geVosorcbLzcunD+KJ+cYe";
const SIGNATURE: &str = "untrusted comment: signature from tauri secret key\nRUTX5qZvdPSepPF2zsjvP/L/TQtBLRnWRvaq+4omK1UEugtQp/USrGiI1v762sDy3id3aor7bRC9ETyeot6lMHHrWoZ5hjUM1Qc=\ntrusted comment: timestamp:1791649051\tfile:payload\tversion:2.0.0\nDDq2CLOEl5cQmC2eJRHlnZPVViOZsu1CjpPKQoei4A/XBfkDqGO0B+QMrcrHgEQ5qV3mne75tdFWhJpqUXh9AA==";

/// The updater error a real minisign check returns for `payload`.
fn verify(payload: &[u8]) -> Result<(), tauri_plugin_updater::Error> {
    let key = minisign_verify::PublicKey::decode(PUBLIC_KEY).expect("test key decodes");
    let sig = minisign_verify::Signature::decode(SIGNATURE).expect("test signature decodes");
    key.verify(payload, &sig, true)
        .map_err(tauri_plugin_updater::Error::from)
}

#[test]
fn a_bad_signature_classifies_as_signature_at_every_stage() {
    verify(b"test").expect("the untampered payload verifies");
    let err = verify(b"tampered").expect_err("a tampered payload is rejected");
    for stage in [
        UpdateStage::Manifest,
        UpdateStage::Download,
        UpdateStage::Install,
    ] {
        assert_eq!(
            classify_updater_error(&err, stage),
            AppUpdateErrorKind::Signature,
            "{stage:?}"
        );
    }
    let wire = updater_error(&err, UpdateStage::Download, "The update download failed");
    assert_eq!(wire.kind, AppUpdateErrorKind::Signature);
    assert!(
        wire.message.starts_with("The update download failed: "),
        "{}",
        wire.message
    );
}

#[test]
fn signed_version_failures_classify_as_signature() {
    use tauri_plugin_updater::Error as E;
    let mismatch = E::SignedVersionMismatch {
        signed: "0.1.0".into(),
        announced: "0.2.0".into(),
    };
    for err in [
        mismatch,
        E::MissingSignedVersion,
        E::SignatureUtf8("x".into()),
    ] {
        assert_eq!(
            classify_updater_error(&err, UpdateStage::Download),
            AppUpdateErrorKind::Signature,
            "{err}"
        );
    }
}

#[test]
fn transport_errors_classify_as_network() {
    use tauri_plugin_updater::Error as E;
    let dropped = E::Network("Download request failed with status: 503".into());
    assert_eq!(
        classify_updater_error(&dropped, UpdateStage::Download),
        AppUpdateErrorKind::Network
    );
    assert_eq!(
        classify_updater_error(&dropped, UpdateStage::Manifest),
        AppUpdateErrorKind::Network
    );
    let io = E::Io(std::io::Error::new(
        std::io::ErrorKind::ConnectionReset,
        "reset",
    ));
    assert_eq!(
        classify_updater_error(&io, UpdateStage::Download),
        AppUpdateErrorKind::Network
    );
}

#[test]
fn a_bad_manifest_classifies_as_manifest() {
    use tauri_plugin_updater::Error as E;
    for err in [
        E::ReleaseNotFound,
        E::TargetNotFound("darwin-aarch64-app".into()),
        E::InsecureTransportProtocol,
    ] {
        assert_eq!(
            classify_updater_error(&err, UpdateStage::Manifest),
            AppUpdateErrorKind::Manifest,
            "{err}"
        );
    }
}

#[test]
fn non_signature_install_failures_classify_as_install() {
    use tauri_plugin_updater::Error as E;
    for err in [
        E::InvalidUpdaterFormat,
        E::TempDirNotFound,
        E::Network("x".into()),
    ] {
        assert_eq!(
            classify_updater_error(&err, UpdateStage::Install),
            AppUpdateErrorKind::Install,
            "{err}"
        );
    }
}

#[test]
fn the_error_serializes_as_kind_and_message() {
    let err = AppUpdateError::new(AppUpdateErrorKind::VersionMismatch, "Update refused: x");
    assert_eq!(
        serde_json::to_value(&err).unwrap(),
        serde_json::json!({ "kind": "versionMismatch", "message": "Update refused: x" })
    );
}

// ── network bounds (#7670) ──────────────────────────────────────────────────

mod network_bounds {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use base64::Engine as _;
    use tauri::test::MockRuntime;
    use tauri_plugin_updater::{Updater, UpdaterExt};

    use super::super::{bounded_updater, classify_updater_error, UpdateStage, UpdaterTimeouts};
    use super::AppUpdateErrorKind;
    use crate::commands::test_http_server::{Route, TestServer};

    /// The public minisign test vector (payload `test`, no signed version),
    /// as the updater plugin's own tests use it.
    const PUBLIC_KEY: &str = "untrusted comment: minisign public key E7620F1842B4E81F\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
    const SIGNATURE: &str = "untrusted comment: signature from minisign secret key\nRUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\ntrusted comment: timestamp:1633700835\tfile:test\tprehashed\nwLMDjy9FLAuxZ3q4NlEvkgtyhrr0gtTu6KC4KBJdITbbOeAi1zBIYo0v4iTgt8jJpIidRJnp94ABQkJAgAooBQ==";
    const PAYLOAD: &[u8] = b"test";

    /// Short bounds so the stall tests settle in about a second.
    const TEST_TIMEOUTS: UpdaterTimeouts = UpdaterTimeouts {
        connect: Duration::from_secs(2),
        stall: Duration::from_millis(1000),
    };

    /// A guard far past the test bounds: every request must settle within it.
    const GUARD: Duration = Duration::from_secs(15);

    fn encode(value: &str) -> String {
        base64::engine::general_purpose::STANDARD.encode(value)
    }

    /// A mock app with the updater plugin registered for the test key, over
    /// plain loopback HTTP. No request ever leaves the machine.
    fn mock_updater_app() -> tauri::App<MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            serde_json::json!({
                "pubkey": encode(PUBLIC_KEY),
                "endpoints": [],
                "dangerousInsecureTransportProtocol": true,
            }),
        );
        tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .expect("mock app builds")
    }

    fn updater(app: &tauri::App<MockRuntime>, endpoint: &str) -> Updater {
        let builder = app
            .handle()
            .updater_builder()
            .target("test-target")
            .endpoints(vec![endpoint.parse().expect("endpoint url")])
            .expect("endpoints accepted");
        bounded_updater(builder, TEST_TIMEOUTS)
            .build()
            .expect("updater builds")
    }

    fn manifest(bundle_url: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "version": "99.0.0",
            "platforms": {
                "test-target": { "url": bundle_url, "signature": encode(SIGNATURE) }
            }
        }))
        .expect("manifest json")
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("runtime")
    }

    #[test]
    fn default_bounds_are_a_short_connect_and_a_one_minute_stall() {
        assert_eq!(UpdaterTimeouts::DEFAULT.connect, Duration::from_secs(15));
        assert_eq!(UpdaterTimeouts::DEFAULT.stall, Duration::from_secs(60));
    }

    #[test]
    fn manifest_fetch_times_out_on_a_server_that_accepts_and_goes_silent() {
        let app = mock_updater_app();
        runtime().block_on(async {
            let server = TestServer::start(vec![("/latest.json", Route::Stall)]).await;
            let updater = updater(&app, &server.url("/latest.json"));
            let started = Instant::now();
            let result = tokio::time::timeout(GUARD, updater.check())
                .await
                .expect("the manifest fetch must not hang on a silent server");
            let err = result
                .err()
                .expect("a silent server fails the manifest fetch");
            assert!(started.elapsed() < Duration::from_secs(8));
            assert_eq!(
                classify_updater_error(&err, UpdateStage::Manifest),
                AppUpdateErrorKind::Timeout,
                "{err}"
            );
        });
    }

    #[test]
    fn download_that_stalls_midway_times_out() {
        let app = mock_updater_app();
        runtime().block_on(async {
            let server = TestServer::start(vec![(
                "/bundle",
                Route::Dribble {
                    body: PAYLOAD.to_vec(),
                    interval: Duration::from_millis(1),
                    stall_after: Some(2),
                },
            )])
            .await;
            let manifest_server = TestServer::start(vec![(
                "/latest.json",
                Route::Body(manifest(&server.url("/bundle"))),
            )])
            .await;
            let updater = updater(&app, &manifest_server.url("/latest.json"));
            let update = updater
                .check()
                .await
                .expect("manifest read")
                .expect("an update is offered");
            let received = Arc::new(AtomicU64::new(0));
            let seen = Arc::clone(&received);
            let started = Instant::now();
            let result = tokio::time::timeout(
                GUARD,
                update.download(
                    move |chunk, _| {
                        seen.fetch_add(chunk as u64, Ordering::SeqCst);
                    },
                    || {},
                ),
            )
            .await
            .expect("a stalled download must not hang");
            let err = result.expect_err("a stalled download fails");
            assert!(started.elapsed() < Duration::from_secs(8));
            assert_eq!(received.load(Ordering::SeqCst), 2, "it stalled midway");
            assert_eq!(
                classify_updater_error(&err, UpdateStage::Download),
                AppUpdateErrorKind::Timeout,
                "{err}"
            );
        });
    }

    #[test]
    fn slow_but_moving_download_completes() {
        let app = mock_updater_app();
        runtime().block_on(async {
            // Each byte arrives well inside the stall bound, but the whole
            // download takes longer than it: only a stall may fail it.
            let interval = Duration::from_millis(350);
            let server = TestServer::start(vec![(
                "/bundle",
                Route::Dribble {
                    body: PAYLOAD.to_vec(),
                    interval,
                    stall_after: None,
                },
            )])
            .await;
            let manifest_server = TestServer::start(vec![(
                "/latest.json",
                Route::Body(manifest(&server.url("/bundle"))),
            )])
            .await;
            let updater = updater(&app, &manifest_server.url("/latest.json"));
            let update = updater
                .check()
                .await
                .expect("manifest read")
                .expect("an update is offered");
            let started = Instant::now();
            let bytes = tokio::time::timeout(GUARD, update.download(|_, _| {}, || {}))
                .await
                .expect("the download settles")
                .expect("a slow but moving download completes and verifies");
            assert_eq!(bytes, PAYLOAD);
            assert!(
                started.elapsed() > TEST_TIMEOUTS.stall,
                "the download outlasted the stall bound"
            );
        });
    }
}
