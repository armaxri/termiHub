# termiHub Test Docker Infrastructure

Comprehensive Docker-based test containers for automated system testing.

## Quick Start

```bash
# Start core test containers (Docker)
docker compose -f tests/docker/docker-compose.yml up -d

# Start everything (including fault injection + stress tests)
docker compose -f tests/docker/docker-compose.yml --profile all up -d

# Start the FTP/FTPS server only
docker compose -f tests/docker/docker-compose.yml --profile ftp up -d --wait ftp-server

# Stop all
docker compose -f tests/docker/docker-compose.yml down
```

> **Parallel checkouts.** Container/network names and published ports are
> parameterised so several checkouts can run these containers at once. A bare
> `docker compose up` (no env) uses the historical names (`termihub-ssh-password`,
> …) and ports (`2201`, `2301`, `8080`, …). Set `TERMIHUB_TEST_PROJECT` and the
> `TERMIHUB_TEST_*_PORT` vars (the test scripts export them from `dev.local.json`
> via `scripts/internal/dev-local-env.sh`) to namespace and offset them — then the
> `docker exec` / `ssh` examples below target `<project>-…` containers. See
> [`docs/testing/parallel-isolation.md`](../../docs/testing/parallel-isolation.md) → _Parallel test isolation_.

## Podman

The test infrastructure supports Podman as a drop-in replacement for Docker:

```bash
# Auto-detection: the test scripts detect Podman when Docker is not available
./scripts/test-system.sh

# Force Podman explicitly
CONTAINER_CMD=podman ./scripts/test-system.sh

# Or run compose commands directly with Podman
podman compose -f tests/docker/docker-compose.yml up -d
```

## Containers

### SSH Containers

| Container              | Port     | Auth                        | Purpose                                                                                         |
| ---------------------- | -------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| `ssh-password`         | 2201     | `testuser`/`testpass`       | Standard password auth (OpenSSH latest)                                                         |
| `ssh-sudo`             | 2212     | `testuser`/`testpass`       | Password-required sudoer + root-owned target (#1494); German-locale `deuser`/`denosudo` (#4437) |
| `ssh-nosudo`           | 2213     | `testuser`/`testpass`       | No `sudo` installed + root-owned target (#1494)                                                 |
| `ssh-sftp-only`        | 2215     | `testuser`/`testpass`       | SFTP-only (`ForceCommand internal-sftp`, no exec)                                               |
| `ssh-legacy`           | 2202     | password + keys             | Legacy OpenSSH 7.x compatibility                                                                |
| `ssh-keys`             | 2203     | key only                    | All key types (RSA, Ed25519, ECDSA)                                                             |
| `ssh-mfa`              | 2216     | password/key + OTP `424242` | Two-factor partial success → keyboard-interactive (#3384)                                       |
| `ssh-jumphost-bastion` | 2204     | key only                    | ProxyJump bastion (2-hop chain entry)                                                           |
| `ssh-jumphost-target`  | internal | key only                    | ProxyJump target (reachable only via bastion)                                                   |
| `ssh-restricted`       | 2205     | `testuser`/`testpass`       | Restricted shell (rbash)                                                                        |
| `ssh-banner`           | 2206     | `testuser`/`testpass`       | Pre-auth banner + MOTD                                                                          |
| `ssh-tunnel-target`    | 2207     | password + keys             | Internal HTTP/echo servers for tunnel testing                                                   |
| `ssh-x11`              | 2208     | password + keys             | X11 forwarding (xterm/xclock/xeyes) + Xvfb render-check                                         |

### Other Protocols

| Container       | Port | Purpose                           |
| --------------- | ---- | --------------------------------- |
| `telnet-server` | 2301 | Telnet with `testuser`/`testpass` |

### Profile Containers

| Container                     | Port        | Profile  | Purpose                                                     |
| ----------------------------- | ----------- | -------- | ----------------------------------------------------------- |
| `network-fault-proxy`         | 2209        | `fault`  | tc/netem network fault injection                            |
| `sftp-stress`                 | 2210        | `stress` | Pre-populated SFTP stress test data                         |
| `ftp-server`                  | 2401 / 2402 | `ftp`    | External FTP/FTPS server + seeded `/pub` tree               |
| `vnc-server`                  | 2501        | `vnc`    | x11vnc + Xvfb, static four-quadrant pattern                 |
| `rdp-server`                  | 2601 / 2602 | `rdp`    | xrdp (TLS) + FreeRDP shadow server (NLA)                    |
| `remote-agent`                | 2211        | `agent`  | Deployed `termihub-agent` (password/key)                    |
| `remote-agent-pending-update` | 2214        | `agent`  | Same agent, armed with a pending update (#1520)             |
| `remote-agent-kbdint`         | 2217        | `agent`  | Same agent behind a keyboard-interactive-only sshd (#4005)  |
| `remote-agent-update-swap`    | 2218        | `agent`  | Same agent, armed with a real signed update to swap (#4083) |

## Networks

- **test-net** — Main bridge network connecting all containers
- **jumphost-net** — Internal-only network for jump host testing (bastion bridges both)

## SSH Test Keys

All test SSH keys are in `tests/fixtures/ssh-keys/`. See [the keys README](../fixtures/ssh-keys/README.md) for details.

## Network Fault Injection

```bash
# Start with fault profile
docker compose --profile fault up -d

# Apply faults via docker exec
docker exec termihub-network-fault apply-latency 500ms
docker exec termihub-network-fault apply-loss 10%
docker exec termihub-network-fault apply-throttle 1mbit
docker exec termihub-network-fault apply-jitter 200ms 50ms
docker exec termihub-network-fault apply-disconnect
docker exec termihub-network-fault reset-faults
```

## Jump Host Testing

The jump host chain: Client -> Bastion (port 2204) -> Target (internal only)

```bash
# Test ProxyJump via SSH directly
ssh -o ProxyJump=testuser@localhost:2204 testuser@termihub-ssh-target -i tests/fixtures/ssh-keys/ed25519

# Verify you reached the target
cat /home/testuser/marker.txt  # Should print: JUMPHOST_TARGET_REACHED
```

## X11 forwarding

The `ssh-x11` container (host port `2208`) enables SSH X11 forwarding and ships
`xeyes` / `xclock` / `xdpyinfo` plus two helper scripts for verifying the
forwarded-GUI path. It backs the X-server provisioning epic (#1047); see
[`docs/testing/manual.md`](../../docs/testing/manual.md) → _X11 / GUI forwarding_ for the full
cross-platform manual matrix. The integration-fixtures workflow runs
`render-check.sh` over a termiHub SSH session
(`crates/core/tests/ssh_x11.rs::x11_fixture_render_check_maps_a_window`), and runs
the fixture's `xdpyinfo` over `x11-req` into a private host Xvfb
(`crates/core/tests/ssh_x11_req.rs`, #5584).

```bash
# Headless render check — proves a GUI client renders to an X server with NO
# host X server (in-container Xvfb). Automatable anywhere Docker runs.
docker compose -f tests/docker/docker-compose.yml exec ssh-x11 render-check.sh
# Prints RENDER_CHECK_OK on success.

# Forwarded-session assertion — run inside a real forwarded session. DISPLAY
# must be set and reachable. Needs a local X server on the client side (an
# Xvfb :0 on Linux CI, or XQuartz on macOS).
ssh -X -p 2208 testuser@localhost /usr/local/bin/test-x11.sh
# Prints X11_FORWARDING_OK on success.
```

The render check is a genuine in-container capability check; it is **not** a
stand-in for the end-to-end forward into the operator's real display, which
remains a manual step (no host X server can be faked in the harness).

## Traceroute chain (profile: `traceroute`)

Three containers from one image (`traceroute-hop/`) put two routers between
the Docker host and a target, so a traceroute from the host has three fixed
hops (#4964, MT-NET-16): router1 `<A>.2`, router2 `<B>.3`, then the target
`<A>.200`. router1 answers the host's ARP for the target (proxy ARP), so the
host needs no route and no privilege; the topology is documented in
`traceroute-hop/entrypoint.sh`. The networks are `10.231.x.0/24`, offset per
checkout (`TERMIHUB_TEST_TRACE_NET_A/B/C`). Linux hosts only — a Docker
Desktop / Podman machine keeps the bridge inside its VM.

```bash
docker compose -f tests/docker/docker-compose.yml --profile traceroute up -d --build
traceroute -n 10.231.0.200   # dev0 / CI: 10.231.0.2, 10.231.1.3, 10.231.0.200
```

## FTP server (profile: `ftp`)

The `ftp-server` container (`ftp-server/`) runs an **independent external FTP
server (ProFTPD)** — deliberately **not** termiHub's embedded `libunftp` server,
so the FTP backend sub-issues (#1334 / #1335 / #1336 / #1339) validate real
interop. One container serves three endpoints over a single seeded `/srv/ftp`
tree:

| Endpoint      | Host port | Container | Auth                                          |
| ------------- | --------- | --------- | --------------------------------------------- |
| plain FTP     | `2401`    | `21`      | `anonymous` (read-only) + `ftpuser`/`ftppass` |
| explicit FTPS | `2401`    | `21`      | AUTH TLS (STARTTLS) on the same listener      |
| implicit FTPS | `2402`    | `990`     | TLS from the first byte                       |

> **Why ProFTPD, not vsftpd?** vsftpd 3.0.5 on Ubuntu 24.04 segfaults on any TLS
> data connection (an OpenSSL-3 incompatibility), which is fatal for the FTPS
> endpoints. ProFTPD (with `proftpd-mod-crypto`) handles all three modes
> reliably in a container.

### Logins

- **Anonymous** — user `anonymous` (any password); **read-only** browse of the
  whole tree. Writes are denied.
- **`ftpuser` / `ftppass`** — a local account chrooted to the same tree; may
  **read everything and upload into `/uploads`**.
- **`ftpslow` / `ftppass`** — same rights as `ftpuser`, but `RETR`/`STOR` are
  throttled to 256 KiB/s (`TransferRate`), so the transfer-queue fault tests can
  act mid-transfer (#4006).

### TLS certificate

FTPS presents a leaf for `127.0.0.1` / `localhost` signed by a committed,
test-only CA in [`ftp-server/certs/`](ftp-server/certs/) (regenerate with
`certs/gen-certs.sh`). The shipping client trusts only the Mozilla roots; the
FTPS integration test trusts `certs/ca.crt` through the test-only
`ftp-test-support` feature of `termihub-core`, which adds a root and never
skips verification.

### Seeded tree (`/srv/ftp`)

Generated deterministically at build time by `ftp-server/generate-test-data.sh`
(fixed sizes **and** fixed content, so `SIZE` and checksums are reproducible).
`/pub` holds **3 folders and 14 files**:

```text
/pub/readme.txt              61 bytes
/pub/welcome.txt             65 bytes
/pub/docs/guide.txt          52 bytes
/pub/docs/manual.txt         54 bytes
/pub/docs/changelog.txt      44 bytes
/pub/docs/faq.txt            51 bytes
/pub/images/logo.bin       2 048 bytes
/pub/images/banner.bin     4 096 bytes
/pub/data/dataset-1k.bin   1 024 bytes
/pub/data/dataset-8k.bin   8 192 bytes
/pub/data/dataset-64k.bin 65 536 bytes
/pub/data/dataset-1m.bin  1 048 576 bytes
/pub/data/empty.bin            0 bytes
/pub/data/single-byte.bin      1 byte
/uploads/                  (writable landing zone for STOR tests)
/links/readme-link.txt  -> ../pub/readme.txt   (file symlink)
/links/docs-link        -> ../pub/docs         (directory symlink)
/links/broken-link      -> ../pub/missing.txt  (dangling symlink)
```

The symlinks sit outside `/pub` so its counts stay fixed, and use relative
targets so they resolve inside the chroot. ProFTPD's MLSD reports them as
`type=OS.unix=symlink` and omits the dangling one.

### Passive ports

FTP passive data connections are advertised as the **same** port number the host
publishes, so the whole passive range is mapped **1:1** (host port == container
port). Two ranges are used — `30000-30049` (plain/explicit) and `30050-30069`
(implicit) — and both the port and the range are offset per checkout, identically
by `scripts/internal/dev-local-env.sh` and the Python harness's
`dev_local.compose_env()` (`TERMIHUB_TEST_FTP_PORT`,
`TERMIHUB_TEST_FTPS_IMPLICIT_PORT`, `TERMIHUB_TEST_FTP_PASV_MIN/MAX`,
`TERMIHUB_TEST_FTPS_IMPLICIT_PASV_MIN/MAX`). The container templates ProFTPD's
`PassivePorts` from those same values at start-up.

The plain/explicit range is 50 ports wide because the FTP suites open several
data connections at once, and a port stays unavailable for a while after its
transfer ends. With 10 ports ProFTPD sometimes found none free and answered
`425 EPSV: Address already in use` (#6232).

### Verifying the fixture

```bash
# Bring it up (waits for the healthcheck on port 21)
docker compose -f tests/docker/docker-compose.yml --profile ftp up -d --wait ftp-server

# Backend-independent smoke test: lists /pub over plain, explicit + implicit
# FTPS and checks a known-size download. Honours the same port env vars.
bash tests/docker/ftp-server/smoke-test.sh

# Or by hand with curl (--cacert trusts the test CA):
CA=tests/docker/ftp-server/certs/ca.crt
curl ftp://anonymous:test@127.0.0.1:2401/pub/                          # plain, anonymous
curl --cacert $CA --ssl-reqd ftp://ftpuser:ftppass@127.0.0.1:2401/pub/ # explicit FTPS
curl --cacert $CA ftps://ftpuser:ftppass@127.0.0.1:2402/pub/           # implicit FTPS
```

The app-level Rust integration tests for the FTP backend live in `crates/core/tests/`,
gated behind the `ftp` feature and skipping cleanly when the fixture is not up:

- [`ftp_file_browser.rs`](../../crates/core/tests/ftp_file_browser.rs) — listing, CRUD,
  and symlink list/follow under `/links`.
- [`ftp_transfer.rs`](../../crates/core/tests/ftp_transfer.rs) — byte-exact
  up/download, `REST` kill/resume and concurrent transfers. The upload-resume
  path relies on `AllowStoreRestart on` in
  [`ftp-server/proftpd.conf.tmpl`](ftp-server/proftpd.conf.tmpl).
- [`ftp_transfer_faults.rs`](../../crates/core/tests/ftp_transfer_faults.rs) — the
  transfer queue under faults: a killed session retries and resumes, a stopped
  container exhausts the retries, cancel removes the partial. It kills sessions
  and stops/starts the container, restoring it on exit.
- [`ftps_handshake.rs`](../../crates/core/tests/ftps_handshake.rs) — explicit and
  implicit FTPS against the test CA (`ftp-test-support` feature).

Run them directly against the fixture with:

```bash
docker compose -f tests/docker/docker-compose.yml --profile ftp up -d --wait ftp-server
cargo test -p termihub-core --features ftp --test ftp_file_browser -- --nocapture
cargo test -p termihub-core --features ftp --test ftp_transfer -- --nocapture
cargo test -p termihub-core --features ftp --test ftp_transfer_faults -- --nocapture
cargo test -p termihub-core --features ftp-test-support --test ftps_handshake
```

Or via the orchestration scripts, which start the `ftp` profile and run the
suite alongside the other Docker integration tests:

```bash
./scripts/test-system.sh         --with-ftp    # or --with-all
./scripts/test-system-windows.sh --with-ftp
```

## VNC server (profile: `vnc`)

A headless VNC (RFB) server — `x11vnc` attached to an `Xvfb :0` — serving a
**static** four-quadrant test pattern (top-left RED, top-right GREEN,
bottom-left BLUE, bottom-right WHITE) at 1024×768 over classic RFB **VncAuth**.

| Setting  | Value                                            |
| -------- | ------------------------------------------------ |
| Port     | `2501` (host) → `5900` (container)               |
| Password | `testpass` (VncAuth; VNC caps passwords at 8)    |
| Pattern  | four solid-colour quadrants, baked at build time |

The solid quadrants decode to exact RGBA under every encoding, so the
integration test can assert the decoded framebuffer pixel-for-pixel. The pattern
is painted **after** `x11vnc` connects (see `entrypoint.sh`): on a bare Xvfb with
no window manager, a `feh` root-paint by the sole client does not survive that
client exiting, so `x11vnc` is started first to hold the painted root.

### Verifying the fixture

```bash
# Bring it up (named explicitly, so the vnc profile need not be enabled)
docker compose -f tests/docker/docker-compose.yml up -d vnc-server

# Drive the vnc backend against it (connect + auth, decode, input/clipboard)
cargo test -p termihub-core --features vnc --test vnc -- --nocapture
```

The app-level Rust integration test lives at
[`crates/core/tests/vnc.rs`](../../crates/core/tests/vnc.rs) — gated behind the `vnc` feature
and skipping cleanly when the fixture is not up (`require_docker!`). Because
per-PR CI runs `-m "not integration"` and never brings up Docker, this live
negotiate → authenticate → decode path is only exercised by a **local** run.

The same two fixtures back the UI suite
[`tests/system/tests/test_vnc.py`](../system/tests/test_vnc.py), which
drives a VNC session through the real app: canvas pixels, resize, dynamic
resolution against `vnc-vencrypt-server`, and a disconnect/reconnect made by
stopping and starting the `vnc-server` container. Its session fixtures bring the
services up by name, so the nightly integration lane needs no `--profile vnc`.
It restarts `vnc-vencrypt-server` afterwards to undo its desktop resize.

## RDP server (profile: `rdp`)

Two RDP servers in one container, both for user `testuser` / `testpass`:

| Setting  | xrdp                                            | FreeRDP shadow server                  |
| -------- | ----------------------------------------------- | -------------------------------------- |
| Port     | `2601` (host) → `3389`                          | `2602` (host) → `3390`                 |
| Security | TLS (xrdp has no NLA); PAM logon                | NLA/CredSSP against `/etc/winpr/SAM`   |
| Desktop  | per-user Xorg session, root solid pure RED      | shared `Xvfb :1`, 1024×768, solid BLUE |
| Extras   | Display Control resize, CLIPRDR `ping:`→`pong:` | —                                      |

xrdp runs with `autorun=Xorg` + `require_credentials=true`
([`rdp-server/xrdp.ini`](rdp-server/xrdp.ini)): the client's credentials log
straight into the session, and a wrong password closes the connection instead
of falling back to xrdp's login window. The session script
([`rdp-server/startwm.sh`](rdp-server/startwm.sh)) paints the root and runs a
clipboard echo loop — copying `ping:<x>` into the session makes it reply
`pong:<x>`, a text round trip through the real server in both directions.

xrdp's chansrv mounts redirected drives (RDPDR) and files the client offers on
its clipboard (CLIPRDR serve) under `~testuser/thinclient_drives` through FUSE
(#4086). The image installs `fuse3` (the setuid `fusermount` Debian's
libfuse2-linked chansrv calls), and the compose service passes `/dev/fuse`,
`CAP_SYS_ADMIN` and `apparmor:unconfined` (docker-default denies `mount(2)`).
The mount is private to `testuser`, so probe it as that user, e.g.
`docker exec -u testuser termihub-rdp ls ~testuser/thinclient_drives` while a
session with drive redirection is connected.

### Verifying the fixture

```bash
# Build the sidecar the rdp backend spawns (workspace-excluded crate)
./scripts/build-rdp-sidecar.sh

# Bring the fixture up and drive the rdp backend against it
docker compose -f tests/docker/docker-compose.yml --profile rdp up -d --wait rdp-server
cargo test -p termihub-core --features rdp-sidecar --test rdp -- --test-threads=1
```

The suite ([`crates/core/tests/rdp.rs`](../../crates/core/tests/rdp.rs)) finds the helper via
`$TERMIHUB_RDP_HELPER` or `crates/rdp-sidecar/target/{debug,release}/`, and skips when
the fixture or the helper is missing (hard-fails under `TERMIHUB_REQUIRE_DOCKER=1`).

## polkit (Linux OS re-auth verifier)

`polkit/` is not a Compose service: `polkit/run.sh` builds the
`termihub-polkit-probe` workspace member for Linux, builds a Debian image with a
system bus + `polkitd` + `pkttyagent`, and runs `polkit/scenarios.sh` in it
against the shipped `com.termihub.app.policy` (#3553). See
[`docs/testing/native-lanes.md`](../../docs/testing/native-lanes.md) → _Linux polkit D-Bus path_.

## Requirements

- Docker Engine 20.10+ with BuildKit
- Docker Compose v2.17+ (for `additional_contexts` support)
