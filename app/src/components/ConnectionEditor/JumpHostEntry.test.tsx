import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useState } from "react";
import { createRoot, Root } from "react-dom/client";
import { JumpHostEntry } from "./JumpHostEntry";
import { checkA11y } from "@/test/axe";
import { pressRadioArrow } from "@/test/radioKeyboard";
import { withTooltip } from "@/test/tooltip";
import type { JumpHostConfig } from "@/types/connection";
import type { SavedConnectionOption } from "@/utils/jumpHost";
import type { SettingsField } from "@/types/schema";

function hop(overrides: Partial<JumpHostConfig> = {}): JumpHostConfig {
  return {
    host: "",
    port: 22,
    username: "",
    authMethod: "password",
    ...overrides,
  };
}

const SAVED: SavedConnectionOption[] = [
  { id: "conn-a", label: "Prod / bastion" },
  { id: "conn-b", label: "Staging / jump" },
];

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

interface RenderOpts {
  hop: JumpHostConfig;
  saved?: SavedConnectionOption[];
}

function render({ hop: h, saved = SAVED }: RenderOpts, onChange = vi.fn()) {
  act(() => {
    root.render(
      // fields=[] keeps the inline branch free of the shared schema-driven
      // DynamicField, isolating this test to JumpHostEntry's own source/mode logic.
      withTooltip(
        <JumpHostEntry hop={h} index={0} fields={[]} onChange={onChange} savedConnections={saved} />
      )
    );
  });
  return onChange;
}

describe("JumpHostEntry", () => {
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

  it("starts in inline mode when the hop has no connectionId", () => {
    render({ hop: hop() });
    expect(query("jump-host-source-inline-0")?.getAttribute("aria-checked")).toBe("true");
    expect(query("jump-host-source-saved-0")?.getAttribute("aria-checked")).toBe("false");
    // No saved-connection dropdown while inline.
    expect(query("jump-host-connection-0")).toBeNull();
  });

  it("renders the saved-connection dropdown in saved mode", () => {
    render({ hop: hop({ connectionId: "conn-a" }) });
    expect(query("jump-host-source-saved-0")?.getAttribute("aria-checked")).toBe("true");
    expect(query("jump-host-source-inline-0")?.getAttribute("aria-checked")).toBe("false");
    expect(query("jump-host-connection-0")).not.toBeNull();
  });

  it("says what each source means, and more in its help (#6036)", async () => {
    render({ hop: hop() });
    expect(query("jump-host-source-saved-0")?.textContent).toContain("An SSH connection you saved");
    expect(query("jump-host-source-inline-0")?.textContent).toContain(
      "Type this hop's details here"
    );
    // The chosen source says what it means for this connection.
    expect(query("jump-host-source-chosen-0")?.textContent).toBe(
      "Only this connection uses these details. Saved connections are not affected."
    );
    await act(async () => {
      query("jump-host-source-saved-0")!.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    // The tooltip is portalled out of the container.
    const help = document.querySelector('[data-testid="jump-host-source-saved-0-help"]');
    expect(help?.textContent).toContain("every connection going through it changes too.");
  });

  it("an unavailable saved source keeps its reason, not the help", () => {
    render({ hop: hop(), saved: [] });
    const saved = query("jump-host-source-saved-0")!;
    expect(saved.getAttribute("title")).toBe("No saved SSH connections to reference");
    expect(saved.textContent).toContain("An SSH connection you saved");
    // Its reason is its tooltip; the help would open a second one.
    const said = (saved.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((ref) => document.getElementById(ref)?.textContent)
      .join(" ");
    expect(said).not.toContain("every connection going through it changes too");
  });

  it("disables the Saved-connection option when no SSH connections exist", () => {
    render({ hop: hop(), saved: [] });
    expect((query("jump-host-source-saved-0") as HTMLButtonElement).disabled).toBe(true);
    // The inline option is always selectable.
    expect((query("jump-host-source-inline-0") as HTMLButtonElement).disabled).toBe(false);
  });

  it("switching to saved defaults to the first connection and clears inline fields", () => {
    const onChange = render({ hop: hop({ host: "old", username: "u" }) });
    act(() => query("jump-host-source-saved-0")?.click());
    expect(onChange).toHaveBeenCalledWith({ connectionId: "conn-a", host: "", username: "" });
  });

  it("switching to inline clears the connectionId reference", () => {
    const onChange = render({ hop: hop({ connectionId: "conn-a" }) });
    act(() => query("jump-host-source-inline-0")?.click());
    expect(onChange).toHaveBeenCalledWith({ connectionId: undefined });
  });

  it("switching to saved skips an ambiguous first option (#3602)", () => {
    const saved = [{ id: "dup", label: "dup", ambiguous: true }, ...SAVED];
    const onChange = render({ hop: hop(), saved });
    act(() => query("jump-host-source-saved-0")?.click());
    expect(onChange).toHaveBeenCalledWith({ connectionId: "conn-a", host: "", username: "" });
  });

  it("warns when the referenced id is held by several connection files (#3602)", () => {
    const saved = [{ id: "dup", label: "dup", ambiguous: true }, ...SAVED];
    render({ hop: hop({ connectionId: "dup" }), saved });
    expect(query("jump-host-ambiguous-0")?.textContent).toMatch(/more than one connection file/);
  });

  it("shows no ambiguity warning for a unique reference", () => {
    render({ hop: hop({ connectionId: "conn-a" }) });
    expect(query("jump-host-ambiguous-0")).toBeNull();
  });

  it("clicking the already-active source is a no-op", () => {
    const onChange = render({ hop: hop({ connectionId: "conn-a" }) });
    act(() => query("jump-host-source-saved-0")?.click());
    expect(onChange).not.toHaveBeenCalled();
  });

  describe("source selector semantics", () => {
    it("is a named radiogroup of radios from the shared primitive", () => {
      render({ hop: hop() });
      const saved = query("jump-host-source-saved-0") as HTMLElement;
      const group = saved.closest('[role="radiogroup"]') as HTMLElement;
      expect(group).not.toBeNull();
      expect(group.getAttribute("aria-label")).toBe("Jump host source");
      expect(group.classList.contains("ui-radio-group--cards")).toBe(true);
      expect(saved.getAttribute("role")).toBe("radio");
      expect(query("jump-host-source-inline-0")?.getAttribute("role")).toBe("radio");
    });

    it("is a single tab stop with arrow-key selection", async () => {
      const onChange = render({ hop: hop() });
      const inline = query("jump-host-source-inline-0") as HTMLElement;
      const saved = query("jump-host-source-saved-0") as HTMLElement;
      // Roving tabindex: the radios are never all independent tab stops.
      const stops = [inline, saved].filter((el) => el.getAttribute("tabindex") === "0");
      expect(stops.length).toBeLessThanOrEqual(1);
      act(() => inline.focus());
      await pressRadioArrow(inline, "ArrowLeft");
      expect(document.activeElement).toBe(saved);
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "conn-a" }));
    });

    it("has no a11y violations", async () => {
      render({ hop: hop({ connectionId: "conn-a" }) });
      expect(await checkA11y(container)).toHaveNoViolations();
    });
  });
});

/** The hop target fields, as the SSH schema gives them (#9357). */
const TARGET_FIELDS: SettingsField[] = [
  { key: "host", label: "Host", fieldType: { type: "text" }, required: true },
  { key: "port", label: "Port", fieldType: { type: "number", min: 1, max: 65535 }, required: true },
  { key: "username", label: "Username", fieldType: { type: "text" }, required: true },
];

/** A hop editor that merges each patch, as JumpHostSection does. */
function StatefulHop({ initial }: { initial: JumpHostConfig }) {
  const [h, setH] = useState(initial);
  return withTooltip(
    <JumpHostEntry
      hop={h}
      index={0}
      fields={TARGET_FIELDS}
      onChange={(patch) => setH((prev) => ({ ...prev, ...patch }))}
      savedConnections={[]}
    />
  );
}

describe("JumpHostEntry host split (#9357)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const input = (testId: string) => query(testId) as HTMLInputElement;

  async function blurHostWith(value: string) {
    const host = input("jump-host-host-0");
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(
        host,
        value
      );
      host.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.dispatchEvent(new Event("focusout", { bubbles: true }));
    });
  }

  it("splits user@host:port into Host, Port and an empty Username", async () => {
    act(() => root.render(<StatefulHop initial={hop()} />));
    await blurHostWith("ops@bastion:2222");

    expect(input("jump-host-host-0").value).toBe("bastion");
    expect(input("jump-host-port-0").value).toBe("2222");
    expect(input("jump-host-username-0").value).toBe("ops");
  });

  it("drops an ssh:// scheme and keeps a filled Username, saying so", async () => {
    act(() => root.render(<StatefulHop initial={hop({ username: "root" })} />));
    await blurHostWith("ssh://ops@bastion");

    expect(input("jump-host-host-0").value).toBe("bastion");
    expect(input("jump-host-port-0").value).toBe("22");
    expect(input("jump-host-username-0").value).toBe("root");
    expect(query("jump-host-username-0-kept-user")?.textContent).toBe(
      "Kept user root; the host you typed named ops."
    );
  });
});
