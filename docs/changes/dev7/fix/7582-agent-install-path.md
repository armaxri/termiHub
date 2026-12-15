### Fixed

- `agent/install.sh` now finds the agent binary after a normal
  `cargo build --release -p termihub-agent`. It asks cargo for the workspace
  target directory and falls back to the repository's `target/release`, so
  `cd agent && sudo ./install.sh` no longer fails with "binary not found". You
  can also pass the binary path, for example a cross-compiled build:
  `sudo ./install.sh ../target/aarch64-unknown-linux-musl/release/termihub-agent`.
- The installer gained `--dry-run` (print the steps, change nothing) and
  `--destdir DIR` (stage the files under DIR without root or systemctl).
