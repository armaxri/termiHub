#!/usr/bin/env bash
# Per-machine system test orchestration for Linux and macOS.
#
# This script:
#   1. Checks prerequisites (Docker or Podman, socat, cargo, pnpm)
#   2. Reaps this checkout's stale fixture/app containers, then starts the
#      containers from tests/docker/
#   3. Sets up virtual serial ports (socat) with an echo server
#   4. Runs unit tests (frontend + backend + agent)
#   5. Runs Rust integration tests against the containers
#   6. Optionally runs the fault/stress/ftp profile tests
#   7. Detects USB-to-serial hardware (and, on Linux, ARM boards)
#   8. Tears down the containers (unless --keep-infra)
#
# The OS-specific parts (install hints, serial device globs, the daemon-start
# hint, the ARM subset) branch on `uname`. Windows has its own orchestrator:
# scripts/test-system-windows.sh / .cmd. UI coverage lives in the Python bridge
# harness (tests/system/, run via scripts/test-system-py.sh).
#
# Usage:
#   ./scripts/test-system.sh [OPTIONS]
#
# Options:
#   --skip-serial     Skip virtual serial port setup
#   --skip-unit       Skip unit tests (run integration tests only)
#   --skip-build      Skip the container image rebuild (reuse existing images)
#   --with-fault      Include network fault injection tests (profile: fault)
#   --with-stress     Include SFTP stress tests (profile: stress)
#   --with-ftp        Include FTP file-browser tests (profile: ftp)
#   --with-all        Include all profiles (fault + stress + ftp)
#   --keep-infra      Keep the containers running after the tests
#   --dry-run         Print the plan (containers, serial, tests) and exit
#                     without starting anything
#   --help, -h        Show this help message
#
set -euo pipefail

# Resolve the repo root from this script's location, so it runs from any cwd.
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Resolve this checkout's test environment (Compose project, offset ports,
# serial device paths, driver port) from dev.local.json, so several checkouts
# can run all test environments at once. See docs/testing/parallel-isolation.md.
source scripts/internal/dev-local-env.sh

# ─── Parse arguments ────────────────────────────────────────────────────────

SKIP_SERIAL=0
SKIP_UNIT=0
SKIP_BUILD=0
WITH_FAULT=0
WITH_STRESS=0
WITH_FTP=0
KEEP_INFRA=0
DRY_RUN=0

usage() {
    echo "Usage: ./scripts/test-system.sh [OPTIONS]"
    echo ""
    echo "System test orchestration for Linux and macOS (Windows: test-system-windows)."
    echo ""
    echo "Options:"
    echo "  --skip-serial   Skip virtual serial port setup"
    echo "  --skip-unit     Skip unit tests (integration only)"
    echo "  --skip-build    Skip container image rebuild (reuse existing images)"
    echo "  --with-fault    Include network fault injection tests"
    echo "  --with-stress   Include SFTP stress tests"
    echo "  --with-ftp      Include FTP file-browser tests (profile: ftp)"
    echo "  --with-all      Include all test profiles (fault + stress + ftp)"
    echo "  --keep-infra    Keep containers running after tests"
    echo "  --dry-run       Print the plan and exit without starting anything"
    echo "  --help, -h      Show this help message"
}

for arg in "$@"; do
    case "$arg" in
        --skip-serial) SKIP_SERIAL=1 ;;
        --skip-unit)   SKIP_UNIT=1 ;;
        --skip-build)  SKIP_BUILD=1 ;;
        --with-fault)  WITH_FAULT=1 ;;
        --with-stress) WITH_STRESS=1 ;;
        --with-ftp)    WITH_FTP=1 ;;
        --with-all)    WITH_FAULT=1; WITH_STRESS=1; WITH_FTP=1 ;;
        --keep-infra)  KEEP_INFRA=1 ;;
        --dry-run)     DRY_RUN=1 ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $arg"
            echo "Run with --help for usage information."
            exit 1
            ;;
    esac
done

# ─── Detect platform ────────────────────────────────────────────────────────

OS_NAME="$(uname -s)"
ARCH="$(uname -m)"
case "$OS_NAME" in
    Linux)
        PLATFORM_LABEL="Linux"
        INSTALL_RUNTIME_HINT="install Docker: https://docs.docker.com/engine/install/
           or Podman: https://podman.io/docs/installation"
        SOCAT_HINT="sudo apt install socat"  # apt-retries: ignore (printed hint, not run)
        ;;
    Darwin)
        PLATFORM_LABEL="macOS"
        INSTALL_RUNTIME_HINT="install Docker Desktop: https://www.docker.com/products/docker-desktop/
           or Podman Desktop: https://podman-desktop.io/"
        SOCAT_HINT="brew install socat"
        ;;
    *)
        echo "Unsupported platform: $OS_NAME."
        echo "On Windows use scripts/test-system-windows.cmd (or .sh under Git Bash)."
        exit 1
        ;;
esac

# Daemon-start hint for the selected runtime (needs CONTAINER_CMD, set below).
daemon_hint() {
    if [ "$OS_NAME" = "Darwin" ]; then
        echo "Please start Docker Desktop or Podman Desktop."
    else
        echo "Start with: sudo systemctl start $CONTAINER_CMD"
    fi
}

# USB-to-serial adapters, one per line (empty when none).
list_serial_devices() {
    if [ "$OS_NAME" = "Darwin" ]; then
        ls /dev/tty.usbserial* /dev/tty.usbmodem* /dev/cu.usbserial* /dev/cu.usbmodem* 2>/dev/null || true
    else
        ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || true
    fi
}

# The heavy-transfer subset applies to ARM Linux boards (Raspberry Pi class);
# Apple Silicon Macs run the full stress suite.
IS_ARM=0
if [ "$OS_NAME" = "Linux" ] && { [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; }; then
    IS_ARM=1
fi

# ─── Detect container runtime ───────────────────────────────────────────────
# Allow override via env: CONTAINER_CMD=podman ./scripts/test-system.sh
# A dry run never probes a daemon.

if [ -z "${CONTAINER_CMD:-}" ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
        CONTAINER_CMD="docker"
    elif command -v docker &>/dev/null && docker info &>/dev/null 2>&1; then
        CONTAINER_CMD="docker"
    elif command -v podman &>/dev/null && podman info &>/dev/null 2>&1; then
        CONTAINER_CMD="podman"
    else
        CONTAINER_CMD="docker"  # will fail below with a clear error
    fi
fi

# ─── Compose arguments ──────────────────────────────────────────────────────
# Profiles are additive, so several combine and teardown targets the same set.
# Default services (SSH/telnet) have no profile and always start.

COMPOSE_FILE="tests/docker/docker-compose.yml"
COMPOSE_ARGS=""
if [ "$WITH_FAULT" -eq 1 ]; then
    COMPOSE_ARGS="$COMPOSE_ARGS --profile fault"
fi
if [ "$WITH_STRESS" -eq 1 ]; then
    COMPOSE_ARGS="$COMPOSE_ARGS --profile stress"
fi
if [ "$WITH_FTP" -eq 1 ]; then
    COMPOSE_ARGS="$COMPOSE_ARGS --profile ftp"
fi

# --skip-build reuses the existing images instead of rebuilding them.
BUILD_FLAG="--build"
if [ "$SKIP_BUILD" -eq 1 ]; then
    BUILD_FLAG=""
fi

# Scoped STRICTLY to this checkout via its compose-project label, so parallel
# checkouts never touch each other's containers.
REAP_PROJECT="${TERMIHUB_TEST_PROJECT:-${COMPOSE_PROJECT_NAME:-termihub}}"
PTY_A="${TERMIHUB_SERIAL_A:-/tmp/termihub-serial-a}"
PTY_B="${TERMIHUB_SERIAL_B:-/tmp/termihub-serial-b}"
# Offset-aware fixture ports (exported by dev-local-env.sh).
SSH_PORT="${TERMIHUB_TEST_SSH_PASSWORD_PORT:-2201}"
TELNET_PORT="${TERMIHUB_TEST_TELNET_PORT:-2301}"
FAULT_PORT="${TERMIHUB_TEST_NETWORK_FAULT_PORT:-2209}"
STRESS_PORT="${TERMIHUB_TEST_SFTP_STRESS_PORT:-2210}"
FTP_PORT="${TERMIHUB_TEST_FTP_PORT:-2401}"

# ─── Cleanup trap ───────────────────────────────────────────────────────────

SOCAT_PID=""
ECHO_SERVER_PID=""
DOCKER_STARTED=0

cleanup() {
    echo ""
    echo "=== Cleanup ==="

    if [ -n "$ECHO_SERVER_PID" ] && kill -0 "$ECHO_SERVER_PID" 2>/dev/null; then
        echo "Stopping serial echo server (PID $ECHO_SERVER_PID)..."
        kill "$ECHO_SERVER_PID" 2>/dev/null || true
        wait "$ECHO_SERVER_PID" 2>/dev/null || true
    fi

    if [ -n "$SOCAT_PID" ] && kill -0 "$SOCAT_PID" 2>/dev/null; then
        echo "Stopping socat virtual serial ports (PID $SOCAT_PID)..."
        kill "$SOCAT_PID" 2>/dev/null || true
        wait "$SOCAT_PID" 2>/dev/null || true
    fi

    if [ "$SKIP_SERIAL" -eq 0 ]; then
        rm -f "$PTY_A" "$PTY_B"
    fi

    if [ "$DOCKER_STARTED" -eq 1 ] && [ "$KEEP_INFRA" -eq 0 ]; then
        echo "Stopping containers..."
        # shellcheck disable=SC2086  # COMPOSE_ARGS is a word list of --profile flags
        $CONTAINER_CMD compose -f "$COMPOSE_FILE" $COMPOSE_ARGS down 2>/dev/null || true
    elif [ "$DOCKER_STARTED" -eq 1 ]; then
        echo "Keeping containers running (--keep-infra)."
        echo "Stop manually with: $CONTAINER_CMD compose -f $COMPOSE_FILE$COMPOSE_ARGS down"
    fi

    echo "Cleanup complete."
}

# ─── Test runner ────────────────────────────────────────────────────────────

TEST_EXIT=0

# run_test <label> <failure message> <command...>: run one suite, record failure.
# In a dry run it prints the command instead.
run_test() {
    local label="$1" failure="$2"
    shift 2
    echo ""
    echo "--- $label ---"
    if [ "$DRY_RUN" -eq 1 ]; then
        echo "  would run: $*"
        return 0
    fi
    if ! "$@"; then
        echo "$failure"
        TEST_EXIT=1
    fi
}

run_all_tests() {
    # 1. Unit tests
    if [ "$SKIP_UNIT" -eq 0 ]; then
        echo ""
        echo "=== Running unit tests ==="
        run_test "Frontend unit tests (pnpm test)" "FRONTEND UNIT TESTS FAILED." \
            pnpm test
        run_test "Backend unit tests (cargo test)" "BACKEND UNIT TESTS FAILED." \
            cargo test --workspace --all-features
    else
        echo ""
        echo "=== Skipping unit tests (--skip-unit) ==="
    fi

    # 2. Rust integration tests against the containers
    echo ""
    echo "=== Running integration tests against the containers ==="
    run_test "SSH authentication tests" "SSH AUTH TESTS FAILED." \
        cargo test -p termihub-core --all-features --test ssh_auth -- --nocapture
    run_test "SSH compatibility tests" "SSH COMPAT TESTS FAILED." \
        cargo test -p termihub-core --all-features --test ssh_compat -- --nocapture
    run_test "SSH advanced tests" "SSH ADVANCED TESTS FAILED." \
        cargo test -p termihub-core --all-features --test ssh_advanced -- --nocapture
    run_test "Telnet tests" "TELNET TESTS FAILED." \
        cargo test -p termihub-core --all-features --test telnet -- --nocapture
    run_test "Monitoring tests" "MONITORING TESTS FAILED." \
        cargo test -p termihub-core --all-features --test monitoring -- --nocapture

    # 3. Optional profile tests
    if [ "$WITH_FAULT" -eq 1 ]; then
        run_test "Network resilience tests (fault profile)" "NETWORK RESILIENCE TESTS FAILED." \
            cargo test -p termihub-core --all-features --test network_resilience -- \
            --nocapture --test-threads=1
    fi

    if [ "$WITH_STRESS" -eq 1 ]; then
        if [ "$IS_ARM" -eq 1 ]; then
            # On ARM boards, skip the slow 100MB download test.
            run_test "SFTP stress tests (stress profile, ARM subset)" "SFTP STRESS TESTS FAILED." \
                cargo test -p termihub-core --all-features --test sftp_stress -- \
                --nocapture --skip "sftp_stress_03"
        else
            run_test "SFTP stress tests (stress profile)" "SFTP STRESS TESTS FAILED." \
                cargo test -p termihub-core --all-features --test sftp_stress -- --nocapture
        fi
    fi

    if [ "$WITH_FTP" -eq 1 ]; then
        run_test "FTP file-browser tests (ftp profile)" "FTP FILE-BROWSER TESTS FAILED." \
            cargo test -p termihub-core --all-features --test ftp_file_browser -- --nocapture
        run_test "FTP transfer tests (ftp profile)" "FTP TRANSFER TESTS FAILED." \
            cargo test -p termihub-core --all-features --test ftp_transfer -- --nocapture
    fi
}

print_environment() {
    echo ""
    echo "==========================================="
    echo "  $PLATFORM_LABEL System Test Environment"
    echo "==========================================="
    echo ""
    echo "  Platform:   $PLATFORM_LABEL ($ARCH)"
    echo "  Runtime:    $CONTAINER_CMD (compose project ${REAP_PROJECT})"
    echo "  SSH:        127.0.0.1:${SSH_PORT} (password; the others follow the same offset)"
    echo "  Telnet:     127.0.0.1:${TELNET_PORT}"
    if [ "$SKIP_SERIAL" -eq 0 ]; then
        echo "  Serial A:   $PTY_A"
        echo "  Serial B:   $PTY_B (echo server)"
    fi
    if [ "$WITH_FAULT" -eq 1 ]; then
        echo "  Fault:      127.0.0.1:${FAULT_PORT} (network fault proxy)"
    fi
    if [ "$WITH_STRESS" -eq 1 ]; then
        echo "  SFTP:       127.0.0.1:${STRESS_PORT} (stress test container)"
    fi
    if [ "$WITH_FTP" -eq 1 ]; then
        echo "  FTP:        127.0.0.1:${FTP_PORT} (ftp-server container)"
    fi
    echo ""
    echo "==========================================="
}

# ─── Dry run ────────────────────────────────────────────────────────────────

if [ "$DRY_RUN" -eq 1 ]; then
    echo "=== $PLATFORM_LABEL System Test Orchestration (dry run) ==="
    echo ""
    echo "Nothing is started. The plan:"
    echo "  reap:     $CONTAINER_CMD containers labelled" \
        "com.docker.compose.project=${REAP_PROJECT} or com.termihub.checkout=${REAP_PROJECT}"
    echo "  compose:  $CONTAINER_CMD compose -f $COMPOSE_FILE$COMPOSE_ARGS up -d $BUILD_FLAG"
    if [ "$SKIP_SERIAL" -eq 0 ]; then
        echo "  serial:   socat pair $PTY_A <--> $PTY_B + examples/serial/serial-echo-server.py"
    else
        echo "  serial:   skipped (--skip-serial)"
    fi
    if [ "$KEEP_INFRA" -eq 1 ]; then
        echo "  teardown: skipped (--keep-infra)"
    else
        echo "  teardown: $CONTAINER_CMD compose -f $COMPOSE_FILE$COMPOSE_ARGS down"
    fi
    print_environment
    run_all_tests
    exit 0
fi

trap cleanup EXIT

# ─── Check prerequisites ────────────────────────────────────────────────────

echo "=== $PLATFORM_LABEL System Test Orchestration ==="
echo ""
echo "Checking prerequisites..."

MISSING=0

if ! command -v "$CONTAINER_CMD" &>/dev/null; then
    echo "  MISSING: $CONTAINER_CMD — $INSTALL_RUNTIME_HINT"
    MISSING=1
fi

if command -v "$CONTAINER_CMD" &>/dev/null && ! "$CONTAINER_CMD" info &>/dev/null 2>&1; then
    echo "  ERROR: $CONTAINER_CMD daemon is not running. $(daemon_hint)"
    MISSING=1
fi

if ! command -v cargo &>/dev/null; then
    echo "  MISSING: cargo — install Rust: https://rustup.rs/"
    MISSING=1
fi

if ! command -v pnpm &>/dev/null; then
    echo "  MISSING: pnpm — install with: npm install -g pnpm"
    MISSING=1
fi

if [ "$SKIP_SERIAL" -eq 0 ] && ! command -v socat &>/dev/null; then
    echo "  MISSING: socat — install with: $SOCAT_HINT"
    MISSING=1
fi

if [ "$MISSING" -ne 0 ]; then
    echo ""
    echo "Install the missing prerequisites and try again."
    exit 1
fi

echo "  All required prerequisites found."

# ─── Detect hardware ────────────────────────────────────────────────────────

echo ""
echo "=== Hardware Detection ==="
echo "  Architecture: $ARCH"

if [ "$IS_ARM" -eq 1 ]; then
    echo "  ARM detected — heavy performance tests will be skipped."
fi

SERIAL_DEVICES="$(list_serial_devices)"
if [ -n "$SERIAL_DEVICES" ]; then
    echo "  USB-to-serial devices found:"
    echo "$SERIAL_DEVICES" | while read -r dev; do echo "    $dev"; done
    echo "  (Hardware serial tests can be run manually against these devices)"
else
    echo "  No USB-to-serial devices detected."
fi

# ─── Ensure node_modules ────────────────────────────────────────────────────

if [ ! -d node_modules ]; then
    echo ""
    echo "node_modules missing, running pnpm install..."
    pnpm install
fi

# ─── Start containers ───────────────────────────────────────────────────────

echo ""
echo "=== Starting container test infrastructure ==="

# Reap this checkout's stale containers left by a crashed/killed prior run (or
# an earlier --keep-infra) before bringing the infra up, so a normal run
# self-heals instead of colliding with a wedged leftover. The EXIT trap only
# fires on a clean exit. Two label-scoped listings, both strictly this
# checkout's:
#  - compose fixtures (com.docker.compose.project)
#  - app-backend containers (com.termihub.checkout): the app's own
#    termihub-<ts>-<pid> containers a crashed app run leaked. The label is
#    stamped by crates/core/src/backends/docker; never filter by the shared
#    termihub- name prefix.
STALE_CONTAINERS=$(
    $CONTAINER_CMD ps -aq \
        --filter "label=com.docker.compose.project=${REAP_PROJECT}" 2>/dev/null || true
)
STALE_APP_CONTAINERS=$(
    $CONTAINER_CMD ps -aq \
        --filter "label=com.termihub.checkout=${REAP_PROJECT}" 2>/dev/null || true
)
# Merge and de-duplicate the two id lists.
STALE_CONTAINERS=$(
    printf '%s\n%s\n' "$STALE_CONTAINERS" "$STALE_APP_CONTAINERS" | sort -u | sed '/^$/d'
)
if [ -n "$STALE_CONTAINERS" ]; then
    echo "Reaping stale fixture + app containers for project '${REAP_PROJECT}' (prior crash/keep-infra)..."
    # shellcheck disable=SC2086  # word-splitting the id list is intended here
    $CONTAINER_CMD rm -f $STALE_CONTAINERS >/dev/null 2>&1 || true
fi

if [ "$SKIP_BUILD" -eq 1 ]; then
    echo "Reusing existing container images (--skip-build)."
fi
# shellcheck disable=SC2086  # COMPOSE_ARGS/BUILD_FLAG are word lists of flags
$CONTAINER_CMD compose -f "$COMPOSE_FILE" $COMPOSE_ARGS up -d $BUILD_FLAG
DOCKER_STARTED=1

# wait_for_port <port> <name>: poll until the port accepts connections.
MAX_WAIT=60
wait_for_port() {
    local port="$1" name="$2" waited=0
    while ! nc -z 127.0.0.1 "$port" 2>/dev/null; do
        sleep 1
        waited=$((waited + 1))
        if [ "$waited" -ge "$MAX_WAIT" ]; then
            echo "ERROR: $name did not start within ${MAX_WAIT}s."
            exit 1
        fi
    done
}

echo "Waiting for SSH containers to be ready..."
wait_for_port "$SSH_PORT" "SSH containers"
echo "  SSH containers ready."

wait_for_port "$TELNET_PORT" "Telnet container"
echo "  Telnet container ready."

if [ "$WITH_FTP" -eq 1 ]; then
    wait_for_port "$FTP_PORT" "FTP container"
    echo "  FTP container ready (127.0.0.1:$FTP_PORT)."
fi

# ─── Set up virtual serial ports ────────────────────────────────────────────

if [ "$SKIP_SERIAL" -eq 0 ]; then
    echo ""
    echo "=== Setting up virtual serial ports ==="

    rm -f "$PTY_A" "$PTY_B"

    socat -d -d \
        "pty,raw,echo=0,link=$PTY_A" \
        "pty,raw,echo=0,link=$PTY_B" &>/dev/null &
    SOCAT_PID=$!

    WAITED=0
    while [ ! -e "$PTY_A" ] || [ ! -e "$PTY_B" ]; do
        sleep 0.5
        WAITED=$((WAITED + 1))
        if [ "$WAITED" -ge 20 ]; then
            echo "ERROR: Virtual serial ports did not appear within 10s."
            exit 1
        fi
    done
    echo "  Virtual serial pair: $PTY_A <--> $PTY_B"

    if [ -f examples/serial/serial-echo-server.py ]; then
        python3 examples/serial/serial-echo-server.py "$PTY_B" &>/dev/null &
        ECHO_SERVER_PID=$!
        sleep 1
        if kill -0 "$ECHO_SERVER_PID" 2>/dev/null; then
            echo "  Serial echo server running (PID $ECHO_SERVER_PID)."
        else
            echo "  WARNING: Serial echo server failed to start."
        fi
    fi
else
    echo ""
    echo "=== Skipping virtual serial port setup (--skip-serial) ==="
fi

# ─── Run tests ──────────────────────────────────────────────────────────────

print_environment
run_all_tests

# ─── Summary ────────────────────────────────────────────────────────────────

echo ""
echo "==========================================="
if [ "$TEST_EXIT" -eq 0 ]; then
    echo "  ALL SYSTEM TESTS PASSED"
else
    echo "  SOME TESTS FAILED (exit code: $TEST_EXIT)"
fi
echo "==========================================="

exit "$TEST_EXIT"
