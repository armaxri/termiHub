// The Linux packages must carry termiHub's metadata, not the Tauri template's
// (#7184): the .deb said "Description: A Tauri App", "Maintainer: you" and
// "Package: termi-hub", and the launcher entry had "Comment=A Tauri App" and an
// empty "Categories=". A .deb cannot be built on macOS or Windows, so this pins
// the bundle config that produces those fields, renders the launcher template
// the way Tauri does, and runs verify-package-metadata.sh (the release and dev
// build gate) against stub dpkg-deb / rpm output.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { Buffer } from "buffer";
import process from "process";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(ROOT, "scripts/internal/verify-package-metadata.sh");
const TAURI = path.join(ROOT, "app", "src-tauri");

const readJson = (file) => JSON.parse(readFileSync(path.join(TAURI, file), "utf8"));
const conf = readJson("tauri.conf.json");
const linuxConf = readJson("tauri.linux.conf.json");
const bundle = conf.bundle;
const TEMPLATE_PATH = path.join(TAURI, bundle.linux.deb.desktopTemplate);

/** Heck's AsKebabCase, which Tauri uses for the .deb Package and rpm Name. */
function kebab(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
}

/**
 * Render the launcher template the way tauri-bundler's handlebars does, for
 * the subset it uses: `{{!-- --}}` comments, `{{#if x}}…{{/if}}` and `{{x}}`.
 */
function renderDesktop(params) {
  let text = readFileSync(TEMPLATE_PATH, "utf8");
  text = text.replace(/\{\{!--[\s\S]*?--\}\}\n?/g, "");
  text = text.replace(/\{\{#if (\w+)\}\}\n?([\s\S]*?)\{\{\/if\}\}\n?/g, (_, key, body) =>
    params[key] ? body : ""
  );
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => params[key] ?? "");
}

/** What tauri-bundler passes the template for this config. */
function shippedDesktop() {
  return renderDesktop({
    comment: bundle.shortDescription,
    exec: "termihub",
    icon: "termihub",
    name: linuxConf.productName,
  });
}

describe("bundle metadata config", () => {
  it("names the Linux package termihub, not termi-hub", () => {
    expect(kebab(conf.productName)).toBe("termi-hub");
    expect(kebab(linuxConf.productName)).toBe("termihub");
    // Only the package identity changes on Linux; the rest stays shared.
    expect(Object.keys(linuxConf).filter((k) => k !== "$schema")).toEqual(["productName"]);
  });

  it("replaces the old termi-hub package on upgrade", () => {
    expect(bundle.linux.deb.conflicts).toContain("termi-hub");
    expect(bundle.linux.deb.replaces).toContain("termi-hub");
    expect(bundle.linux.rpm.obsoletes).toContain("termi-hub");
  });

  it("sets the publisher, descriptions and category instead of template values", () => {
    expect(bundle.publisher).toBe("termiHub");
    expect(bundle.homepage).toBe("https://github.com/armaxri/termiHub");
    expect(bundle.category).toBe("DeveloperTool");
    expect(bundle.copyright).toMatch(/termiHub/);
    expect(bundle.license).toBe("MIT");
    for (const text of [bundle.shortDescription, bundle.longDescription]) {
      expect(text.trim()).not.toBe("");
      expect(text).not.toMatch(/Tauri App/);
    }
    expect(bundle.linux.deb.section).toBe("devel");
  });

  it("names the project, never a person or an e-mail, as the .deb Maintainer", () => {
    const cargo = readFileSync(path.join(TAURI, "Cargo.toml"), "utf8");
    const pkg = cargo.slice(0, cargo.indexOf("\n[", 1));
    // tauri-bundler writes `Maintainer:` from Cargo `authors`.
    expect(pkg).toMatch(/^authors = \["termiHub <https:\/\/github\.com\/armaxri\/termiHub>"\]$/m);
    expect(pkg).not.toMatch(/@/);
    expect(pkg).not.toMatch(/A Tauri App|"you"/);
  });

  it("uses one launcher template for the .deb (and AppImage) and the .rpm", () => {
    expect(bundle.linux.rpm.desktopTemplate).toBe(bundle.linux.deb.desktopTemplate);
  });

  it("renders a launcher entry with Name=termiHub, a Comment and categories", () => {
    const desktop = shippedDesktop();
    expect(desktop.startsWith("[Desktop Entry]\n")).toBe(true);
    expect(desktop).toMatch(/^Name=termiHub$/m);
    expect(desktop).toMatch(/^Exec=termihub$/m);
    expect(desktop).toMatch(/^Icon=termihub$/m);
    expect(desktop).toContain(`\nComment=${bundle.shortDescription}\n`);
    expect(desktop).toMatch(/^Categories=System;TerminalEmulator;Network;$/m);
    expect(desktop).not.toMatch(/\{\{|\}\}/);
    expect(desktop).not.toMatch(/^MimeType=/m);
  });
});

describe("verify-package-metadata.sh", () => {
  let work;
  let bin;

  beforeEach(() => {
    work = mkdtempSync(path.join(tmpdir(), "pkg-metadata-"));
    bin = path.join(work, "bin");
    mkdirSync(bin);
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  function stub(name, body) {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/usr/bin/env bash\n${body}`);
    chmodSync(file, 0o755);
  }

  /** A stub dpkg-deb whose `-f <deb> <field>` prints the given fields. */
  function fakeDeb(fields) {
    const deb = path.join(work, "pkg.deb");
    writeFileSync(deb, "");
    const cases = Object.entries(fields)
      .map(([k, v]) => `  ${k}) printf '%b\\n' ${JSON.stringify(v)} ;;`)
      .join("\n");
    stub("dpkg-deb", `[ "$1" = -f ] || exit 2\ncase "$3" in\n${cases}\nesac\n`);
    return deb;
  }

  function run(args, env = {}) {
    const res = spawnSync("bash", [SCRIPT, ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
    });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  }

  const GOOD_DEB = {
    Package: "termihub",
    Maintainer: "termiHub <https://github.com/armaxri/termiHub>",
    Description: `${bundle.shortDescription}\n termiHub manages many terminal connections.`,
  };

  it("passes a .deb with the shipped metadata", () => {
    const { code, out } = run(["--deb", fakeDeb(GOOD_DEB)]);
    expect(out).toContain("PASS: Package: termihub");
    expect(out).toContain("0 failed");
    expect(code).toBe(0);
  });

  it("fails the Tauri template .deb on every field", () => {
    const deb = fakeDeb({
      Package: "termi-hub",
      Maintainer: "you",
      Description: "A Tauri App\n (none)",
    });
    const { code, out } = run(["--deb", deb]);
    expect(out).toContain("Package is 'termi-hub', expected 'termihub'");
    expect(out).toContain("Maintainer is the template value 'you'");
    expect(out).toContain("Description is the template value 'A Tauri App'");
    expect(out).toContain("long Description is the template value '(none)'");
    expect(code).toBe(1);
  });

  it("fails a .deb Maintainer that holds an e-mail address", () => {
    const deb = fakeDeb({ ...GOOD_DEB, Maintainer: "Someone <someone@example.com>" });
    const { code, out } = run(["--deb", deb]);
    expect(out).toContain("holds an e-mail address");
    expect(code).toBe(1);
  });

  it("checks the rpm with the rpm tool when there is one", () => {
    const rpm = path.join(work, "pkg.rpm");
    writeFileSync(rpm, "");
    stub(
      "rpm",
      `case "$3" in\n  '%{NAME}') printf termi-hub ;;\n  *) printf 'A Tauri App' ;;\nesac\n`
    );
    const { code, out } = run(["--rpm", rpm], { RPM_TOOL: "rpm" });
    expect(out).toContain("Name is 'termi-hub', expected 'termihub'");
    expect(out).toContain("Summary is the template value 'A Tauri App'");
    expect(code).toBe(1);
  });

  it("scans the rpm header when no rpm tool is installed", () => {
    const rpm = path.join(work, "pkg.rpm");
    const header = (summary) =>
      Buffer.concat([
        Buffer.from([0xed, 0xab, 0xee, 0xdb, 0, 1]),
        Buffer.from(`termihub\0${summary}\0`),
      ]);
    const env = { RPM_TOOL: path.join(work, "no-such-rpm") };
    writeFileSync(rpm, header(bundle.shortDescription));
    expect(run(["--rpm", rpm], env).code).toBe(0);
    writeFileSync(rpm, header("A Tauri App"));
    const { code, out } = run(["--rpm", rpm], env);
    expect(out).toContain("the rpm header holds the template text 'A Tauri App'");
    expect(code).toBe(1);
  });

  function root(desktop) {
    const dir = path.join(work, "root");
    mkdirSync(path.join(dir, "usr/share/applications"), { recursive: true });
    writeFileSync(path.join(dir, "usr/share/applications/termihub.desktop"), desktop);
    return dir;
  }

  it("passes the launcher entry the shipped template renders", () => {
    const { code, out } = run(["--root", root(shippedDesktop())]);
    expect(out).toContain("Categories=System;TerminalEmulator;Network;");
    expect(code).toBe(0);
  });

  it("fails Tauri's default launcher entry (template comment, no categories)", () => {
    const desktop =
      "[Desktop Entry]\nCategories=\nComment=A Tauri App\nExec=termihub\n" +
      "Icon=termihub\nName=termi-hub\nTerminal=false\nType=Application\n";
    const { code, out } = run(["--root", root(desktop)]);
    expect(out).toContain("Name is 'termi-hub', expected 'termiHub'");
    expect(out).toContain("Comment is the template value 'A Tauri App'");
    expect(out).toContain("has an empty Categories=");
    expect(code).toBe(1);
  });

  it("fails a root without a termihub launcher entry", () => {
    const dir = path.join(work, "empty");
    mkdirSync(dir);
    const { code, out } = run(["--root", dir]);
    expect(out).toContain("no .desktop entry with Exec=termihub");
    expect(code).toBe(1);
  });

  it("rejects a call without a package", () => {
    expect(run([]).code).toBe(2);
    expect(run(["--deb"]).code).toBe(2);
  });
});
