import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { OsKeychainUnavailableNotice } from "./OsKeychainUnavailableNotice";

const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36";

let container: HTMLDivElement;
let root: Root;

function renderOn(ua: string): string {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  act(() => {
    root.render(<OsKeychainUnavailableNotice onUseMasterPassword={() => {}} />);
  });
  return document.querySelector('[data-testid="os-keychain-unavailable"]')?.textContent ?? "";
}

describe("OsKeychainUnavailableNotice names this platform's store (#7183)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("on Linux, names the keyring and says to start or unlock it", () => {
    const text = renderOn(LINUX_UA);
    expect(text).toContain("termiHub can't reach the Secret Service keyring");
    expect(text).toContain("GNOME Keyring or KWallet is running and unlocked");
    expect(text).not.toMatch(/keychain/i);
  });

  it("on Windows, names Credential Manager and says nothing about Linux", () => {
    const text = renderOn(WIN_UA);
    expect(text).toContain("termiHub can't reach Windows Credential Manager");
    expect(text).not.toMatch(/Linux|KWallet|GNOME|keychain/i);
  });

  it("on macOS, names the Keychain and says nothing about Linux", () => {
    const text = renderOn(MAC_UA);
    expect(text).toContain("termiHub can't reach the macOS Keychain");
    expect(text).not.toMatch(/Linux|KWallet|GNOME/);
  });
});
