// Guards the Windows/Linux install steps and the system requirements against drift
// between the release body, README.md and CHANGELOG.md (#7212).
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  DEV_BUILD_VERSION,
  LINUX_GLIBC_FLOOR,
  REQUIREMENTS_README_BEGIN,
  REQUIREMENTS_README_END,
  SYSTEM_REQUIREMENTS,
  WINDOWS_FIRST_LAUNCH_STEPS,
  WINDOWS_README_BEGIN,
  WINDOWS_README_END,
  linuxInstallSteps,
  renderDevBuildNote,
  renderForArgs,
  renderReadmeBlocks,
  renderReleaseBody,
} from "./install-first-launch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoFile = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

const readme = repoFile("README.md");
const releaseYml = repoFile(".github/workflows/release.yml");
const devBuildYml = repoFile(".github/workflows/dev-build.yml");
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

/**
 * The `run: |` script of a workflow step, found by its `- name:` line and
 * dedented. A small text scan (no YAML dependency): the script is every line
 * after `run: |` that is blank or indented deeper than the `run:` key.
 */
function stepRunScript(workflow, stepName) {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  expect(start, `step "${stepName}" not found`).toBeGreaterThan(-1);
  const runAt = lines.findIndex((line, i) => i > start && /^\s+run: \|\s*$/.test(line));
  expect(runAt, `step "${stepName}" has no run: | block`).toBeGreaterThan(start);
  const keyIndent = lines[runAt].search(/\S/);
  const body = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= keyIndent) break;
    body.push(line);
  }
  const indent = Math.min(
    ...body.filter((line) => line.trim() !== "").map((line) => line.search(/\S/))
  );
  return body.map((line) => line.slice(indent)).join("\n");
}

describe("Dev Build release body (dev-build.yml, #7327)", () => {
  const script = stepRunScript(devBuildYml, "Write release notes");

  it("takes the Windows and Linux steps from the single-source script", () => {
    expect(script).toContain("node scripts/internal/install-first-launch.mjs --dev-build");
    // Never a second, hand-written copy of the steps in the workflow.
    expect(devBuildYml).not.toContain("Run anyway");
    expect(devBuildYml).not.toContain("libfuse2");
  });

  it("follows the macOS note", () => {
    const macos = script.indexOf("node scripts/internal/macos-first-launch.mjs --dev-build");
    const rest = script.indexOf("node scripts/internal/install-first-launch.mjs --dev-build");
    expect(macos).toBeGreaterThan(-1);
    expect(rest).toBeGreaterThan(macos);
  });

  it("keeps the Dev Build framing around the canonical steps", () => {
    const note = renderDevBuildNote();
    expect(note).toMatch(/^> \*\*Windows — the browser and Windows warn once\.\*\*/);
    expect(note).toContain("> **Linux — installing.**");
    expect(
      note
        .trimEnd()
        .split("\n")
        .every((line) => line.startsWith(">"))
    ).toBe(true);
    const unquoted = note.replace(/^> ?/gm, "");
    expect(unquoted).toContain(WINDOWS_FIRST_LAUNCH_STEPS);
    expect(unquoted).toContain(linuxInstallSteps(DEV_BUILD_VERSION));
    expect(unquoted).toContain(`glibc ${LINUX_GLIBC_FLOOR} or newer`);
    expect(note.endsWith("\n")).toBe(true);
  });

  it("names the files the Dev Build publishes", () => {
    const note = renderDevBuildNote();
    for (const file of [
      "termiHub-dev-linux-x64.deb",
      "termiHub-dev-linux-arm64.deb",
      "termiHub-dev-linux-x64.rpm",
      "termiHub-dev-linux-arm64.rpm",
      "termiHub-dev-linux-x64.AppImage",
    ]) {
      expect(note, file).toContain(file);
      // The same name the installer table in the release body lists.
      expect(script, file).toContain(file);
    }
    expect(note).toContain("`sudo apt install ./termiHub-dev-linux-x64.deb`");
    expect(note).not.toMatch(/sudo dpkg -i/);
  });

  // Runs the step's real shell against the script, with the workflow
  // expressions filled in, as the publish-release job would (ubuntu, bash).
  it.skipIf(process.platform === "win32")("renders the note when the step runs", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const filled = script
      .replaceAll("${{ needs.prepare-release.outputs.branch }}", "develop")
      .replaceAll("${{ github.repository }}", "armaxri/termiHub")
      .replaceAll("${{ github.sha }}", sha);
    expect(filled).not.toContain("${{");
    const dir = mkdtempSync(path.join(os.tmpdir(), "dev-build-notes-"));
    try {
      symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
      execFileSync("bash", ["-e", "-c", filled], {
        cwd: dir,
        env: { ...process.env, GITHUB_SHA: sha },
        stdio: ["ignore", "inherit", "inherit"],
      });
      const notes = readFileSync(path.join(dir, "release_notes.md"), "utf8");
      const noteAt = notes.indexOf(renderDevBuildNote());
      expect(noteAt).toBeGreaterThan(-1);
      // After the macOS note, before the agent table, separated by blank lines.
      expect(notes.indexOf("**macOS — one-time security confirmation")).toBeLessThan(noteAt);
      expect(notes.indexOf("### Agent Binaries")).toBeGreaterThan(noteAt);
      expect(notes.slice(noteAt - 2, noteAt)).toBe("\n\n");
      expect(notes).toContain(renderDevBuildNote() + "\n### Agent Binaries");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
    expect(renderForArgs(["--dev-build"])).toBe(renderDevBuildNote());
    expect(() => renderForArgs(["--dev"])).toThrow(/unexpected argument/);
  });

  it("prints the README blocks between their markers", () => {
    const blocks = renderReadmeBlocks();
    expect(blocks).toContain(`${WINDOWS_README_BEGIN}\n${WINDOWS_FIRST_LAUNCH_STEPS}\n`);
    expect(blocks).toContain(`${REQUIREMENTS_README_BEGIN}\n${SYSTEM_REQUIREMENTS}\n`);
  });
});
