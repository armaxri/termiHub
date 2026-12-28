//! Connection type abstraction and settings schema.
//!
//! This module defines the unified [`ConnectionType`] trait that all
//! connection backends (local shell, SSH, serial, telnet, Docker, WSL)
//! implement. It also provides the [`SettingsSchema`] types for dynamic
//! UI form generation and a [`ConnectionTypeRegistry`] for runtime
//! discovery of available connection types.
//!
//! # Architecture
//!
//! The core crate defines only the traits and data types. Concrete
//! connection type implementations live in the desktop (`app/src-tauri/`)
//! and agent (`crates/agent/`) crates, which register their backends with a
//! [`ConnectionTypeRegistry`] at startup.

pub mod auto_login_failure;
pub mod auto_reconnect;
pub mod clipboard_dib;
pub mod clipboard_image;
pub mod connect_progress;
pub mod connect_timeout;
pub mod directory_fallback;
pub mod editor_skeleton;
pub mod end_cause;
pub mod foreground_program;
pub mod graphical;
pub mod graphical_files;
pub mod graphical_monitors;
pub mod graphical_resolution;
// The shared SSH route of the graphical types (VNC, RDP, #4865) and telnet
// (#9147).
#[cfg(any(feature = "vnc", feature = "rdp-sidecar", feature = "telnet"))]
pub mod graphical_ssh_tunnel;
pub mod input_queue;
pub mod lifecycle;
pub mod placeholder;
pub mod plugin_type_id;
// Outbound proxy rows: the SSH backend's Proxy group, the graphical SSH
// tunnel's proxy rows and the VNC / RDP direct Proxy group (#4867, #4887,
// #4897, #4899).
// Feature-free like the tunnel group.
pub mod proxy_settings;
pub mod rdp_security;
pub mod registry;
pub mod save_password;
pub mod schema;
pub mod schema_defaults;
pub mod secrets;
pub mod serial_advisory;
pub mod serial_line;
pub mod shared_fields;
pub mod shell_hook;
pub mod ssh_agent_forwarding;
pub mod ssh_algorithms;
pub mod telnet_command;
pub mod validation;
pub mod x11_forwarding;

pub use auto_login_failure::{AutoLoginFailure, AutoLoginFailureReason};
pub use auto_reconnect::{
    auto_reconnect_default_for, auto_reconnect_enabled, auto_reconnect_enabled_for,
    normalize_auto_reconnect, AUTO_RECONNECT_DEFAULT, AUTO_RECONNECT_KEY,
    LEGACY_RESILIENT_RECONNECT_KEY, TERMINAL_AUTO_RECONNECT_TYPES,
};
pub use clipboard_image::{
    check_clipboard_image_size, ClipboardImage, ClipboardImageInfo, ClipboardImageViolation,
    MAX_CLIPBOARD_IMAGE_BYTES, MAX_CLIPBOARD_IMAGE_DIMENSION,
};
pub use connect_timeout::{
    normalize_connection_settings, normalize_ftp_connect_timeout, CONNECT_TIMEOUT_KEY, FTP_TYPE_ID,
    LEGACY_FTP_TIMEOUT_KEY,
};
pub use directory_fallback::DirectoryFallback;
pub use end_cause::{EndCauseSlot, SessionEndCause};
pub use foreground_program::ForegroundProgram;
pub use graphical::{
    clipboard_sync_enabled, rgba_len, shared_field_base, AuthKind, CertPrompt, CertPromptReceiver,
    ClipboardTextReceiver, CursorReceiver, CursorShape, CursorUpdate, CursorViolation, DirtyRect,
    FrameReceiver, FrameUpdate, FrameViolation, GraphicalBackend, GraphicalCapabilities,
    GraphicalState, InputEvent, NegotiatedSecurity, RectViolation, RemoteClipboardFile,
    SanitizedFrame, SessionStateMachine, CLIPBOARD_SYNC_KEY, MAX_CURSOR_DIMENSION,
    MAX_FRAMEBUFFER_DIMENSION, MAX_RECONNECT_ATTEMPTS,
};
pub use graphical_files::{
    schema_offers_file_side_channel, FileChannelPolicy, FileChannelUnavailable, FileSideChannel,
    FileSideChannelKind, FILE_TRANSFER_KEY,
};
pub use graphical_monitors::{
    monitor_fields, multi_monitor_requested, resolve_monitor_layout, MonitorLayout, MonitorMode,
    MonitorRect, MultiMonitorCapability, MAX_MONITORS,
};
pub use graphical_resolution::{
    fixed_resolution_fields, fixed_resolution_requested, is_fixed_mode, normalize_fixed_size,
    server_resolution_fields, RESOLUTION_MODE_KEY,
};
pub use lifecycle::SessionStatus;
pub use plugin_type_id::{
    is_plugin_type_id, parse_plugin_type_id, plugin_type_id, LegacyResolution,
    LegacyTypeIdResolver, PLUGIN_TYPE_ID_PREFIX,
};
pub use registry::{
    register_core_backends, ConnectionFactory, ConnectionTypeInfo, ConnectionTypeRegistry,
};
pub use save_password::{normalize_save_password, LEGACY_SAVE_TO_STORE_KEY, SAVE_PASSWORD_KEY};
pub use schema::*;
pub use serial_advisory::SerialPortAdvisory;
pub use serial_line::{
    SerialInputLines, SerialLine, SerialLineAction, SerialLineControl, SerialLineError,
    SerialLinePort, SerialLineState,
};
pub use ssh_agent_forwarding::SshAgentForwarding;
pub use ssh_algorithms::SshNegotiatedAlgorithms;
pub use telnet_command::TelnetCommand;
pub use validation::{validate_settings, ValidationError};
pub use x11_forwarding::{X11ForwardingMode, X11ForwardingReason};

use std::sync::Arc;

use crate::errors::SessionError;
use crate::files::FileBrowser;
use crate::monitoring::{MonitoringProvider, ProcessManager};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

/// Async receiver for terminal output bytes from a connection.
///
/// Each call to [`ConnectionType::subscribe_output()`] creates a new
/// channel; the previous subscription is replaced.
pub type OutputReceiver = tokio::sync::mpsc::Receiver<Vec<u8>>;

/// Async sender for terminal output bytes (used by backend implementations).
pub type OutputSender = tokio::sync::mpsc::Sender<Vec<u8>>;

/// Capabilities declared by a connection type.
///
/// The UI uses these flags to show or hide optional features
/// (monitoring panels, file browser tabs, resize handles).
/// Serde default for [`Capabilities::terminal`]: terminal-capable.
///
/// Ensures capabilities serialized before the `terminal` field existed
/// (older agents/configs) deserialize as `terminal: true`, preserving the
/// pre-existing behaviour where every connection type opened a terminal tab.
fn default_terminal() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../../app/src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// Whether this connection supports system monitoring (CPU, memory, etc.).
    pub monitoring: bool,
    /// Whether this connection supports file browsing (SFTP, local fs, etc.).
    pub file_browser: bool,
    /// Whether this connection is a graphical remote-desktop session.
    ///
    /// Defaults to `false` (via `#[serde(default)]`) so capabilities serialized
    /// before this field existed deserialize as non-graphical. A graphical type
    /// (VNC, RDP) sets `graphical: true` **and** `terminal: false`; the desktop
    /// routes it through the `GraphicalSessionManager` and opens it straight
    /// into a `remote-desktop` canvas tab, the same way `terminal: false` opens
    /// FTP into a browser-only tab. Access the framebuffer surface via
    /// [`ConnectionType::graphical()`].
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub graphical: bool,
    /// Whether terminal resize is supported (false for serial; telnet
    /// propagates it via NAWS).
    pub resize: bool,
    /// Whether sessions of this type can persist across agent reconnections.
    pub persistent: bool,
    /// Whether this connection type has an interactive terminal.
    ///
    /// Defaults to `true` for backward compatibility: capabilities serialized
    /// before this field existed (older agents/configs) deserialize as
    /// terminal-capable, and every pre-existing connection type is. Terminal-less
    /// types — FTP, which browses files with no shell — set this to `false`, and
    /// the desktop opens them straight into a browser-only tab with no terminal
    /// session (no `create_connection`). Any future terminal-less type inherits
    /// this without per-type special-casing.
    #[serde(default = "default_terminal")]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub terminal: bool,
    /// Whether this connection type can host SSH-style port forwards (tunnels).
    ///
    /// Replaces the old hardcoded `type_id == "ssh"` gate in the tunnel manager:
    /// a backend that can build a port forward advertises this, so
    /// the gate is capability-driven rather than a brittle name comparison. Only
    /// SSH sets it today — the forward is built on an SSH session, and agent-hosted
    /// tunnels relocate *where* that SSH forward runs but still require an SSH
    /// connection. Backends with no forwarding mechanism (serial, telnet, docker,
    /// VNC, RDP, FTP, local, WSL) leave it `false`.
    ///
    /// Defaults to `false` (via `#[serde(default)]`) so capabilities serialized
    /// before this field existed deserialize as non-tunnel-capable.
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub tunneling: bool,
}

/// Reports whether a session's shell is waiting at its prompt, without
/// anything typed into the shell (#5029). See
/// [`ConnectionType::prompt_probe`].
pub type PromptProbe = std::sync::Arc<dyn Fn() -> bool + Send + Sync>;

/// A session's typed shell-integration setup that waits for the shell's line
/// editor before it is typed: for the line editor to announce a fresh prompt
/// (#5452, #5512), or for the PTY to leave canonical mode (#5525). It is
/// never typed blind on a timeout (#5564); past its cue's wait the session
/// owner offers to type it. See [`ConnectionType::gated_setup`].
pub trait GatedSetup: Send + Sync {
    /// Whether the setup still waits to be typed.
    fn is_pending(&self) -> bool;

    /// Type the setup now, at the user's word (**Send now**); a no-op once
    /// it was typed.
    fn send_now(&self);

    /// How long after the spawn the setup waits for its cue before it counts
    /// as held (the canonical-mode cue, #5525, #5564); it is still typed if
    /// the cue comes later. `None` (the default): the line editor's mark,
    /// held after the session owner's usual notice delay.
    fn cap(&self) -> Option<std::time::Duration> {
        None
    }
}

/// A replay of everything the source of a session's output still has (#5990):
/// what came before `start` comes once more after it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutputReplay {
    /// Names the replay; the source's own.
    pub id: u64,
    /// Its position in the output since connecting.
    pub start: u64,
}

/// Unified trait for all connection backends.
///
/// Each connection type (local shell, SSH, serial, telnet, Docker, WSL)
/// implements this trait. The desktop and agent crates provide concrete
/// implementations; the core crate defines only the interface.
///
/// # Lifecycle
///
/// 1. Create via [`ConnectionTypeRegistry::create()`]
/// 2. Read metadata: [`type_id()`](Self::type_id),
///    [`display_name()`](Self::display_name),
///    [`settings_schema()`](Self::settings_schema),
///    [`capabilities()`](Self::capabilities)
/// 3. Connect: [`connect()`](Self::connect) with a settings JSON value
/// 4. Terminal I/O: [`write()`](Self::write),
///    [`resize()`](Self::resize),
///    [`subscribe_output()`](Self::subscribe_output)
/// 5. Optional capabilities: [`monitoring()`](Self::monitoring),
///    [`file_browser()`](Self::file_browser)
/// 6. Disconnect: [`disconnect()`](Self::disconnect)
#[async_trait::async_trait]
pub trait ConnectionType: Send + Sync {
    // --- Static metadata ---

    /// Machine-readable identifier (e.g., `"ssh"`, `"serial"`, `"local"`).
    fn type_id(&self) -> &str;

    /// Human-readable display name (e.g., `"SSH"`, `"Serial port"`).
    fn display_name(&self) -> &str;

    /// Settings schema for dynamic UI form generation.
    ///
    /// The frontend uses this to render a settings form without any
    /// knowledge of the connection type's internal configuration.
    fn settings_schema(&self) -> SettingsSchema;

    /// Capabilities of this connection type.
    fn capabilities(&self) -> Capabilities;

    // --- Lifecycle ---

    /// Connect using the provided settings JSON.
    ///
    /// The `settings` value should be validated against
    /// [`settings_schema()`](Self::settings_schema) before calling this
    /// method. Each backend internally deserializes the JSON to its own
    /// typed config struct.
    async fn connect(&mut self, settings: serde_json::Value) -> Result<(), SessionError>;

    /// Connect, abortable via an optional cancellation token.
    ///
    /// Cancelling the token aborts an in-flight connect (TCP / handshake / each
    /// jump-host hop) promptly instead of waiting out the connect timeout — used
    /// to cancel a session that is still *connecting* (#952). The default
    /// implementation ignores the token and delegates to
    /// [`connect`](Self::connect); backends that support mid-connect cancellation
    /// (SSH) override it.
    async fn connect_cancellable(
        &mut self,
        settings: serde_json::Value,
        _cancel: Option<CancellationToken>,
    ) -> Result<(), SessionError> {
        self.connect(settings).await
    }

    /// Disconnect and clean up resources.
    async fn disconnect(&mut self) -> Result<(), SessionError>;

    /// Check whether the connection is currently active.
    fn is_connected(&self) -> bool;

    /// Interrupt in-flight terminal I/O so a session can be torn down while a
    /// [`write`](Self::write) or [`resize`](Self::resize) is stalled (#4394).
    ///
    /// [`disconnect`](Self::disconnect) needs `&mut self`, so it cannot run
    /// while another thread is parked inside `write` on a shared handle. A
    /// tab close calls this first, through `&self`, to make that parked call
    /// return (with an error) so the exclusive disconnect can follow promptly
    /// — e.g. the local shell kills its child, which unblocks a PTY write the
    /// child stopped reading, and telnet shuts its socket down.
    ///
    /// Must be synchronous, non-blocking, idempotent and safe to call
    /// concurrently with `write` / `resize`. It is only ever followed by
    /// `disconnect`, so it may leave the connection unusable. The default is
    /// a no-op: backends whose writes cannot stall indefinitely (or that
    /// bound them some other way) need nothing here.
    fn interrupt_io(&self) {}

    // --- Terminal I/O ---

    /// Write input bytes to the terminal (user keystrokes, paste data).
    fn write(&self, data: &[u8]) -> Result<(), SessionError>;

    /// Resize the terminal to the given dimensions.
    ///
    /// No-op for connection types where [`Capabilities::resize`] is `false`.
    fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError>;

    /// Subscribe to terminal output.
    ///
    /// Returns a receiver that yields output byte chunks as they arrive.
    /// Only one subscriber is active at a time; calling this again
    /// replaces the previous subscription.
    fn subscribe_output(&self) -> OutputReceiver;

    // --- Optional capabilities ---

    /// Access the monitoring provider, if this connection type supports it.
    ///
    /// Returns `None` when [`Capabilities::monitoring`] is `false`.
    fn monitoring(&self) -> Option<&dyn MonitoringProvider>;

    /// An owned, shareable handle to this connection's monitoring provider —
    /// the [`Arc`] analogue of [`monitoring`](Self::monitoring).
    ///
    /// Returned as an `Arc` so a caller can `await` a provider method (the
    /// network `subscribe` / `unsubscribe` / `set_interval`) **without** holding
    /// the lock that guards this connection. The session manager clones the
    /// handle out from under its `sessions` map lock, releases the lock, then
    /// performs the network call: holding a map-wide lock across a
    /// provider network call would stall every other session operation for the
    /// call's duration and risks a lock-ordering deadlock.
    ///
    /// **Contract:** a backend that returns `Some` from
    /// [`monitoring`](Self::monitoring) MUST return `Some` here too — the same
    /// provider — so preferring the handle never loses a monitoring capability.
    /// The default returns `None`, matching a backend with no monitoring
    /// capability; only backends whose provider does real network I/O override
    /// it.
    fn monitoring_handle(&self) -> Option<Arc<dyn MonitoringProvider + Send + Sync>> {
        None
    }

    /// Access the file browser, if this connection type supports it.
    ///
    /// Returns `None` when [`Capabilities::file_browser`] is `false`.
    fn file_browser(&self) -> Option<&dyn FileBrowser>;

    /// An owned, shareable handle to this connection's file browser, if the
    /// type supports file browsing (#3242).
    ///
    /// The analogue of [`process_manager`](Self::process_manager) and
    /// [`monitoring_handle`](Self::monitoring_handle): an agent session
    /// daemon and the agent's in-process sessions clone it out from under the
    /// lock that guards the connection, then `await` a possibly slow SFTP /
    /// FTP / `docker exec` round-trip without holding that lock.
    ///
    /// **Contract:** a backend that returns `Some` from
    /// [`file_browser`](Self::file_browser) and can be hosted by an agent
    /// should return the same browser here. The default returns `None`, so a
    /// backend without it is reported as "file browsing not supported" when
    /// agent-hosted; the SSH (SFTP), Docker, FTP and WSL backends override it.
    fn file_browser_handle(&self) -> Option<Arc<dyn FileBrowser + Send + Sync>> {
        None
    }

    /// An owned, shareable handle to this connection's process manager,
    /// if the type supports listing / terminating processes.
    ///
    /// Returned as an [`Arc`] — the analogue of
    /// [`monitoring_handle`](Self::monitoring_handle) — so the session manager
    /// can clone it out from under its `sessions` lock and `await` a possibly
    /// slow `list_processes` / `kill_process` (an exec / SSH round-trip) without
    /// holding that lock. The default returns `None`, matching a
    /// backend with no process capability (serial, telnet, graphical); the
    /// local-shell, SSH, Docker, and WSL backends override it. A backend that
    /// returns `None` here has no process capability and the desktop surfaces
    /// [`ProcessError::NotSupported`](crate::monitoring::ProcessError::NotSupported).
    fn process_manager(&self) -> Option<Arc<dyn ProcessManager + Send + Sync>> {
        None
    }

    /// Access the graphical (framebuffer) surface, if this is a remote-desktop
    /// connection type.
    ///
    /// Returns `None` for every terminal / file-browser type; graphical
    /// backends (VNC, RDP, the mock) override this to return
    /// `Some(&dyn GraphicalBackend)` once connected. Default `None` so existing
    /// backends need no change. Mirrors [`file_browser()`](Self::file_browser).
    fn graphical(&self) -> Option<&dyn GraphicalBackend> {
        None
    }

    /// Whether a graphical session is established only after `connect()`
    /// returned (#6062): the RDP sidecar dials, negotiates and signs in in its own
    /// process, and reports its states through
    /// [`GraphicalBackend::connect_states`]. `false` (the default) for a backend
    /// that is connected and signed in once `connect()` returns.
    fn establishes_after_connect(&self) -> bool {
        false
    }

    /// Watch whether this session has become **files-only** (#4078): the host
    /// refused the interactive shell but the file channel works, so the session
    /// stays up for the file browser and editor instead of ending.
    ///
    /// The value flips from `false` to `true` at most once per connect. A backend
    /// that can never be files-only returns `None`, the default. The sender lives in the backend, so a receiver's `changed()`
    /// errors once the connection is dropped — a watcher never outlives it.
    fn files_only_watch(&self) -> Option<tokio::sync::watch::Receiver<bool>> {
        None
    }

    /// Line control of a serial port (#6753): BREAK, DTR and RTS. `Some` while
    /// a serial session is connected, `None` otherwise and for every other
    /// backend (the default). Returned as an [`Arc`] so the session owner can
    /// clone it out from under its lock and await a timed BREAK or DTR pulse
    /// without holding that lock.
    fn serial_line_control(&self) -> Option<Arc<SerialLineControl>> {
        None
    }

    /// Line control of the session's serial port wherever it is (#6761): the
    /// port's own [`serial_line_control`](Self::serial_line_control) by
    /// default, so a direct serial session needs nothing more. A proxy for a
    /// session hosted elsewhere (an agent) overrides it to reach the port
    /// there. `None` when the session has no serial line to control.
    fn serial_line(&self) -> Option<Arc<dyn SerialLine>> {
        self.serial_line_control()
            .map(|control| control as Arc<dyn SerialLine>)
    }

    /// Send a telnet command (RFC 854) to the server: a break (`IAC BRK`,
    /// #9546), which a console server turns into a BREAK on the serial port
    /// it fronts (a router's ROMMON, a Linux SysRq, a U-Boot interrupt), or an
    /// Are You There (`IAC AYT`, #9570), which the server answers with
    /// visible text when it is alive.
    ///
    /// `None` when the backend has no telnet commands (the default, and every
    /// backend but telnet). `Some(Err(..))` when it has them but the session
    /// is not connected or the write failed. The write may block up to the
    /// backend's write timeout, so async callers run it off the runtime.
    fn send_telnet_command(&self, _command: TelnetCommand) -> Option<Result<(), SessionError>> {
        None
    }

    /// The algorithms the session's SSH transport negotiated (#5896): cipher,
    /// MAC, key exchange and host-key algorithm, for the status bar's
    /// "Connection security" popover. `None` while disconnected and for every
    /// backend without an SSH transport (the default). Async so a proxy can
    /// ask the agent hosting the session.
    async fn ssh_algorithms(&self) -> Option<SshNegotiatedAlgorithms> {
        None
    }

    /// How X11 forwarding runs for this session (#5586), read once it is
    /// connected. `None` when X11 forwarding is off, while disconnected, and
    /// for every backend that has no X11 forwarding (the default).
    fn x11_forwarding(&self) -> Option<X11ForwardingMode> {
        None
    }

    /// Why X11 forwarding is not active, or why it fell back to the typed
    /// setup (#5601), read once connected. `None` when it is off, when the
    /// server forwards it, while disconnected, and for every backend without
    /// X11 forwarding (the default).
    fn x11_forwarding_reason(&self) -> Option<X11ForwardingReason> {
        None
    }

    /// What became of SSH agent forwarding for this session (#6966), read
    /// once connected. `None` when forwarding is off, while disconnected, and
    /// for every backend without agent forwarding (the default).
    fn ssh_agent_forwarding(&self) -> Option<SshAgentForwarding> {
        None
    }

    /// The starting directory a local or WSL shell could not use and where
    /// it started instead (#6757, #7000), read once connected. `None` when the shell
    /// started where it was asked to, while disconnected, and for every
    /// backend without a starting directory (the default).
    fn directory_fallback(&self) -> Option<DirectoryFallback> {
        None
    }

    /// A background service that may take the first bytes after this serial
    /// port opened (#7497): ModemManager runs and udev does not tell it to
    /// ignore the port. Read once connected. `None` when nothing may open the
    /// port, while disconnected, and for every non-serial backend (the
    /// default).
    fn serial_advisory(&self) -> Option<SerialPortAdvisory> {
        None
    }

    /// Watch whether a prompt-driven auto-login gave up without signing in
    /// (#8752): the device rejected the credentials, or a prompt did not
    /// appear in time. The value starts `None` and is set at most once per
    /// connect; the session stays open either way.
    ///
    /// `None` (the default) for a backend without auto-login. The sender lives
    /// in the backend's session, so a receiver's `changed()` errors once the
    /// session ends: a watcher never outlives it. The report never carries the
    /// password.
    fn auto_login_watch(&self) -> Option<tokio::sync::watch::Receiver<Option<AutoLoginFailure>>> {
        None
    }

    /// Why the session's link ended on its own (#5696): the server closed it,
    /// an I/O error, or a timeout. Recorded before the output channel closes,
    /// so it is set by the time the session owner sees the output end. `None`
    /// while connected, after a deliberate
    /// [`disconnect`](Self::disconnect), and for backends that cannot tell.
    fn end_cause(&self) -> Option<SessionEndCause> {
        None
    }

    /// The exit status of the session's process when it exited on its own
    /// (#5742): a local shell where the user typed `exit` reports `0`.
    /// Recorded before the output channel closes, so it is set by the time the
    /// session owner sees the output end. `None` while running, after a
    /// deliberate [`disconnect`](Self::disconnect), when the status cannot be
    /// read, and for backends without a process of their own (the default).
    fn exit_code(&self) -> Option<i32> {
        None
    }

    /// Where the source of this session's output last started over with a
    /// replay of everything it still has (#5990). `None` for a backend that
    /// never does (the default).
    fn output_replay(&self) -> Option<OutputReplay> {
        None
    }

    /// Why a plugin session served out of process ended on its own (#4184):
    /// the cause of its plugin runner's exit (crash, not responding, out of
    /// memory, invalid data), for the crash overlay. `None` while connected,
    /// after a [`disconnect`](Self::disconnect), and for every other backend.
    #[cfg(feature = "plugin")]
    fn plugin_exit_cause(&self) -> Option<crate::plugin::sandbox::RunnerExitCause> {
        None
    }

    /// Whether the plugin runner serving this session is still running:
    /// `Some(alive)` for a plugin session served out of process, `None` for an
    /// in-process plugin and every other backend (#4188). Lets the session
    /// owner tell "the runner died, its exit cause is being classified" from
    /// "the session ended on its own" without waiting.
    #[cfg(feature = "plugin")]
    fn plugin_runner_alive(&self) -> Option<bool> {
        None
    }

    /// A check that the shell is waiting at its prompt, for timing a
    /// connection's initial command when the shell prints no OSC 133 prompt
    /// mark (#5029). It observes the session only and never types into the
    /// shell. The local shell reads the PTY (the line editor left canonical
    /// mode), SSH watches its output settle at a prompt-like end. Polled by
    /// the session owner; `None`, the default, means the backend cannot tell.
    fn prompt_probe(&self) -> Option<PromptProbe> {
        None
    }

    /// Whether a program in the session now reads a line with its echo off, a
    /// password or a code (#6014), asked on demand. The local shell reads it
    /// from its PTY on Unix. `None`, the default, means the backend cannot tell:
    /// Windows ConPTY has no echo flag to ask, and a remote session's echo is
    /// decided on the far host (SSH's own channel modes say nothing about what
    /// a program there does later), so the frontend reads the prompt's words.
    fn hidden_input(&self) -> Option<bool> {
        None
    }

    /// What runs in the foreground of the session's terminal now (#6804),
    /// asked on demand when a close must tell an idle prompt from a running
    /// program. The local shell reads the PTY's foreground process group on
    /// Unix. `None`, the default, means the backend cannot tell: Windows
    /// ConPTY has no foreground process group, and a remote session's
    /// processes live on the far host. The caller must then assume a program
    /// may be running.
    fn foreground_program(&self) -> Option<ForegroundProgram> {
        None
    }

    /// Whether [`prompt_probe`](Self::prompt_probe) never reports a startup
    /// question as the prompt, so the initial command waits for it without a
    /// cap (#5455): typing on a timeout could only answer such a question.
    /// `false`, the default, keeps the capped wait.
    fn prompt_probe_uncapped(&self) -> bool {
        false
    }

    /// The typed shell-integration setup, while it waits for the shell's line
    /// editor: for its own prompt mark (#5452, #5512), or for the PTY to
    /// leave canonical mode (#5525). Neither has a cap (#5564): a shell whose
    /// bracketed paste is off never sends that mark, and an rc file can keep
    /// the tty cooked for long, so the setup would wait silently: the session
    /// owner tells the user after a while (past [`GatedSetup::cap`] where it
    /// has one) and offers to type it ([`GatedSetup::send_now`]). While it is
    /// pending, a connection's initial command waits for the prompt mark the
    /// setup brings, never for a timeout. `None`, the default: no such setup.
    fn gated_setup(&self) -> Option<std::sync::Arc<dyn GatedSetup>> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Verify ConnectionType is object-safe and Send.
    fn _assert_object_safe(_: &dyn ConnectionType) {}
    fn _assert_send<T: Send>() {}

    #[test]
    fn connection_type_is_send() {
        _assert_send::<Box<dyn ConnectionType>>();
    }

    #[test]
    fn capabilities_serde_roundtrip() {
        let caps = Capabilities {
            monitoring: true,
            file_browser: true,
            graphical: false,
            resize: true,
            persistent: false,
            terminal: true,
            tunneling: true,
        };
        let json = serde_json::to_value(&caps).unwrap();
        assert_eq!(json["monitoring"], true);
        assert_eq!(json["fileBrowser"], true);
        assert_eq!(json["graphical"], false);
        assert_eq!(json["resize"], true);
        assert_eq!(json["persistent"], false);
        assert_eq!(json["terminal"], true);
        assert_eq!(json["tunneling"], true);

        let deserialized: Capabilities = serde_json::from_value(json).unwrap();
        assert!(deserialized.monitoring);
        assert!(deserialized.file_browser);
        assert!(!deserialized.graphical);
        assert!(deserialized.resize);
        assert!(!deserialized.persistent);
        assert!(deserialized.terminal);
        assert!(deserialized.tunneling);
    }

    #[test]
    fn capabilities_tunneling_defaults_false_when_absent() {
        // Backward compatibility: capabilities serialized before the `tunneling`
        // field existed omit it on the wire. Such payloads must deserialize as
        // non-tunnel-capable so an older agent never appears able to host a
        // port forward it cannot build.
        let legacy = serde_json::json!({
            "monitoring": false,
            "fileBrowser": false,
            "resize": true,
            "persistent": false,
            "terminal": true,
        });
        let deserialized: Capabilities = serde_json::from_value(legacy).unwrap();
        assert!(
            !deserialized.tunneling,
            "missing `tunneling` must default to false (not tunnel-capable)"
        );
    }

    #[test]
    fn capabilities_terminal_defaults_true_when_absent() {
        // Backward compatibility: capabilities serialized by an older agent or
        // config predate the `terminal` field, so the wire form omits it. Such
        // payloads must deserialize as terminal-capable, preserving the prior
        // behaviour where every connection type opened a terminal tab.
        let legacy = serde_json::json!({
            "monitoring": false,
            "fileBrowser": true,
            "resize": false,
            "persistent": false,
        });
        let deserialized: Capabilities = serde_json::from_value(legacy).unwrap();
        assert!(
            deserialized.terminal,
            "missing `terminal` must default to true (terminal-capable)"
        );
    }

    #[test]
    fn capabilities_terminal_false_round_trips() {
        // A terminal-less type (e.g. FTP) reports terminal: false, and that
        // must survive a serialize → deserialize round trip unchanged.
        let caps = Capabilities {
            monitoring: false,
            file_browser: true,
            graphical: false,
            resize: false,
            persistent: false,
            terminal: false,
            tunneling: false,
        };
        let json = serde_json::to_value(&caps).unwrap();
        assert_eq!(json["terminal"], false);
        let deserialized: Capabilities = serde_json::from_value(json).unwrap();
        assert!(!deserialized.terminal);
    }

    #[test]
    fn capabilities_camel_case_keys() {
        let caps = Capabilities {
            monitoring: false,
            file_browser: false,
            graphical: false,
            resize: false,
            persistent: false,
            terminal: true,
            tunneling: false,
        };
        let json = serde_json::to_value(&caps).unwrap();
        let obj = json.as_object().unwrap();
        assert!(obj.contains_key("graphical"));
        assert!(obj.contains_key("monitoring"));
        assert!(obj.contains_key("fileBrowser"));
        assert!(obj.contains_key("resize"));
        assert!(obj.contains_key("persistent"));
        assert!(obj.contains_key("terminal"));
        assert!(obj.contains_key("tunneling"));
        // Ensure snake_case keys are NOT present.
        assert!(!obj.contains_key("file_browser"));
    }
}
