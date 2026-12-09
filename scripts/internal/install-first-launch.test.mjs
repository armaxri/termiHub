// Guards the Windows/Linux install steps and the system requirements against drift
// between the release body, README.md and CHANGELOG.md (#7212).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  LINUX_GLIBC_FLOOR,
  REQUIREMENTS_README_BEGIN,
  REQUIREMENTS_README_END,
  SYSTEM_REQUIREMENTS,
  WINDOWS_FIRST_LAUNCH_STEPS,
  WINDOWS_README_BEGIN,
  WINDOWS_README_END,
  linuxInstallSteps,
  renderForArgs,
  renderReadmeBlocks,
  renderReleaseBody,
} from "./install-first-launch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoFile = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

const readme = repoFile("README.md");
const releaseYml = repoFile(".github/workflows/release.yml");
const changelog = repoFile("CHANGELOG.md");

/** Strip per-line indentation so a block nested in a Markdown list compares equal. */
const dedent = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();

/** The text README.md embeds between a begin/end marker pair. */
function readmeBlock(begin, end) {
  const from = readme.indexOf(begin);
  const to = readme.indexOf(end);
  expect(from, `README.md is missing ${begin}`).toBeGreaterThan(-1);
  expect(to, `README.md is missing ${end}`).toBeGreaterThan(from);
  return readme.slice(from + begin.length, to);
}

/** README.md's "## Installation" section, up to the next level-2 heading. */
function readmeInstallation() {
  const from = readme.indexOf("\n## Installation\n");
  expect(from).toBeGreaterThan(-1);
  const to = readme.indexOf("\n## ", from + 1);
  return readme.slice(from, to);
}

describe("canonical steps", () => {
  it("cover the browser download warning before SmartScreen on Windows", () => {
    const [download, smartscreen] = WINDOWS_FIRST_LAUNCH_STEPS.split("\n");
    expect(download).toMatch(/Browser download warning/);
    expect(download).toContain("Keep anyway");
    expect(smartscreen).toMatch(/SmartScreen/);
    expect(smartscreen).toContain("**More info** → **Run anyway**");
  });

  it("install the .deb with apt so dependencies resolve, never dpkg -i", () => {
    const steps = linuxInstallSteps("1.2.3");
    expect(steps).toContain("`sudo apt install ./termiHub-1.2.3-linux-x64.deb`");
    expect(steps).toContain("`sudo dnf install ./termiHub-1.2.3-linux-x64.rpm`");
    expect(steps).toContain("`./termiHub-1.2.3-linux-arm64.rpm`");
    expect(steps).not.toMatch(/sudo dpkg -i/);
  });

  it("make the AppImage executable and name the FUSE 2 packages", () => {
    const steps = linuxInstallSteps("1.2.3");
    expect(steps).toContain("`chmod +x termiHub-1.2.3-linux-x64.AppImage`");
    expect(steps).toContain("libfuse2t64");
    expect(steps).toContain("`libfuse2`");
    expect(steps).toContain("--appimage-extract-and-run");
  });

  it("state the Linux glibc floor, WebView2 and the macOS minimum", () => {
    expect(SYSTEM_REQUIREMENTS).toContain(`glibc ${LINUX_GLIBC_FLOOR} or newer`);
    expect(SYSTEM_REQUIREMENTS).toContain(`GLIBC_${LINUX_GLIBC_FLOOR}`);
    expect(SYSTEM_REQUIREMENTS).toContain("WebView2");
    expect(SYSTEM_REQUIREMENTS).toMatch(/macOS 11/);
  });
});

describe("release body (release.yml)", () => {
  it("is appended from the single-source script with the release version", () => {
    expect(releaseYml).toContain(
      'node scripts/internal/install-first-launch.mjs --version "$VERSION" >> release_notes.md'
    );
  });

  it("follows the macOS note", () => {
    const macos = releaseYml.indexOf("node scripts/internal/macos-first-launch.mjs >>");
    const rest = releaseYml.indexOf("node scripts/internal/install-first-launch.mjs");
    expect(macos).toBeGreaterThan(-1);
    expect(rest).toBeGreaterThan(macos);
  });

  it("carries the Windows steps, the Linux steps and the requirements", () => {
    const body = renderReleaseBody("1.2.3");
    expect(body).toContain(WINDOWS_FIRST_LAUNCH_STEPS);
    expect(body).toContain(linuxInstallSteps("1.2.3"));
    expect(body).toContain(SYSTEM_REQUIREMENTS);
    expect(body.endsWith("\n")).toBe(true);
  });
});

describe("README.md", () => {
  it("embeds exactly the canonical Windows steps", () => {
    expect(dedent(readmeBlock(WINDOWS_README_BEGIN, WINDOWS_README_END))).toBe(
      dedent(WINDOWS_FIRST_LAUNCH_STEPS)
    );
  });

  it("embeds exactly the canonical system requirements", () => {
    // Paste `node scripts/internal/install-first-launch.mjs --readme` after a change.
    expect(dedent(readmeBlock(REQUIREMENTS_README_BEGIN, REQUIREMENTS_README_END))).toBe(
      dedent(SYSTEM_REQUIREMENTS)
    );
  });

  it("installs packages with apt/dnf, not dpkg -i, and covers FUSE and uninstalling", () => {
    const install = readmeInstallation();
    expect(install).not.toMatch(/^\s*sudo dpkg -i/m);
    expect(install).toContain("sudo apt install ./termiHub-0.1.0-linux-x64.deb");
    expect(install).toContain("sudo apt install ./termiHub-0.1.0-linux-arm64.deb");
    expect(install).toContain("sudo dnf install ./termiHub-0.1.0-linux-x64.rpm");
    expect(install).toContain("sudo dnf install ./termiHub-0.1.0-linux-arm64.rpm");
    expect(install).toContain("libfuse2t64");
    expect(install).toContain("--appimage-extract-and-run");
    expect(install).toMatch(/^### Uninstalling$/m);
    expect(install).toContain("docs/privacy.md#deleting-it-all");
  });
});

describe("CHANGELOG.md", () => {
  it("names the current glibc floor under [0.1.0] Known limitations", () => {
    const release = changelog.slice(changelog.indexOf("## [0.1.0]"));
    const limits = release.slice(release.indexOf("### Known limitations"));
    expect(limits.slice(0, limits.indexOf("\n### ", 1))).toContain(`glibc ${LINUX_GLIBC_FLOOR}`);
  });
});

describe("CLI", () => {
  it("selects the block from the arguments", () => {
    expect(renderForArgs([])).toBe(renderReleaseBody("<version>"));
    expect(renderForArgs(["--version", "0.1.0"])).toBe(renderReleaseBody("0.1.0"));
    expect(renderForArgs(["--readme"])).toBe(renderReadmeBlocks());
    expect(() => renderForArgs(["--version"])).toThrow(/unexpected argument/);
    expect(() => renderForArgs(["--dev"])).toThrow(/unexpected argument/);
  });

  it("prints the README blocks between their markers", () => {
    const blocks = renderReadmeBlocks();
    expect(blocks).toContain(`${WINDOWS_README_BEGIN}\n${WINDOWS_FIRST_LAUNCH_STEPS}\n`);
    expect(blocks).toContain(`${REQUIREMENTS_README_BEGIN}\n${SYSTEM_REQUIREMENTS}\n`);
  });
});
