//! Optional telnet auto-login: send the configured username and password when
//! the server's login and password prompts appear.
//!
//! Telnet has no authentication protocol of its own — a server just prints a
//! prompt and reads a line. [`AutoLogin`] is a small, pure state machine fed
//! with the (already IAC-filtered) server output; it returns the bytes to send
//! and gives up — leaving the session fully interactive — as soon as anything
//! unexpected happens:
//!
//! ```text
//! AwaitLogin ──login prompt──▶ send username ──▶ AwaitPassword ──password prompt──▶ send password ──▶ AwaitVerdict
//!     │                                              │                                                  │
//!     ├─password prompt (password-only device)──▶ send password ──▶ AwaitVerdict                        │
//!     ├─timeout ──▶ Done(TimedOut: login)            ├─timeout ──▶ Done(TimedOut: password)             │
//!     └─no username ──▶ Done(Abandoned)              └─login prompt again ──▶ Done(Rejected)            │
//!                                                                                                       │
//!                           login or password prompt again ──▶ Done(Rejected) ◀─────────────────────────┤
//!                           timeout (no new prompt) ──▶ Done(Completed) ◀───────────────────────────────┘
//! ```
//!
//! After the password goes out, the machine keeps watching for one more prompt
//! timeout: a device that answers with its login (or password) prompt again
//! rejected the credentials (#8752). Nothing is re-sent — retrying could lock
//! the account — and the outcome is reported so the tab can say so.
//!
//! The password is sent **in cleartext** — telnet has no encryption. It is
//! never logged: [`AutoLoginConfig`]'s `Debug` redacts it, the state machine
//! drops the credentials as soon as the password is sent, and the whole config
//! once it is done.

use std::fmt;
use std::time::{Duration, Instant};

use super::negotiation::escape_iac;

/// Default login-prompt patterns (case-insensitive, `|`-separated).
pub const DEFAULT_LOGIN_PROMPT: &str = "login:|username:|user name:";
/// Default password-prompt pattern (case-insensitive, `|`-separated).
pub const DEFAULT_PASSWORD_PROMPT: &str = "password:";
/// Default time to wait for each prompt before giving up (seconds).
pub const DEFAULT_AUTO_LOGIN_TIMEOUT_SECS: u64 = 10;

/// How much recent output is kept for prompt matching. Prompts are matched
/// against the end of the output, so only a short tail is needed.
const TAIL_LIMIT: usize = 256;

/// Line terminator sent after the username and password: telnet's canonical
/// end-of-line is `CR LF` (RFC 854).
const EOL: &[u8] = b"\r\n";

/// Configuration for `AutoLogin`.
#[derive(Clone)]
pub struct AutoLoginConfig {
    /// Username sent at the login prompt. Empty = stop at the login prompt.
    pub username: String,
    /// Password sent at the password prompt. `None` = stop there.
    pub password: Option<String>,
    /// Lower-cased, trimmed login-prompt patterns.
    login_prompts: Vec<String>,
    /// Lower-cased, trimmed password-prompt patterns.
    password_prompts: Vec<String>,
    /// How long to wait for each expected prompt.
    pub timeout: Duration,
}

impl AutoLoginConfig {
    /// Build a config. `login_prompt` / `password_prompt` are `|`-separated,
    /// case-insensitive patterns; blank values fall back to the defaults.
    pub fn new(
        username: String,
        password: Option<String>,
        login_prompt: &str,
        password_prompt: &str,
        timeout: Duration,
    ) -> Self {
        Self {
            username,
            password: password.filter(|p| !p.is_empty()),
            login_prompts: parse_prompts(login_prompt, DEFAULT_LOGIN_PROMPT),
            password_prompts: parse_prompts(password_prompt, DEFAULT_PASSWORD_PROMPT),
            timeout,
        }
    }
}

impl fmt::Debug for AutoLoginConfig {
    /// Redacts the password — this struct must be safe to log.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AutoLoginConfig")
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "<redacted>"))
            .field("login_prompts", &self.login_prompts)
            .field("password_prompts", &self.password_prompts)
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// Split a `|`-separated prompt list into lower-cased, trimmed, non-empty
/// patterns, falling back to `default` when none remain.
fn parse_prompts(raw: &str, default: &str) -> Vec<String> {
    let split = |s: &str| -> Vec<String> {
        s.split('|')
            .map(|p| p.trim().to_lowercase())
            .filter(|p| !p.is_empty())
            .collect()
    };
    let parsed = split(raw);
    if parsed.is_empty() {
        split(default)
    } else {
        parsed
    }
}

/// The prompt auto-login was waiting for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AwaitedPrompt {
    /// The login (username) prompt.
    Login,
    /// The password prompt, after the username was sent.
    Password,
}

/// Why auto-login stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Username and/or password were sent, and the device did not ask again.
    Completed,
    /// An expected prompt did not appear in time.
    TimedOut(AwaitedPrompt),
    /// The device asked for the login (or the password) again after the
    /// credentials were sent: they were rejected. Not retried — retrying
    /// could lock the account.
    Rejected,
    /// A prompt appeared that auto-login cannot answer: no username or no
    /// password is configured, so the user types it.
    Abandoned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    AwaitLogin,
    AwaitPassword,
    /// The password went out; watching whether the device asks again.
    AwaitVerdict,
    Done(Outcome),
}

/// Prompt-driven auto-login state machine. See the module docs.
#[derive(Debug)]
pub struct AutoLogin {
    /// Dropped (with the password) as soon as the machine is done.
    config: Option<AutoLoginConfig>,
    stage: Stage,
    deadline: Instant,
    /// Tail of recent output used for prompt matching (matched
    /// case-insensitively).
    tail: String,
    /// The last line the device printed before a timeout (see
    /// [`AutoLogin::last_output`]).
    last_output: Option<String>,
    /// The configured prompt timeout, kept after the config is dropped.
    timeout: Duration,
}

impl AutoLogin {
    /// Start waiting for the login prompt at `now`.
    pub fn new(config: AutoLoginConfig, now: Instant) -> Self {
        let config_timeout = config.timeout;
        let deadline = now + config_timeout;
        Self {
            config: Some(config),
            stage: Stage::AwaitLogin,
            deadline,
            tail: String::new(),
            last_output: None,
            timeout: config_timeout,
        }
    }

    /// The last non-empty line the device printed before auto-login timed
    /// out, without control sequences and at most [`LAST_OUTPUT_LIMIT`]
    /// characters long. `None` for every other outcome and when the device
    /// printed nothing. It is server output only: the password is never sent
    /// before a timeout, so it cannot appear here.
    pub fn last_output(&self) -> Option<&str> {
        self.last_output.as_deref()
    }

    /// `Some(outcome)` once auto-login has stopped.
    pub fn outcome(&self) -> Option<Outcome> {
        match self.stage {
            Stage::Done(outcome) => Some(outcome),
            _ => None,
        }
    }

    /// The configured wait for each prompt.
    pub fn timeout(&self) -> Duration {
        self.timeout
    }

    /// Whether auto-login has stopped.
    pub fn is_done(&self) -> bool {
        self.outcome().is_some()
    }

    /// Check the prompt timeout. Returns `true` if auto-login just stopped.
    pub fn on_tick(&mut self, now: Instant) -> bool {
        if now < self.deadline {
            return false;
        }
        let outcome = match self.stage {
            Stage::AwaitLogin => Outcome::TimedOut(AwaitedPrompt::Login),
            Stage::AwaitPassword => Outcome::TimedOut(AwaitedPrompt::Password),
            // No new prompt within the timeout: the login went through.
            Stage::AwaitVerdict => Outcome::Completed,
            Stage::Done(_) => return false,
        };
        if matches!(outcome, Outcome::TimedOut(_)) {
            self.last_output = last_line(&self.tail);
        }
        self.finish(outcome);
        true
    }

    /// Feed server output. Returns the bytes to send (username or password
    /// line, IAC-escaped), if a prompt was just matched.
    pub fn on_output(&mut self, data: &[u8], now: Instant) -> Option<Vec<u8>> {
        if self.on_tick(now) || self.is_done() {
            return None;
        }
        self.push_tail(data);
        let config = self.config.as_ref()?;
        let tail = self.tail.to_lowercase();
        let at_login = ends_with_any(&tail, &config.login_prompts);
        let at_password = ends_with_any(&tail, &config.password_prompts);

        match (self.stage, at_login, at_password) {
            // Asked again after the password went out: rejected.
            (Stage::AwaitVerdict, true, _) | (Stage::AwaitVerdict, _, true) => {
                self.finish(Outcome::Rejected);
                None
            }
            (Stage::AwaitLogin, _, true) | (Stage::AwaitPassword, _, true) => {
                let line = config.password.as_deref().map(line_bytes);
                match line {
                    Some(bytes) => {
                        self.await_verdict(now);
                        Some(bytes)
                    }
                    None => {
                        self.finish(Outcome::Abandoned);
                        None
                    }
                }
            }
            (Stage::AwaitLogin, true, false) => {
                if config.username.is_empty() {
                    self.finish(Outcome::Abandoned);
                    return None;
                }
                let bytes = line_bytes(&config.username);
                if config.password.is_none() {
                    // Nothing more to send — the user types the password.
                    self.finish(Outcome::Completed);
                } else {
                    self.stage = Stage::AwaitPassword;
                    self.deadline = now + config.timeout;
                    self.tail.clear();
                }
                Some(bytes)
            }
            // Login prompt again after we sent the username: rejected.
            (Stage::AwaitPassword, true, false) => {
                self.finish(Outcome::Rejected);
                None
            }
            _ => None,
        }
    }

    /// The password went out: drop the credentials and watch one more prompt
    /// timeout for the device asking again.
    fn await_verdict(&mut self, now: Instant) {
        if let Some(config) = self.config.as_mut() {
            config.password = None;
            config.username.clear();
            self.deadline = now + config.timeout;
        }
        self.stage = Stage::AwaitVerdict;
        self.tail.clear();
    }

    fn finish(&mut self, outcome: Outcome) {
        self.stage = Stage::Done(outcome);
        // Drop the credentials as soon as they are no longer needed.
        self.config = None;
        self.tail.clear();
    }

    fn push_tail(&mut self, data: &[u8]) {
        self.tail.push_str(&String::from_utf8_lossy(data));
        if self.tail.len() > TAIL_LIMIT {
            let mut cut = self.tail.len() - TAIL_LIMIT;
            while !self.tail.is_char_boundary(cut) {
                cut += 1;
            }
            self.tail.drain(..cut);
        }
    }
}

/// Whether the output (ignoring trailing whitespace) ends with any pattern.
fn ends_with_any(tail: &str, patterns: &[String]) -> bool {
    let trimmed = tail.trim_end();
    patterns.iter().any(|p| trimmed.ends_with(p.as_str()))
}

/// The longest [`AutoLogin::last_output`], in characters.
pub const LAST_OUTPUT_LIMIT: usize = 80;

/// The last non-empty line of `tail`, with escape sequences and other control
/// characters removed and cut to [`LAST_OUTPUT_LIMIT`] characters.
fn last_line(tail: &str) -> Option<String> {
    let clean = strip_controls(tail);
    let line = clean.lines().map(str::trim).rfind(|l| !l.is_empty())?;
    let count = line.chars().count();
    Some(if count > LAST_OUTPUT_LIMIT {
        // Keep the end: that is where the prompt is.
        line.chars().skip(count - LAST_OUTPUT_LIMIT).collect()
    } else {
        line.to_string()
    })
}

/// Drop ANSI escape sequences (CSI `ESC [ … final`, and two-character
/// `ESC x`) and control characters other than line breaks.
fn strip_controls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.next_if_eq(&'[').is_some() {
                // CSI: parameters and intermediates up to a final byte.
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            } else {
                chars.next();
            }
        } else if c == '\n' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

/// `value` + `CR LF`, IAC-escaped for the telnet stream.
fn line_bytes(value: &str) -> Vec<u8> {
    let mut bytes = escape_iac(value.as_bytes());
    bytes.extend_from_slice(EOL);
    bytes
}

#[cfg(test)]
#[path = "auto_login_tests.rs"]
mod tests;
