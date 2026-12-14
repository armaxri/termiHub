// Structural guard for the Linux packages a release ships (#7227).
//
// Both Linux legs of release.yml's build-app build a .deb and an .rpm (x64
// also the AppImage). The x64 .rpm used to be built and then dropped; these
// tests pin that every Linux package is staged, expected by both asset-set
// checks (check-release-assets before the upload, verify-release after it),
// and install-smoked: the x64 .rpm with dnf in a Fedora container.

import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parseWorkflowJobs } from "./workflow-yaml.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

const RELEASE = read(".github/workflows/release.yml");
const LINUX_SMOKE = read(".github/workflows/release-linux-smoke.yml");

/** Every Linux package a release publishes, as <platform>.<ext>. */
const LINUX_PACKAGES = [
  "linux-x64.AppImage",
  "linux-x64.deb",
  "linux-x64.rpm",
  "linux-arm64.deb",
  "linux-arm64.rpm",
];

/** The body of one top-level job in `text`, up to the next job. */
function jobBody(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`);
  expect(start, `job ${id}`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** The text of the step named `name` in `body`. */
function step(body, name) {
  const chunk = body.split(/\n(?= {6}- )/).find((c) => c.includes(`- name: ${name}\n`));
  expect(chunk, `step "${name}"`).toBeDefined();
  return chunk;
}

describe("release.yml ships every Linux package (#7227)", () => {
  it("check-release-assets expects every Linux package", () => {
    const check = step(jobBody(RELEASE, "check-release-assets"), "Check the asset set");
    for (const pkg of LINUX_PACKAGES) {
      expect(check, pkg).toMatch(new RegExp(`(^|\\s)${pkg.replace(".", "\\.")}(\\s|;)`, "m"));
    }
  });

  it("verify-release expects every Linux package", () => {
    const verify = step(
      jobBody(RELEASE, "verify-release"),
      "Verify expected asset set and release notes"
    );
    for (const pkg of LINUX_PACKAGES) {
      expect(verify, pkg).toContain(`"termiHub-\${VERSION}-${pkg}"`);
    }
  });

  it("build-app stages the .rpm on both Linux legs and fails when it is missing", () => {
    const build = jobBody(RELEASE, "build-app");
    expect(build).toMatch(/platform: 'linux-x64'/);
    expect(build).toMatch(/platform: 'linux-arm64'/);
    const stage = step(build, "Stage .rpm (Linux)");
    expect(stage).toContain("if: startsWith(matrix.os, 'ubuntu')");
    expect(stage).toMatch(/if \[ -z "\$RPM_FILE" \]; then\n[^\n]*::error::[^\n]*\n\s+exit 1/);
    expect(stage).toContain(
      'RPM_FILENAME="termiHub-${{ needs.release-version.outputs.version }}-${{ matrix.platform }}.rpm"'
    );
  });

  it("attests every app bundle, the .rpm files included", () => {
    const upload = step(jobBody(RELEASE, "upload-app"), "Attest build provenance");
    expect(upload).toContain(
      "subject-path: termiHub-${{ needs.create-release.outputs.version }}-*"
    );
  });
});

describe("release-linux-smoke.yml installs the x64 .rpm on Fedora (#7227)", () => {
  const jobs = parseWorkflowJobs(LINUX_SMOKE);
  const rpm = jobBody(LINUX_SMOKE, "linux-x64-rpm-install-smoke");

  it("runs in a Fedora container after the shared tag resolution", () => {
    expect(jobs.get("linux-x64-rpm-install-smoke").needs).toEqual(["resolve-tag"]);
    expect(jobs.get("linux-x64-install-smoke").needs).toEqual(["resolve-tag"]);
    expect(rpm).toMatch(/\n {4}container:\n {6}image: fedora:\d+\n/);
  });

  it("downloads the x64 .rpm and installs it with dnf", () => {
    expect(rpm).toContain("--pattern '*linux-x64.rpm'");
    expect(rpm).toContain("name: release-app-linux-x64");
    expect(rpm).toContain('dnf install -y "$RPM"');
  });

  it("fails when a linked library is not pulled in by the package", () => {
    expect(rpm).toMatch(/if grep -q 'not found' rpm-ldd\.log; then\n[^\n]*::error::/);
  });

  it("checks sidecars, package metadata, --version and the uninstall", () => {
    expect(rpm).toContain("scripts/internal/verify-plugin-runner-bundle.sh");
    expect(rpm).toContain("scripts/internal/verify-rdp-helper-bundle.sh");
    expect(rpm).toContain('scripts/internal/verify-package-metadata.sh --rpm "$RPM" --root /');
    expect(rpm).toContain('"$BIN" --version');
    expect(rpm).toContain("dnf remove -y termihub");
  });

  it("no step is continue-on-error", () => {
    expect(rpm).not.toMatch(/continue-on-error/);
  });
});
