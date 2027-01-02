import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState, type ComponentProps } from "react";
import { createRoot, Root } from "react-dom/client";
import { QuickConnectBar } from "./QuickConnectBar";
import { QuickConnectError } from "./QuickConnectError";
import { withTooltip } from "@/test/tooltip";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import type { ConnectionConfig } from "@/types/terminal";
import type { QuickConnectDefaults } from "@/utils/quickConnect";

function sshEntry(overrides: Partial<SessionHistoryEntry> = {}): SessionHistoryEntry {
  return {
    dedupKey: "ssh:admin@prod:22",
    title: "admin@prod",
    connectionType: "ssh",
    config: { type: "ssh", config: { host: "prod", username: "admin", port: 22 } },
    firstUsed: 0,
    lastUsed: Date.now(),
    useCount: 3,
    pinned: false,
    promoted: false,
    ...overrides,
  };
}

type BarProps = Omit<ComponentProps<typeof QuickConnectBar>, "error" | "onErrorChange" | "errorId">;

/** The bar with its error line beside it, as Recent's toolbar strip owns them (#10255). */
function Bar(props: BarProps) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <QuickConnectBar {...props} error={error} onErrorChange={setError} errorId="qc-error" />
      {error !== null && <QuickConnectError id="qc-error" message={error} />}
    </>
  );
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function input(): HTMLInputElement {
  return query("quick-connect-input") as HTMLInputElement;
}

function typeInto(value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function focusInput() {
  act(() => {
    input().focus();
    input().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  });
}

function render(
  history: SessionHistoryEntry[],
  onConnect = vi.fn(),
  defaults?: QuickConnectDefaults
) {
  act(() => {
    root.render(withTooltip(<Bar history={history} onConnect={onConnect} defaults={defaults} />));
  });
  return onConnect;
}

function pressEnter() {
  act(() => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("QuickConnectBar", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("parses user@host and connects with an SSH config + derived title on submit", () => {
    const onConnect = render([]);
    typeInto("root@example.com");
    act(() => query("quick-connect-submit")?.click());
    expect(onConnect).toHaveBeenCalledTimes(1);
    const [config, title] = onConnect.mock.calls[0] as [ConnectionConfig, string];
    expect(config.type).toBe("ssh");
    expect(config.config).toMatchObject({ host: "example.com", port: 22, username: "root" });
    expect(title).toBe("root@example.com");
  });

  it("parses an explicit port from host:port", () => {
    const onConnect = render([]);
    typeInto("ops@gw:2222");
    act(() => query("quick-connect-submit")?.click());
    const [config] = onConnect.mock.calls[0] as [ConnectionConfig];
    expect(config.config).toMatchObject({ host: "gw", port: 2222 });
  });

  it("submits on Enter and clears the input afterward", () => {
    const onConnect = render([]);
    typeInto("ops@host1");
    act(() => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(input().value).toBe("");
  });

  it("shows the reason under the field and does not connect when the input has no host", () => {
    const onConnect = render([]);
    typeInto("   ");
    act(() => query("quick-connect-submit")?.click());
    expect(onConnect).not.toHaveBeenCalled();
    expect(query("quick-connect-error")?.textContent).toContain("Enter a host to connect to");
  });

  describe("inline validation (#9356)", () => {
    it("Enter on a bad port shows the reason inline and does not connect", () => {
      const onConnect = render([]);
      typeInto("ops@db01:99999");
      pressEnter();
      expect(onConnect).not.toHaveBeenCalled();
      const error = query("quick-connect-error");
      expect(error?.textContent).toBe("Port must be a number from 1 to 65535");
      expect(error?.getAttribute("role")).toBe("alert");
      expect(input().getAttribute("aria-invalid")).toBe("true");
      expect(input().getAttribute("aria-describedby")).toBe(error?.id);
      // The typed text stays so it can be corrected.
      expect(input().value).toBe("ops@db01:99999");
    });

    it("refuses a target with no user and no Default user", () => {
      const onConnect = render([]);
      typeInto("db01");
      pressEnter();
      expect(onConnect).not.toHaveBeenCalled();
      expect(query("quick-connect-error")?.textContent).toBe(
        "Add user@ or set a default user in Settings"
      );
    });

    it("clears the reason once the text changes", () => {
      render([]);
      typeInto("db 01");
      pressEnter();
      expect(query("quick-connect-error")).not.toBeNull();
      typeInto("ops@db01");
      expect(query("quick-connect-error")).toBeNull();
      expect(input().hasAttribute("aria-invalid")).toBe(false);
      expect(input().hasAttribute("aria-describedby")).toBe(false);
    });

    it("connects with the SSH key method and Settings' defaults", () => {
      const onConnect = render([], vi.fn(), {
        settings: { defaultUser: "deploy", defaultSshKeyPath: "~/.ssh/id_work" },
      });
      typeInto("db01");
      pressEnter();
      const [config] = onConnect.mock.calls[0] as [ConnectionConfig];
      expect(config.config).toMatchObject({
        host: "db01",
        port: 22,
        username: "deploy",
        authMethod: "key",
        keyPath: "~/.ssh/id_work",
      });
    });
  });

  it("does not render suggestions until the input is focused with a query", () => {
    render([sshEntry()]);
    expect(query("quick-connect-suggestions")).toBeNull();
    typeInto("prod");
    // Not focused yet → still no dropdown.
    expect(query("quick-connect-suggestions")).toBeNull();
  });

  it("shows matching SSH history suggestions when focused, filtering non-matches", () => {
    render([
      sshEntry(),
      sshEntry({ dedupKey: "ssh:me@stage:22", title: "me@stage" }),
      // A non-SSH entry must never appear in the SSH quick-connect suggestions.
      sshEntry({ dedupKey: "telnet:box:23", title: "box", connectionType: "telnet" }),
    ]);
    focusInput();
    typeInto("prod");
    const list = query("quick-connect-suggestions");
    expect(list).not.toBeNull();
    expect(query("quick-connect-suggestion-ssh:admin@prod:22")).not.toBeNull();
    expect(query("quick-connect-suggestion-ssh:me@stage:22")).toBeNull();
    expect(query("quick-connect-suggestion-telnet:box:23")).toBeNull();
  });

  it("matches suggestions diacritic-insensitively (#4372)", () => {
    render([sshEntry({ dedupKey: "ssh:jürgen@prod:22", title: "jürgen@prod" })]);
    focusInput();
    typeInto("jurgen");
    expect(query("quick-connect-suggestion-ssh:jürgen@prod:22")).not.toBeNull();
  });

  it("connects to the exact history entry when a suggestion is chosen", () => {
    const onConnect = render([sshEntry()]);
    focusInput();
    typeInto("prod");
    act(() => {
      query("quick-connect-suggestion-ssh:admin@prod:22")?.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true })
      );
    });
    expect(onConnect).toHaveBeenCalledWith(
      { type: "ssh", config: { host: "prod", username: "admin", port: 22 } },
      "admin@prod"
    );
  });

  it("cancels the pending blur timer on unmount (no state update after teardown)", () => {
    vi.useFakeTimers();
    try {
      render([sshEntry()]);
      focusInput();
      const beforeBlur = vi.getTimerCount();
      // Blur (focusout) arms the 120ms delayed setFocused(false) timer.
      act(() => {
        input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      // Exactly one new timer (the blur timer) must be armed.
      expect(vi.getTimerCount()).toBe(beforeBlur + 1);
      // Unmount before the 120ms delay elapses. Without the unmount cleanup the
      // blur timer would survive and fire setFocused(false) after teardown.
      act(() => root.unmount());
      // The cleanup must have cancelled the pending blur timer, leaving no more
      // than the pre-blur baseline of unrelated timers.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(beforeBlur);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("closing (#8179)", () => {
    function renderClosable(onClose = vi.fn()) {
      act(() => {
        root.render(withTooltip(<Bar history={[]} onConnect={vi.fn()} onClose={onClose} />));
      });
      return onClose;
    }
    function blurAndWait() {
      act(() => {
        input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      act(() => vi.advanceTimersByTime(200));
    }

    it("closes when an empty field loses focus", () => {
      vi.useFakeTimers();
      try {
        const onClose = renderClosable();
        focusInput();
        blurAndWait();
        expect(onClose).toHaveBeenCalledWith("blur");
      } finally {
        vi.useRealTimers();
      }
    });

    it("stays open when the field loses focus with text typed", () => {
      vi.useFakeTimers();
      try {
        const onClose = renderClosable();
        focusInput();
        typeInto("me@host");
        blurAndWait();
        expect(onClose).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows its Connect button only once something is typed", () => {
      renderClosable();
      expect(query("quick-connect-submit")).toBeNull();
      typeInto("me@host");
      expect(query("quick-connect-submit")).not.toBeNull();
    });

    it("closes with reason connect after a submit", () => {
      const onClose = renderClosable();
      typeInto("me@host");
      act(() => (query("quick-connect-submit") as HTMLButtonElement).click());
      expect(onClose).toHaveBeenCalledWith("connect");
    });
  });

  describe("WAI-ARIA combobox pattern (#4330)", () => {
    const HISTORY = [
      sshEntry(),
      sshEntry({ dedupKey: "ssh:admin@prod2:22", title: "admin@prod2" }),
    ];

    function keydown(key: string) {
      act(() => {
        input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    }
    function options(): HTMLElement[] {
      return Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
    }

    it("is a collapsed combobox until suggestions show", () => {
      render(HISTORY);
      expect(input().getAttribute("role")).toBe("combobox");
      expect(input().getAttribute("aria-autocomplete")).toBe("list");
      expect(input().getAttribute("aria-expanded")).toBe("false");
      expect(input().getAttribute("aria-controls")).toBeTruthy();
    });

    it("expands and points aria-controls at the suggestion listbox", () => {
      render(HISTORY);
      focusInput();
      typeInto("prod");
      const list = query("quick-connect-suggestions") as HTMLElement;
      expect(input().getAttribute("aria-expanded")).toBe("true");
      expect(input().getAttribute("aria-controls")).toBe(list.id);
    });

    it("moves aria-activedescendant through the suggestions with the arrow keys", () => {
      render(HISTORY);
      focusInput();
      typeInto("prod");
      expect(input().hasAttribute("aria-activedescendant")).toBe(false);

      keydown("ArrowDown");
      const [first, second] = options();
      expect(first.id).toBeTruthy();
      expect(first.getAttribute("aria-selected")).toBe("true");
      expect(input().getAttribute("aria-activedescendant")).toBe(first.id);

      keydown("ArrowDown");
      expect(second.id).not.toBe(first.id);
      expect(second.getAttribute("aria-selected")).toBe("true");
      expect(first.getAttribute("aria-selected")).toBe("false");
      expect(input().getAttribute("aria-activedescendant")).toBe(second.id);

      keydown("ArrowUp");
      expect(input().getAttribute("aria-activedescendant")).toBe(first.id);
    });

    it("pages through the suggestions with Page Up / Page Down, stopping at the ends (#9918)", () => {
      render(HISTORY);
      focusInput();
      typeInto("prod");
      const selected = () => options().findIndex((o) => o.getAttribute("aria-selected") === "true");
      keydown("PageDown");
      expect(selected()).toBe(options().length - 1);
      keydown("PageDown");
      expect(selected()).toBe(options().length - 1);
      keydown("PageUp");
      expect(selected()).toBe(0);
      keydown("PageUp");
      expect(selected()).toBe(0);
    });

    it("Enter connects the highlighted suggestion instead of parsing the typed text", () => {
      const onConnect = render(HISTORY);
      focusInput();
      typeInto("prod");
      keydown("ArrowDown");
      keydown("ArrowDown");
      keydown("Enter");
      expect(onConnect).toHaveBeenCalledTimes(1);
      expect(onConnect.mock.calls[0][1]).toBe("admin@prod2");
    });
  });
});
