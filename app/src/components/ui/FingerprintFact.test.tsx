/**
 * Tests for the shared {@link FingerprintFact} (#9320): every fingerprint the
 * user checks is one `<dt>`/`<dd>` fact with the block glyph, the full wrapped
 * value and a copy button that confirms with a toast.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { FingerprintFact, type FingerprintFactProps } from "./FingerprintFact";
import { fingerprintGlyphSignature } from "./FingerprintGlyph";
import { toast } from "./Toast";
import { flushAsync } from "@/test/flushAsync";

const FP = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function renderFact(props: Partial<FingerprintFactProps> = {}) {
  act(() =>
    root.render(
      <dl>
        <FingerprintFact
          label="Fingerprint"
          value={FP}
          testId="ff"
          fingerprintTestId="ff-text"
          glyphTestId="ff-glyph"
          copyTestId="ff-copy"
          {...props}
        />
      </dl>
    )
  );
}

describe("FingerprintFact", () => {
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

  it("renders the label as <dt> and glyph, full value and copy in the <dd>", () => {
    renderFact();
    const dd = q("ff")!;
    expect(dd.tagName).toBe("DD");
    expect(dd.previousElementSibling?.tagName).toBe("DT");
    expect(dd.previousElementSibling?.textContent).toBe("Fingerprint");
    expect(q("ff-text")?.textContent).toBe(FP);
    expect(dd.contains(q("ff-glyph"))).toBe(true);
    expect(q("ff-glyph")?.getAttribute("data-glyph")).toBe(fingerprintGlyphSignature(FP));
    expect(dd.contains(q("ff-copy"))).toBe(true);
  });

  it("shows the key-type detail above the value when given", () => {
    renderFact({ detail: "ssh-ed25519", detailTestId: "ff-type" });
    expect(q("ff-type")?.textContent).toBe("ssh-ed25519");
    expect(q("ff")?.textContent).toBe(`ssh-ed25519${FP}`);
  });

  it("copies the fingerprint and confirms with a toast named by copyNoun", async () => {
    const success = vi.spyOn(toast, "success").mockReturnValue("id");
    renderFact({ copyNoun: "new fingerprint" });
    expect(q("ff-copy")?.getAttribute("aria-label")).toBe("Copy new fingerprint");
    act(() => q("ff-copy")!.click());
    await flushAsync();
    expect(writeClipboard).toHaveBeenCalledWith(FP);
    expect(success).toHaveBeenCalledWith("Copied new fingerprint to clipboard");
    success.mockRestore();
  });

  it("names the copy after the label by default and toasts a failed copy", async () => {
    vi.mocked(writeClipboard).mockRejectedValueOnce(new Error("denied"));
    const failure = vi.spyOn(toast, "failure").mockReturnValue("id");
    renderFact();
    expect(q("ff-copy")?.getAttribute("aria-label")).toBe("Copy fingerprint");
    act(() => q("ff-copy")!.click());
    await flushAsync();
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't copy fingerprint" })
    );
    failure.mockRestore();
  });

  it("marks the copy button as the lead action only when asked", () => {
    renderFact();
    expect(q("ff-copy")?.hasAttribute("data-primary-action")).toBe(false);
    act(() => root.unmount());
    root = createRoot(container);
    renderFact({ primaryAction: true });
    expect(q("ff-copy")?.hasAttribute("data-primary-action")).toBe(true);
  });
});
