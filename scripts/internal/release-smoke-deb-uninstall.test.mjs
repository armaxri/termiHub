// Runs release-smoke-deb-uninstall.sh against stub dpkg/apt-get/sudo commands
// on PATH, so its remove/purge logic is graded without a real package (#6303).
//
// The first real dry run failed the purge step: the termiHub .deb ships no
// conffiles, so `apt-get remove` already made dpkg forget it, and `apt-get
// purge` of a locally installed package dpkg no longer knows fails with
// "Unable to locate package". The script must purge only what remove left
// behind (config-files state) and still check dpkg forgot the package.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import process from "process";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = path.join(ROOT, "scripts/internal/release-smoke-deb-uninstall.sh");

// $STUB/state holds dpkg's db:Status-Status for the package ("" = unknown);
// $STUB/after-remove is the state `apt-get remove` leaves; $STUB/files lists
// the package's files.
const STUBS = {
  sudo: `#!/usr/bin/env bash\nexec "$@"\n`,
  "dpkg-deb": `#!/usr/bin/env bash\necho termi-hub\n`,
  "dpkg-query": `#!/usr/bin/env bash
state="$(cat "$STUB/state")"
[ -n "$state" ] || { echo "dpkg-query: no packages found matching termi-hub" >&2; exit 1; }
printf '%s' "$state"
`,
  dpkg: `#!/usr/bin/env bash
state="$(cat "$STUB/state")"
[ -n "$state" ] || exit 1
case "$1" in
  -s) echo "Status: install ok $state" ;;
  -L) [ "$state" = installed ] && cat "$STUB/files" || exit 1 ;;
esac
`,
  "apt-get": `#!/usr/bin/env bash
echo "apt-get $*" >>"$STUB/apt.log"
case "$1" in
  remove)
    while IFS= read -r f; do rm -f "$f"; done <"$STUB/files"
    cp "$STUB/after-remove" "$STUB/state"
    ;;
  purge)
    if [ -z "$(cat "$STUB/state")" ]; then echo "E: Unable to locate package $3"; exit 100; fi
    : >"$STUB/state"
    ;;
esac
`,
};

let work;

beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), "deb-uninstall-"));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function run(afterRemove) {
  const stub = path.join(work, "stub");
  const bin = path.join(work, "bin");
  mkdirSync(stub);
  mkdirSync(bin);
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  const pkgFile = path.join(work, "pkg-file");
  writeFileSync(pkgFile, "x");
  writeFileSync(path.join(stub, "files"), `${pkgFile}\n`);
  writeFileSync(path.join(stub, "state"), "installed");
  writeFileSync(path.join(stub, "after-remove"), afterRemove);
  const deb = path.join(work, "termiHub.deb");
  writeFileSync(deb, "");
  const result = spawnSync(
    "bash",
    [
      SCRIPT,
      "--deb",
      deb,
      "--out",
      path.join(work, "out"),
      "--config-dir",
      path.join(work, "config"),
      "--data-dir",
      path.join(work, "data"),
    ],
    {
      encoding: "utf8",
      env: { ...process.env, STUB: stub, PATH: `${bin}:/usr/bin:/bin` },
    }
  );
  return { out: result.stdout + result.stderr, status: result.status, stub };
}

// The script is a Linux-only .deb smoke, and the stubs need a POSIX PATH and
// bash, so Windows skips it (#6459). Linux and macOS still grade it.
describe.skipIf(process.platform === "win32")(
  "release-smoke-deb-uninstall.sh purge step (#6303)",
  () => {
    it("passes when remove already made dpkg forget a package without conffiles", () => {
      const { out } = run("");
      expect(out).toContain("PASS: remove left no config-files state behind (nothing to purge)");
      expect(out).not.toMatch(/apt-get purge .* failed/);
      expect(out).toContain("PASS: dpkg -s no longer knows termi-hub");
      expect(out).toContain("PASS: purge: all 1 installed files are gone");
    });

    it("purges config-files state that remove left behind", () => {
      const { out } = run("config-files");
      expect(out).toContain(
        "PASS: apt-get purge termi-hub succeeded (state after remove: config-files)"
      );
      expect(out).toContain("PASS: dpkg -s no longer knows termi-hub");
      expect(out).toContain("PASS: dpkg -L no longer knows termi-hub");
    });

    it("keeps the user's data", () => {
      const { out } = run("");
      expect(out).toMatch(/PASS: the sentinel in .*config survived/);
      expect(out).toMatch(/PASS: the sentinel in .*data survived/);
    });
  }
);
