//! Refuse an agent setup whose binary cannot run on the host (#6659).
//!
//! The setup dialog detects the host's platform (`uname -s` / `uname -m`)
//! before it opens. Setup must not install a binary built for another
//! platform: a host with no published agent build (e.g. `riscv64`) used to be
//! offered `linux-x64`, and one click installed a binary that cannot run.
//!
//! [`check_setup_target`] runs before anything touches the host. It refuses
//! - a download or branch build for another platform than the detected one,
//!   or for a host no agent is built for, and
//! - a local binary whose machine type is not the host's,
//!
//! unless the user explicitly allowed the mismatch
//! ([`AgentSetupConfig::allow_arch_mismatch`]).

use std::io::Read;

use termihub_core::agent_release_asset::{agent_asset_suffix, is_windows_os};

use crate::terminal::agent_setup::{AgentBinarySource, AgentSetupConfig};
use crate::utils::remote_exec::{
    detect_pe_machine, elf_arch_of, expected_arch_for_uname, expected_pe_machine_for_arch, ElfArch,
};

/// How many leading bytes of a local binary are read to find its machine type.
const HEADER_BYTES: u64 = 4096;

/// Check that the binary this setup installs is built for the detected host.
///
/// Returns the reason in plain words when it is not. A payload without a
/// detected platform (an older frontend) is checked against `remote_os` /
/// `remote_arch` for a local binary and not at all for a download.
pub fn check_setup_target(config: &AgentSetupConfig) -> Result<(), String> {
    if config.allow_arch_mismatch {
        return Ok(());
    }
    let host_os = config.detected_os.as_deref().unwrap_or(&config.remote_os);
    match &config.binary_source {
        AgentBinarySource::GithubDownload | AgentBinarySource::BranchBuild { .. } => {
            let Some(host_arch) = config.detected_arch.as_deref() else {
                return Ok(());
            };
            check_build_target(host_os, host_arch, &config.remote_os, &config.remote_arch)
        }
        AgentBinarySource::LocalFile { path } => {
            let host_arch = config
                .detected_arch
                .as_deref()
                .unwrap_or(&config.remote_arch);
            let header = read_header(path)?;
            check_local_binary(&header, host_os, host_arch)
        }
    }
}

/// A published build (`target_os` / `target_arch`) must be the one built for
/// the host; a host no build exists for takes none of them.
fn check_build_target(
    host_os: &str,
    host_arch: &str,
    target_os: &str,
    target_arch: &str,
) -> Result<(), String> {
    let target = agent_asset_suffix(target_os, target_arch);
    match agent_asset_suffix(host_os, host_arch) {
        None => Err(format!(
            "No agent is built for this host's processor ({host_os} / {host_arch}). \
             Use a local binary built for it, or explicitly allow installing a build \
             for another processor."
        )),
        Some(host) if target != Some(host) => Err(format!(
            "The selected build ({}) is not the one for this host ({host_os} / {host_arch} \
             needs {host}). Select {host}, or explicitly allow installing a build for \
             another processor.",
            target.unwrap_or("unknown")
        )),
        Some(_) => Ok(()),
    }
}

/// Read the leading bytes of a local binary.
fn read_header(path: &str) -> Result<Vec<u8>, String> {
    let mut header = Vec::with_capacity(HEADER_BYTES as usize);
    std::fs::File::open(path)
        .and_then(|f| f.take(HEADER_BYTES).read_to_end(&mut header))
        .map_err(|e| format!("Could not read the agent binary {path}: {e}"))?;
    Ok(header)
}

/// A local binary must be an executable for the host's machine type.
///
/// - Windows host: a PE image of the host's machine type (fails closed).
/// - Linux host: an ELF executable. When the host's architecture is a known
///   one, the binary must match it; on a host no build exists for, a binary
///   for a known architecture (x86, x86_64, ARM, AArch64) is refused, while one
///   for an architecture this check does not know is trusted to be the user's
///   own build for the host.
/// - Any other host (macOS): not checked, as before.
fn check_local_binary(header: &[u8], host_os: &str, host_arch: &str) -> Result<(), String> {
    if is_windows_os(host_os) {
        let Some(expected) = expected_pe_machine_for_arch(host_arch) else {
            return Err(format!(
                "No agent can run on this Windows host's processor ({host_arch})."
            ));
        };
        return match detect_pe_machine(header) {
            Some(machine) if machine == expected => Ok(()),
            Some(machine) => Err(format!(
                "The selected binary is built for another processor (PE machine \
                 0x{machine:04x}) than this host's ({host_arch})."
            )),
            None => Err("The selected binary is not a Windows executable.".to_string()),
        };
    }
    if !host_os.eq_ignore_ascii_case("linux") {
        return Ok(());
    }
    let Some(binary) = elf_arch_of(header) else {
        return Err(
            "The selected binary is not a Linux executable (ELF). Make sure you selected \
             a Linux binary, not a macOS or Windows one."
                .to_string(),
        );
    };
    match expected_arch_for_uname(host_arch) {
        Some(expected) if binary == expected => Ok(()),
        Some(expected) => Err(format!(
            "The selected binary is built for {binary}, but this host is {expected} \
             ({host_arch}). Select a binary built for this host."
        )),
        None if matches!(binary, ElfArch::Unknown(_)) => Ok(()),
        None => Err(format!(
            "The selected binary is built for {binary}, which cannot run on this host's \
             processor ({host_arch}). Select a binary built for {host_arch}."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utils::remote_exec::{PE_MACHINE_AMD64, PE_MACHINE_ARM64};

    /// An ELF header (64-bit, little-endian) for `e_machine`.
    fn elf(e_machine: u16) -> Vec<u8> {
        let mut h = vec![0u8; 64];
        h[0..4].copy_from_slice(&[0x7f, b'E', b'L', b'F']);
        h[4] = 2;
        h[5] = 1;
        h[18..20].copy_from_slice(&e_machine.to_le_bytes());
        h
    }

    /// A minimal PE image header for `machine`.
    fn pe(machine: u16) -> Vec<u8> {
        let mut h = vec![0u8; 0x100];
        h[0..2].copy_from_slice(b"MZ");
        h[0x3C..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        h[0x80..0x84].copy_from_slice(b"PE\0\0");
        h[0x84..0x86].copy_from_slice(&machine.to_le_bytes());
        h
    }

    const EM_X86_64: u16 = 0x3E;
    const EM_AARCH64: u16 = 0xB7;
    const EM_RISCV: u16 = 0xF3;

    fn config(source: AgentBinarySource, target_os: &str, target_arch: &str) -> AgentSetupConfig {
        AgentSetupConfig {
            binary_source: source,
            remote_os: target_os.to_string(),
            remote_arch: target_arch.to_string(),
            remote_path: None,
            install_service: false,
            detected_os: Some("Linux".to_string()),
            detected_arch: Some("riscv64".to_string()),
            allow_arch_mismatch: false,
        }
    }

    #[test]
    fn a_download_for_a_host_without_a_build_is_refused() {
        let cfg = config(AgentBinarySource::GithubDownload, "Linux", "x86_64");
        let err = check_setup_target(&cfg).unwrap_err();
        assert!(err.contains("riscv64"), "{err}");
        assert!(err.contains("No agent is built"), "{err}");
    }

    #[test]
    fn a_branch_build_for_a_host_without_a_build_is_refused() {
        let source = AgentBinarySource::BranchBuild {
            branch: "feature/x".to_string(),
        };
        assert!(check_setup_target(&config(source, "Linux", "x86_64")).is_err());
    }

    #[test]
    fn an_explicit_override_allows_the_mismatch() {
        let mut cfg = config(AgentBinarySource::GithubDownload, "Linux", "x86_64");
        cfg.allow_arch_mismatch = true;
        assert!(check_setup_target(&cfg).is_ok());
    }

    #[test]
    fn a_download_for_another_supported_platform_is_refused() {
        let mut cfg = config(AgentBinarySource::GithubDownload, "Linux", "x86_64");
        cfg.detected_arch = Some("aarch64".to_string());
        let err = check_setup_target(&cfg).unwrap_err();
        assert!(err.contains("linux-x64"), "{err}");
        assert!(err.contains("linux-arm64"), "{err}");
    }

    #[test]
    fn a_download_matching_the_detected_platform_passes() {
        let mut cfg = config(AgentBinarySource::GithubDownload, "Linux", "aarch64");
        cfg.detected_arch = Some("aarch64".to_string());
        assert!(check_setup_target(&cfg).is_ok());
        // `uname -m` and the dialog spell arm64 differently on macOS.
        cfg.remote_os = "Darwin".to_string();
        cfg.remote_arch = "arm64".to_string();
        cfg.detected_os = Some("Darwin".to_string());
        assert!(check_setup_target(&cfg).is_ok());
    }

    #[test]
    fn a_download_without_a_detected_platform_is_not_checked() {
        let mut cfg = config(AgentBinarySource::GithubDownload, "Linux", "x86_64");
        cfg.detected_os = None;
        cfg.detected_arch = None;
        assert!(check_setup_target(&cfg).is_ok());
    }

    #[test]
    fn a_local_binary_for_a_known_processor_on_an_unsupported_host_is_refused() {
        let err = check_local_binary(&elf(EM_X86_64), "Linux", "riscv64").unwrap_err();
        assert!(err.contains("x86_64"), "{err}");
        assert!(err.contains("riscv64"), "{err}");
    }

    #[test]
    fn a_local_binary_for_the_unsupported_host_itself_passes() {
        assert!(check_local_binary(&elf(EM_RISCV), "Linux", "riscv64").is_ok());
    }

    #[test]
    fn a_local_binary_must_match_a_known_host() {
        assert!(check_local_binary(&elf(EM_AARCH64), "Linux", "aarch64").is_ok());
        assert!(check_local_binary(&elf(EM_X86_64), "Linux", "aarch64").is_err());
    }

    #[test]
    fn a_non_elf_binary_for_a_linux_host_is_refused() {
        assert!(check_local_binary(&pe(PE_MACHINE_AMD64), "Linux", "x86_64").is_err());
    }

    #[test]
    fn a_windows_host_takes_only_a_pe_of_its_machine_type() {
        assert!(check_local_binary(&pe(PE_MACHINE_AMD64), "Windows_NT", "AMD64").is_ok());
        assert!(check_local_binary(&pe(PE_MACHINE_ARM64), "Windows_NT", "AMD64").is_err());
        assert!(check_local_binary(&elf(EM_X86_64), "Windows_NT", "AMD64").is_err());
        assert!(check_local_binary(&pe(PE_MACHINE_AMD64), "Windows_NT", "x86").is_err());
    }

    #[test]
    fn a_macos_host_is_not_checked() {
        assert!(check_local_binary(&[0xcf, 0xfa, 0xed, 0xfe], "Darwin", "arm64").is_ok());
    }

    #[test]
    fn a_local_binary_is_read_from_disk_and_checked() {
        let dir = std::env::temp_dir().join(format!("thub-6659-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent");
        std::fs::write(&path, elf(EM_X86_64)).unwrap();
        let source = AgentBinarySource::LocalFile {
            path: path.to_string_lossy().into_owned(),
        };
        let mut cfg = config(source, "Linux", "riscv64");
        assert!(check_setup_target(&cfg).is_err());
        cfg.allow_arch_mismatch = true;
        assert!(check_setup_target(&cfg).is_ok());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_missing_local_binary_is_refused() {
        let source = AgentBinarySource::LocalFile {
            path: "/nonexistent/thub-6659/agent".to_string(),
        };
        assert!(check_setup_target(&config(source, "Linux", "riscv64")).is_err());
    }
}
