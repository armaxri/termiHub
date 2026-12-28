import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { RemoteDesktopOverlay } from "./RemoteDesktopOverlay";
import type { GraphicalSessionState } from "@/types/remoteDesktop";
import {
  connectionErrorKindFromCode,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";

/** How often "Connection aborted" is on screen, and in the live announcement. */
function timesShown(root: Element | null | undefined): number {
  const copy = root?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll("[data-testid=content-overlay-live]").forEach((n) => n.remove());
  return copy?.textContent?.match(/Connection aborted/g)?.length ?? 0;
}
function timesAnnounced(root: Element | null | undefined): number {
  const live = root?.querySelector("[data-testid=content-overlay-live]");
  return live?.textContent?.match(/Connection aborted/g)?.length ?? 0;
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(
  state: GraphicalSessionState,
  overrides: Partial<{
    reconnectAttempt: number;
    message: string | null;
    errorKind: ConnectionErrorKind;
    aborted: boolean;
    editable: boolean;
    via: string | null;
    protocol: string;
    securityMode: string;
    /** `false`: nothing to re-enter; `"form"`: the re-entry form is open. */
    reentry: boolean | "form";
  }> = {}
) {
  const onCancel = vi.fn();
  const onCancelConnect = vi.fn();
  const onReconnect = vi.fn();
  const onCloseTab = vi.fn();
  const onEditConnection = vi.fn();
  act(() => {
    root.render(
      <RemoteDesktopOverlay
        state={state}
        host="rd-host"
        reconnectAttempt={overrides.reconnectAttempt ?? 0}
        message={overrides.message ?? null}
        onCancel={onCancel}
        onCancelConnect={onCancelConnect}
        onReconnect={onReconnect}
        onCloseTab={onCloseTab}
        onEditConnection={overrides.editable === false ? undefined : onEditConnection}
        errorKind={overrides.errorKind}
        aborted={overrides.aborted}
        via={overrides.via ?? null}
        protocol={overrides.protocol}
        securityMode={overrides.securityMode}
        isActive
        credentialReentry={
          overrides.reentry === false
            ? { openButton: null, form: null }
            : overrides.reentry === "form"
              ? { openButton: null, form: <form data-testid="fake-credential-reentry-form" /> }
              : {
                  openButton: (
                    <button type="button" data-primary-action data-testid="fake-credential-reentry">
                      Update credentials
                    </button>
                  ),
                  form: null,
                }
        }
      />
    );
  });
  return { onCancel, onCancelConnect, onReconnect, onCloseTab, onEditConnection };
}

describe("RemoteDesktopOverlay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("renders nothing while the session is active or resizing", () => {
    render("active");
    expect(container.textContent).toBe("");
    render("resizing");
    expect(container.textContent).toBe("");
  });

  it("shows a connecting overlay with the host", () => {
    render("connecting");
    const el = query("remote-desktop-overlay-connecting");
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain("Connecting to rd-host");
    expect(el?.textContent).toContain("Establishing connection");
  });

  it("names the jump-host step and gateway while a routed session connects (#5626, #9101)", () => {
    render("connecting", { via: "arne@bastion" });
    const el = query("remote-desktop-overlay-connecting");
    expect(el?.textContent).toContain("Jump host");
    expect(el?.textContent).toContain("via SSH arne@bastion");
    expect(el?.textContent).toContain("First frame");
  });

  it("shows an authenticating sub-state on the connecting overlay", () => {
    render("authenticating");
    const el = query("remote-desktop-overlay-connecting");
    expect(el?.textContent).toContain("Authenticating");
  });

  it("heads the overlay with the current step, not the finished one (#5836)", () => {
    render("connecting");
    expect(container.querySelector(".ui-content-overlay__heading")?.textContent).toBe(
      "Connecting to rd-host…"
    );
    render("authenticating");
    expect(container.querySelector(".ui-content-overlay__heading")?.textContent).toBe(
      "Signing in to rd-host…"
    );
  });

  it.each(["connecting", "authenticating"] as const)(
    "offers Abort on the %s overlay that aborts the connect (#4298, #5068)",
    (state) => {
      const { onCancelConnect, onCancel } = render(state);
      const cancel = query("remote-desktop-cancel-connect");
      expect(cancel?.textContent).toBe("Abort");
      act(() => cancel?.click());
      expect(onCancelConnect).toHaveBeenCalledOnce();
      expect(onCancel).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["rdp", "lucide-laptop"],
    ["vnc", "lucide-screen-share"],
  ])(
    "draws the %s type glyph in the hero and the type chip, never the monitor (#8280)",
    (protocol, glyph) => {
      for (const state of ["connecting", "reconnecting"] as const) {
        render(state, { protocol });
        const el = query(`remote-desktop-overlay-${state}`);
        expect(
          el?.querySelector(`[data-testid="connect-progress-ring"] svg.${glyph}`)
        ).not.toBeNull();
        expect(el?.querySelector(`.ui-chip__icon svg.${glyph}`)).not.toBeNull();
        expect(el?.querySelector("svg.lucide-monitor")).toBeNull();
      }
    }
  );

  it("shows the reconnecting overlay with a clamped attempt counter and Stop reconnecting", () => {
    const { onCancel } = render("reconnecting", { reconnectAttempt: 0 });
    const el = query("remote-desktop-overlay-reconnecting");
    // Worded like a terminal tab's reconnect (#3730), naming the host (#9771).
    expect(el?.textContent).toContain("Reconnecting to rd-host…");
    // reconnectAttempt 0 is clamped up to 1 for display; the budget is the
    // shared reconnect policy's 10 attempts.
    expect(el?.textContent).toContain("Attempt 1 of 10");
    const cancel = Array.from(el?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent === "Stop reconnecting"
    );
    act(() => cancel?.click());
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("reflects a higher reconnect attempt number", () => {
    render("reconnecting", { reconnectAttempt: 2 });
    expect(query("remote-desktop-overlay-reconnecting")?.textContent).toContain("Attempt 2 of 10");
  });

  describe("failed or aborted connect rests on the terminal's failure screen (#5377)", () => {
    it("auth failure: humanised hint, credential re-entry, Retry / Edit / Close tab", () => {
      const { onReconnect, onCloseTab, onEditConnection } = render("authFailed", {
        message: "bad password",
      });
      const el = query("remote-desktop-overlay-error");
      expect(el?.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe("failed");
      expect(el?.textContent).toContain("Sign-in rejected");
      expect(el?.textContent).not.toContain("Connection failed");
      expect(el?.textContent).toContain("Check the user name, domain and password");
      expect(query("fake-credential-reentry")).not.toBeNull();
      // No Reconnect loop: Retry sits beside Close tab.
      expect(query("remote-desktop-reconnect")).toBeNull();
      expect(query("remote-desktop-retry")?.textContent).toBe("Retry");
      expect(query("remote-desktop-close-tab")?.textContent).toBe("Close tab");
      act(() => query("remote-desktop-retry")?.click());
      expect(onReconnect).toHaveBeenCalledOnce();
      act(() => query("remote-desktop-edit")?.click());
      expect(onEditConnection).toHaveBeenCalledOnce();
      act(() => query("remote-desktop-close-tab")?.click());
      expect(onCloseTab).toHaveBeenCalledOnce();
    });

    // #6481: a rejected sign-in leads to new credentials, not a blind retry.
    describe("rejected sign-in (#6481)", () => {
      it("makes credential re-entry the focused primary action and Retry secondary", () => {
        render("authFailed", { message: "The server rejected the user name or password." });
        expect(document.activeElement).toBe(query("fake-credential-reentry"));
        expect(query("remote-desktop-retry")?.className).toContain("ui-btn--secondary");
        expect(query("remote-desktop-retry")?.className).not.toContain("ui-btn--primary");
      });

      // #8465: one action row, as for every other cause.
      it("leads the shared action row with Update credentials", () => {
        render("authFailed", { message: "rejected" });
        const row = query("remote-desktop-overlay-error")?.querySelector(
          ".ui-content-overlay__actions"
        );
        const ids = Array.from(row?.querySelectorAll("button") ?? []).map((b) =>
          b.getAttribute("data-testid")
        );
        expect(ids[0]).toBe("fake-credential-reentry");
        expect(ids).toContain("remote-desktop-retry");
        expect(ids[ids.length - 1]).toBe("remote-desktop-close-tab");
      });

      it("shows one retry while the re-entry form is open: its own Reconnect", () => {
        render("authFailed", { message: "rejected", reentry: "form" });
        expect(query("fake-credential-reentry-form")).not.toBeNull();
        expect(query("remote-desktop-retry")).toBeNull();
        expect(query("remote-desktop-close-tab")).not.toBeNull();
      });

      it("keeps Retry primary when there is nothing to re-enter", () => {
        render("authFailed", { message: "rejected", reentry: false });
        expect(query("remote-desktop-retry")?.className).toContain("ui-btn--primary");
        expect(document.activeElement).toBe(query("remote-desktop-retry"));
      });

      it("states the reason once, with the server's words behind Details", () => {
        const raw = "The server rejected the user name or password.";
        render("authFailed", { message: raw });
        const el = query("remote-desktop-overlay-error");
        expect(el?.querySelector(".ui-connect-progress__error")).toBeNull();
        // Shown once: the hint, plus the server's words inside the closed Details.
        expect(el?.querySelectorAll(".terminal-connection-overlay__hint-text")).toHaveLength(1);
        const details = query("terminal-connection-error-details") as HTMLDetailsElement;
        expect(details.open).toBe(false);
        expect(query("terminal-connection-error-details")?.textContent).toContain(raw);
      });

      it.each(["rdp", "vnc"])("never mentions a key on %s", (protocol) => {
        render("authFailed", { message: "rejected", protocol });
        const hint = query("remote-desktop-overlay-error")?.querySelector(
          ".terminal-connection-overlay__hint-text"
        );
        expect(hint?.textContent).toMatch(/rejected the sign-in/);
        expect(hint?.textContent).not.toMatch(/\bkey\b/i);
      });
    });

    it("connect failure without a typed code: generic heading and the backend reason", () => {
      render("connectFailed", { message: "sidecar exited" });
      const el = query("remote-desktop-overlay-error");
      expect(el?.textContent).toContain("Connection failed");
      expect(el?.querySelector(".ui-connect-progress__error")?.textContent).toContain(
        "sidecar exited"
      );
      expect(query("fake-credential-reentry")).toBeNull();
      expect(query("remote-desktop-retry")).not.toBeNull();
    });

    it("refused connect names itself and tucks the OS error behind Details", () => {
      render("connectFailed", { message: "os error 61", errorKind: "refused" });
      const el = query("remote-desktop-overlay-error");
      expect(el?.textContent).toContain("Connection refused");
      expect(query("terminal-connection-error-details")?.textContent).toContain("os error 61");
    });

    it("timeout rests on the timed-out phase", () => {
      render("connectFailed", { message: "timed out", errorKind: "timeout" });
      const el = query("remote-desktop-overlay-error");
      expect(el?.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe("timeout");
      expect(el?.textContent).toContain("Timed out");
    });

    // The `remote-desktop-state` event's typed code (#5380), mapped the way the
    // session hook maps it, gives the same heading a terminal tab shows, with
    // the OS detail behind Details.
    it.each([
      ["refused", "Connection refused"],
      ["unreachable", "Host unreachable"],
      ["dns", "Host not found"],
    ] as const)(
      "state-event code %s shows %s with the OS detail behind Details",
      (code, heading) => {
        const detail = "RDP TCP connect to rd-host:3389 failed: os error";
        render("connectFailed", { message: detail, errorKind: connectionErrorKindFromCode(code) });
        const el = query("remote-desktop-overlay-error");
        expect(el?.textContent).toContain(heading);
        expect(el?.textContent).not.toContain("Connection failed");
        expect(query("terminal-connection-error-details")?.textContent).toContain(detail);
      }
    );

    it("state-event code timeout rests on the timed-out phase (#5380)", () => {
      render("connectFailed", {
        message: "RDP connect to rd-host:3389 timed out after 30s",
        errorKind: connectionErrorKindFromCode("timeout"),
      });
      const el = query("remote-desktop-overlay-error");
      expect(el?.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe("timeout");
      expect(el?.textContent).toContain("Timed out");
      // The raw text is behind Details, not a red box above the hint (#7900).
      expect(el?.querySelector(".ui-connect-progress__error")).toBeNull();
      expect(query("terminal-connection-error-details")?.textContent).toContain(
        "timed out after 30s"
      );
    });

    it("state-event code auth_failed shows the credential hint and re-entry (#5380)", () => {
      render("connectFailed", {
        message: "NLA rejected",
        errorKind: connectionErrorKindFromCode("auth_failed"),
      });
      expect(query("remote-desktop-overlay-error")?.textContent).toContain(
        "The server rejected the sign-in"
      );
    });

    it("user abort: Connection aborted with Retry and Close tab, no Edit", () => {
      const { onReconnect, onCloseTab } = render("closed", { aborted: true });
      const el = query("remote-desktop-overlay-error");
      expect(el?.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe("aborted");
      expect(el?.textContent).toContain("Connection aborted");
      expect(el?.textContent).not.toContain("Session ended");
      // An abort is the user's choice, not an error: said once, by the
      // heading, with no red error box repeating it (#8041).
      expect(el?.querySelector(".ui-connect-progress__error")).toBeNull();
      // Once on screen and once in the announcement, never repeated.
      expect(timesShown(el)).toBe(1);
      expect(timesAnnounced(el)).toBe(1);
      expect(query("remote-desktop-edit")).toBeNull();
      act(() => query("remote-desktop-retry")?.click());
      expect(onReconnect).toHaveBeenCalledOnce();
      act(() => query("remote-desktop-close-tab")?.click());
      expect(onCloseTab).toHaveBeenCalledOnce();
    });

    it("hides Edit connection for a tab without a saved connection", () => {
      render("connectFailed", { message: "x", editable: false });
      expect(query("remote-desktop-edit")).toBeNull();
    });

    // Each remote-desktop failure cause reads as its own message with a next
    // step, not a bare "Connection failed" (#6590).
    describe("certificate, TLS, helper and security failures (#6590)", () => {
      it("a rejected RDP certificate says so once and offers Review certificate, not Retry", () => {
        const raw = "you rejected the RDP server certificate (server key sha256:AA)";
        const { onReconnect } = render("connectFailed", {
          message: raw,
          errorKind: connectionErrorKindFromCode("host_key_untrusted"),
        });
        const el = query("remote-desktop-overlay-error");
        expect(el?.textContent).toContain("You rejected the certificate");
        expect(el?.textContent).toContain("Review the certificate again");
        expect(el?.textContent).not.toContain("Connection failed");
        expect(el?.textContent).not.toContain(raw);
        expect(query("remote-desktop-retry")).toBeNull();
        expect(query("remote-desktop-edit")).not.toBeNull();
        const review = query("remote-desktop-review-certificate");
        expect(review?.textContent).toBe("Review certificate");
        act(() => review?.click());
        expect(onReconnect).toHaveBeenCalledOnce();
      });

      it("a missing RDP helper asks for a reinstall, with no Retry or Edit", () => {
        const raw =
          "failed to read RDP helper “/x/termihub-rdp-helper” for integrity verification: " +
          "No such file or directory. Build it with scripts/build-rdp-sidecar.sh " +
          "(or set TERMIHUB_RDP_HELPER).";
        render("connectFailed", {
          message: raw,
          errorKind: connectionErrorKindFromCode("helper_unavailable"),
        });
        const el = query("remote-desktop-overlay-error");
        expect(el?.textContent).toContain("termiHub's RDP component is missing or damaged");
        expect(el?.textContent).toContain("Reinstall termiHub");
        expect(query("remote-desktop-retry")).toBeNull();
        expect(query("remote-desktop-edit")).toBeNull();
        expect(query("remote-desktop-close-tab")).not.toBeNull();
        // The developer instructions stay behind Details only.
        const details = query("terminal-connection-error-details");
        expect(details?.textContent).toContain("build-rdp-sidecar.sh");
        const outsideDetails = (el?.textContent ?? "").replace(details?.textContent ?? "", "");
        expect(outsideDetails).not.toContain("build-rdp-sidecar.sh");
      });

      it("a VNC TLS failure points at the TLS settings, with the library text behind Details", () => {
        const raw = "VeNCrypt TLS handshake failed: invalid peer certificate: UnknownIssuer";
        render("connectFailed", {
          message: raw,
          protocol: "vnc",
          errorKind: connectionErrorKindFromCode("tls_failed"),
        });
        const el = query("remote-desktop-overlay-error");
        expect(el?.textContent).toContain("The secure connection could not be set up");
        expect(el?.textContent).toContain("CA bundle");
        expect(query("terminal-connection-error-details")?.textContent).toContain(raw);
        expect(query("remote-desktop-retry")).not.toBeNull();
        expect(query("remote-desktop-edit")).not.toBeNull();
      });

      it("an RDP TLS failure names the security setting", () => {
        render("connectFailed", {
          message: "RDP TLS upgrade failed: received fatal alert: HandshakeFailure",
          errorKind: connectionErrorKindFromCode("tls_failed"),
        });
        expect(query("remote-desktop-overlay-error")?.textContent).toContain("security setting");
      });

      it("an unsupported VNC security type says what to enable on the server", () => {
        const raw = "server offered no supported security type";
        render("connectFailed", {
          message: raw,
          protocol: "vnc",
          errorKind: connectionErrorKindFromCode("security_unsupported"),
        });
        const el = query("remote-desktop-overlay-error");
        expect(el?.textContent).toContain("The server's security type isn't supported");
        expect(el?.textContent).toContain("VNC password authentication");
        expect(query("terminal-connection-error-details")?.textContent).toContain(raw);
      });

      it("an RDP server refusing TLS-only security asks for NLA, with its code in Details", () => {
        // The server answered a TLS-only offer with HYBRID_REQUIRED_BY_SERVER
        // (#7108): the hint names the Security setting, the code stays in Details.
        const raw =
          "RDP connection sequence failed: negotiation failure: server requires Enhanced RDP Security with CredSSP (server failure code HYBRID_REQUIRED_BY_SERVER)";
        const { onEditConnection } = render("connectFailed", {
          message: raw,
          protocol: "rdp",
          securityMode: "tls",
          errorKind: connectionErrorKindFromCode("security_unsupported"),
        });
        const el = query("remote-desktop-overlay-error");
        expect(el?.textContent).toContain("The server's security type isn't supported");
        expect(el?.textContent).toContain("Set Security to Auto or NLA");
        expect(query("terminal-connection-error-details")?.textContent).toContain(
          "HYBRID_REQUIRED_BY_SERVER"
        );
        act(() => query("remote-desktop-edit")?.click());
        expect(onEditConnection).toHaveBeenCalledOnce();
      });
    });
  });

  it("shows a server-ended session with its reason and a manual Reconnect", () => {
    // A remote logoff / admin disconnect is never auto-reconnected (#4321):
    // no retry spinner, the server's reason, and a Reconnect action. The
    // heading is the one "Session ended"; the reason is the cause line (#7113).
    const { onReconnect } = render("serverClosed", {
      message: "The user logged off.",
    });
    expect(query("remote-desktop-overlay-reconnecting")).toBeNull();
    const el = query("remote-desktop-overlay-error");
    expect(el?.textContent).toContain("Session ended");
    expect(el?.textContent).not.toContain("Session ended by the server");
    expect(query("remote-desktop-ended-cause")?.textContent).toBe("The user logged off.");
    act(() => query("remote-desktop-reconnect")?.click());
    expect(onReconnect).toHaveBeenCalledOnce();
  });

  describe("ended screens (#7113)", () => {
    it.each([
      // A server's deliberate end is not a terminal's "The server closed the
      // connection." (a link closing, wifi-off): one sentence, one icon (#8279).
      // Each names the host, so several desktop tabs stay apart (#8478).
      ["serverClosed", "rd-host ended the session."],
      ["closed", "You disconnected from rd-host."],
      ["disconnected", "The connection to rd-host was lost."],
    ] as const)("%s without a reason says what ended it", (state, cause) => {
      render(state, { message: null });
      const el = query("remote-desktop-overlay-error");
      expect(el?.textContent).toContain("Session ended");
      expect(el?.textContent).not.toContain("by the server");
      expect(query("remote-desktop-ended-cause")?.textContent).toBe(cause);
    });

    it.each(["serverClosed", "closed", "disconnected"] as const)(
      "%s makes Reconnect the focused primary",
      (state) => {
        render(state);
        const reconnect = query("remote-desktop-reconnect");
        expect(reconnect?.className).toContain("ui-btn--primary");
        expect(reconnect?.textContent).toBe("Reconnect");
        expect(document.activeElement).toBe(reconnect);
        expect(query("remote-desktop-close-tab")?.className).toContain("ui-btn--ghost");
      }
    );

    it.each([
      // The terminal's session-end icon and tone for the same cause (#8274,
      // #8279): the unplug when you disconnected, the clean-end check when the
      // server ended the session, wifi-off in the warning tone for a lost link.
      ["closed", "lucide-unplug", "neutral"],
      ["serverClosed", "lucide-circle-check", "neutral"],
      ["disconnected", "lucide-wifi-off", "warning"],
    ] as const)("%s draws the terminal's session-end icon, not power", (state, glyph, tone) => {
      render(state);
      const hero = query("remote-desktop-overlay-error")?.querySelector("svg.rd-overlay__icon");
      expect(hero?.classList.contains(glyph)).toBe(true);
      expect(hero?.classList.contains(`rd-overlay__icon--${tone}`)).toBe(true);
      expect(container.querySelector("svg.lucide-power")).toBeNull();
      expect(container.querySelector("svg.lucide-octagon-x")).toBeNull();
    });

    it.each(["serverClosed", "closed", "disconnected"] as const)(
      "%s has the circled hero and type and host chips of every other state (#8478)",
      (state) => {
        render(state, { protocol: "vnc", via: "arne@bastion" });
        const el = query("remote-desktop-overlay-error");
        const progress = el?.querySelector(".ui-connect-progress");
        expect(progress?.getAttribute("data-phase")).toBe("ended");
        // The session-end glyph sits in the same circled badge a failure's does.
        expect(
          el?.querySelector(".ui-connect-progress__badge svg.rd-overlay__icon")
        ).not.toBeNull();
        const chips = [...(el?.querySelectorAll(".ui-chip") ?? [])].map((c) => c.textContent);
        expect(chips).toEqual(["VNC", "rd-host", "via SSH arne@bastion"]);
        expect(el?.querySelector(".ui-chip__icon svg.lucide-screen-share")).not.toBeNull();
        // A resting hero: no stepper, no ticking time line, no error box.
        expect(el?.querySelector(".ui-connect-progress__steps")).toBeNull();
        expect(query("connect-progress-time")).toBeNull();
        expect(el?.querySelector(".ui-connect-progress__error")).toBeNull();
      }
    );

    it("styles the cause line as body text, not an error dump", () => {
      render("disconnected", { message: "The connection to desk.example was lost." });
      const cause = query("remote-desktop-ended-cause");
      expect(cause?.className).toBe("rd-overlay__sub");
      expect(container.querySelector(".rd-overlay__error")).toBeNull();
    });
  });

  it("shows a Session ended heading with Reconnect and Close tab for a closed session", () => {
    const { onCloseTab } = render("closed");
    expect(query("remote-desktop-overlay-error")?.textContent).toContain("Session ended");
    expect(query("remote-desktop-reconnect")).not.toBeNull();
    act(() => query("remote-desktop-close-tab")?.click());
    expect(onCloseTab).toHaveBeenCalledOnce();
  });

  it("shows a dropped session with no retry running as the manual reconnect prompt", () => {
    // `disconnected` = Auto-Reconnect off, budget spent, or a non-retryable drop
    // (#3364): no spinner, but a Reconnect action and the backend's reason.
    const { onReconnect } = render("disconnected", {
      reconnectAttempt: 10,
      message: "Reconnect failed after 10 attempts",
    });
    expect(query("remote-desktop-overlay-reconnecting")).toBeNull();
    const el = query("remote-desktop-overlay-error");
    expect(el?.textContent).toContain("Session ended");
    // #9544: a spent budget says how often termiHub tried.
    expect(el?.textContent).toContain("termiHub tried 10 times and stopped.");
    act(() => query("remote-desktop-reconnect")?.click());
    expect(onReconnect).toHaveBeenCalledOnce();
  });

  it("shows a server protocol-error reason with a manual Reconnect (#3479)", () => {
    // A protocol error is terminal (no auto-retry), so it arrives as
    // `disconnected` carrying the backend's reason verbatim.
    const reason = "The VNC server sent data termiHub can't handle: unsupported encoding 7";
    const { onReconnect } = render("disconnected", { message: reason });
    expect(query("remote-desktop-overlay-reconnecting")).toBeNull();
    const el = query("remote-desktop-overlay-error");
    expect(el?.textContent).toContain("Session ended");
    expect(query("remote-desktop-ended-cause")?.textContent).toBe(reason);
    act(() => query("remote-desktop-reconnect")?.click());
    expect(onReconnect).toHaveBeenCalledOnce();
  });

  it("omits the connect error block when none is given", () => {
    render("connectFailed", { message: null });
    expect(container.querySelector(".ui-connect-progress__error")).toBeNull();
  });

  describe("a host that is not there: Retry first and focused, then the network step (#7113)", () => {
    it.each([
      ["timeout", "Ping host"],
      ["unreachable", "Ping host"],
      ["dns", "Look up host"],
      ["refused", null],
    ] as const)("%s", (kind, step) => {
      render("connectFailed", { message: "boom", errorKind: kind, reentry: false });
      const retry = query("remote-desktop-retry");
      expect(retry).not.toBeNull();
      expect(document.activeElement).toBe(retry);
      const network = query("remote-desktop-network-step");
      expect(network?.textContent ?? null).toBe(step);
      const buttons = [...container.querySelectorAll("button")];
      if (network) {
        expect(buttons.indexOf(network as HTMLButtonElement)).toBe(
          buttons.indexOf(retry as HTMLButtonElement) + 1
        );
      }
    });
  });

  describe("busy states announce through the live region (#4512)", () => {
    function liveRegion(): HTMLElement | null {
      return query("content-overlay-live");
    }

    it.each([
      ["connecting", {}, "Connecting to rd-host… Establishing connection"],
      ["authenticating", {}, "Signing in to rd-host… Authenticating"],
      ["reconnecting", { reconnectAttempt: 2 }, "Reconnecting to rd-host… Attempt 2 of 10"],
    ] as const)("%s", (state, overrides, expected) => {
      const records: MutationRecord[] = [];
      const observer = new MutationObserver((recs) => records.push(...recs));
      observer.observe(container, { childList: true, subtree: true, characterData: true });
      render(state, overrides);
      records.push(...observer.takeRecords());
      observer.disconnect();

      const region = liveRegion();
      expect(region?.getAttribute("role")).toBe("status");
      expect(region?.getAttribute("aria-live")).toBe("polite");
      const heading = container.querySelector(".ui-content-overlay__heading");
      const subheading = container.querySelector(".ui-content-overlay__subheading");
      expect(region?.textContent).toBe(
        expected ?? `${heading?.textContent} ${subheading?.textContent}`
      );
      // Mounted empty, then filled: the text landed in an already-live region.
      expect(
        records.some(
          (r) => r.target === region && r.type === "childList" && r.addedNodes.length > 0
        )
      ).toBe(true);
      // Exactly one announcing node — the heading carries no live attributes.
      expect(heading?.getAttribute("role")).toBeNull();
      expect(heading?.getAttribute("aria-live")).toBeNull();
      expect(
        container.querySelectorAll("[role='status'], [role='alert'], [aria-live]")
      ).toHaveLength(1);
    });

    it("does not re-announce the reconnecting state on an unchanged re-render", async () => {
      render("reconnecting", { reconnectAttempt: 2 });
      const mutations: MutationRecord[] = [];
      const observer = new MutationObserver((recs) => mutations.push(...recs));
      observer.observe(liveRegion() as HTMLElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      render("reconnecting", { reconnectAttempt: 2 });
      render("reconnecting", { reconnectAttempt: 2 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      observer.disconnect();
      expect(mutations).toHaveLength(0);
    });

    it("re-announces in the same region when the reconnect attempt advances", () => {
      render("reconnecting", { reconnectAttempt: 1 });
      const region = liveRegion();
      const before = region?.textContent;
      render("reconnecting", { reconnectAttempt: 2 });
      expect(liveRegion()).toBe(region);
      expect(region?.textContent).not.toBe(before);
    });
  });
});
