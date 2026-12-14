# Parallel test isolation

Several checkouts of termiHub can run **all** of their test environments at the
same time on one machine — the full Docker container set, the Python bridge
harness, the Rust integration tests, the serial fixtures, and the E2E driver —
without any cross-checkout side effects. Every shared host resource (container
names, published ports, Docker networks, the `tauri-driver` port, the virtual
serial device paths) is derived from a single per-checkout config file so two
checkouts never contend for the same resource.

## Disk cost per checkout

Ports and container names are isolated, but **disk is shared** — it is what
actually caps how many checkouts fit on one machine. Each checkout carries its
own `target/`, and nothing is shared between them. Measured on macOS
(aarch64, rustc 1.93) with the workspace `[profile.dev] debug = 0` set in the
root `Cargo.toml`:

| Checkout state                                   | `target/debug` |
| ------------------------------------------------ | -------------- |
| Cold (never built)                               | 0              |
| After `cargo build --workspace` (or `setup.sh`)  | **3.3 GB**     |
| After the test binaries are built (`cargo test`) | **5.0 GB**     |

So budget **~5 GB per checkout** — a primed-but-untested checkout starts at
3.3 GB and grows toward 5 GB as soon as its suites run. Five parallel checkouts
need ~25 GB of free disk, ten need ~50 GB.

> Without the `[profile.dev]` setting these were **6.7 GB / 9.4 GB** — Cargo's
> default `debug = true` emits full DWARF for every crate in the dependency
> graph ([#1537](https://github.com/armaxri/termiHub/issues/1537)).
>
> `debug = 0` is a deliberate trade: dev/test builds emit **no debug info**, so
> a panic backtrace names its frames but gives **no file/line for them**. The
> panic site itself is still reported with file and line — that comes from
> `#[track_caller]`, not from debug info — so a failing test still points at
> where it blew up. If you need full backtraces or a step-debugger for a
> session, build with `RUSTFLAGS="-C debuginfo=2"` (or `=1` for file/line
> only); the disk cost above then reverts for that checkout.

Two things worth knowing before provisioning N checkouts:

- **A cold checkout pulls its whole `target/` the first time anything builds
  it** — including the first time a test run builds it. Several cold checkouts
  can therefore exhaust the disk mid-run and fail builds in **every** checkout
  at once, including ones that were already working. If builds start failing
  across unrelated checkouts, check free space before reading any diff.
- **Reclaim with `cargo clean`** in an idle checkout (at the cost of a full
  rebuild). Never `git clean -xfd` — `dev.local.json` is gitignored, so that
  would delete this checkout's isolation config (see below).

## Setup

Each checkout owns a gitignored `dev.local.json`. Create it from the committed
template and edit the values:

```bash
cp default.dev.local.json dev.local.json
```

| Key                | Default    | Purpose                                                                                                                                                       |
| ------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dev_port`         | `1420`     | Vite dev-server port (HMR uses `dev_port + 1`). Honoured by `./scripts/dev.sh` **and** by a bare `pnpm tauri dev`.                                            |
| `dev_agent_port`   | `2222`     | Local `sshd` port `./scripts/dev.sh` starts for the dev agent (Unix only). **Only `dev.sh` starts it** — `pnpm tauri dev` does not.                           |
| `dev_name`         | —          | Label for the dev-agent connection entry in the termiHub sidebar (optional).                                                                                  |
| `compose_project`  | `termihub` | Docker Compose project name for the test containers. Namespaces every **container, network and volume**, so parallel checkouts never share a container.       |
| `test_port_offset` | `0`        | Integer added to **every** published / looked-up test infrastructure port. Keep it a multiple of `1000` and unique per checkout so port ranges never overlap. |

Every key is optional. An **omitted** key (or no `dev.local.json` at all) falls
back to the default above — which reproduces the historical single-checkout
behaviour exactly (project `termihub`, ports `2201…`, etc.), so CI and a lone
checkout need no config.

## Recommended per-checkout values

Give each parallel checkout a distinct row:

| Checkout | `dev_port` | `dev_agent_port` | `compose_project` | `test_port_offset` |
| -------- | ---------- | ---------------- | ----------------- | ------------------ |
| dev0     | `1420`     | `2222`           | `termihub-test-0` | `0`                |
| dev1     | `1430`     | `2232`           | `termihub-test-1` | `1000`             |
| dev2     | `1440`     | `2242`           | `termihub-test-2` | `2000`             |
| dev3     | `1450`     | `2252`           | `termihub-test-3` | `3000`             |

Note the different step per key: `test_port_offset` jumps by **1000** (it is
added to _every_ base test port; the scheme is collision-free **not** because
`1000` exceeds the `2201…8080` base-port span — it does not — but because no two
base ports differ by an exact multiple of `1000`, so no checkout's offset port
ever lands on another checkout's. Keep that invariant in mind when adding a base
port); `dev_port` and
`dev_agent_port` step by **10** (`dev_port` reserves `dev_port + 1` for Vite HMR);
and `compose_project` just increments its numeric suffix (a name, not a port
range). With offset `1000` the SSH containers move to `3201…3211`, telnet to
`3301`, and the network-tools HTTP target to `9080`; offset `2000` moves them to
`4201…`, `4301`, `10080`; offset `3000` to `5201…`, `5301`, `11080`.

Rather than hand-editing values, copy a ready-made row from the committed
examples — one fully-filled, non-colliding file per checkout:

```bash
cp examples/dev0.dev.local.json dev.local.json   # or dev1 / dev2 / dev3
```

## Running the app in a parallel checkout

Both launch paths honour this checkout's `dev_port`, so neither one collides
with checkout 0's dev server:

```bash
./scripts/dev.sh     # preferred
pnpm tauri dev       # same dev port, but no dev agent
```

Prefer **`./scripts/dev.sh`**. It is the only one that also starts this
checkout's `dev_agent_port` `sshd` and registers the dev-agent connection, frees
a stale `dev_port`, and takes a one-off port override (`./scripts/dev.sh 1499`).

`pnpm tauri dev` is isolated by construction rather than by convention
([#1588](https://github.com/armaxri/termiHub/issues/1588)): it routes through
`scripts/internal/tauri.mjs`, which resolves `dev_port` and merges a matching
`build.devUrl` over the static `http://localhost:1420` in `tauri.conf.json`.
Both halves have to agree — Vite binds the port, Tauri loads the URL — so the
wrapper and `vite.config.ts` read the same resolver. Before that, `pnpm tauri dev`
bound **1420 in every checkout**, silently squatting on checkout 0's dev server;
it only ever failed loudly when something already held the port.

## What is isolated, and how

`dev.local.json` resolves into a canonical set of environment variables that
every entry point honours. The resolver lives in three mirrored forms:

- **Shell:** `scripts/internal/dev-local-env.sh` — sourced by `test.sh`,
  `test-system*.sh`, and the E2E runner; exports `COMPOSE_PROJECT_NAME`,
  `TERMIHUB_TEST_PORT_OFFSET`, the per-service `TERMIHUB_TEST_*_PORT` values, the
  serial device paths, and `TERMIHUB_TAURI_DRIVER_PORT`. It is POSIX-sh only, so
  it can be sourced from **bash or zsh** (the macOS default shell) with the same
  result — `source "$(git rev-parse --show-toplevel)/scripts/internal/dev-local-env.sh"`
  from an interactive zsh works. Before #5144 zsh aborted on a bash-only
  `${!var}` with `bad substitution`, leaving every port at dev0's value;
  `scripts/internal/dev-local-env.test.mjs` now sources it under both shells.
- **Python:** `termihub_harness.dev_local` — read by the bridge-harness Docker
  fixtures so the harness publishes/looks up the same offset ports and runs
  `compose` under the same project name.
- **Node:** `scripts/internal/dev-local.mjs` — read by `vite.config.ts` and the
  `pnpm tauri` wrapper to resolve `dev_port`.
- **Rust:** `termihub_core::test_fixtures` (`core/src/test_fixtures.rs`) — read
  by every crate's integration tests (`core/tests/common` includes the file;
  the agent and desktop tests enable the `fixture-test-support` feature), so a
  plain `cargo test` in any checkout targets that checkout's fixture ports and
  containers. Ports and container names come from one resolved value,
  so they cannot disagree.

All four apply the same precedence: an explicit **environment variable** wins,
then the `dev.local.json` key, then the built-in default. So `dev.sh` keeps
overriding via `TERMIHUB_DEV_PORT`, and a checkout with no `dev.local.json` — a
fresh clone, or CI — behaves exactly as it always did. The Python and Rust
resolvers refuse that fallback in a parallel `dev*/termiHub` tree (another
`dev<N>/termiHub` next to this one): there a missing or malformed
`dev.local.json` is an error rather than a silent collision with checkout 0.
Set `TERMIHUB_TEST_PORT_OFFSET` or `TERMIHUB_ALLOW_DEFAULT_DEV_LOCAL=1` to opt
out.

| Resource                         | Base (offset 0)                                                  | Derivation                                                                    |
| -------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Docker container / network names | `termihub-*` / `termihub-*-net`                                  | Prefixed with `compose_project` (`COMPOSE_PROJECT_NAME`).                     |
| SSH / telnet / HTTP host ports   | `2201–2218`, `2301`, `8080`                                      | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| VNC host ports                   | `2501` (VncAuth), `2502` (VeNCrypt), `2503` (VeNCrypt X509Plain) | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| RDP host ports                   | `2601` (xrdp), `2602` (NLA), `2603` (slow-path input)            | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| FTP / FTPS host ports            | `2401`, `2402`, PASV `30000–30069`                               | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| Quick-start (E2E) host ports     | `2230` (SSH), `2323` (telnet)                                    | `base + test_port_offset`, published by `examples/docker/docker-compose.yml`. |
| SSH-tunnel test ports            | `18081–18088`                                                    | `base + test_port_offset`.                                                    |
| Virtual serial device paths      | `/tmp/termihub-serial-{a,b}`                                     | Suffixed with `compose_project`.                                              |
| `tauri-driver` (E2E) port        | `4444`                                                           | `4444 + test_port_offset`.                                                    |

Container and network names come from `TERMIHUB_TEST_PROJECT`, while the compose
_project_ that owns them is whatever `-p` / `COMPOSE_PROJECT_NAME` the bring-up
used. When this checkout's fixed-name fixtures are already up under another
project from the same compose file (a bare `docker compose up` names the project
after the directory, `docker`), the harness adopts that project for its compose
commands instead of failing on "container name … is already in use".
Mixed or foreign-file owners are left alone and compose fails as usual.

The Rust integration tests reach the jump-host target through its **Compose
service-name network alias** (`ssh-jumphost-target`, `ssh-jumphost-bastion`),
which is stable across projects, and the network-fault container is addressed via
`compose exec` under the active project — so namespacing the containers does not
break them.

## OS keychain isolation

Config, logs and the launch socket follow the profile directory; the OS
keychain does not (macOS login Keychain, Windows Credential Manager and the
Linux Secret Service are per user, not per profile). So every keychain name the
app uses is resolved through `credential::keychain_namespace` and is suffixed in
any **debug build** and any **test-instance build** (`--features test-bridge`,
even in release mode):

| Build                                          | Credential service        |
| ---------------------------------------------- | ------------------------- |
| Release (the installed app)                    | `termiHub` (unchanged)    |
| Dev/test build, no instance name               | `termiHub-dev`            |
| `./scripts/dev.sh` in a checkout with dev_name | `termiHub-dev-<dev_name>` |

The same suffix applies to the backup-restore seal keys
(`termiHub-backup-restore`), the biometric-unlock wrapping key
(`termiHub-biometric-unlock`) and the OS-enforced biometric key
(`termiHub-biometric-unlock-v2`). `scripts/dev.sh` / `scripts/dev.cmd` export
`dev.local.json`'s `dev_name` as `TERMIHUB_DEV_NAME`; release builds ignore that
variable. An already-set, non-empty `TERMIHUB_DEV_NAME` in the environment
takes precedence over `dev_name`, so a one-off instance can pick its own
namespace (`TERMIHUB_DEV_NAME=probe ./scripts/dev.sh`). A dev or test instance can therefore choose OS keychain storage or
enable biometric unlock without reading, overwriting or deleting the installed
app's entries, and parallel checkouts do not share entries with each other.

## Verifying isolation

```bash
# Render the compose file with a checkout's project + offset applied:
COMPOSE_PROJECT_NAME=termihub-test-1 TERMIHUB_TEST_SSH_PASSWORD_PORT=3201 \
  docker compose -f tests/docker/docker-compose.yml config | grep -E 'name:|published'

# Bring this checkout's isolated containers up / down (the scripts do this for you):
docker compose -p termihub-test-1 -f tests/docker/docker-compose.yml up -d ssh-password
docker compose -p termihub-test-1 -f tests/docker/docker-compose.yml down
```

## Note: sharing vs. isolating containers

The **Agent Deploy SFTP** test
(`agent_deploy_sftp_upload_round_trips_over_real_ssh`) targets the `ssh-password`
container on `TERMIHUB_TEST_SSH_PASSWORD_PORT` (default `2201`, or `2201 +
test_port_offset` once the resolver is sourced). It self-skips when that port is
unreachable, and every upload uses a UUID-suffixed remote path, so even checkouts
that **share** one container never collide on the remote `/tmp` file. With a
per-checkout `test_port_offset` each checkout instead gets its **own** container,
which is required for the mutating fixtures — e.g. the network-fault tests apply
`tc` qdisc faults to the whole container, so two checkouts must not share it.

> The per-checkout `dev_agent_port` `sshd` that `./scripts/dev.sh` starts is **not**
> used by the agent-deploy test: it is key-auth only (`PasswordAuthentication no`),
> so it is incompatible with the password-auth path the test pins to.

## Pre-run stale-fixture reaper (self-healing from a crash)

A normal run tears its containers down via the run script's `EXIT` trap, but a
crash, a `SIGKILL`, or `--keep-infra` bypasses that trap and leaves this
checkout's containers running — where they pin the Docker VM and cause flaky
failures on the **next** run. Both entry points therefore reap this checkout's
stale fixture containers **before** bring-up, so a normal run self-heals:

- the Python harness (`ComposeFixture.ensure` → `reap_stale_fixtures`, run once
  per pytest process), and
- `scripts/test-system-linux.sh` (just before `compose up`).

The reap is scoped **strictly** to this checkout via the
`com.docker.compose.project=<compose_project>` label, so with up to ten parallel
checkouts it never touches a sibling's containers or any unrelated Docker
workload. The app's own `termihub-<ts>-<pid>` connection containers are **not**
reaped here — they carry no compose label and no per-checkout identifier, so they
cannot be scoped safely (session-SFTP orphans are covered separately by
`test_session_sftp_no_orphan_on_quit.py`).
