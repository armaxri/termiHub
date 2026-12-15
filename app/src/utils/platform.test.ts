import { describe, it, expect } from "vitest";
import {
  isWindows,
  isMac,
  getPlatform,
  fileManagerActionLabel,
  fileManagerPlace,
  credentialStoreName,
} from "./platform";

describe("isWindows", () => {
  it("returns false on non-Windows user agents", () => {
    // jsdom default user agent does not include "Windows"
    expect(isWindows()).toBe(false);
  });
});

describe("isMac", () => {
  it("returns false on non-macOS user agents", () => {
    // jsdom default user agent does not include "Macintosh"
    expect(isMac()).toBe(false);
  });
});

describe("getPlatform", () => {
  it("returns linux for jsdom default user agent", () => {
    // jsdom's default user agent doesn't contain Windows or Macintosh
    expect(getPlatform()).toBe("linux");
  });
});

describe("fileManagerActionLabel", () => {
  it("uses Finder wording on macOS", () => {
    expect(fileManagerActionLabel("macos")).toBe("Reveal in Finder");
  });

  it("uses File Explorer wording on Windows", () => {
    expect(fileManagerActionLabel("windows")).toBe("Show in File Explorer");
  });

  it("uses generic File Manager wording on Linux", () => {
    expect(fileManagerActionLabel("linux")).toBe("Open in File Manager");
  });

  it("defaults to the detected platform (linux under jsdom)", () => {
    expect(fileManagerActionLabel()).toBe("Open in File Manager");
  });
});

describe("fileManagerPlace (#5845)", () => {
  it("names each platform's file manager", () => {
    expect(fileManagerPlace("macos")).toBe("Finder");
    expect(fileManagerPlace("windows")).toBe("File Explorer");
    expect(fileManagerPlace("linux")).toBe("your file manager");
  });
});

describe("credentialStoreName (#7183)", () => {
  it("names the macOS Keychain on macOS", () => {
    const name = credentialStoreName("macos");
    expect(name.label).toBe("macOS Keychain");
    expect(name.place).toBe("the macOS Keychain");
    expect(name.short).toBe("Keychain");
  });

  it("names Windows Credential Manager on Windows, never a Keychain", () => {
    const name = credentialStoreName("windows");
    expect(name.label).toBe("Windows Credential Manager");
    expect(name.place).toBe("Windows Credential Manager");
    expect(name.short).toBe("Credential Manager");
    expect(Object.values(name).join(" ")).not.toMatch(/keychain|linux|kwallet/i);
  });

  it("names the Secret Service keyring on Linux, never a Keychain", () => {
    const name = credentialStoreName("linux");
    expect(name.label).toBe("Secret Service keyring");
    expect(name.place).toBe("the Secret Service keyring");
    expect(name.short).toBe("Keyring");
    expect(Object.values(name).join(" ")).not.toMatch(/keychain/i);
  });

  it("gives each platform its own unavailable hint", () => {
    expect(credentialStoreName("linux").unavailableHint).toMatch(/GNOME Keyring or KWallet/);
    expect(credentialStoreName("macos").unavailableHint).not.toMatch(/linux|kwallet|gnome/i);
    expect(credentialStoreName("windows").unavailableHint).not.toMatch(/linux|kwallet|gnome/i);
  });

  it("promises login unlocking only where it holds (not on Linux)", () => {
    expect(credentialStoreName("macos").description).toMatch(/unlocked with your login/);
    expect(credentialStoreName("linux").description).not.toMatch(/login/);
    expect(credentialStoreName("linux").description).toMatch(/its own password/);
  });

  it("defaults to the running platform", () => {
    expect(credentialStoreName()).toEqual(credentialStoreName(getPlatform()));
  });
});
