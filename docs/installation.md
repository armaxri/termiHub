# Installation

Download the latest stable release for your platform from the [latest release page](https://github.com/armaxri/termiHub/releases/latest). Release assets follow the naming pattern `termiHub-<version>-<platform>.<ext>` (for example, `termiHub-0.1.0-macos-arm64.dmg`).

The full [Releases list](https://github.com/armaxri/termiHub/releases) also carries a rolling **Dev Build — not for production use**, built from the development branch after every change. It is meant for testers: it is not a release, and it can be newer than the latest stable release without being better. Install it only to try unreleased changes.

> **Public Beta:** v0.1.0 is termiHub's first public release, published as a Public Beta. Each release is a normal GitHub release, so termiHub's update check tells you about the next one. termiHub has no Apple Developer ID and no Windows Authenticode certificate, so the binaries are not signed by Apple or a Windows certificate authority. macOS Gatekeeper, and on Windows the browser's download check and SmartScreen, will warn once — the per-platform steps below explain how to proceed.

## System requirements

<!-- system-requirements:begin -->

- **Windows:** Windows 10 version 1809 or later, or Windows 11, on x64. termiHub needs the Microsoft Edge WebView2 Runtime, which Windows 11 and current Windows 10 already have; if it is missing, the installer downloads it (this needs an internet connection).
- **macOS:** macOS 11 (Big Sur) or later on Apple Silicon. The Intel build declares macOS 10.13 as its minimum, but only current macOS releases are tested.
- **Linux:** 64-bit (x64 or ARM64) with glibc 2.34 or newer and WebKitGTK 4.1 (the `.deb` and `.rpm` pull it in), for example Ubuntu 22.04, Debian 12, Fedora 36, Raspberry Pi OS (64-bit) Bookworm or newer. RHEL, Rocky Linux and AlmaLinux 9 have glibc 2.34 but no WebKitGTK 4.1, so the `.rpm` does not install there. On older systems such as Ubuntu 20.04, Debian 11 and Raspberry Pi OS Bullseye termiHub does not start: the loader reports that `GLIBC_2.34` is not found. 32-bit Raspberry Pi OS is not supported. The AppImage also needs FUSE 2 (see the Linux install steps).
<!-- system-requirements:end -->

## macOS (Apple Silicon & Intel)

1. Download the `.dmg` for your architecture — `termiHub-0.1.0-macos-arm64.dmg` (Apple Silicon) or `termiHub-0.1.0-macos-x64.dmg` (Intel).
2. Open the DMG and drag **termiHub** into your **Applications** folder.
3. Because the app is not signed with an Apple Developer ID, Gatekeeper blocks the first launch with an "unverified developer" warning. Approve it once, either way:

   <!-- macos-first-launch:begin -->
   - **macOS 15 (Sequoia) and later:** open the app once and dismiss the warning, then open **System Settings → Privacy & Security**, scroll to **Security** and click **Open Anyway**. Confirm with **Open** (and your password if asked).
   - **Any macOS version, from a terminal:** `xattr -dr com.apple.quarantine /Applications/termiHub.app`
   - **macOS 14 (Sonoma) and earlier only:** right-click (or Control-click) the app → **Open** → **Open**.
   <!-- macos-first-launch:end -->

   macOS remembers the approval, so later launches work normally.

4. **Saved passwords and the macOS keychain:** once release builds carry termiHub's own signing identity, passwords termiHub saved in the macOS keychain stay readable after an update; until then, macOS may ask again after an update (see [macOS Signing Identity](contributing.md#macos-signing-identity)). If macOS asks whether termiHub may use a keychain item, choose **Always Allow**. To avoid OS keychain prompts altogether, use the master-password credential store instead (Settings → Passwords).

## Windows x64

1. Download `termiHub-0.1.0-windows-x64.msi`.
2. Because the installer is not signed with a Windows code-signing certificate, the browser and Windows warn about it once:

   <!-- windows-first-launch:begin -->
   - **Browser download warning:** Edge or Chrome may hold the new, unsigned installer back as "not commonly downloaded". In Edge, open **Downloads**, point at the file, click **…** → **Keep** → **Show more** → **Keep anyway**. In Chrome, open the download list and choose **Keep** (or **Download unverified file**).
   - **SmartScreen:** if Windows shows "Windows protected your PC" when you start the installer, click **More info** → **Run anyway**.
   <!-- windows-first-launch:end -->

3. Run the installer and follow the prompts. No Visual C++ Redistributable is
   needed: the runtime is linked into the app.

**Git Bash (optional).** For a Unix shell on Windows (bash with grep, sed, curl, ssh and more), install [Git for Windows](https://git-scm.com/download/win): termiHub finds its Git Bash in every usual install location (the installer, winget, scoop, a per-user install or `PATH`) and offers it as a local shell. termiHub's own features, SSH and SFTP included, do not need it. When no Git Bash is found, the shell choice in the connection editor and **Default shell** in **Settings → General** offer **Git Bash — set up…**, which opens a terminal tab with `winget install --id Git.Git -e` (or links the official installer). Once the install finishes, Git Bash is offered without restarting termiHub.

## Linux x64

Pick the AppImage (portable, no install), the Debian package or the RPM package.

**AppImage** — download `termiHub-0.1.0-linux-x64.AppImage`, then:

```bash
chmod +x termiHub-0.1.0-linux-x64.AppImage
./termiHub-0.1.0-linux-x64.AppImage
```

The AppImage needs FUSE 2, which Ubuntu 22.04 and newer do not install by default. If it stops with "AppImages require FUSE to run", install it with `sudo apt install libfuse2t64` (Ubuntu 24.04 and newer) or `sudo apt install libfuse2` (older releases). Without FUSE, start it with `./termiHub-0.1.0-linux-x64.AppImage --appimage-extract-and-run`.

**Debian package (`.deb`)** — download `termiHub-0.1.0-linux-x64.deb`, then install it with `apt` (not `dpkg -i`, which does not install the dependencies such as WebKitGTK 4.1):

```bash
sudo apt install ./termiHub-0.1.0-linux-x64.deb
```

**RPM package (`.rpm`)** — for Fedora and other dnf-based systems, download `termiHub-0.1.0-linux-x64.rpm`, then install it with `dnf`, which also installs its dependencies:

```bash
sudo dnf install ./termiHub-0.1.0-linux-x64.rpm
```

## Linux ARM64 (Raspberry Pi)

AppImage is not built for ARM64, so use the Debian package or the RPM package.

Use a 64-bit Raspberry Pi OS (Bookworm or newer, see [System requirements](#system-requirements)).

**Debian package (`.deb`)** — download `termiHub-0.1.0-linux-arm64.deb`, then install it with `apt`, which also installs its dependencies:

```bash
sudo apt install ./termiHub-0.1.0-linux-arm64.deb
```

**RPM package (`.rpm`)** — download `termiHub-0.1.0-linux-arm64.rpm`, then:

```bash
sudo dnf install ./termiHub-0.1.0-linux-arm64.rpm
```

## Portable mode

termiHub runs portably from a folder, for example on a USB drive. Put an empty file named `portable.marker`, or a folder named `data`, next to the program (on macOS next to `termiHub.app`, for the Linux AppImage next to the `.AppImage` file). termiHub then keeps its connections, settings, logs and caches in that `data/` folder instead of your user profile, and a status bar badge shows the data path. Portable and installed copies do not share anything and can run side by side.

- **Moving your setup:** **Settings → Advanced → Portable mode** copies the configuration files between a portable `data/` folder and the installed location (**Export to directory** / **Import from directory**).
- **Passwords:** use the master-password credential store (Settings → Passwords) so saved passwords travel with the folder; passwords kept in the system keychain stay on that computer, and termiHub warns about this in a portable copy.
- **Paths:** `{PORTABLE_DIR}` in a path setting, such as an SSH key path (`{PORTABLE_DIR}/data/keys/id_ed25519`), stands for the folder that holds `data/`, so the path still works when the drive gets a different letter or mount point.

## First steps

1. Open a local terminal with **New terminal** in the toolbar, or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\`</kbd> (Windows/Linux) / <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>\`</kbd> (macOS). It uses your detected shell (zsh or bash on macOS and Linux; PowerShell, cmd or Git Bash on Windows).
2. Save a server: click **Connections** in the Activity Bar, then **New** → **New connection**, pick **SSH**, fill in host, username and authentication, and click **Save**. See [SSH configuration](ssh.md) for keys and jump hosts.
3. Double-click the connection to open it. Its files appear in the **File browser**.

See the [user guide](user-guide.md) for everything else.

## Uninstalling

- **Windows:** open **Settings → Apps → Installed apps**, find **termiHub**, then **⋯ → Uninstall**.
- **macOS:** quit termiHub and move **termiHub** from **Applications** to the Trash.
- **Linux `.deb`:** `sudo apt remove termihub`.
- **Linux `.rpm`:** `sudo dnf remove termihub`.
- **Linux AppImage:** delete the `.AppImage` file.

Uninstalling removes the program but keeps your connections, settings and logs, so a reinstall picks up where you left off. To remove those too, delete the folders listed in the privacy notice under [Deleting it all](privacy.md#deleting-it-all) (in portable mode, the `data/` folder next to the program).

## Verifying a download

Every release artifact (installers, agent binaries and SBOMs) carries a GitHub
[build provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations)
proving it was built by this repository's release workflow from the tagged commit. With the
[GitHub CLI](https://cli.github.com/) installed, verify any downloaded file with:

```bash
gh attestation verify termiHub-0.1.0-macos-arm64.dmg --repo armaxri/termiHub
```

Each release also ships CycloneDX software bills of materials (`termiHub-<version>-sbom-*.cdx.json`
for the desktop app, the agent, the RDP sidecar and the frontend) listing every bundled dependency.
The third-party license notices for everything termiHub ships are bundled with the app (**About →
Third-party licenses**) and attached to each release as `termiHub-<version>-THIRD_PARTY_NOTICES.txt`.
See [Verifying release artifacts](contributing.md#verifying-release-artifacts) for details.

## Known limitations (beta)

- **No Developer ID / Authenticode signature** — macOS shows a Gatekeeper prompt (System Settings → Privacy & Security → Open Anyway) and Windows shows a browser download warning (Keep) and a SmartScreen warning (More info → Run anyway); see the per-platform steps above.
- **No silent auto-update** — termiHub never installs an update on its own. Where a release carries the signed in-app updater (Windows MSI, macOS app, Linux AppImage), **Settings → Updates → Download and install** downloads the new version and verifies its signature, and **Restart to update** installs it; other installs (`.deb`/`.rpm`, portable copies) take new versions from the [latest release page](https://github.com/armaxri/termiHub/releases/latest). It does **check for updates** on startup (see the privacy note below).
- **Linux needs a recent glibc** — older distributions such as Ubuntu 20.04 or Debian 11 cannot run the Linux builds; see [System requirements](#system-requirements) for the exact floor.
- **Serial port support** requires platform-specific drivers — see [Serial Port Setup](serial.md).
- **Telnet connections are unencrypted** by protocol design; avoid them over untrusted networks.

> **What phones home:** On startup (and every 24 hours while running) termiHub queries the GitHub Releases API for the latest termiHub release (`api.github.com/repos/armaxri/termiHub/releases/latest`) to notify you of new or security-relevant releases; test builds published as GitHub pre-releases are never offered (develop-branch dev builds instead query the rolling `dev-develop-latest` pre-release on the same API, to tell you when a newer develop build exists). That is the only network call termiHub makes on its own (the plugin index is fetched, by default from `raw.githubusercontent.com/armaxri/termiHub`, only when you click **Settings → Plugins → Add a plugin → Browse…**; if you turn on Settings → Plugins → **Check for plugin updates automatically**, which is off by default, termiHub also checks, once a day, the update URL of each installed plugin that publishes one and the plugin index) — there is no telemetry, analytics or crash reporting. If termiHub crashes, a redacted crash report is kept **only on your computer**; you can view it or export a diagnostics bundle yourself (Settings menu → **Export diagnostics…**), and nothing leaves the machine unless you share that file. It never installs anything automatically: it notifies you, downloads an update from the termiHub GitHub releases only when you click **Download and install**, and can open the Releases page in your browser. Disable the check by turning off **Settings → Updates → Check for updates automatically**. Every connection termiHub makes and everything it stores is listed in the [privacy notice](privacy.md).

Prefer to build it yourself? See [Development setup](contributing.md#development-setup).
