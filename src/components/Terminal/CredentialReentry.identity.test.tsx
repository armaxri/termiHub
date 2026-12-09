/**
 * Inline credential re-entry with a user name and domain (#6933).
 *
 * A rejected RDP sign-in says "check the user name, domain and password", so
 * its re-entry form offers all three, prefilled with the current values. Every
 * other connection type keeps its secret-only form.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: () => Promise.resolve(true),
}));

import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { CredentialReentry } from "./CredentialReentry";
import type { CredentialReentryTarget } from "@/utils/credentialReentry";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function click(testId: string) {
  const el = q(testId);
  if (!el) throw new Error(`missing ${testId}`);
  act(() => el.click());
}

function typeInto(testId: string, value: string) {
  const el = q(testId) as HTMLInputElement | null;
  if (!el) throw new Error(`missing ${testId}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

const BASE: CredentialReentryTarget = {
  authMethod: "password",
  host: "desk.lan",
  username: "ada",
  keyPath: "",
  agentHosted: false,
  credentialId: "Lab/Desk",
  saveDefault: false,
};
const RDP: CredentialReentryTarget = { ...BASE, identity: { domain: "CORP" } };

function render(target: CredentialReentryTarget, onSubmit = vi.fn(() => Promise.resolve(true))) {
  act(() => {
    root.render(
      withTooltip(<CredentialReentry tabId="tab-1" target={target} onSubmit={onSubmit} primary />)
    );
  });
  click("terminal-credential-reentry-open-btn");
  return onSubmit;
}

const value = (testId: string) => (q(testId) as HTMLInputElement | null)?.value;

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({
    credentialStoreStatus: { mode: "master_password", status: "unlocked" },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("credential re-entry — user name and domain (#6933)", () => {
  it("RDP: offers user name, domain and password, prefilled with the current values", () => {
    render(RDP);
    expect(value("terminal-credential-reentry-username")).toBe("ada");
    expect(value("terminal-credential-reentry-domain")).toBe("CORP");
    expect(value("terminal-credential-reentry-secret")).toBe("");
    const form = q("terminal-credential-reentry-form")!;
    expect(form.textContent).toContain("User name");
    expect(form.textContent).toContain("Domain");
    expect(form.textContent).toContain("Leave empty for a local account or a user@domain name.");
    // The user name has its own field, so the heading names the host only.
    expect(form.textContent).toContain("New credentials for desk.lan");
    expect(form.textContent).not.toContain("ada@desk.lan");
  });

  it("RDP: submits the edited user name and domain with the password", async () => {
    const onSubmit = render(RDP);
    typeInto("terminal-credential-reentry-username", "ada.l");
    typeInto("terminal-credential-reentry-domain", "");
    typeInto("terminal-credential-reentry-secret", "n3w");
    click("terminal-credential-reentry-submit");
    await flush();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledWith(
      RDP,
      expect.objectContaining({ secret: "n3w", username: "ada.l", domain: "" })
    );
  });

  it("RDP without a saved connection: the hint does not promise a save", () => {
    render({ ...RDP, credentialId: null });
    expect(q("terminal-credential-reentry-form")!.textContent).not.toContain("saved to the");
  });

  it("RDP with a saved connection: says a changed user name or domain is saved", () => {
    render(RDP);
    expect(q("terminal-credential-reentry-form")!.textContent).toContain(
      "saved to the connection once sign-in succeeds"
    );
  });

  it("other types keep the password-only form", async () => {
    const onSubmit = render(BASE);
    expect(q("terminal-credential-reentry-username")).toBeNull();
    expect(q("terminal-credential-reentry-domain")).toBeNull();
    expect(q("terminal-credential-reentry-form")!.textContent).toContain(
      "New credentials for ada@desk.lan"
    );
    typeInto("terminal-credential-reentry-secret", "n3w");
    click("terminal-credential-reentry-submit");
    await flush();
    const input = (onSubmit.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(input).not.toHaveProperty("username");
    expect(input).not.toHaveProperty("domain");
  });
});
