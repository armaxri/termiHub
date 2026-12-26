/** A bare-word select from a backend schema says what its choice means (#6036). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { SettingsField } from "@/types/schema";
import { DynamicField } from "./DynamicField";

let container: HTMLDivElement;
let root: Root;
const byTestId = (id: string) =>
  container.ownerDocument.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const PARITY: SettingsField = {
  key: "parity",
  label: "Parity",
  fieldType: {
    type: "select",
    options: [
      { value: "none", label: "None" },
      { value: "odd", label: "Odd" },
      { value: "even", label: "Even" },
      { value: "mark", label: "Mark" },
    ],
  },
  required: true,
};

/** The SSH sign-in method, as the SSH backend's schema sends it (#7899). */
const SSH_AUTH: SettingsField = {
  key: "authMethod",
  label: "Method",
  fieldType: {
    type: "select",
    options: [
      { value: "key", label: "SSH key" },
      { value: "password", label: "Password" },
      { value: "agent", label: "SSH agent" },
      { value: "keyboard-interactive", label: "Keyboard-interactive (OTP / 2FA)" },
    ],
  },
  required: true,
};

/** Telnet's Login choice: the same key, other meanings. */
const TELNET_LOGIN: SettingsField = {
  key: "authMethod",
  label: "Login",
  fieldType: {
    type: "select",
    options: [
      { value: "none", label: "Manual" },
      { value: "password", label: "Auto-login (username & password)" },
    ],
  },
  required: true,
};

function render(field: SettingsField, value: string) {
  act(() =>
    root.render(withTooltip(<DynamicField field={field} value={value} onChange={vi.fn()} />))
  );
}

/** The text a screen reader gets as the element's description. */
function description(el: HTMLElement): string {
  return (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((ref) => document.getElementById(ref)?.textContent)
    .join(" ");
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a schema choice with plain words", () => {
  it("says what the chosen value means under the select", () => {
    render(PARITY, "even");
    expect(byTestId("field-parity-choice")?.textContent).toBe(
      "Must match the device. Even: one extra bit per character makes the count of 1s even."
    );
    render(PARITY, "none");
    expect(byTestId("field-parity-choice")?.textContent).toBe(
      "Must match the device; most devices use None."
    );
  });

  it("describes the select by the summary and the three lines", () => {
    render(PARITY, "odd");
    const said = description(byTestId("field-parity")!);
    expect(said).toContain("Odd: one extra bit per character makes the count of 1s odd.");
    expect(said).toContain("such as 7O1.");
  });

  it("shows the three lines in place under the line from its text disclosure", async () => {
    render(PARITY, "odd");
    const button = byTestId("field-parity-choice-about")!;
    // A text link, not the "?" glyph that opens a help tip (#6902).
    // Named by the field, never the value (#9105): "More about None" under
    // Parity and Flow control said nothing about which it explained.
    expect(button.textContent).toBe("More about parity");
    expect(button.getAttribute("aria-label")).toBeNull();
    expect(byTestId("field-parity-choice-help")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const tip = byTestId("field-parity-choice-help")!.textContent;
    expect(tip).toContain("characters arrive garbled or not at all.");
    expect(tip).toContain("such as 7O1.");
  });

  it("names the field, so None under Parity and Flow control tell apart (#9105)", () => {
    render(PARITY, "none");
    expect(byTestId("field-parity-choice-about")?.textContent).toBe("More about parity");
    render(
      {
        ...PARITY,
        key: "flowControl",
        label: "Flow control",
        fieldType: {
          type: "select",
          options: [
            { value: "none", label: "None" },
            { value: "hardware", label: "Hardware (RTS/CTS)" },
          ],
        },
      },
      "none"
    );
    expect(byTestId("field-flowControl-choice-about")?.textContent).toBe("More about flow control");
    expect(container.textContent).not.toContain("More about None");
  });

  it("a value it has no words for keeps the bare select", () => {
    render(PARITY, "mark");
    expect(byTestId("field-parity-choice")).toBeNull();
    expect(byTestId("field-parity-choice-about")).toBeNull();
  });

  it("other selects are unchanged", () => {
    render({ ...PARITY, key: "authMethod", label: "Auth" }, "none");
    expect(byTestId("field-authMethod-choice")).toBeNull();
  });
});

describe("the local Shell select (#6327)", () => {
  const SHELL: SettingsField = {
    key: "shell",
    label: "Shell",
    fieldType: {
      type: "select",
      options: [
        { value: "zsh", label: "zsh (default)", description: "/bin/zsh" },
        { value: "fish", label: "fish", description: "/opt/homebrew/bin/fish" },
        { value: "custom", label: "Custom..." },
      ],
    },
    required: true,
  };

  function open() {
    const trigger = byTestId("field-shell")!;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    return byTestId("field-shell-listbox")!;
  }

  it("shows each shell's path as secondary text in the list only", () => {
    render(SHELL, "zsh");
    expect(byTestId("field-shell")?.textContent).not.toContain("/bin/zsh");
    const descs = Array.from(open().querySelectorAll(".ui-select__item-desc")).map(
      (d) => d.textContent
    );
    expect(descs).toEqual(["/bin/zsh", "/opt/homebrew/bin/fish"]);
  });

  it("opens the list as wide as the field", () => {
    render(SHELL, "zsh");
    expect(open().hasAttribute("data-match-trigger-width")).toBe(true);
  });
});

describe("the SSH sign-in method (#7899)", () => {
  it("says what the chosen method means, with More about it", () => {
    render(SSH_AUTH, "agent");
    expect(byTestId("field-authMethod-choice")?.textContent).toBe(
      "Keys already loaded in your running ssh-agent (ssh-add)."
    );
    expect(byTestId("field-authMethod-choice-about")?.textContent).toBe("More about SSH agent");
    render(SSH_AUTH, "key");
    expect(description(byTestId("field-authMethod")!)).toContain("authorized_keys");
    // The Key path field's own hint says what a blank path tries (#8293).
    expect(description(byTestId("field-authMethod")!)).not.toContain("Leave Key path blank");
  });

  it("leaves telnet's Login choice without SSH words", () => {
    render(TELNET_LOGIN, "password");
    expect(byTestId("field-authMethod-choice")).toBeNull();
  });
});
