import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { JumpHostConfig } from "@/types/connection";
import type { SettingsSchema } from "@/types/schema";
import type { StoredSecretsControl } from "@/components/DynamicForm/storedSecrets";
import { JumpHostSection } from "./JumpHostSection";
import { withTooltip } from "@/test/tooltip";

// #9447: hops reorder (Move up / Move down and the shared reorder keys), keep
// their card through a move or remove (stable keys), and Remove offers Undo
// through the shared undo toast.

const undoOffers: { message: string; description?: string; onUndo: () => void }[] = [];
vi.mock("@/utils/undoableDelete", () => ({
  showUndoToast: (message: string, opts: { onUndo: () => void; description?: string }) => {
    undoOffers.push({ message, description: opts.description, onUndo: opts.onUndo });
    return `undo-${undoOffers.length}`;
  },
}));

// A minimal SSH connection schema mirroring the real backend shape (field keys
// and types are what matter): the jump-host inline fields are sourced from it so
// the hop editor and the primary connection form render the same fields.
const SSH_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        {
          key: "host",
          label: "Host",
          fieldType: { type: "text" },
          required: true,
          placeholder: "example.com",
        },
        {
          key: "port",
          label: "Port",
          fieldType: { type: "port" },
          required: true,
          default: 22,
        },
        { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
      ],
    },
    {
      key: "authentication",
      label: "Authentication",
      fields: [
        {
          key: "authMethod",
          label: "Method",
          fieldType: {
            type: "select",
            options: [
              { value: "key", label: "SSH Key" },
              { value: "password", label: "Password" },
              { value: "agent", label: "SSH Agent" },
            ],
          },
          required: true,
          default: "key",
        },
        {
          key: "password",
          label: "Password",
          fieldType: { type: "password" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "password" },
        },
        {
          key: "keyPath",
          label: "Key Path",
          fieldType: { type: "filePath", kind: "file" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "key" },
        },
      ],
    },
  ],
};

// Mock the heavy KeyPathInput (pulls in SSH key validation / fs APIs). Honor the
// passed testIdPrefix so per-hop key-path fields stay addressable.
vi.mock("@/components/Settings/KeyPathInput", () => ({
  KeyPathInput: ({
    value,
    onChange,
    placeholder,
    testIdPrefix,
  }: {
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
    testIdPrefix?: string;
  }) => (
    <input
      data-testid={testIdPrefix}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  ),
}));

vi.mock("@/components/PasswordInput/PasswordInput", () => ({
  PasswordInput: ({
    value,
    onChange,
    placeholder,
    "data-testid": testId,
  }: {
    value: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    placeholder?: string;
    "data-testid"?: string;
  }) => (
    <input
      type="password"
      data-testid={testId}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
    />
  ),
}));

let container: HTMLDivElement;
let root: Root;

function query(testId: string, within: ParentNode = container): HTMLElement | null {
  return within.querySelector(`[data-testid="${testId}"]`);
}

function card(i: number): HTMLElement {
  return query(`jump-host-card-${i}`) as HTMLElement;
}

/**
 * Render a controlled section: every emitted chain is rendered back as the
 * new value, like the editor does. Returns the emitted chains.
 */
function renderControlled(
  initial: JumpHostConfig[] | undefined,
  storedHopSecrets?: StoredSecretsControl
): (JumpHostConfig[] | undefined)[] {
  const emitted: (JumpHostConfig[] | undefined)[] = [];
  const draw = (value: JumpHostConfig[] | undefined) => {
    act(() => {
      root.render(
        withTooltip(
          <JumpHostSection
            value={value}
            targetHost="target.internal"
            onChange={(next) => {
              emitted.push(next);
              draw(next);
            }}
            sshSchema={SSH_SCHEMA}
            storedHopSecrets={storedHopSecrets}
          />
        )
      );
    });
  };
  draw(initial);
  return emitted;
}

/** The last chain the section emitted. */
function last<T>(items: readonly T[]): T {
  return items[items.length - 1];
}

function click(el: HTMLElement | null) {
  act(() => {
    el?.click();
  });
}

function pressMoveKey(el: HTMLElement, key: "ArrowUp" | "ArrowDown") {
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        metaKey: true,
        shiftKey: true,
        bubbles: true,
      })
    );
  });
}

const HOP_A: JumpHostConfig = {
  host: "outer.example.com",
  port: 2222,
  username: "admin",
  authMethod: "key",
  keyPath: "~/.ssh/outer",
};
const HOP_B: JumpHostConfig = {
  host: "middle.example.com",
  port: 22,
  username: "ops",
  authMethod: "password",
  password: "typed-secret",
};
const HOP_C: JumpHostConfig = {
  host: "inner.example.com",
  port: 22,
  username: "root",
  authMethod: "agent",
};

describe("JumpHostSection — reorder and undoable remove (#9447)", () => {
  beforeEach(() => {
    undoOffers.length = 0;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers Move up / Move down named after the hop, only in a chain", () => {
    renderControlled([HOP_A]);
    expect(query("jump-host-move-up")).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    renderControlled([HOP_A, HOP_B]);
    const up0 = query("jump-host-move-up", card(0)) as HTMLButtonElement;
    const down0 = query("jump-host-move-down", card(0)) as HTMLButtonElement;
    const down1 = query("jump-host-move-down", card(1)) as HTMLButtonElement;
    expect(up0.disabled).toBe(true);
    expect(down0.disabled).toBe(false);
    expect(down1.disabled).toBe(true);
    expect(down0.getAttribute("aria-label")).toBe("Move Hop 1 (outer.example.com) down");
    expect(down0.getAttribute("aria-keyshortcuts")).toContain("Shift+ArrowDown");
  });

  it("Move down swaps the hop with the next one", () => {
    const emitted = renderControlled([HOP_A, HOP_B, HOP_C]);
    click(query("jump-host-move-down", card(0)));
    expect(last(emitted)).toEqual([HOP_B, HOP_A, HOP_C]);
    expect((query("jump-host-host-1") as HTMLInputElement).value).toBe("outer.example.com");
    expect(card(1).textContent).toContain("Hop 2 (intermediate)");
  });

  it("Move up swaps the hop with the previous one and keeps focus on the moved hop", () => {
    const emitted = renderControlled([HOP_A, HOP_B, HOP_C]);
    const up = query("jump-host-move-up", card(2)) as HTMLButtonElement;
    act(() => up.focus());
    click(up);
    expect(last(emitted)).toEqual([HOP_A, HOP_C, HOP_B]);
    expect(document.activeElement).toBe(query("jump-host-move-up", card(1)));
    // Moved to the top, Move up is off: focus goes to its Move down.
    click(query("jump-host-move-up", card(1)));
    expect(last(emitted)).toEqual([HOP_C, HOP_A, HOP_B]);
    expect(document.activeElement).toBe(query("jump-host-move-down", card(0)));
  });

  it("keeps each card on its hop: a move moves the card, not its contents", () => {
    renderControlled([HOP_A, HOP_B]);
    const cardA = card(0);
    click(query("jump-host-move-down", cardA));
    expect(card(1)).toBe(cardA);
  });

  it("the shared reorder keys move the hop from a button in its card", () => {
    const emitted = renderControlled([HOP_A, HOP_B]);
    const remove = query("jump-host-remove-0") as HTMLButtonElement;
    act(() => remove.focus());
    pressMoveKey(remove, "ArrowDown");
    expect(last(emitted)).toEqual([HOP_B, HOP_A]);
    expect(document.activeElement).toBe(query("jump-host-remove-1"));
  });

  it("leaves the reorder keys to a text field (they select text there)", () => {
    const emitted = renderControlled([HOP_A, HOP_B]);
    pressMoveKey(query("jump-host-host-0") as HTMLInputElement, "ArrowDown");
    expect(emitted).toEqual([]);
  });

  it("the stored-secret indicator follows the hop through a move", () => {
    const stored: StoredSecretsControl = {
      stored: ["ops@middle.example.com:22"],
      cleared: [],
      onClear: vi.fn(),
      onUndo: vi.fn(),
    };
    renderControlled([HOP_A, { ...HOP_B, password: "" }], stored);
    const indicator = () => container.querySelector('[data-testid$="-stored-secret"]');
    expect(card(1).contains(indicator())).toBe(true);
    click(query("jump-host-move-up", card(1)));
    expect(card(0).contains(indicator())).toBe(true);
    expect(card(1).contains(indicator())).toBe(false);
  });

  it("Remove is the shared danger Button, named after the hop", () => {
    renderControlled([HOP_A, HOP_B]);
    const remove = query("jump-host-remove-1") as HTMLButtonElement;
    expect(remove.className).toContain("ui-btn--danger");
    expect(remove.getAttribute("aria-label")).toBe("Remove Hop 2 (middle.example.com)");
  });

  it("removing a middle hop keeps the later hop's card", () => {
    renderControlled([HOP_A, HOP_B, HOP_C]);
    const cardC = card(2);
    click(query("jump-host-remove-1"));
    expect(card(1)).toBe(cardC);
  });

  it("Remove offers Undo, which restores every field of the hop, typed password included", () => {
    const emitted = renderControlled([HOP_A, HOP_B, HOP_C]);
    click(query("jump-host-remove-1"));
    expect(last(emitted)).toEqual([HOP_A, HOP_C]);
    expect(undoOffers.map((o) => [o.message, o.description])).toEqual([
      ["Hop 2 removed", "middle.example.com"],
    ]);
    act(() => undoOffers[0].onUndo());
    expect(last(emitted)).toEqual([HOP_A, HOP_B, HOP_C]);
    expect((query("jump-host-password-1") as HTMLInputElement).value).toBe("typed-secret");
  });

  it("Undo puts the hop back into the chain as edited since", () => {
    const emitted = renderControlled([HOP_A, HOP_B]);
    click(query("jump-host-remove-0"));
    click(query("jump-host-add-hop"));
    act(() => undoOffers[0].onUndo());
    expect(last(emitted)).toEqual([
      HOP_A,
      HOP_B,
      { host: "", port: 22, username: "", authMethod: "key" },
    ]);
  });

  it("removing the only hop turns jump hosts off, and Undo turns them back on", () => {
    const emitted = renderControlled([HOP_A]);
    click(query("jump-host-remove-0"));
    expect(last(emitted)).toBeUndefined();
    expect(undoOffers[0].message).toBe("Jump host removed");
    expect(undoOffers[0].description).toBe("outer.example.com");
    act(() => undoOffers[0].onUndo());
    expect(last(emitted)).toEqual([HOP_A]);
    expect(query("jump-host-enabled")?.getAttribute("aria-checked")).toBe("true");
  });

  it("draws the section's actions with the shared Button, both config helpers alike", () => {
    renderControlled([HOP_A]);
    const fill = query("jump-host-import-open") as HTMLButtonElement;
    expect(fill.className).toContain("ui-btn--ghost");
    expect(fill.className).toContain("ui-btn--xs");
    expect(fill.querySelector("svg")).toBeTruthy();
    const add = query("jump-host-add-hop") as HTMLButtonElement;
    expect(add.className).toContain("ui-btn--secondary");
    expect(container.querySelector(".jump-host__import, .jump-host__add-hop")).toBeNull();
    expect(container.querySelector(".jump-host__card-remove, .jump-host__term")).toBeNull();
  });
});
