#!/usr/bin/env node
// The single source of the Windows and Linux install / first-launch steps and of
// the system requirements for the beta (#7212). The macOS half lives in
// macos-first-launch.mjs.
//
// v0.x has no Windows Authenticode certificate, so a new MSI is usually held by
// the browser's download reputation check ("isn't commonly downloaded") before
// SmartScreen ever shows. On Linux, `dpkg -i` does not install dependencies, the
// AppImage needs FUSE 2 (not installed by default on Ubuntu 22.04+), and the
// binaries need the glibc of the runner they were built on.
//
// The Linux glibc floor is LINUX_GLIBC_FLOOR below, and nowhere else by hand:
// release.yml and dev-build.yml build the Linux legs on ubuntu-22.04 and
// ubuntu-22.04-arm (#7226), whose glibc is 2.35, so the binaries can link
// against at most GLIBC_2.35. The floor is the newest GLIBC_ symbol they
// actually reference, measured with `objdump -T <binary> | grep GLIBC_`.
// Measured 2026-12-09 on the first ubuntu-22.04 Dev Build (#7226,
// dev-develop-latest x64 .deb): termihub, termihub-plugin-runner and
// termihub-rdp-helper all top out at GLIBC_2.34. (The earlier ubuntu-24.04
// build needed GLIBC_2.39.) The release smokes install and launch the packages
// on ubuntu-22.04 and ubuntu-22.04-arm, which proves the floor holds. If the
// Linux build runners change, re-measure and update the constants here,
// then paste `node scripts/internal/install-first-launch.mjs --readme` into
// README.md and fix the CHANGELOG line install-first-launch.test.mjs points at.
//
// Surfaces that carry these steps and must not drift apart:
//   - the release body: release.yml runs this script and appends its output
//     after the macOS note;
//   - the Dev Build release body: dev-build.yml runs this script with
//     --dev-build, after the macOS note (#7327);
//   - docs/installation.md: the Windows install steps between the WINDOWS_README_BEGIN /
//     WINDOWS_README_END markers and the system requirements between the
//     REQUIREMENTS_README_BEGIN / REQUIREMENTS_README_END markers;
//   - CHANGELOG.md: the [0.1.0] Known limitations line on the glibc floor.
// install-first-launch.test.mjs checks all three.
//
// Usage:
//   node scripts/internal/install-first-launch.mjs --version 0.1.0 >> release_notes.md
//   node scripts/internal/install-first-launch.mjs --dev-build # dev-build.yml
//   node scripts/internal/install-first-launch.mjs --readme   # the README blocks

import { isMainModule } from "./is-main-module.mjs";

/** The oldest glibc the Linux release binaries run on. */
export const LINUX_GLIBC_FLOOR = "2.34";

/**
 * The oldest common distributions that ship LINUX_GLIBC_FLOOR or newer and
 * WebKitGTK 4.1. Only list a distribution that has both: RHEL, Rocky and
 * AlmaLinux 9 have glibc 2.34 but only WebKitGTK 4.0 (webkit2gtk3, checked in
 * the Rocky 9 AppStream repo 2026-12-10), and Fedora 35 (glibc 2.34) predates
 * the webkit2gtk4.1 package, so neither is listed.
 */
export const LINUX_SUPPORTED_DISTROS =
  "Ubuntu 22.04, Debian 12, Fedora 36, Raspberry Pi OS (64-bit) Bookworm or newer";

/** Distributions that meet LINUX_GLIBC_FLOOR but do not ship WebKitGTK 4.1. */
export const LINUX_NO_WEBKIT41_DISTROS = "RHEL, Rocky Linux and AlmaLinux 9";

/** Common distributions whose glibc is older than LINUX_GLIBC_FLOOR. */
export const LINUX_TOO_OLD_DISTROS = "Ubuntu 20.04, Debian 11 and Raspberry Pi OS Bullseye";

/** Marker lines that delimit the Windows install steps embedded in docs/installation.md. */
export const WINDOWS_README_BEGIN = "<!-- windows-first-launch:begin -->";
export const WINDOWS_README_END = "<!-- windows-first-launch:end -->";

/** Marker lines that delimit the system requirements embedded in docs/installation.md. */
export const REQUIREMENTS_README_BEGIN = "<!-- system-requirements:begin -->";
export const REQUIREMENTS_README_END = "<!-- system-requirements:end -->";

/** The canonical Windows first-launch steps, as a Markdown list. */
export const WINDOWS_FIRST_LAUNCH_STEPS = [
  "- **Browser download warning:** Edge or Chrome may hold the new, unsigned installer " +
    'back as "not commonly downloaded". In Edge, open **Downloads**, point at the file, ' +
    "click **…** → **Keep** → **Show more** → **Keep anyway**. In Chrome, open the download " +
    "list and choose **Keep** (or **Download unverified file**).",
  '- **SmartScreen:** if Windows shows "Windows protected your PC" when you start the ' +
    "installer, click **More info** → **Run anyway**.",
].join("\n");

/** The canonical system requirements, as a Markdown list. */
export const SYSTEM_REQUIREMENTS = [
  "- **Windows:** Windows 10 version 1809 or later, or Windows 11, on x64. termiHub needs " +
    "the Microsoft Edge WebView2 Runtime, which Windows 11 and current Windows 10 already " +
    "have; if it is missing, the installer downloads it (this needs an internet connection).",
  "- **macOS:** macOS 11 (Big Sur) or later on Apple Silicon. The Intel build declares " +
    "macOS 10.13 as its minimum, but only current macOS releases are tested.",
  `- **Linux:** 64-bit (x64 or ARM64) with glibc ${LINUX_GLIBC_FLOOR} or newer and ` +
    "WebKitGTK 4.1 (the `.deb` and `.rpm` pull it in), for example " +
    `${LINUX_SUPPORTED_DISTROS}. ${LINUX_NO_WEBKIT41_DISTROS} have glibc ` +
    `${LINUX_GLIBC_FLOOR} but no WebKitGTK 4.1, so the \`.rpm\` does not install there. ` +
    `On older systems such as ${LINUX_TOO_OLD_DISTROS} termiHub does not start: the ` +
    `loader reports that \`GLIBC_${LINUX_GLIBC_FLOOR}\` is not found. 32-bit Raspberry Pi ` +
    "OS is not supported. The AppImage also needs FUSE 2 (see the Linux install steps).",
].join("\n");

/**
 * The canonical Linux install steps for the release body.
 *
 * @param {string} version release version for the file names, or a placeholder
 * @returns {string} a Markdown list
 */
export function linuxInstallSteps(version) {
  const file = (platform, ext) => `termiHub-${version}-linux-${platform}${ext}`;
  return [
    "- **Debian package (`.deb`):** install it with apt, not `dpkg -i`, so its dependencies " +
      `(WebKitGTK 4.1) are installed too: \`sudo apt install ./${file("x64", ".deb")}\` ` +
      `(or \`./${file("arm64", ".deb")}\`).`,
    "- **RPM package (`.rpm`):** install it with dnf, which also installs its dependencies: " +
      `\`sudo dnf install ./${file("x64", ".rpm")}\` (or \`./${file("arm64", ".rpm")}\`).`,
    `- **AppImage (x64):** make it executable with \`chmod +x ${file("x64", ".AppImage")}\`, ` +
      `then start it with \`./${file("x64", ".AppImage")}\`. It needs FUSE 2: ` +
      "`sudo apt install libfuse2t64` on Ubuntu 24.04 and newer (`libfuse2` on older " +
      'releases). If it reports "AppImages require FUSE to run" and you cannot install FUSE, ' +
      "start it with `--appimage-extract-and-run`.",
  ].join("\n");
}

/**
 * The block release.yml appends to every release body, after the macOS note.
 *
 * @param {string} version release version for the file names
 * @returns {string} Markdown, ending in a newline.
 */
export function renderReleaseBody(version) {
  return [
    "",
    "### Windows — download and first launch (no Authenticode certificate)",
    "",
    "termiHub is a public beta without a Windows code-signing certificate, so the browser and",
    "Windows warn about the installer once:",
    "",
    WINDOWS_FIRST_LAUNCH_STEPS,
    "",
    "### Linux — installing",
    "",
    linuxInstallSteps(version),
    "",
    "### System requirements",
    "",
    SYSTEM_REQUIREMENTS,
    "",
  ].join("\n");
}

/** The version part of a Dev Build file name: `termiHub-dev-linux-x64.deb`. */
export const DEV_BUILD_VERSION = "dev";

/**
 * The note dev-build.yml puts in every Dev Build release body, after the macOS
 * note: a Markdown blockquote with the "Dev Build" framing around the same
 * canonical Windows and Linux steps, with the Dev Build file names (#7327).
 *
 * @returns {string} Markdown, ending in a newline.
 */
export function renderDevBuildNote() {
  const lines = [
    "**Windows — the browser and Windows warn once.** These dev builds have no Windows",
    "code-signing (Authenticode) certificate:",
    "",
    ...WINDOWS_FIRST_LAUNCH_STEPS.split("\n"),
    "",
    "**Linux — installing.** Install the packages with apt or dnf so their dependencies come",
    "along; the AppImage needs FUSE 2:",
    "",
    ...linuxInstallSteps(DEV_BUILD_VERSION).split("\n"),
    "",
    `The Linux builds need glibc ${LINUX_GLIBC_FLOOR} or newer and WebKitGTK 4.1, for example`,
    `${LINUX_SUPPORTED_DISTROS}. On older systems such as`,
    `${LINUX_TOO_OLD_DISTROS} termiHub does not start: the loader reports that`,
    `\`GLIBC_${LINUX_GLIBC_FLOOR}\` is not found.`,
  ];
  return lines.map((line) => (line ? `> ${line}` : ">")).join("\n") + "\n";
}

/**
 * The blocks docs/installation.md embeds between its markers, for pasting after a change.
 *
 * @returns {string} Markdown, ending in a newline.
 */
export function renderReadmeBlocks() {
  return [
    WINDOWS_README_BEGIN,
    WINDOWS_FIRST_LAUNCH_STEPS,
    WINDOWS_README_END,
    "",
    REQUIREMENTS_README_BEGIN,
    SYSTEM_REQUIREMENTS,
    REQUIREMENTS_README_END,
    "",
  ].join("\n");
}

/**
 * Pick the block to print from the CLI arguments.
 *
 * @param {string[]} args process.argv.slice(2)
 * @returns {string} the Markdown to write to stdout
 */
export function renderForArgs(args) {
  let version = "<version>";
  let readme = false;
  let devBuild = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--readme") {
      readme = true;
    } else if (args[i] === "--dev-build") {
      devBuild = true;
    } else if (args[i] === "--version" && i + 1 < args.length && args[i + 1].trim() !== "") {
      version = args[++i];
    } else {
      throw new Error(
        `unexpected argument: ${args[i]} (expected: [--version <v>] | --readme | --dev-build)`
      );
    }
  }
  if (devBuild) {
    return renderDevBuildNote();
  }
  return readme ? renderReadmeBlocks() : renderReleaseBody(version);
}

if (isMainModule(import.meta.url)) {
  try {
    process.stdout.write(renderForArgs(process.argv.slice(2)));
  } catch (err) {
    console.error(`install-first-launch: ${err.message}`);
    process.exit(2);
  }
}
