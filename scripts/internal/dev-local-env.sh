#!/usr/bin/env bash
# Resolve per-checkout test settings from dev.local.json into environment
# variables, so every test entry point (test-system*.sh, test.sh, the E2E
# runner) isolates its host resources and several checkouts can run all of their
# test environments at once without conflict.
#
# SOURCE this file — do not execute it:
#     source "$(git rev-parse --show-toplevel)/scripts/internal/dev-local-env.sh"
#
# It works when sourced from bash AND zsh (the macOS default shell), so it sticks
# to POSIX-sh constructs: no `${!var}` indirection, no `[[ =~ ]]`, no arrays, no
# `${BASH_SOURCE}`. zsh used to abort on `${!var}` with "bad substitution" after
# the offset/project were set but before any port was, leaving dev0's ports in
# place (#5144). scripts/internal/dev-local-env.test.mjs sources it under both
# shells against a temp dev.local.json and pins the resolved values.
#
# This is the shell mirror of termihub_harness/dev_local.py; both read the same
# dev.local.json keys (compose_project, test_port_offset) and apply the same
# defaults. Precedence per value: an already-set environment variable wins, then
# dev.local.json, then the built-in default (which reproduces single-checkout
# behaviour). See docs/testing/parallel-isolation.md → "Parallel test isolation".

_thdl_root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
_thdl_file="$_thdl_root/dev.local.json"

# Echo a JSON key's value (string or number) from dev.local.json, or nothing.
_thdl_read() {
    local key="$1"
    [ -f "$_thdl_file" ] || return 0
    if command -v jq >/dev/null 2>&1; then
        jq -r --arg k "$key" '.[$k] // empty' "$_thdl_file" 2>/dev/null
    else
        # First `"key": <number>` or `"key": "string"`, unquoted.
        grep -oE "\"$key\"[[:space:]]*:[[:space:]]*(\"[^\"]*\"|[0-9]+)" "$_thdl_file" \
            | head -1 | sed -E 's/.*:[[:space:]]*//; s/^"//; s/"$//'
    fi
}

# Port offset and Compose project (env > file > default).
if [ -z "${TERMIHUB_TEST_PORT_OFFSET:-}" ]; then
    _thdl_off="$(_thdl_read test_port_offset)"
    case "$_thdl_off" in
        '' | *[!0-9]*) _thdl_off=0 ;;
    esac
    export TERMIHUB_TEST_PORT_OFFSET="$_thdl_off"
fi
if [ -z "${TERMIHUB_TEST_PROJECT:-}" ]; then
    _thdl_proj="$(_thdl_read compose_project)"
    [ -n "$_thdl_proj" ] || _thdl_proj="termihub"
    export TERMIHUB_TEST_PROJECT="$_thdl_proj"
fi
# COMPOSE_PROJECT_NAME groups containers (up/down/ps); TERMIHUB_TEST_PROJECT is
# what docker-compose.yml interpolates into names (a dedicated var keeps the
# :-termihub default intact for a bare `docker compose up`).
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-$TERMIHUB_TEST_PROJECT}"

# Each published/looked-up container port = base + offset, unless already set.
# Portable indirection (bash `${!var}` is a zsh "bad substitution"): `var` is
# always one of the literal names below, checked to be a plain identifier before
# it reaches eval.
_thdl_port() {
    local var="$1" base="$2" cur
    case "$var" in
        '' | [0-9]* | *[!A-Za-z0-9_]*)
            echo "dev-local-env.sh: invalid variable name '$var'" >&2
            return 1
            ;;
    esac
    eval "cur=\${$var:-}"
    [ -n "$cur" ] || export "$var=$((base + TERMIHUB_TEST_PORT_OFFSET))"
}
_thdl_port TERMIHUB_TEST_SSH_PASSWORD_PORT   2201
_thdl_port TERMIHUB_TEST_SSH_SUDO_PORT       2212
_thdl_port TERMIHUB_TEST_SSH_NOSUDO_PORT     2213
_thdl_port TERMIHUB_TEST_SSH_SFTP_ONLY_PORT  2215
_thdl_port TERMIHUB_TEST_SSH_MFA_PORT        2216
_thdl_port TERMIHUB_TEST_SSH_LEGACY_PORT     2202
_thdl_port TERMIHUB_TEST_SSH_KEYS_PORT       2203
_thdl_port TERMIHUB_TEST_SSH_BASTION_PORT    2204
_thdl_port TERMIHUB_TEST_SSH_RESTRICTED_PORT 2205
_thdl_port TERMIHUB_TEST_SSH_BANNER_PORT     2206
_thdl_port TERMIHUB_TEST_SSH_TUNNEL_PORT     2207
_thdl_port TERMIHUB_TEST_SSH_X11_PORT        2208
_thdl_port TERMIHUB_TEST_NETWORK_FAULT_PORT  2209
_thdl_port TERMIHUB_TEST_SFTP_STRESS_PORT    2210
_thdl_port TERMIHUB_TEST_REMOTE_AGENT_PORT   2211
_thdl_port TERMIHUB_TEST_REMOTE_AGENT_PENDING_PORT 2214
_thdl_port TERMIHUB_TEST_REMOTE_AGENT_KBDINT_PORT 2217
_thdl_port TERMIHUB_TEST_REMOTE_AGENT_UPDATE_SWAP_PORT 2218
_thdl_port TERMIHUB_TEST_TELNET_PORT         2301
_thdl_port TERMIHUB_TEST_VNC_PORT            2501
_thdl_port TERMIHUB_TEST_VNC_VENCRYPT_PORT   2502
_thdl_port TERMIHUB_TEST_VNC_VENCRYPT_PLAIN_PORT 2503
_thdl_port TERMIHUB_TEST_VNC_JPEG_PORT       2504
_thdl_port TERMIHUB_TEST_RDP_PORT            2601
_thdl_port TERMIHUB_TEST_RDP_NLA_PORT        2602
_thdl_port TERMIHUB_TEST_RDP_SLOWPATH_PORT   2603
_thdl_port TERMIHUB_TEST_NETWORK_TARGET_PORT 8080
# FTP fixtures (tests/docker/ftp-server). Control ports plus two passive-port
# ranges; the ranges are advertised 1:1, so both the min AND max of each range
# are offset in lockstep with the control ports. The plain range is 50 ports wide
# (10 filled up and ProFTPD answered 425, #6232).
_thdl_port TERMIHUB_TEST_FTP_PORT                  2401
_thdl_port TERMIHUB_TEST_FTPS_IMPLICIT_PORT        2402
_thdl_port TERMIHUB_TEST_FTP_PASV_MIN              30000
_thdl_port TERMIHUB_TEST_FTP_PASV_MAX              30049
_thdl_port TERMIHUB_TEST_FTPS_IMPLICIT_PASV_MIN    30050
_thdl_port TERMIHUB_TEST_FTPS_IMPLICIT_PASV_MAX    30069
# examples/docker quick-start dev target (examples/docker/docker-compose.yml).
# SSH sits at 2230: clear of the SSH fixture cluster (2201-2218, where 2214 is
# the remote-agent-pending-update fixture, #4339) and of every dev agent port
# (`dev_agent_port`, 2222 + 10 per checkout, #1536).
_thdl_port TERMIHUB_TEST_E2E_SSH_PORT        2230
_thdl_port TERMIHUB_TEST_E2E_TELNET_PORT     2323

# Virtual serial device paths — suffixed with the project so two checkouts'
# socat PTYs never collide on the same /tmp path.
export TERMIHUB_SERIAL_A="${TERMIHUB_SERIAL_A:-/tmp/termihub-serial-a-$TERMIHUB_TEST_PROJECT}"
export TERMIHUB_SERIAL_B="${TERMIHUB_SERIAL_B:-/tmp/termihub-serial-b-$TERMIHUB_TEST_PROJECT}"

# Traceroute fixture networks (#4964): three /24s per checkout in 10.231.0.0/16,
# in lockstep with dev_local.traceroute_networks() (Docker refuses overlaps).
_thdl_slot=$((TERMIHUB_TEST_PORT_OFFSET / 1000))
export TERMIHUB_TEST_TRACE_NET_A="${TERMIHUB_TEST_TRACE_NET_A:-10.231.$((_thdl_slot * 3))}"
export TERMIHUB_TEST_TRACE_NET_B="${TERMIHUB_TEST_TRACE_NET_B:-10.231.$((_thdl_slot * 3 + 1))}"
export TERMIHUB_TEST_TRACE_NET_C="${TERMIHUB_TEST_TRACE_NET_C:-10.231.$((_thdl_slot * 3 + 2))}"
unset _thdl_slot

# E2E WebDriver (tauri-driver) port.
export TERMIHUB_TAURI_DRIVER_PORT="${TERMIHUB_TAURI_DRIVER_PORT:-$((4444 + TERMIHUB_TEST_PORT_OFFSET))}"

unset _thdl_root _thdl_file _thdl_off _thdl_proj
unset -f _thdl_read _thdl_port
