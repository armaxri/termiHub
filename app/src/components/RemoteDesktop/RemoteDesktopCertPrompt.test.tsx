/**
 * Tests for {@link RemoteDesktopCertPrompt} — the RDP certificate-trust dialog
 * (#1767), now rendered through the shared {@link TrustPrompt} primitive.
 * Verifies the three verdicts route the right (accept, remember)
 * pair, that a changed certificate shows the MITM warning, and that the
 * fingerprint is copyable.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { RemoteDesktopCertPrompt } from "./RemoteDesktopCertPrompt";
import type { RemoteDesktopCertPromptPayload } from "@/types/remoteDesktop";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

function click(testid: string) {
  act(() => {
    (document.querySelector(`[data-testid="${testid}"]`) as HTMLElement).click();
  });
}

const untrusted: RemoteDesktopCertPromptPayload = {
  session_id: "s-1",
  host: "desktop.example",
  fingerprint: "sha256:AB:CD:EF",
  subject: "CN=desktop.example",
  changed: false,
};

const changed: RemoteDesktopCertPromptPayload = {
  ...untrusted,
  fingerprint: "sha256:99:88:77",
  changed: true,
};

describe("RemoteDesktopCertPrompt", () => {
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

  it("renders nothing when there is no prompt", () => {
    render(<RemoteDesktopCertPrompt prompt={null} onDecision={vi.fn()} />);
    expect(document.querySelector('[data-testid="remote-desktop-cert-prompt"]')).toBeNull();
  });

  it("renders a real-length certificate fingerprint in full, with a glyph (#6699)", () => {
    const hex =
      "sha256:3F:A9:11:0C:5B:E2:7D:48:90:AA:16:CF:02:6E:B3:58:D1:44:7A:9E:" +
      "0B:62:F5:C8:13:27:8D:EE:41:96:BC:05";
    render(
      <RemoteDesktopCertPrompt prompt={{ ...changed, fingerprint: hex }} onDecision={vi.fn()} />
    );
    const dd = document.querySelector('[data-testid="cert-fingerprint"]');
    expect(dd?.querySelector(".ui-trust-prompt__fingerprint")?.textContent).toBe(hex);
    expect(
      document.querySelector('[data-testid="cert-fingerprint-glyph"]')?.getAttribute("data-glyph")
    ).toBeTruthy();
  });

  it("draws the neutral unverified shield and no SSH check command (#8844)", () => {
    render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={vi.fn()} />);
    const title = document.querySelector(".ui-trust-prompt__title");
    expect(title?.querySelector(".lucide-shield-question-mark")).not.toBeNull();
    expect(title?.querySelector(".lucide-shield-check")).toBeNull();
    const dialog = document.querySelector('[data-testid="remote-desktop-cert-prompt"]');
    expect(dialog?.textContent).not.toContain("ssh-keygen");
  });

  it("shows the host, subject and fingerprint", () => {
    render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={vi.fn()} />);
    expect(document.querySelector('[data-testid="cert-host"]')?.textContent).toBe(
      "desktop.example"
    );
    expect(document.querySelector('[data-testid="cert-subject"]')?.textContent).toBe(
      "CN=desktop.example"
    );
    expect(document.querySelector('[data-testid="cert-fingerprint"]')?.textContent).toBe(
      "sha256:AB:CD:EF"
    );
    expect(document.querySelector('[data-testid="cert-mitm-warning"]')).toBeNull();
  });

  it("routes the three verdicts", () => {
    const onDecision = vi.fn();
    render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={onDecision} />);
    click("cert-reject");
    expect(onDecision).toHaveBeenCalledWith(false, false);
    click("cert-accept-once");
    expect(onDecision).toHaveBeenCalledWith(true, false);
    click("cert-accept-remember");
    expect(onDecision).toHaveBeenCalledWith(true, true);
  });

  it("warns about a possible MITM when the certificate changed", () => {
    render(<RemoteDesktopCertPrompt prompt={changed} onDecision={vi.fn()} />);
    const warning = document.querySelector('[data-testid="cert-mitm-warning"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("changed");
  });

  it("keeps a single Fingerprint row on a changed certificate without a known prior", () => {
    render(<RemoteDesktopCertPrompt prompt={changed} onDecision={vi.fn()} />);
    expect(document.querySelector('[data-testid="cert-prev-fingerprint"]')).toBeNull();
    const fp = document.querySelector('[data-testid="cert-fingerprint"]');
    expect(fp?.textContent).toBe("sha256:99:88:77");
    expect(fp?.previousElementSibling?.textContent).toBe("Fingerprint");
  });

  it("shows the previously trusted and the new fingerprint on a changed certificate (#6792)", async () => {
    render(
      <RemoteDesktopCertPrompt
        prompt={{ ...changed, previous_fingerprints: ["sha256:AB:CD:EF"] }}
        onDecision={vi.fn()}
      />
    );
    const prev = document.querySelector('[data-testid="cert-prev-fingerprint"]');
    const next = document.querySelector('[data-testid="cert-fingerprint"]');
    expect(prev?.textContent).toBe("sha256:AB:CD:EF");
    expect(next?.textContent).toBe("sha256:99:88:77");
    expect(prev?.previousElementSibling?.textContent).toBe("Previously trusted");
    expect(next?.previousElementSibling?.textContent).toBe("Now presented");
    // The prior comes first, so the eye reads old then new.
    expect(prev?.compareDocumentPosition(next!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      document
        .querySelector('[data-testid="cert-prev-fingerprint-glyph"]')
        ?.getAttribute("data-glyph")
    ).toBeTruthy();
    await act(async () => click("cert-prev-fingerprint-copy"));
    expect(writeClipboard).toHaveBeenCalledWith("sha256:AB:CD:EF");
  });

  it("lists every previously trusted fingerprint the store remembered", () => {
    render(
      <RemoteDesktopCertPrompt
        prompt={{ ...changed, previous_fingerprints: ["sha256:01", "sha256:02"] }}
        onDecision={vi.fn()}
      />
    );
    expect(document.querySelector('[data-testid="cert-prev-fingerprint"]')?.textContent).toBe(
      "sha256:01"
    );
    expect(document.querySelector('[data-testid="cert-prev-fingerprint-1"]')?.textContent).toBe(
      "sha256:02"
    );
  });

  it("ignores a prior on a first-contact prompt", () => {
    render(
      <RemoteDesktopCertPrompt
        prompt={{ ...untrusted, previous_fingerprints: ["sha256:01"] }}
        onDecision={vi.fn()}
      />
    );
    expect(document.querySelector('[data-testid="cert-prev-fingerprint"]')).toBeNull();
    expect(
      document.querySelector('[data-testid="cert-fingerprint"]')?.previousElementSibling
        ?.textContent
    ).toBe("Fingerprint");
  });

  it("copies the fingerprint to the clipboard", async () => {
    render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={vi.fn()} />);
    // The copy action is async: settle its success state inside act.
    await act(async () => click("cert-fingerprint-copy"));
    expect(writeClipboard).toHaveBeenCalledWith("sha256:AB:CD:EF");
  });

  it("names the connection above the host (#5862)", () => {
    render(
      <RemoteDesktopCertPrompt prompt={untrusted} connectionName="Office PC" onDecision={vi.fn()} />
    );
    const name = document.querySelector('[data-testid="cert-connection"]');
    expect(name?.textContent).toBe("Office PC");
    expect(
      name?.compareDocumentPosition(document.querySelector('[data-testid="cert-host"]')!)
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows the host:port trust key of a non-default port, as Settings lists it (#10137)", () => {
    render(
      <RemoteDesktopCertPrompt
        prompt={{ ...untrusted, host: "desktop.example:3390" }}
        onDecision={vi.fn()}
      />
    );
    expect(document.querySelector('[data-testid="cert-host"]')?.textContent).toBe(
      "desktop.example:3390"
    );
  });

  it("shows no connection line without a name", () => {
    render(<RemoteDesktopCertPrompt prompt={changed} connectionName=" " onDecision={vi.fn()} />);
    expect(document.querySelector('[data-testid="cert-connection"]')).toBeNull();
  });

  describe("a server the session was redirected to (#8475)", () => {
    const redirected: RemoteDesktopCertPromptPayload = {
      ...untrusted,
      host: "rdsh-07.corp.example",
      subject: "CN=rdsh-07.corp.example",
      redirected_from: "desk.example",
      redirect_hop: 1,
    };

    function lead(): string | null | undefined {
      return document.querySelector(".ui-trust-prompt__lead")?.textContent;
    }

    it("says which server sent the session on, and names both", () => {
      render(
        <RemoteDesktopCertPrompt
          prompt={redirected}
          connectionName="desk.example"
          onDecision={vi.fn()}
        />
      );
      expect(lead()).toBe(
        "desk.example sent you on to rdsh-07.corp.example. Its certificate is not yet trusted:"
      );
      expect(document.querySelector('[data-testid="cert-host"]')?.textContent).toBe(
        "rdsh-07.corp.example"
      );
      const from = document.querySelector('[data-testid="cert-redirected-from"]');
      expect(from?.textContent).toBe("desk.example");
      expect(from?.previousElementSibling?.textContent).toBe("Sent on by");
    });

    it("names the redirect when it is not the first", () => {
      render(
        <RemoteDesktopCertPrompt
          prompt={{ ...redirected, redirected_from: "rdsh-02.corp.example", redirect_hop: 2 }}
          onDecision={vi.fn()}
        />
      );
      expect(lead()).toBe(
        "rdsh-02.corp.example sent you on to rdsh-07.corp.example. " +
          "This is redirect 2 of this session. Its certificate is not yet trusted:"
      );
    });

    it("keeps the MITM warning on a changed certificate", () => {
      render(
        <RemoteDesktopCertPrompt prompt={{ ...redirected, changed: true }} onDecision={vi.fn()} />
      );
      expect(lead()).toBe(
        "desk.example sent you on to rdsh-07.corp.example. " +
          "It presented a different certificate than the one you trusted for:"
      );
      expect(document.querySelector('[data-testid="cert-mitm-warning"]')).not.toBeNull();
    });

    it("offers the same three verdicts", () => {
      const onDecision = vi.fn();
      render(<RemoteDesktopCertPrompt prompt={redirected} onDecision={onDecision} />);
      click("cert-reject");
      expect(onDecision).toHaveBeenLastCalledWith(false, false);
      click("cert-accept-once");
      expect(onDecision).toHaveBeenLastCalledWith(true, false);
      click("cert-accept-remember");
      expect(onDecision).toHaveBeenLastCalledWith(true, true);
    });

    it("says nothing about a redirect for the connection's own host", () => {
      render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={vi.fn()} />);
      expect(lead()).toBe("The RDP server presented a certificate that is not yet trusted for:");
      expect(document.querySelector('[data-testid="cert-redirected-from"]')).toBeNull();
    });
  });
  describe("the same safety aids as the SSH host-key prompt (#10125)", () => {
    const changedWithPrior: RemoteDesktopCertPromptPayload = {
      ...changed,
      previous_fingerprints: ["sha256:11:22:33"],
    };
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);

    it("offers to replace the trusted certificate on a change", () => {
      render(<RemoteDesktopCertPrompt prompt={changedWithPrior} onDecision={vi.fn()} />);
      expect(q("cert-accept-remember")?.textContent).toBe("Replace trusted certificate");
      expect(document.querySelector(".ui-trust-prompt__hint")?.textContent).toBe(
        "Verify the new fingerprint matches the one your server administrator reports. " +
          "\u201cReplace trusted certificate\u201d replaces the old certificate for " +
          "desktop.example, so you are not asked again."
      );
      expect(q("remote-desktop-cert-prompt")?.textContent).not.toContain(
        "remembers it so you are not asked again"
      );
    });

    it("keeps Accept for host and the remember hint on first contact", () => {
      render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={vi.fn()} />);
      expect(q("cert-accept-remember")?.textContent).toBe("Accept for host");
      expect(document.querySelector(".ui-trust-prompt__hint")?.textContent).toContain(
        "remembers it so you are not asked again"
      );
      expect(q("cert-changes")).toBeNull();
    });

    it("lists what changed under the fingerprints", () => {
      render(<RemoteDesktopCertPrompt prompt={changedWithPrior} onDecision={vi.fn()} />);
      expect(q("cert-changes")?.textContent).toBe(
        "The fingerprint is different from the certificate trusted before."
      );
    });

    it("names the host exactly as the trust store and Settings \u25b8 Trusted hosts key it", () => {
      render(<RemoteDesktopCertPrompt prompt={changedWithPrior} onDecision={vi.fn()} />);
      expect(q("cert-host")?.textContent).toBe("desktop.example");
    });

    it.each([
      ["first contact", untrusted],
      ["a changed certificate", changedWithPrior],
    ])("says how to check the certificate on %s, with a PowerShell command", (_, prompt) => {
      render(<RemoteDesktopCertPrompt prompt={prompt} onDecision={vi.fn()} />);
      const help = q("cert-check");
      expect(help).not.toBeNull();
      expect(q("cert-check-summary")?.textContent).toBe("How do I check?");
      expect(help?.textContent).toContain(
        "On the RDP server, in PowerShell as administrator, run:"
      );
      const command = q("cert-check-command")?.textContent ?? "";
      expect(command).toContain("Win32_TSGeneralSetting");
      expect(command).toContain("SSLCertificateSHA1Hash");
      // The public key is hashed, as the prompt's fingerprint is, and printed
      // as sha256: + colon-separated upper-case hex.
      expect(command).toContain("GetPublicKey()");
      expect(command).toContain("SHA256");
      expect(command).toContain("ToString('X2')");
      expect(command).toContain("-join ':'");
      expect(command).toContain("'sha256:'");
      expect(command).not.toContain("GetCertHash");
      expect(help?.textContent).not.toContain("ssh-keygen");
    });

    it("copies the check command", async () => {
      render(<RemoteDesktopCertPrompt prompt={untrusted} onDecision={vi.fn()} />);
      click("cert-check-command-copy");
      await act(async () => {});
      expect(writeClipboard).toHaveBeenCalledWith(q("cert-check-command")?.textContent);
    });
  });
});
