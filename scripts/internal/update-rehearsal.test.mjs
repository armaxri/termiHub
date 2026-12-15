// Tests for the in-app update rehearsal's config helpers (#6275).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  feedOrigin,
  main,
  rehearsalConfig,
  rehearsalPlatforms,
  parseArgs,
  tamperedManifest,
} from "./update-rehearsal.mjs";
import { loadPlatforms } from "./updater-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PUBKEY = "dW50cnVzdGVkIGNvbW1lbnQ6IHRocm93YXdheQo=";
const platforms = loadPlatforms();

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "update-rehearsal-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const quiet = () => {
  const lines = [];
  return { lines, log: (l) => lines.push(l), error: (l) => lines.push(l) };
};

describe("feedOrigin", () => {
  it("is always a loopback http origin", () => {
    expect(feedOrigin(18947)).toBe("http://127.0.0.1:18947");
    expect(feedOrigin("18947")).toBe("http://127.0.0.1:18947");
  });

  it("refuses ports that are not unprivileged TCP ports", () => {
    for (const bad of [0, 80, 65536, "x", "1.5", undefined]) {
      expect(() => feedOrigin(bad)).toThrow(/port/);
    }
  });
});

describe("rehearsalConfig", () => {
  it("mirrors the release updater config with the throw-away key and the loopback feed", () => {
    const release = JSON.parse(
      readFileSync(path.join(ROOT, "app", "src-tauri", "tauri.updater.conf.json"), "utf8")
    ).plugins.updater;
    const config = rehearsalConfig({ version: "0.0.2", pubkey: `${PUBKEY}\n`, port: 18947 });
    expect(config.version).toBe("0.0.2");
    const updater = config.plugins.updater;
    expect(updater.pubkey).toBe(PUBKEY);
    expect(updater.endpoints).toEqual(["http://127.0.0.1:18947/latest.json"]);
    expect(updater.dangerousInsecureTransportProtocol).toBe(true);
    // Everything else the release config sets is kept, so the rehearsal
    // verifies what a release build verifies.
    for (const key of Object.keys(release)) {
      if (["pubkey", "endpoints"].includes(key)) continue;
      expect(updater[key], key).toEqual(release[key]);
    }
  });

  it("refuses an empty key or a bad version", () => {
    expect(() => rehearsalConfig({ version: "0.0.2", pubkey: " ", port: 18947 })).toThrow(/key/);
    expect(() => rehearsalConfig({ version: "v1", pubkey: PUBKEY, port: 18947 })).toThrow(
      /version/
    );
  });
});

describe("rehearsalPlatforms", () => {
  it("keeps only the rehearsed targets, downloaded from the loopback feed", () => {
    const out = rehearsalPlatforms(platforms, {
      port: 18947,
      targets: ["linux-x86_64-appimage"],
    });
    expect(out.endpoint).toBe("http://127.0.0.1:18947/latest.json");
    expect(out.downloadBase).toBe("http://127.0.0.1:18947/download/v{version}/");
    expect(out.platforms).toEqual(
      platforms.platforms.filter((p) => p.target === "linux-x86_64-appimage")
    );
  });

  it("refuses an unknown target or none", () => {
    expect(() =>
      rehearsalPlatforms(platforms, { port: 18947, targets: ["linux-x86_64-deb"] })
    ).toThrow(/not a published updater target/);
    expect(() => rehearsalPlatforms(platforms, { port: 18947, targets: [] })).toThrow(/target/);
  });
});

describe("tamperedManifest", () => {
  const manifest = {
    version: "0.0.2",
    platforms: { "linux-x86_64-appimage": { signature: "good", url: "http://x/a" } },
  };

  it("swaps every signature and keeps everything else", () => {
    const out = tamperedManifest(manifest, "other\n");
    expect(out.version).toBe("0.0.2");
    expect(out.platforms["linux-x86_64-appimage"]).toEqual({
      signature: "other",
      url: "http://x/a",
    });
    expect(manifest.platforms["linux-x86_64-appimage"].signature).toBe("good");
  });

  it("refuses a no-op tamper, an empty signature and an empty manifest", () => {
    expect(() => tamperedManifest(manifest, "good")).toThrow(/already/);
    expect(() => tamperedManifest(manifest, "")).toThrow(/empty/);
    expect(() => tamperedManifest({ platforms: {} }, "x")).toThrow(/no platforms/);
  });
});

describe("CLI", () => {
  it("writes the config, platforms and tampered files", () => {
    const pub = path.join(dir, "k.pub");
    writeFileSync(pub, PUBKEY);
    const config = path.join(dir, "config.json");
    expect(
      main(
        ["config", "--version", "0.0.1", "--pubkey-file", pub, "--port", "18947", "--out", config],
        quiet()
      )
    ).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8")).version).toBe("0.0.1");

    const plat = path.join(dir, "platforms.json");
    const args = ["platforms", "--port", "18947", "--target", "linux-x86_64-appimage"];
    expect(main([...args, "--out", plat], quiet())).toBe(0);
    expect(JSON.parse(readFileSync(plat, "utf8")).platforms).toHaveLength(1);

    const latest = path.join(dir, "latest.json");
    writeFileSync(
      latest,
      JSON.stringify({ version: "0.0.2", platforms: { t: { signature: "a" } } })
    );
    const sig = path.join(dir, "other.sig");
    writeFileSync(sig, "b\n");
    const tampered = path.join(dir, "latest-tampered.json");
    const tamperArgs = ["tamper", "--manifest", latest, "--signature-file", sig];
    expect(main([...tamperArgs, "--out", tampered], quiet())).toBe(0);
    expect(JSON.parse(readFileSync(tampered, "utf8")).platforms.t.signature).toBe("b");
  });

  it("exits 2 on bad arguments and 1 on bad input", () => {
    expect(main(["sign"], quiet())).toBe(2);
    expect(main(["config", "--version", "0.0.1"], quiet())).toBe(2);
    expect(main(["platforms", "--port"], quiet())).toBe(2);
    const out = quiet();
    const args = ["platforms", "--port", "80", "--target", "linux-x86_64-appimage"];
    expect(main([...args, "--out", path.join(dir, "p.json")], out)).toBe(1);
    expect(out.lines.join("\n")).toMatch(/port/);
  });
});

describe("parseArgs argv handling (#7563)", () => {
  const cfg = ["config", "--version", "1.0.0", "--pubkey-file", "k", "--port", "1", "--out", "o"];
  it("collects repeated --target and accepts --flag=value", () => {
    expect(
      parseArgs(["platforms", "--port=1", "--out", "o", "--target", "a", "--target=b"])
    ).toEqual({
      command: "platforms",
      targets: ["a", "b"],
      port: "1",
      out: "o",
    });
    expect(parseArgs([...cfg, "--out", "o2"]).out).toBe("o2");
  });

  it("keeps its wording for commands, unknown flags and missing values", () => {
    expect(() => parseArgs(["nope"])).toThrow("command must be config, platforms or tamper");
    expect(() => parseArgs([...cfg, "--nope", "x"])).toThrow("unknown option --nope");
    expect(() => parseArgs([...cfg, "stray"])).toThrow("unknown option stray");
    expect(() => parseArgs([...cfg, "--target"])).toThrow("--target needs a value");
    expect(() => parseArgs(["platforms", "--port", "1"])).toThrow("missing out for platforms");
  });
});
