import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { LargePasteDialog } from "./LargePasteDialog";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const baseProps = {
  open: true,
  charCount: 12345,
  onConfirm: () => {},
  onCancel: () => {},
};

describe("LargePasteDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders nothing when closed", () => {
    render(<LargePasteDialog {...baseProps} open={false} />);
    expect(document.querySelector('[data-testid="large-paste-dialog"]')).toBeNull();
  });

  it("renders through the Modal primitive and shows the formatted char count", () => {
    render(<LargePasteDialog {...baseProps} />);
    const dialog = document.querySelector('[data-testid="large-paste-dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog!.classList.contains("ui-modal")).toBe(true);
    // The component groups the count with `toLocaleString()`, so the separator
    // is locale-dependent ("12,345" in en-US, "12.345" in en-DE). Assert against
    // the same locale-formatted value rather than a hard-coded US separator so
    // the test passes regardless of the runner's default locale.
    expect(dialog!.textContent).toContain(baseProps.charCount.toLocaleString());
  });

  it("names the target count for a multi-line broadcast paste (#3443)", () => {
    const onConfirm = vi.fn();
    render(<LargePasteDialog {...baseProps} broadcastTargetCount={4} onConfirm={onConfirm} />);
    const dialog = document.querySelector('[data-testid="large-paste-dialog"]');
    expect(dialog!.textContent).toContain("Paste to 4 terminals?");
    expect(dialog!.textContent).toContain("will be sent to 4 terminals at once");
    const confirm = document.querySelector(
      '[data-testid="large-paste-confirm"]'
    ) as HTMLButtonElement;
    expect(confirm.textContent).toContain("Paste to 4 terminals");
    act(() => confirm.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("asks a question naming the size for a single target, like the other kinds (#8365)", () => {
    render(<LargePasteDialog {...baseProps} broadcastTargetCount={1} />);
    const dialog = document.querySelector('[data-testid="large-paste-dialog"]');
    expect(dialog!.textContent).toContain(
      `Paste ${baseProps.charCount.toLocaleString()} characters into this terminal?`
    );
    expect(dialog!.textContent).not.toContain("Large paste");
    expect(dialog!.textContent).not.toContain("Are you sure");
    // The warning glyph, as on every other paste confirmation.
    expect(document.querySelector('[data-testid="large-paste-title-icon"]')).not.toBeNull();
  });

  describe("names the broadcast reach for every kind (#9115)", () => {
    const LONG = "x".repeat(6000);
    const CASES = [
      {
        kind: "control-chars",
        text: "a\x1b[201~b",
        many: "Paste control characters to 3 terminals?",
      },
      {
        kind: "large",
        text: LONG,
        many: `Paste ${(6000).toLocaleString()} characters to 3 terminals?`,
      },
      { kind: "broadcast", text: "a\nb\n", many: "Paste to 3 terminals?" },
    ] as const;

    function confirmButton(): HTMLButtonElement {
      return document.querySelector('[data-testid="large-paste-confirm"]') as HTMLButtonElement;
    }
    const body = () =>
      document.querySelector('[data-testid="large-paste-dialog"]')!.textContent ?? "";

    for (const c of CASES) {
      it(`${c.kind} to 3 terminals names the reach with a danger button`, () => {
        render(
          <LargePasteDialog
            {...baseProps}
            charCount={c.text.length}
            broadcastTargetCount={3}
            details={{ kind: c.kind, text: c.text, targetName: "Build Box" }}
          />
        );
        expect(body()).toContain(c.many);
        expect(body()).not.toContain("Build Box");
        expect(confirmButton().textContent).toBe("Paste to 3 terminals");
        expect(confirmButton().className).toContain("ui-btn--danger");
        // "multi-line" only for text with a line break.
        expect(body().includes("multi-line")).toBe(c.text.includes("\n"));
      });
    }

    for (const c of CASES.filter((k) => k.kind !== "broadcast")) {
      it(`${c.kind} to 1 terminal names the terminal with a primary button`, () => {
        render(
          <LargePasteDialog
            {...baseProps}
            charCount={c.text.length}
            broadcastTargetCount={1}
            details={{ kind: c.kind, text: c.text, targetName: "Build Box" }}
          />
        );
        expect(body()).toContain("Build Box");
        expect(body()).not.toContain("terminals");
        expect(confirmButton().textContent).toBe("Paste");
        expect(confirmButton().className).not.toContain("ui-btn--danger");
      });
    }

    it("multi-line to 1 terminal names the terminal with a primary button", () => {
      render(
        <LargePasteDialog
          {...baseProps}
          details={{ kind: "multi-line", text: "a\nb\n", targetName: "Build Box" }}
        />
      );
      expect(body()).toContain("into Build Box?");
      expect(confirmButton().className).not.toContain("ui-btn--danger");
    });
  });

  it("Paste button fires onConfirm", () => {
    const onConfirm = vi.fn();
    render(<LargePasteDialog {...baseProps} onConfirm={onConfirm} />);
    act(() => {
      (document.querySelector('[data-testid="large-paste-confirm"]') as HTMLElement).click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Cancel button fires onCancel", () => {
    const onCancel = vi.fn();
    render(<LargePasteDialog {...baseProps} onCancel={onCancel} />);
    act(() => {
      (document.querySelector('[data-testid="large-paste-cancel"]') as HTMLElement).click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
  describe("multi-line paste with bracketed paste off (#6748)", () => {
    const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    const props = {
      ...baseProps,
      charCount: text.length,
      details: { kind: "multi-line" as const, text, targetName: "router-1" },
    };
    const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

    it("names the line count and terminal and says the lines run", () => {
      render(<LargePasteDialog {...props} />);
      const dialog = byId("large-paste-dialog");
      expect(dialog.textContent).toContain("Paste 12 lines into router-1?");
      expect(dialog.textContent).toContain("each line runs as a command as it arrives");
    });

    it("previews every line, numbered, so all the lines asked about can be read (#10230)", () => {
      render(<LargePasteDialog {...props} />);
      expect(byId("large-paste-preview").textContent).toBe(
        Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n")
      );
      const numbers = [
        ...document.querySelectorAll<HTMLElement>('[data-testid="large-paste-preview-line"]'),
      ].map((el) => el.dataset.line);
      expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
      expect(byId("large-paste-more")).toBeNull();
    });

    it("caps a huge paste's preview and says how many lines are not shown (#10230)", () => {
      const huge = Array.from({ length: 620 }, (_, i) => `line ${i + 1}`).join("\n");
      render(<LargePasteDialog {...props} details={{ ...props.details, text: huge }} />);
      expect(document.querySelectorAll('[data-testid="large-paste-preview-line"]')).toHaveLength(
        500
      );
      expect(byId("large-paste-more").textContent).toBe("…and 120 more lines not shown");
    });

    it("wraps each preview line as its own block so a long line visibly continues (#8498)", () => {
      const long = " description uplink to core-switch-2 (rack B4, patch panel 12, port 7)";
      render(
        <LargePasteDialog
          {...props}
          details={{ ...props.details, text: `interface Gi0/1\n${long}\nexit` }}
        />
      );
      const lines = [...document.querySelectorAll('[data-testid="large-paste-preview-line"]')].map(
        (el) => el.textContent
      );
      expect(lines).toEqual(["interface Gi0/1\n", `${long}\n`, "exit"]);
      expect(byId("large-paste-preview").textContent).toBe(`interface Gi0/1\n${long}\nexit`);
    });

    it("pastes as one line", () => {
      const onConfirmOneLine = vi.fn();
      render(<LargePasteDialog {...props} onConfirmOneLine={onConfirmOneLine} />);
      act(() => byId("large-paste-one-line").click());
      expect(onConfirmOneLine).toHaveBeenCalledTimes(1);
    });

    it("disables paste as one line for an over-long paste and says why (#8365)", () => {
      const long = "a\n" + "x".repeat(6000);
      render(
        <LargePasteDialog
          {...props}
          details={{ kind: "multi-line", text: long }}
          onConfirmOneLine={vi.fn()}
        />
      );
      const button = byId("large-paste-one-line") as HTMLButtonElement;
      expect(button.getAttribute("aria-disabled")).toBe("true");
      const reason = byId("large-paste-one-line-reason");
      // One short line (#9863), not a six-line column beside the buttons.
      expect(reason.textContent).toBe("Too long to join into one line (over 5,000 characters).");
      expect(button.getAttribute("aria-describedby")).toBe(reason.id);
    });

    it("says no reason while paste as one line is on", () => {
      render(<LargePasteDialog {...props} onConfirmOneLine={vi.fn()} />);
      expect((byId("large-paste-one-line") as HTMLButtonElement).disabled).toBe(false);
      expect(document.querySelector('[data-testid="large-paste-one-line-reason"]')).toBeNull();
    });

    it("keeps the target name whole in the title (#8365)", () => {
      render(<LargePasteDialog {...props} />);
      const name = byId("large-paste-dialog").querySelector(".ui-confirm__name");
      expect(name?.textContent).toBe("router-1");
    });

    it("turns the warning off only when pasting with Don't ask again ticked", () => {
      const onDisable = vi.fn();
      const onConfirm = vi.fn();
      render(
        <LargePasteDialog {...props} onConfirm={onConfirm} onDisableMultiLineWarning={onDisable} />
      );
      act(() => byId("large-paste-dont-ask-again").click());
      act(() => byId("large-paste-cancel").click());
      expect(onDisable).not.toHaveBeenCalled();
      act(() => byId("large-paste-confirm").click());
      expect(onDisable).toHaveBeenCalledTimes(1);
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it("focuses Cancel by default", async () => {
      render(<LargePasteDialog {...props} />);
      await act(async () => {
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      });
      expect(document.activeElement).toBe(byId("large-paste-cancel"));
    });

    it("asks with the line count and target in the large-paste case (#8365)", () => {
      render(
        <LargePasteDialog
          {...props}
          details={{ kind: "large", text: text + "\n", targetName: "router-1" }}
        />
      );
      const dialog = byId("large-paste-dialog");
      expect(dialog.textContent).toContain("Paste 12 lines into router-1?");
      expect(dialog.textContent).toContain("Pastes over");
      expect(dialog.textContent).not.toContain("Are you sure");
      expect(dialog.querySelector(".ui-confirm__name")?.textContent).toBe("router-1");
      expect(document.querySelector('[data-testid="large-paste-dont-ask-again"]')).toBeNull();
    });

    it("falls back to this terminal without a target name", () => {
      render(<LargePasteDialog {...props} details={{ kind: "large", text: text + "\n" }} />);
      expect(byId("large-paste-dialog").textContent).toContain(
        "Paste 12 lines into this terminal?"
      );
    });
  });

  describe("control characters in a paste (#7758)", () => {
    const text = "echo hi\x1b[201~\nrm -rf ~\x03";
    const props = {
      ...baseProps,
      charCount: text.length,
      details: { kind: "control-chars" as const, text, targetName: "router-1" },
    };
    const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

    it("says the paste holds control characters", () => {
      render(<LargePasteDialog {...props} />);
      expect(byId("large-paste-dialog").textContent).toContain("control characters");
    });

    it("shows the control characters visibly in the preview", () => {
      render(<LargePasteDialog {...props} />);
      const preview = byId("large-paste-preview");
      expect(preview.textContent).toBe("echo hi\u241b[201~\nrm -rf ~^C");
      expect(preview.textContent).not.toContain("\x1b");
      expect(preview.querySelectorAll(".large-paste__control")).toHaveLength(2);
    });

    it("leaves paste as one line out for a single-line paste (#8365)", () => {
      render(
        <LargePasteDialog
          {...props}
          details={{ kind: "control-chars", text: "uptime\x03" }}
          onConfirmOneLine={vi.fn()}
        />
      );
      expect(document.querySelector('[data-testid="large-paste-one-line"]')).toBeNull();
    });

    it("previews a single-line paste too", () => {
      render(
        <LargePasteDialog {...props} details={{ kind: "control-chars", text: "uptime\x03" }} />
      );
      expect(byId("large-paste-preview").textContent).toBe("uptime^C");
    });

    it("names the lines with control characters below line 5 and marks them (#10230)", () => {
      const lines = Array.from({ length: 11 }, (_, i) =>
        i === 8 ? "printf ok\x1b[201~reload" : i === 10 ? "y\x03" : `line ${i + 1}`
      );
      const text = lines.join("\n");
      render(
        <LargePasteDialog {...props} charCount={text.length} details={{ ...props.details, text }} />
      );
      expect(byId("large-paste-dialog").textContent).toContain(
        "This paste holds control characters on lines 9 and 11"
      );
      const rows = [
        ...document.querySelectorAll<HTMLElement>('[data-testid="large-paste-preview-line"]'),
      ];
      expect(rows).toHaveLength(11);
      const marked = rows.filter((r) => r.classList.contains("large-paste__line--control"));
      expect(marked.map((r) => r.dataset.line)).toEqual(["9", "11"]);
      expect(rows[8].textContent).toBe("printf ok\u241b[201~reload\n");
      expect(rows[8].querySelector(".large-paste__control")?.textContent).toBe("\u241b");
    });

    it("leaves the line numbers out of a single-line paste's message", () => {
      render(
        <LargePasteDialog
          {...props}
          details={{ kind: "control-chars", text: "uptime\x03", targetName: "router-1" }}
        />
      );
      expect(byId("large-paste-dialog").textContent).toContain(
        "This paste holds control characters, shown below"
      );
    });

    it("offers paste without control characters", () => {
      const onStrip = vi.fn();
      render(<LargePasteDialog {...props} onConfirmWithoutControlChars={onStrip} />);
      act(() => byId("large-paste-strip-control").click());
      expect(onStrip).toHaveBeenCalledTimes(1);
    });

    it("does not offer the multi-line opt-out", () => {
      render(<LargePasteDialog {...props} onDisableMultiLineWarning={vi.fn()} />);
      expect(document.querySelector('[data-testid="large-paste-dont-ask-again"]')).toBeNull();
    });
  });
});
