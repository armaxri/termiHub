#!/usr/bin/env bash
set -euo pipefail

# termiHub Agent installer
# Installs the binary and systemd service on a Raspberry Pi (or any Linux host).
#
# The agent is a cargo workspace member, so `cargo build --release -p termihub-agent`
# writes to the WORKSPACE target directory (repo-root `target/`), not `crates/agent/target`
# (#7582). The binary is found, in order, at:
#   1. the path given as an argument (positional or --binary PATH);
#   2. <target_directory>/release/termihub-agent, where target_directory comes from
#      `cargo metadata` (honours CARGO_TARGET_DIR, .cargo/config.toml and a
#      symlinked target/), when cargo is available;
#   3. <repo-root>/target/release/termihub-agent (cargo is often not on root's PATH
#      under sudo);
#   4. crates/agent/target/release/termihub-agent (a standalone `cargo build` inside crates/agent/
#      with the workspace manifest removed, e.g. a copied-out agent directory).
# A cross-compiled binary lives under target/<triple>/release/ -- pass that path.
#
# Usage: sudo ./install.sh [--dry-run] [--destdir DIR] [--binary PATH | PATH]

BINARY_NAME="termihub-agent"
SERVICE_NAME="termihub-agent.service"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SERVICE_SRC="$SCRIPT_DIR/systemd/$SERVICE_NAME"

usage() {
    cat <<'EOF'
Usage: sudo ./install.sh [OPTIONS] [BINARY]

Install the termiHub agent binary to /usr/local/bin and its systemd service.

Arguments:
  BINARY             Path to the termihub-agent binary (same as --binary).

Options:
  --binary PATH      Install this binary instead of searching for one.
  --destdir DIR      Stage the install under DIR (DIR/usr/local/bin, ...) instead
                     of the live system. Needs no root and runs no systemctl.
  --dry-run          Print what would be installed; change nothing.
  -h, --help         Show this help.

Without a binary argument the script looks in cargo's workspace target directory
(via `cargo metadata`), then <repo>/target/release, then crates/agent/target/release.
Build first with: cargo build --release -p termihub-agent
EOF
}

explicit_binary=""
destdir=""
dry_run=0

while [ $# -gt 0 ]; do
    case "$1" in
        -h | --help)
            usage
            exit 0
            ;;
        --dry-run)
            dry_run=1
            shift
            ;;
        --destdir)
            [ $# -ge 2 ] || { echo "Error: --destdir needs a directory" >&2; exit 2; }
            destdir="$2"
            shift 2
            ;;
        --binary)
            [ $# -ge 2 ] || { echo "Error: --binary needs a path" >&2; exit 2; }
            explicit_binary="$2"
            shift 2
            ;;
        -*)
            echo "Error: unknown option: $1" >&2
            usage >&2
            exit 2
            ;;
        *)
            if [ -n "$explicit_binary" ]; then
                echo "Error: more than one binary path given" >&2
                exit 2
            fi
            explicit_binary="$1"
            shift
            ;;
    esac
done

# Print cargo's workspace target_directory, or nothing when cargo is missing or
# fails. Parsed with sed so the installer needs no jq/python on the target host.
cargo_target_dir() {
    command -v cargo >/dev/null 2>&1 || return 0
    local json
    json="$(cargo metadata --format-version 1 --no-deps --offline \
        --manifest-path "$SCRIPT_DIR/Cargo.toml" 2>/dev/null)" || return 0
    printf '%s' "$json" |
        sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' |
        head -n 1
}

# Resolve the binary to install; prints its path or fails with the search list.
resolve_binary() {
    if [ -n "$explicit_binary" ]; then
        if [ -f "$explicit_binary" ]; then
            printf '%s\n' "$explicit_binary"
            return 0
        fi
        echo "Error: binary not found at $explicit_binary" >&2
        return 1
    fi

    local candidates=() meta_dir candidate
    meta_dir="$(cargo_target_dir)"
    if [ -n "$meta_dir" ] && [ "$meta_dir" != "$REPO_ROOT/target" ]; then
        candidates+=("$meta_dir/release/$BINARY_NAME")
    fi
    candidates+=("$REPO_ROOT/target/release/$BINARY_NAME")
    candidates+=("$SCRIPT_DIR/target/release/$BINARY_NAME")

    # `-f` follows symlinks, so a symlinked target/ directory resolves normally.
    for candidate in "${candidates[@]}"; do
        if [ -f "$candidate" ]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done

    echo "Error: $BINARY_NAME binary not found. Looked in:" >&2
    for candidate in "${candidates[@]}"; do
        echo "  $candidate" >&2
    done
    echo "Build first with: cargo build --release -p $BINARY_NAME" >&2
    echo "or pass the binary path: sudo ./install.sh path/to/$BINARY_NAME" >&2
    return 1
}

BINARY="$(resolve_binary)" || exit 1

INSTALL_DIR="$destdir/usr/local/bin"
SERVICE_DST="$destdir/etc/systemd/system/$SERVICE_NAME"
# Only a real system install (no --destdir, not a dry run) needs root/systemctl.
live=0
if [ -z "$destdir" ] && [ "$dry_run" -eq 0 ]; then
    live=1
fi

if [ "$live" -eq 1 ] && [ "$(id -u)" -ne 0 ]; then
    echo "Error: this script must be run as root (sudo)."
    exit 1
fi

if [ ! -f "$SERVICE_SRC" ]; then
    echo "Error: service file not found at $SERVICE_SRC" >&2
    exit 1
fi

# run <command...>: execute, or only print it in --dry-run mode.
run() {
    if [ "$dry_run" -eq 1 ]; then
        echo "  [dry-run] $*"
    else
        "$@"
    fi
}

echo "Installing termihub-agent from $BINARY..."

run install -d "$INSTALL_DIR" "$(dirname "$SERVICE_DST")"

# Copy binary
run install -m 755 "$BINARY" "$INSTALL_DIR/$BINARY_NAME"
echo "  Installed binary to $INSTALL_DIR/$BINARY_NAME"

# Install systemd service
run install -m 644 "$SERVICE_SRC" "$SERVICE_DST"
echo "  Installed service to $SERVICE_DST"

if [ -n "$destdir" ]; then
    echo "  Staged under $destdir; skipped systemctl daemon-reload/enable"
else
    # Reload systemd
    run systemctl daemon-reload
    echo "  Reloaded systemd daemon"

    # Enable service
    run systemctl enable "$SERVICE_NAME"
    echo "  Enabled termihub-agent service"
fi

if [ "$dry_run" -eq 1 ]; then
    echo ""
    echo "Dry run: nothing was changed."
    exit 0
fi

echo ""
echo "Installation complete. Next steps:"
echo "  sudo systemctl start termihub-agent     # Start the service"
echo "  sudo systemctl status termihub-agent    # Check status"
echo "  journalctl -u termihub-agent -f         # Follow logs"
echo ""
echo "Note: Edit $SERVICE_DST to change the listen address or user."
