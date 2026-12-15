use tauri::webview::PageLoadEvent;

use super::*;

#[test]
fn phase_line_starts_with_the_marker_name_and_elapsed_time() {
    let line = phase_line(BootPhase::Setup, 5210, None);
    assert_eq!(
        line,
        "boot-phase setup +5210ms: main window and webview created; setup() starts"
    );
}

#[test]
fn phase_line_appends_the_detail_in_parentheses() {
    let line = phase_line(BootPhase::MainWindowCreate, 3, Some("webview 131.0"));
    assert_eq!(
        line,
        "boot-phase main-window-create +3ms: building the main window and its webview \
         (webview 131.0)"
    );
}

#[test]
fn every_phase_has_a_distinct_name_and_bit() {
    let names: std::collections::HashSet<_> = BootPhase::ALL.iter().map(|p| p.name()).collect();
    assert_eq!(names.len(), BootPhase::ALL.len());
    let bits = BootPhase::ALL.iter().fold(0u8, |acc, p| {
        assert_eq!(acc & p.bit(), 0, "{} shares a bit", p.name());
        acc | p.bit()
    });
    assert_eq!(bits.count_ones() as usize, BootPhase::ALL.len());
}

/// The harness (`tests/system/termihub_harness/boot_phases.py`) keys on these
/// names; renaming one silently breaks its stall attribution.
#[test]
fn phase_names_match_the_harness() {
    let names: Vec<_> = BootPhase::ALL.iter().map(|p| p.name()).collect();
    assert_eq!(
        names,
        [
            "main-window-create",
            "setup",
            "setup-done",
            "page-load-started",
            "page-load-finished"
        ]
    );
}

#[test]
fn a_phase_is_logged_only_the_first_time() {
    let log = PhaseLog::new();
    assert!(log.first_time(BootPhase::PageLoadStarted));
    assert!(!log.first_time(BootPhase::PageLoadStarted));
    // Another phase is independent.
    assert!(log.first_time(BootPhase::PageLoadFinished));
    assert!(!log.first_time(BootPhase::PageLoadFinished));
    assert!(log.first_time(BootPhase::Setup));
}

#[test]
fn page_load_events_map_to_their_phases() {
    assert_eq!(
        BootPhase::from_page_load(PageLoadEvent::Started),
        BootPhase::PageLoadStarted
    );
    assert_eq!(
        BootPhase::from_page_load(PageLoadEvent::Finished),
        BootPhase::PageLoadFinished
    );
}
