/**
 * An empty connect prompt never submits (#9018), the same as the Unlock and
 * sudo prompts. Before, Connect stayed enabled and Enter submitted an empty
 * field: a terminal connect sent the empty password to the server (spending
 * one of its auth attempts) and a remote-agent connect read it as a silent
 * cancel. Connect is now disabled with a reason, Enter does nothing, and the
 * store refuses an empty answer, so both kinds of caller see the same thing:
 * the prompt stays open until a secret is typed or the user cancels.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { PasswordPromptAnswer } from "@/store/slices/passwordPromptSlice";
import type { RemoteAgentDefinition } from "@/types/connection";
import { offReasonOf } from "@/test/offReason";
import { PasswordPrompt } from "./PasswordPrompt";

vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: () => Promise.resolve(true),
  ensureCredentialStoreUnlockedForConnect: () => Promise.resolve("unlocked"),
}));
vi.mock("@/utils/resolveConnectionCredential", () => ({
  resolveConnectionCredential: () => Promise.resolve({ usedStoredCredential: false }),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  storeCredential: vi.fn().mockResolvedValue(undefined),
}));

import { connectAgentWithCredentials } from "@/utils/connectAgent";

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render() {
  act(() => root.render(<PasswordPrompt />));
}

function typePassword(value: string) {
  const input = q("password-prompt-input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter() {
  const input = q("password-prompt-input") as HTMLInputElement;
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function clickConnect() {
  act(() => q("password-prompt-connect")!.click());
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function trackAnswer(promise: Promise<PasswordPromptAnswer | null>) {
  const state: { settled: boolean; answer?: PasswordPromptAnswer | null } = { settled: false };
  void promise.then((a) => {
    state.settled = true;
    state.answer = a;
  });
  return state;
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ credentialStoreStatus: { mode: "none", status: "unlocked" } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("empty connect prompt (#9018)", () => {
  it("disables Connect with a reason while the field is empty", async () => {
    await act(async () => {
      void useAppStore.getState().requestPassword("srv", "alice");
    });
    render();
    const connect = q("password-prompt-connect") as HTMLButtonElement;
    // Off with a reason (#9023, #9319): a footer line, not a hover tooltip.
    expect(connect.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(connect)).toBe("Enter the password to connect.");
    expect(connect.title).toBe("");
    // At rest the description already says it (#10237): the line is kept for
    // assistive tech but not shown until an empty submit.
    expect(q("password-prompt-connect-reason")).toBeNull();
    expect(document.getElementById(connect.getAttribute("aria-describedby")!)?.hidden).toBe(true);

    clickConnect();
    const reason = q("password-prompt-connect-reason")!;
    expect(reason.closest(".ui-modal__foot-note")).not.toBeNull();
    expect(reason.textContent).toBe("Enter the password to connect.");

    typePassword("pw");
    expect(connect.hasAttribute("aria-disabled")).toBe(false);
    expect(offReasonOf(connect)).toBeNull();
    expect(q("password-prompt-connect-reason")).toBeNull();
  });

  it("shows the footer line after an empty Enter, too (#10237)", async () => {
    await act(async () => {
      void useAppStore.getState().requestPassword("srv", "alice");
    });
    render();
    expect(q("password-prompt-connect-reason")).toBeNull();
    pressEnter();
    expect(q("password-prompt-connect-reason")?.textContent).toBe("Enter the password to connect.");
  });

  it("names a passphrase in the reason for a key passphrase prompt", async () => {
    await act(async () => {
      void useAppStore.getState().requestPassword("srv", "alice", "", "key_passphrase");
    });
    render();
    expect(offReasonOf(q("password-prompt-connect"))).toBe("Enter the passphrase to connect.");
  });

  it("terminal connect: an empty Enter or click sends nothing and keeps the prompt", async () => {
    let tracked!: ReturnType<typeof trackAnswer>;
    await act(async () => {
      tracked = trackAnswer(
        useAppStore.getState().requestPassword("srv", "alice", "", "password", { transport: "SSH" })
      );
    });
    render();

    pressEnter();
    clickConnect();
    await flush();
    expect(tracked.settled).toBe(false);
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);

    typePassword("s3cret");
    pressEnter();
    await flush();
    expect(tracked.answer).toEqual({ password: "s3cret", shouldSave: false });
  });

  it("the store refuses an empty answer: the request stays pending", async () => {
    const tracked = trackAnswer(useAppStore.getState().requestPassword("srv", "alice"));
    act(() => useAppStore.getState().submitPassword("", true));
    await flush();
    expect(tracked.settled).toBe(false);
    expect(useAppStore.getState().passwordPromptQueue).toHaveLength(1);

    // Cancel is the only way to decline.
    act(() => useAppStore.getState().dismissPasswordPrompt());
    await flush();
    expect(tracked.answer).toBeNull();
  });

  it("agent connect: an empty submit is neither a cancel nor a connect", async () => {
    const connectRemoteAgent = vi.fn().mockResolvedValue(undefined);
    const agent = {
      id: "agent-1",
      name: "Build box",
      config: { host: "srv", port: 22, username: "alice", authMethod: "password" },
    } as unknown as RemoteAgentDefinition;
    let result: boolean | undefined;
    void connectAgentWithCredentials(agent, {
      requestPassword: useAppStore.getState().requestPassword,
      connectRemoteAgent,
    }).then((r) => {
      result = r;
    });
    await flush();
    render();
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);

    pressEnter();
    clickConnect();
    act(() => useAppStore.getState().submitPassword(""));
    await flush();
    // Not silently cancelled: the prompt is still asking, nothing resolved.
    expect(result).toBeUndefined();
    expect(useAppStore.getState().passwordPromptOpen).toBe(true);
    expect(connectRemoteAgent).not.toHaveBeenCalled();

    typePassword("agent-pw");
    clickConnect();
    await flush();
    expect(connectRemoteAgent).toHaveBeenCalledWith("agent-1", "agent-pw");
    expect(result).toBe(true);
  });
});
