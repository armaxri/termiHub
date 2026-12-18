/**
 * Tests for {@link SshKeyboardInteractivePrompt} — the global SSH
 * keyboard-interactive (OTP / 2FA) dialog (#3371). Verifies instruction/name
 * rendering, one field per prompt masked by the echo flag, submit/cancel
 * routing through `sshKeyboardInteractiveRespond`, queueing, and that a
 * backend "closed" notice drops the prompt, and that closing the owning tab
 * drops (and cancels) only that tab's prompt (#3437).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type {
  SshKeyboardInteractivePromptClosedPayload,
  SshKeyboardInteractivePromptPayload,
} from "@/types/sshKeyboardInteractive";

let emitPrompt: ((p: SshKeyboardInteractivePromptPayload) => void) | undefined;
let emitClosed: ((p: SshKeyboardInteractivePromptClosedPayload) => void) | undefined;
const respondMock = vi.fn().mockResolvedValue(true);

vi.mock("@/services/events", () => ({
  onSshKeyboardInteractivePrompt: (cb: (p: SshKeyboardInteractivePromptPayload) => void) => {
    emitPrompt = cb;
    return Promise.resolve(() => {});
  },
  onSshKeyboardInteractivePromptClosed: (
    cb: (p: SshKeyboardInteractivePromptClosedPayload) => void
  ) => {
    emitClosed = cb;
    return Promise.resolve(() => {});
  },
}));

vi.mock("@/services/api", () => ({
  sshKeyboardInteractiveRespond: (promptId: string, responses: string[] | null) =>
    respondMock(promptId, responses),
}));

const openTabs = new Set<string>();
let notifyTabs: (() => void) | undefined;

vi.mock("./promptOwnerTab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./promptOwnerTab")>();
  return {
    promptOwnerTabId: actual.promptOwnerTabId,
    isTabOpen: (tabId: string) => openTabs.has(tabId),
    subscribeToTabs: (cb: () => void) => {
      notifyTabs = cb;
      return () => {
        notifyTabs = undefined;
      };
    },
  };
});

function closeTab(tabId: string) {
  openTabs.delete(tabId);
  act(() => notifyTabs?.());
}

import { SshKeyboardInteractivePrompt } from "./SshKeyboardInteractivePrompt";
import { promptOwnerTabId } from "./promptOwnerTab";
import { useAppStore } from "@/store/appStore";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

async function fire(payload: SshKeyboardInteractivePromptPayload) {
  // Flush the mocked listener registration, then deliver the event.
  await act(async () => {
    await Promise.resolve();
  });
  act(() => emitPrompt?.(payload));
}

function q<T extends HTMLElement = HTMLElement>(testid: string): T | null {
  return document.querySelector(`[data-testid="${testid}"]`) as T | null;
}

function click(testid: string) {
  act(() => {
    q(testid)?.click();
  });
}

function type(testid: string, value: string) {
  const input = q<HTMLInputElement>(testid);
  if (!input) throw new Error(`missing input ${testid}`);
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const otpPrompt: SshKeyboardInteractivePromptPayload = {
  prompt_id: "ki-1",
  host: "bastion.example",
  port: 22,
  username: "alice",
  name: "Duo two-factor",
  instructions: "Enter the code from your authenticator app.",
  prompts: [
    { prompt: "Password: ", echo: false },
    { prompt: "Device name: ", echo: true },
  ],
  round: 1,
  via: null,
  owner: null,
};

const secondPrompt: SshKeyboardInteractivePromptPayload = {
  prompt_id: "ki-2",
  host: "db.internal",
  port: 2222,
  username: "bob",
  name: "",
  instructions: "",
  prompts: [{ prompt: "Verification code: ", echo: false }],
  round: 1,
  via: null,
  owner: null,
};

const agentPrompt: SshKeyboardInteractivePromptPayload = {
  ...secondPrompt,
  prompt_id: "ki-agent",
  via: "agent.example",
};

describe("SshKeyboardInteractivePrompt", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    emitPrompt = undefined;
    emitClosed = undefined;
    openTabs.clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders nothing until a prompt arrives", () => {
    render(<SshKeyboardInteractivePrompt />);
    expect(q("kbd-interactive-submit")).toBeNull();
  });

  it("shows target, name, instructions and one field per prompt", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(otpPrompt);

    expect(q("kbd-interactive-target")?.textContent).toContain("alice@bastion.example:22");
    expect(q("kbd-interactive-name")?.textContent).toContain("Duo two-factor");
    expect(q("kbd-interactive-instructions")?.textContent).toBe(
      "Enter the code from your authenticator app."
    );
    // echo=false → masked; echo=true → plain text.
    expect(q<HTMLInputElement>("kbd-interactive-input-0")?.type).toBe("password");
    expect(q<HTMLInputElement>("kbd-interactive-input-1")?.type).toBe("text");
    // Trailing colon stripped for the accessible label.
    const masked = q("kbd-interactive-input-0")!;
    expect(document.querySelector(`label[for="${masked.id}"]`)?.textContent).toBe("Password");
    expect(masked.hasAttribute("placeholder")).toBe(false);
    // Each label has its own hook, masked or not (the system tests read it, #8103).
    expect(q("kbd-interactive-label-0")?.textContent).toBe("Password");
    expect(q("kbd-interactive-label-1")?.textContent).toBe(
      q("kbd-interactive-input-1")?.getAttribute("aria-label")
    );
  });

  it("renders the target, instructions and fields as separate blocks in one stack (#7910)", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(otpPrompt);

    // The stack's gap is what separates the instruction text from the first
    // field label; a block outside it would sit flush against its neighbour.
    const body = q("kbd-interactive-body");
    expect(body?.classList.contains("kbd-interactive-prompt__body")).toBe(true);
    expect(q("kbd-interactive-target")!.parentElement).toBe(body);
    expect(q("kbd-interactive-instructions")!.parentElement).toBe(body);
    expect(q("kbd-interactive-fields")!.parentElement).toBe(body);
  });

  it("labels a direct connection's prompt without an agent", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(otpPrompt);
    expect(q("kbd-interactive-via")).toBeNull();
  });

  it("names the agent that relays an agent-hosted connection's prompt", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(agentPrompt);
    const target = q("kbd-interactive-target")?.textContent ?? "";
    expect(target).toContain("bob@db.internal:2222");
    expect(q("kbd-interactive-via")?.textContent).toContain("via agent agent.example");
  });

  it("submits the answers in prompt order", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(otpPrompt);

    type("kbd-interactive-input-0", "s3cret");
    type("kbd-interactive-input-1", "phone");
    click("kbd-interactive-submit");

    expect(respondMock).toHaveBeenCalledWith("ki-1", ["s3cret", "phone"]);
    expect(q("kbd-interactive-submit")).toBeNull();
  });

  it("submits on Enter", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(secondPrompt);

    type("kbd-interactive-input-0", "123456");
    act(() => {
      q("kbd-interactive-input-0")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });

    expect(respondMock).toHaveBeenCalledWith("ki-2", ["123456"]);
  });

  it("cancel replies with null", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(otpPrompt);

    click("kbd-interactive-cancel");

    expect(respondMock).toHaveBeenCalledWith("ki-1", null);
    expect(q("kbd-interactive-submit")).toBeNull();
  });

  it("queues prompts and never carries answers over", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(secondPrompt);
    await fire(otpPrompt);

    type("kbd-interactive-input-0", "111111");
    click("kbd-interactive-submit");
    expect(respondMock).toHaveBeenLastCalledWith("ki-2", ["111111"]);

    // The next prompt is shown with empty fields.
    expect(q("kbd-interactive-target")?.textContent).toContain("alice@bastion.example:22");
    expect(q<HTMLInputElement>("kbd-interactive-input-0")?.value).toBe("");
  });

  it("drops a prompt the backend closed", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire(otpPrompt);
    expect(q("kbd-interactive-submit")).not.toBeNull();

    act(() => emitClosed?.({ prompt_id: "ki-1" }));

    expect(q("kbd-interactive-submit")).toBeNull();
    expect(respondMock).not.toHaveBeenCalled();
  });

  it("drops and cancels a prompt when its owning tab closes", async () => {
    openTabs.add("tab-a");
    openTabs.add("tab-b");
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...otpPrompt, owner: "tab-a:0" });
    await fire({ ...secondPrompt, owner: "tab-b:0" });
    expect(q("kbd-interactive-target")?.textContent).toContain("alice@bastion.example:22");

    closeTab("tab-a");

    expect(respondMock).toHaveBeenCalledTimes(1);
    expect(respondMock).toHaveBeenCalledWith("ki-1", null);
    // The other tab's prompt is now shown, untouched.
    expect(q("kbd-interactive-target")?.textContent).toContain("bob@db.internal:2222");
  });

  it("leaves other tabs' prompts open when an unrelated tab closes", async () => {
    openTabs.add("tab-a");
    openTabs.add("tab-b");
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...otpPrompt, owner: "tab-a:0" });

    closeTab("tab-b");

    expect(respondMock).not.toHaveBeenCalled();
    expect(q("kbd-interactive-submit")).not.toBeNull();
  });

  it("never cancels a prompt whose owner was not an open tab", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...otpPrompt, owner: "test-connection-1" });

    closeTab("test-connection-1");

    expect(respondMock).not.toHaveBeenCalled();
    expect(q("kbd-interactive-submit")).not.toBeNull();
  });
});

describe("promptOwnerTabId", () => {
  it("strips the retry count from a tab connect id", () => {
    expect(promptOwnerTabId("tab-1:0")).toBe("tab-1");
    expect(promptOwnerTabId("a:b:3")).toBe("a:b");
  });

  it("keeps an id without a retry count and maps no owner to null", () => {
    expect(promptOwnerTabId("probe")).toBe("probe");
    expect(promptOwnerTabId(null)).toBeNull();
    expect(promptOwnerTabId("")).toBeNull();
  });
});

describe("SshKeyboardInteractivePrompt — pauses its own connect's deadline (#5243)", () => {
  const TAB = "tab-ki";
  const deadline = () => useAppStore.getState().terminalConnectDeadline[TAB];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    emitPrompt = undefined;
    emitClosed = undefined;
    openTabs.clear();
    useAppStore.setState({
      terminalConnectDeadline: { [TAB]: { kind: "connecting", at: Date.now() + 90_000 } },
      terminalRetryCounters: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    useAppStore.setState({ terminalConnectDeadline: {} });
  });

  it("pauses the owning tab's deadline while open and resumes it on submit", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...secondPrompt, owner: `${TAB}:0` });
    expect(deadline()?.pausedBy).toEqual([secondPrompt.prompt_id]);

    type("kbd-interactive-input-0", "123456");
    click("kbd-interactive-submit");
    expect(deadline()?.pausedAt).toBeUndefined();
  });

  it("resumes the deadline when the backend closes the prompt", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...secondPrompt, owner: `${TAB}:0` });
    act(() => emitClosed?.({ prompt_id: secondPrompt.prompt_id }));
    expect(deadline()?.pausedAt).toBeUndefined();
  });

  // #7409: two tabs connect through one agent at once and the second one's
  // connect asks. The backend names the second tab as the owner; only its
  // deadline waits, and closing the first tab leaves the dialog open.
  it("follows the second of two connecting tabs when that one asked", async () => {
    const FIRST = "tab-first";
    useAppStore.setState({
      terminalConnectDeadline: {
        [FIRST]: { kind: "connecting", at: Date.now() + 90_000 },
        [TAB]: { kind: "connecting", at: Date.now() + 90_000 },
      },
    });
    openTabs.add(FIRST);
    openTabs.add(TAB);
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...agentPrompt, owner: `${TAB}:0` });

    expect(deadline()?.pausedBy).toEqual([agentPrompt.prompt_id]);
    expect(useAppStore.getState().terminalConnectDeadline[FIRST]?.pausedAt).toBeUndefined();

    closeTab(FIRST);
    expect(respondMock).not.toHaveBeenCalled();
    expect(q("kbd-interactive-submit")).not.toBeNull();

    closeTab(TAB);
    expect(respondMock).toHaveBeenCalledWith(agentPrompt.prompt_id, null);
  });

  it("leaves the deadline alone for another connect's prompt", async () => {
    render(<SshKeyboardInteractivePrompt />);
    await fire({ ...secondPrompt, owner: "tab-other:0" });
    expect(deadline()?.pausedAt).toBeUndefined();
  });
});
