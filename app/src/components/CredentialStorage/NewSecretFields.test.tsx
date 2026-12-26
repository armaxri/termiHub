import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { NewSecretFields, type NewSecretFieldsProps } from "./NewSecretFields";

let container: HTMLDivElement;
let root: Root;

type Props = Partial<NewSecretFieldsProps> & { secret: string; confirm: string };

function render(props: Props) {
  act(() => {
    root.render(
      <NewSecretFields
        onSecretChange={() => {}}
        onConfirmChange={() => {}}
        kind="password"
        noun="master password"
        testIdPrefix="t"
        {...props}
      />
    );
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const labels = () => [...container.querySelectorAll("label")].map((l) => l.textContent);

describe("NewSecretFields (#8645)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("labels the pair New <noun> / Confirm <noun>", () => {
    render({ secret: "", confirm: "" });
    expect(labels()).toEqual(["New master password", "Confirm master password"]);
  });

  it("asks for a new password in both fields", () => {
    render({ secret: "", confirm: "" });
    expect(q("t-input")?.getAttribute("autocomplete")).toBe("new-password");
    expect(q("t-confirm-input")?.getAttribute("autocomplete")).toBe("new-password");
  });

  describe("live hint", () => {
    it("states the minimum before anything is typed", () => {
      render({ secret: "", confirm: "", min: 8 });
      expect(q("t-hint")?.textContent).toBe(
        "Use at least 8 characters. A longer passphrase is stronger."
      );
      expect(q("t-hint")?.hasAttribute("data-met")).toBe(false);
    });

    it("counts down while too short", () => {
      render({ secret: "abcde", confirm: "", min: 8 });
      expect(q("t-hint")?.textContent).toBe("3 more characters needed (at least 8).");
      render({ secret: "abcdefg", confirm: "", min: 8 });
      expect(q("t-hint")?.textContent).toBe("1 more character needed (at least 8).");
    });

    it("says when the minimum is met", () => {
      render({ secret: "abcdefgh", confirm: "", min: 8 });
      expect(q("t-hint")?.textContent).toBe(
        "Meets the 8-character minimum. A longer passphrase is stronger."
      );
      expect(q("t-hint")?.hasAttribute("data-met")).toBe(true);
    });

    it("shows the strength meter only once the minimum is met", () => {
      render({ secret: "short", confirm: "", min: 12, strength: true, kind: "passphrase" });
      expect(q("t-strength")).toBeNull();
      expect(q("t-hint")?.textContent).toBe("7 more characters needed (at least 12).");
      render({
        secret: "correct horse battery staple",
        confirm: "",
        min: 12,
        strength: true,
        kind: "passphrase",
      });
      expect(q("t-strength")?.textContent).toBe("Strong passphrase.");
    });

    it("never claims a minimum it does not enforce", () => {
      render({ secret: "abc", confirm: "", strength: true, optional: true, kind: "passphrase" });
      expect(q("t-strength")?.dataset.strength).toBe("weak");
      expect(container.textContent).not.toMatch(/at least \d+/);
    });

    it("has no hint without a minimum or meter", () => {
      render({ secret: "x", confirm: "" });
      expect(q("t-hint")).toBeNull();
      expect(q("t-input")?.hasAttribute("aria-describedby")).toBe(false);
    });
  });

  describe("mismatch timing", () => {
    it("stays quiet while the confirmation is a prefix", () => {
      render({ secret: "secret12", confirm: "secr" });
      expect(q("t-mismatch")).toBeNull();
    });

    it("shows once the confirmation stops being a prefix", () => {
      render({ secret: "secret12", confirm: "secx" });
      expect(q("t-mismatch")?.textContent).toBe("Passwords do not match.");
    });

    it("uses the passphrase wording for a passphrase", () => {
      render({ secret: "secret12", confirm: "x", kind: "passphrase" });
      expect(q("t-mismatch")?.textContent).toBe("Passphrases do not match.");
    });

    it("does not repeat the live mismatch as the submit error", () => {
      render({ secret: "secret12", confirm: "x", error: "Passwords do not match." });
      expect(q("t-error")).toBeNull();
      render({ secret: "secret12", confirm: "secret", error: "Passwords do not match." });
      expect(q("t-error")?.textContent).toContain("Passwords do not match.");
    });
  });

  it("shows the warning callout above the fields", () => {
    render({ secret: "", confirm: "", warning: "Cannot be recovered." });
    expect(q("t-warning")?.textContent).toBe("Cannot be recovered.");
    expect(q("t-warning")?.getAttribute("role")).toBe("note");
  });

  it("hides the confirmation of an optional secret until something is typed", () => {
    render({ secret: "", confirm: "", optional: true, noun: "passphrase", emptyHint: "None." });
    expect(labels()).toEqual(["New passphrase (optional)"]);
    expect(q("t-hint")?.textContent).toBe("None.");
    render({ secret: "a", confirm: "", optional: true, noun: "passphrase" });
    expect(labels()).toEqual(["New passphrase (optional)", "Confirm passphrase"]);
  });

  it("shows a live checklist instead of the hint and mismatch line", () => {
    render({ secret: "abc", confirm: "abx", min: 8, checklist: true });
    expect(q("t-hint")).toBeNull();
    expect(q("t-mismatch")).toBeNull();
    expect(q("t-checklist-length")?.hasAttribute("data-met")).toBe(false);
    expect(q("t-checklist-match")?.hasAttribute("data-met")).toBe(false);
    render({ secret: "abcdefgh", confirm: "abcdefgh", min: 8, checklist: true });
    expect(q("t-checklist-length")?.hasAttribute("data-met")).toBe(true);
    expect(q("t-checklist-match")?.hasAttribute("data-met")).toBe(true);
  });

  describe("checklist with the strength meter (#9317)", () => {
    it("rates the secret under the first field once it meets the minimum", () => {
      render({ secret: "abc", confirm: "", min: 8, checklist: true, strength: true });
      expect(q("t-strength")).toBeNull();
      render({
        secret: "correct horse battery",
        confirm: "",
        min: 8,
        checklist: true,
        strength: true,
      });
      const meter = q("t-strength")!;
      expect(meter.dataset.strength).toBe("strong");
      expect(q("t-field")!.contains(meter)).toBe(true);
      expect(q("t-checklist")).not.toBeNull();
    });

    it("reads a weak 8+ character password weak while the checklist still passes", () => {
      render({
        secret: "Password1",
        confirm: "Password1",
        min: 8,
        checklist: true,
        strength: true,
      });
      expect(q("t-strength")?.dataset.strength).toBe("weak");
      expect(q("t-checklist-length")?.hasAttribute("data-met")).toBe(true);
      expect(q("t-checklist-match")?.hasAttribute("data-met")).toBe(true);
    });

    it("describes the first field by the meter and the checklist", () => {
      render({ secret: "Password1", confirm: "", min: 8, checklist: true, strength: true });
      const ids = q("t-input")!.getAttribute("aria-describedby")!.split(" ");
      expect(ids).toEqual([q("t-strength")!.id, q("t-checklist")!.id]);
    });

    it("shows no meter in checklist mode without strength", () => {
      render({ secret: "Password1", confirm: "", min: 8, checklist: true });
      expect(q("t-strength")).toBeNull();
    });
  });

  it("takes explicit test ids for hosts whose ids predate it", () => {
    render({ secret: "a", confirm: "b", inputTestId: "old-in", confirmTestId: "old-confirm" });
    expect(q("old-in")).not.toBeNull();
    expect(q("old-confirm")).not.toBeNull();
  });
});
